// Builds the control plane into one binary (`dist/cloud` or `dist/cloud-<target>`). The container
// runs it as `cloud api|worker|edge`. Migrations are embedded (packages/cloud-db).
//
//   bun run compile                          host platform
//   bun run compile --target linux-arm64     what the Dockerfile and ECS (ARM64) use
import { join } from "node:path"
import { parseArgs } from "node:util"

const { values } = parseArgs({ options: { target: { type: "string", multiple: true } } })
const root = join(import.meta.dir, "..")
const targets = values.target?.length ? values.target : [null]

for (const target of targets) {
  const outfile = join(root, "dist", target ? `cloud-${target}` : "cloud")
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
  })
  if (!result.success) {
    for (const l of result.logs) console.error(l)
    throw new Error(`build failed for ${target ?? "host"}`)
  }
  console.log(`built ${outfile}`)
}
