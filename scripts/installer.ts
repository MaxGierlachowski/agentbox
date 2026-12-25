// The public install.sh installs the newest published release. The version in package.json can be
// ahead of it: between merging a version bump and the end of its release build.
import { join } from "node:path"
import { newestRelease } from "../apps/agentbox/src/system/update"

const releases = "https://api.github.com/repos/MaxGierlachowski/agentbox/releases?per_page=20"

export async function publicInstaller() {
  const token = process.env.GITHUB_TOKEN
  const res = await fetch(releases, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  if (!res.ok) throw new Error(`GitHub releases: HTTP ${res.status}`)
  const version = newestRelease((await res.json()) as Parameters<typeof newestRelease>[0])
  if (!version) throw new Error("no published release")

  const source = await Bun.file(join(import.meta.dir, "install.sh")).text()
  const script = source.replace(
    /^AGENTBOX_VERSION=.*$/m,
    `AGENTBOX_VERSION="\${AGENTBOX_VERSION:-${version}}"`,
  )
  return { version, script }
}
