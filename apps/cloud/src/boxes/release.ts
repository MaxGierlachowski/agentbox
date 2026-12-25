import type { Ctx } from "../ctx"
import type { Fetch } from "../lib/fetch"
import { INSTALL_URL } from "../provider/cloud-init"

const KEEP_MS = 60 * 60_000
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/

/** [major, minor, patch, release candidate]; a final release comes after its candidates. */
function parts(version: string) {
  const m = VERSION.exec(version)
  return m && [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : Infinity]
}

export function isNewer(latest: string, current: string) {
  const [a, b] = [parts(latest), parts(current)]
  if (!a || !b) return false
  const i = a.findIndex((n, at) => n !== b[at])
  return i >= 0 && (a[i] as number) > (b[i] as number)
}

const known = new WeakMap<Fetch, { version: Promise<string | null>; at: number }>()

/** The release a new box gets, read from the public installer. Null when it does not answer. */
async function fetchLatest(http: Fetch) {
  try {
    const res = await http(INSTALL_URL, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return null
    return (
      /^AGENTBOX_VERSION="\$\{AGENTBOX_VERSION:-([^}]+)\}"/m.exec(await res.text())?.[1] ?? null
    )
  } catch {
    return null
  }
}

/** The newer release a box can update to, or null. */
export async function updateFor(ctx: Ctx, version: string | null) {
  if (!version || !parts(version)) return null
  let entry = known.get(ctx.http)
  if (!entry || ctx.now() - entry.at > KEEP_MS) {
    entry = { version: fetchLatest(ctx.http), at: ctx.now() }
    known.set(ctx.http, entry)
  }
  const latest = await entry.version
  return latest && isNewer(latest, version) ? latest : null
}
