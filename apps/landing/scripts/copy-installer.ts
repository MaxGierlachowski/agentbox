// Serves the installer at agentbox.mxgi.io/install.sh too. Same transformation as
// scripts/build-pages.ts, so both copies are byte for byte identical.
import { join } from "node:path"

const root = join(import.meta.dir, "../../..")
const { version } = (await Bun.file(join(root, "apps/agentbox/package.json")).json()) as {
  version: string
}
const installer = (await Bun.file(join(root, "scripts/install.sh")).text()).replace(
  /^AGENTBOX_VERSION=.*$/m,
  `AGENTBOX_VERSION="\${AGENTBOX_VERSION:-${version}}"`,
)
await Bun.write(join(import.meta.dir, "../dist/install.sh"), installer)
console.log(`dist/install.sh (${version})`)
