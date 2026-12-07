import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HermesFiles } from "../hermes/config"
import { AiService } from "./service"

const KEY = "sk-ant-test-0000"
let dir: string
let calls: string[]
let restarts: number
let ai: AiService
let files: HermesFiles
let secrets: Map<string, string>
let answer = () => {}

function fakeKv() {
  const m = new Map<string, unknown>()
  return {
    get: (k: string) => m.get(k) ?? null,
    set: (k: string, v: unknown) => void m.set(k, v),
    delete: (k: string) => void m.delete(k),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ai-service-"))
  calls = []
  restarts = 0
  files = new HermesFiles(dir)
  secrets = new Map([["ai.anthropic_api_key", KEY]])
  const kv = fakeKv()
  kv.set("ai.defaultAccount", "claude-personal")
  const deps = {
    flows: {},
    paseo: {
      accounts: () => [
        { id: "claude-personal", label: "Personal", enabled: true, configDir: "/acct/personal" },
      ],
    },
    hermes: {
      authSetApiKey: async (p: string, k: string | null) => void calls.push(`key ${p} ${k}`),
      configSet: async (k: string, v: string) => void calls.push(`set ${k} ${v}`),
      chat: () =>
        new Promise<string>((resolve) => {
          answer = () => resolve("READY")
        }),
    },
    files,
    secrets: {
      sealed: false,
      has: (r: string) => secrets.has(r),
      reveal: (r: string) => secrets.get(r) ?? "",
      delete: async (r: string) => secrets.delete(r),
    },
    runs: {},
    kv,
    restartHermes: async () => void restarts++,
  }
  ai = new AiService(deps as unknown as ConstructorParameters<typeof AiService>[0])
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test("on the Claude subscription Hermes borrows the default account's login", async () => {
  await ai.setHermesModel({ source: "claude-account", provider: "anthropic", model: "m1" })
  expect(files.env("CLAUDE_CONFIG_DIR")).toBe("/acct/personal")
  expect(restarts).toBe(1)
  // No Anthropic key in Hermes' pool: it would win over the borrowed login.
  expect(calls).toEqual([
    "key anthropic null",
    "set model.provider anthropic",
    "set model.default m1",
  ])
  expect((await ai.status()).hermes).toMatchObject({ source: "claude-account", checking: true })
  answer()
  await Bun.sleep(0)
  expect((await ai.status()).hermes).toMatchObject({ ready: true, checking: false })
})

test("on the API key Hermes gets the key and stops borrowing the login", async () => {
  await ai.setHermesModel({ source: "claude-account", provider: "anthropic", model: "m1" })
  calls = []
  await ai.setHermesModel({ source: "api-key", provider: "anthropic", model: "m1" })
  expect(files.env("CLAUDE_CONFIG_DIR")).toBeNull()
  expect(restarts).toBe(2)
  expect(calls[0]).toBe(`key anthropic ${KEY}`)
})

test("when its key goes away Hermes falls back to the Claude subscription", async () => {
  secrets.set("ai.openai_api_key", "sk-openai")
  await ai.setHermesModel({ source: "api-key", provider: "openai", model: "m2" })
  await ai.removeApiKey("openai")
  const { hermes } = await ai.status()
  expect(hermes).toMatchObject({ source: "claude-account", provider: "anthropic" })
  expect(files.env("CLAUDE_CONFIG_DIR")).toBe("/acct/personal")
})

test("a model without a working source is refused", async () => {
  secrets.clear()
  await expect(
    ai.setHermesModel({ source: "api-key", provider: "openai", model: "m2" }),
  ).rejects.toThrow("Add a openai API key first")
})
