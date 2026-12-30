import {
  BOX_REFUSAL_STATUS,
  type BoxRefusal,
  PEER_LIMITS,
  PEER_VERSION,
  PeerHello,
  PeerJoin,
  PeerLook,
  PeerReveal,
  readPeerMessage,
} from "@workspace/contract"
import type { Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { RateLimiter } from "../auth/auth"
import type { Env } from "../server/env"
import type { Peer } from "./book"
import { BoxRefused } from "./refusal"
import type { PeerService } from "./service"

const PEER = "/api/peer"
const INTERNAL = "/api/internal/boxes"
const MINUTE_MS = 60_000

export const isPeerPath = (path: string) => path === PEER || path.startsWith(`${PEER}/`)

const small = bodyLimit({ maxSize: 16 * 1024 })
/** JSON can take six characters for one of a text. */
const large = bodyLimit({ maxSize: PEER_LIMITS.messages * PEER_LIMITS.text * 6 })
const Versioned = z.object({ v: z.number().int().min(1) })
const Messages = Versioned.extend({ messages: z.array(z.unknown()).max(PEER_LIMITS.messages) })
/** `BoxSend` */
const Send = z.object({ connection: z.string().max(100), message: z.unknown() })

const json = (c: Context<Env>) => c.req.json().catch(() => null)
const refuse = (c: Context<Env>, reason: BoxRefusal) => {
  const { message } = new BoxRefused(reason)
  return c.json({ error: message, reason }, BOX_REFUSAL_STATUS)
}
const invalid = (c: Context<Env>) => c.json({ error: "invalid" }, 400)

/**
 * What other boxes reach, and the way between the two servers of this box (ADR 0028). That a key may only be here at
 * all is checked at the top of server/app.ts. Nothing of a request goes into a log.
 */
export function peerRoutes(app: Hono<Env>, peers: PeerService) {
  // Both sides are machines: far more than they need, but no flood.
  const linkLimiter = new RateLimiter(30, MINUTE_MS)
  const boxLimiter = new RateLimiter(120, MINUTE_MS)
  const keyOf = (c: Context<Env>) => c.req.header("x-iroh-remote-id") ?? ""

  /** For the holder of a link. */
  const withLink = <T extends { v: number }>(
    path: string,
    schema: z.ZodType<T>,
    answer: (given: T) => unknown,
  ) =>
    app.post(`${PEER}/${path}`, small, async (c) => {
      if (!linkLimiter.attempt(keyOf(c))) return c.json({ error: "Too many attempts" }, 429)
      const body = await json(c)
      if ((Versioned.safeParse(body).data?.v ?? 0) > PEER_VERSION) return refuse(c, "outdated")
      const parsed = schema.safeParse(body)
      if (!parsed.success) return invalid(c)
      try {
        return c.json((await answer(parsed.data)) as object)
      } catch (err) {
        if (err instanceof BoxRefused) return refuse(c, err.reason)
        throw err
      }
    })

  withLink("look", PeerLook, ({ code }) => peers.lookedAt(code))
  withLink("join", PeerJoin, (given) => peers.joined(given))
  withLink("reveal", PeerReveal, (given) => peers.revealed(given))

  /** For a connected box. The state counts at every request, whatever the gateway still lets through. */
  const connected = <T extends { v: number }>(
    path: string,
    limit: typeof small,
    schema: z.ZodType<T>,
    states: Peer["state"][],
    answer: (row: Peer, given: T) => unknown,
  ) =>
    app.post(`${PEER}/${path}`, limit, async (c) => {
      const key = keyOf(c)
      if (!boxLimiter.attempt(key)) return c.json({ error: "Too many requests" }, 429)
      const body = await json(c)
      if ((Versioned.safeParse(body).data?.v ?? 0) > PEER_VERSION) return refuse(c, "outdated")
      const parsed = schema.safeParse(body)
      if (!parsed.success) return invalid(c)
      // Read last: it may have ended while the body came in.
      const row = peers.book.byKey(key)
      if (!row) return c.json({ error: "not found" }, 404)
      if (row.state === "ended" && !states.includes("ended")) {
        peers.toldOfEnd(row)
        return c.json({ error: "This connection has ended.", reason: "ended" }, 410)
      }
      if (!states.includes(row.state))
        return c.json({ error: "Nobody has confirmed this connection yet." }, 409)
      return c.json(((await answer(row, parsed.data)) as object | undefined) ?? { ok: true })
    })

  connected("ready", small, Versioned, ["waiting", "active"], (row) => peers.readied(row))
  connected("hello", small, PeerHello, ["active"], (row, given) => peers.greeted(row, given))
  connected("messages", large, Messages, ["active"], async (row, { messages }) => ({
    results: await peers.received(row, messages),
  }))
  connected("end", small, Versioned, ["confirm", "waiting", "active", "ended"], (row) =>
    peers.leftBy(row),
  )

  // Only agentbox-ui knows the secret, and Caddy always says where a request came in.
  app.use(`${INTERNAL}/*`, async (c, next) => {
    const isUi = c.get("via") === "local" && c.req.header("x-agentbox-via") === undefined
    return isUi ? next() : c.json({ error: "not found" }, 404)
  })

  app.get(INTERNAL, (c) => c.json({ connections: peers.linked() }))

  app.post(`${INTERNAL}/send`, large, async (c) => {
    const given = Send.safeParse(await json(c)).data
    const message = readPeerMessage(given?.message)
    if (!given || !message) return invalid(c)
    if (!peers.send(given.connection, message))
      return c.json({ error: "This connection is not active." }, 409)
    return c.json({ ok: true })
  })
}
