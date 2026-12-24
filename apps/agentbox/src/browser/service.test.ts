import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserService } from "./service"

const lockFile = async () => join(await mkdtemp(join(tmpdir(), "browser-")), "browser.lock")

test("a lock nobody renews ends by itself, renewing keeps it", async () => {
  const file = await lockFile()
  const browser = new BrowserService(file, 300)
  await browser.setLock(true)
  await Bun.sleep(200)
  await browser.setLock(true)
  await Bun.sleep(200)
  expect(existsSync(file)).toBe(true)
  await Bun.sleep(200)
  expect(existsSync(file)).toBe(false)
})

test("a lock left behind before a restart is removed", async () => {
  const file = await lockFile()
  await writeFile(file, "")
  const old = new Date(Date.now() - 3600_000)
  await utimes(file, old, old)
  new BrowserService(file)
  await Bun.sleep(50)
  expect(existsSync(file)).toBe(false)
})
