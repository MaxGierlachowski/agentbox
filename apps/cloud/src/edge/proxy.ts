// Forwarding a browser request into a box: which headers go in, which come back, and the
// WebSocket bridge. The same rules as `agentbox connect`, plus the edge's own cookie and identity.
import { EDGE_IDENTITY_HEADER } from "@workspace/box-cloud"
import type { ServerWebSocket } from "bun"
import { EDGE_COOKIE } from "./login"
import type { BoxTransport } from "./transport"

/**
 * Never forwarded: per-connection headers, what the transport sets itself, and what only the edge
 * or the box's own proxies may say (identity, iroh, forwarding). Origin and Referer were checked
 * against the box's origin here; the box sees another Host, so it would refuse them (CSRF check).
 */
const REQUEST_DROP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "host",
  "content-length",
  "expect",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-accept",
  "sec-websocket-protocol",
  "origin",
  "referer",
  "cookie",
  "forwarded",
  "x-real-ip",
])
const REQUEST_DROP_PREFIX = ["x-agentbox-", "x-iroh-", "x-forwarded-", "x-amzn-"]

const RESPONSE_DROP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "content-length",
  "set-cookie",
])

/** The Cookie header without the edge's cookie (the box never sees it). */
export function boxCookies(header: string | null) {
  const kept = (header ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p && p.split("=")[0]?.trim() !== EDGE_COOKIE)
  return kept.length ? kept.join("; ") : null
}

export function requestHeaders(headers: Headers, identity: string) {
  const out = new Headers()
  headers.forEach((v, k) => {
    if (!REQUEST_DROP.has(k) && !REQUEST_DROP_PREFIX.some((p) => k.startsWith(p))) out.set(k, v)
  })
  const cookie = boxCookies(headers.get("cookie"))
  if (cookie) out.set("cookie", cookie)
  out.set(EDGE_IDENTITY_HEADER, identity)
  return out
}

/**
 * The box's cookies pass unchanged, as long as they stay on its own host: one with a Domain
 * attribute would reach every other box (they share the parent domain), and the edge's cookie
 * name belongs to the edge.
 */
export function boxSetsCookie(setCookie: string) {
  const [pair, ...attrs] = setCookie.split(";")
  if (pair?.split("=")[0]?.trim() === EDGE_COOKIE) return false
  return !attrs.some((a) => a.trim().toLowerCase().startsWith("domain="))
}

export function responseHeaders(headers: Headers) {
  const out = new Headers()
  headers.forEach((v, k) => {
    if (!RESPONSE_DROP.has(k)) out.set(k, v)
  })
  for (const c of headers.getSetCookie()) if (boxSetsCookie(c)) out.append("set-cookie", c)
  return out
}

const NULL_BODY = new Set([101, 204, 205, 304])

/** HTTP into the box; request and response bodies stream (uploads, SSE). */
export async function forwardHttp(
  t: BoxTransport,
  endpointId: string,
  req: Request,
  path: string,
  headers: Headers,
) {
  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.body
  const res = await t.fetch(endpointId, path, {
    method: req.method,
    headers,
    body: hasBody ? req.body : undefined,
    redirect: "manual",
    signal: req.signal,
    // Streaming request bodies need it in fetch implementations that check.
    duplex: "half",
  })
  const empty = NULL_BODY.has(res.status) || req.method === "HEAD"
  if (empty) await res.body?.cancel().catch(() => {})
  return new Response(empty ? null : res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: responseHeaders(res.headers),
  })
}

export interface WsData {
  endpointId: string
  path: string
  headers: Headers
  protocols: string[]
  remote?: WebSocket
  queue: (string | Buffer)[]
  closed?: boolean
}

export function wsProtocols(req: Request) {
  return (req.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
}

// 1005, 1006 and 1015 describe a close, they cannot be sent.
const sendable = (code: number) => (code === 1005 || code === 1006 || code === 1015 ? 1000 : code)

/** Bridges the browser's WebSocket to one opened into the box (messages queue until it opens). */
export function websocketBridge(t: BoxTransport) {
  return {
    async open(ws: ServerWebSocket<WsData>) {
      const { endpointId, path, headers, protocols } = ws.data
      let remote: WebSocket
      try {
        remote = await t.websocket(endpointId, path, { protocols, headers })
      } catch {
        ws.close(1011, "box not reachable")
        return
      }
      if (ws.data.closed) return remote.close()
      remote.binaryType = "arraybuffer"
      ws.data.remote = remote
      remote.onopen = () => {
        for (const m of ws.data.queue) remote.send(m)
        ws.data.queue = []
      }
      remote.onmessage = (e) =>
        ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer))
      remote.onclose = (e) => ws.close(sendable(e.code), e.reason)
      remote.onerror = () => ws.close(1011, "upstream error")
    },
    message(ws: ServerWebSocket<WsData>, message: string | Buffer) {
      const remote = ws.data.remote
      if (remote?.readyState === WebSocket.OPEN) remote.send(message)
      else ws.data.queue.push(message)
    },
    close(ws: ServerWebSocket<WsData>) {
      ws.data.closed = true
      ws.data.remote?.close()
    },
  }
}
