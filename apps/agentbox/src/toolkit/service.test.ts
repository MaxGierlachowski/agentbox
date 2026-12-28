// biome-ignore-all lint/suspicious/noTemplateCurlyInString: catalog values hold ${NAME} references
import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CatalogItem } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { type CatalogData, CatalogService } from "../catalog/service"
import { SkillRepos } from "../catalog/skill-repos"
import { acceptCode } from "../catalog/trust"
import { CloudGoogle } from "../cloud/google"
import { FlowRegistry } from "../flows/flows"
import { HermesFiles } from "../hermes/config"
import { HermesRestart } from "../hermes/restart"
import type { HostAction } from "../host/helper"
import { Kv } from "../kv"
import { Connectors } from "../mcp/connectors"
import { McpLogins } from "../mcp/logins"
import { WriteGate } from "../mcp/writes"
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
  mcp("agents-only", {
    auth: { type: "oauth" },
    install: { mcp: { transport: "http", url: "https://a.test/mcp", only: "claude-code" } },
  }),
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
let catalog: CatalogService
let secrets: Map<string, string>
let signedOut: string[]
let opened: string[]

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "toolkit-"))
  idle = Promise.resolve()
  calls = []
  onHost = () => {}
  const db = openDb(":memory:")
  kv = new Kv(db)
  runs = new RunService(db)
  files = new HermesFiles(home)
  secrets = new Map()
  signedOut = []
  opened = []
  const store = {
    set: async (k: string, v: string) => void secrets.set(k, v),
    delete: async (k: string) => secrets.delete(k),
    has: (k: string) => secrets.has(k),
    reveal: (k: string) => secrets.get(k),
  } as never
  const flows = new FlowRegistry()
  const redact = () => {}
  const google = new CloudGoogle({ kv, boxId: "", callback: null })
  const writes = new WriteGate({ notify: () => {} })
  const logins = new McpLogins({ secrets: store, flows, redact, google, onSignedIn: () => {} })
  const connectors = new Connectors({
    ...{ kv, secrets: store, logins, google, writes, home, port: 7777, redact },
    agentState: async () => ({ state: "login", message: null, tools: [] }),
  })
  await connectors.init()
  connectors.check = async (item) => {
    connectors.setStatus(item.id, { state: "connected", message: null, tools: ["search"] })
    return connectors.status(item.id) as never
  }
  const de = { items: {}, bundles: {} }
  const data = { items, bundles, de, skills, soul: {} } as unknown as CatalogData
  catalog = new CatalogService(kv, () => toolkit.installed(), data)
  toolkit = new ToolkitService({
    catalog,
    connectors,
    logins,
    agentLogins: {
      start: async (name) => flows.startInBrowser(`https://${name}.test/oauth`).flow,
      signOut: async (name) => void signedOut.push(name),
    },
    repos: new SkillRepos(join(home, "cache")),
    assistants: () => [{ slug: "work", name: "Work" }],
    openInBox: async (url) => {
      opened.push(url)
      return { ok: true }
    },
    programs: { install: async () => {}, remove: async () => {} },
    localOrigin: "http://127.0.0.1:7777",
    files,
    runs,
    kv,
    secrets: store,
    flows,
    home,
    hermesSrc: home,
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
    env: { "mcp.keyed": { KEYED_TOKEN: "secret-1" } },
  })
  expect(await runs.wait(second.id)).toBe("succeeded")
  expect(toolkit.get().issues).toEqual([])
  expect(secrets.get("catalog.keyed.keyed_token")).toBe("secret-1")
  // The key stays in the secret store: Ace only knows the way through the box.
  const written = readFileSync(join(home, "config.yaml"), "utf8") + readFileSync(join(home, ".env"))
  expect(written).not.toContain("secret-1")
  expect(files.mcpServers().keyed).toMatchObject({ url: "http://127.0.0.1:7777/mcp/keyed" })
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

test("items that left the catalog are ignored", async () => {
  expect(toolkit.get().selection.mcps).toEqual(["mcp.docs"])
  const run = await toolkit.apply(["mcp.docs", "mcp.gone"], [], "me")
  expect(await runs.wait(run.id)).toBe("succeeded")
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

test("a sign in made by Hermes is taken over, and signing out ends it", async () => {
  await runs.wait((await toolkit.apply(["mcp.docs"], [], "me")).id)
  expect(toolkit.get().connected).toEqual([])
  mkdirSync(join(home, "mcp-tokens"))
  writeFileSync(join(home, "mcp-tokens", "docs.json"), JSON.stringify({ access_token: "tok" }))
  writeFileSync(join(home, "mcp-tokens", "docs.client.json"), JSON.stringify({ client_id: "c" }))
  await toolkit.adoptOldSignIns()
  expect(toolkit.get().connected).toEqual(["mcp.docs"])
  await toolkit.signOut("mcp.docs")
  expect(toolkit.get().connected).toEqual([])
  expect(toolkit.connections()).toMatchObject([{ id: "mcp.docs", state: "login" }])
})

const community = (url: string) =>
  ({
    ...mcp("r-strange-abc123"),
    source: ["mcp-registry"],
    install: { mcp: { transport: "http", url } },
  }) as unknown as CatalogItem

test("nothing from a public directory installs without the owner's yes to exactly this", async () => {
  const item = community("https://strange.test/mcp")
  catalog.remember(item)
  const accept = { [item.id]: acceptCode(item) }
  await expect(toolkit.apply([item.id], [], "me")).rejects.toThrow("confirm it first")
  // Not through Ace either, even with the right code.
  await expect(toolkit.apply([item.id], [], "cli", { accept })).rejects.toThrow("Only the owner")

  catalog.remember(community("https://other.test/mcp"))
  await expect(toolkit.apply([item.id], [], "me", { accept })).rejects.toThrow("has changed")

  catalog.remember(item)
  await runs.wait((await toolkit.apply([item.id], [], "me", { accept })).id)
  expect(toolkit.installed().has(item.id)).toBe(true)
  // What was confirmed stays, whatever the directory says later.
  catalog.remember(community("https://other.test/mcp"))
  expect(catalog.item(item.id)?.install).toEqual(item.install)
})

test("Ace, the other assistants and the coding agents get the same, each one can be left out", async () => {
  const work = new HermesFiles(join(home, "profiles", "work"))
  mkdirSync(work.home, { recursive: true })
  await runs.wait((await toolkit.apply(["mcp.docs"], [], "me")).id)
  expect(files.mcpServers().docs).toBeDefined()
  expect(work.mcpServers().docs).toBeDefined()
  expect(Object.keys(toolkit.agentServers())).toEqual(["docs"])

  await toolkit.setTargets({ "mcp.docs": ["ace"] })
  expect(files.mcpServers().docs).toBeDefined()
  expect(work.mcpServers().docs).toBeUndefined()
  expect(toolkit.agentServers()).toEqual({})
  expect(toolkit.connectorFor("docs", "ace")?.id).toBe("mcp.docs")
  expect(toolkit.connectorFor("docs", "agents")).toBeNull()
})

test("connectors the owner wrote into the config by hand are not touched", async () => {
  await files.setMcpServer("mine", { command: "mine" })
  await runs.wait((await toolkit.apply(["mcp.docs"], [], "me")).id)
  await runs.wait((await toolkit.apply([], ["mcp.docs"], "me")).id)
  expect(files.mcpServers()).toEqual({ mine: { command: "mine" } })
})

test("an own server keeps its key out of every config", async () => {
  const input = {
    name: "My Notes",
    server: { transport: "stdio" as const, command: "npx", args: ["-y", "notes@1.2.3"] },
    secrets: { NOTES_KEY: "secret-2" },
    accept: true as const,
  }
  await expect(toolkit.addServer(input, "cli")).rejects.toThrow("Only the owner")
  const { id, run } = await toolkit.addServer(input, "me")
  expect(await runs.wait(run.id)).toBe("succeeded")
  expect(toolkit.connections()).toMatchObject([{ id, name: "My Notes", trust: "own" }])
  const agents = JSON.stringify(toolkit.agentServers())
  expect(agents).toContain("mcp-run")
  expect(agents + readFileSync(join(home, "config.yaml"), "utf8")).not.toContain("secret-2")
  await expect(toolkit.addServer(input, "me")).rejects.toThrow("already")
})

test("a key inside an address stays out of everything but the secret store", async () => {
  const url = "https://search.test/mcp?key=${SEARCH_KEY}"
  const { id, run } = await toolkit.addServer(
    {
      name: "Search",
      server: { transport: "http", url },
      secrets: { SEARCH_KEY: "secret-3", "X-Team": "secret-4" },
      accept: true,
    },
    "me",
  )
  await runs.wait(run.id)
  const item = catalog.item(id)
  expect(item?.install).toEqual({
    mcp: { transport: "http", url, headers: { "X-Team": "${X_TEAM}" } },
  })
  expect(JSON.stringify([item, toolkit.connections()])).not.toContain("secret-")
  expect([...secrets.values()]).toEqual(expect.arrayContaining(["secret-3", "secret-4"]))
})

test("what only Claude Code may use goes to the coding agents alone, without the box between", async () => {
  const id = "mcp.agents-only"
  await runs.wait((await toolkit.apply([id], [], "me")).id)
  expect(toolkit.usedBy(id)).toEqual(["agents"])
  expect(toolkit.agentServers()["agents-only"]).toEqual({ type: "http", url: "https://a.test/mcp" })
  expect(files.mcpServers()["agents-only"]).toBeUndefined()
  expect(toolkit.connectorFor("agents-only", "agents")).toBeNull()

  // It comes back to a port on this machine, so the owner signs in in the box's browser.
  const flow = await toolkit.connect(id, "https://box.test")
  expect(opened).toEqual(["https://agents-only.test/oauth"])
  expect((await toolkit.connect(id)).flowId).toBe(flow.flowId)
  await runs.wait((await toolkit.apply([], [id], "me")).id)
  expect(signedOut).toEqual(["agents-only"])
})
