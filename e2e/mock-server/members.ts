import { ORPCError } from "@orpc/server"
import {
  type ActivityEntry,
  completeRights,
  type Device,
  type DirectoryEntry,
  FIXED_ROLES,
  type Invite,
  type InviteLink,
  isFixedRole,
  type Joined,
  type JoinOffer,
  JoinPassword,
  JoinRedeem,
  type JoinRefusal,
  type MailState,
  type Me,
  type MyChanges,
  mayGive,
  mayManage,
  type NewInvite,
  type PersonChanges,
  type PersonColor,
  type Right,
  type RoleDraft,
  SignInRedeem,
  type Team,
  type TeamPerson,
  type TeamRole,
} from "@workspace/contract"
import type { MockState } from "./state"

const DAY = 86_400_000
const at = (ms = 0) => new Date(Date.now() + ms).toISOString()
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`

export const OWNER_ID = "person_ada"
export const DEMO_INVITE = "demo-invite-for-tom"
export const DEMO_RESET = "demo-reset-for-jonas"

export interface MockPerson {
  id: string
  name: string
  email: string | null
  username: string | null
  color: PersonColor
  role: string
  /** Rights for this person alone. */
  own: Right[] | null
  projects: string[] | null
  status: "active" | "suspended" | "removed"
  source: "box" | "cloud"
  setHere: boolean
  /** Of the link to sign in elsewhere; made when it is first asked for. */
  signInCode: string | null
  /** Null: signs in with a paired device or through the Cloud only. */
  password: string | null
  lastSeenAt: string | null
  createdAt: string
}
export interface MockLink {
  code: string
  kind: "invite" | "password"
  /** The invitation, or the person who gets a new password. */
  for: string
  expiresAt: string
  ended: JoinRefusal["reason"] | null
}
type MockInvite = Omit<Invite, "roleName" | "expired">

export interface TeamState {
  name: string
  people: MockPerson[]
  roles: { id: string; name: string; rights: Right[] }[]
  invites: MockInvite[]
  links: MockLink[]
  activity: ActivityEntry[]
  mail: MailState | null
}

const person = (
  given: Pick<MockPerson, "id" | "name" | "email"> & Partial<MockPerson>,
): MockPerson => ({
  ...{ color: "blue", role: "member", own: null, projects: null, status: "active", source: "box" },
  ...{
    username: null,
    signInCode: null,
    setHere: false,
    password: null,
    lastSeenAt: null,
    createdAt: at(),
  },
  ...given,
})

const entry = (
  by: ActivityEntry["by"],
  action: string,
  target: string | null,
  when = at(),
): ActivityEntry => ({ id: id("act"), at: when, by, action, target })

type NewOwner = Pick<MockPerson, "name" | "email" | "password"> & Partial<MockPerson>

export const ownerOf = (state: MockState) => state.team.people.find((p) => p.role === "owner")

/** `full`: a box several people use, with one of everything the pages can show. */
export function createTeam(owner: NewOwner | null, full = false): TeamState {
  const people = owner ? [person({ id: OWNER_ID, ...owner, role: "owner", color: "violet" })] : []
  const team: TeamState = {
    ...{ name: "Agentbox", people, roles: [], invites: [], links: [], activity: [], mail: null },
  }
  if (!full) return team
  const long = { createdAt: at(-30 * DAY), password: "correct-horse-battery-staple" }
  people.push(
    person({
      ...{ id: "person_diana", name: "Diana Example", email: "diana@example.org", ...long },
      ...{ role: "admin", color: "teal", lastSeenAt: at(-60_000) },
    }),
    person({
      ...{ id: "person_jonas", name: "Jonas Example", email: "jonas@example.org", ...long },
      ...{ color: "amber", projects: ["default"], lastSeenAt: at(-DAY) },
    }),
    person({
      ...{
        id: "person_mia",
        name: "Mia Example",
        email: null,
        username: "mia",
        createdAt: long.createdAt,
      },
      ...{ role: "viewer", color: "pink" },
    }),
    person({
      ...{ id: "person_noah", name: "Noah Example", email: "noah@example.org", ...long },
      ...{ role: "role_support", color: "green", own: completeRights(["cards.write"]) },
      status: "suspended",
    }),
    person({
      ...{ id: "person_lea", name: "Lea Example", email: null, createdAt: long.createdAt },
      ...{ status: "removed", color: "orange" },
    }),
  )
  team.name = "Example Studio"
  team.roles = [
    {
      id: "role_support",
      name: "Support",
      rights: completeRights(["cards.create", "cards.write"]),
    },
  ]
  const expiresAt = at(6 * DAY)
  const invited = { projects: null, invitedBy: "Ada Example", createdAt: at(-DAY) }
  team.invites = [
    {
      ...{ id: "invite_tom", name: "Tom Example", email: "tom@example.org" },
      ...{ role: "member", ...invited, expiresAt },
    },
    {
      ...{ id: "invite_eva", name: "Eva Example", email: null, role: "viewer" },
      ...{ ...invited, createdAt: at(-9 * DAY), expiresAt: at(-2 * DAY) },
    },
  ]
  team.links = [
    { code: DEMO_INVITE, kind: "invite", for: "invite_tom", expiresAt, ended: null },
    ...(["expired", "used", "revoked", "renewed"] as const).map((ended) => ({
      ...{ code: `demo-invite-${ended}`, kind: "invite" as const, for: "invite_eva" },
      ...{ expiresAt: at(-DAY), ended },
    })),
    {
      code: DEMO_RESET,
      kind: "password",
      for: "person_jonas",
      expiresAt: at(DAY / 24),
      ended: null,
    },
  ]
  const by = (name: string, who: string) => ({ kind: "person" as const, id: who, name })
  team.activity = [
    entry(by("Ada Example", OWNER_ID), "members/invite", "Tom Example", at(-DAY)),
    entry({ kind: "ace", id: null, name: "Ace" }, "toolkit/apply", "Playwright", at(-2 * DAY)),
    entry(by("Diana Example", "person_diana"), "repos/clone", "example/website", at(-3 * DAY)),
    entry(
      { kind: "system", id: null, name: "Agentbox" },
      "system/updateStart",
      "0.1.0",
      at(-4 * DAY),
    ),
    entry(by("Lea Example", "person_lea"), "auth/login", null, at(-20 * DAY)),
  ]
  return team
}

const refuse = (message: string) => new ORPCError("BAD_REQUEST", { message })

/** The team as the box answers it, for whoever is signed in as `who`. */
export function membersOf(state: MockState, who: MockPerson) {
  const { team } = state
  const present = () => team.people.filter((p) => p.status !== "removed")
  const roleName = (role: string) => team.roles.find((r) => r.id === role)?.name ?? null
  const rightsOf = (role: string): readonly Right[] => {
    if (isFixedRole(role)) return FIXED_ROLES[role]
    const own = team.roles.find((r) => r.id === role)
    if (!own) throw refuse("This role does not exist.")
    return own.rights
  }
  const holder = (p: MockPerson) => ({ ...p, rights: completeRights(p.own ?? rightsOf(p.role)) })
  const me = holder(who)

  const show = (p: MockPerson): TeamPerson => {
    const { own, password, status, signInCode: _, ...rest } = holder(p)
    return {
      ...rest,
      roleName: roleName(p.role),
      adjusted: own !== null,
      status: status === "suspended" ? "suspended" : "active",
      hasPassword: password !== null,
      devices: state.devices.filter((d) => (d.person?.id ?? OWNER_ID) === p.id).length,
    }
  }
  const showInvite = (i: MockInvite): Invite => ({
    ...i,
    roleName: roleName(i.role),
    expired: i.expiresAt < at(),
  })
  const cloudAccess = "https://app.example.com/from-box?box=box_1&to=access"
  const showTeam = (): Team => ({
    name: team.name,
    people: present().filter((p) => p.status === "active").length,
    cloud: state.cloudOwner ? { access: cloudAccess, syncedAt: at(-60_000) } : null,
  })

  const log = (action: string, target: string | null) =>
    team.activity.unshift(entry({ kind: "person", id: who.id, name: who.name }, action, target))
  const find = (wanted: string) => {
    const found = present().find((p) => p.id === wanted)
    if (!found) throw refuse("This person is not in the team.")
    return found
  }
  const managed = (wanted: string) => {
    const found = find(wanted)
    if (!mayManage(me, holder(found))) throw refuse("You cannot change this person.")
    return found
  }
  const give = (role: string, rights: readonly Right[], projects: string[] | null) => {
    if (role === "owner" || !mayGive(me, { rights, projects }))
      throw refuse("You cannot give rights or projects that you do not have.")
  }
  const invite = (wanted: string) => {
    const found = team.invites.find((i) => i.id === wanted)
    if (!found) throw refuse("This invitation does not exist.")
    return found
  }
  const endLinks = (of: string, ended: JoinRefusal["reason"]) => {
    for (const link of team.links) if (link.for === of) link.ended ??= ended
  }
  const link = (kind: MockLink["kind"], of: string, expiresAt: string) => {
    const code = crypto.randomUUID().replaceAll("-", "")
    team.links.push({ code, kind, for: of, expiresAt, ended: null })
    return code
  }
  const inviteLink = (i: MockInvite): InviteLink => {
    const code = link("invite", i.id, i.expiresAt)
    return {
      invite: showInvite(i),
      link: appLink(`invite=${code}`),
      lanLink: `https://192.168.1.50:8443/join/#invite=${code}`,
    }
  }
  const usersOf = (role: string) => [
    ...present().filter((p) => p.role === role),
    ...team.invites.filter((i) => i.role === role),
  ]
  const showRole = (role: string): TeamRole => ({
    ...{ id: role, name: roleName(role), fixed: isFixedRole(role) },
    ...{ rights: completeRights(rightsOf(role)), used: usersOf(role).length },
  })

  return {
    me: (): Me => {
      const {
        status: _s,
        setHere: _h,
        devices: _d,
        lastSeenAt: _l,
        createdAt: _c,
        ...rest
      } = show(who)
      return { ...rest, team: showTeam() }
    },
    updateMe: (changes: MyChanges) => {
      const next = { ...who, ...changes }
      const others = present().filter((p) => p.id !== who.id)
      if (who.source === "cloud" && next.email !== who.email)
        throw refuse("Change this address in your Agentbox account.")
      if (next.email && others.some((p) => p.email === next.email))
        throw refuse("Somebody else uses this address.")
      if (next.username && others.some((p) => p.username === next.username))
        throw refuse("Somebody else uses this username.")
      if (who.password && !next.email && !next.username)
        throw refuse("Keep a mail address or a username to sign in with.")
      Object.assign(who, changes)
    },
    setPassword: (next: string, current?: string) => {
      if (who.password && who.password !== current) throw refuse("The current password is wrong")
      if (!who.email && !who.username) throw refuse("Choose a mail address or a username first.")
      who.password = next
    },
    signInLink: () => (who.password ? signInLink(who) : null),
    signInLinkRenew: () => {
      if (!who.password) throw refuse("Set a password first.")
      who.signInCode = null
      return signInLink(who)
    },
    directory: (): DirectoryEntry[] =>
      team.people.map(({ id, name, color, status }) => ({
        id,
        name,
        color,
        gone: status === "removed",
      })),
    list: () => present().map(show),
    update: ({ id: wanted, role, rights, projects, asInCloud }: PersonChanges) => {
      const p = managed(wanted)
      if (asInCloud) {
        if (p.source !== "cloud") throw refuse("This person does not come from the Cloud team.")
        Object.assign(p, { role: "member", own: null, setHere: false })
      } else {
        const next = {
          role: role ?? p.role,
          own: rights === undefined ? (role ? null : p.own) : rights && completeRights(rights),
          projects: projects === undefined ? p.projects : projects,
        }
        give(next.role, next.own ?? rightsOf(next.role), next.projects)
        Object.assign(p, next, { setHere: p.source === "cloud" })
      }
      log("members/update", p.name)
      return show(p)
    },
    suspend: (wanted: string, suspended: boolean) => {
      const p = managed(wanted)
      p.status = suspended ? "suspended" : "active"
      if (suspended) state.endSessions(p.id)
      log("members/suspend", p.name)
      return show(p)
    },
    remove: (wanted: string) => {
      const p = managed(wanted)
      if (p.source === "cloud") throw refuse("Remove this person in the team of Agentbox Cloud.")
      p.status = "removed"
      state.endSessions(p.id)
      state.devices = state.devices.filter((d) => d.person?.id !== p.id)
      log("members/remove", p.name)
    },
    resetLink: (wanted: string) => {
      const p = managed(wanted)
      endLinks(p.id, "renewed")
      const expiresAt = at(DAY / 24)
      const code = link("password", p.id, expiresAt)
      log("members/resetLink", p.name)
      return { link: `https://192.168.1.50:8443/reset/#code=${code}`, expiresAt }
    },
    transfer: (wanted: string) => {
      if (state.cloudOwner) throw refuse("On this box the owner of the Cloud team is the owner.")
      const p = find(wanted)
      if (p.id === who.id || p.status !== "active") throw refuse("Choose somebody else.")
      Object.assign(p, { role: "owner", own: null, projects: null })
      Object.assign(who, { role: "admin", own: null })
      log("members/transfer", p.name)
    },
    invites: () => team.invites.map(showInvite),
    invite: (input: NewInvite) => {
      give(input.role, rightsOf(input.role), input.projects)
      const made: MockInvite = {
        ...{ id: id("invite"), email: null, ...input, invitedBy: who.name },
        ...{ createdAt: at(), expiresAt: at(7 * DAY) },
      }
      team.invites.unshift(made)
      log("members/invite", made.name)
      return inviteLink(made)
    },
    inviteSend: (wanted: string, sent: string) => {
      const { id: of, email } = invite(wanted)
      if (!team.mail) throw refuse("Set up a mail server first.")
      if (!email) throw refuse("This invitation has no mail address.")
      const code = new URLSearchParams(sent.split("#")[1]).get("invite")
      if (!team.links.some((l) => l.code === code && l.for === of && !l.ended))
        throw refuse("This link does not work any more.")
    },
    inviteRenew: (wanted: string) => {
      const i = invite(wanted)
      give(i.role, rightsOf(i.role), i.projects)
      endLinks(i.id, "renewed")
      i.expiresAt = at(7 * DAY)
      log("members/inviteRenew", i.name)
      return inviteLink(i)
    },
    inviteRevoke: (wanted: string) => {
      const i = invite(wanted)
      endLinks(i.id, "revoked")
      team.invites = team.invites.filter((other) => other !== i)
      log("members/inviteRevoke", i.name)
    },
    /** Of somebody else. */
    devicesOf: (wanted: string) => {
      const p = managed(wanted)
      return state.devices.filter((d) => d.person?.id === p.id)
    },
    roles: () => [...Object.keys(FIXED_ROLES), ...team.roles.map((r) => r.id)].map(showRole),
    saveRole: ({ id: wanted, name, rights }: RoleDraft) => {
      const next = completeRights(rights)
      give("", next, me.projects)
      if (wanted && isFixedRole(wanted)) throw refuse("The fixed roles stay as they are.")
      if (wanted === who.role) throw refuse("You cannot change your own role.")
      if (wanted) give("", rightsOf(wanted), me.projects)
      const saved = team.roles.find((r) => r.id === wanted) ?? {
        id: id("role"),
        name,
        rights: next,
      }
      if (!wanted) team.roles.push(saved)
      Object.assign(saved, { name, rights: next })
      log("members/saveRole", name)
      return showRole(saved.id)
    },
    removeRole: (wanted: string, instead?: string) => {
      const name = roleName(wanted)
      if (name === null || wanted === who.role) throw refuse("This role cannot be deleted.")
      const users = usersOf(wanted)
      if (users.length && (!instead || instead === wanted))
        throw refuse("Somebody still has this role. Choose another one for them.")
      if (instead) give(instead, rightsOf(instead), me.projects)
      for (const user of users) user.role = instead as string
      team.roles = team.roles.filter((r) => r.id !== wanted)
      log("members/removeRole", name)
    },
    team: showTeam,
    saveTeam: (name: string) => {
      team.name = name
      log("members/saveTeam", name)
      return showTeam()
    },
    activity: (input: { person?: string; before?: string; limit: number }) => {
      const all = team.activity.filter((e) => !input.person || e.by.id === input.person)
      const from = input.before ? all.findIndex((e) => e.id === input.before) + 1 : 0
      const entries = all.slice(from, from + input.limit)
      const more = from + input.limit < all.length
      return { entries, next: more ? (entries.at(-1)?.id ?? null) : null }
    },
    mail: () => team.mail,
    saveMail: (server: (Omit<MailState, "passwordSet"> & { password?: string }) | null) => {
      const { password, ...rest } = server ?? {}
      const passwordSet =
        password !== undefined ? password !== "" : (team.mail?.passwordSet ?? false)
      team.mail = server && ({ ...rest, passwordSet } as MailState)
      log("members/saveMail", server?.host ?? null)
      return team.mail
    },
    testMail: () => {
      if (!team.mail) throw refuse("Set up a mail server first.")
    },
  }
}

const appLink = (what: string) => {
  const box = "8f3c1a9e27b44d0f9e6a5b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e"
  const app = "https://maxgierlachowski.github.io/agentbox-ui"
  return `${app}/#iroh=${box}&base=/hermes&${what}&key=${"0f".repeat(32)}`
}
const signInLink = (p: MockPerson) => {
  p.signInCode ??= crypto.randomUUID().replaceAll("-", "")
  return { link: appLink(`signin=${p.signInCode}`) }
}

const REFUSALS: Record<JoinRefusal["reason"], string> = {
  unknown: "This link does not exist. Check that you copied all of it.",
  expired: "This link has expired. Ask for a new one.",
  used: "This link was already used. Ask for a new one.",
  revoked: "This invitation was taken back.",
  renewed: "There is a newer link. Ask for it.",
  password: "Wrong password",
}

/** Whoever signs in with this mail address or username, unless they are out. */
export const personFor = (state: MockState, login: string) =>
  state.team.people.find(
    (p) => p.status !== "removed" && [p.email, p.username].includes(login.trim().toLowerCase()),
  )

export const addDevice = (
  state: MockState,
  { id: of, name }: MockPerson,
  device: Pick<Device, "irohId" | "name" | "kind">,
) =>
  state.devices.push({
    ...{ id: id("dev"), ...device, person: { id: of, name } },
    ...{ createdAt: at(), lastSeenAt: at() },
  })

const signedIn = ({ id, name }: MockPerson): Joined => ({ ok: true, person: { id, name } })

/** `/api/signin/redeem`: somebody's own link and their password on a new device. */
export function signIn(state: MockState, input: unknown): Answer {
  const parsed = SignInRedeem.safeParse(input)
  if (!parsed.success) return { status: 400, body: { error: "Check the form fields." } }
  const { signin, password, device } = parsed.data
  const who = state.team.people.find((p) => p.signInCode === signin && p.status === "active")
  if (!who) return refused("unknown")
  if (who.password !== password) return refused("password")
  addDevice(state, who, device)
  return { status: 200, body: signedIn(who) }
}

type Answer = { status: number; body: unknown; session?: string }

const refused = (reason: JoinRefusal["reason"]): Answer => ({
  status: { unknown: 404, password: 400 }[reason as string] ?? 410,
  body: { error: REFUSALS[reason], reason },
})

/** `/api/join/look|redeem|password`. `session`: the person who is signed in now. */
export function join(state: MockState, step: string, input: Record<string, unknown>): Answer {
  const { team } = state
  const link = team.links.find((l) => l.code === input.code)
  if (!link) return refused("unknown")
  if (link.ended) return refused(link.ended)
  if (link.expiresAt < at()) return refused("expired")
  const invite = team.invites.find((i) => i.id === link.for)
  const who = team.people.find((p) => p.id === link.for)

  if (step === "look") {
    const offer: JoinOffer = {
      ...{ kind: link.kind, team: team.name, expiresAt: link.expiresAt },
      ...{ name: (invite ?? who)?.name ?? "", email: (invite ?? who)?.email ?? null },
      invitedBy: invite?.invitedBy ?? null,
    }
    return { status: 200, body: offer }
  }

  const wrong: Answer = { status: 400, body: { error: "Check the form fields." } }
  if (step === "password") {
    const parsed = JoinPassword.safeParse(input)
    if (!parsed.success || !who) return wrong
    who.password = parsed.data.password
    link.ended = "used"
    state.endSessions(who.id)
    return { status: 200, body: { ok: true } }
  }
  const parsed = JoinRedeem.safeParse(input)
  if (!parsed.success || !invite) return wrong
  const given = parsed.data
  const login = "login" in given ? given.login : null
  if (login && personFor(state, login))
    return { status: 409, body: { error: "Somebody in the team signs in with this already." } }
  const joined = person({
    ...{ id: id("person"), name: given.name, role: invite.role },
    ...(login?.includes("@") ? { email: login } : { email: invite.email, username: login }),
    ...{ projects: invite.projects, lastSeenAt: at(), color: "green" },
    password: "password" in given ? given.password : null,
  })
  team.people.push(joined)
  team.invites = team.invites.filter((i) => i !== invite)
  link.ended = "used"
  if ("device" in given) addDevice(state, joined, given.device)
  team.activity.unshift(
    entry({ kind: "person", id: joined.id, name: joined.name }, "join/redeem", null),
  )
  const session = "password" in given ? joined.id : undefined
  return { status: 200, body: signedIn(joined), session }
}
