import {
  MAX_ASSISTANTS,
  REPEATS,
  type Routine,
  TEMPLATE_ROLES,
  type TemplateRole,
  type TemplateText,
} from "@workspace/cloud-contract/ready-templates"

/* Zod-free entry of the cloud contract, like `./plans`. */
export {
  MAX_ASSISTANTS,
  MAX_ROUTINES,
  READY_TEMPLATES,
  REPEATS,
  type Repeat,
  type Routine,
  TEMPLATE_ROLES,
  type TemplateRole,
  type TemplateText,
} from "@workspace/cloud-contract/ready-templates"

/** "Every Monday at 08:00" */
export const whenRoutine = ({ repeat, time }: Pick<Routine, "repeat" | "time">) =>
  `${REPEATS[repeat]} at ${time}`

/** What to send to Ace, so that a running box takes over a template (skill `agentbox-onboard`). */
export function messageForAce(t: TemplateText) {
  const roles = t.roles.map((id) => TEMPLATE_ROLES[id]).join(", ")
  return [
    `Set up this box with the template "${t.name}". Add the tools for these kinds of work and keep everything that is already here: ${roles}.`,
    t.instructions && `From now on, work like this:\n${t.instructions}`,
    t.assistants.length > 0 &&
      `Create these extra assistants:\n${t.assistants.map((a) => `- ${a.name}: ${a.purpose}`).join("\n")}`,
    t.routines.length > 0 &&
      `Do these on your own from now on:\n${t.routines.map((r) => `- ${r.name}, ${whenRoutine(r)} (${r.timezone}): ${r.prompt}`).join("\n")}`,
    t.firstTask && `Suggest this as the first task:\n${t.firstTask}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

const DRAFT_KEY = "template-draft"

/** Keeps the draft of the address in this tab, also while somebody signs in first. */
export function keepDraft() {
  if (!location.hash.startsWith("#draft=")) return
  sessionStorage.setItem(DRAFT_KEY, location.hash)
  history.replaceState(null, "", location.pathname)
}

export const keptDraft = () => readDraft(sessionStorage.getItem(DRAFT_KEY) ?? "")
export const dropDraft = () => sessionStorage.removeItem(DRAFT_KEY)

/** A box's "Save as a template" link: `#draft=<base64url JSON>`. Null without one or when broken. */
export function readDraft(hash: string): TemplateText | null {
  const encoded = hash.match(/^#draft=([\w-]+)$/)?.[1]
  if (!encoded) return null
  try {
    const bytes = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))
    const json = new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)))
    const { roles, instructions, assistants, firstTask } = JSON.parse(json)
    return {
      name: "",
      description: "",
      roles: (roles as TemplateRole[])
        .filter((id) => Object.hasOwn(TEMPLATE_ROLES, id))
        .slice(0, 3),
      instructions: String(instructions).slice(0, 2000),
      assistants: (assistants as TemplateText["assistants"])
        .slice(0, MAX_ASSISTANTS)
        .map((a) => ({ name: a.name.slice(0, 40), purpose: a.purpose.slice(0, 300) })),
      routines: [],
      firstTask: String(firstTask).slice(0, 500),
    }
  } catch {
    return null
  }
}
