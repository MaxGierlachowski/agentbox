// The edge role: `<slug>.<BOX_DOMAIN>` into that box over iroh (cloud-build.md §2, ADR 0016).
// No cookie yet: a hop through the api, which checks the cloud session and that the user owns the
// box. Then every request carries a fresh edge identity for the owner, never the edge's cookie.
import { issueEdgeIdentity } from "@workspace/box-cloud"
import { boxes, customers, type Db, users } from "@workspace/cloud-db"
import type { Server } from "bun"
import { eq } from "drizzle-orm"
import type { Config } from "../config"
import type { Log } from "../log"
import { type Clock, seconds } from "../runtime"
import {
  AUTHORIZE_PATH,
  cookieValue,
  EDGE_CALLBACK_PATH,
  EDGE_COOKIE,
  EDGE_COOKIE_SECONDS,
  EDGE_PREFIX,
  openSession,
  redeemCode,
  SLUG,
  safeNext,
  sealSession,
  sessionCookie,
} from "./login"
import { notFoundPage, page, statePage } from "./pages"
import { forwardHttp, requestHeaders, type WsData, websocketBridge, wsProtocols } from "./proxy"
import type { BoxTransport } from "./transport"

export interface EdgeDeps {
  config: Config
  db: Db
  clock: Clock
  log: Log
  /** EDGE_SIGNING_KEY: signs edge identities (and, derived, the edge cookie). */
  signingKey: string
  transport: BoxTransport
}

/** What the edge needs to know about a box; cached briefly, pages load many assets. */
interface Target {
  id: string
  state: string
  endpointId: string | null
  ownerId: string
  email: string
}

const BOX_CACHE_MS = 5_000
const IDENTITY_REUSE_MS = 30_000

/** A tiny TTL cache; expired entries go when it grows. */
function ttlCache<T>(ms: number, now: () => number) {
  const m = new Map<string, { v: T; until: number }>()
  return {
    get(k: string) {
      const e = m.get(k)
      return e && e.until > now() ? e.v : undefined
    },
    set(k: string, v: T) {
      if (m.size > 10_000) for (const [key, e] of m) if (e.until <= now()) m.delete(key)
      m.set(k, { v, until: now() + ms })
    },
  }
}

export function createEdge(e: EdgeDeps) {
  const { config, db, clock, log, transport } = e
  const now = () => clock.now().getTime()
  const targets = ttlCache<Target | null>(BOX_CACHE_MS, now)
  const identities = ttlCache<string>(IDENTITY_REUSE_MS, now)
  const suffix = `.${config.boxDomain}`
  const appUrl = config.appUrl

  async function target(slug: string) {
    const cached = targets.get(slug)
    if (cached !== undefined) return cached
    const [row] = await db
      .select({
        id: boxes.id,
        state: boxes.state,
        endpointId: boxes.endpointId,
        ownerId: users.id,
        email: users.email,
      })
      .from(boxes)
      .innerJoin(customers, eq(customers.id, boxes.customerId))
      .innerJoin(users, eq(users.id, customers.userId))
      .where(eq(boxes.slug, slug))
    const t = row && row.state !== "deleted" && row.state !== "destroying" ? row : null
    targets.set(slug, t)
    return t
  }

  /** Edge identity for the owner: 60 s, reused for 30 s so it always has 30 s left. */
  async function identity(t: Target) {
    const key = `${t.id}:${t.ownerId}`
    const cached = identities.get(key)
    if (cached) return cached
    const token = await issueEdgeIdentity({
      boxId: t.id,
      userId: t.ownerId,
      email: t.email,
      privateKey: e.signingKey,
      at: seconds(clock.now()),
    })
    identities.set(key, token)
    return token
  }

  function loginHop(req: Request, slug: string, url: URL) {
    // Only a page load can follow the hop; fetches and sockets get a plain 401.
    if (req.method !== "GET" || req.headers.get("upgrade"))
      return new Response("Sign in again: reload the page.", { status: 401 })
    const next = `${url.pathname}${url.search}`
    const to = `${appUrl}${AUTHORIZE_PATH}?box=${encodeURIComponent(slug)}&next=${encodeURIComponent(next)}`
    return redirect(to)
  }

  async function callback(url: URL, t: Target) {
    const code = url.searchParams.get("code")
    const next = safeNext(url.searchParams.get("next"))
    const row = code && next ? await redeemCode(db, clock.now(), code) : null
    if (!row || !next || row.boxId !== t.id || row.userId !== t.ownerId) {
      log.warn("edge.code_rejected", { box_id: t.id })
      return page({
        status: 400,
        title: "This link has expired",
        text: "Open your box again from your boxes.",
        appUrl,
      })
    }
    const value = sealSession(
      { box: t.id, user: t.ownerId, exp: seconds(clock.now()) + EDGE_COOKIE_SECONDS },
      e.signingKey,
    )
    const res = redirect(next)
    res.headers.append("set-cookie", sessionCookie(value))
    log.info("edge.signed_in", { box_id: t.id, user_id: t.ownerId })
    return res
  }

  async function fetch(req: Request, server: Server<WsData>): Promise<Response | undefined> {
    const url = new URL(req.url)
    const host = url.hostname.toLowerCase()
    // The load balancer's health check addresses the task, not a box.
    if (!host.endsWith(suffix))
      return url.pathname === "/healthz" ? new Response("ok") : notFoundPage(appUrl)
    const slug = host.slice(0, -suffix.length)
    const t = SLUG.test(slug) ? await target(slug) : null
    if (!t) return notFoundPage(appUrl)
    if (url.pathname === EDGE_CALLBACK_PATH) return callback(url, t)
    if (url.pathname.startsWith(EDGE_PREFIX)) return notFoundPage(appUrl)

    const s = openSession(
      cookieValue(req.headers.get("cookie"), EDGE_COOKIE),
      e.signingKey,
      seconds(clock.now()),
    )
    if (!s || s.box !== t.id || s.user !== t.ownerId) return loginHop(req, slug, url)
    if (t.state !== "ready" || !t.endpointId) return statePage(t.state, appUrl)

    // Other boxes are same-site, so SameSite does not stop them: the origin must be this box's.
    const origin = req.headers.get("origin")
    const ownOrigin = `https://${host}`
    const upgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket"
    if (upgrade ? origin !== ownOrigin : origin && origin !== ownOrigin)
      return new Response("Cross-origin request refused", { status: 403 })

    const path = `${url.pathname}${url.search}`
    const headers = requestHeaders(req.headers, await identity(t))
    if (upgrade) {
      const protocols = wsProtocols(req)
      const data: WsData = { endpointId: t.endpointId, path, headers, protocols, queue: [] }
      const ok = server.upgrade(req, {
        data,
        headers: protocols[0] ? { "Sec-WebSocket-Protocol": protocols[0] } : undefined,
      })
      return ok ? undefined : new Response("WebSocket upgrade failed", { status: 400 })
    }
    try {
      return await forwardHttp(transport, t.endpointId, req, path, headers)
    } catch (err) {
      if (req.signal.aborted) return new Response(null, { status: 499 })
      log.warn("edge.box_unreachable", { box_id: t.id, error: String(err) })
      return page({
        status: 502,
        title: "Your box does not answer",
        text: "It may be restarting. Try again in a minute.",
        appUrl,
        refresh: 15,
      })
    }
  }

  return { fetch, websocket: websocketBridge(transport) }
}

function redirect(location: string) {
  return new Response(null, {
    status: 302,
    headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  })
}
