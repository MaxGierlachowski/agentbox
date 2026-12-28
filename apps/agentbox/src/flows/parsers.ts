import type { FlowParser } from "./flows"

const lastMatch = (s: string, re: RegExp) => {
  let found: RegExpExecArray | null = null
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)
  for (let m = g.exec(s); m; m = g.exec(s)) found = m
  return found
}

/** `gh auth login --web …`: one-time code + github.com/login/device, then "Press Enter". */
export function ghParser(verify: FlowParser["verify"]): FlowParser {
  return {
    parse: (out) => ({
      code: lastMatch(out, /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1],
      url: lastMatch(out, /Press Enter to open (https:\/\/\S+) in your browser/)?.[1],
    }),
    autoAnswers: [{ match: /Press Enter to open/i, send: "\r" }],
    verify,
  }
}

/** `glab auth login --device …`: 8-character code (no dash on gitlab.com) + device URL, no prompt. */
export function glabParser(verify: FlowParser["verify"]): FlowParser {
  return {
    parse: (out) => ({
      code: lastMatch(out, /one-time code:\s*([A-Z0-9-]{6,})/)?.[1],
      url: lastMatch(out, /open this URL on any device to authorize:\s*(https:\/\/\S+)/)?.[1],
    }),
    verify,
  }
}

/** Both Claude logins end with a pasted code, and their own output repeats that code. */
export function explainClaude(out: string, pasted: boolean) {
  if (/timed? ?out|ENOTFOUND|ECONN|fetch failed|urlopen error|network/i.test(out))
    return "The box could not reach Claude. Try again in a minute."
  return pasted
    ? "That code didn't work. Codes work once and expire quickly."
    : "The sign in stopped before it finished."
}

/**
 * `claude auth login --claudeai`: prints an authorize URL; the page shows a code the user
 * pastes back ("Paste code here if prompted").
 */
export function claudeParser(verify: FlowParser["verify"]): FlowParser {
  return {
    parse: (out) => {
      const url = lastMatch(out, /If the browser didn't open, visit:\s*\n?(https:\/\/\S+)/)?.[1]
      return { url, needsPaste: Boolean(url) }
    },
    explain: explainClaude,
    verify,
  }
}

/** `hermes auth add anthropic --type oauth`: authorize URL, then an "Authorization code:" prompt. */
export const hermesClaudeParser: FlowParser = {
  parse: (out) => {
    const url = lastMatch(out, /(https:\/\/claude\.ai\/oauth\/authorize\?\S+)/)?.[1]
    return { url, needsPaste: Boolean(url) }
  },
  explain: explainClaude,
}

/** `claude mcp login <name> --no-browser`: prints the address and waits until the browser comes back to it. */
export const claudeMcpParser: FlowParser = {
  parse: (out) => ({ url: lastMatch(out, /Visit this URL to authorize:\s*(https?:\/\/\S+)/)?.[1] }),
  explain: () => "The sign in did not finish. Try again.",
}
