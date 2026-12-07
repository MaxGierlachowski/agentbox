import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import type { AiStatus, ApiKeyProvider, LoginFlow } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import { exec } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import { claudeParser } from "../flows/parsers"
import type { HermesFiles } from "../hermes/config"
import type { Hermes } from "../hermes/hermes"
import type { Kv } from "../kv"
import { log } from "../log"
import { accountSlug, type PaseoConfig } from "../paseo/accounts"
import type { RunService } from "../runs/service"

const CLAUDE_BIN = "/usr/local/bin/claude"
/** paseo-multi-account's CLI (wrapper installed by `agentbox up`); talks to the running daemon. */
const ACCOUNTS_BIN = "/usr/local/bin/paseo-claude-accounts"

/** Models offered in the Hermes model picker. Anything else can be set with `hermes config`. */
export const MODELS: Record<string, string[]> = {
  anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5-20251001"],
  openai: ["gpt-5.5", "gpt-5.5-mini"],
  openrouter: ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "openai/gpt-5.5"],
}

interface HermesChoice {
  source: "claude-account" | "api-key"
  provider: string
  model: string
  account?: string
}

const PROVIDERS = ["anthropic", "openai", "openrouter"] as const

const KEY_CHECKS: Record<ApiKeyProvider, (key: string) => Promise<Response>> = {
  anthropic: (key) =>
    fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    }),
  openai: (key) =>
    fetch("https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${key}` } }),
  openrouter: (key) =>
    fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` } }),
}

export class AiService {
  /** flowId → account being logged in. */
  private readonly pending = new Map<string, { id: string; label: string; dir: string }>()
  /** The READY check running after a model change, and why the last one failed. */
  private checking: Promise<unknown> | null = null
  private checkMessage: string | null = null

  constructor(
    private readonly deps: {
      flows: FlowRegistry
      paseo: PaseoConfig
      hermes: Hermes
      files: HermesFiles
      secrets: SecretStore
      runs: RunService
      kv: Kv
      /** Restarts the Hermes gateway, which reads its .env only at start. */
      restartHermes: () => Promise<unknown>
    },
  ) {}

  private claudeEnv(dir: string) {
    return { CLAUDE_CONFIG_DIR: dir, DISABLE_AUTOUPDATER: "1" }
  }

  /** Reads `claude auth status`; tolerant to text or JSON output. */
  private async accountStatus(dir: string) {
    if (!existsSync(join(dir, ".credentials.json")))
      return { ready: false, email: null as string | null }
    const r = await exec([CLAUDE_BIN, "auth", "status"], {
      env: this.claudeEnv(dir),
      timeoutMs: 20_000,
    })
    const email = r.stdout.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? null
    return { ready: r.code === 0, email }
  }

  async status(): Promise<AiStatus> {
    const defaultId = this.deps.kv.get<string>("ai.defaultAccount")
    const accounts = await Promise.all(
      this.deps.paseo.accounts().map(async (a) => {
        const s = await this.accountStatus(a.configDir).catch(() => ({ ready: false, email: null }))
        return {
          slug: a.id,
          label: a.label,
          status: s.ready ? ("ready" as const) : ("pending" as const),
          email: s.email,
          message: s.ready ? null : "Not signed in",
          isDefault: a.id === defaultId,
        }
      }),
    )
    const pending = []
    for (const [flowId, p] of this.pending) {
      let flow: LoginFlow
      try {
        flow = this.deps.flows.get(flowId)
      } catch {
        this.pending.delete(flowId) // expired
        continue
      }
      if (flow.state === "cancelled") {
        this.pending.delete(flowId)
        continue
      }
      pending.push({
        slug: p.id,
        label: p.label,
        status: flow.state === "error" ? ("error" as const) : ("pending" as const),
        email: null,
        message: flow.message,
        isDefault: false,
      })
    }
    const known = new Set(accounts.map((a) => a.slug))
    const apiKeys = PROVIDERS.map((provider) => {
      const set = this.hasKey(provider)
      return {
        provider,
        set,
        last4: set ? this.deps.secrets.reveal(`ai.${provider}_api_key`).slice(-4) : null,
      }
    })
    const choice = this.deps.kv.get<HermesChoice>("ai.hermes")
    return {
      accounts: [...accounts, ...pending.filter((p) => !known.has(p.slug))],
      apiKeys,
      hermes: {
        source: choice?.source ?? "none",
        provider: choice?.provider ?? null,
        model: choice?.model ?? null,
        ready: this.deps.kv.get<boolean>("ai.hermesReady") === true,
        checking: this.checking !== null,
        message: this.checkMessage,
      },
      models: MODELS,
    }
  }

  async accountLoginStart(label: string): Promise<LoginFlow> {
    const taken = [
      ...this.deps.paseo.accounts().map((a) => a.id),
      ...[...this.pending.values()].map((p) => p.id),
    ]
    const id = accountSlug(label, taken)
    const dir = join(this.deps.paseo.accountsRoot, id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const flow = this.deps.flows.start(
      [CLAUDE_BIN, "auth", "login", "--claudeai"],
      claudeParser(async () => (await this.accountStatus(dir)).email),
      {
        env: this.claudeEnv(dir),
        onDone: async () => {
          await this.registerAccount(id, label, dir)
          this.pending.delete(flow.flowId)
        },
      },
    )
    this.pending.set(flow.flowId, { id, label, dir })
    // Give the CLI a moment to print the URL so the first response already carries it.
    return this.deps.flows.settleUntil(
      flow.flowId,
      (f) => Boolean(f.url) || f.state === "error",
      15_000,
    )
  }

  async accountLoginFinish(flowId: string, code: string) {
    // The pasted code goes to the PTY only; it never reaches logs.
    this.deps.runs.addRedaction(code.trim())
    this.deps.flows.write(flowId, `${code.trim()}\r`)
    return this.deps.flows.settle(flowId, 30_000)
  }

  private accountsCli(args: string[]) {
    return exec([ACCOUNTS_BIN, ...args], {
      env: { PASEO_HOME: this.deps.paseo.paseoHome, HOME: join(this.deps.paseo.paseoHome, "..") },
      timeoutMs: 60_000,
    })
  }

  /**
   * Registers the signed-in account with paseo-multi-account, which writes the provider entry
   * through the daemon (applied immediately). Falls back to editing config.json + reload.
   */
  private async registerAccount(id: string, label: string, dir: string) {
    const r = await this.accountsCli(["add", label, "--id", id, "--config-dir", dir])
    if (r.code !== 0) {
      log.warn(
        { account: id, err: (r.stderr || r.stdout).trim().slice(0, 300) },
        "plugin add failed, writing config",
      )
      await this.deps.paseo.upsertAccount({ id, label, enabled: false, configDir: dir })
      await exec(
        ["/usr/local/bin/paseo", "daemon", "reload", "--home", this.deps.paseo.paseoHome],
        { timeoutMs: 30_000 },
      )
    }
    if (!this.deps.kv.get<string>("ai.defaultAccount")) await this.accountSetDefault(id)
    log.info({ account: id }, "claude account added")
  }

  async accountRemove(slug: string) {
    const accounts = this.deps.paseo.accounts()
    const account = accounts.find((a) => a.id === slug)
    if (!account) return { ok: false, message: "Unknown account" }
    // The plugin refuses to remove the active account: switch away first.
    if (this.deps.kv.get<string>("ai.defaultAccount") === slug) {
      const other = accounts.find((a) => a.id !== slug)
      if (other) await this.accountSetDefault(other.id)
      else this.deps.kv.delete("ai.defaultAccount")
    }
    const r = await this.accountsCli(["remove", slug])
    if (r.code !== 0) await this.deps.paseo.removeAccount(slug)
    await rm(account.configDir, { recursive: true, force: true })
    await this.syncHermes()
    return { ok: true }
  }

  /** Paseo agents use the active account (per-agent pinning is not supported by the plugin). */
  async accountSetDefault(slug: string) {
    if (!this.deps.paseo.accounts().some((a) => a.id === slug))
      return { ok: false, message: "Unknown account" }
    const r = await this.accountsCli(["switch", slug])
    if (r.code !== 0) return { ok: false, message: (r.stderr || r.stdout).trim().slice(0, 300) }
    this.deps.kv.set("ai.defaultAccount", slug)
    await this.syncHermes()
    return { ok: true }
  }

  async setApiKey(provider: ApiKeyProvider, key: string) {
    const trimmed = key.trim()
    this.deps.runs.addRedaction(trimmed)
    const res = await KEY_CHECKS[provider](trimmed).catch(() => null)
    if (!res) return { ok: false, message: "Could not reach the provider to check the key" }
    if (res.status === 401 || res.status === 403)
      return { ok: false, message: "The provider rejected this key" }
    await this.deps.secrets.set(`ai.${provider}_api_key`, trimmed, "api_key")
    // The Anthropic key goes into Hermes' pool only while Hermes runs on it (see useForHermes).
    const choice = this.hermesChoice()
    if (provider !== "anthropic" || (choice?.source === "api-key" && choice.provider === provider))
      await this.deps.hermes.authSetApiKey(provider, trimmed)
    // The same key serves Paseo's Claude Code agents.
    if (provider === "anthropic") await this.setPaseoClaudeKey(trimmed)
    await this.syncHermes()
    return { ok: true, message: res.ok ? null : `Saved (provider answered ${res.status})` }
  }

  private hasKey(provider: ApiKeyProvider) {
    return !this.deps.secrets.sealed && this.deps.secrets.has(`ai.${provider}_api_key`)
  }

  private async setPaseoClaudeKey(key: string | null) {
    await this.deps.paseo.setProviderEnv("claude", { ANTHROPIC_API_KEY: key })
    await exec(["/usr/local/bin/paseo", "daemon", "reload", "--home", this.deps.paseo.paseoHome], {
      timeoutMs: 30_000,
    })
  }

  async removeApiKey(provider: ApiKeyProvider) {
    if (provider === "anthropic") await this.setPaseoClaudeKey(null).catch(() => undefined)
    const deleted = await this.deps.secrets.delete(`ai.${provider}_api_key`)
    await this.deps.hermes.authSetApiKey(provider, null).catch(() => undefined)
    await this.syncHermes()
    return { ok: deleted }
  }

  async setHermesModel(choice: HermesChoice) {
    if (!this.usable(choice))
      throw new Error(
        choice.source === "claude-account"
          ? "Sign in with Claude first"
          : `Add a ${choice.provider} API key first`,
      )
    await this.useForHermes(choice)
    return this.status()
  }

  private hermesChoice() {
    return this.deps.kv.get<HermesChoice>("ai.hermes")
  }

  /** The account Paseo agents use by default; Hermes borrows its login. */
  private defaultAccount() {
    const id = this.deps.kv.get<string>("ai.defaultAccount")
    return this.deps.paseo.accounts().find((a) => a.id === id) ?? null
  }

  private usable(choice: HermesChoice) {
    if (choice.source === "claude-account") return this.defaultAccount() !== null
    return PROVIDERS.some((p) => p === choice.provider && this.hasKey(p))
  }

  /**
   * One sign-in for everything: after every account or key change Hermes keeps the owner's choice
   * while it still works (following the default Claude account), else takes the first source that
   * does: the Claude subscription, then an API key. A failure here leaves the sign-in or key in
   * place and shows up as the Hermes check message.
   */
  private async syncHermes() {
    await this.pickHermes().catch((err) => {
      this.checkMessage = `Could not set up Hermes: ${(err as Error).message.slice(0, 300)}`
      log.warn({ err: this.checkMessage }, "hermes model sync failed")
    })
  }

  private async pickHermes() {
    const choice = this.hermesChoice()
    if (choice && this.usable(choice)) {
      if (
        choice.source === "claude-account" &&
        this.claudeDir() !== this.defaultAccount()?.configDir
      )
        await this.useForHermes(choice)
      return
    }
    const provider = PROVIDERS.find((p) => this.hasKey(p))
    const next: HermesChoice | null = this.defaultAccount()
      ? { source: "claude-account", provider: "anthropic", model: firstModel("anthropic") }
      : provider
        ? { source: "api-key", provider, model: firstModel(provider) }
        : null
    if (next) return this.useForHermes(next)
    await this.linkClaude(null)
    this.deps.kv.delete("ai.hermes")
    this.deps.kv.set("ai.hermesReady", false)
  }

  private claudeDir() {
    return this.deps.files.env("CLAUDE_CONFIG_DIR")
  }

  /**
   * Hermes v0.23.4 borrows a Claude Code login: it reads `$CLAUDE_CONFIG_DIR/.credentials.json`
   * and writes refreshed tokens back to the same file (ADR 0018).
   */
  private async linkClaude(dir: string | null) {
    if (this.claudeDir() === dir) return
    await this.deps.files.setEnv({ CLAUDE_CONFIG_DIR: dir })
    await this.deps
      .restartHermes()
      .catch((err) => log.warn({ err: (err as Error).message }, "could not restart Hermes"))
  }

  private async useForHermes(choice: HermesChoice) {
    const { hermes, kv } = this.deps
    // Hermes tries a manually added Anthropic key before a borrowed login, so its pool holds the
    // key only while Hermes runs on it.
    const onKey = choice.source === "api-key" && choice.provider === "anthropic"
    await hermes.authSetApiKey(
      "anthropic",
      onKey ? this.deps.secrets.reveal("ai.anthropic_api_key") : null,
    )
    const account = choice.source === "claude-account" ? this.defaultAccount() : null
    await this.linkClaude(account?.configDir ?? null)
    await hermes.configSet("model.provider", choice.provider)
    await hermes.configSet("model.default", choice.model)
    kv.set("ai.hermes", choice)
    this.check()
  }

  /** Runs the READY check in the background; `status().hermes.checking` is true meanwhile. */
  private check() {
    this.deps.kv.set("ai.hermesReady", false)
    this.checkMessage = null
    const run: Promise<unknown> = this.probe().finally(() => {
      if (this.checking === run) this.checking = null
    })
    this.checking = run
  }

  async probe() {
    try {
      // Language-independent: the reply must echo a one-time token (a persona that answers in
      // another language still copies it); a plain READY in any case counts too.
      const nonce = randomBytes(4).toString("hex")
      const reply = await this.deps.hermes.chat(
        `Reply with exactly this text and nothing else: READY-${nonce}`,
        { timeoutMs: 120_000 },
      )
      const ok = readyReply(reply, nonce)
      this.deps.kv.set("ai.hermesReady", ok)
      this.checkMessage = ok ? null : "Hermes answered, but not as expected"
      return { ok, reply: reply.slice(-200), message: this.checkMessage }
    } catch (err) {
      this.deps.kv.set("ai.hermesReady", false)
      this.checkMessage = (err as Error).message.slice(0, 400)
      return { ok: false, reply: null, message: this.checkMessage }
    }
  }
}

function firstModel(provider: string) {
  return MODELS[provider]?.[0] ?? ""
}

/** READY check of the box's model connection: the echoed token, or a bare READY (any case). */
export function readyReply(reply: string, nonce: string) {
  return reply.toLowerCase().includes(nonce.toLowerCase()) || /\bready\b/i.test(reply)
}
