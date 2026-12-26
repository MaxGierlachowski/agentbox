const HEADING = "# How the owner wants you to work"

/** Where the lines under the heading start and end; null without the heading. */
function section(lines: string[]) {
  const start = lines.indexOf(HEADING) + 1
  if (!start) return null
  const next = lines.findIndex((l, i) => i >= start && /^(# |<!--)/.test(l))
  return { start, end: next < 0 ? lines.length : next }
}

/** The owner's rules for Ace: the list under one heading of its instructions. */
export function rulesIn(markdown: string) {
  const lines = markdown.split("\n")
  const at = section(lines)
  if (!at) return []
  return lines
    .slice(at.start, at.end)
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim())
}

/** The instructions with exactly these rules; all other text stays as it is. */
export function withRules(markdown: string, rules: string[]) {
  const lines = markdown.split("\n")
  const list = rules.map((r) => `- ${r}`)
  const at = section(lines)
  if (!at)
    return list.length ? `${markdown.trimEnd()}\n\n${HEADING}\n${list.join("\n")}\n` : markdown
  const rest = lines.slice(at.start, at.end).filter((l) => !l.startsWith("- "))
  lines.splice(at.start, at.end - at.start, ...list, ...rest)
  return lines.join("\n")
}
