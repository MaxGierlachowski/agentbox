// Markup of CompareTable, composed from the shadcn Table in one React tree (see CompareRow.tsx).
import {
  Table,
  TableBody,
  TableCaption,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { CompareRow, type CompareRowProps } from "./CompareRow"

export interface CompareGroup {
  label: string
  rows: CompareRowProps[]
}

export interface CompareTableViewProps {
  caption: string
  groups: CompareGroup[]
}

export function CompareTableView({ caption, groups }: CompareTableViewProps) {
  return (
    <Table className="ct">
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader className="cmph">
        <TableRow>
          <TableHead scope="col" className="h-f">
            What you get
          </TableHead>
          <TableHead scope="col" className="c-chat">
            Chat app
          </TableHead>
          <TableHead scope="col" className="c-diy">
            DIY agent server
          </TableHead>
          <TableHead scope="col" className="c-box bx">
            <span className="ct-orb" aria-hidden="true">
              <span />
            </span>
            Agentbox
          </TableHead>
        </TableRow>
      </TableHeader>
      {groups.map((g) => (
        <TableBody key={g.label} className="grp-body">
          <TableRow className="grp-row">
            <TableHead scope="rowgroup" colSpan={4} className="grp">
              {g.label}
            </TableHead>
          </TableRow>
          {g.rows.map((r) => (
            <CompareRow key={r.feature} {...r} />
          ))}
        </TableBody>
      ))}
    </Table>
  )
}

export default CompareTableView
