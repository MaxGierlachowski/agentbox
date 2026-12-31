import type { ActivityEntry, Procedure } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, desc, eq, lt } from "drizzle-orm"
import type { People } from "./people"

const { auditLog } = schema
const KEEP_MS = 180 * 24 * 60 * 60 * 1000

export type Actor = { kind: "ace" | "system" } | { kind: "person"; id: string }
export const SYSTEM: Actor = { kind: "system" }

const NAMES = { ace: "Ace", system: "Agentbox" }

/** What was changed on the box, by whom. Names only: never contents, values or secrets. */
export class ActivityLog {
  constructor(
    private readonly db: Db,
    private readonly people: People,
  ) {}

  record(by: Actor, action: string, target: string | null = null) {
    const now = new Date()
    this.db
      .insert(auditLog)
      .values({
        ...{ at: now.toISOString(), actor: by.kind, action },
        userId: by.kind === "person" ? by.id : null,
        target: target?.slice(0, 200) ?? null,
      })
      .run()
    const oldest = new Date(now.getTime() - KEEP_MS).toISOString()
    this.db.delete(auditLog).where(lt(auditLog.at, oldest)).run()
  }

  /** Newest first. */
  list({ person, before, limit }: { person?: string; before?: string; limit: number }) {
    const rows = this.db
      .select()
      .from(auditLog)
      .where(
        and(
          person ? eq(auditLog.userId, person) : undefined,
          before ? lt(auditLog.id, Number(before)) : undefined,
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(limit + 1)
      .all()
    const names = new Map(this.people.all().map((p) => [p.id, this.people.nameOf(p)]))
    const entries = rows.slice(0, limit).map((row): ActivityEntry => {
      const { id, at, action, target, userId } = row
      const kind = row.actor === "ace" || row.actor === "system" ? row.actor : "person"
      const name = kind === "person" ? (names.get(userId ?? "") ?? "?") : NAMES[kind]
      return { id: String(id), at, action, target, by: { kind, id: userId, name } }
    })
    return { entries, next: rows.length > limit ? (entries.at(-1)?.id ?? null) : null }
  }
}

type Input = Record<string, unknown>
type Target = (input: Input, nameOf: (id: string) => string) => string | null

const nothing: Target = () => null
const field =
  (key: string): Target =>
  (input) =>
    typeof input[key] === "string" ? input[key] : null
const item =
  (key: string): Target =>
  (input, nameOf) =>
    nameOf(String(input[key]))
const items: Target = ({ add, remove }, nameOf) =>
  [add, remove]
    .flatMap((ids) => (Array.isArray(ids) ? ids : []))
    .map(nameOf)
    .join(", ") || null
const folder: Target = ({ path }) => String(path).split("/").at(-1) ?? null

/**
 * The changes people find in the activity, with what each one was done to. Left out: steps in between, questions,
 * and `members/*`, which the team records itself.
 */
export const RECORDED: Partial<Record<Procedure, Target>> = {
  "system/updateStart": field("version"),
  "system/updateAuto": ({ on }) => (on ? "on" : "off"),
  "auth/changePassword": nothing,
  "ai/accountLoginFinish": nothing,
  "ai/hermesLoginStart": nothing,
  "ai/accountRemove": field("slug"),
  "ai/accountSetDefault": field("slug"),
  "ai/setConnections": ({ enabled }) => (enabled ? "on" : "off"),
  "ai/setConnectionTrust": ({ name, trusted }) =>
    typeof name === "string" ? `${name}: ${trusted ? "on" : "off"}` : null,
  "ai/setApiKey": field("provider"),
  "ai/removeApiKey": field("provider"),
  "ai/setHermesModel": field("model"),
  "toolkit/apply": items,
  "toolkit/connect": item("id"),
  "toolkit/signOut": item("id"),
  "toolkit/setTargets": item("id"),
  "toolkit/addServer": field("name"),
  "writes/answer": ({ allow }) => (allow ? "allowed" : "refused"),
  "skills/saveTable": nothing,
  "workflows/start": field("name"),
  "workflows/stop": field("name"),
  "soul/save": nothing,
  "soul/regenerate": nothing,
  "soul/saveRules": nothing,
  "profiles/create": field("name"),
  "profiles/remove": field("slug"),
  "clis/authStart": field("cli"),
  "clis/setToken": field("cli"),
  "clis/signOut": field("cli"),
  "programs/signIn": item("id"),
  "programs/signOut": item("id"),
  "git/setIdentity": field("name"),
  "ssh/generate": nothing,
  "ssh/replace": nothing,
  "ssh/register": field("host"),
  "repos/clone": ({ repos }) => (Array.isArray(repos) ? repos.map(String).join(", ") : null),
  "repos/remove": folder,
  "browser/setLock": ({ locked }) => (locked ? "on" : "off"),
  "devices/pairStart": nothing,
  "devices/rename": field("name"),
  "signin/saveDoor": ({ domain }) => (domain ? String(domain) : "off"),
  "signin/makeKey": nothing,
  "signin/removeKey": nothing,
}
