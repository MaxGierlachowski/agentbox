import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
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

/** Behaves like `hermes auth` v0.23.4: appends keys, knows "openai-api" but not "openai". */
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
let shared: (string | null)[]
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
  ai = create("settings")
})
const create = (planForAce: "shared" | "settings" | "never") =>
  new AiService({
    planForAce,
    shareLogin: async (configDir) => void shared.push(configDir),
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
  expect(hermes.pool.anthropic).toEqual([])
  expect((await ai.status()).hermes).toMatchObject({ source: "none", ready: false })
  expect(agentsEnv()).toEqual({})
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
  expect(chatModels("openai", { data })).toEqual(["gpt-6.2-sol", "gpt-6-luna"])
  const claude = [
    { id: "claude-opus-5-6", created_at: "2026-11-01T00:00:00Z" },
    { id: "claude-haiku-5-5", created_at: "2026-12-01T00:00:00Z" },
    { id: "claude-sonnet-5-6", created_at: "2026-10-01T00:00:00Z" },
  ]
  const ids = chatModels("anthropic", { data: claude })
  expect(ids[0]).toBe("claude-haiku-5-5")
  expect(defaultModel("anthropic", ids)).toBe("claude-sonnet-5-6")
  expect(chatModels("anthropic", null)).toEqual([])
})

test("explainProbe never shows the command line", () => {
  for (const detail of ["HTTP 401: invalid x-api-key", "HTTP 429", "exited with 143", "what?"])
    expect(explainProbe(`/usr/local/bin/hermes exited with 1: ${detail}`)).not.toMatch(/hermes/i)
})

test("one Claude sign in also runs Ace where the box allows it, and only there", async () => {
  const signIn = (service: AiService) => {
    // The tools of a real box: the accounts plugin fails, so the config file is written instead.
    Object.assign(service, { accountsCli: async () => ({ code: 1, stdout: "", stderr: "" }) })
    Object.assign(service, { reloadAgents: async () => {} })
    // biome-ignore lint/complexity/useLiteralKeys: what the login flow calls when it is done
    return service["registerAccount"]("personal", "Personal", join(dir, "accounts", "personal"))
  }
  await signIn(ai)
  expect((await ai.status()).hermes.source).toBe("none")

  ai = create("shared")
  await signIn(ai)
  expect(shared).toEqual([join(dir, "accounts", "personal")])
  expect(await ai.probe()).toMatchObject({ ok: true })
  expect((await ai.status()).hermes).toMatchObject({ source: "claude-account", ready: true })
  await ai.accountRemove("personal")
  expect(shared.at(-1)).toBeNull()
  expect((await ai.status()).hermes.source).toBe("none")

  await expect(create("never").hermesLoginStart()).rejects.toThrow("needs an API key")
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
  expect(claudeModels({ data })).toEqual([
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-sonnet-5-5",
  ])
})
