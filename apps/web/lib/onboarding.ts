import { FIRST_RUN_STEPS, type OnboardingState, type OnboardingStep } from "@workspace/contract"

const FORM_TITLES: Record<OnboardingStep, string> = {
  ai: "AI account",
  role: "About you",
  toolkit: "Skills and tools",
  soul: "How Ace works",
  accounts: "Apps and services",
  repos: "Code and projects",
  agents: "Extra assistants",
  browser: "Browser logins",
  apply: "Your Agentbox",
}

export const titleOf = (step: OnboardingStep) => FORM_TITLES[step]

/** Where a part of the setup is changed. The one place to edit when the forms move. */
export function setupHref(id: OnboardingStep | "devices", from?: string) {
  if (id === "devices") return "/devices/?pair=1"
  return `/onboarding/?step=${id}${from ? `&from=${from}` : ""}`
}

/** Where a finished first run screen leads; null is the setup chat. */
export function nextScreen(step: OnboardingStep): OnboardingStep | null {
  return step === "role" ? "apply" : null
}

const TITLES = { ai: "Connect your AI", role: "What do you work on?", apply: "Your Agentbox" }

/** The three screens of the first run with their progress. */
export function firstRun(state: Pick<OnboardingState, "completed" | "skipped">, now: string) {
  const current = (FIRST_RUN_STEPS as readonly string[]).indexOf(now)
  return FIRST_RUN_STEPS.map((id, i) => ({
    id,
    title: TITLES[id],
    state:
      i === current
        ? ("current" as const)
        : i < current || state.completed.includes(id)
          ? ("done" as const)
          : ("todo" as const),
  }))
}

/** Catalog ids are kind-prefixed (`cli.gh`); the CLI procedures take the bare id. */
export const AUTH_CLIS = { "cli.gh": "gh", "cli.glab": "glab" } as const
