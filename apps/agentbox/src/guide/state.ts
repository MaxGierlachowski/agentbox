import type { OnboardingState, RunSummary } from "@workspace/contract"
import { localeOf } from "../onboarding/service"

export interface SetupFacts {
  owner: string
  onboarding: OnboardingState
  installed: ReadonlySet<string>
  /** The toolkit install of this setup, if one was started. */
  run: Pick<RunSummary, "status"> | null
  /** Picked items that still wait for a sign-in or key. */
  needsSignIn: { id: string; name: string }[]
  /** Accounts the box is signed in to, and the repositories on it. */
  signedIn: string[]
  repos: string[]
  /** What the chat opened with; the model did not write it itself. */
  greeting: string
  /** Name of the template the box was ordered with. */
  template: string | null
}

const list = (values: readonly string[]) => values.join(", ") || "none"

const INSTALL: Record<RunSummary["status"], string> = {
  pending: "starting",
  running: "running in the background",
  succeeded: "finished",
  failed: "ended with errors",
  cancelled: "cancelled",
}

/** The facts the setup prompt shows the model on every turn (`{{STATE}}`). */
export function describeState(f: SetupFacts) {
  const o = f.onboarding
  const picked = [...o.selection.skills, ...o.selection.mcps, ...o.selection.clis]
  const missing = picked.filter((id) => !f.installed.has(id))
  return [
    `- Owner: ${f.owner}. Language: ${localeOf(o).language}. Timezone: ${localeOf(o).timezone}.`,
    `- You already greeted the owner with: "${f.greeting}"`,
    `- Completed: ${list(o.completed)}. Skipped: ${list(o.skipped)}.`,
    `- Roles: ${list(o.roles)}. Their work, in their words: ${o.about || "not known yet"}`,
    `- Selected tools: ${list(picked)}.`,
    `- Installed: ${picked.length - missing.length} of ${picked.length}. Not installed: ${list(missing)}.`,
    `- Install: ${f.run ? INSTALL[f.run.status] : "not started"}.`,
    `- Waiting for a sign-in or key: ${list(f.needsSignIn.map((i) => `${i.name} (${i.id})`))}.`,
    `- Signed in to: ${list(f.signedIn)}. Repositories on the box: ${list(f.repos.slice(0, 20))}.`,
    `- First task: ${o.firstTask || "none yet"}`,
    ...(f.template
      ? [
          `- The box was ordered for "${f.template}": roles, tools and first task are in place. Do not ask what the owner works on; adjust them to what the owner adds.`,
        ]
      : []),
  ].join("\n")
}
