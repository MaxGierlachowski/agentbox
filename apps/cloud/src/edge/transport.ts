// How the edge reaches a box: by its iroh endpoint id. Production uses iroh-fetch with the edge's
// persistent key (the box trusts that endpoint id, ADR 0016); tests and development use plain HTTP
// to a local server standing in for the box.
import { createIrohFetch, type IrohFetch } from "iroh-fetch"
import type { Log } from "../log"

export interface BoxTransport {
  /** `path` is path and query; `init.redirect` is "manual", bodies stream both ways. */
  fetch(endpointId: string, path: string, init: RequestInit): Promise<Response>
  websocket(
    endpointId: string,
    path: string,
    o: { protocols: string[]; headers: Headers },
  ): Promise<WebSocket>
  close(): Promise<void>
}

interface Client {
  iroh: Promise<IrohFetch>
  used: number
  /** Responses still streaming and open WebSockets: a busy client is never evicted. */
  busy: number
}

/**
 * One iroh client per box endpoint, created on first use and closed after `idleMs` without
 * traffic. Cookies stay off: the client is shared by every request to that box.
 */
export function irohTransport(o: { secretKey: string; log: Log; idleMs?: number }): BoxTransport {
  const idleMs = o.idleMs ?? 10 * 60_000
  const clients = new Map<string, Client>()

  function client(endpointId: string) {
    let c = clients.get(endpointId)
    if (!c) {
      const created: Client = {
        iroh: createIrohFetch({
          endpointId,
          secretKey: o.secretKey,
          cookies: false,
          connectTimeout: 10_000,
        }),
        used: 0,
        busy: 0,
      }
      // A box that cannot be reached is dialled afresh by the next request.
      created.iroh.catch((err) => {
        if (clients.get(endpointId) === created) clients.delete(endpointId)
        o.log.warn("edge.dial_failed", { endpoint_id: endpointId, error: String(err) })
      })
      clients.set(endpointId, created)
      c = created
    }
    c.used = Date.now()
    return c
  }

  const sweep = setInterval(() => {
    for (const [id, c] of clients) {
      if (c.busy > 0 || Date.now() - c.used < idleMs) continue
      clients.delete(id)
      c.iroh.then((i) => i.close()).catch(() => {})
    }
  }, 60_000)
  sweep.unref?.()

  return {
    async fetch(endpointId, path, init) {
      const c = client(endpointId)
      c.busy++
      try {
        const res = await (await c.iroh).fetch(path, init)
        const body = res.body && whenDone(res.body, () => c.busy--)
        if (!body) c.busy--
        return new Response(body, {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        })
      } catch (err) {
        c.busy--
        throw err
      }
    },
    async websocket(endpointId, path, { protocols, headers }) {
      const c = client(endpointId)
      const ws = (await c.iroh).websocket(path, { protocols, headers })
      c.busy++
      ws.addEventListener("close", () => {
        c.busy--
        c.used = Date.now()
      })
      return ws
    },
    async close() {
      clearInterval(sweep)
      const all = [...clients.values()]
      clients.clear()
      await Promise.allSettled(all.map((c) => c.iroh.then((i) => i.close())))
    },
  }
}

/** Passes a body through and calls `done` once when it ends, fails or is cancelled. */
function whenDone(body: ReadableStream<Uint8Array>, done: () => void) {
  const reader = body.getReader()
  let finished = false
  const end = () => {
    if (!finished) {
      finished = true
      done()
    }
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const r = await reader.read()
        if (r.done) {
          end()
          controller.close()
        } else controller.enqueue(r.value)
      } catch (err) {
        end()
        controller.error(err)
      }
    },
    cancel(reason) {
      end()
      return reader.cancel(reason)
    },
  })
}

/** Plain HTTP to `base(endpointId)`: a local server that stands in for the box. */
export function httpTransport(base: (endpointId: string) => string | undefined): BoxTransport {
  const target = (endpointId: string) => {
    const b = base(endpointId)
    if (!b) throw new Error(`no box at ${endpointId}`)
    return b
  }
  return {
    fetch: (endpointId, path, init) =>
      fetch(`${target(endpointId)}${path}`, { ...init, decompress: false }),
    async websocket(endpointId, path, { protocols, headers }) {
      const url = `${target(endpointId).replace(/^http/, "ws")}${path}`
      return new WebSocket(url, { protocols, headers: Object.fromEntries(headers) })
    },
    close: async () => {},
  }
}
