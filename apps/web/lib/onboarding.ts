import { FIRST_RUN_STEPS, type OnboardingState, type OnboardingStep } from "@workspace/contract"

/** Every setup form. The first run needs three of them; the rest is reachable from Settings. */
export const STEPS: { id: OnboardingStep; title: string; description: string }[] = [
  { id: "ai", title: "Connect AI", description: "API keys and Claude accounts" },
  { id: "role", title: "About you", description: "Your work, language and timezone" },
  { id: "toolkit", title: "Your tools", description: "Skills, connectors, command line tools" },
  { id: "soul", title: "How Ace works", description: "The standing instructions" },
  { id: "accounts", title: "Connect accounts", description: "GitHub, GitLab, git identity" },
  { id: "repos", title: "Repositories", description: "Clone your code to the box" },
  { id: "agents", title: "Extra assistants", description: "Specialists drafted for you" },
  { id: "browser", title: "Browser logins", description: "Sign in once, share with your agents" },
  { id: "apply", title: "Last details", description: "Repositories, habits and a first task" },
]

export const titleOf = (step: OnboardingStep) => STEPS.find((s) => s.id === step)?.title ?? step

/** Where a finished first run screen leads; null is the setup chat. */
export function nextScreen(step: OnboardingStep): OnboardingStep | null {
  return step === "role" ? "apply" : null
}

const TITLES = { ai: "Connect your AI", role: "What do you work on?", apply: "Last details" }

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
