import type { ApiKeyProvider, ModelInfo } from "@workspace/contract"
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
  /** OpenRouter. */
  name?: string
  /** Anthropic. */
  display_name?: string
  created?: number
  created_at?: string
}

const age = (m: ModelRow) => m.created ?? Date.parse(m.created_at ?? "") / 1000

/** OpenAI lists everything it serves: keep chat models, drop dated snapshots and other modalities. */
const openaiChat = (id: string) =>
  /^(gpt-|o\d|chatgpt-)/.test(id) &&
  !/audio|realtime|image|transcribe|tts|search|instruct|live|^gpt-3|-\d{4}(-|$)/.test(id)

const YEAR_S = 365 * 24 * 60 * 60

/** "claude-opus-5-6" → "Claude Opus 5.6", for providers that send no name. */
export const readableName = (id: string) =>
  id
    .replace(/^~?[^/]+\//, "")
    .replace(/(\d)-(?=\d{1,2}(-|$))/g, "$1.")
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .replace(/^Gpt /, "GPT-")

/** The kind of a model without its version: "claude-opus-5-6" and "claude-opus-4-8" are both "claude-opus". */
const family = (id: string) =>
  id
    .replace(/[\d.]+/g, "")
    .replace(/-+/g, "-")
    .replace(/-$/, "")

/** Chat models of a provider's list answer, newest first. */
export function chatModels(provider: ApiKeyProvider, body: unknown, now = Date.now()): ModelInfo[] {
  const rows = (body as { data?: ModelRow[] } | null)?.data ?? []
  const seen = new Set<string>()
  return rows
    .filter((m) => provider !== "openai" || openaiChat(m.id))
    .filter((m) => !m.id.endsWith(":batch"))
    .sort((a, b) => (age(b) || 0) - (age(a) || 0))
    .map((m) => {
      const kind = family(m.id)
      const newest = !seen.has(kind)
      seen.add(kind)
      const old = now / 1000 - (age(m) || now / 1000) > YEAR_S
      return {
        id: m.id,
        name: m.display_name ?? m.name ?? readableName(m.id),
        current: newest && !old,
      }
    })
}

/** "anthropic/claude-opus-5.6" in the public list is "claude-opus-5-6" at Anthropic. Newest first. */
export function claudeModels(body: unknown): ModelInfo[] {
  return chatModels("openrouter", body).flatMap((m) => {
    const id = /^anthropic\/(claude-(?:opus|sonnet|haiku|fable)-[\d.]+)$/.exec(m.id)?.[1]
    return id
      ? [{ ...m, id: id.replaceAll(".", "-"), name: m.name.replace(/^Anthropic: /, "") }]
      : []
  })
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
    const saved = this.kv.get<{ at: number; list?: ModelInfo[] }>(`ai.models.${provider}`)
    // Older versions saved the ids only: ask again for the names.
    return saved?.list ? { at: saved.at, list: saved.list } : null
  }

  async list(provider: ApiKeyProvider): Promise<string[]> {
    return (await this.info(provider)).map((m) => m.id)
  }

  async info(provider: ApiKeyProvider): Promise<ModelInfo[]> {
    const cached = this.cached(provider)
    const fresh = cached && Date.now() - cached.at < MAX_AGE_MS
    const key = this.keyOf(provider)
    const askable = key !== null || provider === "anthropic"
    if (askable && !fresh && Date.now() - (this.tried.get(provider) ?? 0) > RETRY_MS) {
      const refresh = this.refresh(provider, key)
      if (!cached) await refresh
    }
    return (
      this.cached(provider)?.list ??
      FALLBACK_MODELS[provider].map((id) => ({ id, name: readableName(id), current: true }))
    )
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

  private save(provider: ApiKeyProvider, list: ModelInfo[]) {
    if (list.length) this.kv.set(`ai.models.${provider}`, { at: Date.now(), list })
  }
}
