/**
 * In-memory fake of the agentbox server for UI development and Playwright tests.
 *
 *   bun run --cwd e2e mock                     # 127.0.0.1:7799, fresh box (unclaimed)
 *   MOCK_PRESET=onboarded bun run --cwd e2e mock
 *   AGENTBOX_API=http://127.0.0.1:7799 bun run --cwd apps/web dev
 *
 * Implements the full oRPC contract, also below `/hermes/api/box/` as on the box, plus the plain
 * cookie routes. Test helpers live under `/__mock/*`: reset, simulate a device redeeming a code, and
 * `POST /__mock/as {"person":"person_mia"}`, which signs in as somebody of `MOCK_PRESET=team`; with
 * `{"device":"dev_laptop"}` as the person of this paired device, like the app over iroh.
 *
 * Connected boxes follow `BOXES_ON`; `POST /__mock/reset {"preset":"team","boxes":false}` turns them off (see boxes.ts).
 * `POST /__mock/boxes {"id","does"}` plays the other box: `join`, `confirm`, `reject`, `end`, `off`, `on`.
 *
 * `MOCK_SERVER=cloud` answers `/api/signin` like Agentbox Cloud (see sign-in.ts). There
 * `POST /__mock/connect {"code","person"}` confirms a sign in in the browser.
 */
import { RPCHandler } from "@orpc/server/fetch"
import { type AiStatus, BOX_ROUTES, ClaimRequest } from "@workspace/contract"
import { otherBox } from "./boxes"
import {
  type Answer,
  addDevice,
  createTeam,
  DEMO_INVITE,
  DEMO_RESET,
  join,
  OWNER_ID,
  ownerOf,
  personFor,
} from "./members"
import { createRouter } from "./router"
import {
  addThroughEdge,
  confirmInBrowser,
  finishInBrowser,
  signIn,
  signInServer,
  startInBrowser,
} from "./sign-in"
import {
  CLAIM_OTP,
  createState,
  DEMO_PASSWORD,
  type MockState,
  type Preset,
  RESET_OTP,
} from "./state"

const PORT = Number(process.env.MOCK_PORT ?? 7799)
const COOKIE = "agentbox_session"

let state: MockState = createState((process.env.MOCK_PRESET as Preset) ?? "fresh")
if (process.env.MOCK_SERVER === "cloud") state.signIn.server = "cloud"
const rpc = new RPCHandler(createRouter(() => state))

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers })

const readCookie = (req: Request) =>
  req.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1) ?? null

/** Signing in is open for every origin and never uses a cookie. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-expose-headers": "retry-after",
}

/** `POST` routes to sign in on a new device; those of the Cloud only while the mock plays it. */
function signInAnswer(req: Request, path: string, input: unknown): Answer | null {
  const { host, origin } = new URL(req.url)
  if (path === "/api/signin") return signIn(state, input, host, readCookie(req))
  if (state.signIn.server !== "cloud") return null
  if (path === "/api/signin/start") return startInBrowser(state, input, origin)
  if (path === "/api/signin/finish") return finishInBrowser(state, input, host)
  return path === "/.edge/device" ? addThroughEdge(state, input) : null
}

function newSession(remember?: boolean, person = OWNER_ID, device?: string) {
  const token = crypto.randomUUID()
  state.sessions.set(token, person)
  if (device) state.sessionDevices.set(token, device)
  const maxAge = remember ? 30 * 86400 : 12 * 3600
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>
  } catch {
    return {}
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "")

function page(title: string, content: string) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#f5f5f4;color:#1c1917}
.bar{display:flex;gap:6px;align-items:center;padding:8px 12px;background:#e7e5e4;border-bottom:1px solid #d6d3d1}
.dot{width:10px;height:10px;border-radius:50%;background:#a8a29e}.url{flex:1;margin-left:8px;background:#fff;border-radius:6px;padding:4px 10px;color:#57534e;font-size:12px}
main{padding:32px;max-width:640px;margin:auto}code{background:#e7e5e4;padding:2px 6px;border-radius:4px}</style></head>
<body>${content}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  )
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url)
    let path = url.pathname

    // ---- what Caddy lets agentbox-ui reach ----
    if (path.startsWith("/hermes/api/box/")) {
      if (!state.sessions.has(readCookie(req) ?? "")) return json({ error: "unauthorized" }, 401)
      const target = BOX_ROUTES[path.slice("/hermes/api/box/".length)]
      if (!target) return new Response("not found", { status: 404 })
      path = url.pathname = target
      req = new Request(url, req)
    }

    if (/^\/hermes\/api\/(join\/|signin$)/.test(path)) path = path.slice("/hermes".length)

    // ---- test helpers ----
    if (path === "/__mock/reset" && req.method === "POST") {
      const b = await body(req)
      state = createState(
        (str(b.preset) as Preset) || "fresh",
        typeof b.boxes === "boolean" ? b.boxes : undefined,
      )
      if (typeof b.runLineDelayMs === "number") state.runLineDelayMs = b.runLineDelayMs
      if (Array.isArray(b.failItems)) state.failItems = b.failItems.map(String)
      if (b.planForAce) state.ai.planForAce = b.planForAce as AiStatus["planForAce"]
      const owner = ownerOf(state)
      if (b.cloudOwner && owner) {
        state.cloudOwner = true
        Object.assign(owner, { source: "cloud", password: null })
      }
      Object.assign(state.signIn, b.signIn)
      if (b.probeError) state.probeError = str(b.probeError)
      return json({ ok: true })
    }
    if (path === "/__mock/state") return json({ ...state, sessions: state.sessions.size })
    if (path === "/__mock/as" && req.method === "POST") {
      const b = await body(req)
      const device = state.devices.find((d) => d.id === b.device)
      const person = device ? (device.person?.id ?? OWNER_ID) : str(b.person)
      if (!state.team.people.some((p) => p.id === person && p.status === "active"))
        return json({ error: "no such person" }, 404)
      return json({ ok: true }, 200, { "set-cookie": newSession(false, person, device?.id) })
    }
    if (path === "/__mock/pair" && req.method === "POST") {
      if (!state.pairing) return json({ error: "no pairing window" }, 409)
      const b = await body(req)
      const who = state.team.people.find((p) => p.id === state.pairing?.person?.id)
      if (!who) return json({ error: "no such person" }, 409)
      const irohId = crypto.randomUUID().replaceAll("-", "").repeat(2)
      addDevice(state, who, { irohId, name: str(b.name) || "Phone", kind: "phone" })
      state.pairing = null
      return json({ ok: true, person: { id: who.id, name: who.name } })
    }

    if (path === "/__mock/connect" && req.method === "POST") {
      const b = await body(req)
      const found = confirmInBrowser(state, str(b.code), str(b.person) || OWNER_ID)
      return json({ ok: found }, found ? 200 : 404)
    }

    // ---- what the other box does ----
    if (path === "/__mock/boxes" && req.method === "POST") {
      const box = otherBox(state, await body(req))
      return box ? json(box) : json({ error: "no such box" }, 404)
    }

    // ---- signing in on a new device ----
    if (path === "/.well-known/agentbox") return json(signInServer(state), 200, CORS)
    if (/^\/(api\/signin(\/\w+)?|\.edge\/device)$/.test(path)) {
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS })
      const answer = req.method === "POST" && signInAnswer(req, path, await body(req))
      if (answer) return json(answer.body, answer.status, { ...CORS, ...answer.headers })
    }

    // ---- plain cookie routes ----
    if (path === "/api/setup/status") return json({ claimed: state.claimed })
    if (/^\/api\/join\/(look|redeem|password)$/.test(path) && req.method === "POST") {
      const answer = join(state, path.slice("/api/join/".length), await body(req))
      const cookie = answer.session && newSession(false, answer.session)
      return json(answer.body, answer.status, cookie ? { "set-cookie": cookie } : {})
    }
    if (path === "/api/setup/claim" && req.method === "POST") {
      if (state.claimed) return json({ error: "not found" }, 404)
      const b = await body(req)
      const parsed = ClaimRequest.safeParse(b)
      if (!parsed.success) return json({ error: "Check the form fields." }, 400)
      if (str(b.otp).trim().toLowerCase().replaceAll(" ", "-") !== CLAIM_OTP)
        return json(
          {
            error:
              "This one-time code is wrong, used or expired. Run `sudo agentbox otp` for a new one.",
          },
          401,
        )
      state.claimed = true
      const { name, password, login, email = login } = parsed.data
      const isMail = email?.includes("@")
      state.team = createTeam({
        ...{ name, password },
        ...{ email: (isMail && email) || null, username: (!isMail && email) || null },
      })
      return json({ ok: true }, 200, { "set-cookie": newSession(Boolean(b.remember)) })
    }
    if (path === "/api/download")
      return new Response("download", { headers: { "content-type": "application/gzip" } })
    if (path === "/api/restore" && req.method === "POST")
      return (await req.text()) === "download"
        ? json({ ok: true })
        : json({ error: "This file is not a complete download from an Agentbox" }, 400)
    if (path === "/api/auth/login" && req.method === "POST") {
      const b = await body(req)
      const owner = ownerOf(state)
      if (!owner)
        return json(
          { error: "This box is not claimed yet. Open the setup link from the console." },
          409,
        )
      // Like the box: older pages send no name, then it is the owner.
      const who = str(b.login) ? personFor(state, str(b.login)) : owner
      if (who?.status !== "active" || !who.password || who.password !== str(b.password))
        return json({ error: b.login ? "Wrong name or password" : "Wrong password" }, 401)
      return json({ ok: true }, 200, { "set-cookie": newSession(Boolean(b.remember), who.id) })
    }
    if (path === "/api/auth/reset" && req.method === "POST") {
      const b = await body(req)
      const owner = ownerOf(state)
      if (str(b.password).length < 12)
        return json({ error: "Code and a password of 12+ characters required" }, 400)
      if (str(b.otp).trim().toLowerCase().replaceAll(" ", "-") !== RESET_OTP || !owner)
        return json({ error: "Wrong or expired code" }, 401)
      owner.password = str(b.password)
      return json({ ok: true })
    }
    if (path === "/auth/logout" && req.method === "POST") {
      const token = readCookie(req)
      if (token) state.sessions.delete(token)
      return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=; Path=/; Max-Age=0` })
    }

    // ---- oRPC ----
    if (path.startsWith("/api/rpc")) {
      const { matched, response } = await rpc.handle(req, {
        prefix: "/api/rpc",
        context: { session: readCookie(req) },
      })
      if (matched) return response
    }
    if (path.startsWith("/api/")) return json({ error: "not found" }, 404)

    // ---- stand-ins for the apps that share the origin ----
    if (path === "/hermes/onboarding")
      return page(
        "Introduction (mock)",
        `<main><h1>Meet Agentbox</h1><p>Mock stand-in for the animated introduction.</p>
<p><a href="${url.searchParams.has("setup") ? "/onboarding/" : "/hermes/"}">Get started</a></p></main>`,
      )
    if (path.startsWith("/hermes")) {
      const compose = url.searchParams.get("compose") ?? ""
      return page(
        "Agentbox (mock)",
        `<main><h1>Agentbox</h1><p>Mock stand-in. Composer prefilled with:</p>
<p data-testid="compose"><code>${Bun.escapeHTML(compose) || "(empty)"}</code></p></main>`,
      )
    }
    if (path.startsWith("/browser/stream")) {
      return page(
        "Browser (mock)",
        `<script>parent.postMessage({ action: "connection_state", value: "connected" }, "*")</script>
<div id="noVNC_container"></div><div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span>
<span class="url">https://github.com/login</span></div>
<main><h2>Sign in to GitHub</h2><p>This is a stand-in for the box's Chrome, streamed through KasmVNC at <code>/browser/</code>.</p></main>`,
      )
    }
    return new Response("Not found", { status: 404 })
  },
})

console.log(`agentbox mock server on http://${server.hostname}:${server.port}`)
console.log(`  preset: ${process.env.MOCK_PRESET ?? "fresh"}`)
console.log(`  claim:  http://localhost:3100/setup/#otp=${CLAIM_OTP}`)
console.log(`  reset:  ${RESET_OTP}  ·  password for claimed presets: ${DEMO_PASSWORD}`)
console.log(`  links (preset team): /join/#invite=${DEMO_INVITE}  /reset/#code=${DEMO_RESET}`)
