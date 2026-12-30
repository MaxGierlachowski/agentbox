import {
  BOX_INVITE_KEY_PATHS,
  BOX_KEY_PATHS,
  INVITE_KEY_PATHS,
  JoinLook,
  JoinPassword,
  JoinRedeem,
  SIGN_IN_PATHS,
  SignInRequest,
  type SignInServer,
} from "@workspace/contract"
import type { Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { cors } from "hono/cors"
import type { Auth, RateLimiter } from "../auth/auth"
import { type KeyKind, OthersDevice } from "../devices/service"
import { LinkRefused } from "../members/links"
import { LoginTaken, type MembersService } from "../members/service"
import type { Env } from "../server/env"
import type { Door } from "./door"
import { type SignIn, SignInRefused } from "./service"

export const isSignInPath = (path: string) => (SIGN_IN_PATHS as readonly string[]).includes(path)
/** As agentbox sees them: Caddy takes `/hermes` away. */
const JOIN_PATHS = INVITE_KEY_PATHS.map((path) => path.replace("/hermes", ""))
/** What the holder of a key that is no device reaches, and nothing else. */
export const KEY_PATHS: Record<KeyKind, readonly string[]> = {
  invite: JOIN_PATHS,
  service: SIGN_IN_PATHS,
  box: BOX_KEY_PATHS,
  boxInvite: BOX_INVITE_KEY_PATHS,
}

const small = bodyLimit({ maxSize: 8 * 1024 })
const FORM = "Check the form fields."
const MINUTE = 60

export interface SignInRoutes {
  auth: Auth
  members: MembersService
  signIn: SignIn
  door: Door
  limiter: RateLimiter
  clientKey: (c: Context<Env>) => string
  startSession: (c: Context<Env>, person: string) => void
}

/**
 * The ways in for people without a session or device: signing in and joining. Open, so they never answer 401 or
 * 403, on which the apps sign the device out, and nothing of a request goes into a log.
 */
export function signInRoutes(app: Hono<Env>, d: SignInRoutes) {
  const { auth, members, signIn, door, limiter, clientKey } = d
  // Every web app may ask. Cookies are neither read nor set here.
  const open = cors({ origin: "*", allowMethods: ["GET", "POST"], exposeHeaders: ["Retry-After"] })
  for (const path of SIGN_IN_PATHS) app.use(path, open)

  app.get("/.well-known/agentbox", (c) => {
    door.heard(c.req.query("check"), c.get("door"))
    c.header("Cache-Control", "no-store")
    return c.json({ v: 1, kind: "box", name: members.team().name } satisfies SignInServer)
  })

  /** Who asks, for the limits. Paired devices and the own network go on when somebody tries from outside. */
  const from = (c: Context<Env>) => {
    const irohId = c.get("via") === "iroh" ? (c.req.header("x-iroh-remote-id") ?? null) : null
    const device = auth.deviceFor(irohId)
    if (device && device.kind !== "edge") return { place: `device ${device.id}`, irohId }
    return { place: irohId || c.get("door") ? "outside" : clientKey(c), irohId: null }
  }

  app.post("/api/signin", small, async (c) => {
    const parsed = SignInRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: FORM }, 400)
    try {
      const source = from(c)
      if (source.place !== "outside" && !limiter.attempt(`signin:${source.place}`))
        throw new SignInRefused("wait", MINUTE)
      return c.json(await signIn.signIn(parsed.data, source))
    } catch (err) {
      if (!(err instanceof SignInRefused)) throw err
      if (err.waitSeconds) c.header("Retry-After", String(err.waitSeconds))
      return c.json({ error: err.message, reason: err.reason }, err.status as 400)
    }
  })

  for (const path of JOIN_PATHS)
    app.use(path, small, async (c, next) => {
      // Looking first and trying a taken name again must fit.
      const key = c.req.header("x-iroh-remote-id") ?? clientKey(c)
      if (limiter.attempt(`${path}:${key}`)) return next()
      c.header("Retry-After", String(MINUTE))
      return c.json({ error: "Too many attempts. Wait a minute." }, 429)
    })

  const joining = async (c: Context<Env>, answer: () => Promise<Response> | Response) => {
    try {
      return await answer()
    } catch (err) {
      const { message } = err as Error
      if (err instanceof LinkRefused)
        return c.json({ error: message, reason: err.reason }, err.reason === "unknown" ? 404 : 410)
      if (err instanceof LoginTaken) return c.json({ error: message }, 409)
      if (err instanceof OthersDevice)
        return c.json({ error: message, reason: "other_person" }, 409)
      throw err
    }
  }

  app.post("/api/join/look", async (c) => {
    const parsed = JoinLook.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: FORM }, 400)
    return joining(c, () => c.json(members.look(parsed.data.code)))
  })

  app.post("/api/join/redeem", async (c) => {
    const parsed = JoinRedeem.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: FORM }, 400)
    const { device } = parsed.data
    // Without a device it is a browser, and over iroh no cookie counts.
    if (c.get("via") === "iroh" && !device) return c.json({ error: FORM }, 400)
    return joining(c, async () => {
      const person = await members.join(parsed.data)
      if (!device) d.startSession(c, person.id)
      return c.json({ ok: true, person, server: door.server() })
    })
  })

  app.post("/api/join/password", async (c) => {
    const parsed = JoinPassword.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: FORM }, 400)
    return joining(c, async () => {
      await members.newPassword(parsed.data.code, parsed.data.password)
      return c.json({ ok: true })
    })
  })
}
