// Makes the minisign key pair that signs releases (ADR 0020). The secret key goes into a file
// outside the repository and is never printed; the public key is printed (and with --write put into
// scripts/install.sh and apps/agentbox/src/release.ts).
//
//   bun scripts/release-key.ts                    owner: new key in ~/.agentbox-release-key/
//   bun scripts/release-key.ts --write            also put the public key into the repository
//   bun scripts/release-key.ts --out <dir>        another directory (CI: a throwaway test key)
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve, sep } from "node:path"
import { parseArgs } from "node:util"
import { generateKeys, publicKeyFile } from "../apps/agentbox/src/minisign"

const { values } = parseArgs({
  options: {
    out: { type: "string", default: join(homedir(), ".agentbox-release-key") },
    write: { type: "boolean", default: false },
  },
})

const root = resolve(import.meta.dir, "..")
const dir = resolve(values.out)
if (dir === root || dir.startsWith(root + sep))
  throw new Error(`refusing to put a secret key inside the repository (${dir})`)
const secretFile = join(dir, "minisign.key")
if (existsSync(secretFile)) throw new Error(`${secretFile} exists; move it away first`)

const keys = generateKeys()
await mkdir(dir, { recursive: true, mode: 0o700 })
await writeFile(secretFile, keys.secretKey, { mode: 0o600 })
await writeFile(join(dir, "minisign.pub"), publicKeyFile(keys.publicKey))

if (values.write) {
  const edits: [string, RegExp, string][] = [
    ["scripts/install.sh", /^RELEASE_KEY=".*"$/m, `RELEASE_KEY="${keys.publicKey}"`],
    [
      "apps/agentbox/src/release.ts",
      /^export const RELEASE_KEY = ".*"$/m,
      `export const RELEASE_KEY = "${keys.publicKey}"`,
    ],
  ]
  for (const [file, re, line] of edits) {
    const path = join(root, file)
    const text = await readFile(path, "utf8")
    if (!re.test(text)) throw new Error(`${file}: no RELEASE_KEY line found`)
    await writeFile(path, text.replace(re, line))
  }
}

console.log(`Public key:  ${keys.publicKey}
Secret key:  ${secretFile} (0600, never commit it)

Next steps (owner):
  1. ${values.write ? "Commit the public key now in" : "Put the public key into"} scripts/install.sh (RELEASE_KEY) and
     apps/agentbox/src/release.ts (RELEASE_KEY)${values.write ? "" : ", or run again with --write"}; bump the version in the
     same commit, so the installer on Pages never points at an unsigned release.
  2. Store the secret key as the GitHub Actions secret MINISIGN_SECRET_KEY:
       gh secret set MINISIGN_SECRET_KEY < ${secretFile}
  3. Keep a copy in your password manager, then delete ${secretFile}.
  4. Tag the release; the workflow refuses to publish without the secret or with a key that does
     not match the one in the repository.`)
