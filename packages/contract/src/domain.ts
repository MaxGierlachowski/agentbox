import { z } from "zod"

// Shared domain types for the config UI, the CLI (`agentbox api`) and the agentbox-* skills.
// Secrets are write-only everywhere: outputs carry at most `set` and `last4`.

export const RoleId = z.enum([
  "developer",
  "manager",
  "founder-ops",
  "data",
  "devops",
  "support",
  "designer-marketer",
  "finance",
  "personal",
  "custom",
])
export type RoleId = z.infer<typeof RoleId>

export const ListenMode = z.enum(["lan", "local"])

/** Pages of the Agentbox Cloud dashboard about this box. */
export const CloudLinks = z.object({
  /** All boxes. */
  dashboard: z.string(),
  access: z.string(),
  billing: z.string(),
  account: z.string(),
  newBox: z.string(),
})
export type CloudLinks = z.infer<typeof CloudLinks>

export const SystemInfo = z.object({
  version: z.string(),
  hostname: z.string(),
  platform: z.string(),
  arch: z.string(),
  startedAt: z.iso.datetime(),
  listen: ListenMode,
  /** e.g. https://192.168.1.50:8443 in LAN mode, null in local mode. */
  lanUrl: z.string().nullable(),
  /** SHA-256 fingerprint of the LAN TLS certificate (colon-separated hex). */
  certFingerprint: z.string().nullable(),
  /** Public agentbox-ui PWA used in phone pairing links. */
  pwaUrl: z.string(),
})
export type SystemInfo = z.infer<typeof SystemInfo>

export const Check = z.object({
  id: z.string(),
  level: z.enum(["ok", "warn", "fail"]),
  message: z.string(),
})
export type Check = z.infer<typeof Check>

export const ServiceStatus = z.object({
  id: z.string(),
  unit: z.string(),
  label: z.string(),
  active: z.boolean(),
  healthy: z.boolean(),
  message: z.string(),
})
export type ServiceStatus = z.infer<typeof ServiceStatus>

/** What a running update does; missing while it still downloads. */
export const UpdateStage = z.enum(["install", "configure", "restart"])
export type UpdateStage = z.infer<typeof UpdateStage>

/** Is a newer agentbox release out, and is an update running (agentbox-ui, Settings → About)? */
export const BoxUpdate = z.object({
  current: z.string(),
  /** Newest published release; null when GitHub could not be asked. */
  latest: z.string().nullable(),
  available: z.boolean(),
  running: z.boolean(),
  stage: UpdateStage.nullable(),
  /** Ace or a coding agent works on something that an update would cut off; only asked while one is available. */
  busy: z.boolean(),
  /** The last update run failed (`journalctl -u agentbox-update` on the box). */
  failed: z.boolean(),
  /** New releases install themselves at night. */
  auto: z.boolean(),
})
export type BoxUpdate = z.infer<typeof BoxUpdate>

export const Identity = z.object({
  login: z.string(),
  name: z.string().nullable(),
  via: z.enum(["session", "device", "cli"]),
  /** Hosted box: the team member who is asking; missing for the owner. */
  member: z.string().nullish(),
  memberName: z.string().nullish(),
  /** Id in the team of the box; missing for Ace and before a box has a team. */
  person: z.string().nullish(),
})
export type Identity = z.infer<typeof Identity>

// ---------------------------------------------------------------------------------------------
// Onboarding

export const OnboardingStep = z.enum([
  "ai",
  "role",
  "toolkit",
  "soul",
  "accounts",
  "repos",
  "agents",
  "browser",
  "apply",
])
export type OnboardingStep = z.infer<typeof OnboardingStep>
export const Selection = z.object({
  skills: z.array(z.string()),
  mcps: z.array(z.string()),
  clis: z.array(z.string()),
})
export type Selection = z.infer<typeof Selection>

export const SetupAreaId = z.enum([
  "ai",
  "you",
  "repos",
  "accounts",
  "toolkit",
  "soul",
  "routines",
  "agents",
  "browser",
  "devices",
])
export type SetupAreaId = z.infer<typeof SetupAreaId>

/** agentbox-ui before PR 208 breaks on any other part, so only an app that asks for all gets the rest. */
export const FIRST_SETUP_AREAS: readonly SetupAreaId[] = [
  "ai",
  "repos",
  "accounts",
  "toolkit",
  "soul",
  "browser",
  "devices",
]

export const OnboardingState = z.object({
  completed: z.array(OnboardingStep),
  /** What Ace calls the owner; empty: the name of the account. */
  name: z.string().trim().max(80),
  roles: z.array(RoleId),
  about: z.string(),
  /** IANA timezone; empty until the owner picks one (the UI suggests the browser's). */
  timezone: z.string(),
  /** Language Hermes answers in, as an English name ("German"); empty until picked. */
  language: z.string(),
  selection: Selection,
  /** Text prefilled in the agentbox-ui composer after hand-off. */
  firstTask: z.string(),
  firstTaskAlternatives: z.array(z.string()),
  suggestedSites: z.array(z.string()),
  /** Toolkit install started during setup, so a reload reattaches to it. */
  applyRunId: z.string().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  /** Hosted box: name of the template it was ordered with. */
  template: z.string().nullable(),
  /** The introduction of Agentbox (agentbox-ui's /onboarding) was opened once. */
  introSeen: z.boolean(),
  /** Open parts of the setup whose card the owner put away in Agentbox. */
  dismissed: z.array(SetupAreaId),
  /** Parts the owner left for later in the chat with Ace; like `completed` it only grows. */
  later: z.array(SetupAreaId),
})
export type OnboardingState = z.infer<typeof OnboardingState>

export const OnboardingPatch = OnboardingState.omit({
  finishedAt: true,
  template: true,
  dismissed: true,
}).partial()
export type OnboardingPatch = z.infer<typeof OnboardingPatch>

// ---------------------------------------------------------------------------------------------
// AI accounts

export const ClaudeAccount = z.object({
  slug: z.string(),
  label: z.string(),
  status: z.enum(["pending", "ready", "error"]),
  email: z.string().nullable(),
  message: z.string().nullable(),
  /** True for the account Paseo agents use by default. */
  isDefault: z.boolean(),
})
export type ClaudeAccount = z.infer<typeof ClaudeAccount>

export const ApiKeyProvider = z.enum(["anthropic", "openai", "openrouter"])
export type ApiKeyProvider = z.infer<typeof ApiKeyProvider>

/** Every provider has its own key prefix, so nobody has to say whose key it is. */
export function detectKeyProvider(key: string): ApiKeyProvider | null {
  const k = key.trim()
  if (k.startsWith("sk-ant-")) return "anthropic"
  if (k.startsWith("sk-or-")) return "openrouter"
  return k.startsWith("sk-") ? "openai" : null
}

export const ApiKeyStatus = z.object({
  provider: ApiKeyProvider,
  set: z.boolean(),
  last4: z.string().nullable(),
})

export const HermesModel = z.object({
  /** Where Hermes gets its model from. */
  source: z.enum(["claude-account", "api-key", "none"]),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** The model answered a test message since it was chosen. */
  ready: z.boolean(),
  /** Why the last test message failed. */
  message: z.string().nullable(),
})

export const ModelInfo = z.object({
  id: z.string(),
  /** For people: "Claude Opus 5.6". */
  name: z.string(),
  /** False for models that a newer one of the same kind replaced; lists fold them away. */
  current: z.boolean(),
})
export type ModelInfo = z.infer<typeof ModelInfo>

export const AiStatus = z.object({
  accounts: z.array(ClaudeAccount),
  apiKeys: z.array(ApiKeyStatus),
  hermes: HermesModel,
  /** Models offered in the picker per provider: live from the provider, newest first. */
  models: z.record(z.string(), z.array(z.string())),
  /** The same models with readable names. Missing on older boxes. */
  modelInfo: z.record(z.string(), z.array(ModelInfo)).optional(),
  /** The model picked for a provider when the user does not choose one. */
  defaultModels: z.record(z.string(), z.string()),
  /**
   * Whether Ace may run on a Claude plan: "shared" with the coding agents' sign in, with its own
   * sign in under "settings", or "never".
   */
  planForAce: z.enum(["shared", "settings", "never"]),
})
export type AiStatus = z.infer<typeof AiStatus>

/** The connections of the owner's claude.ai accounts that the coding agents can use. */
export const AgentConnections = z.object({
  /** Whether new coding agents get them. */
  enabled: z.boolean(),
  accounts: z.array(
    z.object({
      /** The account, as in `AiStatus.accounts`. */
      slug: z.string(),
      /** null: not read yet, ask again in some seconds. */
      connections: z
        .array(
          z.object({ name: z.string(), state: z.enum(["connected", "needs-login", "failed"]) }),
        )
        .nullable(),
    }),
  ),
  /**
   * Names of the connections the coding agents use without asking, in every account; all others
   * ask. Missing on boxes from before the switch: then it can not be changed.
   */
  trusted: z.array(z.string()).optional(),
})
export type AgentConnections = z.infer<typeof AgentConnections>

export const LoginFlow = z.object({
  flowId: z.string(),
  /** URL the user opens in their own browser. */
  url: z.string().nullable(),
  /** Device code to enter on that page (gh/glab), null when the page returns a code instead (claude). */
  code: z.string().nullable(),
  /** Whether the user must paste a code back (claude). */
  needsPaste: z.boolean(),
  state: z.enum(["starting", "waiting", "done", "error", "cancelled"]),
  message: z.string().nullable(),
  /** Account / user the flow signed in, once done. */
  user: z.string().nullable(),
  /** What a command line program asks right now; answer with `programs.answer`. */
  question: z
    .object({
      /** Names this one question, so that an answer cannot reach the next one. */
      id: z.string(),
      text: z.string(),
      /** Empty: the answer is a text. */
      options: z.array(z.string()),
      /** Not every option fits: `programs.answer` with `more` shows the next ones. */
      more: z.boolean(),
      /** A password or token: hide it while it is typed. */
      secret: z.boolean(),
    })
    .nullable()
    .optional(),
  /** The page answers to the box itself, so it is open in the box's browser (`/browser/`). */
  inBox: z.boolean().optional(),
})
export type LoginFlow = z.infer<typeof LoginFlow>

// ---------------------------------------------------------------------------------------------
// Catalog (search results; the full item schema lives in catalog.ts)

export const CatalogKind = z.enum(["skill", "mcp", "cli"])
export type CatalogKind = z.infer<typeof CatalogKind>

export const CatalogHit = z.object({
  id: z.string(),
  kind: CatalogKind,
  name: z.string(),
  summary: z.string(),
  tier: z.enum(["T0", "T1", "T2", "T3"]),
  source: z.array(z.string()),
  licence: z.string().nullable(),
  roles: z.array(z.string()),
  needsAuth: z.boolean(),
  /** Why the item was suggested (role bundle, AI refinement). */
  reason: z.string().nullable(),
  installed: z.boolean(),
  homepage: z.string().nullable(),
})
export type CatalogHit = z.infer<typeof CatalogHit>

/**
 * `verified`: picked and tried by Agentbox. `community`: from a public directory, by anybody. `own`:
 * entered by the owner.
 */
export const Trust = z.enum(["verified", "community", "own"])
export type Trust = z.infer<typeof Trust>

export const Found = CatalogHit.extend({
  trust: Trust,
  /** Who offers it: a domain, a GitHub owner or a company. */
  publisher: z.string().nullable(),
  /** How often a skill was installed worldwide, where the directory tells. */
  installs: z.number().int().nullable(),
  /** Why the owner cannot connect it yet, although it is listed. */
  blocked: z.string().nullable(),
})
export type Found = z.infer<typeof Found>

/** An app that fits the owner's work. `repo`: one of their repositories already uses it. */
export const FittingApp = Found.extend({ repo: z.string().nullable() })
export type FittingApp = z.infer<typeof FittingApp>

/** Who may use a connector or a skill: Ace, another assistant, or the coding agents. */
export const Target = z.union([
  z.literal("ace"),
  z.literal("agents"),
  z.templateLiteral(["profile:", z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)]),
])
export type Target = z.infer<typeof Target>

/** Everything the owner should see before something is installed. */
export const FoundDetail = Found.extend({
  /**
   * Stands for exactly this version, address and command. `toolkit.apply` takes a community item only
   * with it. Null: nothing to confirm.
   */
  accept: z.string().nullable(),
  version: z.string().nullable(),
  /** What the box has; a different one is an update, which a community item needs `accept` for again. */
  installedVersion: z.string().nullable(),
  /** Who may use it. */
  targets: z.array(Target),
  /** Address of a hosted connector, or the program that would run on the box. */
  runs: z.string().nullable(),
  /** Values the owner has to enter, with `toolkit.apply` as `env`. */
  keys: z.array(
    z.object({
      name: z.string(),
      about: z.string().nullable(),
      secret: z.boolean(),
      required: z.boolean(),
      helpUrl: z.string().nullable(),
    }),
  ),
  /** Needs a sign in at the service (`toolkit.connect`) once it is installed. */
  signIn: z.boolean(),
  /** Signs in through Agentbox's own app at Google: opens in the owner's own browser, anywhere. */
  viaCloud: z.boolean(),
  /** Only for the coding agents, which sign in themselves, in the box's browser. */
  agentsOnly: z.boolean(),
  /** A skill: its SKILL.md, the text the assistant reads, and the names of all its files. */
  text: z.string().nullable(),
  files: z.array(z.string()),
})
export type FoundDetail = z.infer<typeof FoundDetail>

/** An installed connector. `connected` only after the service really answered. */
export const Connection = z.object({
  id: z.string(),
  name: z.string(),
  summary: z.string(),
  trust: Trust,
  /** `login`: waits for a sign in, `key`: for a value, `checking`: not asked yet. */
  state: z.enum(["connected", "login", "key", "error", "checking"]),
  /** What went wrong, for "Details". Never holds a key. */
  message: z.string().nullable(),
  checkedAt: z.iso.datetime().nullable(),
  /** Can be signed in and out (`toolkit.connect`, `toolkit.signOut`). */
  signIn: z.boolean(),
  targets: z.array(Target),
  /** What the service offers, as its own names. */
  tools: z.array(z.string()),
  runs: z.string(),
  version: z.string().nullable(),
  publisher: z.string().nullable(),
})
export type Connection = z.infer<typeof Connection>

/** A connector wants to write, and waits for the owner. */
export const WriteRequest = z.object({
  id: z.string(),
  /** Id and name of the connector. */
  connector: z.string(),
  name: z.string(),
  /** Who asks. */
  target: Target,
  /** The service's own name for what it would do. */
  tool: z.string(),
  /** The values, as they would be sent. */
  args: z.unknown(),
  askedAt: z.iso.datetime(),
})
export type WriteRequest = z.infer<typeof WriteRequest>

/** A connector the owner enters by hand. `secrets` are written to the secret store only. */
export const OwnServer = z.object({
  name: z.string().trim().min(1).max(60),
  server: z.discriminatedUnion("transport", [
    z.object({ transport: z.literal("http"), url: z.url({ protocol: /^https?$/ }) }),
    z.object({
      transport: z.literal("stdio"),
      command: z.string().trim().min(1).max(300),
      args: z.array(z.string().max(2000)).max(50).default([]),
    }),
  ]),
  /** Headers of an address or environment variables of a program. */
  secrets: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/), z.string().max(8000)),
  /** The owner said that they know where it comes from. */
  accept: z.literal(true),
})
export type OwnServer = z.infer<typeof OwnServer>

export const RepoKind = z.enum(["web", "app", "api", "infra", "data", "library", "docs", "other"])
export type RepoKind = z.infer<typeof RepoKind>

/** Which skills Ace has and which the coding agents have in each repository. */
export const SkillTable = z.object({
  skills: z.array(Found),
  targets: z.array(
    z.object({
      /** `ace`, or the path of a repository from `repos.local`. */
      id: z.string(),
      name: z.string(),
      /** What kind of project it is and what the box found in it, e.g. "Next.js", "Playwright". */
      kind: RepoKind.nullable(),
      tech: z.array(z.string()),
      /** Is being copied to the box; kind, tech and suggestion follow. */
      reading: z.boolean(),
      suggested: z.array(z.string()),
      /** What counts now. */
      selected: z.array(z.string()),
      /** The owner chose. Until then the coding agents have every skill of the box there. */
      saved: z.boolean(),
    }),
  ),
})
export type SkillTable = z.infer<typeof SkillTable>

/** A picked item that is not on the box: its install failed, or it waits for a sign-in or key. */
export const ToolkitIssue = z.object({
  id: z.string(),
  name: z.string(),
  state: z.enum(["failed", "waiting"]),
  message: z.string(),
})
export type ToolkitIssue = z.infer<typeof ToolkitIssue>

export const ToolkitState = z.object({
  selection: Selection,
  installed: Selection,
  /** Connectors with a finished sign-in (OAuth). */
  connected: z.array(z.string()),
  issues: z.array(ToolkitIssue),
  /** The install that is going on right now. */
  run: z
    .object({ id: z.string(), done: z.number(), total: z.number(), current: z.string().nullable() })
    .nullable(),
})
export type ToolkitState = z.infer<typeof ToolkitState>

/** Work Ace does on its own at fixed times; `active` once the owner started it. */
export const Workflow = z.object({
  name: z.string().min(1).max(40),
  prompt: z.string().min(1).max(500),
  repeat: z.enum(["daily", "weekdays", "weekly", "monthly"]),
  /** Weekday of a weekly one, 0 is Sunday. Left out: Monday. */
  day: z.number().int().min(0).max(6).optional(),
  /** All weekdays of a weekly one; counts before `day`. Always in answers, empty where it is not weekly. */
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  active: z.boolean(),
  /** Names of the apps it needs that are not connected. Only in answers. */
  missing: z.array(z.string()).optional(),
})
export type Workflow = z.infer<typeof Workflow>

/** One row of "Set up your Agentbox": what is there already, as names (accounts, repositories …). */
export const SetupArea = z.object({
  id: SetupAreaId,
  done: z.boolean(),
  /** Left for later: the chat with Ace goes on with the next part. */
  later: z.boolean(),
  /** Waits as a card in "New": open, useful for the owner's work and not put away. */
  card: z.boolean(),
  names: z.array(z.string()),
})
export type SetupArea = z.infer<typeof SetupArea>

export const Suggestion = z.object({
  selection: Selection,
  reasons: z.record(z.string(), z.string()),
  firstTask: z.string(),
  firstTaskAlternatives: z.array(z.string()),
  suggestedSites: z.array(z.string()),
  /** Items in the selection, resolved for display. */
  items: z.array(CatalogHit),
})
export type Suggestion = z.infer<typeof Suggestion>

// ---------------------------------------------------------------------------------------------
// CLIs, SSH, repos

export const CliId = z.enum(["gh", "glab"])
export const CliStatus = z.object({
  id: CliId,
  installed: z.boolean(),
  version: z.string().nullable(),
  authed: z.boolean(),
  user: z.string().nullable(),
  host: z.string(),
  /** A sign-in that still waits for the user, so a reload can show its code again. */
  flow: LoginFlow.nullable().optional(),
})
export type CliStatus = z.infer<typeof CliStatus>

/** A command line program on the box, for Ace and the coding agents. */
/** Where a program comes from. `host`: installed by the box itself (gh, glab, …). */
export const ProgramSource = z.enum(["npm", "pypi", "download", "script", "host"])
export type ProgramSource = z.infer<typeof ProgramSource>

/**
 * How the owner set their own program up. Arguments are written as one line, never through a shell. `env` is
 * not secret: it is in the program's command, so Ace and the coding agents start it with the same values.
 * `secrets` are only their names: the values are in the box's secret store and go only to the setup, the
 * check and the renewal, which the box runs itself.
 */
export const ProgramSetup = z.object({
  /** What signs it in or sets it up, e.g. `login`, `auth login`, `config`, `init`. */
  command: z.string(),
  /** Ends with 0 only while it is set up, e.g. `whoami`. Null: the last setup that finished counts. */
  check: z.string().nullable(),
  /** Ends the session, e.g. `logout --force`; also runs before each renewal. Null: none. */
  signOut: z.string().nullable(),
  env: z.record(z.string(), z.string()),
  secrets: z.array(z.string()),
  /**
   * When the check fails after a setup that worked, the box runs `signOut` (if any) and the setup once again by
   * itself, without a terminal (a session of 2 hours that a token renews). It checks such programs every 2
   * minutes. Only with a check and a secret.
   */
  renew: z.boolean(),
})
export type ProgramSetup = z.infer<typeof ProgramSetup>

export const Program = z.object({
  id: z.string(),
  name: z.string(),
  summary: z.string(),
  /** `community`: from npm, PyPI or a vendor's site, picked by the owner and not checked by agentbox. */
  trust: z.enum(["verified", "community", "own"]),
  source: ProgramSource,
  /** The command, as Ace and the coding agents call it. */
  command: z.string().nullable(),
  version: z.string().nullable(),
  /** The version agentbox offers now, where it is another one. */
  newVersion: z.string().nullable(),
  /** Null: works without an account. */
  signIn: z
    .object({
      state: z.enum(["in", "out", "checking"]),
      account: z.string().nullable(),
      /** A code or a question comes first, so the page opens later than the click. */
      startsHere: z.boolean(),
      /** False: it is signed out elsewhere (GitHub and GitLab under Code). */
      canSignOut: z.boolean(),
      /** What the owner's own program is started with to sign in; can be changed. */
      command: z.string().nullable(),
    })
    .nullable(),
  /** A sign in that still waits for the owner. */
  flow: LoginFlow.nullable(),
  /** Null: agentbox knows the program, its setup cannot be changed. Change it with `programs.configure`. */
  setup: ProgramSetup.nullable(),
})
export type Program = z.infer<typeof Program>

/**
 * The terminal of a running sign in as it looks now, for programs whose questions the box cannot read.
 * What the owner typed as secret is shown as •••.
 */
export const ProgramScreen = z.object({
  flowId: z.string(),
  state: LoginFlow.shape.state,
  lines: z.array(z.string()),
  /** Where the cursor stands, from 0. */
  cursor: z.object({ row: z.number().int(), col: z.number().int() }),
})
export type ProgramScreen = z.infer<typeof ProgramScreen>

/** Keys the owner can press in such a terminal. */
export const ProgramKey = z.enum([
  "enter",
  "tab",
  "escape",
  "backspace",
  "space",
  "up",
  "down",
  "left",
  "right",
  "ctrl-c",
  "ctrl-d",
])
export type ProgramKey = z.infer<typeof ProgramKey>

/** A program from npm, PyPI, a download or an install script, before it is installed. Nothing of it ran. */
export const FoundProgram = z.object({
  id: z.string(),
  name: z.string(),
  summary: z.string(),
  source: ProgramSource.exclude(["host"]),
  /** Null: the file or the script tells no version. */
  version: z.string().nullable(),
  /** The command it brings. For downloads and scripts a guess: `programs.look` with `command` changes it. */
  command: z.string(),
  publisher: z.string().nullable(),
  homepage: z.string().nullable(),
  /** What is fetched: `package@version`, `package==version`, or the address of the file or script. */
  runs: z.string(),
  /** Of the file or the script the owner confirms; installing fails when it is another one. */
  sha256: z.string().nullable(),
  /** False for install scripts: they fetch what they want, so only the script itself is pinned. */
  pinned: z.boolean(),
  /** What the owner should know before confirming, e.g. that a script runs with the box user's rights. */
  warning: z.string().nullable(),
  /** For `accept` of `toolkit.apply`; stands for exactly this version, file or script. */
  accept: z.string(),
})
export type FoundProgram = z.infer<typeof FoundProgram>

export const GitHost = z.enum(["github.com", "gitlab.com"])
export const SshStatus = z.object({
  publicKey: z.string().nullable(),
  fingerprint: z.string().nullable(),
  /** Bitbucket has no sign-in here: true once it accepted the key (`ssh.check`). */
  registered: z.object({
    "github.com": z.boolean(),
    "gitlab.com": z.boolean(),
    "bitbucket.org": z.boolean(),
  }),
})
export type SshStatus = z.infer<typeof SshStatus>

/** `reachable: false` says nothing about the key: the box got no answer from the host. */
export const SshCheck = SshStatus.extend({ reachable: z.boolean() })
export type SshCheck = z.infer<typeof SshCheck>

const KeyHost = z.enum(["github.com", "gitlab.com", "bitbucket.org"])

/** Without the right `confirm` nothing was changed: warn with this, then send its `confirm`. */
export const SshReplacement = z.object({
  done: z.boolean(),
  confirm: z.string().nullable(),
  /** The box puts the new key there itself. */
  automatic: z.array(KeyHost),
  /** The owner has to add the new key there. */
  manual: z.array(KeyHost),
  /** The old key stays in these accounts until the owner deletes it. */
  leftover: z.array(KeyHost),
  ssh: SshStatus,
})
export type SshReplacement = z.infer<typeof SshReplacement>

export const GitIdentity = z.object({ name: z.string(), email: z.string() })

export const RemoteRepo = z.object({
  host: GitHost,
  fullName: z.string(),
  sshUrl: z.string(),
  description: z.string().nullable(),
  pushedAt: z.string().nullable(),
  private: z.boolean(),
  cloned: z.boolean(),
})
export type RemoteRepo = z.infer<typeof RemoteRepo>

/** Repositories that belong into one project, also ones that are already here. The first is its main one. */
export const SharedProject = z.object({
  name: z.string().trim().min(1).max(60),
  repos: z.array(z.string()).min(1),
})
export type SharedProject = z.infer<typeof SharedProject>

export const LocalRepo = z.object({ path: z.string(), fullName: z.string(), host: z.string() })

/** Like SshReplacement. Everything counted here exists on this box only and is gone afterwards. */
export const RepoRemoval = z.object({
  done: z.boolean(),
  confirm: z.string().nullable(),
  changedFiles: z.number().int(),
  unpushedCommits: z.number().int(),
  stashes: z.number().int(),
  /** Files git leaves out, such as `.env`, single files first, at most 20. */
  ignored: z.array(z.string()),
  /** Further working copies of this project, e.g. of a coding agent. They go too. */
  worktrees: z.array(z.string()),
  /** Names of the coding agents that work in it right now. `null`: the box could not find out. */
  agents: z.array(z.string()).nullable(),
})
export type RepoRemoval = z.infer<typeof RepoRemoval>

// ---------------------------------------------------------------------------------------------
// SOUL and agent profiles

export const Soul = z.object({
  markdown: z.string(),
  /** Read-only facts block rendered by agentbox (between agentbox:generated markers). */
  generated: z.string(),
})

export const ProfileDraft = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  name: z.string(),
  role: z.string(),
  purpose: z.string(),
  skills: z.array(z.string()),
  mcps: z.array(z.string()),
  crons: z
    .array(
      z.object({
        name: z.string(),
        schedule: z.string(),
        prompt: z.string(),
        enabled: z.boolean(),
      }),
    )
    .default([]),
  /** Empty: composed from the role template. */
  soul: z.string().default(""),
})
export type ProfileDraft = z.infer<typeof ProfileDraft>

export const Profile = z.object({
  slug: z.string(),
  name: z.string(),
  role: z.string(),
  purpose: z.string(),
  isDefault: z.boolean(),
  /** What it thinks with; null while the box has no AI access. Missing on older boxes. */
  model: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  /** It uses the same model as Ace right now; false when it has another. It no longer changes with Ace. */
  followsAce: z.boolean().optional(),
})
export type Profile = z.infer<typeof Profile>

// ---------------------------------------------------------------------------------------------
// Browser and devices

export const BrowserStatus = z.object({
  running: z.boolean(),
  cdp: z.boolean(),
  locked: z.boolean(),
  /** Path of the streamed desktop (KasmVNC web client) on this origin. */
  path: z.string(),
})

export const Device = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["phone", "laptop", "other"]),
  irohId: z.string(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
  /** Whose it is: who showed the pairing code. Missing on a box without a team. */
  person: z.object({ id: z.string(), name: z.string() }).nullish(),
  /** False: from before the box had a team, and nobody has said yet that it is theirs. */
  confirmed: z.boolean().optional(),
})
export type Device = z.infer<typeof Device>

/** Where the box and its devices meet when they find no direct way. */
export const Relay = z.object({
  url: z.string(),
  /** The relay's access key. The devices need it, so everybody signed in gets it. */
  token: z.string().optional(),
})
export type Relay = z.infer<typeof Relay>

/** What a device keeps for its next connection; null: the public relays. */
export const RelayInUse = z.object({
  relay: Relay.nullable(),
  source: z.enum(["public", "own", "cloud"]),
})
export type RelayInUse = z.infer<typeof RelayInUse>

export const RelaySettings = z.object({
  /** Agentbox Cloud looks after it: nothing to set. */
  managed: z.boolean(),
  /** The own relay; null: the public ones. */
  url: z.string().nullable(),
  hasToken: z.boolean(),
  /** `away`: the own relay does not work, the box uses the public ones for now. */
  state: z.enum(["connected", "connecting", "away"]),
})
export type RelaySettings = z.infer<typeof RelaySettings>

/** A new own relay. Without `token` the saved one stays as long as the address does; "" removes it. */
export const RelayInput = z.object({
  url: z.string().trim().min(1).max(300),
  token: z.string().max(512).optional(),
})

/** `refused`: it answers, but does not let the box in. */
export const RelayCheck = z.enum(["ok", "unreachable", "refused"])
export type RelayCheck = z.infer<typeof RelayCheck>

export const PairingWindow = z.object({
  endpointId: z.string(),
  code: z.string(),
  expiresAt: z.iso.datetime(),
  /** Phone: opens the agentbox-ui PWA, which pairs over iroh. */
  pwaLink: z.string(),
  /** Laptop: run this command. */
  connectCommand: z.string(),
  /** Who the new device is signed in as. Missing on a box without a team. */
  person: z.object({ id: z.string(), name: z.string() }).nullish(),
})
export type PairingWindow = z.infer<typeof PairingWindow>

// ---------------------------------------------------------------------------------------------
// Setup guide: a chat with Hermes that leads through onboarding and shows step screens inline

const GuideBase = z.object({ id: z.string() })
export const GuideItem = z.discriminatedUnion("kind", [
  GuideBase.extend({ kind: z.literal("user"), text: z.string() }),
  GuideBase.extend({ kind: z.literal("assistant"), text: z.string() }),
  /** Hermes asks before a command it considers risky. */
  GuideBase.extend({
    kind: z.literal("approval"),
    command: z.string(),
    choices: z.array(z.string()),
    /** The chosen answer, or "expired" when the run that asked is gone. */
    answer: z.string().nullable(),
  }),
  /** The last turn failed; `guide.retry` runs it again and removes this line. */
  GuideBase.extend({ kind: z.literal("error"), text: z.string() }),
])
export type GuideItem = z.infer<typeof GuideItem>

export const GuideState = z.object({
  items: z.array(GuideItem),
  /** Hermes is working on a turn. */
  busy: z.boolean(),
  /** Hermes is restarting (new tools); the turn goes on by itself once it is back. */
  restarting: z.boolean(),
})
export type GuideState = z.infer<typeof GuideState>
