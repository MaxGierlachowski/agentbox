import {
  EDGE_DEVICE_PATH,
  EdgeBox,
  EdgeDeviceRequest,
  networkOf,
  SIGN_IN_REFUSALS,
  SignedIn,
  type SignInReason,
  SignInRefusal,
  SignInServer,
} from "@workspace/cloud-contract"
import type { AccessCheck } from "./access"
import type { BoxClient, Connect } from "./boxes"
import type { Config } from "./config"
import { IDENTITY_HEADER, type Keys } from "./keys"
import { deviceTicketReader } from "./session"

/**
 * Signing in to the apps at the host of a box (packages/cloud-contract/src/signin.ts): open for every
 * origin, without a cookie, and never a 401 or 403. Nothing here logs a body.
 */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST",
  "access-control-allow-headers": "content-type",
  "access-control-expose-headers": "Retry-After",
  "access-control-max-age": "86400",
  "cache-control": "no-store",
}
const SERVER_PATH = "/.well-known/agentbox"
const PASSWORD_PATH = "/api/signin"
const MAX_BODY = 16 * 1024

const HOST_TTL_MS = 60_000
const TIMEOUT_MS = 10_000
const TRIES = { limit: 30, windowMs: 15 * 60_000 }

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, ...headers } })

const refuse = (reason: SignInReason, error: string, headers?: Record<string, string>) =>
  json({ error, reason } satisfies SignInRefusal, SIGN_IN_REFUSALS[reason], headers)

const needsUpdate = () =>
  refuse("update", "This box needs an update first. Open it in the browser.")
const ticketGone = () => refuse("ticket", "This sign in is no longer valid. Start again.")
const unreachable = () =>
  json({ error: "Your box is not reachable right now. Try again in a minute." }, 502)

/** Null when it is too large. Counts while it reads: a request need not say its length, and anybody may ask here. */
async function smallBody(req: Request) {
  if (!req.body) return ""
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of req.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > MAX_BODY) return null
    parts.push(part)
  }
  return Buffer.concat(parts).toString()
}

/** After a reboot of the box the old connection fails once. */
async function reach(connect: () => Promise<BoxClient>, path: string, init: RequestInit) {
  const send = async () =>
    (await connect()).fetch(path, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  return send().catch(send)
}

export type HostLookup = (host: string) => Promise<EdgeBox | null>

/** Asks the control plane which box lives at a host, at most once a minute. */
export function hostLookup(appUrl: string): HostLookup {
  const known = new Map<string, { until: number; box: Promise<EdgeBox | null> }>()
  return (host) => {
    const now = Date.now()
    for (const [key, { until }] of known) if (until <= now) known.delete(key)
    const last = known.get(host)
    if (last) return last.box
    const box = fetch(`${appUrl}/api/edge/box?${new URLSearchParams({ host })}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).then(async (res) => {
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`host lookup answered ${res.status}`)
      return EdgeBox.parse(await res.json())
    })
    known.set(host, { until: now + HOST_TTL_MS, box })
    box.catch(() => known.delete(host))
    return box
  }
}

/** Seconds to wait once somebody tried too often. */
function tryCounter() {
  const seen = new Map<string, { until: number; count: number }>()
  return (key: string) => {
    const now = Date.now()
    for (const [k, { until }] of seen) if (until <= now) seen.delete(k)
    const entry = seen.get(key) ?? { until: now + TRIES.windowMs, count: 0 }
    seen.set(key, entry)
    return ++entry.count > TRIES.limit ? Math.ceil((entry.until - now) / 1000) : 0
  }
}

export function deviceRoutes(
  cfg: Config,
  keys: Keys,
  connect: Connect,
  mayOpen: AccessCheck,
  boxAt: HostLookup,
) {
  const readTicket = deviceTicketReader(cfg)
  const tooMany = tryCounter()

  /** Adds the device of the ticket to the box, as the person of the ticket. */
  async function addDevice(body: string, host: string) {
    const input = EdgeDeviceRequest.safeParse(parsed(body))
    if (!input.success) return json({ error: "Invalid request." }, 400)
    const ticket = await readTicket(input.data.ticket, host)
    if (!ticket || !(await mayOpen(ticket, true))) return ticketGone()
    const res = await reach(() => connect(ticket), "/api/rpc/devices/add", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [IDENTITY_HEADER]: await keys.signIdentity(ticket),
      },
      body: JSON.stringify({ json: ticket.device }),
    })
    const answer = (parsed(await res.text()) as { json?: unknown } | null)?.json
    if (res.ok) return json(SignedIn.parse(answer))
    if (res.status === 404) return needsUpdate()
    const { code, message } = (answer ?? {}) as { code?: string; message?: string }
    if (code === "other_person" || code === "suspended") return refuse(code, message ?? code)
    throw new Error(`devices/add answered ${res.status}`)
  }

  /** What a box answers to people only it knows. A box from before this answers something else. */
  async function passOn(req: Request, path: string, body: string | undefined, host: string) {
    const box = await boxAt(host)
    if (!box) return json({ error: "There is no box at this address." }, 404)
    if (path === PASSWORD_PATH) {
      // Set by our Caddy. Per box, because behind a TCP proxy everybody has the same address.
      const ip = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? ""
      const wait = tooMany(`${host} ${networkOf(ip)}`)
      if (wait)
        return refuse("wait", "Too many tries. Wait a while and try again.", {
          "retry-after": String(wait),
        })
    }
    const headers = { "content-type": "application/json" }
    const res = await reach(() => connect(box), path, { method: req.method, headers, body })
    const answer = parsed(await res.text())
    const expected = path === PASSWORD_PATH ? SignedIn : SignInServer
    if (res.ok && expected.safeParse(answer).success) return json(answer)
    const refusal = SignInRefusal.safeParse(answer)
    if (!refusal.success) return needsUpdate()
    const wait = res.headers.get("retry-after")
    return refuse(refusal.data.reason, refusal.data.error, wait ? { "retry-after": wait } : {})
  }

  /** Null for every other request. */
  return async (req: Request, path: string, host: string): Promise<Response | null> => {
    const method = path === SERVER_PATH ? "GET" : "POST"
    if (![SERVER_PATH, PASSWORD_PATH, EDGE_DEVICE_PATH].includes(path)) return null
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS })
    if (req.method !== method) return json({ error: "Method not allowed." }, 405)
    try {
      const body = method === "POST" ? await smallBody(req) : undefined
      if (body === null) return json({ error: "Too large." }, 413)
      if (path === EDGE_DEVICE_PATH) return await addDevice(body ?? "", host)
      return await passOn(req, path, body, host)
    } catch (err) {
      console.warn(`sign in at ${host} failed: ${(err as Error).name}`)
      return unreachable()
    }
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
