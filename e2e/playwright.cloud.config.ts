import { existsSync } from "node:fs"
import { chromium, defineConfig, devices } from "@playwright/test"

/**
 * Panel tests (apps/cloud-web) against the real control plane in its `dev` role: PGlite in
 * memory, the fake provider and fake boxes that report back. The api serves the panel's static
 * export itself, so the browser sees one origin as in production. Sign-in goes through
 * /api/dev/login; procedures other packages have not built yet are stubbed per test.
 *
 *   bun run --cwd e2e test:cloud     # builds the export, starts the api, stops it on exit
 *
 * Env: CLOUD_PORT (8798; box e2e uses 3199 and 7799, `bun run dev` 8787), CHROME_PATH.
 */
const PORT = Number(process.env.CLOUD_PORT ?? 8798)
const URL = `http://localhost:${PORT}`
const CI = !!process.env.CI

function browserPath(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (existsSync(chromium.executablePath())) return undefined
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined
}
const executablePath = browserPath()

export default defineConfig({
  testDir: "cloud",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: URL,
    trace: process.env.PLAYWRIGHT_TRACE ? "retain-on-failure" : "off",
    actionTimeout: 15_000,
    launchOptions: executablePath ? { executablePath } : {},
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 1,
  },
  webServer: {
    command: "bun src/main.ts dev",
    cwd: "../apps/cloud",
    url: `${URL}/healthz`,
    reuseExistingServer: !CI,
    stdout: "ignore",
    gracefulShutdown: { signal: "SIGTERM", timeout: 3000 },
    // An empty PGLITE_DIR keeps the database in memory: every run starts empty.
    env: {
      PORT: String(PORT),
      APP_URL: URL,
      PGLITE_DIR: "",
      LOG_LEVEL: "warn",
      ADMIN_EMAILS: "dev@agentbox.localhost",
    },
  },
})
