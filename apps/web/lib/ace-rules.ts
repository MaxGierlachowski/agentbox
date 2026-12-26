/** Ways of working the owner can pick with a tap; each is one line in Ace's instructions. */
export const ACE_RULES = [
  { label: "Keep answers short", line: "- Keep answers short and get to the point." },
  { label: "Explain things simply", line: "- Explain technical things in plain words." },
  { label: "Show me a plan first", line: "- Show a short plan before you start bigger work." },
  {
    label: "Ask before changing anything",
    line: "- Ask before you change, send, publish or delete anything.",
  },
]

const HEADING = "# How the owner wants you to work"
const LINES = ACE_RULES.map((r) => r.line)

export function rulesIn(markdown: string) {
  const lines = markdown.split("\n")
  return LINES.filter((l) => lines.includes(l))
}

/** The instructions with exactly the picked rules; all other text stays as it is. */
export function withRules(markdown: string, picked: string[]) {
  const lines = markdown.split("\n").filter((l) => !LINES.includes(l))
  const at = lines.indexOf(HEADING)
  if (at >= 0) lines.splice(at + 1, 0, ...picked)
  else if (picked.length)
    return `${lines.join("\n").trimEnd()}\n\n${HEADING}\n${picked.join("\n")}\n`
  return lines.join("\n")
}
