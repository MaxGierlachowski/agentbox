import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HermesFiles } from "./config"
import {
  assistants,
  describeProfile,
  descriptionOf,
  giveConnectors,
  modelOf,
  namedProfiles,
  setTimezone,
  shareModel,
  wireProfile,
} from "./profiles"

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
  // A copy of Ace's settings brings the port that Ace listens on.
  await writeFile(
    join(home, "profiles", "reviewer", "config.yaml"),
    "plugins: { entries: { hermes-paseo-bridge: { settings: { listen_port: 8645 } } } }\n",
  )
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
  expect(config.plugins.entries["hermes-paseo-bridge"]).toEqual({ allow_gateway_injection: true })
  expect(profile.readConfig()).toMatchObject({
    browser: { cdp_url: "http://127.0.0.1:9333" },
    skills: { external_dirs: [join(home, "skills")] },
  })

  expect(await wireProfile(home, "reviewer", wiring, run)).toBe(false)
})

test("every assistant gets the owner's timezone, once", async () => {
  await mkdir(join(dir, "profiles", "reviewer"), { recursive: true })
  expect(await setTimezone(dir, "Europe/Vienna")).toBe(true)
  for (const home of [dir, join(dir, "profiles", "reviewer")])
    expect(new HermesFiles(home).readConfig().timezone).toBe("Europe/Vienna")
  expect(await setTimezone(dir, "Europe/Vienna")).toBe(false)
})

const profile = async (name: string, config = "") => {
  const home = join(dir, "profiles", name)
  await mkdir(home, { recursive: true })
  if (config) await writeFile(join(home, "config.yaml"), config)
  return new HermesFiles(home)
}

const useModel = (model: string) =>
  new HermesFiles(dir).setValues([
    ["model.provider", "anthropic"],
    ["model.default", model],
  ])

test("a profile without a model gets the one of Ace, every profile his login", async () => {
  const reviewer = await profile("reviewer")
  const analyst = await profile("analyst", "model: { provider: openai-api, default: gpt-9 }\n")
  await shareModel(dir) // Ace has none yet
  expect(modelOf(reviewer.home)).toBeNull()

  await useModel("claude-sonnet-9")
  await new HermesFiles(dir).setEnv({ CLAUDE_CONFIG_DIR: "/accounts/me" })
  await shareModel(dir)
  expect(modelOf(reviewer.home)).toEqual({ provider: "anthropic", model: "claude-sonnet-9" })
  expect(reviewer.env("CLAUDE_CONFIG_DIR")).toBe("/accounts/me")
  // Its own choice stays, and it can use the login too.
  expect(modelOf(analyst.home)?.model).toBe("gpt-9")
  expect(analyst.env("CLAUDE_CONFIG_DIR")).toBe("/accounts/me")
  // A provider without a key: its profiles move to Ace.
  await shareModel(dir, "openai-api")
  expect(modelOf(analyst.home)?.model).toBe("claude-sonnet-9")
})

test("a model chosen for Ace in the background or an assistant stays when Ace changes his", async () => {
  await useModel("claude-sonnet-9")
  const background = await profile("default-ace")
  const reviewer = await profile("reviewer")
  await shareModel(dir) // the box starts: both get Sonnet
  expect(modelOf(background.home)?.model).toBe("claude-sonnet-9")

  // The owner gives Ace Opus in the app and keeps Sonnet in the background on purpose.
  await useModel("claude-opus-9")
  await shareModel(dir) // restart, update, login switch, another change in the setup
  expect(modelOf(background.home)?.model).toBe("claude-sonnet-9")
  expect(modelOf(reviewer.home)?.model).toBe("claude-sonnet-9")

  // And the other way round: a background model of its own outlives a change of Ace's.
  await background.setValues([["model.default", "claude-haiku-9"]])
  await useModel("claude-sonnet-9")
  await shareModel(dir)
  expect(modelOf(background.home)?.model).toBe("claude-haiku-9")
})

test("a new assistant gets the connectors of Ace with their values, but no copy of a sign in", async () => {
  const ace = new HermesFiles(dir)
  await ace.setEnv({ GH: "token", OTHER: "x" })
  const github = { url: "https://gh", headers: { Authorization: "Bearer ${GH}" }, enabled: true }
  await ace.setMcpServer("github", github)
  await ace.setMcpServer("sentry", { url: "https://sentry", auth: "oauth", enabled: true })
  await ace.setMcpServer("off", { url: "https://off", enabled: false })
  const reviewer = await profile("reviewer")
  await giveConnectors(dir, "reviewer")
  expect(reviewer.mcpServers()).toEqual({ github })
  expect(reviewer.env("GH")).toBe("token")
  expect(reviewer.env("OTHER")).toBeNull()
})

test("the helper in the background is no assistant and leaves the port to Ace", async () => {
  const helper = await profile("default-ace", "plugins: { enabled: [hermes-paseo-bridge, own] }\n")
  await profile("reviewer")
  expect(assistants(dir)).toEqual(["reviewer"])
  const run = async () => ({ code: 0, stdout: "", stderr: "" })
  const wiring = { paseoServer: {}, bridgeDir: null }
  expect(await wireProfile(dir, "default-ace", wiring, run)).toBe(true)
  expect(helper.readConfig()).toEqual({ plugins: { enabled: ["own"] } })
  expect(await wireProfile(dir, "default-ace", wiring, run)).toBe(false)
})

test("a readable name lands next to what is in profile.yaml", async () => {
  await writeFile(join(dir, "profile.yaml"), "description: old\ndescription_auto: true\n")
  expect(await describeProfile(dir, "Ace", "Plans")).toBe(true)
  expect(await describeProfile(dir, "Ace", "Plans")).toBe(false)
  expect(descriptionOf(dir)).toEqual({ name: "Ace", purpose: "Plans" })
  expect(await Bun.file(join(dir, "profile.yaml")).text()).toContain("description_auto: true")
})

test("enabling the bridge is tried again when Hermes is still setting the profile up", async () => {
  await profile("reviewer")
  const bridgeDir = join(dir, "bridge")
  await mkdir(bridgeDir)
  await writeFile(join(bridgeDir, "plugin.yaml"), "name: hermes-paseo-bridge\n")
  let failures = 1
  const run = async (args: string[]) =>
    args.includes("enable") && failures-- > 0
      ? { code: 1, stdout: "", stderr: "Traceback:\n  File x\nInstallError: busy\n" }
      : { code: 0, stdout: "", stderr: "" }
  const wiring = { paseoServer: {}, bridgeDir }
  expect(await wireProfile(dir, "reviewer", wiring, run)).toBe(true)
  failures = 3
  await expect(wireProfile(dir, "reviewer", wiring, run)).rejects.toThrow(/: InstallError: busy$/)
})
