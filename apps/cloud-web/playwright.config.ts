import { existsSync } from "node:fs"
import { chromium, defineConfig, devices } from "@playwright/test"

/**
 * Panel e2e: the static export (`out/`, built by `test:e2e`) served by the real control plane
 * dev server (apps/cloud/src/dev.ts: SQLite in apps/cloud/.data, fake provider, 2 s ticks).
 *
 *   bun run --cwd apps/cloud-web test:e2e
 *
 * Env: CLOUD_E2E_PORT (8789), SHOTS_DIR (write 1440x900 screenshots of the Doop frames there).
 */
export const PORT = Number(process.env.CLOUD_E2E_PORT ?? 8789)

function browserPath(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (existsSync(chromium.executablePath())) return undefined
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined
}
const executablePath = browserPath()

// Its own database, so parts of the suite can run next to each other on other ports. Read by the
// server below and by e2e/start-trial.ts.
process.env.DEV_DB = `e2e-${PORT}.sqlite`

export default defineConfig({
  testDir: "e2e",
  timeout: 150_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    actionTimeout: 15_000,
    launchOptions: executablePath ? { executablePath } : {},
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  },
  webServer: {
    command: "bun ../cloud/src/dev.ts",
    env: {
      PORT: String(PORT),
      APP_URL: `http://localhost:${PORT}`,
      DEV_DB: process.env.DEV_DB,
    },
    url: `http://localhost:${PORT}/api/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
})
