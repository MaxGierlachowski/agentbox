import {
  type AiStatus,
  BOXES_ON,
  type CatalogItem,
  type CliStatus,
  type Device,
  type GuideState,
  type LoginFlow,
  type OnboardingState,
  type PairingWindow,
  type Profile,
  type Relay,
  type RunEvent,
  type RunSummary,
  type Selection,
  type Target,
  type Workflow,
} from "@workspace/contract"
import { type BoxesState, createBoxes } from "./boxes"
import { createTeam, type TeamState } from "./members"
import { createSignIn, type SignInState } from "./sign-in"

export const CLAIM_OTP = "river-lamp-oak-mint-fold-acre"
export const RESET_OTP = "stone-pine-hill-wave-fern-dust"
export const DEMO_PASSWORD = "correct-horse-battery-staple"

/**
 * "connected": claimed with a working AI, the rest of onboarding still to do. "team": set up, and several
 * people with every role, an open invitation and a log (see members.ts).
 */
export type Preset = "fresh" | "claimed" | "connected" | "onboarded" | "team"

export interface FlowEntry {
  flow: LoginFlow
  kind: "claude" | "hermes" | "gh" | "glab" | "oauth" | "program"
  /** Polls left until the flow completes on its own (gh/glab) or after the paste (claude). */
  pollsLeft: number
  pasted: boolean
  label?: string
  slug?: string
  host?: string
  item?: string
  model?: string
}

export interface RunEntry {
  summary: RunSummary
  events: RunEvent[]
  cancelled: boolean
}

export interface MockState {
  /** Delay per run log line; tests that act while a run is going slow it down. */
  runLineDelayMs: number
  claimed: boolean
  /** Hosted box: the owner comes from the control plane and has no password here yet. */
  cloudOwner: boolean
  /** Token → id of the person. */
  sessions: Map<string, string>
  endSessions: (person: string) => void
  /** Token → id of the device, where the session stands for one that is connected over iroh. */
  sessionDevices: Map<string, string>
  signIn: SignInState
  /** Connected boxes; null while the switch is off (`/__mock/reset` with `boxes: true`, or `MOCK_BOXES=1`). */
  boxes: BoxesState | null
  team: TeamState
  onboarding: OnboardingState
  ai: AiStatus
  /** The coding agents do not get the claude.ai connections. */
  connectionsOff: boolean
  /** Connections the coding agents use without asking. */
  trustedConnections: string[]
  apiKeyValues: Map<string, string>
  flows: Map<string, FlowEntry>
  clis: Record<"gh" | "glab", CliStatus>
  git: { name: string; email: string } | null
  ssh: { publicKey: string | null; fingerprint: string | null; registered: Record<string, boolean> }
  cloned: Set<string>
  profiles: Profile[]
  browserLocked: boolean
  devices: Device[]
  pairing: PairingWindow | null
  /** The own relay; null: the public ones. */
  relay: Relay | null
  runs: Map<string, RunEntry>
  installed: Selection
  soulUser: string
  /** The owner's rules for Ace. */
  rules: string[]
  /** Routines the owner started, by name. */
  routines: Map<string, Workflow>
  /** Hermes' own Claude subscription login finished (`ai.hermesLoginStart`). */
  hermesClaude: boolean
  /** What the next test message ends with; null: the model answers. */
  probeError: string | null
  /** The toolkit install that is going on, and items that failed or wait for a key. */
  install: { runId: string; ids: string[]; done: number; remove: string[] } | null
  /** Items the mock refuses to install (`/__mock/reset` with `failItems`). */
  failItems: string[]
  issues: Map<string, "failed" | "waiting">
  /** OAuth MCPs that finished `toolkit.connect`. */
  oauth: Set<string>
  signedInPrograms: Set<string>
  /** Connectors entered by hand. */
  ownItems: CatalogItem[]
  /** Who may use an item, where the owner chose. */
  targets: Map<string, Target[]>
  /** The saved skill table: `ace` or a repository → skills. */
  skillChoice: Map<string, string[]>
  /** Item id → env names supplied with `toolkit.apply` (values are dropped). */
  envSet: Map<string, string[]>
  /** The setup chat (see guide.ts). */
  guide: GuideState
}

const emptySelection = (): Selection => ({ skills: [], mcps: [], clis: [] })

const MODELS: Record<string, string[]> = {
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"],
  openai: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"],
  openrouter: ["anthropic/claude-sonnet-5.6", "openai/gpt-6.2-sol", "moonshotai/kimi-k3"],
}
export const DEFAULT_MODELS: Record<string, string> = {
  anthropic: "claude-sonnet-5-6",
  openai: "gpt-6.2-sol",
  openrouter: "anthropic/claude-sonnet-5.6",
}

export function createState(
  preset: Preset = "fresh",
  boxes = BOXES_ON || process.env.MOCK_BOXES === "1",
): MockState {
  const claimed = preset !== "fresh"
  const onboarded = preset === "onboarded" || preset === "team"
  const connected = onboarded || preset === "connected"
  const tz = "Europe/Berlin"
  const owner = { name: "Ada Example", email: "ada@example.org", password: DEMO_PASSWORD }
  const sessions = new Map<string, string>()
  const state: MockState = {
    runLineDelayMs: 120,
    claimed,
    team: createTeam(claimed ? owner : null, preset === "team"),
    cloudOwner: false,
    sessions,
    sessionDevices: new Map(),
    signIn: createSignIn(),
    boxes: boxes ? createBoxes(preset === "team") : null,
    endSessions: (person) => {
      for (const [token, id] of sessions) if (id === person) sessions.delete(token)
    },
    onboarding: {
      completed: onboarded ? ["ai", "role", "apply"] : connected ? ["ai"] : [],
      name: "",
      roles: onboarded ? ["developer"] : [],
      about: "",
      // Unset until the wizard saves the browser's values, like the real server.
      timezone: onboarded ? tz : "",
      language: onboarded ? "English" : "",
      selection: emptySelection(),
      firstTask: "",
      firstTaskAlternatives: [],
      suggestedSites: [],
      applyRunId: null,
      finishedAt: onboarded ? new Date().toISOString() : null,
      template: null,
      introSeen: connected,
      dismissed: [],
      later: [],
    },
    connectionsOff: false,
    trustedConnections: [],
    ai: {
      accounts: connected
        ? [
            {
              slug: "personal",
              label: "Personal",
              status: "ready",
              email: "ada@example.org",
              message: null,
              isDefault: true,
            },
          ]
        : [],
      apiKeys: [
        { provider: "anthropic", set: false, last4: null },
        { provider: "openai", set: false, last4: null },
        { provider: "openrouter", set: false, last4: null },
      ],
      hermes: connected
        ? {
            source: "claude-account",
            provider: "anthropic",
            model: "claude-sonnet-5-6",
            ready: true,
            message: null,
          }
        : { source: "none", provider: null, model: null, ready: false, message: null },
      models: MODELS,
      defaultModels: DEFAULT_MODELS,
      planForAce: "settings",
    },
    apiKeyValues: new Map(),
    flows: new Map(),
    clis: {
      gh: {
        id: "gh",
        installed: true,
        version: "2.105.0",
        authed: false,
        user: null,
        host: "github.com",
      },
      glab: {
        id: "glab",
        installed: true,
        version: "1.131.0",
        authed: false,
        user: null,
        host: "gitlab.com",
      },
    },
    git: null,
    ssh: {
      publicKey: null,
      fingerprint: null,
      registered: { "github.com": false, "gitlab.com": false, "bitbucket.org": false },
    },
    cloned: new Set(),
    profiles: [
      {
        slug: "default",
        name: "Ace",
        role: "orchestrator",
        purpose: "Plans your work and hands coding to agents",
        isDefault: true,
      },
    ],
    browserLocked: false,
    devices: onboarded
      ? [
          {
            id: "dev_laptop",
            name: "Ada's laptop",
            kind: "laptop",
            irohId: "b5e0f3c2a1d94e7f8a6b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f",
            createdAt: new Date(Date.now() - 6 * 86400_000).toISOString(),
            lastSeenAt: new Date(Date.now() - 3600_000).toISOString(),
          },
        ]
      : [],
    pairing: null,
    relay: null,
    runs: new Map(
      onboarded
        ? [
            [
              "run_setup",
              {
                summary: {
                  id: "run_setup",
                  kind: "apply",
                  title: "Install 4 tools",
                  status: "succeeded",
                  startedAt: new Date(Date.now() - 3600_000).toISOString(),
                  finishedAt: new Date(Date.now() - 3500_000).toISOString(),
                  actor: "ada@example.org",
                },
                events: [],
                cancelled: false,
              },
            ],
          ]
        : [],
    ),
    installed: emptySelection(),
    soulUser: "",
    rules: [],
    routines: new Map(),
    hermesClaude: connected,
    probeError: null,
    install: null,
    failItems: [],
    issues: new Map(),
    oauth: new Set(),
    signedInPrograms: new Set(),
    ownItems: [],
    targets: new Map(),
    skillChoice: new Map(),
    envSet: new Map(),
    guide: { items: [], busy: false, restarting: false },
  }
  return state
}
