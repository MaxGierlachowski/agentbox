import { existsSync } from "node:fs"
import { chromium, defineConfig, devices } from "@playwright/test"

/**
 * UI tests against the static export of apps/web (served by e2e/static-server.ts) and the
 * in-memory mock server. No Docker, no real accounts, no `next dev` compile waits.
 *
 *   bun run --cwd e2e test             # builds the export, starts both servers, stops them on exit
 *   WEB_DEV=1 bun run --cwd e2e test   # use `next dev` instead of the export
 *
 * Env: WEB_PORT (3199), MOCK_PORT (7799; the specs hardcode it), CHROME_PATH (use this browser),
 * PLAYWRIGHT_TRACE=1 to record traces on failure. If the bundled browser of this Playwright
 * version is missing, /opt/pw-browsers/chromium is used when present.
 */
const WEB_PORT = Number(process.env.WEB_PORT ?? 3199)
const MOCK_PORT = Number(process.env.MOCK_PORT ?? 7799)
export const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`
const CI = !!process.env.CI
const WEB_DEV = process.env.WEB_DEV === "1"

function browserPath(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (existsSync(chromium.executablePath())) return undefined
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined
}
const executablePath = browserPath()

export default defineConfig({
  testDir: "browser",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: process.env.PLAYWRIGHT_TRACE ? "retain-on-failure" : "off",
    actionTimeout: 15_000,
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "mobile",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: "bun mock-server/index.ts",
      url: `${MOCK_URL}/api/setup/status`,
      reuseExistingServer: !CI,
      stdout: "pipe",
      gracefulShutdown: { signal: "SIGTERM", timeout: 2000 },
      env: { MOCK_PORT: String(MOCK_PORT) },
    },
    WEB_DEV
      ? {
          command: `bunx next dev --port ${WEB_PORT}`,
          cwd: "../apps/web",
          url: `http://localhost:${WEB_PORT}/login/`,
          reuseExistingServer: !CI,
          timeout: 180_000,
          gracefulShutdown: { signal: "SIGTERM", timeout: 2000 },
          env: { AGENTBOX_API: MOCK_URL, NEXT_TELEMETRY_DISABLED: "1" },
        }
      : {
          command: "bun static-server.ts",
          url: `http://localhost:${WEB_PORT}/login/`,
          reuseExistingServer: !CI,
          stdout: "ignore",
          gracefulShutdown: { signal: "SIGTERM", timeout: 2000 },
          env: { WEB_PORT: String(WEB_PORT), MOCK_PORT: String(MOCK_PORT) },
        },
  ],
})
