import {
  type Actor as ActorHeader,
  type CloudPerson,
  can,
  completeRights,
  type DirectoryEntry,
  FIXED_ROLES,
  type Invite,
  type InviteLink,
  isFixedRole,
  type JoinOffer,
  type Me,
  type MyChanges,
  mayGive,
  mayManage,
  type NewInvite,
  type PersonChanges,
  type PersonRef,
  type Right,
  type RoleDraft,
  type Team,
  type TeamPerson,
  type TeamRole,
} from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, desc, eq, isNull, ne } from "drizzle-orm"
import type { Auth, Caller } from "../auth/auth"
import type { DeviceService } from "../devices/service"
import type { Kv } from "../kv"
import { log } from "../log"
import type { ActivityLog, Actor } from "./activity"
import { SYSTEM } from "./activity"
import { irohIdOf, type JoinLink, JoinLinks, LinkRefused } from "./links"
import { inviteMail, type TeamMail } from "./mail"
import type { People, Person, PersonRow } from "./people"

const { devices, invites, roles, sessions, pairings, loginLinks } = schema
type InviteRow = typeof invites.$inferSelect

const INVITE_MS = 7 * 24 * 60 * 60 * 1000
const RESET_MS = 60 * 60 * 1000
const TEAM_NAME = "team.name"
const SYNCED_AT = "team.syncedAt"
/** The list goes to agentbox-ui in a header, and servers limit those. */
const PROJECTS_MAX_CHARS = 6000

/** What agentbox-ui is told: whose rights are new, whole (`gone`: they are out). */
export type TeamNews = { id: string; gone: boolean; actor: ActorHeader | null }[]

export interface TeamDeps {
  db: Db
  kv: Kv
  auth: Auth
  devices: DeviceService
  activity: ActivityLog
  mail: TeamMail
  /** For a browser in the same network; null when the box does not listen there. */
  lanUrl: string | null
  isGerman: () => boolean
  /**
   * Hosted box: its name, which tells an account's boxes apart until the team gets a name, where its team is
   * managed, and asking for it now (false: no answer).
   */
  cloud: { name: string; access: string; sync: () => Promise<boolean> } | null
  /** Ends what is still open for people whose rights changed. */
  live: {
    /** agentbox-ui drops their connections, the app connects again with the new rights. */
    people: (changed: TeamNews) => Promise<void>
    /** Somebody lost the box's browser: its streams end, everybody who may comes back by themselves. */
    browser: () => Promise<void>
  }
  /** A notice in the inbox of one person. */
  tell: (person: string, notice: { title: string; text: string }) => void
}

/** The team of the box (ADR 0025): who is in it, what they may do and how they get in. */
export class MembersService {
  private readonly people: People
  private readonly links: JoinLinks

  constructor(private readonly d: TeamDeps) {
    this.people = d.auth.people
    this.links = new JoinLinks(d.db)
  }

  // ---- changes that count at once -----------------------------------------------------------

  private inside() {
    const rows = this.people.present().filter((p) => !p.suspendedAt)
    return new Map(rows.map((row) => [row.id, this.people.person(row)]))
  }

  /** Every change of rights goes through here: it ends what is open for whoever is out or may do less. */
  private async change<T>(work: () => T): Promise<T> {
    const before = this.inside()
    const { result, changed, lostBrowser } = this.d.db.transaction(() => {
      const result = work()
      const after = this.inside()
      const changed: TeamNews = []
      let lostBrowser = false
      for (const [id, was] of before) {
        const is = after.get(id)
        if (!is) {
          this.endAccess(id)
          changed.push({ id, gone: true, actor: null })
        }
        if (can(was, "browser.use") && !(is && can(is, "browser.use"))) lostBrowser = true
      }
      for (const [id, is] of after)
        if (JSON.stringify(before.get(id)) !== JSON.stringify(is)) changed.push(news(is))
      this.endLinks(after)
      return { result, changed, lostBrowser }
    })
    await this.d.devices.sync()
    const { live } = this.d
    if (changed.length) void live.people(changed).catch((err) => warn(err, "agentbox-ui not told"))
    if (lostBrowser) void live.browser().catch((err) => warn(err, "browser streams not ended"))
    return result
  }

  /** Ends the open connections of somebody who lost a device; the others come back by themselves. */
  reconnect(id: string) {
    const person = this.inside().get(id)
    if (!person) return
    const told = this.d.live.people([news(person)])
    void told.catch((err) => warn(err, "agentbox-ui not told"))
  }

  /** Everybody, for agentbox-ui after a start. */
  news(): TeamNews {
    return [...this.inside().values()].map(news)
  }

  /** Devices of somebody suspended stay paired, but outside: see `DeviceService.allowedIds`. */
  private endAccess(id: string) {
    const { db } = this.d
    const isRemoved = !this.people.get(id)
    if (isRemoved)
      db.update(devices)
        .set({ revokedAt: new Date() })
        .where(and(eq(devices.userId, id), isNull(devices.revokedAt), ne(devices.kind, "edge")))
        .run()
    db.delete(sessions).where(eq(sessions.userId, id)).run()
    db.delete(loginLinks).where(eq(loginLinks.userId, id)).run()
    db.delete(pairings).where(eq(pairings.userId, id)).run()
    db.update(invites)
      .set({ closedAt: new Date() })
      .where(and(eq(invites.invitedBy, id), isNull(invites.closedAt)))
      .run()
    this.links.end({ createdBy: id }, "revoked")
    this.links.end({ target: id }, "revoked")
  }

  /** A link works only as long as whoever made it could still make it. */
  private endLinks(inside: Map<string, Person>) {
    const open = this.openInvites()
    for (const { id, kind, target, createdBy } of this.links.open()) {
      const by = inside.get(createdBy)
      if (kind === "box" && by && can(by, "boxes.connect")) continue
      const meant = kind === "invite" ? open.find((i) => i.id === target) : this.people.get(target)
      if (by && meant && this.mayLink(by, kind, meant)) continue
      this.links.end({ id }, "revoked")
    }
  }

  private mayLink(by: Person, kind: JoinLink["kind"], meant: InviteRow | PersonRow) {
    if (kind === "password") return mayManage(by, this.people.person(meant as PersonRow))
    const { role, projects } = meant
    return can(by, "members.manage") && mayGive(by, { rights: this.rightsOf(role), projects })
  }

  private record(who: Person, action: string, target: string | null) {
    this.d.activity.record({ kind: "person", id: who.id }, `members/${action}`, target)
  }

  // ---- reading ------------------------------------------------------------------------------

  private roleName(role: string) {
    return isFixedRole(role) ? null : (this.people.role(role)?.name ?? null)
  }

  private show(row: PersonRow): TeamPerson {
    const isOwner = row.role === "owner"
    return {
      ...this.people.person(row),
      email: row.email || null,
      username: row.username,
      roleName: this.roleName(row.role),
      adjusted: !isOwner && row.rights !== null,
      status: row.suspendedAt ? "suspended" : "active",
      source: row.authProvider === "cloud" ? "cloud" : "box",
      setHere: row.roleSetHere,
      hasPassword: row.passwordHash !== "",
      devices: this.d.devices.list(row.id).length,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }
  }

  /** `device`: the one that asks. */
  me(who: Person, device: string | null): Me {
    const {
      status: _s,
      setHere: _h,
      devices: _d,
      lastSeenAt: _l,
      createdAt: _c,
      ...me
    } = this.show(this.find(who.id))
    const asking = device && this.d.devices.get(device)
    return {
      ...{ ...me, team: this.team() },
      device: asking
        ? { id: asking.id, name: asking.name, confirmed: asking.confirmedAt !== null }
        : null,
    }
  }

  list() {
    return this.people.present().map((row) => this.show(row))
  }

  directory(): DirectoryEntry[] {
    return this.people.all().map((row) => {
      const { id, name, color } = this.people.person(row)
      return { id, name, color, gone: row.removedAt !== null }
    })
  }

  team(): Team {
    const { kv, cloud } = this.d
    return {
      name: kv.get<string>(TEAM_NAME) ?? cloud?.name ?? "Agentbox",
      people: this.people.active(),
      cloud: cloud && { access: cloud.access, syncedAt: kv.get<string>(SYNCED_AT) },
    }
  }

  saveTeam(who: Person, name: string) {
    this.d.kv.set(TEAM_NAME, name)
    this.record(who, "saveTeam", name)
    return this.team()
  }

  // ---- oneself ------------------------------------------------------------------------------

  async updateMe(who: Person, changes: MyChanges, device: string | null) {
    const row = this.find(who.id)
    const email = changes.email === undefined ? row.email : (changes.email ?? "")
    const username = changes.username === undefined ? row.username : changes.username
    if (row.authProvider === "cloud" && email !== row.email)
      throw new Error("Change this address in your Agentbox account.")
    if (email !== row.email && this.people.byLogin(email))
      throw new Error("Somebody else uses this address.")
    if (username && username !== row.username && this.people.byLogin(username))
      throw new Error("Somebody else uses this username.")
    if (changes.name !== undefined && this.people.isNameTaken(changes.name, row.id))
      throw new Error("Somebody else has this name. Add something to yours.")
    if (row.passwordHash && !email && !username)
      throw new Error("Keep a mail address or a username to sign in with.")
    await this.change(() =>
      this.people.set(row.id, {
        ...{ email, username, color: changes.color ?? row.color, name: changes.name ?? row.name },
        nameSetHere: row.nameSetHere || changes.name !== undefined,
      }),
    )
    return this.me(who, device)
  }

  /** Every other session ends, with `signOutDevices` every other device, too. */
  async setPassword(
    who: Person,
    given: { current?: string; next: string; signOutDevices?: boolean },
    { session, device }: Pick<Caller, "session" | "device">,
  ) {
    const { current, next, signOutDevices } = given
    const row = this.find(who.id)
    if (row.passwordHash && !(await this.d.auth.checkPassword(row, current ?? "")))
      throw new Error("The current password is wrong")
    if (!row.email && !row.username) throw new Error("Choose a mail address or a username first.")
    await this.d.auth.setPassword(row.id, next, session)
    if (signOutDevices) {
      const { devices } = this.d
      for (const { id } of devices.list(row.id)) if (id !== device) await devices.revoke(id)
      this.reconnect(row.id)
    }
    this.record(who, "setPassword", null)
    return this.me(who, device)
  }

  // ---- others -------------------------------------------------------------------------------

  private find(id: string) {
    const row = this.people.get(id)
    if (!row) throw new Error("This person is not in the team.")
    return row
  }

  /** Somebody `who` may change. */
  managed(who: Person, id: string) {
    const row = this.find(id)
    if (!mayManage(who, this.people.person(row))) throw new Error("You cannot change this person.")
    return row
  }

  private rightsOf(role: string): Right[] {
    const rights = this.people.rightsOf(role)
    if (!rights) throw new Error("This role does not exist.")
    return rights
  }

  private checkGiving(
    who: Person,
    given: { role: string; rights: readonly Right[]; projects: string[] | null },
  ) {
    if (given.role === "owner" || !mayGive(who, given))
      throw new Error("You cannot give rights or projects that you do not have.")
    if (JSON.stringify(given.projects).length > PROJECTS_MAX_CHARS)
      throw new Error("These are too many projects. Choose fewer, or all.")
  }

  async update(who: Person, changes: PersonChanges) {
    const { id, asInCloud } = changes
    const row = this.managed(who, id)
    if (asInCloud) {
      if (row.authProvider !== "cloud")
        throw new Error("This person does not come from the Cloud team.")
      // The next list from the Cloud says which role that is. Until then the smaller one.
      await this.change(() => {
        this.checkGiving(who, {
          role: "member",
          rights: FIXED_ROLES.member,
          projects: row.projects,
        })
        this.people.set(id, { role: "member", rights: null, roleSetHere: false })
      })
      await this.d.cloud?.sync()
    } else {
      const role = changes.role ?? row.role
      const kept = changes.role ? null : row.rights
      const own = changes.rights === undefined ? kept : changes.rights
      const rights = own && completeRights(own as Right[])
      const projects = changes.projects === undefined ? row.projects : changes.projects
      this.checkGiving(who, { role, rights: rights ?? this.rightsOf(role), projects })
      const isRole = changes.role !== undefined || changes.rights !== undefined
      const roleSetHere = row.roleSetHere || (row.authProvider === "cloud" && isRole)
      await this.change(() => this.people.set(id, { role, rights, projects, roleSetHere }))
    }
    this.record(who, "update", this.people.nameOf(row))
    return this.show(this.find(id))
  }

  async suspend(who: Person, id: string, suspended: boolean) {
    const row = this.managed(who, id)
    await this.change(() => this.people.set(id, { suspendedAt: suspended ? new Date() : null }))
    this.record(who, suspended ? "suspend" : "unsuspend", this.people.nameOf(row))
    return this.show(this.find(id))
  }

  async remove(who: Person, id: string) {
    const row = this.managed(who, id)
    if (row.authProvider === "cloud")
      throw new Error("Remove this person in the team of Agentbox Cloud.")
    const name = this.people.nameOf(row)
    await this.change(() => this.people.set(id, { removedAt: new Date(), passwordHash: "" }))
    this.record(who, "remove", name)
  }

  async transfer(who: Person, id: string) {
    if (this.d.cloud) throw new Error("On this box the owner of the Cloud team is the owner.")
    const row = this.people.inside(id)
    if (!row || id === who.id) throw new Error("Choose somebody else.")
    await this.change(() => {
      this.people.set(who.id, { role: "admin", rights: null })
      this.people.set(id, { role: "owner", rights: null, projects: null })
    })
    this.record(who, "transfer", this.people.nameOf(row))
  }

  // ---- roles --------------------------------------------------------------------------------

  private openInvites() {
    return this.d.db
      .select()
      .from(invites)
      .where(isNull(invites.closedAt))
      .orderBy(desc(invites.createdAt))
      .all()
  }

  private showRole(id: string): TeamRole {
    const uses = [...this.people.present(), ...this.openInvites()].filter((p) => p.role === id)
    const name = this.roleName(id)
    return { id, name, fixed: isFixedRole(id), rights: this.rightsOf(id), used: uses.length }
  }

  roles() {
    const ids = [...Object.keys(FIXED_ROLES), ...this.people.roles().map((r) => r.id)]
    return ids.map((id) => this.showRole(id))
  }

  /** A role `who` may change: an own one, not theirs, and nobody has it who may do more than they. */
  private managedRole(who: Person, id: string) {
    const role = this.people.role(id)
    if (!role) throw new Error("Only your own roles can be changed, not the fixed ones.")
    if (id === who.role) throw new Error("You cannot change your own role.")
    if (!mayGive(who, { rights: this.rightsOf(id), projects: who.projects }))
      throw new Error("You cannot change a role that may do more than you.")
    for (const row of this.people.present())
      if (row.role === id && !mayManage(who, this.people.person(row)))
        throw new Error("Somebody with this role may do more than you.")
    for (const { role: invited, projects } of this.openInvites())
      if (invited === id && !mayGive(who, { rights: [], projects }))
        throw new Error("Somebody with projects you do not see is invited with this role.")
    return role
  }

  async saveRole(who: Person, { id, name, rights: given }: RoleDraft) {
    const rights = completeRights(given as Right[])
    if (id) this.managedRole(who, id)
    this.checkGiving(who, { role: "", rights, projects: who.projects })
    const role = id ?? `role_${crypto.randomUUID()}`
    const { db } = this.d
    await this.change(() =>
      db
        .insert(roles)
        .values({ id: role, name, rights, createdAt: new Date() })
        .onConflictDoUpdate({ target: roles.id, set: { name, rights } })
        .run(),
    )
    this.record(who, "saveRole", name)
    return this.showRole(role)
  }

  async removeRole(who: Person, id: string, instead?: string) {
    const { name } = this.managedRole(who, id)
    const users = this.people.present().filter((p) => p.role === id)
    const invited = this.openInvites().filter((i) => i.role === id)
    if ((users.length || invited.length) && (!instead || instead === id))
      throw new Error("Somebody still has this role. Choose another one for them.")
    if (instead)
      this.checkGiving(who, {
        ...{ role: instead, rights: this.rightsOf(instead), projects: who.projects },
      })
    const { db } = this.d
    await this.change(() => {
      if (instead) {
        for (const { id: user } of users) this.people.set(user, { role: instead })
        db.update(invites).set({ role: instead }).where(eq(invites.role, id)).run()
      }
      db.delete(roles).where(eq(roles.id, id)).run()
    })
    this.record(who, "removeRole", name)
  }

  // ---- invitations --------------------------------------------------------------------------

  private showInvite(row: InviteRow): Invite {
    const { id, name, email, role, projects, createdAt, expiresAt } = row
    const by = this.people.get(row.invitedBy)
    return {
      ...{ id, name, email, role, projects, roleName: this.roleName(role) },
      invitedBy: by ? this.people.nameOf(by) : "?",
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      expired: expiresAt <= new Date(),
    }
  }

  private findInvite(id: string) {
    const row = this.openInvites().find((i) => i.id === id)
    if (!row) throw new Error("This invitation does not exist.")
    return row
  }

  invites() {
    return this.openInvites().map((row) => this.showInvite(row))
  }

  private async link(given: Parameters<JoinLinks["create"]>[0], page: string) {
    // First, so that no link is left behind when the gateway is not there.
    await this.d.devices.appLink({})
    const { code, key } = this.links.create(given)
    const { link } = await this.d.devices.appLink({ invite: code, key })
    await this.d.devices.sync()
    const { lanUrl } = this.d
    return { link, lanLink: lanUrl && `${lanUrl}${page}${code}` }
  }

  private inviteLink(row: InviteRow, who: Person) {
    const { id: target, expiresAt } = row
    return this.link({ kind: "invite", target, createdBy: who.id, expiresAt }, "/join/#invite=")
  }

  async invite(who: Person, { name, email, role, projects }: NewInvite): Promise<InviteLink> {
    this.checkGiving(who, { role, rights: this.rightsOf(role), projects })
    const now = Date.now()
    const row: InviteRow = {
      ...{ id: crypto.randomUUID(), name, email: email?.toLowerCase() ?? null, role, projects },
      ...{ invitedBy: who.id, createdAt: new Date(now), closedAt: null },
      expiresAt: new Date(now + INVITE_MS),
    }
    const links = await this.inviteLink(row, who)
    this.d.db.insert(invites).values(row).run()
    this.record(who, "invite", name)
    return { invite: this.showInvite(row), ...links }
  }

  async inviteRenew(who: Person, id: string): Promise<InviteLink> {
    const old = this.findInvite(id)
    this.checkGiving(who, { ...old, rights: this.rightsOf(old.role) })
    const row = { ...old, invitedBy: who.id, expiresAt: new Date(Date.now() + INVITE_MS) }
    const links = await this.inviteLink(row, who)
    this.d.db.update(invites).set(row).where(eq(invites.id, id)).run()
    this.record(who, "inviteRenew", row.name)
    return { invite: this.showInvite(row), ...links }
  }

  async inviteRevoke(who: Person, id: string) {
    const { name } = this.findInvite(id)
    this.d.db.update(invites).set({ closedAt: new Date() }).where(eq(invites.id, id)).run()
    this.links.end({ target: id }, "revoked")
    await this.d.devices.sync()
    this.record(who, "inviteRevoke", name)
  }

  /** Of the given link only code and key count, so nobody can send a foreign address with the box's mail. */
  async inviteSend(who: Person, id: string, given: string) {
    const { name, email } = this.findInvite(id)
    if (!email) throw new Error("This invitation has no mail address.")
    const params = new URLSearchParams(given.split("#")[1])
    const code = params.get("invite") ?? ""
    const key = params.get("key") ?? ""
    const { target, irohId } = this.links.find(code)
    if (target !== id || irohIdOf(key) !== irohId)
      throw new Error("This link does not belong to the invitation.")
    const { link } = await this.d.devices.appLink({ invite: code, key })
    const mail = inviteMail({ team: this.team().name, name, by: who.name, link }, this.d.isGerman())
    await this.d.mail.send({ to: email, ...mail })
    this.record(who, "inviteSend", name)
  }

  async resetLink(who: Person, id: string) {
    const row = this.managed(who, id)
    if (!row.email && !row.username)
      throw new Error("This person has no mail address or username to sign in with.")
    const expiresAt = new Date(Date.now() + RESET_MS)
    const given = { kind: "password" as const, target: id, createdBy: who.id, expiresAt }
    const links = await this.link(given, "/reset/#code=")
    this.record(who, "resetLink", this.people.nameOf(row))
    return { ...links, expiresAt: expiresAt.toISOString() }
  }

  // ---- joining ------------------------------------------------------------------------------

  /** What a link is for. Throws `LinkRefused` for one that does not work. */
  look(code: string): JoinOffer {
    const { target, createdBy, expiresAt, ...link } = this.links.find(code)
    const kind = link.kind === "invite" ? "invite" : "password"
    const meant = kind === "invite" ? this.findInvite(target) : this.find(target)
    const by = this.people.get(createdBy)
    return {
      ...{ kind, team: this.team().name, name: meant.name, email: meant.email || null },
      invitedBy: by && this.people.nameOf(by),
      expiresAt: expiresAt.toISOString(),
    }
  }

  /** Makes the person of an invitation, once. */
  async join(given: {
    code: string
    name: string
    login: string
    password: string
    device?: Parameters<DeviceService["add"]>[1]
  }): Promise<PersonRef> {
    const { code, name, login, password, device } = given
    this.links.find(code)
    const passwordHash = await this.d.auth.hashPassword(password)
    const row = await this.change(() => {
      // Again: another device may have been faster.
      const link = this.links.find(code)
      if (link.kind !== "invite") throw new LinkRefused("unknown")
      const invite = this.findInvite(link.target)
      if (this.people.byLogin(login)) throw new LoginTaken()
      if (device) this.d.devices.checkFree(null, device.irohId)
      const isMail = login.includes("@")
      const email = isMail ? login : (invite.email ?? "")
      this.links.end({ id: link.id }, "used")
      this.d.db.update(invites).set({ closedAt: new Date() }).where(eq(invites.id, invite.id)).run()
      return this.people.add({
        ...{
          name: this.people.freeName(name),
          passwordHash,
          role: invite.role,
          projects: invite.projects,
        },
        email: this.people.byLogin(email) ? "" : email,
        username: isMail ? null : login,
      })
    })
    if (device) await this.d.devices.add(row.id, device)
    const by: Actor = { kind: "person", id: row.id }
    this.d.activity.record(by, "join/redeem")
    this.welcome(row, code)
    return { id: row.id, name: row.name }
  }

  private welcome({ name }: PersonRow, code: string) {
    const inviter = this.links.creator(code)
    if (!inviter) return
    const notice = this.d.isGerman()
      ? { title: `${name} ist dabei`, text: `${name} hat deine Einladung angenommen.` }
      : { title: `${name} joined`, text: `${name} accepted your invitation.` }
    this.d.tell(inviter, notice)
  }

  async newPassword(code: string, password: string) {
    const { kind, target, id } = this.links.find(code)
    if (kind !== "password" || !this.people.inside(target)) throw new LinkRefused("unknown")
    this.links.end({ id }, "used")
    await this.d.auth.setPassword(target, password)
    await this.d.devices.sync()
    this.d.activity.record({ kind: "person", id: target }, "join/password")
  }

  // ---- Agentbox Cloud -----------------------------------------------------------------------

  /** The complete list of everybody with access, as the control plane knew it at `asOf`. */
  async syncCloud(people: CloudPerson[], asOf: Date) {
    const names = () => new Map(this.people.present().map((p) => [p.id, this.people.nameOf(p)]))
    const before = names()
    await this.change(() => this.people.syncCloud(people, asOf))
    this.d.kv.set(SYNCED_AT, new Date().toISOString())
    const after = names()
    const { activity } = this.d
    for (const [id, name] of after)
      if (!before.has(id)) activity.record(SYSTEM, "cloud/added", name)
    for (const [id, name] of before)
      if (!after.has(id)) activity.record(SYSTEM, "cloud/removed", name)
  }

  /** For older control planes, which name only those who lost access. */
  async removeCloud(ids: string[]) {
    await this.change(() => {
      for (const id of ids) {
        const row = this.people.byCloudId(id)
        if (row && row.role !== "owner") this.people.set(row.id, { removedAt: new Date() })
      }
    })
  }

  /** Control-plane ids of the mirrored people, without the owner. */
  cloudIds() {
    return this.people
      .present()
      .filter((p) => p.authProvider === "cloud" && p.role !== "owner")
      .map((p) => p.externalId as string)
      .sort()
  }

  async sync() {
    const { cloud } = this.d
    if (cloud && !(await cloud.sync())) throw new Error("Agentbox Cloud does not answer right now.")
    return this.list()
  }
}

/** Somebody signs in with that address or username already. */
export class LoginTaken extends Error {
  constructor() {
    super("Somebody in the team signs in with this already.")
  }
}

const news = (person: Person) => ({
  id: person.id,
  gone: false,
  actor: { ...person, device: null },
})
const warn = (err: unknown, what: string) =>
  log.warn({ err: (err as Error).message.slice(0, 200) }, what)
