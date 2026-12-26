import type { OnboardingState, PlannedStep, RoleId } from "@workspace/contract"

/** Work that has no use for code repositories. */
const NO_CODE = ["manager", "founder-ops", "support", "designer-marketer", "finance", "personal"]

export const worksWithCode = (roles: RoleId[]) =>
  !roles.length || roles.some((r) => !NO_CODE.includes(r))

const SAY = {
  English: {
    repos:
      "Where is your code? Sign in, and I set up the keys and bring your projects to this box, so we can carry on where you left off.",
    accounts:
      "Which services do you use every day? Connect them once, and I can read, look up and prepare things for you.",
    soul: "Last question: how do you want me to work? Tap what fits.",
  },
  German: {
    repos:
      "Wo liegt dein Code? Melde dich an, dann richte ich die Schlüssel ein und hole deine Projekte auf diese Box. So machen wir direkt da weiter, wo du aufgehört hast.",
    accounts:
      "Welche Dienste nutzt du jeden Tag? Einmal verbinden, dann kann ich für dich lesen, nachschlagen und vorbereiten.",
    soul: "Letzte Frage: Wie soll ich arbeiten? Tippe an, was passt.",
  },
}

/** The questions for this kind of work, for when Ace has not planned its own. */
export function defaultPlan(
  o: Pick<OnboardingState, "roles" | "completed" | "skipped" | "language">,
): PlannedStep[] {
  const say = SAY[o.language === "German" ? "German" : "English"]
  const other = !o.roles.length || o.roles.some((r) => NO_CODE.includes(r))
  const steps = [
    ...(worksWithCode(o.roles) ? (["repos"] as const) : []),
    ...(other ? (["accounts"] as const) : []),
    "soul" as const,
  ]
  return steps
    .filter((s) => !o.completed.includes(s) && !o.skipped.includes(s))
    .map((step) => ({ step, say: say[step] }))
}
