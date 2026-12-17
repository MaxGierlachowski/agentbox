// Doop component CompareRow: one feature compared across chat app, DIY server and Agentbox.
// A React component (build time only, never hydrated) so it can sit inside the shadcn Table:
// Astro wraps slotted markup in an extra element, which a <table> would push out.
import { TableCell, TableHead, TableRow } from "@/components/ui/table"

export type CompareMark = "yes" | "part" | "no"

export interface CompareRowProps {
  feature: string
  hint?: string
  chat?: CompareMark
  chatnote?: string
  diy?: CompareMark
  diynote?: string
  box?: CompareMark
  boxnote?: string
}

const SR: Record<CompareMark, string> = { yes: "Yes", part: "Partly", no: "No" }

function Cell({
  col,
  label,
  mark,
  note,
}: {
  col: string
  label: string
  mark: CompareMark
  note?: string
}) {
  return (
    <TableCell className={`cr-c c-${col}`} data-label={label} data-mark={mark}>
      <div className="cr-cw">
        <i aria-hidden="true" />
        <span>
          <span className="sr-only">{SR[mark]}: </span>
          {note}
        </span>
      </div>
    </TableCell>
  )
}

export function CompareRow({
  feature,
  hint,
  chat = "no",
  chatnote,
  diy = "part",
  diynote,
  box = "yes",
  boxnote,
}: CompareRowProps) {
  return (
    <TableRow className="cr">
      <TableHead scope="row" className="cr-f">
        <span>{feature}</span>
        {hint && <small>{hint}</small>}
      </TableHead>
      <Cell col="chat" label="Chat app" mark={chat} note={chatnote} />
      <Cell col="diy" label="DIY agent server" mark={diy} note={diynote} />
      <Cell col="box" label="Agentbox" mark={box} note={boxnote} />
    </TableRow>
  )
}

export default CompareRow
