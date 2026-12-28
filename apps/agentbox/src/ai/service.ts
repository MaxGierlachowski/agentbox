import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import type { AiStatus, ApiKeyProvider, LoginFlow } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import { exec } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import { claudeParser, hermesClaudeParser } from "../flows/parsers"
import { HermesFiles } from "../hermes/config"
import type { Hermes, HermesCredential } from "../hermes/hermes"
import { modelOf } from "../hermes/profiles"
import type { Kv } from "../kv"
import { log } from "../log"
import { accountSlug, type PaseoConfig } from "../paseo/accounts"
import type { RunService } from "../runs/service"
import { checkKey, defaultModel, ModelCatalog } from "./models"

const CLAUDE_BIN = "/usr/local/bin/claude"
/** paseo-multi-account's CLI (wrapper installed by `agentbox up`); talks to the running daemon. */
const ACCOUNTS_BIN = "/usr/local/bin/paseo-claude-accounts"
const PASEO_BIN = "/usr/local/bin/paseo"

const PROVIDERS = ["anthropic", "openai", "openrouter"] as const satisfies ApiKeyProvider[]
const NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
}
/** Hermes calls the pay-per-use OpenAI API "openai-api"; plain "openai" is unknown to it. */
const hermesProvider = (provider: string) => (provider === "openai" ? "openai-api" : provider)
const secretRef = (provider: ApiKeyProvider) => `ai.${provider}_api_key`

interface HermesChoice {
  source: "claude-account" | "api-key"
  provider: string
  model: string
  account?: string
}

interface ProbeResult {
  ok: boolean
  reply: string | null
  message: string | null
}

/** Runs a box command for the user: details go to the log, `message` to the screen. */
async function step<T>(message: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    log.warn({ err: (err as Error).message.slice(0, 400) }, message)
    throw new Error(message)
  }
}

export class AiService {
  /** flowId → account being logged in. */
  private readonly pending = new Map<string, { id: string; label: string; dir: string }>()
  private readonly models: ModelCatalog
  private probing: Promise<ProbeResult> | null = null
  private probeMessage: string | null = null
  /** Counts model changes, so a test of the previous model never speaks for the new one. */
  private generation = 0

  constructor(
    private readonly deps: {
      flows: FlowRegistry
      paseo: PaseoConfig
      hermes: Hermes
      secrets: SecretStore
      runs: RunService
      kv: Kv
      planForAce: AiStatus["planForAce"]
      /**
       * Points Ace at the login in this Claude Code directory, or at none, and restarts it: at once,
       * or with `whenIdle` after it has finished its work.
       */
      shareLogin: (configDir: string | null, whenIdle: boolean) => Promise<void>
      /** Gives the other assistants the model of Ace. `gone`: a provider that has no key any more. */
      shareModel: (gone?: string) => Promise<void>
      /** Gives a new account the skills and connectors of the box. */
      accountAdded: () => Promise<void>
    },
  ) {
    this.models = new ModelCatalog(deps.kv, (provider) => this.keyOf(provider))
  }

  private keyOf(provider: ApiKeyProvider) {
    const { secrets } = this.deps
    const ref = secretRef(provider)
    return !secrets.sealed && secrets.has(ref) ? secrets.reveal(ref) : null
  }

  /** Agentbox UI changes the model of Ace in his config too, so what stands there counts. */
  private get choice(): HermesChoice | null {
    const saved = this.deps.kv.get<HermesChoice>("ai.hermes")
    const used = saved && modelOf(this.deps.hermes.home)
    if (!used) return saved
    const provider = PROVIDERS.find((p) => hermesProvider(p) === used.provider) ?? used.provider
    if (!provider || provider === saved.provider) return { ...saved, model: used.model }
    return { source: "api-key", provider, model: used.model }
  }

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
      const key = this.keyOf(provider)
      return { provider, set: key !== null, last4: key?.slice(-4) ?? null }
    })
    const choice = this.choice
    const lists = await Promise.all(
      PROVIDERS.map(async (p) => [p, await this.models.info(p)] as const),
    )
    return {
      accounts: [...accounts, ...pending.filter((p) => !known.has(p.slug))],
      apiKeys,
      hermes: {
        source: choice?.source ?? "none",
        provider: choice?.provider ?? null,
        model: choice?.model ?? null,
        ready: this.deps.kv.get<boolean>("ai.hermesReady") === true,
        message: this.probeMessage,
      },
      models: Object.fromEntries(lists.map(([p, list]) => [p, list.map((m) => m.id)])),
      modelInfo: Object.fromEntries(lists),
      defaultModels: Object.fromEntries(
        lists.map(([p, list]) => [
          p,
          defaultModel(
            p,
            list.map((m) => m.id),
          ),
        ]),
      ),
      planForAce: this.deps.planForAce,
    }
  }

  /** Chosen in the setup, or a model somebody set on the command line of a box that never used it. */
  connected() {
    if (this.choice) return true
    const { model } = new HermesFiles(this.deps.hermes.home).readConfig()
    return Boolean(model) && !this.deps.kv.get<boolean>("ai.answered")
  }

  async accountLoginStart(label: string): Promise<LoginFlow> {
    // A new link replaces an unfinished sign in for the same account.
    for (const p of [...this.pending.values()])
      if (p.label === label) await this.accountRemove(p.id)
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
        onDone: () => this.signedIn(flow.flowId),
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

  /** The account of a finished login: saved first, then used where it is needed. */
  private async signedIn(flowId: string) {
    const account = this.pending.get(flowId)
    if (!account) return
    const { id, label, dir } = account
    await step("Signed in, but the account could not be saved. Try again.", () =>
      this.registerAccount(id, label, dir),
    )
    // From here on it is a real account: a new sign in must not clean its directory up.
    this.pending.delete(flowId)
    await this.deps.accountAdded()
    await this.syncAgentsKey()
    await this.replaceDeadDefault(id)
    await step("Signed in, but Ace could not be set up. Try again.", () => this.borrowLogin(id))
    log.info({ account: id }, "claude account added")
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
      await this.reloadAgents().catch(() => undefined)
    }
  }

  private async isReady(account: { configDir: string } | undefined) {
    if (!account) return false
    return (await this.accountStatus(account.configDir).catch(() => null))?.ready ?? false
  }

  /** The coding agents move to the new account when their default is missing or signed out. */
  private async replaceDeadDefault(id: string) {
    const current = this.deps.kv.get<string>("ai.defaultAccount")
    if (await this.isReady(this.deps.paseo.accounts().find((a) => a.id === current))) return
    await this.accountSetDefault(id).catch(() => undefined) // logged; can be chosen in Settings
  }

  /**
   * One sign in for everything, where the box allows it: Ace runs on the login of a coding account.
   * Does nothing while Ace has a source that works. Tries `fresh` (just signed in), then the
   * default account, then the others. Returns whether Ace moved to a login.
   */
  private async borrowLogin(fresh?: string) {
    if (this.deps.planForAce !== "shared" || this.choice?.source === "api-key") return false
    const accounts = this.deps.paseo.accounts()
    const answers = this.deps.kv.get<boolean>("ai.hermesReady") === true
    const current = accounts.find((a) => a.id === this.choice?.account)
    if (this.choice && answers && (!this.choice.account || (await this.isReady(current))))
      return false
    const first = [fresh, this.deps.kv.get<string>("ai.defaultAccount")]
    for (const id of new Set([...first, ...accounts.map((a) => a.id)])) {
      const account = accounts.find((a) => a.id === id)
      if (!account || !(await this.isReady(account))) continue
      await this.runAceOn(account.id, account.configDir)
      return true
    }
    return false
  }

  /** Before its first answer Ace has no work that a restart could interrupt. */
  private shareLogin(dir: string | null) {
    const { kv } = this.deps
    return this.deps.shareLogin(
      dir,
      kv.get<boolean>("ai.answered") === true || kv.get<boolean>("ai.hermesReady") === true,
    )
  }

  private async runAceOn(account: string, dir: string) {
    const model = defaultModel("anthropic", await this.models.list("anthropic"))
    await this.shareLogin(dir)
    await this.dropAnthropicKeys()
    await this.writeModel("anthropic", model)
    this.modelChanged({ source: "claude-account", provider: "anthropic", model, account })
  }

  async accountRemove(slug: string) {
    for (const [flowId, p] of this.pending) {
      if (p.id !== slug) continue
      this.deps.flows.cancel(flowId)
      this.pending.delete(flowId)
      await rm(p.dir, { recursive: true, force: true })
      return { ok: true }
    }
    const accounts = this.deps.paseo.accounts()
    const account = accounts.find((a) => a.id === slug)
    if (!account) throw new Error("This account does not exist anymore.")
    // The plugin refuses to remove the active account: switch away first.
    if (this.deps.kv.get<string>("ai.defaultAccount") === slug) {
      const other = accounts.find((a) => a.id !== slug)
      if (other) await this.accountSetDefault(other.id)
      else this.deps.kv.delete("ai.defaultAccount")
    }
    const r = await this.accountsCli(["remove", slug])
    if (r.code !== 0) await this.deps.paseo.removeAccount(slug)
    await rm(account.configDir, { recursive: true, force: true })
    await this.syncAgentsKey()
    if (this.choice?.account === slug) {
      this.modelChanged(null)
      await step(
        "The account is removed, but Ace could not be updated. Connect Ace again.",
        async () => {
          if (!(await this.borrowLogin())) await this.shareLogin(null)
        },
      )
    }
    return { ok: true }
  }

  /** Paseo agents use the active account (per-agent pinning is not supported by the plugin). */
  async accountSetDefault(slug: string) {
    if (!this.deps.paseo.accounts().some((a) => a.id === slug))
      throw new Error("This account does not exist anymore.")
    await step("Could not switch to this account. Try again.", async () => {
      const r = await this.accountsCli(["switch", slug])
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim())
    })
    this.deps.kv.set("ai.defaultAccount", slug)
    return { ok: true }
  }

  async setApiKey({
    provider,
    key,
    use = false,
  }: {
    provider: ApiKeyProvider
    key: string
    use?: boolean
  }) {
    const trimmed = key.trim()
    const name = NAMES[provider]
    this.deps.runs.addRedaction(trimmed)
    const res = await checkKey(provider, trimmed).catch(() => null)
    if (!res) throw new Error(`The box could not reach ${name}. Nothing was saved. Try again.`)
    if (res.status === 401 || res.status === 403)
      throw new Error(`${name} rejected this key. Check that you copied all of it.`)
    if (res.status === 429)
      throw new Error(
        `${name} is limiting requests for this key right now. Nothing was saved. Try again in a minute.`,
      )
    if (!res.ok)
      throw new Error(
        `${name} could not check the key (error ${res.status}). Nothing was saved. Try again in a minute.`,
      )
    if (provider === "openrouter") await this.models.refresh(provider, trimmed)
    else this.models.store(provider, await res.json().catch(() => null))

    const current = this.choice
    // Next to a borrowed login the key waits in the secret store (see dropAnthropicKeys).
    const store = provider === "anthropic" && current?.account !== undefined && !use
    await step("The key is valid, but the box could not save it. Try again.", async () => {
      if (!store) return this.replaceKey(provider, trimmed)
      await this.deps.secrets.set(secretRef(provider), trimmed, "api_key")
      await this.dropAnthropicKeys()
    })
    await this.syncAgentsKey()

    const active = current?.source === "api-key" && current.provider === provider
    if (current && !active && !use) return this.status()
    const model = active ? current.model : defaultModel(provider, await this.models.list(provider))
    return this.setHermesModel({ source: "api-key", provider, model })
  }

  /** Hermes keeps every key it is given and tries the oldest first, so the old ones have to go. */
  private async replaceKey(provider: ApiKeyProvider, key: string) {
    const id = hermesProvider(provider)
    const old = await this.deps.hermes.authList(id)
    await this.deps.hermes.authAddApiKey(id, key)
    await this.deps.secrets.set(secretRef(provider), key, "api_key")
    await this.removeKeys(id, old)
  }

  /**
   * Hermes tries every key it was given before a login it borrows from Claude Code, whatever their
   * priority (`_normalize_pool_priorities`), so while Ace runs on such a login it gets no key.
   */
  private async dropAnthropicKeys() {
    await this.removeKeys("anthropic", await this.deps.hermes.authList("anthropic"))
  }

  private async removeKeys(id: string, credentials: HermesCredential[]) {
    for (const c of credentials)
      if (c.type === "api_key") await this.deps.hermes.authRemove(id, c.id)
  }

  private async reloadAgents() {
    await exec([PASEO_BIN, "daemon", "reload", "--home", this.deps.paseo.paseoHome], {
      timeoutMs: 30_000,
    })
  }

  /**
   * What Claude Code agents run on: a signed-in Claude plan, else the Anthropic key, else the
   * OpenRouter key (https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration).
   * A key in the environment would win over the plan, so with a plan there must be none.
   */
  private async syncAgentsKey() {
    if (this.deps.secrets.sealed) return
    const env: Record<string, string | null> = {
      ANTHROPIC_API_KEY: null,
      ANTHROPIC_AUTH_TOKEN: null,
      ANTHROPIC_BASE_URL: null,
    }
    const anthropic = this.keyOf("anthropic")
    const openrouter = this.keyOf("openrouter")
    if (this.deps.paseo.accounts().length === 0) {
      if (anthropic) env.ANTHROPIC_API_KEY = anthropic
      else if (openrouter) {
        env.ANTHROPIC_BASE_URL = "https://openrouter.ai/api"
        env.ANTHROPIC_AUTH_TOKEN = openrouter
        env.ANTHROPIC_API_KEY = ""
      }
    }
    await step("The coding agents could not be updated. Try again.", async () => {
      await this.deps.paseo.setProviderEnv("claude", env)
      await this.reloadAgents()
    }).catch(() => undefined) // logged; the assistant works without them
  }

  async removeApiKey(provider: ApiKeyProvider) {
    const id = hermesProvider(provider)
    await step("The box could not remove the key. Try again.", async () =>
      this.removeKeys(id, await this.deps.hermes.authList(id)),
    )
    const deleted = await this.deps.secrets.delete(secretRef(provider))
    this.deps.kv.delete(`ai.models.${provider}`)
    await this.syncAgentsKey()
    const current = this.choice
    if (current?.source === "api-key" && current.provider === provider) {
      this.modelChanged(null)
      await step("The key is removed, but Ace could not be updated. Connect Ace again.", () =>
        this.borrowLogin(),
      )
    }
    await this.deps.shareModel(id)
    return { ok: deleted }
  }

  /** Remembers the choice and tests it right away, also when nobody waits for the answer. */
  private modelChanged(choice: HermesChoice | null) {
    this.generation++
    this.probing = null
    this.probeMessage = null
    if (this.deps.kv.get<boolean>("ai.hermesReady")) this.deps.kv.set("ai.answered", true)
    this.deps.kv.set("ai.hermesReady", false)
    if (!choice) return this.deps.kv.delete("ai.hermes")
    this.deps.kv.set("ai.hermes", choice)
    void this.probe()
  }

  private async writeModel(provider: string, model: string) {
    await this.deps.hermes.configSet("model.provider", hermesProvider(provider))
    await this.deps.hermes.configSet("model.default", model)
    await this.deps.shareModel()
  }

  async setHermesModel(choice: HermesChoice) {
    // The assistant's Claude subscription needs its own sign-in first (hermesLoginStart).
    if (choice.source === "claude-account" && this.choice?.source !== "claude-account")
      throw new Error("Sign Ace in with your Claude plan first.")
    const name = NAMES[choice.provider] ?? choice.provider
    const key =
      choice.source === "api-key" ? this.keyOf(choice.provider as ApiKeyProvider) : undefined
    if (key === null) throw new Error(`Add an ${name} API key first.`)
    const account = choice.source === "claude-account" ? this.choice?.account : undefined
    await step("The box could not switch the model. Try again.", async () => {
      if (account) await this.dropAnthropicKeys()
      else await this.preferCredential(hermesProvider(choice.provider), key)
      await this.writeModel(choice.provider, choice.model)
    })
    this.modelChanged({ ...choice, account })
    return this.status()
  }

  /** A key and a subscription can both be stored for Anthropic: the chosen one has to come first. */
  private async preferCredential(id: string, key: string | undefined) {
    const { hermes } = this.deps
    const type = key ? "api_key" : "oauth"
    let list = await hermes.authList(id)
    if (key && !list.some((c) => c.type === type)) {
      await hermes.authAddApiKey(id, key)
      list = await hermes.authList(id)
    }
    const wanted = list.find((c) => c.type === type)
    if (wanted && wanted !== list[0]) await hermes.authFirst(id, wanted.id)
  }

  /** Hermes' own Anthropic OAuth (Claude subscription): URL + "Authorization code:" prompt. */
  async hermesLoginStart(wanted?: string): Promise<LoginFlow> {
    if (this.deps.planForAce === "never") throw new Error("Ace needs an API key on this box.")
    const model = wanted ?? defaultModel("anthropic", await this.models.list("anthropic"))
    const flow = this.deps.flows.start(
      ["/usr/local/bin/hermes", "auth", "add", "anthropic", "--type", "oauth", "--no-browser"],
      hermesClaudeParser,
      {
        env: { HERMES_HOME: this.deps.hermes.home },
        onDone: async () => {
          await step("Signed in, but Ace could not be set up. Try again.", async () => {
            // The new login is the last one in the list; older ones may have expired.
            const latest = (await this.deps.hermes.authList("anthropic")).findLast(
              (c) => c.type === "oauth",
            )
            if (latest) await this.deps.hermes.authFirst("anthropic", latest.id)
            await this.writeModel("anthropic", model)
          })
          this.modelChanged({ source: "claude-account", provider: "anthropic", model })
        },
      },
    )
    return this.deps.flows.settleUntil(
      flow.flowId,
      (f) => Boolean(f.url) || f.state === "error",
      20_000,
    )
  }

  /** Sends a test message; everybody who asks while one is on its way gets the same answer. */
  probe(): Promise<ProbeResult> {
    if (this.probing) return this.probing
    const run: Promise<ProbeResult> = this.runProbe(this.generation).finally(() => {
      if (this.probing === run) this.probing = null
    })
    this.probing = run
    return run
  }

  private async runProbe(generation: number): Promise<ProbeResult> {
    const result = await this.askForReply()
    if (generation !== this.generation) return this.probe()
    this.deps.kv.set("ai.hermesReady", result.ok)
    this.probeMessage = result.message
    return result
  }

  private async askForReply(): Promise<ProbeResult> {
    try {
      // Language-independent: the reply must echo a one-time token (a persona that answers in
      // another language still copies it); a plain READY in any case counts too.
      const nonce = randomBytes(4).toString("hex")
      const reply = await this.deps.hermes.chat(
        `Reply with exactly this text and nothing else: READY-${nonce}`,
        { timeoutMs: 120_000 },
      )
      const ok = readyReply(reply, nonce)
      return {
        ok,
        reply: reply.slice(-200),
        message: ok ? null : "The model answered, but not as expected. Try another model.",
      }
    } catch (err) {
      const detail = (err as Error).message
      log.warn({ err: detail.slice(-400) }, "model test failed")
      return { ok: false, reply: null, message: explainProbe(detail) }
    }
  }
}

const PROBE_ERRORS: [RegExp, string][] = [
  [
    /credit balance|insufficient_quota|billing|payment|\b402\b/i,
    "This account has no credit left. Add credit with your AI provider, then try again.",
  ],
  [
    /\b401\b|rejected your|invalid.{0,12}key|unauthori[sz]ed|authentication/i,
    "Your AI provider rejected the login. Connect it again.",
  ],
  [
    /\b429\b|rate.?limit|usage limit|too many requests/i,
    "This account has reached its limit for now. Try again later.",
  ],
  [
    /\b404\b|model.{0,20}not.?found|not_found_error|does not exist/i,
    "This account cannot use this model. Pick another one.",
  ],
  [
    /\b5(00|02|03|29)\b|overloaded/i,
    "Your AI provider has trouble right now. Try again in a minute.",
  ],
  [/exited with 143|timed? ?out/i, "Ace did not answer in time. Try again."],
]

/** The CLI's error text names internals; the user gets the reason and what to do. */
export const explainProbe = (detail: string) =>
  PROBE_ERRORS.find(([match]) => match.test(detail))?.[1] ??
  "Ace could not get an answer from the model. Try again or pick another model."

/** READY check of the box's model connection: the echoed token, or a bare READY (any case). */
export function readyReply(reply: string, nonce: string) {
  return reply.toLowerCase().includes(nonce.toLowerCase()) || /\bready\b/i.test(reply)
}
