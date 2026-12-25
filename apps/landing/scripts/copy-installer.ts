// Serves the installer at agentbox.mxgi.io/install.sh too, the same file as on GitHub Pages.
import { join } from "node:path"
import { publicInstaller } from "../../../scripts/installer"

const { version, script } = await publicInstaller()
await Bun.write(join(import.meta.dir, "../dist/install.sh"), script)
console.log(`dist/install.sh (${version})`)
