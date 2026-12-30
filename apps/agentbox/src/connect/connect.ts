import { existsSync, readFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import type { Relay, RelayInUse } from "@workspace/contract"
import type { ServerWebSocket } from "bun"
import pc from "picocolors"
import { createIrohFetch } from "./iroh"
import { join as joinTeam } from "./join"
import { parseLink } from "./link"

interface SavedBox {
  endpointId: string
  pairedAt: string
  /** Where the box was last met; missing: the public relays. */
  relay?: Relay
}

/** Stands for the box: what goes there travels over iroh. */
const ORIGIN = "https://box.iroh"

const configDir = () =>
  process.env.AGENTBOX_CONNECT_DIR ??
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "agentbox")

// Per-connection headers that must not be forwarded, plus the ones the tunnel sets itself.
const HOP_BY_HOP = new Set([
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
])

function forwardHeaders(headers: Headers) {
  const out = new Headers()
  headers.forEach((v, k) => {
    if (!HOP_BY_HOP.has(k.toLowerCase())) out.set(k, v)
  })
  // Already checked against this proxy's own origin; the box sees a different Host.
  out.delete("origin")
  out.delete("referer")
  // The browser unpacks what comes back, so the box may compress it.
  out.set("x-agentbox-compress", "1")
  return out
}

async function loadKey(dir: string) {
  const file = join(dir, "connect.key")
  if (existsSync(file)) return readFileSync(file, "utf8").trim()
  return null
}

function loadBoxes(dir: string): SavedBox[] {
  const file = join(dir, "boxes.json")
  if (!existsSync(file)) return []
  return JSON.parse(readFileSync(file, "utf8")) as SavedBox[]
}

const reach = ({ endpointId, relay }: Pick<SavedBox, "endpointId" | "relay">) => ({
  backends: { [ORIGIN]: relay ? { endpointId, relayUrl: relay.url } : endpointId },
  // The public ones too: the box is there while its own relay is down.
  ...(relay && { relayUrl: [relay.url, "n0"], relayToken: relay.token }),
})

type Fetcher = { fetch(url: string, init?: RequestInit): Promise<Response> }

const postJson = (iroh: Fetcher) => (path: string, body: unknown) =>
  iroh.fetch(ORIGIN + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

/** Null when the box does not say, because it is away or older. */
async function relayInUse(iroh: Fetcher) {
  try {
    const res = await iroh.fetch(`${ORIGIN}/hermes/api/box/relay/get`)
    return res.ok ? ((await res.json()) as { json: RelayInUse }).json : null
  } catch {
    return null
  }
}

/** The box lets a device in some seconds after it has joined. */
async function waitUntilLetIn(iroh: Fetcher) {
  for (let i = 0; i < 10; i++) {
    const res = await iroh.fetch(`${ORIGIN}/hermes/api/sessions?limit=1`).catch(() => null)
    await res?.body?.cancel()
    if (res) return
    await Bun.sleep(1000)
  }
  console.log(pc.dim("The box does not let this laptop in yet. It keeps trying with each page."))
}

/**
 * `agentbox connect`: lets this laptop into a box once (a pairing code, or an invitation that makes somebody a member),
 * then serves the box's whole origin (config UI, /hermes/, /browser/ incl. WebSockets) on localhost.
 * Uses iroh-fetch's native engine, so traffic goes direct (UDP hole punching) when possible.
 */
export async function connect(opts: {
  /** The box's endpoint id, or a whole link from the box. */
  box?: string
  code?: string
  port: number
  name?: string
  relay?: string
}) {
  const dir = configDir()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const boxes = loadBoxes(dir)
  const link = opts.box ? parseLink(opts.box) : null
  if (opts.box?.includes("iroh=") && !link) throw new Error("this link is not complete")
  const endpointId = link?.endpointId ?? opts.box ?? boxes.at(-1)?.endpointId
  if (!endpointId)
    throw new Error(
      "Which box? Run `agentbox connect '<link>'` with the link of the box's Devices page or of your invitation first.",
    )
  const saved = boxes.find((b) => b.endpointId === endpointId)
  const named = opts.relay && { url: opts.relay, token: process.env.AGENTBOX_RELAY_TOKEN }
  const relay = named || (link ? link.relay : saved?.relay)
  const code = opts.code ?? link?.code

  const secretKey = await loadKey(dir)
  const iroh = await createIrohFetch({
    ...reach({ endpointId, relay }),
    ...(secretKey ? { secretKey } : {}),
    // Dialled with the first request: with an invitation the box does not know this laptop yet.
    connect: false,
  })
  if (!secretKey)
    await writeFile(join(dir, "connect.key"), `${iroh.exportSecretKey()}\n`, { mode: 0o600 })

  const remember = async (box: Omit<SavedBox, "endpointId">) => {
    const next = [...boxes.filter((b) => b.endpointId !== endpointId), { endpointId, ...box }]
    await writeFile(join(dir, "boxes.json"), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  }
  let pairedAt = saved?.pairedAt
  const paired = () => {
    pairedAt = new Date().toISOString()
    return remember({ pairedAt, relay })
  }

  if (link?.invite) {
    const guest = await createIrohFetch({
      ...reach({ endpointId, relay }),
      secretKey: link.invite.key,
      connect: false,
    })
    const joined = await joinTeam(link.invite, postJson(guest), iroh.endpointId, opts.name)
    await guest.close()
    await paired()
    console.log(pc.green(`Welcome, ${joined.person.name}`))
    await waitUntilLetIn(iroh)
  } else if (code) {
    process.stdout.write(`Pairing with ${endpointId.slice(0, 12)}… `)
    const res = await postJson(iroh)("/api/devices/pair/redeem", {
      code,
      name: opts.name ?? hostname(),
    })
    const body = (await res.json().catch(() => ({}))) as {
      error?: string
      person?: { name: string }
    }
    if (!res.ok) throw new Error(`pairing failed (${res.status}): ${body.error ?? "rejected"}`)
    console.log(pc.green(body.person ? `signed in as ${body.person.name}` : "paired"))
    await paired()
  }

  // The owner may have moved the box to another relay: the next start looks for it there.
  void relayInUse(iroh).then(async (inUse) => {
    if (inUse && pairedAt) await remember({ pairedAt, relay: inUse.relay ?? undefined })
  })

  type WsData = {
    path: string
    headers: Headers
    protocols: string[]
    remote?: WebSocket
    queue: (string | Buffer)[]
  }

  const server = Bun.serve<WsData>({
    hostname: "127.0.0.1",
    port: opts.port,
    idleTimeout: 0,
    async fetch(req, srv) {
      const url = new URL(req.url)
      const path = `${url.pathname}${url.search}`
      // DNS rebinding: only loopback names may use this proxy.
      const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "")
      if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !host.endsWith(".localhost"))
        return new Response("Forbidden host", { status: 403 })
      // Over iroh the device id is the credential, so other websites open in this browser must
      // not be able to use the proxy (CSRF): only pages served from this proxy may call it.
      const origin = req.headers.get("origin")
      if (origin && origin !== `http://${req.headers.get("host")}`)
        return new Response("Cross-origin request refused", { status: 403 })
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const protocols = (req.headers.get("sec-websocket-protocol") ?? "")
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)
        const ok = srv.upgrade(req, {
          data: { path, headers: forwardHeaders(req.headers), protocols, queue: [] },
          headers: protocols[0] ? { "Sec-WebSocket-Protocol": protocols[0] } : undefined,
        })
        return ok ? undefined : new Response("WebSocket upgrade failed", { status: 400 })
      }
      try {
        const res = await iroh.fetch(ORIGIN + path, {
          method: req.method,
          headers: forwardHeaders(req.headers),
          body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
          redirect: "manual",
        })
        // The body comes through as the box sent it, compressed or not: keep content-encoding.
        const headers = new Headers(res.headers)
        headers.delete("content-length")
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
      } catch (err) {
        return new Response(`Box not reachable over iroh: ${(err as Error).message}`, {
          status: 502,
        })
      }
    },
    websocket: {
      open(ws: ServerWebSocket<WsData>) {
        const { path, headers, protocols } = ws.data
        const remote = iroh.websocket(ORIGIN + path, {
          protocols,
          headers: Object.fromEntries(headers),
        })
        remote.binaryType = "arraybuffer"
        ws.data.remote = remote
        remote.onopen = () => {
          for (const m of ws.data.queue) remote.send(m)
          ws.data.queue = []
        }
        remote.onmessage = (e) =>
          ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer))
        remote.onclose = (e) => ws.close(e.code === 1005 ? 1000 : e.code, e.reason)
        remote.onerror = () => ws.close(1011, "upstream error")
      },
      message(ws, message) {
        const remote = ws.data.remote
        if (remote?.readyState === WebSocket.OPEN) remote.send(message)
        else ws.data.queue.push(message)
      },
      close(ws) {
        ws.data.remote?.close()
      },
    },
  })

  console.log(`\n  ${pc.green("✔")} Your box is on ${pc.bold(`http://localhost:${server.port}`)}`)
  console.log(
    pc.dim(`    Agentbox: http://localhost:${server.port}/hermes/   ·   Ctrl-C to stop\n`),
  )
  const info = iroh.connectionInfo?.()
  if (info?.kind) console.log(pc.dim(`    path: ${info.kind}`))
  await new Promise(() => {})
}
