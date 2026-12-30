import { existsSync, readFileSync } from "node:fs"
import { rename, writeFile } from "node:fs/promises"
import { z } from "zod"

/** How long somebody the control plane once knew gets in while it does not answer. */
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const TIMEOUT_MS = 3_000

const Answer = z.object({ known: z.boolean() })
const Known = z.record(z.string(), z.number())

interface GateOptions {
  /** Origins of the control planes that share this relay. */
  controlPlanes: string[]
  /** Remembers who was let in. */
  file: string
  http?: (url: string) => Promise<Response>
  now?: () => number
}

/** Decides for the relay who may use it: boxes, their devices and the edge, by iroh endpoint id. */
export function createGate(options: GateOptions) {
  const now = options.now ?? Date.now
  const http =
    options.http ?? ((url: string) => fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }))
  const known = new Map(Object.entries(readKnown(options.file)))
  let saving = Promise.resolve()

  /** Null when the control plane does not answer. */
  async function ask(origin: string, endpointId: string) {
    try {
      const res = await http(`${origin}/api/relay/access?endpoint=${endpointId}`)
      if (res.status === 403) return { allowed: false, known: false }
      if (!res.ok) return null
      return { allowed: true, known: Answer.parse(await res.json()).known }
    } catch {
      return null
    }
  }

  function remember(endpointId: string) {
    const last = known.get(endpointId) ?? 0
    // Once a day is exact enough, and phones reconnect often.
    if (now() - last < DAY_MS) return
    known.set(endpointId, now())
    for (const [id, at] of known) if (now() - at > REMEMBER_MS) known.delete(id)
    saving = saving.then(() => writeKnown(options.file, known)).catch((err) => console.error(err))
  }

  async function allows(endpointId: string) {
    const answers = await Promise.all(options.controlPlanes.map((o) => ask(o, endpointId)))
    const yes = answers.filter((a) => a?.allowed)
    if (yes.some((a) => a?.known)) remember(endpointId)
    if (yes.length > 0) return true
    if (!answers.includes(null)) {
      known.delete(endpointId)
      return false
    }
    return now() - (known.get(endpointId) ?? 0) < REMEMBER_MS
  }

  /** iroh-relay's `access.http`: only the text "true" lets the endpoint in. */
  async function fetchHandler(req: Request) {
    const endpointId = req.headers.get("x-iroh-endpoint-id") ?? ""
    if (req.method !== "POST" || !/^[0-9a-f]{64}$/.test(endpointId))
      return new Response("false", { status: 400 })
    return new Response(String(await allows(endpointId)))
  }

  return { allows, fetch: fetchHandler, saved: () => saving }
}

function readKnown(file: string) {
  if (!existsSync(file)) return {}
  try {
    return Known.parse(JSON.parse(readFileSync(file, "utf8")))
  } catch {
    return {}
  }
}

async function writeKnown(file: string, known: Map<string, number>) {
  await writeFile(`${file}.new`, JSON.stringify(Object.fromEntries(known)))
  await rename(`${file}.new`, file)
}
