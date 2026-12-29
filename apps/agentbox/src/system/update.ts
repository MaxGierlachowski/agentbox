import { readFile, rm, writeFile } from "node:fs/promises"
import { UpdateStage } from "@workspace/contract"
import { AGENTBOX_BASE_URL, AGENTBOX_RELEASES_API } from "../release"

/**
 * Updating the box from agentbox-ui (Settings → About): the service asks GitHub for the newest
 * release, and on the owner's go `sudo agentbox host apply update <version>` starts this transient
 * root unit, which runs that release's install.sh with AGENTBOX_UP=1. A unit of its own, because
 * `agentbox up` restarts agentbox-config.service and would kill anything started inside it.
 */
export const UPDATE_UNIT = "agentbox-update.service"

/** Written by `agentbox up` as root, read by the service while the unit runs. */
const STAGE_FILE = "/run/agentbox-update-stage"

export const setUpdateStage = (stage: UpdateStage) => writeFile(STAGE_FILE, stage)
export const clearUpdateStage = () => rm(STAGE_FILE, { force: true })

export async function updateStage(file = STAGE_FILE): Promise<UpdateStage | null> {
  const text = await readFile(file, "utf8").catch(() => "")
  return UpdateStage.safeParse(text.trim()).data ?? null
}

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/

export const isVersion = (v: string) => VERSION.test(v)

/** True when release `latest` is newer than `current` (pre-releases like 0.1.0-rc.6 count). */
export const isNewer = (latest: string, current: string) => Bun.semver.order(latest, current) > 0

type Release = { tag_name: string; draft: boolean }

/** The newest published release, pre-releases included (agentbox ships release candidates). */
export function newestRelease(releases: Release[]): string | null {
  const versions = releases
    .filter((r) => !r.draft)
    .map((r) => r.tag_name.replace(/^v/, ""))
    .filter(isVersion)
  return versions.sort((a, b) => Bun.semver.order(b, a))[0] ?? null
}

export async function fetchNewestRelease(): Promise<string | null> {
  try {
    const res = await fetch(`${AGENTBOX_RELEASES_API}?per_page=20`, {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok ? newestRelease((await res.json()) as Release[]) : null
  } catch {
    return null
  }
}

/** argv for systemd-run: download the release's install.sh and run it; fails if either fails. */
export function updateCommand(version: string): string[] {
  if (!isVersion(version)) throw new Error(`Invalid version "${version}"`)
  const script =
    'f=$(mktemp) && curl -fsSL --retry 3 -o "$f" "$1" && sh "$f"; rc=$?; rm -f "$f"; exit $rc'
  return [
    "systemd-run",
    `--unit=${UPDATE_UNIT}`,
    `--description=agentbox: update to ${version}`,
    "--setenv=AGENTBOX_UP=1",
    "/bin/sh",
    "-c",
    script,
    "agentbox-update",
    `${AGENTBOX_BASE_URL}/v${version}/install.sh`,
  ]
}
