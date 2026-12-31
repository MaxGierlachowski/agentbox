import {
  type CloudPerson,
  completeRights,
  FIXED_ROLES,
  isFixedRole,
  isRight,
  PERSON_COLORS,
  type PersonColor,
  type Right,
} from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, count, eq, isNull, or } from "drizzle-orm"
import { log } from "../log"

const { users, roles } = schema
export type PersonRow = typeof users.$inferSelect
type NewPerson = Pick<PersonRow, "name" | "role"> & Partial<typeof users.$inferInsert>

/** Somebody in the team, as every check needs them. */
export type Person = {
  id: string
  name: string
  color: PersonColor
  role: string
  rights: Right[]
  projects: string[] | null
}

/** `last seen` is written at most this often. */
const SEEN_EVERY_MS = 60_000

/** The people of the box in the database (ADR 0025). What somebody may change is decided by `MembersService`. */
export class People {
  /** What the owner told Ace, for hosted owners whose account has no name. */
  ownerName = () => ""

  constructor(private readonly db: Db) {}

  // ---- finding ------------------------------------------------------------------------------

  owner() {
    return this.db.select().from(users).where(eq(users.role, "owner")).get() ?? null
  }

  /** Also people who left. */
  all() {
    return this.db.select().from(users).orderBy(users.createdAt).all()
  }

  present() {
    return this.all().filter((p) => !p.removedAt)
  }

  /** How many can get in. With one, nothing shows who did something. */
  active() {
    const inside = and(isNull(users.removedAt), isNull(users.suspendedAt))
    return this.db.select({ n: count() }).from(users).where(inside).get()?.n ?? 0
  }

  get(id: string) {
    return (
      this.db
        .select()
        .from(users)
        .where(and(eq(users.id, id), isNull(users.removedAt)))
        .get() ?? null
    )
  }

  /** Whoever can get in right now; null for people who are suspended or left. */
  inside(id: string | null) {
    const row = id ? this.get(id) : null
    return row && !row.suspendedAt ? row : null
  }

  /** By mail address or username. */
  byLogin(login: string) {
    const name = login.trim().toLowerCase()
    if (!name) return null
    const same = or(eq(users.email, name), eq(users.username, name))
    return (
      this.db
        .select()
        .from(users)
        .where(and(same, isNull(users.removedAt)))
        .get() ?? null
    )
  }

  byCloudId(id: string) {
    return this.db.select().from(users).where(eq(users.externalId, id)).get() ?? null
  }

  // ---- what they may do ---------------------------------------------------------------------

  roles() {
    return this.db.select().from(roles).orderBy(roles.createdAt).all()
  }

  role(id: string) {
    return this.db.select().from(roles).where(eq(roles.id, id)).get() ?? null
  }

  /** Null for a role that does not exist. */
  rightsOf(role: string): Right[] | null {
    if (isFixedRole(role)) return [...FIXED_ROLES[role]]
    const own = this.role(role)
    return own && completeRights(own.rights.filter(isRight))
  }

  person(row: PersonRow): Person {
    const { id, role, projects } = row
    const isOwner = role === "owner"
    const rights = isOwner || !row.rights ? this.rightsOf(role) : row.rights.filter(isRight)
    return {
      ...{ id, role, name: this.nameOf(row), color: colorOf(row) },
      rights: completeRights(rights ?? []),
      projects: isOwner ? null : projects,
    }
  }

  nameOf(row: PersonRow) {
    const told = row.role === "owner" ? this.ownerName() : ""
    return row.name || told || row.username || row.email.split("@")[0] || "?"
  }

  /** Somebody else in the team, or Ace, is called that already. */
  isNameTaken(name: string, self?: string) {
    const others = this.present().filter((p) => p.id !== self)
    // A name of which nothing shows is nobody's to have.
    return ["", "Ace", ...others.map((p) => this.nameOf(p))].some((n) => looks(n) === looks(name))
  }

  /** "Max", or "Max 2" when there is one: cards and chats name people, so two never look the same. */
  freeName(name: string, self?: string) {
    let free = name
    for (let n = 2; name && this.isNameTaken(free, self); n++) free = `${name} ${n}`
    return free
  }

  // ---- changing -----------------------------------------------------------------------------

  add(given: NewPerson) {
    const row = {
      ...{ id: crypto.randomUUID(), email: "", passwordHash: "", createdAt: new Date() },
      color: this.freeColor(),
      ...given,
    }
    return this.db.insert(users).values(row).returning().get()
  }

  set(id: string, changes: Partial<PersonRow>) {
    this.db.update(users).set(changes).where(eq(users.id, id)).run()
  }

  seen(row: PersonRow) {
    const now = new Date()
    if (row.lastSeenAt && now.getTime() - row.lastSeenAt.getTime() < SEEN_EVERY_MS) return
    this.set(row.id, { lastSeenAt: now })
  }

  private freeColor(): PersonColor {
    const taken = this.present().map((p) => p.color)
    const uses = (color: string) => taken.filter((t) => t === color).length
    const [gray, ...colors] = PERSON_COLORS
    return colors.toSorted((a, b) => uses(a) - uses(b))[0] ?? gray
  }

  // ---- Agentbox Cloud -----------------------------------------------------------------------

  /** Two people never share an address: the one who is here keeps it. */
  private freeEmail(email: string | null, id?: string) {
    const wanted = email?.trim().toLowerCase() ?? ""
    const holder = this.byLogin(wanted)
    return holder && holder.id !== id ? "" : wanted
  }

  /**
   * Somebody the edge brought before a report did. An old edge session can hold an old role, so it changes
   * nobody who is here. `openedAt`: when they opened the box; whoever was removed after that stays out.
   */
  fromEdge(cloud: CloudPerson, openedAt: Date | null): PersonRow | null {
    const known = this.byCloudId(cloud.id)
    if (known && !known.removedAt) {
      if (openedAt && !(known.openedAt && known.openedAt >= openedAt))
        this.set(known.id, { openedAt })
      return known
    }
    if (known && !(openedAt && known.removedAt && openedAt > known.removedAt)) return null
    return this.takeFromCloud(cloud, openedAt)
  }

  private takeFromCloud(cloud: CloudPerson, openedAt: Date | null = null) {
    const known = this.byCloudId(cloud.id)
    const role = cloud.role === "admin" ? "admin" : "member"
    if (!known) {
      const from = { authProvider: "cloud" as const, externalId: cloud.id, openedAt }
      return this.add({
        ...from,
        name: this.freeName(cloud.name ?? ""),
        email: this.freeEmail(cloud.email),
        role,
      })
    }
    // Back in the team: a fresh start, but whoever was suspended here stays so.
    const changes = {
      ...{ role, rights: null, projects: null, roleSetHere: false, removedAt: null, openedAt },
      email: this.freeEmail(cloud.email, known.id),
      name: this.freeName((!known.nameSetHere && cloud.name) || known.name, known.id),
    }
    this.set(known.id, changes)
    return { ...known, ...changes }
  }

  /**
   * Makes the mirrored people equal to the list from the control plane: everybody with access, the owner
   * included. `asOf`: when the box asked; whoever opened the box after that is not in the list yet.
   */
  syncCloud(list: CloudPerson[], asOf: Date) {
    const owner = this.owner()
    const listed = list.find((p) => p.role === "owner")
    if (!owner?.externalId || listed?.id !== owner.externalId) {
      log.warn("the list from the control plane is not for this box's owner, ignored")
      return
    }
    for (const cloud of list) {
      const known = this.byCloudId(cloud.id)
      if (!known || known.removedAt) {
        this.takeFromCloud(cloud)
        continue
      }
      const isOwner = known.id === owner.id
      const changes: Partial<PersonRow> = { email: this.freeEmail(cloud.email, known.id) }
      if (isOwner && !changes.email) delete changes.email
      if (cloud.name && !known.nameSetHere)
        changes.name = isOwner ? cloud.name : this.freeName(cloud.name, known.id)
      if (!isOwner && !known.roleSetHere) {
        changes.role = cloud.role === "admin" ? "admin" : "member"
        changes.rights = null
      }
      this.set(known.id, changes)
    }
    const ids = new Set(list.map((p) => p.id))
    for (const row of this.present()) {
      if (row.authProvider !== "cloud" || row.id === owner.id || ids.has(row.externalId ?? ""))
        continue
      if (row.openedAt && row.openedAt > asOf) continue
      this.set(row.id, { removedAt: new Date() })
    }
  }
}

/** A name as people read it: without case, extra spaces and characters nobody sees. */
const looks = (name: string) =>
  name
    .normalize("NFKC")
    .replace(/(?!\s)[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()

const colorOf = ({ color }: PersonRow): PersonColor =>
  PERSON_COLORS.find((known) => known === color) ?? "gray"
