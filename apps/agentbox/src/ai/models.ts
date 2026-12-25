import type { ApiKeyProvider } from "@workspace/contract"
import type { Kv } from "../kv"

const MAX_AGE_MS = 60 * 60 * 1000
/** After a failed refresh the provider gets this long before the next try. */
const RETRY_MS = 60 * 1000
const TIMEOUT_MS = 15_000

/** Shown until the provider answered once, and for a subscription without an API key. Newest first. */
export const FALLBACK_MODELS: Record<ApiKeyProvider, string[]> = {
  anthropic: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"],
  openai: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"],
  openrouter: [
    "~anthropic/claude-sonnet-latest",
    "~anthropic/claude-opus-latest",
    "~anthropic/claude-haiku-latest",
  ],
}

/** The balanced model of each provider; the newest match wins. */
const PREFERRED: Record<ApiKeyProvider, RegExp> = {
  anthropic: /^claude-sonnet-/,
  openai: /^gpt-[\d.]+-sol$/,
  openrouter: /^~?anthropic\/claude-sonnet-[^:]+$/,
}

const REQUESTS: Record<ApiKeyProvider, (key: string) => [string, Record<string, string>]> = {
  anthropic: (key) => [
    "https://api.anthropic.com/v1/models?limit=1000",
    { "x-api-key": key, "anthropic-version": "2023-06-01" },
  ],
  openai: (key) => ["https://api.openai.com/v1/models", { authorization: `Bearer ${key}` }],
  openrouter: (key) => [
    "https://openrouter.ai/api/v1/models?supported_parameters=tools&sort=newest",
    { authorization: `Bearer ${key}` },
  ],
}

/** Lists Claude's models for everyone: a subscription has no key to ask Anthropic with. */
const PUBLIC_MODELS = "https://openrouter.ai/api/v1/models"

const get = (url: string, headers: Record<string, string>) =>
  fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })

const fetchModels = (provider: ApiKeyProvider, key: string) => get(...REQUESTS[provider](key))

/** Asks the provider whether it accepts the key. OpenRouter lists models for anyone, so it has its own check. */
export const checkKey = (provider: ApiKeyProvider, key: string) =>
  provider === "openrouter"
    ? get("https://openrouter.ai/api/v1/key", { authorization: `Bearer ${key}` })
    : fetchModels(provider, key)

interface ModelRow {
  id: string
  created?: number
  created_at?: string
}

const age = (m: ModelRow) => m.created ?? Date.parse(m.created_at ?? "") / 1000

/** OpenAI lists everything it serves: keep chat models, drop dated snapshots and other modalities. */
const openaiChat = (id: string) =>
  /^(gpt-|o\d|chatgpt-)/.test(id) &&
  !/audio|realtime|image|transcribe|tts|search|instruct|live|^gpt-3|-\d{4}(-|$)/.test(id)

/** Model ids of a provider's list answer that Ace can chat with, newest first. */
export function chatModels(provider: ApiKeyProvider, body: unknown): string[] {
  const rows = (body as { data?: ModelRow[] } | null)?.data ?? []
  return rows
    .filter((m) => provider !== "openai" || openaiChat(m.id))
    .filter((m) => !m.id.endsWith(":batch"))
    .sort((a, b) => (age(b) || 0) - (age(a) || 0))
    .map((m) => m.id)
}

/** "anthropic/claude-opus-5.6" in the public list is "claude-opus-5-6" at Anthropic. Newest first. */
export function claudeModels(body: unknown): string[] {
  return chatModels("openrouter", body)
    .map((id) => /^anthropic\/(claude-(?:opus|sonnet|haiku|fable)-[\d.]+)$/.exec(id)?.[1])
    .flatMap((id) => (id ? [id.replaceAll(".", "-")] : []))
}

export const defaultModel = (provider: ApiKeyProvider, models: string[]) =>
  models.find((m) => PREFERRED[provider].test(m)) ??
  models[0] ??
  (FALLBACK_MODELS[provider][0] as string)

/** Live model lists, cached for an hour. A stale list is served while the new one loads. */
export class ModelCatalog {
  private readonly loading = new Map<ApiKeyProvider, Promise<void>>()
  private readonly tried = new Map<ApiKeyProvider, number>()

  constructor(
    private readonly kv: Kv,
    private readonly keyOf: (provider: ApiKeyProvider) => string | null,
  ) {}

  private cached(provider: ApiKeyProvider) {
    return this.kv.get<{ at: number; models: string[] }>(`ai.models.${provider}`)
  }

  async list(provider: ApiKeyProvider): Promise<string[]> {
    const cached = this.cached(provider)
    const fresh = cached && Date.now() - cached.at < MAX_AGE_MS
    const key = this.keyOf(provider)
    const askable = key !== null || provider === "anthropic"
    if (askable && !fresh && Date.now() - (this.tried.get(provider) ?? 0) > RETRY_MS) {
      const refresh = this.refresh(provider, key)
      if (!cached) await refresh
    }
    return this.cached(provider)?.models ?? FALLBACK_MODELS[provider]
  }

  /** Loads the list now; a failure keeps what is there. */
  refresh(provider: ApiKeyProvider, key: string | null): Promise<void> {
    const running = this.loading.get(provider)
    if (running) return running
    const work = this.load(provider, key)
      .catch(() => undefined)
      .finally(() => this.loading.delete(provider))
    this.tried.set(provider, Date.now())
    this.loading.set(provider, work)
    return work
  }

  private async load(provider: ApiKeyProvider, key: string | null) {
    const res = await (key ? fetchModels(provider, key) : get(PUBLIC_MODELS, {}))
    if (!res.ok) return
    const body = await res.json()
    this.save(provider, key ? chatModels(provider, body) : claudeModels(body))
  }

  store(provider: ApiKeyProvider, body: unknown) {
    this.save(provider, chatModels(provider, body))
  }

  private save(provider: ApiKeyProvider, models: string[]) {
    if (models.length) this.kv.set(`ai.models.${provider}`, { at: Date.now(), models })
  }
}
