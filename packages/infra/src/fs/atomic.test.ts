import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeFileAtomic } from "./atomic"

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentbox-atomic-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test("replaces the file with the given mode and leaves no temp file", async () => {
  const file = join(dir, "f")
  await writeFileAtomic(file, "one", 0o644)
  await writeFileAtomic(file, "two", 0o600)
  expect(await readFile(file, "utf8")).toBe("two")
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await readdir(dir)).toEqual(["f"])
})

test("removes the temp file when the rename fails", async () => {
  // Renaming a file over a non-empty directory fails after the temp file was written.
  const target = join(dir, "d")
  await Bun.write(join(target, "x"), "x")
  await expect(writeFileAtomic(target, "secret")).rejects.toThrow()
  expect(await readdir(dir)).toEqual(["d"])
})
