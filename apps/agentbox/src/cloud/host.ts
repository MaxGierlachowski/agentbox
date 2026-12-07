// `agentbox up` on a hosted box (root): keeps the first-boot tokens out of reach until the claim,
// then deletes every copy (ADR 0016).
import { existsSync, readFileSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { CALLBACK_TOKEN_FILE } from "@workspace/box-cloud"

/** Root-only; /run/agentbox becomes the service user's runtime directory once it starts. */
export const STASH_DIR = "/etc/agentbox/secrets/cloud-claim"

/** cloud-init's copies of the user data, which carry both tokens. */
export const CLOUD_INIT_COPIES = [
  "/var/lib/cloud/instance/user-data.txt",
  "/var/lib/cloud/instance/user-data.txt.i",
  "/var/lib/cloud/instance/cloud-config.txt",
  "/var/lib/cloud/instance/scripts/runcmd",
]

export interface Tokens {
  claimToken: string
  callbackToken?: string
}

const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim() : "")

/** Moves the claim and callback token files into the stash (a re-run finds them there). */
export async function stashTokens(
  claimFile: string,
  callbackFile = CALLBACK_TOKEN_FILE,
  dir = STASH_DIR,
) {
  // Only the stash itself is private; parents keep their usual modes.
  await mkdir(dirname(dir), { recursive: true })
  await mkdir(dir, { recursive: true, mode: 0o700 })
  for (const [from, name] of [
    [claimFile, "claim.jwt"],
    [callbackFile, "callback.token"],
  ] as const) {
    const value = read(from)
    if (!value) continue
    await writeFile(join(dir, name), `${value}\n`, { mode: 0o600 })
    await rm(from, { force: true })
  }
}

export function readStash(dir = STASH_DIR): Tokens | null {
  const claimToken = read(join(dir, "claim.jwt"))
  if (!claimToken) return null
  const callbackToken = read(join(dir, "callback.token")) || undefined
  return { claimToken, callbackToken }
}

/** After a claim: the stash and cloud-init's copies of the user data go. */
export async function clearTokens(dir = STASH_DIR, copies = CLOUD_INIT_COPIES) {
  await rm(dir, { recursive: true, force: true })
  for (const file of copies) await rm(file, { force: true })
}
