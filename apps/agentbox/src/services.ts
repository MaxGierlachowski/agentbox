import type { CloudLinks, Workflow } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import type { AiService } from "./ai/service"
import type { Auth } from "./auth/auth"
import type { BrowserService } from "./browser/service"
import type { Directory } from "./catalog/directory"
import type { CatalogService } from "./catalog/service"
import type { DeviceService } from "./devices/service"
import type { FlowRegistry } from "./flows/flows"
import type { CliService } from "./git/clis"
import type { GitService } from "./git/git"
import type { GuideService } from "./guide/service"
import type { WriteGate } from "./mcp/writes"
import type { ActivityLog } from "./members/activity"
import type { Gate } from "./members/gate"
import type { TeamMail } from "./members/mail"
import type { MembersService } from "./members/service"
import type { OnboardingService } from "./onboarding/service"
import type { AgentHomes } from "./paseo/homes"
import type { PeerService } from "./peers/service"
import type { ProfileService } from "./profiles/service"
import type { ProgramService } from "./programs/service"
import type { RelayService } from "./relay/service"
import type { RunService } from "./runs/service"
import type { Door } from "./signin/door"
import type { SignIn } from "./signin/service"
import type { SkillTableService } from "./skills/table"
import type { SoulService } from "./soul/service"
import type { AutoUpdate } from "./system/auto-update"
import type { SystemService } from "./system/service"
import type { ToolkitService } from "./toolkit/service"

/** Everything the API router delegates to (built in server/start.ts). */
export interface Services {
  auth: Auth
  system: SystemService
  autoUpdate: AutoUpdate
  onboarding: OnboardingService
  guide: GuideService
  ai: AiService
  agentHomes: AgentHomes
  flows: FlowRegistry
  catalog: CatalogService
  directory: Directory
  toolkit: ToolkitService
  skillTable: SkillTableService
  writes: WriteGate
  soul: SoulService
  /** Recurring tasks for the owner's work, and starting one. */
  workflows: {
    list: () => Promise<Workflow[]>
    /** Names of the ones that run, also those of the box's template. */
    running: () => Promise<string[]>
    start: (workflow: Omit<Workflow, "active">) => Promise<void>
    stop: (name: string) => Promise<void>
  }
  /** The dashboard of Agentbox Cloud; null when self hosted. */
  cloudLinks: CloudLinks | null
  /** Schedules what the box's template does on its own. */
  startRoutines: () => Promise<void>
  /** Gives the assistants the owner's timezone; after the setup they restart for it once idle. */
  applyTimezone: () => Promise<void>
  /** Where the panel opens this box as a new template; null when self hosted. */
  templateUrl: () => Promise<string | null>
  clis: CliService
  programs: ProgramService
  git: GitService
  profiles: ProfileService
  browser: BrowserService
  devices: DeviceService
  relay: RelayService
  /** Who may do what: every procedure and file route asks it first. */
  gate: Gate
  members: MembersService
  /** Other boxes. */
  peers: PeerService
  signIn: SignIn
  door: Door
  teamMail: TeamMail
  activity: ActivityLog
  runs: RunService
  secrets: SecretStore
}
