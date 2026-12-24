import { createIrohFetch, type IrohFetch } from "iroh-fetch"
import type { Keys } from "./keys"

export type BoxClient = Pick<IrohFetch, "fetch" | "websocket">
export type Connect = (box: { boxId: string; endpointId: string }) => Promise<BoxClient>

const IDLE_MS = 60 * 60 * 1000

interface Entry {
  client: Promise<IrohFetch>
  usedAt: number
  sockets: number
}

/** One iroh connection per box, opened on first use and closed after an hour of no use. */
export function irohBoxes(keys: Keys): Connect {
  const open = new Map<string, Entry>()

  setInterval(() => {
    for (const [id, { client, usedAt, sockets }] of open) {
      if (sockets > 0 || Date.now() - usedAt < IDLE_MS) continue
      open.delete(id)
      client.then((c) => c.close()).catch(() => {})
    }
  }, 60_000).unref()

  function dial(boxId: string, endpointId: string) {
    const id = `${boxId}/${endpointId}`
    const known = open.get(id)
    if (known) return known
    // No cookie jar: the client is shared by all browsers of this box's owner.
    const client = createIrohFetch({
      endpointId,
      secretKey: keys.irohSecret(boxId),
      cookies: false,
    })
    const entry: Entry = { client, usedAt: 0, sockets: 0 }
    open.set(id, entry)
    client.catch(() => open.delete(id))
    return entry
  }

  return async ({ boxId, endpointId }) => {
    const entry = dial(boxId, endpointId)
    entry.usedAt = Date.now()
    const client = await entry.client
    return {
      fetch: client.fetch,
      websocket: (path, options) => {
        const socket = client.websocket(path, options)
        entry.sockets++
        socket.addEventListener("close", () => {
          entry.sockets--
          entry.usedAt = Date.now()
        })
        return socket
      },
    }
  }
}
