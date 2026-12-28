import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SecretStore } from "@workspace/infra/secrets"
import { FlowRegistry } from "../flows/flows"
import type { Hermes, HermesCredential } from "../hermes/hermes"
import type { Kv } from "../kv"
import { PaseoConfig } from "../paseo/accounts"
import type { RunService } from "../runs/service"
import { chatModels, claudeModels, defaultModel, FALLBACK_MODELS } from "./models"
import { AiService, explainProbe } from "./service"

/** Behaves like `hermes auth` v1.1.1: appends keys, knows "openai-api" but not "openai". */
class FakeHermes {
  home = "/nonexistent"
  pool: Record<string, (HermesCredential & { key: string })[]> = {}
  config: Record<string, string> = {}
  chats = 0
  answer: (prompt: string) => Promise<string> = async (prompt) => prompt.split(": ")[1] ?? ""
  private next = 1

  private entries(provider: string) {
    if (provider === "openai") throw new Error("Unknown provider 'openai'")
    this.pool[provider] ??= []
    return this.pool[provider]
  }
  async authList(provider: string) {
    return [...this.entries(provider)]
  }
  async authAddApiKey(provider: string, key: string) {
    this.entries(provider).push({ id: `c${this.next++}`, type: "api_key", key })
  }
  async authRemove(provider: string, id: string) {
    this.pool[provider] = this.entries(provider).filter((c) => c.id !== id)
  }
  async authFirst(provider: string, id: string) {
    this.entries(provider).sort((a, b) => Number(b.id === id) - Number(a.id === id))
  }
  async configSet(key: string, value: string) {
    this.config[key] = value
  }
  chat(prompt: string) {
    this.chats++
    return this.answer(prompt)
  }
}

const realFetch = globalThis.fetch
let dir: string
let hermes: FakeHermes
let paseo: PaseoConfig
let secrets: Map<string, string>
let kv: Map<string, unknown>
let ai: AiService
let shared: { dir: string | null; whenIdle: boolean }[]
let models: (string | undefined)[]
let ready: Set<string>
let answer: (url: string) => Response

const agentsEnv = () =>
  (paseo.read() as { agents: { providers: { claude: { env: Record<string, string> } } } }).agents
    .providers.claude.env

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ai-"))
  hermes = new FakeHermes()
  paseo = new PaseoConfig(join(dir, "paseo"), join(dir, "accounts"))
  secrets = new Map()
  kv = new Map()
  answer = () => Response.json({ data: [{ id: "claude-sonnet-9", created_at: "2030-01-01" }] })
  globalThis.fetch = (async (url: string) => answer(String(url))) as unknown as typeof fetch
  shared = []
  models = []
  ready = new Set()
  ai = create("settings")
})
const create = (planForAce: "shared" | "settings" | "never") =>
  new AiService({
    planForAce,
    accountAdded: async () => {},
    shareLogin: async (dir, whenIdle) => void shared.push({ dir, whenIdle }),
    shareModel: async (gone) => void models.push(gone ?? hermes.config["model.default"]),
    flows: new FlowRegistry(),
    paseo,
    hermes: hermes as unknown as Hermes,
    secrets: {
      sealed: false,
      has: (k: string) => secrets.has(k),
      reveal: (k: string) => secrets.get(k),
      set: async (k: string, v: string) => void secrets.set(k, v),
      delete: async (k: string) => secrets.delete(k),
    } as unknown as SecretStore,
    runs: { addRedaction: () => {} } as unknown as RunService,
    kv: {
      get: (k: string) => kv.get(k) ?? null,
      set: (k: string, v: unknown) => void kv.set(k, v),
      delete: (k: string) => void kv.delete(k),
    } as unknown as Kv,
  })
afterEach(async () => {
  globalThis.fetch = realFetch
  await rm(dir, { recursive: true, force: true })
})

test("the first key becomes Ace's model and is tested without anybody asking", async () => {
  hermes.answer = async (prompt) => {
    await Bun.sleep(50)
    return prompt.split(": ")[1] ?? ""
  }
  const before = await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  expect(before.hermes).toMatchObject({ source: "api-key", model: "claude-sonnet-9", ready: false })
  expect(await ai.probe()).toMatchObject({ ok: true })
  expect((await ai.status()).hermes.ready).toBe(true)
  expect(hermes.chats).toBe(1) // probe() joined the test that was already running
  expect(agentsEnv()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-first" })
})

test("a failed test says why and stays visible in the status", async () => {
  hermes.answer = async () => {
    throw new Error("/usr/local/bin/hermes exited with 1: Your credit balance is too low")
  }
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  const { ok, message } = await ai.probe()
  expect(ok).toBe(false)
  expect(message).toContain("no credit left")
  expect((await ai.status()).hermes).toMatchObject({ ready: false, message })
})

test("a test of the previous model never speaks for the new one", async () => {
  let release = () => {}
  hermes.answer = (prompt) =>
    hermes.chats === 1
      ? new Promise((_, reject) => {
          release = () => reject(new Error("HTTP 401"))
        })
      : Promise.resolve(prompt.split(": ")[1] ?? "")
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  const old = ai.probe()
  await ai.setHermesModel({ source: "api-key", provider: "anthropic", model: "claude-opus-9" })
  release()
  expect(await old).toMatchObject({ ok: true })
  expect((await ai.status()).hermes).toMatchObject({ model: "claude-opus-9", ready: true })
})

test.each([
  [401, "rejected this key"],
  [403, "rejected this key"],
  [429, "limiting requests"],
  [503, "error 503"],
])("a key the provider answers with %d is an error and is not saved", async (status, message) => {
  answer = () => new Response("", { status })
  await expect(ai.setApiKey({ provider: "openai", key: "sk-nope-nope" })).rejects.toThrow(message)
  expect(secrets.size).toBe(0)
  expect(hermes.pool).toEqual({})
})

test("an unreachable provider is an error too", async () => {
  answer = () => {
    throw new Error("offline")
  }
  await expect(ai.setApiKey({ provider: "openai", key: "sk-nope-nope" })).rejects.toThrow(
    "could not reach OpenAI",
  )
})

test("replacing a key removes the old one, removing it leaves nothing behind", async () => {
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-second" })
  expect(hermes.pool.anthropic?.map((c) => c.key)).toEqual(["sk-ant-second"])
  await ai.probe()
  await ai.removeApiKey("anthropic")
  expect(models).toEqual(["claude-sonnet-9", "claude-sonnet-9", "anthropic"])
  expect(hermes.pool.anthropic).toEqual([])
  expect((await ai.status()).hermes).toMatchObject({ source: "none", ready: false })
  expect(agentsEnv()).toEqual({})
})

test("connected: chosen in the setup or on the command line, and gone with its last key", async () => {
  expect(ai.connected()).toBe(false)
  hermes.home = dir
  await Bun.write(join(dir, "config.yaml"), "model:\n  default: some-model\n")
  expect(ai.connected()).toBe(true)
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  await ai.probe()
  expect(ai.connected()).toBe(true)
  await ai.removeApiKey("anthropic")
  expect(ai.connected()).toBe(false)
})

test("OpenAI keys go to the provider id Hermes knows", async () => {
  answer = () =>
    Response.json({
      data: [
        { id: "gpt-9-astra", created: 3 },
        { id: "gpt-9.1-sol", created: 2 },
      ],
    })
  const { hermes: h } = await ai.setApiKey({ provider: "openai", key: "sk-proj-1234" })
  expect(h).toMatchObject({ provider: "openai", model: "gpt-9.1-sol" })
  expect(hermes.config).toEqual({ "model.provider": "openai-api", "model.default": "gpt-9.1-sol" })
  expect(hermes.pool["openai-api"]).toHaveLength(1)
})

test("a second key leaves Ace alone unless it should be used", async () => {
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  answer = () => Response.json({ data: [{ id: "gpt-9.1-sol", created: 2 }] })
  const kept = await ai.setApiKey({ provider: "openai", key: "sk-proj-1234" })
  expect(kept.hermes.provider).toBe("anthropic")
  const used = await ai.setApiKey({ provider: "openai", key: "sk-proj-1234", use: true })
  expect(used.hermes.provider).toBe("openai")
})

test("choosing the key puts it before a subscription login", async () => {
  hermes.pool.anthropic = [{ id: "sub", type: "oauth", key: "" }]
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  expect(hermes.pool.anthropic?.map((c) => c.type)).toEqual(["api_key", "oauth"])
})

test("coding agents: a Claude plan wins over keys, OpenRouter works as a gateway", async () => {
  await ai.setApiKey({ provider: "openrouter", key: "sk-or-v1-1234" })
  expect(agentsEnv()).toEqual({
    ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
    ANTHROPIC_AUTH_TOKEN: "sk-or-v1-1234",
    ANTHROPIC_API_KEY: "",
  })
  const configDir = join(dir, "accounts", "claude-me")
  await paseo.upsertAccount({ id: "claude-me", label: "Me", enabled: false, configDir })
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  expect(agentsEnv()).toEqual({})
})

test("model lists are live, cached, and survive an outage", async () => {
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  answer = () => new Response("", { status: 500 })
  const { models, defaultModels } = await ai.status()
  expect(models.anthropic).toEqual(["claude-sonnet-9"])
  expect(models.openai).toEqual(FALLBACK_MODELS.openai)
  expect(defaultModels.anthropic).toBe("claude-sonnet-9")
})

test("chatModels: newest first, only what Ace can chat with", () => {
  const data = [
    { id: "gpt-6-luna", created: 1 },
    { id: "gpt-6.2-sol", created: 5 },
    { id: "gpt-6.2-sol-2026-10-01", created: 5 },
    { id: "gpt-realtime-3", created: 6 },
    { id: "text-embedding-4", created: 7 },
    { id: "sora-3", created: 8 },
  ]
  const now = Date.parse("2026-12-27")
  expect(chatModels("openai", { data }).map((m) => [m.id, m.name])).toEqual([
    ["gpt-6.2-sol", "GPT-6.2 Sol"],
    ["gpt-6-luna", "GPT-6 Luna"],
  ])
  const claude = [
    { id: "claude-opus-5-6", created_at: "2026-11-01T00:00:00Z" },
    { id: "claude-haiku-5-5", created_at: "2026-12-01T00:00:00Z" },
    {
      id: "claude-sonnet-5-6",
      created_at: "2026-10-01T00:00:00Z",
      display_name: "Claude Sonnet 5.6",
    },
    { id: "claude-opus-5-5", created_at: "2026-09-01T00:00:00Z" },
    { id: "claude-ancient-3", created_at: "2024-03-01T00:00:00Z" },
  ]
  const list = chatModels("anthropic", { data: claude }, now)
  expect(list.filter((m) => m.current).map((m) => m.name)).toEqual([
    "Claude Haiku 5.5",
    "Claude Opus 5.6",
    "Claude Sonnet 5.6",
  ])
  const ids = list.map((m) => m.id)
  expect(ids[0]).toBe("claude-haiku-5-5")
  expect(defaultModel("anthropic", ids)).toBe("claude-sonnet-5-6")
  expect(chatModels("anthropic", null)).toEqual([])
})

test("explainProbe never shows the command line", () => {
  for (const detail of ["HTTP 401: invalid x-api-key", "HTTP 429", "exited with 143", "what?"])
    expect(explainProbe(`/usr/local/bin/hermes exited with 1: ${detail}`)).not.toMatch(/hermes/i)
})

const accountDir = (id: string) => join(dir, "accounts", id)

/** A finished Claude sign in on a box whose accounts plugin only knows how to switch. */
async function signIn(service: AiService, id: string) {
  Object.assign(service, {
    accountsCli: async ([verb]: string[]) => ({
      code: verb === "switch" ? 0 : 1,
      stdout: "",
      stderr: "",
    }),
    reloadAgents: async () => {},
    accountStatus: async (d: string) => ({ ready: ready.has(d), email: null }),
  })
  ready.add(accountDir(id))
  // biome-ignore-start lint/complexity/useLiteralKeys: what the login flow calls when it is done
  service["pending"].set(`flow-${id}`, { id, label: id, dir: accountDir(id) })
  await service["signedIn"](`flow-${id}`)
  // biome-ignore-end lint/complexity/useLiteralKeys: see above
}

test("one Claude sign in also runs Ace where the box allows it, and only there", async () => {
  await signIn(ai, "personal")
  expect((await ai.status()).hermes.source).toBe("none")

  ai = create("shared")
  await signIn(ai, "personal")
  expect(shared).toEqual([{ dir: accountDir("personal"), whenIdle: false }])
  expect(await ai.probe()).toMatchObject({ ok: true })
  expect((await ai.status()).hermes).toMatchObject({ source: "claude-account", ready: true })
  await ai.accountRemove("personal")
  // Ace has worked by now, so the restart waits for it.
  expect(shared.at(-1)).toEqual({ dir: null, whenIdle: true })
  expect((await ai.status()).hermes.source).toBe("none")

  await expect(create("never").hermesLoginStart()).rejects.toThrow("needs an API key")
})

test("a key saved next to the shared plan stays out of Ace until it is chosen", async () => {
  ai = create("shared")
  hermes.pool.anthropic = [{ id: "old", type: "api_key", key: "sk-ant-old" }]
  await signIn(ai, "personal")
  expect(hermes.pool.anthropic).toEqual([])

  const { hermes: ace, apiKeys } = await ai.setApiKey({
    provider: "anthropic",
    key: "sk-ant-second",
  })
  expect(ace.source).toBe("claude-account")
  expect(apiKeys[0]).toMatchObject({ set: true, last4: "cond" })
  expect(hermes.pool.anthropic).toEqual([])

  const model = { provider: "anthropic", model: "claude-sonnet-9" }
  await ai.setHermesModel({ source: "api-key", ...model })
  expect(hermes.pool.anthropic?.map((c) => c.key)).toEqual(["sk-ant-second"])
})

test("choosing a model on the shared plan drops keys that came back", async () => {
  ai = create("shared")
  await signIn(ai, "personal")
  await hermes.authAddApiKey("anthropic", "sk-ant-stray")
  await ai.setHermesModel({ source: "claude-account", provider: "anthropic", model: "claude-x" })
  expect(hermes.pool.anthropic).toEqual([])
  expect(kv.get("ai.hermes")).toMatchObject({ account: "personal", model: "claude-x" })
})

test("Ace moves on when its login expires, is removed, or its key goes away", async () => {
  ai = create("shared")
  const account = () => (kv.get("ai.hermes") as { account?: string } | undefined)?.account
  await signIn(ai, "one")
  await ai.probe()
  await signIn(ai, "two")
  expect(account()).toBe("one") // works, so it stays

  ready.delete(accountDir("one"))
  await signIn(ai, "three")
  expect(account()).toBe("three")
  expect(kv.get("ai.defaultAccount")).toBe("three")
  await ai.accountRemove("three")
  expect(account()).toBe("two")
  expect(shared.at(-1)?.dir).toBe(accountDir("two"))

  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first", use: true })
  expect(account()).toBeUndefined()
  await ai.removeApiKey("anthropic")
  expect(account()).toBe("two")
})

test("a login that is signed in but gets no answer is replaced by the next sign in", async () => {
  ai = create("shared")
  hermes.answer = async () => {
    throw new Error("HTTP 401")
  }
  await signIn(ai, "one")
  await ai.probe()
  await signIn(ai, "two")
  expect(kv.get("ai.hermes")).toMatchObject({ account: "two" })
})

test("a failure after the account was saved never costs the account", async () => {
  ai = create("shared")
  hermes.configSet = async () => {
    throw new Error("disk full")
  }
  await expect(signIn(ai, "personal")).rejects.toThrow("Ace could not be set up")
  const { accounts } = await ai.status()
  expect(accounts).toMatchObject([{ slug: "personal", status: "ready" }])
  // biome-ignore lint/complexity/useLiteralKeys: a new sign in removes what is still pending
  expect(ai["pending"].size).toBe(0)
})

test("removing the account clears Ace's choice even when the restart fails", async () => {
  ai = create("shared")
  await signIn(ai, "personal")
  // biome-ignore lint/complexity/useLiteralKeys: the restart of a box in trouble
  ai["deps"].shareLogin = async () => {
    throw new Error("no sudo")
  }
  await expect(ai.accountRemove("personal")).rejects.toThrow("The account is removed")
  expect((await ai.status()).hermes.source).toBe("none")
})

test("a subscription without a key still gets the current Claude models", () => {
  const data = [
    { id: "anthropic/claude-sonnet-5.5", created: 1 },
    { id: "anthropic/claude-opus-5.6", created: 3 },
    { id: "anthropic/claude-opus-5.6:batch", created: 3 },
    { id: "~anthropic/claude-opus-latest", created: 4 },
    { id: "openai/gpt-6", created: 5 },
    { id: "anthropic/claude-sonnet-5.6", created: 2 },
  ]
  expect(claudeModels({ data }).map((m) => m.id)).toEqual([
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-sonnet-5-5",
  ])
})

test("a model that was changed in Agentbox UI is the one the status names", async () => {
  hermes.home = dir
  const change = (provider: string, model: string) =>
    writeFile(join(dir, "config.yaml"), `model: { provider: ${provider}, default: ${model} }\n`)
  await ai.setApiKey({ provider: "anthropic", key: "sk-ant-first" })
  await change("anthropic", "claude-opus-9")
  expect((await ai.status()).hermes).toMatchObject({ source: "api-key", model: "claude-opus-9" })
  await change("openai-api", "gpt-9")
  expect((await ai.status()).hermes).toMatchObject({ provider: "openai", model: "gpt-9" })
})
