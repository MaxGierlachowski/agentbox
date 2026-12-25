import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HermesFiles } from "./config"
import { namedProfiles, setTimezone, wireProfile } from "./profiles"

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hermes-profiles-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test("a named profile gets the paseo MCP server and an enabled bridge, once", async () => {
  const home = join(dir, "hermes")
  const bridgeDir = join(dir, "bridge")
  await mkdir(join(home, "profiles", "reviewer"), { recursive: true })
  await mkdir(bridgeDir, { recursive: true })
  await writeFile(join(bridgeDir, "plugin.yaml"), "name: hermes-paseo-bridge\nversion: 0.3.3\n")
  const wiring = { paseoServer: { command: "node", args: ["index.js"] }, bridgeDir }

  let enabled = false
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    if (args.includes("enable")) enabled = true
    const stdout = enabled ? "enabled  user  0.3.3  hermes-paseo-bridge\n" : ""
    return { code: 0, stdout, stderr: "" }
  }

  await mkdir(join(home, "profiles", "old"), { recursive: true })
  await mkdir(join(home, "profiles", ".deleted", "old"), { recursive: true })
  expect(namedProfiles(home)).toEqual(["reviewer"])
  expect(await wireProfile(home, "reviewer", wiring, run)).toBe(true)

  const profile = new HermesFiles(join(home, "profiles", "reviewer"))
  expect(profile.mcpServers().paseo).toEqual(wiring.paseoServer)
  expect(existsSync(join(profile.home, "plugins", "hermes-paseo-bridge", "plugin.yaml"))).toBe(true)
  expect(calls).toContainEqual(["-p", "reviewer", "plugins", "enable", "hermes-paseo-bridge"])
  const config = profile.readConfig() as {
    plugins: { entries: Record<string, { allow_gateway_injection: boolean }> }
  }
  expect(config.plugins.entries["hermes-paseo-bridge"]?.allow_gateway_injection).toBe(true)

  expect(await wireProfile(home, "reviewer", wiring, run)).toBe(false)
})

test("every assistant gets the owner's timezone, once", async () => {
  await mkdir(join(dir, "profiles", "reviewer"), { recursive: true })
  expect(await setTimezone(dir, "Europe/Vienna")).toBe(true)
  for (const home of [dir, join(dir, "profiles", "reviewer")])
    expect(new HermesFiles(home).readConfig().timezone).toBe("Europe/Vienna")
  expect(await setTimezone(dir, "Europe/Vienna")).toBe(false)
})
