/**
 * One command to verify a change: `bun run verify`. Fails fast, prints a summary.
 * VERIFY_SKIP_E2E=1 (or --skip-e2e) skips the Playwright UI tests. See docs/agent-verify.md.
 */
import { existsSync } from "node:fs"

const skipE2e = process.env.VERIFY_SKIP_E2E === "1" || process.argv.includes("--skip-e2e")

const steps: { name: string; cmd: string[] }[] = [
  { name: "biome", cmd: ["bunx", "biome", "check", "."] },
  { name: "typecheck", cmd: ["bunx", "turbo", "typecheck"] },
  { name: "lint", cmd: ["bunx", "turbo", "lint"] },
  { name: "unit tests", cmd: ["bunx", "turbo", "test", "--filter=!@workspace/e2e"] },
  { name: "boundaries", cmd: ["bun", "run", "boundaries"] },
]
if (existsSync("scripts/catalog-validate.ts")) {
  steps.push({ name: "catalog", cmd: ["bun", "run", "catalog:validate"] })
}
// infra/ is checked only where OpenTofu is installed (CI runs it in its own workflow).
if (Bun.which("tofu")) steps.push({ name: "infra", cmd: ["bash", "infra/check.sh"] })
if (!skipE2e) {
  steps.push({ name: "ui e2e", cmd: ["bun", "run", "--cwd", "e2e", "test"] })
  // The hosted panel against the control plane's dev role (PGlite, fake provider).
  steps.push({ name: "cloud panel e2e", cmd: ["bun", "run", "--cwd", "e2e", "test:cloud"] })
}

const results: string[] = []
const t0 = Date.now()
let failed: string | null = null
for (const step of steps) {
  console.log(`\n=== ${step.name}: ${step.cmd.join(" ")}`)
  const start = Date.now()
  const proc = Bun.spawnSync(step.cmd, { stdout: "inherit", stderr: "inherit", env: process.env })
  const secs = ((Date.now() - start) / 1000).toFixed(1)
  const ok = proc.exitCode === 0
  results.push(`${ok ? "PASS" : "FAIL"}  ${step.name} (${secs}s)`)
  if (!ok) {
    failed = step.name
    break
  }
}
if (skipE2e) results.push("SKIP  ui e2e and cloud panel e2e (VERIFY_SKIP_E2E)")
console.log(`\n--- verify summary (${((Date.now() - t0) / 1000).toFixed(0)}s)`)
for (const r of results) console.log(r)
console.log(failed ? `\nverify FAILED at: ${failed}` : "\nverify OK")
process.exit(failed ? 1 : 0)
