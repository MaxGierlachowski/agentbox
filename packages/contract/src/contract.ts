import { eventIterator, oc } from "@orpc/contract"
import { z } from "zod"
import { BoxAccept, BoxChanges, BoxInvite, BoxLink, BoxOffer, Connected } from "./boxes"
import {
  AgentConnections,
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
  Connection,
  Device,
  FittingApp,
  Found,
  FoundDetail,
  FoundProgram,
  GitHost,
  GitIdentity,
  GuideState,
  Identity,
  LocalRepo,
  LoginFlow,
  OnboardingPatch,
  OnboardingState,
  OwnServer,
  PairingWindow,
  Profile,
  ProfileDraft,
  Program,
  ProgramKey,
  ProgramScreen,
  RelayCheck,
  RelayInput,
  RelayInUse,
  RelaySettings,
  RemoteRepo,
  RepoRemoval,
  RoleId,
  ServiceStatus,
  SetupArea,
  SetupAreaId,
  SharedProject,
  SkillTable,
  Soul,
  SshCheck,
  SshReplacement,
  SshStatus,
  Suggestion,
  SystemInfo,
  Target,
  ToolkitState,
  Workflow,
  WriteRequest,
} from "./domain"
import { RunEvent, RunStatus, RunStep } from "./events"
import {
  ActivityEntry,
  DirectoryEntry,
  Invite,
  InviteLink,
  MailServer,
  MailState,
  Me,
  MyChanges,
  NewDevice,
  NewInvite,
  PersonChanges,
  RoleDraft,
  Team,
  TeamPerson,
  TeamRole,
} from "./members"
import { DoorCheck, DoorDomain, ServiceKey, SignedIn, SignInDoor } from "./signin"

const RunSummary = z.object({
  id: z.string(),
  kind: z.enum(["plan", "apply", "verify"]),
  title: z.string(),
  /** What the title says as data, so that every surface can write it in its own language. */
  action: z.enum(["install", "remove", "clone"]).nullable().optional(),
  count: z.number().nullable().optional(),
  status: RunStatus,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  actor: z.string(),
})

/** One line each, in the order the owner sees them. */
const Rules = z.object({
  rules: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(1000)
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
 * (Caddy forward_auth), `POST /api/devices/pair/redeem` (devices pairing over iroh) and
 * `POST /api/join/look|redeem|password` (links for people, see members.ts), `GET /.well-known/agentbox` and
 * `POST /api/signin` (address and password on a new device, see signin.ts).
 *
 * access.ts says which right each procedure asks for.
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
    /** For older apps; `members.setPassword` also sets the first one. */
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
   * Free text in the setup chat of agentbox-ui, answered by Hermes (its API server on loopback). The
   * app leads through the steps; Ace only answers and starts nothing.
   */
  guide: {
    get: get().output(GuideState),
    /** Prepares the box for the chat: Ace's instructions and what the box's template brings. */
    start: oc.output(GuideState),
    /** A message from the owner. Queued while busy. */
    send: oc.input(z.object({ text: z.string().min(1).max(8000) })).output(GuideState),
    approve: oc.input(z.object({ id: z.string(), choice: z.string() })).output(GuideState),
    /** Runs the turn that failed once more. */
    retry: oc.output(GuideState),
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
    /** The private claude.ai connections of the coding agents. Every use of one asks the owner. */
    connections: get().output(AgentConnections),
    /** Counts for coding agents that start afterwards. */
    setConnections: oc.input(z.object({ enabled: z.boolean() })).output(AgentConnections),
    /**
     * The owner lets coding agents use one connection (a name from `connections`) without asking,
     * or takes that back. Counts at once, also for running agents. Only for the owner, never Ace.
     */
    setConnectionTrust: oc
      .input(z.object({ name: z.string().min(1).max(200), trusted: z.boolean() }))
      .output(AgentConnections),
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
    /**
     * The search for people: connectors from the catalog and the MCP Registry, skills from the
     * catalog and skills.sh. Without words: what is popular. `offline`: the directory did not answer,
     * so only the catalog of the box was searched.
     */
    find: get()
      .input(z.object({ q: z.string().max(200).default(""), kind: z.enum(["mcp", "skill"]) }))
      .output(z.object({ hits: z.array(Found), offline: z.boolean() })),
    /** Three to five apps for the owner's work and code that are not connected yet. */
    fitting: get().output(z.array(FittingApp)),
    /** Fetches what would be installed, without installing or running it. Takes seconds for a skill. */
    look: get()
      .input(z.object({ id: z.string() }))
      .output(FoundDetail),
    /** The skills in a Git repository the owner names. */
    repoSkills: get()
      .input(z.object({ url: z.url({ protocol: /^https$/ }) }))
      .output(z.array(Found)),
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
          /** Community items: `accept` of `catalog.look`, by item id. Refused without it. */
          accept: z.record(z.string(), z.string()).optional(),
          /** Who may use the new items, by item id; omitted: everybody. */
          targets: z.record(z.string(), z.array(Target)).optional(),
        }),
      )
      .output(RunSummary),
    /**
     * Signs an installed connector in; open `url`, then poll `flows.get`. With `origin`, the address
     * the owner has this box open at, the consent page belongs in their own browser and comes back to
     * the box. Without it, it opens in the box's browser (embed `/browser/`).
     */
    connect: oc.input(z.object({ id: z.string(), origin: z.url().optional() })).output(LoginFlow),
    /** Forgets the sign in; the connector stays. */
    signOut: oc.input(z.object({ id: z.string() })).output(Ok),
    /** The installed connectors with their last known state. Old states are asked again meanwhile. */
    connections: get().output(z.array(Connection)),
    /** Asks the service now. */
    check: oc.input(z.object({ id: z.string() })).output(Connection),
    /** Everybody who can use connectors and skills on this box. */
    targets: get().output(z.array(z.object({ id: Target, name: z.string() }))),
    setTargets: oc.input(z.object({ id: z.string(), targets: z.array(Target) })).output(Ok),
    /** Adds a connector the owner enters by hand; only the owner may. */
    addServer: oc
      .input(OwnServer.extend({ targets: z.array(Target).optional() }))
      .output(z.object({ id: z.string(), run: RunSummary })),
  },
  /** Writing calls of connectors that ask the owner every time (Google). */
  writes: {
    list: get().output(z.array(WriteRequest)),
    /** Counts for this one call. Not for Ace. */
    answer: oc.input(z.object({ id: z.string(), allow: z.boolean() })).output(Ok),
  },
  skills: {
    table: get().output(SkillTable),
    /**
     * Replaces the choice of the targets it names. Installs what is missing (`run`) and counts for
     * coding agents that start from now on.
     */
    saveTable: oc
      .input(
        z.object({
          targets: z.record(z.string(), z.array(z.string())),
          /** For community skills that are not installed yet, like in `toolkit.apply`. */
          accept: z.record(z.string(), z.string()).optional(),
        }),
      )
      .output(z.object({ run: RunSummary.nullable() })),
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
  /** The command line programs of the box and their sign ins, without a terminal for the owner. */
  programs: {
    /** Asks programs whose last answer is old again meanwhile (`checking`). */
    list: get().output(z.array(Program)),
    /**
     * Finds a program from what its instructions say: a name or address at npm or PyPI, an install line
     * (`npm i -g x`, `pipx install x`, `curl -fsSL https://… | bash`), or the address of a download or a GitHub
     * release. Downloads the file or script to take its checksum and runs nothing. `command` names the command it
     * brings, where the guess is wrong. Only the owner may.
     */
    look: get()
      .input(
        z.object({
          text: z.string().trim().min(1).max(500),
          command: z
            .string()
            .regex(/^[a-z0-9][\w.-]*$/i)
            .max(64)
            .optional(),
        }),
      )
      .output(FoundProgram),
    /** Starts the sign in or setup; then poll `flows.get`. `command` only for programs the owner added. */
    signIn: oc
      .input(z.object({ id: z.string(), command: z.string().max(200).optional() }))
      .output(LoginFlow),
    /**
     * Sets up the owner's own program: what signs it in, what checks it, its environment (not secret: a key
     * there is refused) and its secrets (masked, into the secret store). Only the owner may.
     */
    configure: oc
      .input(
        z.object({
          id: z.string(),
          command: z.string().max(200).optional(),
          /** Empty: no check. */
          check: z.string().max(200).optional(),
          /** Ends the session, also before each renewal. Empty: none. */
          signOut: z.string().max(200).optional(),
          /** Replaces all of them. */
          env: z.record(z.string().max(64), z.string().max(500)).optional(),
          /** Sets these (a value) or removes them (null); the others stay. Never sent back. */
          secrets: z.record(z.string().max(64), z.string().min(1).max(4000).nullable()).optional(),
          renew: z.boolean().optional(),
        }),
      )
      .output(Program),
    /** The terminal of a running sign in, for when its questions are not read right. Only the owner may. */
    screen: get()
      .input(z.object({ flowId: z.string() }))
      .output(ProgramScreen),
    /**
     * Types into that terminal: `text` first (without a line break; `secret` hides it from then on), then `keys`.
     * Only the owner may.
     */
    type: oc
      .input(
        z.object({
          flowId: z.string(),
          text: z.string().max(20_000).optional(),
          secret: z.boolean().optional(),
          keys: z.array(ProgramKey).max(50).optional(),
        }),
      )
      .output(ProgramScreen),
    /** Answers the question of a sign in: an option by its place, a text, or `more` options. Only the owner may. */
    answer: oc
      .input(
        z.object({
          flowId: z.string(),
          question: z.string(),
          option: z.number().int().min(0).optional(),
          text: z.string().max(20_000).optional(),
          more: z.boolean().optional(),
        }),
      )
      .output(LoginFlow),
    signOut: oc.input(z.object({ id: z.string() })).output(Ok),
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
    check: oc.input(z.object({ host: z.literal("bitbucket.org") })).output(SshCheck),
  },
  repos: {
    list: get()
      .input(z.object({ host: GitHost }))
      .output(z.array(RemoteRepo)),
    local: get().output(z.array(LocalRepo)),
    /** Each repository becomes a project of its own; those in `projects` share one. */
    clone: oc
      .input(
        z.object({
          repos: z.array(z.string()).min(1),
          projects: z.array(SharedProject).optional(),
        }),
      )
      .output(RunSummary),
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
    /** The caller's own. Those of somebody else (`person`) need `members.manage`. */
    list: get()
      .input(z.object({ person: z.string().optional() }).optional())
      .output(z.array(Device)),
    pairStart: oc
      .input(z.object({ kind: z.enum(["phone", "laptop", "other"]).default("phone") }))
      .output(PairingWindow),
    rename: oc
      .input(z.object({ id: z.string(), name: z.string().trim().min(1).max(100) }))
      .output(Ok),
    revoke: oc.input(z.object({ id: z.string() })).output(Ok),
    /**
     * A new device of the caller, without a pairing code. The edge of Agentbox Cloud calls it at `/api/rpc` for
     * whoever signed in there. 409 with the code `other_person` or `suspended`.
     */
    add: oc.input(NewDevice).output(SignedIn),
    /** "Yes, that is me", from the device that asks (`members/me` has it). */
    confirm: oc.output(Ok),
  },
  /** Signing in from outside the own network on a self-hosted box (ADR 0026). Nothing for Ace. */
  signin: {
    door: get().output(SignInDoor),
    /** Null closes it. */
    saveDoor: oc.input(z.object({ domain: DoorDomain.nullable() })).output(SignInDoor),
    /** Checks the saved domain. */
    checkDoor: oc.output(DoorCheck),
    /** Replaces the one before. */
    makeKey: oc.output(ServiceKey),
    removeKey: oc.output(SignInDoor),
  },
  /** The way in from outside (ADR 0026). */
  relay: {
    get: get().output(RelayInUse),
    settings: get().output(RelaySettings),
    check: oc.input(RelayInput).output(z.object({ result: RelayCheck })),
    /** Checks first and keeps the old one unless the new one works. null: the public relays. */
    save: oc
      .input(z.object({ relay: RelayInput.nullable() }))
      .output(z.object({ result: RelayCheck })),
  },
  /**
   * The team of the box (ADR 0025). Ace may change nothing here. A box from before it answers 404, then the app
   * shows no team and lets its one owner do everything.
   */
  members: {
    me: get().output(Me),
    updateMe: oc.input(MyChanges).output(Me),
    /**
     * `current` only when there is a password already. Ends every other session of the person; devices stay,
     * unless `signOutDevices` removes all but the one that asks.
     */
    setPassword: oc
      .input(
        z.object({
          current: z.string().optional(),
          next: z.string().min(12).max(1000),
          signOutDevices: z.boolean().optional(),
        }),
      )
      .output(Me),
    /** The names of everybody, also of those who left. */
    directory: get().output(z.array(DirectoryEntry)),
    list: get().output(z.array(TeamPerson)),
    /** Hosted box: asks the Cloud for its team now. Without one it answers the same list. */
    sync: oc.output(z.array(TeamPerson)),
    update: oc.input(PersonChanges).output(TeamPerson),
    /** Signs out at once and keeps out until it is taken back. */
    suspend: oc.input(z.object({ id: z.string(), suspended: z.boolean() })).output(TeamPerson),
    /** People of the Cloud team are removed there. */
    remove: oc.input(z.object({ id: z.string() })).output(Ok),
    /**
     * Links to set a new password, for one hour, like those of an invitation. Not for the owner
     * (`sudo agentbox reset-owner`).
     */
    resetLink: oc
      .input(z.object({ id: z.string() }))
      .output(InviteLink.omit({ invite: true }).extend({ expiresAt: z.iso.datetime() })),
    /** Self hosted only: makes somebody else the owner, the caller becomes an admin. */
    transfer: oc.input(z.object({ id: z.string() })).output(Ok),
    /** The open ones and those that ran out. */
    invites: get().output(z.array(Invite)),
    invite: oc.input(NewInvite).output(InviteLink),
    /**
     * Mails the link through the owner's mail server. The box keeps no link, so the caller sends it along. It takes
     * only code and key from it, checks both against the invitation and builds the address itself, so nobody
     * can mail a foreign one. Link and key never go into logs or errors.
     */
    inviteSend: oc.input(z.object({ id: z.string(), link: z.string().max(2000) })).output(Ok),
    /** A new link; the old one stops working. */
    inviteRenew: oc.input(z.object({ id: z.string() })).output(InviteLink),
    inviteRevoke: oc.input(z.object({ id: z.string() })).output(Ok),
    /** The fixed ones first. */
    roles: get().output(z.array(TeamRole)),
    /** Fixed roles stay as they are. Counts at once for everybody who has it. */
    saveRole: oc.input(RoleDraft).output(TeamRole),
    /** `instead`: the role of those who have it; refused without it while somebody does. */
    removeRole: oc.input(z.object({ id: z.string(), instead: z.string().optional() })).output(Ok),
    team: get().output(Team),
    saveTeam: oc.input(z.object({ name: z.string().trim().min(1).max(60) })).output(Team),
    /** Newest first. `next` goes into `before` for older ones; null: that was all. */
    activity: get()
      .input(
        z.object({
          person: z.string().optional(),
          before: z.string().optional(),
          limit: z.number().int().min(1).max(200).default(50),
        }),
      )
      .output(z.object({ entries: z.array(ActivityEntry), next: z.string().nullable() })),
    /** Null: invitations go out as a link only. */
    mail: get().output(MailState.nullable()),
    /** `password` left out keeps the saved one. `server: null` forgets everything. */
    saveMail: oc
      .input(
        z.object({
          server: MailServer.extend({ password: z.string().max(1000).optional() }).nullable(),
        }),
      )
      .output(MailState.nullable()),
    testMail: oc.input(z.object({ to: z.email().max(200) })).output(Ok),
  },
  /**
   * Connecting with other boxes (ADR 0028). Everything but `list` is for people only. 404 while the switch
   * `BOXES_ON` is off; refusals have a code of `BOX_REFUSALS`.
   */
  boxes: {
    /** Open links first, then by name; the ended ones last. */
    list: get().output(z.array(Connected)),
    /** A link for one box, once, for 7 days. The caller is in charge until somebody else is chosen. */
    invite: oc.output(BoxInvite),
    inviteRevoke: oc.input(z.object({ id: z.string() })).output(Ok),
    /** Takes `inviteRevoke` back: the link works again until it runs out. */
    inviteRestore: oc.input(z.object({ id: z.string() })).output(Connected),
    /** Asks the other box who is behind a link. Changes nothing. No GET: the link holds a key. */
    look: oc.input(BoxLink).output(BoxOffer),
    /** Takes the link. Then somebody over there compares the code in `details`. */
    accept: oc.input(BoxAccept).output(Connected),
    /** The code is the same on both sides. */
    confirm: oc.input(z.object({ id: z.string() })).output(Connected),
    /** It is not, or it is the wrong box: nothing stays. */
    reject: oc.input(z.object({ id: z.string() })).output(Ok),
    update: oc.input(BoxChanges).output(Connected),
    /** Counts at once here, also when the other box is off. */
    end: oc.input(z.object({ id: z.string() })).output(Connected),
  },
  runs: {
    list: get()
      .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }))
      .output(z.array(RunSummary)),
    get: get()
      .input(z.object({ id: z.string() }))
      /** `steps`: the ones it began, in that order. */
      .output(RunSummary.extend({ steps: z.array(RunStep) })),
    cancel: oc.input(z.object({ id: z.string() })).output(Ok),
    events: oc.input(z.object({ id: z.string() })).output(eventIterator(RunEvent)),
  },
}

export type Contract = typeof contract
export type RunSummary = z.infer<typeof RunSummary>
