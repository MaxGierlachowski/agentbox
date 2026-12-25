import type { RoleId } from "@workspace/contract"
import type { Routine } from "../hermes/routines"

const PURPOSE = "# Your purpose\n"

/** The "Your purpose" section of Ace's instructions, with the owner's later changes. */
export function readPurpose(soul: string) {
  const start = soul.indexOf(PURPOSE)
  if (start < 0) return ""
  const rest = soul.slice(start + PURPOSE.length)
  const end = rest.search(/^(# |<!--)/m)
  return (end < 0 ? rest : rest.slice(0, end)).trim()
}

/**
 * Opens the panel's template editor filled with what this box does. The draft travels in the URL
 * fragment, which browsers never send: nothing leaves the box before the owner saves it there.
 */
export function templateLink(
  controlPlane: string,
  draft: {
    roles: RoleId[]
    instructions: string
    assistants: { name: string; purpose: string }[]
    routines: Routine[]
    firstTask: string
  },
) {
  const encoded = Buffer.from(JSON.stringify(draft)).toString("base64url")
  return `${controlPlane}/templates#draft=${encoded}`
}
