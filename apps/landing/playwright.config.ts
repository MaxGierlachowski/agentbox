import { existsSync } from "node:fs"
import { chromium, defineConfig, devices } from "@playwright/test"

/**
 * End to end tests for the static landing site. Build first (`bun run build`), then
 * `bun run test:e2e`. LANDING_DIST picks another build folder (relative to apps/landing or absolute),
 * LANDING_PORT another port (4410), CHROME_PATH another browser.
 */
const PORT = Number(process.env.LANDING_PORT ?? 4410)

function browserPath(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (existsSync(chromium.executablePath())) return undefined
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined
}
const executablePath = browserPath()

export default defineConfig({
  testDir: "tests",
  timeout: 60_000,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } },
    },
  ],
  webServer: {
    command: "bun tests/serve.ts",
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    stdout: "ignore",
    env: { LANDING_DIST: process.env.LANDING_DIST ?? "dist", LANDING_PORT: String(PORT) },
  },
})
