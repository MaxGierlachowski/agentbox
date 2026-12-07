import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentArgv, agentFs, runAgentsAs } from "./agent"

afterAll(() => runAgentsAs(null))

test("commands run as the agent user through sudo; env values never reach argv", () => {
  runAgentsAs("agentbox-agent")
  expect(
    agentArgv(["hermes", "config", "get", "x"], { HERMES_HOME: "/h", SECRET: "s3cret" }),
  ).toEqual([
    "sudo",
    "-n",
    "-u",
    "agentbox-agent",
    "--preserve-env=HERMES_HOME,SECRET",
    "--",
    "hermes",
    "config",
    "get",
    "x",
  ])
  expect(agentArgv(["true"], { GONE: undefined })).toEqual([
    "sudo",
    "-n",
    "-u",
    "agentbox-agent",
    "--",
    "true",
  ])
  runAgentsAs(null)
  expect(agentArgv(["true"], { A: "1" })).toEqual(["true"])
})

// The same operations directly (development, `agentbox up`) and as commands (the server, where
// they run through sudo as the agent user).
for (const mode of ["direct", "commands"] as const) {
  describe(`agentFs (${mode})`, () => {
    let dir: string
    beforeEach(async () => {
      runAgentsAs(null, { commands: mode === "commands" })
      dir = await mkdtemp(join(tmpdir(), "agentbox-agentfs-"))
    })
    afterEach(() => rm(dir, { recursive: true, force: true }))

    test("write is atomic with the given mode and creates parents; read and exists", async () => {
      const file = join(dir, "a", "b", ".env")
      expect(agentFs.read(file)).toBeNull()
      expect(agentFs.exists(file)).toBe(false)
      await agentFs.write(file, "KEY=one\n", 0o600)
      await agentFs.write(file, "KEY=two\nsecond line with 'quotes' and $dollar\n", 0o640)
      expect(agentFs.read(file)).toBe("KEY=two\nsecond line with 'quotes' and $dollar\n")
      expect(agentFs.exists(file)).toBe(true)
      expect((await stat(file)).mode & 0o777).toBe(0o640)
      expect(await readdir(join(dir, "a", "b"))).toEqual([".env"])
    })

    test("dirs lists subdirectories only; mkdir, rm", async () => {
      expect(agentFs.dirs(join(dir, "profiles"))).toEqual([])
      await agentFs.mkdir(join(dir, "profiles", "reviewer"))
      await agentFs.mkdir(join(dir, "profiles", "ops"))
      await writeFile(join(dir, "profiles", "notes.txt"), "x")
      expect(agentFs.dirs(join(dir, "profiles")).sort()).toEqual(["ops", "reviewer"])
      await agentFs.rm(join(dir, "profiles", "ops"))
      await agentFs.rm(join(dir, "profiles", "missing"))
      expect(agentFs.dirs(join(dir, "profiles"))).toEqual(["reviewer"])
    })

    test("copyDir replaces the destination with the source tree", async () => {
      const src = join(dir, "src")
      await agentFs.write(join(src, "SKILL.md"), "# skill\n", 0o644)
      await agentFs.write(join(src, "scripts", "run.sh"), "echo hi\n", 0o755)
      const dest = join(dir, "home", "skills", "x")
      await agentFs.write(join(dest, "stale.md"), "old\n")
      await agentFs.copyDir(src, dest)
      expect((await readdir(dest)).sort()).toEqual(["SKILL.md", "scripts"])
      expect(agentFs.read(join(dest, "scripts", "run.sh"))).toBe("echo hi\n")
    })
  })
}
