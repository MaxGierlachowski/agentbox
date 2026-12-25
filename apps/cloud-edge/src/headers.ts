import { SESSION_COOKIE } from "./session"

/** Per-connection headers, and the ones the proxy or the WebSocket handshake sets itself. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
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
])

/** Headers only we or the box's own proxy may set, plus the ones checked here already. */
const isOurs = (name: string) =>
  /^(x-agentbox-|x-iroh-|x-forwarded-|forwarded$|origin$|referer$)/.test(name)

/** What the box gets to see of a browser's request. */
export function requestHeaders(from: Headers) {
  const out = new Headers()
  from.forEach((value, name) => {
    if (!HOP_BY_HOP.has(name) && !isOurs(name)) out.set(name, value)
  })
  const cookies = (from.get("cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${SESSION_COOKIE}=`))
  if (cookies.length) out.set("cookie", cookies.join("; "))
  else out.delete("cookie")
  return out
}

/** The box's answer. Its cookies stay on its own host: other boxes live on sibling subdomains. */
export function responseHeaders(from: Headers) {
  const out = new Headers()
  from.forEach((value, name) => {
    if (!HOP_BY_HOP.has(name) && name !== "set-cookie") out.append(name, value)
  })
  out.set("x-frame-options", "SAMEORIGIN")
  for (const cookie of from.getSetCookie())
    if (!cookie.startsWith(`${SESSION_COOKIE}=`))
      out.append("set-cookie", cookie.replace(/;\s*domain=[^;]*/gi, ""))
  return out
}

/**
 * Whether the browser made this request for a page of the box itself. The cookie alone does not
 * prove that: every box is a sibling subdomain, so SameSite treats them as one site.
 */
export function sameOrigin(req: Request, host: string, isWebSocket: boolean) {
  const origin = req.headers.get("origin")
  const isRead = req.method === "GET" || req.method === "HEAD"
  if (isWebSocket || !isRead) return origin === `https://${host}`
  if (origin && origin !== `https://${host}`) return false
  const site = req.headers.get("sec-fetch-site")
  if (!site || site === "same-origin" || site === "none") return true
  // Links from the panel or a mail are fine; embedding or fetching from another site is not.
  const dest = req.headers.get("sec-fetch-dest")
  if (dest === "document") return true
  // The app's service worker repeats such a page load with an empty destination. Only a browser
  // can send this mode; a frame looks the same, so X-Frame-Options below keeps other sites out.
  return dest === "empty" && req.headers.get("sec-fetch-mode") === "navigate"
}
