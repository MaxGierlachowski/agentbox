import { Fragment, type ReactNode } from "react"

/** `**bold**` and `code` inside one line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    const key = `${i}${part}`
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
      return <strong key={key}>{part.slice(2, -2)}</strong>
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return (
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {part.slice(1, -1)}
        </code>
      )
    return <Fragment key={key}>{part}</Fragment>
  })
}

const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/

/** The bit of Markdown chat replies use: paragraphs, lists, bold and inline code. */
export function ChatText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/)
  return (
    <div className="space-y-2 leading-relaxed">
      {blocks.map((block, i) => {
        const lines = block.split("\n")
        const key = `${i}${block.slice(0, 16)}`
        if (lines.every((l) => BULLET.test(l)))
          return (
            <ul key={key} className="list-disc space-y-1 pl-5">
              {lines.map((l, j) => (
                <li key={`${j}${l}`}>{inline(l.replace(BULLET, ""))}</li>
              ))}
            </ul>
          )
        return (
          <p key={key} className="whitespace-pre-wrap">
            {inline(block)}
          </p>
        )
      })}
    </div>
  )
}
