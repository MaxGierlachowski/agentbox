import type { Relay } from "@workspace/contract"
import { createIrohFetch } from "../connect/iroh"

/** Where another box is, and the key it knows us by. */
export type Target = { endpointId: string; relay: Relay | null; key: string }
export type Answer = { status: number; body: unknown }
export interface Line {
  /** Throws when the other box does not answer. */
  post(path: string, body: unknown): Promise<Answer>
  close(): void
}
export type Dial = (to: Target) => Promise<Line>

const ORIGIN = "http://agentbox.box"
const CONNECT_MS = 10_000
const ANSWER_MS = 20_000
/** More than any answer needs: the other box could be anybody's. */
const MAX_BYTES = 256 * 1024

async function readJson(res: Response): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BYTES) throw new Error("The answer is too long")
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    return null
  }
}

/** A connection of its own for every key, so that no box can tell who else we are connected with. */
export const dialIroh: Dial = async ({ endpointId, relay, key }) => {
  const iroh = await createIrohFetch({
    ...{ secretKey: key, cookies: false, connectTimeout: CONNECT_MS },
    backends: { [ORIGIN]: relay ? { endpointId, relayUrl: relay.url } : endpointId },
    // The public ones too: the box is there while its own relay is down.
    ...(relay && { relayUrl: [relay.url, "n0"], relayToken: relay.token }),
  })
  return {
    post: async (path, body) => {
      const res = await iroh.fetch(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(ANSWER_MS),
      })
      return { status: res.status, body: await readJson(res) }
    },
    close: () => void iroh.close().catch(() => {}),
  }
}
