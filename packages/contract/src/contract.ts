import { eventIterator, oc } from "@orpc/contract"
import { z } from "zod"
import {
  AiStatus,
  ApiKeyProvider,
  BoxUpdate,
  BrowserStatus,
  CatalogHit,
  CatalogKind,
  Check,
  CliId,
  CliStatus,
  CloudLinks,
  Device,
  GitHost,
  GitIdentity,
  GuideState,
  Identity,
  LocalRepo,
  LoginFlow,
  OnboardingPatch,
  OnboardingState,
  OnboardingStep,
  PairingWindow,
  PlannedStep,
  Profile,
  ProfileDraft,
  RemoteRepo,
  RepoRemoval,
  RoleId,
  ServiceStatus,
  SetupArea,
  SetupAreaId,
  Soul,
  SshReplacement,
  SshStatus,
  Suggestion,
  SystemInfo,
  ToolkitState,
  Workflow,
} from "./domain"
import { RunEvent, RunStatus } from "./events"

const RunSummary = z.object({
  id: z.string(),
  kind: z.enum(["plan", "apply", "verify"]),
  title: z.string(),
  status: RunStatus,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  actor: z.string(),
})

/** One sentence each, in the order the owner sees them. */
const Rules = z.object({
  rules: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(300)
        .regex(/^[^\r\n]*$/),
    )
    .max(30),
})
const Ok = z.object({ ok: z.boolean(), message: z.string().nullable().optional() })
const get = () => oc.route({ method: "GET" })

/**
 * The agentbox API. The config UI calls it over `/api/rpc`, the CLI and the agentbox-* skills
 * through `agentbox api <group.procedure> --json '<input>'`.
 *
 * Cookie-setting flows are plain Hono routes and not part of this contract:
 * `POST /api/setup/claim`, `POST /api/auth/login`, `POST /auth/logout`, `GET /api/auth/check`
 * (Caddy forward_auth) and `POST /api/devices/pair/redeem` (devices pairing over iroh).
 */
export const contract = {
  system: {
    info: get().output(SystemInfo),
    doctor: get().output(z.object({ checks: z.array(Check) })),
    services: get().output(z.array(ServiceStatus)),
    update: get().output(BoxUpdate),
    /** Installs release `version` (from `update`) with `agentbox up`; returns at once. */
    updateStart: oc.input(z.object({ version: z.string() })).output(Ok),
    updateAuto: oc.input(z.object({ on: z.boolean() })).output(Ok),
    /** Hosted box: links to the dashboard of Agentbox Cloud. Null when self hosted. */
    cloud: get().output(CloudLinks.nullable()),
  },
  auth: {
    /** `hasPassword` is false for owners who sign in through their Agentbox account only. */
    me: get().output(Identity.extend({ hasPassword: z.boolean() })),
    changePassword: oc
      .input(z.object({ current: z.string(), next: z.string().min(12) }))
      .output(Ok),
  },
  /** Root-only helpers, callable with the CLI token. */
  admin: {
    issueOtp: oc
      .input(z.object({ purpose: z.enum(["claim", "reset"]).default("claim") }))
      .output(z.object({ otp: z.string(), expiresAt: z.iso.datetime() })),
  },
  onboarding: {
    get: get().output(OnboardingState),
    save: oc.input(OnboardingPatch).output(OnboardingState),
    /** Marks onboarding finished; returns where to send the user (agentbox-ui with composer prefilled). */
    complete: oc.output(z.object({ redirect: z.string() })),
    /** What is set up and what is still open (the setup's end, both settings, agentbox-ui's board). */
    overview: get()
      .input(z.object({ all: z.boolean().optional() }).optional())
      .output(z.array(SetupArea)),
    /** Takes the card of an open part off the board; the part stays in the settings. */
    dismiss: oc.input(z.object({ id: SetupAreaId })).output(Ok),
    /** Tasks to start with that fit the owner's work (a new chat in agentbox-ui offers them). */
    ideas: get().output(z.object({ ideas: z.array(z.string()) })),
  },
  /**
   * The setup guide: a chat with Hermes (its API server on loopback) that walks the owner through
   * onboarding after Connect AI. Hermes calls `guide.show` to open a step screen in the chat.
   */
  guide: {
    get: get().output(GuideState),
    /** Says hello (a fixed text, no model call); does nothing once the chat has started. */
    start: oc.output(GuideState),
    /**
     * A message from the owner, or with `note` a result from a step screen. Queued while busy.
     * With `answerOnly` the app leads through the setup: Ace answers and starts nothing.
     */
    send: oc
      .input(
        z.object({
          text: z.string().min(1).max(8000),
          note: z.boolean().default(false),
          answerOnly: z.boolean().default(false),
        }),
      )
      .output(GuideState),
    show: oc.input(z.object({ step: OnboardingStep })).output(Ok),
    /** Asks the owner something with answers to tap. */
    ask: oc
      .input(
        z.object({
          text: z.string().min(1).max(300),
          options: z.array(z.string().min(1).max(60)).min(2).max(6),
          multi: z.boolean().default(false),
        }),
      )
      .output(Ok),
    /** Opens these screens one after the other; each follows as soon as the last one is closed. */
    plan: oc.input(z.object({ steps: z.array(PlannedStep).min(1).max(4) })).output(Ok),
    /** Marks a step screen in the chat as done and tells the guide what happened (`note`). */
    close: oc
      .input(z.object({ id: z.string(), note: z.string().min(1).max(2000) }))
      .output(GuideState),
    approve: oc.input(z.object({ id: z.string(), choice: z.string() })).output(GuideState),
    /** Runs the turn that failed once more. */
    retry: oc.output(GuideState),
    /** Starts over with a new conversation. */
    reset: oc.output(GuideState),
  },
  ai: {
    status: get().output(AiStatus),
    /** Whether Ace has any AI to answer with, and is up to answer right now (agentbox-ui asks). */
    connected: get().output(z.object({ connected: z.boolean(), ready: z.boolean() })),
    /** Starts `claude auth login --claudeai` for a new account in a PTY. */
    accountLoginStart: oc.input(z.object({ label: z.string().min(1).max(40) })).output(LoginFlow),
    /** Writes the code the user copied from the Claude page into the waiting login. */
    accountLoginFinish: oc
      .input(z.object({ flowId: z.string(), code: z.string().min(4) }))
      .output(LoginFlow),
    /**
     * Signs Hermes itself in with a Claude subscription (Hermes keeps its own Anthropic OAuth,
     * separate from the Paseo accounts). Same paste-code flow; finish with `accountLoginFinish`.
     */
    hermesLoginStart: oc.input(z.object({ model: z.string().optional() })).output(LoginFlow),
    accountRemove: oc.input(z.object({ slug: z.string() })).output(Ok),
    accountSetDefault: oc.input(z.object({ slug: z.string() })).output(Ok),
    /**
     * Checks a key with its provider and saves it; a key that could not be checked is an error.
     * `use` makes it the assistant's source too, on the provider's default model.
     */
    setApiKey: oc
      .input(
        z.object({
          provider: ApiKeyProvider,
          key: z.string().min(8),
          use: z.boolean().default(false),
        }),
      )
      .output(AiStatus),
    removeApiKey: oc.input(z.object({ provider: ApiKeyProvider })).output(Ok),
    /** Chooses Hermes' model. `source=claude-account` reuses a Claude account's login. */
    setHermesModel: oc
      .input(
        z.object({
          source: z.enum(["claude-account", "api-key"]),
          provider: z.string(),
          model: z.string(),
          account: z.string().optional(),
        }),
      )
      .output(AiStatus),
    /** Sends a tiny prompt through Hermes; ok when it answers. Joins a test that is already running. */
    probe: oc.output(
      z.object({ ok: z.boolean(), reply: z.string().nullable(), message: z.string().nullable() }),
    ),
  },
  flows: {
    /** Poll a login flow (claude, gh, glab). */
    get: get()
      .input(z.object({ flowId: z.string() }))
      .output(LoginFlow),
    cancel: oc.input(z.object({ flowId: z.string() })).output(Ok),
  },
  catalog: {
    search: get()
      .input(
        z.object({
          q: z.string().max(200),
          kind: CatalogKind.optional(),
          roles: z.array(RoleId).optional(),
          limit: z.number().int().min(1).max(50).default(20),
        }),
      )
      .output(z.array(CatalogHit)),
    get: get()
      .input(z.object({ id: z.string() }))
      .output(CatalogHit.extend({ detail: z.unknown() })),
    /** Merges the role bundles (plus `base`) and optionally refines them with the user's AI. */
    suggest: oc
      .input(
        z.object({
          roles: z.array(RoleId),
          about: z.string().max(2000).optional(),
          refine: z.boolean().default(false),
        }),
      )
      .output(Suggestion),
  },
  toolkit: {
    get: get().output(ToolkitState),
    /**
     * Installs/removes skills, MCP servers and CLIs; returns the run to follow. While an install is
     * going on, new items join it and the same run is returned.
     */
    apply: oc
      .input(
        z.object({
          /** Item ids; omitted: everything in the saved selection. */
          add: z.array(z.string()).optional(),
          remove: z.array(z.string()).default([]),
          /** Values for items' `env` (API keys etc.), keyed by item id then variable name. Write-only. */
          env: z.record(z.string(), z.record(z.string(), z.string())).optional(),
        }),
      )
      .output(RunSummary),
    /**
     * Signs an installed OAuth MCP server in (Gmail, Slack, …): the consent page opens in the box's
     * browser (embed `/browser/`), so the localhost callback lands on the box.
     */
    connect: oc.input(z.object({ id: z.string() })).output(LoginFlow),
  },
  soul: {
    get: get().output(Soul),
    save: oc.input(z.object({ markdown: z.string().max(100_000) })).output(Soul),
    /** Reset: keeps the current file as a backup and composes a new one from the templates. */
    regenerate: oc.output(Soul),
    /** The owner's rules for Ace: the list under one heading of the instructions. */
    rules: get().output(Rules),
    /** Replaces the list; the rest of the instructions stays as it is. */
    saveRules: oc.input(Rules).output(Rules),
    /** Hosted box: opens the panel's template editor with this box's purpose. Null when self hosted. */
    templateUrl: get().output(z.string().nullable()),
  },
  clis: {
    status: get().output(z.array(CliStatus)),
    /** Starts a device flow (`gh auth login --web`, `glab auth login --device`). */
    authStart: oc.input(z.object({ cli: CliId, host: z.string().optional() })).output(LoginFlow),
    /** Personal access token fallback (e.g. self-hosted GitLab < 17.9). */
    setToken: oc
      .input(z.object({ cli: CliId, host: z.string(), token: z.string().min(8) }))
      .output(CliStatus),
    /** Signs out and takes the box's SSH key and the connectors that use this login away again. */
    signOut: oc.input(z.object({ cli: CliId, host: z.string().optional() })).output(Ok),
  },
  git: {
    identity: get().output(GitIdentity.nullable()),
    setIdentity: oc.input(GitIdentity).output(GitIdentity),
  },
  ssh: {
    status: get().output(SshStatus),
    generate: oc.output(SshStatus),
    /** Makes a new key and deletes the old one. The first call only says what that means. */
    replace: oc.input(z.object({ confirm: z.string().optional() })).output(SshReplacement),
    register: oc.input(z.object({ host: GitHost })).output(SshStatus),
    /** Whether the host accepts the box's key, which the owner added there by hand. */
    check: oc.input(z.object({ host: z.literal("bitbucket.org") })).output(SshStatus),
  },
  repos: {
    list: get()
      .input(z.object({ host: GitHost }))
      .output(z.array(RemoteRepo)),
    local: get().output(z.array(LocalRepo)),
    clone: oc.input(z.object({ repos: z.array(z.string()).min(1) })).output(RunSummary),
    /** Deletes a clone (`path` of `repos.local`). The first call only says what would be lost. */
    remove: oc
      .input(z.object({ path: z.string(), confirm: z.string().optional() }))
      .output(RepoRemoval),
  },
  profiles: {
    list: get().output(z.array(Profile)),
    /** Drafts 1–3 agent profiles with the user's AI (template fallback). */
    draft: oc.output(
      z.object({ profiles: z.array(ProfileDraft), source: z.enum(["ai", "template"]) }),
    ),
    create: oc.input(ProfileDraft).output(Profile),
    remove: oc.input(z.object({ slug: z.string() })).output(Ok),
  },
  browser: {
    status: get().output(BrowserStatus),
    setLock: oc.input(z.object({ locked: z.boolean() })).output(BrowserStatus),
    /** Opens a URL in the box's Chrome (used for OAuth callbacks that land on localhost). */
    open: oc.input(z.object({ url: z.url() })).output(Ok),
  },
  workflows: {
    /** Ready made for the owner's roles; nothing runs until it is started. A running one has its own time. */
    list: get().output(z.array(Workflow)),
    /** Starts one, as offered or changed by the owner. It replaces the one with the same name. */
    start: oc.input(Workflow.omit({ active: true })).output(Ok),
    stop: oc.input(Workflow.pick({ name: true })).output(Ok),
  },
  devices: {
    list: get().output(z.array(Device)),
    pairStart: oc
      .input(z.object({ kind: z.enum(["phone", "laptop", "other"]).default("phone") }))
      .output(PairingWindow),
    rename: oc
      .input(z.object({ id: z.string(), name: z.string().trim().min(1).max(100) }))
      .output(Ok),
    revoke: oc.input(z.object({ id: z.string() })).output(Ok),
  },
  runs: {
    list: get()
      .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }))
      .output(z.array(RunSummary)),
    get: get()
      .input(z.object({ id: z.string() }))
      .output(RunSummary),
    cancel: oc.input(z.object({ id: z.string() })).output(Ok),
    events: oc.input(z.object({ id: z.string() })).output(eventIterator(RunEvent)),
  },
}

export type Contract = typeof contract
export type RunSummary = z.infer<typeof RunSummary>
