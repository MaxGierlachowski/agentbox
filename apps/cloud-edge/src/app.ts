import { EDGE_OPEN_PATH, type EdgeIdentity } from "@workspace/cloud-contract"
import type { Server, WebSocketHandler } from "bun"
import { ACCESS_CHECK_MS, type AccessCheck, accessCheck } from "./access"
import type { BoxClient, Connect } from "./boxes"
import type { Config } from "./config"
import { deviceRoutes, type HostLookup, hostLookup } from "./device"
import { requestHeaders, responseHeaders, sameOrigin } from "./headers"
import { IDENTITY_HEADER, type Keys } from "./keys"
import {
  openTicketReader,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  type Session,
  sessions,
} from "./session"

export interface SocketData {
  user: Session
  recheck?: ReturnType<typeof setInterval>
  box: BoxClient
  path: string
  headers: Headers
  protocols: string[]
  remote?: WebSocket
  /** Messages from the browser until the box's side is open. */
  queue: (string | Buffer)[]
}

const MAX_QUEUED = 256
const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer" }

const cookie = (value: string, maxAge: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`

const readCookie = (req: Request) =>
  req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`))?.[1]

/** 1005, 1006 and 1015 are reported by the browser API but may not be sent. */
const closeCode = (code: number) => ([1005, 1006, 1015].includes(code) ? 1000 : code)

export function createEdge(
  cfg: Config,
  keys: Keys,
  connect: Connect,
  mayOpen: AccessCheck = accessCheck(cfg.APP_URL),
  boxAt: HostLookup = hostLookup(cfg.APP_URL),
) {
  const readTicket = openTicketReader(cfg)
  const device = deviceRoutes(cfg, keys, connect, mayOpen, boxAt)
  const session = sessions(keys.session)
  const boxesPage = `${cfg.APP_URL}/boxes`

  /** The edge's own host: health, and the iroh identity the control plane pins on a new box. */
  function ownHost(pathname: string) {
    if (pathname === "/healthz") return new Response("ok")
    const boxId = pathname.match(/^\/boxes\/([\w-]{1,128})\/identity$/)?.[1]
    if (!boxId) return new Response("Not found", { status: 404 })
    return Response.json({ endpointId: keys.irohEndpointId(boxId) } satisfies EdgeIdentity)
  }

  async function open(url: URL, host: string) {
    const ticket = await readTicket(url.searchParams.get("ticket") ?? "", host)
    // Used or expired, for example after "back": the panel makes a new one.
    if (!ticket) return Response.redirect(boxesPage, 302)
    const token = await session.create(ticket, host)
    return new Response(null, {
      status: 303,
      headers: {
        ...NO_STORE,
        location: ticket.path,
        "set-cookie": cookie(token, SESSION_TTL_SECONDS),
      },
    })
  }

  function signIn(req: Request) {
    const isPage = req.method === "GET" && req.headers.get("accept")?.includes("text/html")
    if (isPage) return Response.redirect(boxesPage, 302)
    return Response.json({ error: "Open the box from the panel." }, { status: 401 })
  }

  async function headersFor(req: Request, user: Session) {
    const headers = requestHeaders(req.headers)
    headers.set(IDENTITY_HEADER, await keys.signIdentity(user))
    return headers
  }

  /** Ends a long answer (a chat that streams) once the member lost access. */
  function untilRemoved(body: ReadableStream<Uint8Array>, user: Session, gone: AbortSignal) {
    const removed = new AbortController()
    const timer = setInterval(async () => {
      if (!(await mayOpen(user))) removed.abort()
    }, ACCESS_CHECK_MS)
    const stop = () => clearInterval(timer)
    const signal = AbortSignal.any([gone, removed.signal])
    signal.addEventListener("abort", stop)
    return body.pipeThrough(new TransformStream({ flush: stop }), { signal })
  }

  async function forward(req: Request, path: string, user: Session) {
    const send = async () => {
      const box = await connect(user)
      const headers = await headersFor(req, user)
      const { method, body, signal } = req
      return box.fetch(path, { method, headers, body, signal, redirect: "manual" })
    }
    // After a reboot of the box the old connection fails once; a read is safe to repeat.
    const canRepeat = req.method === "GET" || req.method === "HEAD"
    const res = await send().catch((err) => {
      if (canRepeat && !req.signal.aborted) return send()
      throw err
    })
    const body = user.member && res.body ? untilRemoved(res.body, user, req.signal) : res.body
    return new Response(body, { status: res.status, headers: responseHeaders(res.headers) })
  }

  async function upgrade(req: Request, path: string, user: Session, server: Server<SocketData>) {
    const protocols = (req.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
    const data: SocketData = {
      user,
      box: await connect(user),
      path,
      headers: await headersFor(req, user),
      protocols,
      queue: [],
    }
    const headers = protocols[0] ? { "sec-websocket-protocol": protocols[0] } : undefined
    if (server.upgrade(req, { data, headers })) return
    return new Response("WebSocket upgrade failed", { status: 400 })
  }

  async function fetch(req: Request, server: Server<SocketData>) {
    const url = new URL(req.url)
    const host = (req.headers.get("host") ?? "").toLowerCase()
    if (host === cfg.BOX_DOMAIN) return ownHost(url.pathname)
    if (!host.endsWith(`.${cfg.BOX_DOMAIN}`)) return new Response("Not found", { status: 404 })
    if (url.pathname === EDGE_OPEN_PATH) return open(url, host)
    const answer = await device(req, url.pathname, host)
    if (answer) return answer

    const user = await session.read(readCookie(req) ?? "", host)
    if (!user || !(await mayOpen(user))) return signIn(req)
    const isWebSocket = req.headers.get("upgrade")?.toLowerCase() === "websocket"
    if (!sameOrigin(req, host, isWebSocket))
      return new Response("Cross-origin request refused", { status: 403 })

    const path = `${url.pathname}${url.search}`
    try {
      if (isWebSocket) return await upgrade(req, path, user, server)
      const res = await forward(req, path, user)
      if (url.pathname === "/auth/logout") res.headers.append("set-cookie", cookie("", 0))
      return res
    } catch (err) {
      console.warn(`box ${user.boxId} not reachable: ${(err as Error).message}`)
      return new Response("Your box is not reachable right now. Try again in a minute.", {
        status: 502,
        headers: NO_STORE,
      })
    }
  }

  const websocket: WebSocketHandler<SocketData> = {
    open(ws) {
      const { box, path, headers, protocols, queue, user } = ws.data
      const remote = box.websocket(path, { protocols, headers })
      remote.binaryType = "arraybuffer"
      ws.data.remote = remote
      remote.onopen = () => {
        for (const message of queue.splice(0)) remote.send(message)
      }
      remote.onmessage = ({ data }) =>
        ws.send(typeof data === "string" ? data : new Uint8Array(data))
      remote.onclose = ({ code, reason }) => ws.close(closeCode(code), reason)
      remote.onerror = () => ws.close(1011, "box not reachable")
      if (user.member)
        ws.data.recheck = setInterval(async () => {
          if (!(await mayOpen(user))) ws.close(1008, "no access")
        }, ACCESS_CHECK_MS)
    },
    message(ws, message) {
      const { remote, queue } = ws.data
      if (remote?.readyState === WebSocket.OPEN) remote.send(message)
      else if (queue.push(message) > MAX_QUEUED) ws.close(1013, "box not ready")
    },
    close(ws) {
      clearInterval(ws.data.recheck)
      ws.data.remote?.close()
    },
  }

  return { fetch, websocket }
}
