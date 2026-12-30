/**
 * Who may do what on a box: the rights, the four fixed roles and the rules both servers and the app check
 * with (ADR 0025). agentbox-ui holds a copy as shared/rights.ts, so this file imports nothing.
 */

/** In the order people see them. */
export const RIGHT_GROUPS = {
  tasks: [
    "cards.create",
    "cards.write",
    "cards.own",
    "cards.all",
    "approvals.answer",
    "projects.manage",
  ],
  view: ["board.view", "files.view", "usage.view", "activity.view"],
  ace: ["ace.manage", "automations.manage", "plugins.use"],
  connections: ["apps.manage", "code.manage", "ai.manage", "browser.use", "boxes.connect"],
  box: ["members.manage", "box.manage", "box.data"],
} as const

export type RightGroup = keyof typeof RIGHT_GROUPS
export type Right = (typeof RIGHT_GROUPS)[RightGroup][number]
export const RIGHTS: readonly Right[] = Object.values(RIGHT_GROUPS).flat()
export const isRight = (value: unknown): value is Right => RIGHTS.includes(value as Right)

/** Whoever may give Ace tasks reaches almost everything on the box through him: warn when turning one on. */
export const TRUST_RIGHTS: readonly Right[] = ["cards.create", "cards.write", "approvals.answer"]

export type FixedRole = "owner" | "admin" | "member" | "viewer"
const VIEWER: readonly Right[] = ["board.view", "files.view"]
export const FIXED_ROLES: Readonly<Record<FixedRole, readonly Right[]>> = {
  owner: RIGHTS,
  admin: RIGHTS.filter((right) => right !== "box.data"),
  member: [...VIEWER, "cards.create", "cards.write", "cards.own", "approvals.answer"],
  viewer: VIEWER,
}
export const isFixedRole = (role: string): role is FixedRole => Object.hasOwn(FIXED_ROLES, role)

const NEEDS: Partial<Record<Right, Right>> = {
  "files.view": "board.view",
  "cards.create": "board.view",
  "cards.write": "board.view",
  "cards.own": "board.view",
  "cards.all": "cards.own",
  "approvals.answer": "board.view",
  "projects.manage": "board.view",
}

/** The rights with everything they need, each once and in the order of `RIGHTS`. Servers save only this. */
export function completeRights(rights: readonly Right[]): Right[] {
  const all = new Set<Right>()
  for (const right of rights) for (let r: Right | undefined = right; r; r = NEEDS[r]) all.add(r)
  return RIGHTS.filter((right) => all.has(right))
}

/** Turns one right on or off, with those it needs or those that need it. */
export function switchRight(rights: readonly Right[], right: Right, on: boolean): Right[] {
  if (on) return completeRights([...rights, right])
  return completeRights(rights).filter((r) => !completeRights([r]).includes(right))
}

/** What the checks have to know about somebody. `projects`: null means all of them. */
export type Holder = { role: string; rights: readonly Right[]; projects: readonly string[] | null }

export const can = (who: Pick<Holder, "rights">, right: Right) => who.rights.includes(right)

/**
 * What a route asks for: one right, `any` or `all` of several, or
 * `everyone` who is in the team, `owner`, `nobody` (not for people, only for root on the box).
 */
export type Access =
  | Right
  | { any: readonly Right[] }
  | { all: readonly Right[] }
  | "everyone"
  | "owner"
  | "nobody"

export function allows(who: Pick<Holder, "role" | "rights">, access: Access): boolean {
  if (access === "everyone") return true
  if (access === "nobody") return false
  if (access === "owner") return who.role === "owner"
  if (typeof access === "string") return can(who, access)
  if ("any" in access) return access.any.some((right) => can(who, right))
  return access.all.every((right) => can(who, right))
}

/** A missing right is a 409 with this code. Never a 403: the apps sign the device out on that. */
export const MISSING_RIGHT = "missing_right"
export const MISSING_RIGHT_STATUS = 409
export const MISSING_RIGHT_TEXT = "You are not allowed to do this. Ask whoever manages the team."

// ---- cards ---------------------------------------------------------------------------------

/** The people of a card, by their id. Cards from before the team have neither. */
export type CardPeople = { createdBy?: string | null; assignee?: string | null }

type Person = Holder & { id: string }

/** "Own" cards: the ones a person created or is in charge of. */
export const isOwnCard = (id: string, card: CardPeople) =>
  card.createdBy === id || card.assignee === id

export const seesProject = (who: Pick<Holder, "projects">, project: string) =>
  who.projects === null || who.projects.includes(project)

/** Move, archive, stop, rename, label. */
export const mayChangeCard = (who: Person, card: CardPeople) =>
  can(who, "cards.all") || (can(who, "cards.own") && isOwnCard(who.id, card))

/** Without `cards.all` the right to answer counts for own cards only. */
export const mayAnswer = (who: Person, card: CardPeople) =>
  can(who, "approvals.answer") && (can(who, "cards.all") || isOwnCard(who.id, card))

/** Everybody with own cards may take one that nobody is in charge of. */
export const mayAssign = (who: Person, card: CardPeople, to: string | null) =>
  can(who, "cards.all") || (can(who, "cards.own") && !card.assignee && to === who.id)

// ---- giving rights -------------------------------------------------------------------------

/** Nobody gives rights or projects they do not have. */
export function mayGive(who: Holder, given: Pick<Holder, "rights" | "projects">): boolean {
  if (!given.rights.every((right) => can(who, right))) return false
  if (who.projects === null) return true
  return given.projects?.every((project) => seesProject(who, project)) ?? false
}

/** Nobody changes themselves, the owner, or somebody who may do more. */
export const mayManage = (who: Person, other: Person) =>
  can(who, "members.manage") && who.id !== other.id && other.role !== "owner" && mayGive(who, other)

// ---- who is asking -------------------------------------------------------------------------

export const PERSON_COLORS = [
  "gray",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
] as const
export type PersonColor = (typeof PERSON_COLORS)[number]

/** The person behind a request, as agentbox tells agentbox-ui in the header `ACTOR_HEADER`. */
export type Actor = {
  id: string
  name: string
  color: PersonColor
  role: string
  rights: Right[]
  projects: string[] | null
  /** The paired device it came from; null in a browser with a session. */
  device: string | null
}
export const ACTOR_HEADER = "x-agentbox-actor"

/** Header values are ASCII, names are not: base64url of JSON. */
export function encodeActor(actor: Actor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(actor))
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Null when it is missing or broken; nobody may be let in then. Rights this version does not know are left out. */
export function decodeActor(header: string | null | undefined): Actor | null {
  if (!header) return null
  try {
    const binary = atob(header.replace(/-/g, "+").replace(/_/g, "/"))
    const text = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
    const { id, name, color, role, rights, projects, device } = JSON.parse(text)
    const isText = (value: unknown) => typeof value === "string"
    if (!id || ![id, name, role].every(isText) || !Array.isArray(rights)) return null
    // Without a readable list it must not become "all projects".
    if (projects !== null && !(Array.isArray(projects) && projects.every(isText))) return null
    return {
      id,
      name,
      color: PERSON_COLORS.includes(color) ? color : "gray",
      role,
      rights: rights.filter(isRight),
      projects,
      device: isText(device) ? device : null,
    }
  } catch {
    return null
  }
}

/**
 * agentbox → agentbox-ui, `POST /api/internal/members` with the proxy secret: whose rights changed (their live
 * connections end and come back with the new ones) and who is out (`gone`: suspended or removed).
 */
export type MembersChanged = { people: { id: string; gone: boolean }[] }
