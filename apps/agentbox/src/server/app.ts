import { RPCHandler } from "@orpc/server/fetch"
import {
  ACTOR_HEADER,
  type Access,
  ClaimRequest,
  encodeActor,
  LoginRequest,
  MISSING_RIGHT,
  MISSING_RIGHT_STATUS,
  MISSING_RIGHT_TEXT,
  PLAIN_ACCESS,
} from "@workspace/contract"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { getConnInfo } from "hono/bun"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import { requestId } from "hono/request-id"
import { secureHeaders } from "hono/secure-headers"
import { z } from "zod"
import { type Auth, edgeVia, RateLimiter, SESSION_COOKIE, type Via } from "../auth/auth"
import { ClaimError, verifyClaimToken } from "../cloud/claim"
import { cloudMode } from "../cloud/config"
import type { Config } from "../config"
import type { DeviceService } from "../devices/service"
import { log } from "../log"
import { type Connectors, RELAY_PATH } from "../mcp/connectors"
import { CALLBACK_PATH, type McpLogins } from "../mcp/logins"
import { connectPage } from "../mcp/page"
import type { ActivityLog } from "../members/activity"
import type { Gate } from "../members/gate"
import type { MembersService } from "../members/service"
import { isPeerPath, peerRoutes } from "../peers/routes"
import type { PeerService } from "../peers/service"
import type { Door } from "../signin/door"
import { isSignInPath, KEY_PATHS, signInRoutes } from "../signin/routes"
import { type SignIn, SignInRefused } from "../signin/service"
import { NotAnArchive } from "../system/restore"
import type { ToolkitService } from "../toolkit/service"
import type { Env } from "./env"
import { type AppRouter, actorOf } from "./router"
import { createStaticHandler } from "./static"

export interface AppDeps {
  config: Config
  auth: Auth
  router: AppRouter
  devices: DeviceService
  gate: Gate
  activity: ActivityLog
  members: MembersService
  peers: PeerService
  signIn: SignIn
  door: Door
  /** The owner's work as one archive, out of the box and back in. */
  archive: {
    download: (signal: AbortSignal) => Promise<ReadableStream>
    restore: (archive: ReadableStream, signal: AbortSignal) => Promise<string[]>
  }
  /** The connected services: coming back from a sign in, and passing requests on. */
  tools: {
    logins: Pick<McpLogins, "finish">
    connectors: Pick<Connectors, "caller" | "relay">
    toolkit: Pick<ToolkitService, "connectorFor">
  }
  /** Reads the Caddy proxy secret (null until `agentbox up` wrote it). */
  proxySecret: () => string | null
  /**
   * Directory with the Next.js export. Null in development, where `next dev` serves the UI and
   * rewrites /api and /auth to this server.
   */
  webRoot: string | null
}

const Reset = z.object({ otp: z.string().min(3).max(200), password: z.string().min(12).max(1000) })
const CloudClaim = z.object({ token: z.string().min(16).max(8192) })
const Redeem = z.object({ code: z.string().min(4).max(64), name: z.string().max(100).optional() })

/** Paths an unpaired iroh client may reach while a pairing window is open. */
const PAIR_PATHS = ["/api/devices/pair/redeem", "/hermes/api/pair/redeem"]
/** What an unknown iroh id reaches of the API: each asks for a code. Caddy asks about the rest at /api/auth/check. */
const STRANGERS = [...PAIR_PATHS, "/api/auth/check"]

export function createApp({
  config,
  auth,
  router,
  devices,
  gate,
  activity,
  members,
  peers,
  signIn,
  door,
  archive,
  tools: { logins, connectors, toolkit },
  proxySecret,
  webRoot,
}: AppDeps) {
  const app = new Hono<Env>()
  const rpc = new RPCHandler(router)
  const serveStatic = webRoot ? createStaticHandler(webRoot) : null
  // 5 attempts per minute per client for OTP, password and pairing codes.
  const limiter = new RateLimiter(5, 60_000)
  // iroh ids are free to mint, so pairing also has a box-wide budget.
  const pairLimiter = new RateLimiter(20, 60_000)

  const sessionCookie = (via: Via, token: string, maxAge: number) => ({
    httpOnly: true,
    sameSite: "Strict" as const,
    path: "/",
    // The LAN listener is HTTPS; local (SSH tunnel / agentbox connect) is plain http://localhost.
    secure: via === "lan",
    maxAge,
    value: token,
  })

  app.use(requestId())
  app.use(
    secureHeaders({
      contentSecurityPolicy:
        config.mode === "production"
          ? {
              defaultSrc: ["'self'"],
              // TODO: replace 'unsafe-inline' with build-time hashes of the export's inline scripts.
              scriptSrc: ["'self'", "'unsafe-inline'"],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", "data:"],
              connectSrc: ["'self'"],
              // /browser/ shows the stream of the box's Chrome (/browser/stream/) in a frame.
              frameSrc: ["'self'"],
              frameAncestors: ["'self'"],
            }
          : undefined,
      xFrameOptions: "SAMEORIGIN",
    }),
  )

  // Edge trust, DNS rebinding and CSRF protection.
  app.use(async (c, next) => {
    const via = edgeVia(c.req.raw.headers, proxySecret())
    c.set("via", via)
    const isDoor = via !== "direct" && c.req.header("x-agentbox-door") === "1"
    c.set("door", isDoor)
    const { path } = c.req
    const host = c.req.header("host") ?? ""
    if (isDoor && !isSignInPath(path))
      return path === "/" ? c.redirect(webApp(host), 302) : c.text("Not found", 404)
    // Direct requests must address the loopback listener. Through Caddy the Host is the LAN IP,
    // localhost:8080 or whatever the iroh client sends; Caddy already matched the site.
    const irohId = via === "iroh" ? (c.req.header("x-iroh-remote-id") ?? "") : null
    // Only the key of a connection or of a link gets there, never a device.
    if (isPeerPath(path)) {
      const key = irohId && devices.keyOf(irohId)
      if (!key || !KEY_PATHS[key].includes(path)) return c.json({ error: "not found" }, 404)
    }
    if (irohId !== null && !auth.deviceFor(irohId)) {
      const key = devices.keyOf(irohId)
      if (key && !KEY_PATHS[key].includes(path)) return c.json({ error: "not found" }, 404)
      // The sign-in service answers at the owner's domain, like a proxy that leads here.
      if (key === "service") c.set("door", true)
      // Anybody else is a device while a pairing window is open.
      if (!key && path.startsWith("/api/") && !STRANGERS.includes(path))
        return c.json({ error: "unauthorized" }, 401)
    }
    if (via === "direct" && !isLoopbackHost(host, config)) {
      log.warn({ host }, "rejected direct request with unexpected Host header")
      return c.text("Forbidden host", 403)
    }
    const origin = c.req.header("origin")
    const isChange = c.req.method !== "GET" && c.req.method !== "HEAD"
    if (isChange && origin && !isSignInPath(path)) {
      const originHost = URL.canParse(origin) ? new URL(origin).host : ""
      const devOk =
        config.mode === "development" && /^(localhost|127\.0\.0\.1):3100$/.test(originHost)
      if (originHost !== host && !devOk) return c.text("Cross-origin request rejected", 403)
    }
    await next()
  })

  /** The web app with this domain as its server. */
  const webApp = (host: string) => {
    const server = door.domain() ?? host
    return `${config.pwaUrl.replace(/\/$/, "")}/#${new URLSearchParams({ server })}`
  }

  app.get("/healthz", (c) => c.text("ok"))

  /**
   * The console claim (/setup) is open until the box has an owner. A hosted box is claimed by the
   * control plane instead (ADR 0016), so there it opens only after root issued a claim code with
   * `sudo agentbox otp` (break glass).
   */
  const setupOpen = () =>
    !auth.hasOwner() && (!cloudMode(config.cloud) || auth.hasPendingOtp("claim"))

  // ---- claim & login (cookies) -------------------------------------------------------------

  app.get("/api/setup/status", (c) => c.json({ claimed: auth.hasOwner() }))

  app.post("/api/setup/claim", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    if (!setupOpen()) return c.json({ error: "not found" }, 404)
    if (c.get("via") === "iroh")
      return c.json({ error: "Claim the box on the LAN or SSH URL" }, 403)
    if (!limiter.attempt(`otp:${clientKey(c)}`))
      return c.json({ error: "Too many attempts. Wait a minute." }, 429)
    const parsed = ClaimRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ error: "Check the form fields.", issues: parsed.error.issues }, 400)
    const { otp, name, login, email, password, remember } = parsed.data
    if (!auth.otpValid(otp, "claim"))
      return c.json(
        {
          error:
            "This one-time code is wrong, used or expired. Run `sudo agentbox otp` for a new one.",
        },
        401,
      )
    if (!auth.redeemOtp(otp, "claim")) return c.json({ error: "Code already used" }, 401)
    const id = await auth.createOwner({ name, login: login ?? email ?? "", password })
    const session = auth.createSession(id, remember)
    const { value, ...opts } = sessionCookie(c.get("via"), session.token, session.maxAgeSeconds)
    setCookie(c, SESSION_COOKIE, value, opts)
    log.info({ via: c.get("via") }, "box claimed")
    return c.json({ ok: true })
  })

  // `agentbox up --claim-token <file>` hands the control plane's claim token over (CLI token only).
  app.post("/api/cloud/claim", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    const cloud = config.cloud
    if (!cloudMode(cloud)) return c.json({ error: "not found" }, 404)
    const identity = await auth.resolve({
      via: c.get("via"),
      headers: c.req.raw.headers,
      sessionToken: undefined,
    })
    if (identity?.via !== "cli") return c.json({ error: "unauthorized" }, 401)
    const parsed = CloudClaim.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "token required" }, 400)
    try {
      const claim = await verifyClaimToken(parsed.data.token, cloud)
      const status = auth.claimCloud(claim)
      await devices.trustEdge()
      log.info({ status }, "cloud claim")
      return c.json({ ok: true, status, email: claim.email })
    } catch (err) {
      if (!(err instanceof ClaimError)) throw err
      log.warn({ reason: err.message }, "cloud claim rejected")
      return c.json({ error: err.message }, 401)
    }
  })

  app.post("/api/auth/login", bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    if (!limiter.attempt(`pw:${clientKey(c)}`))
      return c.json({ error: "Too many attempts. Wait a minute." }, 429)
    const parsed = LoginRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "Password required" }, 400)
    if (!auth.hasOwner())
      return c.json(
        { error: "This box is not claimed yet. Open the setup link from the console." },
        409,
      )
    const { login, password, remember } = parsed.data
    const person = await auth.verifyLogin(login, password)
    // The same for a name nobody has.
    if (!person)
      return c.json({ error: login ? "This name or password is wrong" : "Wrong password" }, 401)
    const session = auth.createSession(person.id, remember)
    activity.record({ kind: "person", id: person.id }, "auth/login")
    const { value, ...opts } = sessionCookie(c.get("via"), session.token, session.maxAgeSeconds)
    setCookie(c, SESSION_COOKIE, value, opts)
    return c.json({ ok: true })
  })

  // `sudo agentbox reset-owner` issues a reset code; it only allows setting a new password.
  app.post("/api/auth/reset", bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    if (!limiter.attempt(`otp:${clientKey(c)}`))
      return c.json({ error: "Too many attempts. Wait a minute." }, 429)
    const parsed = Reset.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ error: "Code and a password of 12+ characters required" }, 400)
    if (!auth.redeemOtp(parsed.data.otp, "reset"))
      return c.json({ error: "Wrong or expired code" }, 401)
    const owner = auth.owner()
    if (!owner) return c.json({ error: "Nobody has claimed this box yet" }, 409)
    await auth.setPassword(owner.id, parsed.data.password)
    activity.record({ kind: "person", id: owner.id }, "auth/reset")
    return c.json({ ok: true })
  })

  app.post("/auth/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (token) auth.revokeSession(token)
    deleteCookie(c, SESSION_COOKIE, { path: "/" })
    return c.json({ ok: true })
  })

  app.get("/auth/link", (c) => {
    if (c.get("via") === "iroh" || c.get("via") === "lan")
      return c.text("Login links only work through the SSH tunnel", 404)
    const session = auth.redeemLoginLink(c.req.query("token") ?? "")
    if (!session) return c.text("This login link is invalid, expired or already used.", 401)
    const { value, ...opts } = sessionCookie(c.get("via"), session.token, session.maxAgeSeconds)
    setCookie(c, SESSION_COOKIE, value, opts)
    return c.redirect("/")
  })

  // ---- Caddy forward_auth for /hermes/* and /browser/* ------------------------------------

  app.get("/api/auth/check", async (c) => {
    const via = c.get("via")
    if (via === "direct") return c.text("forward_auth only", 403)
    const uri = c.req.header("x-forwarded-uri") ?? "/"
    const identity = await auth.resolve({
      via,
      headers: c.req.raw.headers,
      sessionToken: getCookie(c, SESSION_COOKIE),
    })
    if (identity?.who) {
      // Caddy asks with this for everything below /browser/: it knows better than we which address that is.
      if (c.req.query("for") === "browser") {
        const refused = await gate.refusal(identity, PLAIN_ACCESS["/browser/"])
        if (refused) return missing(c, refused)
      }
      const { who, device } = identity
      c.header(ACTOR_HEADER, encodeActor({ ...who, device }))
      c.header("X-Agentbox-User", identity.login)
      // Header values are ASCII, names are not.
      if (identity.memberName)
        c.header("X-Agentbox-Member", encodeURIComponent(identity.memberName))
      return c.body(null, 200)
    }
    const accept = c.req.header("accept") ?? ""
    if (via !== "iroh" && accept.includes("text/html"))
      return c.redirect(`/login/?next=${encodeURIComponent(uri)}`, 302)
    return c.json({ error: "unauthorized" }, 401)
  })

  // ---- device pairing over iroh ----------------------------------------------------------

  app.post("/api/devices/pair/redeem", bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const via = c.get("via")
    const irohId = c.req.header("x-iroh-remote-id")
    if (via !== "iroh" || !irohId) return c.json({ error: "Pairing works only over iroh" }, 400)
    // Ends up in the gateway's allow list; a malformed id would make the reload fail silently.
    if (!/^[0-9a-f]{64}$/.test(irohId)) return c.json({ error: "Malformed endpoint id" }, 400)
    if (!limiter.attempt(`pair:${irohId}`) || !pairLimiter.attempt("pair"))
      return c.json({ error: "Too many attempts" }, 429)
    const parsed = Redeem.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "code required" }, 400)
    const device = await devices.redeem(parsed.data.code, irohId, parsed.data.name)
    if (!device) return c.json({ error: "Pairing code invalid or expired" }, 401)
    return c.json({ ok: true, device: { id: device.id, name: device.name }, person: device.person })
  })

  signInRoutes(app, {
    ...{ auth, members, signIn, door, limiter, clientKey },
    startSession: (c, person) => {
      const session = auth.createSession(person, true)
      const { value, ...opts } = sessionCookie(c.get("via"), session.token, session.maxAgeSeconds)
      setCookie(c, SESSION_COOKIE, value, opts)
    },
  })

  if (config.boxes) peerRoutes(app, peers)

  // ---- oRPC ------------------------------------------------------------------------------

  app.use("/api/rpc/*", bodyLimit({ maxSize: 1024 * 1024 }), async (c, next) => {
    const via = c.get("via")
    const identity = await auth.resolve({
      via,
      headers: c.req.raw.headers,
      sessionToken: getCookie(c, SESSION_COOKIE),
    })
    // An unpaired iroh client never reaches procedures (the gateway only admits pairing paths
    // while a window is open; this is the second line of defence).
    if (!identity && c.req.path === "/api/rpc/devices/add") {
      const isSuspended = await auth.isSuspendedAtEdge(via, c.req.raw.headers)
      const { reason, status, message } = new SignInRefused("suspended")
      if (isSuspended)
        return c.json({ json: { defined: false, code: reason, status, message } }, 409)
    }
    if (via === "iroh" && !identity) return c.json({ error: "unauthorized" }, 401)
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/api/rpc",
      context: { identity, via },
    })
    if (matched) return response
    await next()
  })

  const signedIn = (c: Context<Env>) =>
    auth.resolve({
      via: c.get("via"),
      headers: c.req.raw.headers,
      sessionToken: getCookie(c, SESSION_COOKIE),
    })

  /** For the routes that are no procedures. Answers when the request may not go on. */
  const guard = async (c: Context<Env>, access: Access, changes: boolean) => {
    const caller = await signedIn(c)
    if (!caller) return { answer: c.json({ error: "unauthorized" }, 401) }
    const refused = await gate.refusal(caller, access, { changes })
    return refused ? { answer: missing(c, refused) } : { caller }
  }

  app.get("/api/download", async (c) => {
    const { answer, caller } = await guard(c, PLAIN_ACCESS["/api/download"], false)
    if (answer) return answer
    activity.record(actorOf(caller), "data/download")
    log.info({ via: c.get("via") }, "download of the box's work")
    const day = new Date().toISOString().slice(0, 10)
    return c.body(await archive.download(c.req.raw.signal), 200, {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="agentbox-${day}.tar.gz"`,
    })
  })

  app.post("/api/restore", async (c) => {
    const { answer, caller } = await guard(c, PLAIN_ACCESS["/api/restore"], true)
    if (answer) return answer
    const { body, signal } = c.req.raw
    if (!body) return c.json({ error: "Choose a file" }, 400)
    log.info({ via: c.get("via") }, "restoring a download")
    activity.record(actorOf(caller), "data/restore")
    try {
      return c.json({ ok: true, failed: await archive.restore(body, signal) })
    } catch (err) {
      log.warn({ err: (err as Error).message.slice(0, 200) }, "restore failed")
      if (err instanceof NotAnArchive) return c.json({ error: err.message }, 400)
      return c.json({ error: "Could not bring everything back" }, 500)
    }
  })

  // ---- connectors ------------------------------------------------------------------------

  // The service sends the owner's browser back here. It comes without our cookie (another site
  // sends it), so the one time `state` is what counts.
  app.get(CALLBACK_PATH, async (c) => {
    const via = c.get("via")
    if (via === "iroh" && !(await signedIn(c))) return c.text("Not paired", 401)
    if (!limiter.attempt(`connect:${clientKey(c)}`)) return c.text("Too many attempts", 429)
    c.header("Cache-Control", "no-store")
    c.header("Referrer-Policy", "no-referrer")
    try {
      await logins.finish(c.req.query())
      return c.html(connectPage(true))
    } catch (err) {
      log.warn({ err: (err as Error).message.slice(0, 200) }, "sign in of a connector failed")
      return c.html(connectPage(false), 400)
    }
  })

  // Ace and the coding agents reach the connected services through this, on the box itself only.
  app.all(`${RELAY_PATH}/:name`, async (c) => {
    if (c.get("via") !== "direct") return c.text("Not found", 404)
    const target = connectors.caller(c.req.header("authorization"))
    if (!target) return c.text("Unauthorized", 403)
    const item = toolkit.connectorFor(c.req.param("name"), target)
    if (!item) return c.text("This connection is not there for you.", 404)
    return connectors.relay(item, target, c.req.raw)
  })

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404))

  // ---- static UI -------------------------------------------------------------------------

  app.get("*", async (c) => {
    if (
      c.get("via") === "iroh" &&
      !(await auth.resolve({ via: "iroh", headers: c.req.raw.headers, sessionToken: undefined }))
    ) {
      // Unpaired iroh clients see nothing but the pairing endpoint.
      if (!PAIR_PATHS.includes(c.req.path)) return c.text("Not paired", 401)
    }
    // After the claim, /setup says that the box has an owner. A hosted box never had this page.
    if (c.req.path.startsWith("/setup") && !setupOpen()) {
      if (!serveStatic || cloudMode(config.cloud)) return c.text("Not found", 404)
      const page = await serveStatic(c.req.path)
      return new Response(page.body, { status: 404, headers: page.headers })
    }
    return serveStatic
      ? serveStatic(c.req.path)
      : c.text("UI is served by `next dev` on http://localhost:3100 in development.", 404)
  })

  return app
}

/** A 409, because the apps sign the device out on a 403. */
const missing = (c: Context<Env>, error = MISSING_RIGHT_TEXT) =>
  c.req.header("accept")?.includes("text/html")
    ? c.text(error, MISSING_RIGHT_STATUS)
    : c.json({ error, code: MISSING_RIGHT }, MISSING_RIGHT_STATUS)

/**
 * Rate-limit key: the real peer. Caddy replaces X-Forwarded-For only for LAN clients (`via` is
 * proven by the proxy secret); loopback clients (SSH tunnel, agents, the iroh gateway) pass theirs
 * through unchanged, so they are keyed on the socket address and share one budget per listener.
 */
function clientKey(c: Context<Env>) {
  const via = c.get("via")
  const xff = c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
  if (via === "lan" && xff) return `lan:${xff}`
  let peer = "unknown"
  try {
    peer = getConnInfo(c).remote.address ?? peer
  } catch {} // no Bun server in env (tests)
  return `${via}:${peer}`
}

function isLoopbackHost(host: string, config: Config) {
  const ports = [String(config.port)]
  if (config.mode === "development") ports.push("3100")
  return ports.some((p) => host === `127.0.0.1:${p}` || host === `localhost:${p}`)
}
