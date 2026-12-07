// Builds the control plane into one binary (`dist/cloud` or `dist/cloud-<target>`). The container
// runs it as `cloud api|worker|edge`. Migrations are embedded (packages/cloud-db), and so is the
// panel (apps/cloud-web's static export, served by the api role at APP_URL/).
//
//   bun run compile                          host platform
//   bun run compile --target linux-arm64     what the Dockerfile and ECS (ARM64) use
//   bun run compile --skip-web               reuse an existing apps/cloud-web/out
import { cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { $ } from "bun"

const { values } = parseArgs({
  options: {
    target: { type: "string", multiple: true },
    "skip-web": { type: "boolean", default: false },
  },
})
const root = join(import.meta.dir, "..")
const webDir = join(root, "../cloud-web")
const stage = join(root, ".build")
const targets = values.target?.length ? values.target : [null]

if (!values["skip-web"])
  await $`bun run build`.cwd(webDir).env({ ...process.env, NEXT_TELEMETRY_DISABLED: "1" })
if (!(await Bun.file(join(webDir, "out/index.html")).exists()))
  throw new Error("apps/cloud-web/out is missing, run without --skip-web")

// Assets keep paths relative to the working directory: panel/ ends up at /$bunfs/root/panel.
await rm(stage, { recursive: true, force: true })
await mkdir(stage, { recursive: true })
await cp(join(webDir, "out"), join(stage, "panel"), { recursive: true })

const cwd = process.cwd()
process.chdir(stage)
try {
  for (const target of targets) {
    const outfile = join(root, "dist", target ? `cloud-${target}` : "cloud")
    const result = await Bun.build({
      entrypoints: [join(root, "src/main.ts")],
      compile: {
        ...(target ? { target: `bun-${target}` as Bun.Build.CompileTarget } : {}),
        outfile,
        assets: ["panel"],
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
} finally {
  process.chdir(cwd)
  await rm(stage, { recursive: true, force: true })
}
