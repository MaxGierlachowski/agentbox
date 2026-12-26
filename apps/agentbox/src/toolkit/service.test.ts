// biome-ignore-all lint/suspicious/noTemplateCurlyInString: catalog values hold ${NAME} references
import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CatalogItem } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { type CatalogData, CatalogService } from "../catalog/service"
import { FlowRegistry } from "../flows/flows"
import { HermesFiles } from "../hermes/config"
import { HermesRestart } from "../hermes/restart"
import type { HostAction } from "../host/helper"
import { Kv } from "../kv"
import { RunService } from "../runs/service"
import { ToolkitService } from "./service"

const base = {
  summary: "x",
  source: ["curated"],
  tier: "T0",
  licence: "MIT",
  roles: [],
  auth: { type: "none" },
  env: [],
  targets: ["hermes"],
  pinned_version: null,
  requires: [],
  tags: [],
}
const cli = (name: string) => ({
  ...base,
  id: `cli.${name}`,
  kind: "cli",
  name,
  install: { cli: { plan: `cli.${name}` } },
})
const mcp = (name: string, extra: object = {}) => ({
  ...base,
  id: `mcp.${name}`,
  kind: "mcp",
  name,
  install: { mcp: { transport: "http", url: `https://${name}.test/mcp` } },
  ...extra,
})
const items = [
  cli("jq"),
  cli("rg"),
  cli("bad"),
  cli("docker"),
  mcp("docs"),
  mcp("wiki"),
  mcp("needsbad", { requires: ["cli.bad"] }),
  mcp("needsdocker", { requires: ["cli.docker"] }),
  mcp("keyed", {
    auth: { type: "api_key" },
    env: [{ name: "KEYED_TOKEN", secret: true, required: true }],
    install: {
      mcp: { transport: "http", url: "https://k.test", headers: { "x-key": "${KEYED_TOKEN}" } },
    },
  }),
  mcp("client", {
    auth: { type: "oauth" },
    env: [
      { name: "CLIENT_ID", secret: false, required: true },
      { name: "CLIENT_SECRET", secret: true, required: true },
    ],
    install: {
      mcp: {
        transport: "http",
        url: "https://c.test",
        oauth: { client_id: "${CLIENT_ID}", client_secret: "${CLIENT_SECRET}" },
      },
    },
  }),
  ...["doctor", "help"].map((name) => ({
    ...base,
    id: `skill.${name}`,
    kind: "skill",
    name,
    install: { skill: { source: "agentbox", path: `skills/${name}`, category: "agentbox" } },
  })),
] as unknown as CatalogItem[]
const bundles = [{ id: "base", skills: ["skill.doctor", "skill.help"] }]
const skills = { "skills/doctor": { "SKILL.md": "new" }, "skills/help": { "SKILL.md": "help" } }

let home: string
let idle: Promise<void>
let kv: Kv
let calls: HostAction[]
/** Runs before each root action; tests use it to act in the middle of an install. */
let onHost: (a: HostAction) => void | Promise<void>
let runs: RunService
let toolkit: ToolkitService
let files: HermesFiles

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "toolkit-"))
  idle = Promise.resolve()
  calls = []
  onHost = () => {}
  const db = openDb(":memory:")
  kv = new Kv(db)
  runs = new RunService(db)
  files = new HermesFiles(home)
  const secrets = new Map<string, string>()
  const de = { items: {}, bundles: {} }
  const data = { items, bundles, de, skills, soul: {} } as unknown as CatalogData
  toolkit = new ToolkitService({
    catalog: new CatalogService(kv, () => toolkit.installed(), data),
    hermes: {} as never,
    files,
    runs,
    kv,
    secrets: {
      set: async (k: string, v: string) => void secrets.set(k, v),
      has: (k: string) => secrets.has(k),
      reveal: (k: string) => secrets.get(k),
    } as never,
    flows: new FlowRegistry(),
    home,
    hermesSrc: home,
    cacheDir: home,
    selection: () => ({ skills: [], mcps: ["mcp.docs", "mcp.gone"], clis: [] }),
    afterChange: async () => {},
    restart: new HermesRestart(kv, host),
    host,
  })
})
const host = async (a: HostAction) => {
  calls.push(a)
  if (a.action === "restart-idle") await idle
  await onHost(a)
  if (a.action === "cli" && a.ids.includes("cli.bad")) throw new Error("exit 2")
  return { code: 0, stdout: "", stderr: "" }
}
afterEach(() => rmSync(home, { recursive: true, force: true }))

const log = async (id: string) => {
  let text = ""
  for await (const e of runs.stream(id, 0)) if (e.type === "provider.log") text += e.data
  return text
}
const restarts = () => calls.filter((c) => c.action === "restart-idle").length

test("one broken item does not stop the others, and Hermes restarts anyway", async () => {
  const run = await toolkit.apply(["mcp.docs", "cli.bad", "cli.jq", "mcp.needsbad"], [], "me")
  expect(await runs.wait(run.id)).toBe("failed")
  expect(await log(run.id)).toContain("2 of 4 installed. Not installed: bad, needsbad.")
  const state = toolkit.get()
  expect(state.installed.clis).toContain("cli.jq")
  expect(state.installed.mcps).toContain("mcp.docs")
  expect(state.issues.map((i) => [i.id, i.state])).toEqual([
    ["cli.bad", "failed"],
    ["mcp.needsbad", "failed"],
  ])
  expect(state.run).toBeNull()
  expect(restarts()).toBe(1)
})

test("command line tools are installed together first", async () => {
  await runs.wait((await toolkit.apply(["cli.jq", "cli.rg"], [], "me")).id)
  expect(calls[0]).toEqual({ action: "cli", ids: ["cli.jq", "cli.rg"] })
})

test("a second apply joins the running install", async () => {
  let second: string | undefined
  onHost = async (a) => {
    if (a.action !== "cli" || second) return
    second = ""
    second = (await toolkit.apply(["cli.jq", "mcp.wiki"], [], "me")).id
    expect(toolkit.get().run).toMatchObject({ id: second, done: 0, total: 3 })
  }
  const run = await toolkit.apply(["cli.jq", "mcp.docs"], [], "me")
  expect(await runs.wait(run.id)).toBe("succeeded")
  expect(second).toBe(run.id)
  expect(toolkit.get().installed.mcps).toEqual(expect.arrayContaining(["mcp.docs", "mcp.wiki"]))
  expect(restarts()).toBe(1)
  expect(runs.list(10)).toHaveLength(1)
})

test("an item that needs a key waits, and installs once the key is there", async () => {
  const first = await toolkit.apply(["mcp.keyed"], [], "me")
  expect(await runs.wait(first.id)).toBe("succeeded")
  expect(toolkit.get().issues).toMatchObject([{ id: "mcp.keyed", state: "waiting" }])
  const second = await toolkit.apply(["mcp.keyed"], [], "me", {
    "mcp.keyed": { KEYED_TOKEN: "secret-1" },
  })
  expect(await runs.wait(second.id)).toBe("succeeded")
  expect(toolkit.get().issues).toEqual([])
  expect(files.env("KEYED_TOKEN")).toBe("secret-1")
})

test("a pre-registered OAuth client reaches the config as references", async () => {
  const env = { "mcp.client": { CLIENT_ID: "id-1", CLIENT_SECRET: "secret-1" } }
  await runs.wait((await toolkit.apply(["mcp.client"], [], "me", env)).id)
  expect(files.mcpServers().client).toMatchObject({
    auth: "oauth",
    oauth: { client_id: "${CLIENT_ID}", client_secret: "${CLIENT_SECRET}" },
  })
})

test("cancel stops before the next item", async () => {
  onHost = (a) => {
    if (a.action === "cli") runs.cancel(toolkit.get().run?.id ?? "")
  }
  const run = await toolkit.apply(["cli.jq", "mcp.docs", "mcp.wiki"], [], "me")
  expect(await runs.wait(run.id)).toBe("cancelled")
  expect(toolkit.get().installed.mcps).not.toContain("mcp.docs")
  expect(await log(run.id)).toContain("Stopped. 1 of 3 installed.")
})

test("the install ends while Ace is still busy; the restart it needs is not forgotten", async () => {
  let finish = () => {}
  idle = new Promise((resolve) => {
    finish = resolve
  })
  expect(await runs.wait((await toolkit.apply(["mcp.docs"], [], "me")).id)).toBe("succeeded")
  expect(toolkit.get().run).toBeNull()
  expect(restarts()).toBe(1)

  // agentbox itself restarts now: the next process finds the restart that is still due.
  const next = new HermesRestart(kv, host).whenIdle()
  expect(restarts()).toBe(2)
  finish()
  await next
  await new HermesRestart(kv, host).whenIdle()
  expect(restarts()).toBe(2)
})

test("a restart that failed is tried again, and only when one is due", async () => {
  onHost = (a) => {
    if (a.action === "restart-idle") throw new Error("no sudo")
  }
  const restart = new HermesRestart(kv, host)
  await restart.whenIdle()
  expect(restarts()).toBe(0)
  restart.needed()
  await restart.whenIdle()
  onHost = () => {}
  await restart.whenIdle()
  await restart.whenIdle()
  expect(restarts()).toBe(2)
})

test("a tool unticked during the install is not installed", async () => {
  onHost = async (a) => {
    if (a.action === "cli") await toolkit.apply([], ["mcp.docs"], "me")
  }
  await runs.wait((await toolkit.apply(["cli.jq", "mcp.docs", "mcp.wiki"], [], "me")).id)
  const { mcps, clis } = toolkit.get().installed
  expect(clis).toContain("cli.jq")
  expect(mcps).toContain("mcp.wiki")
  expect(mcps).not.toContain("mcp.docs")
})

test("only the owner can add Docker, the assistant can keep it", async () => {
  for (const id of ["cli.docker", "mcp.needsdocker"])
    await expect(toolkit.apply([id], [], "cli")).rejects.toThrow("Docker gives full control")
  expect(calls).toEqual([])
  await runs.wait((await toolkit.apply(["cli.docker"], [], "me@example.org")).id)
  const again = await toolkit.apply(["cli.docker", "cli.jq"], [], "cli")
  expect(await runs.wait(again.id)).toBe("succeeded")
})

test("a connector counts as connected only with a stored token", () => {
  expect(existsSync(join(home, "mcp-tokens"))).toBe(false)
  expect(toolkit.get().connected).toEqual([])
})

test("items that left the catalog are ignored", async () => {
  expect(toolkit.get().selection.mcps).toEqual(["mcp.docs"])
  const run = await toolkit.apply(["mcp.docs", "mcp.gone"], [], "me")
  expect(await runs.wait(run.id)).toBe("succeeded")
  mkdirSync(join(home, "mcp-tokens"))
  writeFileSync(join(home, "mcp-tokens", "docs.json"), "{}")
  expect(toolkit.get().connected).toEqual(["mcp.docs"])
  await expect(toolkit.apply(["mcp.gone"], [], "me")).rejects.toThrow("Unknown")
})

test("an update brings new box skills and refreshes the old ones, once per version", async () => {
  const skill = (name: string) => join(home, "skills/agentbox", name, "SKILL.md")
  await toolkit.refreshOwnSkills("1")
  expect(existsSync(skill("help"))).toBe(false)

  await runs.wait((await toolkit.apply(["skill.doctor"], [], "me")).id)
  writeFileSync(skill("doctor"), "old")
  await toolkit.refreshOwnSkills("2")
  expect(readFileSync(skill("doctor"), "utf8")).toBe("new")
  expect(readFileSync(skill("help"), "utf8")).toBe("help")
  expect(toolkit.installed().has("skill.help")).toBe(true)

  writeFileSync(skill("doctor"), "changed by Ace")
  await toolkit.refreshOwnSkills("2")
  expect(readFileSync(skill("doctor"), "utf8")).toBe("changed by Ace")
})
