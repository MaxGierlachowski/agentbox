import type {
  OnboardingPatch,
  OnboardingState,
  RoleId,
  SetupAreaId,
  Suggestion,
} from "@workspace/contract"
import type { BoxTemplate } from "../cloud/config"
import type { Kv } from "../kv"

const KEY = "onboarding"

/**
 * Timezone and language for the SOUL. The setup suggests the browser's values and saves what
 * the owner picks; the box's own timezone and English only fill in when nothing was picked.
 */
export function localeOf(state: Pick<OnboardingState, "timezone" | "language">) {
  return {
    timezone: state.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    language: state.language || "English",
  }
}

export function defaultOnboarding(): OnboardingState {
  return {
    completed: [],
    name: "",
    roles: [],
    about: "",
    // Empty until picked: the setup fills in the browser's values (see localeOf).
    timezone: "",
    language: "",
    selection: { skills: [], mcps: [], clis: [] },
    firstTask: "",
    firstTaskAlternatives: [],
    suggestedSites: [],
    applyRunId: null,
    finishedAt: null,
    template: null,
    introSeen: false,
    dismissed: [],
    later: [],
  }
}

/** Work that has no use for code repositories. */
const NO_CODE = ["manager", "founder-ops", "support", "designer-marketer", "finance", "personal"]

const worksWithCode = (roles: RoleId[]) => !roles.length || roles.some((r) => !NO_CODE.includes(r))

export class OnboardingService {
  constructor(
    private readonly kv: Kv,
    readonly template: BoxTemplate | null = null,
  ) {}

  get(): OnboardingState {
    return {
      ...defaultOnboarding(),
      ...(this.kv.get<OnboardingState>(KEY) ?? {}),
      template: this.template?.name ?? null,
    }
  }

  /** Progress only grows: `completed` and `later` are added to what is there, never replaced. */
  save(patch: OnboardingPatch): OnboardingState {
    const current = this.get()
    const next: OnboardingState = { ...current, ...patch }
    next.completed = [...new Set([...current.completed, ...(patch.completed ?? [])])]
    next.later = [...new Set([...current.later, ...(patch.later ?? [])])]
    this.kv.set(KEY, next)
    return next
  }

  /** Answers the question about the owner's work with the template; false when there is nothing to do. */
  applyTemplate(suggest: (roles: RoleId[]) => Suggestion) {
    const state = this.get()
    if (!this.template?.roles.length || state.completed.includes("role") || state.finishedAt)
      return false
    const { roles } = this.template
    const { selection, firstTask, firstTaskAlternatives, suggestedSites } = suggest(roles)
    this.save({
      roles,
      selection,
      firstTask: this.template.firstTask || firstTask,
      firstTaskAlternatives,
      suggestedSites,
      completed: ["role"],
    })
    return true
  }

  /** Tasks to start with: the ones for the chosen work, or for every box before a choice. */
  ideas(suggest: (roles: RoleId[]) => Suggestion) {
    const { roles } = this.get()
    const { firstTask, firstTaskAlternatives } = suggest(roles)
    return [firstTask, ...firstTaskAlternatives].filter(Boolean).slice(0, 3)
  }

  /** Remembers a toolkit install started during setup, whoever started it. */
  installing(runId: string) {
    if (!this.get().finishedAt) this.save({ applyRunId: runId })
  }

  /** Whether an open part of the setup waits as a card on the board. */
  offers(id: SetupAreaId) {
    const { roles, dismissed } = this.get()
    // Extra assistants are a bonus nobody has to catch up on.
    if (id === "agents" || (id === "repos" && !worksWithCode(roles))) return false
    return !dismissed.includes(id)
  }

  dismiss(id: SetupAreaId) {
    const state = this.get()
    this.kv.set(KEY, { ...state, dismissed: [...new Set([...state.dismissed, id])] })
    return { ok: true }
  }

  complete() {
    const state = this.get()
    // A later re-run from Settings starts with a fresh install log.
    this.kv.set(KEY, { ...state, applyRunId: null, finishedAt: new Date().toISOString() })
    // Whoever skipped the setup still gets to know Agentbox first.
    if (!state.finishedAt && !state.introSeen) return { redirect: "/hermes/onboarding" }
    const compose = state.firstTask.trim()
    return { redirect: compose ? `/hermes/?compose=${encodeURIComponent(compose)}` : "/hermes/" }
  }
}
