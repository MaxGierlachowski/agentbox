import {
  type Access,
  allows,
  type Holder,
  MISSING_RIGHT_TEXT,
  NOT_FOR_ACE,
  PROCEDURE_ACCESS,
  type Procedure,
} from "@workspace/contract"
import type { Caller } from "../auth/auth"
import type { People } from "./people"

/** They answer to POST, but change nothing. */
const ONLY_ASKS: readonly Procedure[] = [
  "catalog/suggest",
  "toolkit/check",
  "ai/probe",
  "ssh/check",
  "profiles/draft",
  "runs/events",
]

const FOR_ACE = {
  people: "Only people can do this, in the app.",
  unknown:
    "Several people use this Agentbox and it is not clear who asked for this. Somebody who may do it has to do it in the app.",
  missing:
    "Whoever asked for this is not allowed to do it. Say so, and do not look for another way.",
}

export type Demand = {
  /** Without it, reading is meant. */
  changes?: boolean
  /** It belongs to no project, so whoever sees chosen ones only is left out. */
  allProjects?: boolean
}

/** The one place that decides whether a request may do what it asks for (ADR 0025). */
export class Gate {
  constructor(
    private readonly people: People,
    /** Whose messages Ace and his coding agents work on right now; null when agentbox-ui does not say. */
    private readonly asking: () => Promise<string[] | null>,
  ) {}

  /** Why not; null when it is fine. A procedure without an entry is refused. */
  async procedure(caller: Caller, name: string, method: string | undefined) {
    const procedure = name as Procedure
    const access: Access = PROCEDURE_ACCESS[procedure] ?? "nobody"
    if (!caller.who && NOT_FOR_ACE.includes(procedure)) return FOR_ACE.people
    if (!caller.who && access === "nobody")
      return procedure in PROCEDURE_ACCESS ? null : FOR_ACE.people
    return this.refusal(caller, access, {
      changes: method !== "GET" && !ONLY_ASKS.includes(procedure),
    })
  }

  async refusal({ who }: Caller, access: Access, { changes, allProjects }: Demand = {}) {
    const may = (person: Holder) =>
      allows(person, access) && (!allProjects || person.projects === null)
    if (who) return may(who) ? null : MISSING_RIGHT_TEXT
    // Ace may do what everybody may for whom he works right now. With one person on the box that is the owner.
    if (this.people.active() <= 1) return null
    const ids = await this.asking()
    if (!ids?.length) return changes ? FOR_ACE.unknown : null
    const holders = ids.map((id) => this.people.inside(id))
    const all = holders.every((row) => row && may(this.people.person(row)))
    return all ? null : FOR_ACE.missing
  }
}
