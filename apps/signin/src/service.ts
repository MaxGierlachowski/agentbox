import type { AskBox } from "./box"
import type { Config } from "./config"
import { wrongTries } from "./tries"

/** The two ways of packages/contract/src/signin.ts, `SERVICE_KEY_PATHS`. A test compares them. */
export const WAYS: Record<string, "GET" | "POST"> = {
  "/.well-known/agentbox": "GET",
  "/api/signin": "POST",
}
/** What the box answers by itself. Everything else, above all a 401 or 403, would sign an app out. */
const PASSED_ON = [200, 400, 409, 413, 429]
export const MAX_BODY = 8 * 1024

const HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST",
  "access-control-allow-headers": "content-type",
  "access-control-expose-headers": "Retry-After",
  "access-control-max-age": "86400",
  "cache-control": "no-store",
}
const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...HEADERS, ...headers } })

const wait = (seconds: number) =>
  json({ error: "Too many tries. Wait a while.", reason: "wait" }, 429, {
    "retry-after": String(seconds),
  })

/**
 * Passes signing in on to the box and keeps nothing. It never logs a request: they hold passwords.
 * `address` is where the request came from, when no proxy says so.
 */
export function createService(cfg: Config, askBox: AskBox, tries = wrongTries()) {
  async function passOn(path: string, init: RequestInit) {
    const res = await askBox(path, init)
    const answer: unknown = await res.json().catch(() => null)
    if (!answer || !PASSED_ON.includes(res.status)) throw new Error(`the box said ${res.status}`)
    const retryAfter = res.headers.get("retry-after")
    return json(answer, res.status, retryAfter ? { "retry-after": retryAfter } : {})
  }

  async function signIn(req: Request, address: string) {
    const body = await req.text()
    const seconds = tries.start(address)
    if (seconds) return wait(seconds)
    const headers = { "content-type": "application/json" }
    let isWrong = false
    try {
      const res = await passOn("/api/signin", { method: "POST", headers, body })
      isWrong = res.status === 400
      return res
    } finally {
      if (!isWrong) tries.giveBack(address)
    }
  }

  return async (req: Request, address: string): Promise<Response> => {
    const url = new URL(req.url)
    if (url.pathname === "/" && req.method === "GET") {
      const server = new URLSearchParams({ server: req.headers.get("host") ?? url.host })
      return Response.redirect(`${cfg.WEB_APP_URL.replace(/\/$/, "")}/#${server}`, 302)
    }
    const method = WAYS[url.pathname]
    if (!method) return new Response("Not found", { status: 404 })
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS })
    if (req.method !== method) return json({ error: "Method not allowed." }, 405)
    try {
      // The proxy in front adds the last one, the others are only claimed.
      const client = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || address
      if (method === "POST") return await signIn(req, client)
      // With `check` the box finds out whether its domain leads here.
      const check = url.searchParams.get("check")?.slice(0, 100)
      const query = check ? `?${new URLSearchParams({ check })}` : ""
      return await passOn(url.pathname + query, { method })
    } catch (err) {
      console.warn(`could not ask the box: ${(err as Error).message}`)
      return json({ error: "Your box is not reachable right now. Try again in a minute." }, 502)
    }
  }
}
