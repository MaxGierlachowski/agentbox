// Builds the control plane into one binary (`dist/cloud` or `dist/cloud-<target>`). The container
// runs it as `cloud api|worker|edge`. Migrations are embedded (packages/cloud-db), and so is the
// target's iroh-fetch native addon (the edge dials boxes over iroh).
//
//   bun run compile                          host platform
//   bun run compile --target linux-arm64     what the Dockerfile and ECS (ARM64) use
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { $ } from "bun"

const { values } = parseArgs({ options: { target: { type: "string", multiple: true } } })
const root = join(import.meta.dir, "..")
const repo = join(root, "../..")
const targets = values.target?.length ? values.target : [null]

/** Bun compile target → iroh-fetch prebuild package suffix. */
const ADDON_TAG: Record<string, string> = {
  "linux-x64": "linux-x64-gnu",
  "linux-arm64": "linux-arm64-gnu",
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
}

/**
 * The target's prebuilt addon, downloaded once from the npm registry and checked against the
 * integrity hash in bun.lock (so the version and bytes are the ones the lockfile pins).
 */
async function irohAddon(target: string) {
  const tag = ADDON_TAG[target]
  if (!tag) throw new Error(`no iroh-fetch addon for ${target}`)
  const name = `iroh-fetch-${tag}`
  const lock = readFileSync(join(repo, "bun.lock"), "utf8")
  const entry = lock.match(new RegExp(`"${name}": \\["${name}@([^"]+)".*"(sha512-[^"]+)"\\]`))
  if (!entry) throw new Error(`${name} is not in bun.lock`)
  const [, version, integrity] = entry
  const dir = join(root, ".cache", "iroh-addons", `${tag}-${version}`)
  const file = join(dir, "package", `iroh-fetch.${tag}.node`)
  if (existsSync(file)) return file
  const res = await fetch(`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`)
  if (!res.ok) throw new Error(`download of ${name}@${version} failed: ${res.status}`)
  const tgz = new Uint8Array(await res.arrayBuffer())
  const got = `sha512-${createHash("sha512").update(tgz).digest("base64")}`
  if (got !== integrity) throw new Error(`${name}@${version}: integrity mismatch`)
  await mkdir(dir, { recursive: true })
  await Bun.write(join(dir, "addon.tgz"), tgz)
  await $`tar xzf addon.tgz`.cwd(dir)
  return file
}

const hostTarget = () => `${process.platform}-${process.arch}`

for (const target of targets) {
  const outfile = join(root, "dist", target ? `cloud-${target}` : "cloud")
  const addon = await irohAddon(target ?? hostTarget())
  const result = await Bun.build({
    entrypoints: [join(root, "src/main.ts")],
    compile: {
      ...(target ? { target: `bun-${target}` as Bun.Build.CompileTarget } : {}),
      outfile,
      autoloadDotenv: false,
      autoloadBunfig: false,
    },
    minify: true,
    sourcemap: "linked",
    format: "esm",
    plugins: [
      {
        // iroh-fetch picks its addon with a dynamic require; import the target's addon as a file
        // so it is embedded ($bunfs) and require that instead.
        name: "iroh-native-static",
        setup(build) {
          build.onLoad({ filter: /iroh-fetch[\\/]src[\\/]native\.js$/ }, (args) => {
            const src = readFileSync(args.path, "utf8")
            const needle = "const backend = wrap(require(id));"
            if (!src.includes(needle))
              throw new Error("iroh-fetch native.js changed; update the patch in compile.ts")
            const contents = `import __irohAddon from ${JSON.stringify(addon)} with { type: "file" };\n${src.replace(
              needle,
              "const backend = wrap(require(__irohAddon));",
            )}`
            return { contents, loader: "js" }
          })
        },
      },
    ],
  })
  if (!result.success) {
    for (const l of result.logs) console.error(l)
    throw new Error(`build failed for ${target ?? "host"}`)
  }
  console.log(`built ${outfile}`)
}
