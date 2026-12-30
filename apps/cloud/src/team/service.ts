import {
  type BoxPerson,
  MAX_TEAM_MEMBERS,
  type Me,
  type MemberRole,
  type Team,
  type TeamAction,
  type TeamActivity,
  type TeamPeople,
} from "@workspace/cloud-contract"
import {
  auditLog,
  boxes,
  customers,
  sessions,
  teamInvites,
  teamMembers,
  users,
} from "@workspace/cloud-db"
import { and, asc, desc, eq, gt, isNull, or } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import type { CustomerRow, SessionInfo, UserRow } from "../auth/session"
import { listBoxes, mayUse, UserError } from "../boxes/service"
import type { BoxRow } from "../boxes/state"
import type { Ctx } from "../ctx"
import { newId } from "../lib/crypto"
import { normalizeEmail } from "../lib/disposable"
import { sendMailTo } from "../lib/mail"

type AuditRow = typeof auditLog.$inferSelect

const INVITE_TTL_MS = 14 * 24 * 60 * 60_000

/** Goes into emails to strangers, so a personal name follows the rules of `TeamName` too. */
const teamName = (customer: CustomerRow, owner: UserRow) =>
  customer.teamName ??
  `${
    owner.name
      .replace(/[/\\<>@:]/g, "")
      .trim()
      .slice(0, 35) || "My"
  } team`

/** An invitation counts only for an address the user proved to own. */
const invitesFor = (ctx: Ctx, user: UserRow) =>
  and(eq(teamInvites.email, user.email), gt(teamInvites.expiresAt, ctx.now()))

const membership = (customerId: string, userId: string) =>
  and(eq(teamMembers.customerId, customerId), eq(teamMembers.userId, userId))

/** The teams of a user and what they are invited to. */
export async function myTeams(
  ctx: Ctx,
  { user, customer }: SessionInfo,
): Promise<Pick<Me, "team" | "teams" | "invites">> {
  const own = await ctx.db.query.customers.findFirst({ where: eq(customers.userId, user.id) })
  if (!own) throw new Error("customer row missing")
  const joined = await ctx.db
    .select({ customer: customers, owner: users, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(customers, eq(customers.id, teamMembers.customerId))
    .innerJoin(users, eq(users.id, customers.userId))
    .where(eq(teamMembers.userId, user.id))
    .orderBy(asc(teamMembers.createdAt))
  const invites = user.emailVerified
    ? await ctx.db
        .select({ invite: teamInvites, customer: customers, owner: users })
        .from(teamInvites)
        .innerJoin(customers, eq(customers.id, teamInvites.customerId))
        .innerJoin(users, eq(users.id, customers.userId))
        .where(invitesFor(ctx, user))
        .orderBy(asc(teamInvites.createdAt))
    : []
  const ownTeam: Team = { id: own.id, name: teamName(own, user), role: "owner" }
  const teams = [
    ownTeam,
    ...joined.map((t) => ({
      id: t.customer.id,
      name: teamName(t.customer, t.owner),
      role: t.role,
    })),
  ]
  return {
    team: teams.find((t) => t.id === customer.id) ?? ownTeam,
    teams,
    invites: invites.map(({ invite, customer, owner }) => ({
      id: invite.id,
      team: teamName(customer, owner),
      invitedBy: owner.email,
      role: invite.role,
    })),
  }
}

const membersOf = (ctx: Ctx, customerId: string) =>
  ctx.db
    .select({ user: users, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(eq(teamMembers.customerId, customerId))
    .orderBy(asc(teamMembers.createdAt))

const openInvites = (ctx: Ctx, customerId: string) =>
  ctx.db
    .select()
    .from(teamInvites)
    .where(and(eq(teamInvites.customerId, customerId), gt(teamInvites.expiresAt, ctx.now())))
    .orderBy(asc(teamInvites.createdAt))

export async function people(ctx: Ctx, { user, customer, role }: SessionInfo): Promise<TeamPeople> {
  const owner = await ctx.db.query.users.findFirst({ where: eq(users.id, customer.userId) })
  if (!owner) throw new Error("owner row missing")
  const members = [{ user: owner, role: "owner" as const }, ...(await membersOf(ctx, customer.id))]
  const invites = role === "member" ? [] : await openInvites(ctx, customer.id)
  return {
    members: members.map((m) => ({
      userId: m.user.id,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      you: m.user.id === user.id,
    })),
    invites: invites.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      expiresAt: new Date(i.expiresAt).toISOString(),
    })),
  }
}

/** What happened lately, newest first; the same thing done several times in a row counts once. */
export async function activity(ctx: Ctx, customerId: string): Promise<TeamActivity[]> {
  const person = alias(users, "person")
  const rows = await ctx.db
    .select({ entry: auditLog, by: users, person, box: boxes.name })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .leftJoin(person, eq(person.id, auditLog.target))
    .leftJoin(boxes, eq(boxes.id, auditLog.target))
    .where(eq(auditLog.teamId, customerId))
    .orderBy(desc(auditLog.id))
    .limit(200)
  const same = (a: AuditRow, b?: AuditRow) =>
    a.userId === b?.userId && a.action === b.action && a.target === b.target
  const called = (u: UserRow | null) => (!u || u.deletedAt ? "Somebody" : u.name || u.email)
  return rows
    .filter((r, i) => !same(r.entry, rows[i - 1]?.entry))
    .slice(0, 50)
    .map(({ entry, by, person, box }) => ({
      id: entry.id,
      at: new Date(entry.at).toISOString(),
      by: called(by),
      action: entry.action as TeamAction,
      target: box ?? (entry.target ? called(person) : null),
      detail: entry.detail,
    }))
}

export async function invite(
  ctx: Ctx,
  { user, customer }: SessionInfo,
  input: { email: string; role: MemberRole },
) {
  const email = normalizeEmail(input.email)
  const owner = await ctx.db.query.users.findFirst({ where: eq(users.id, customer.userId) })
  if (!owner) throw new Error("owner row missing")
  const members = await membersOf(ctx, customer.id)
  if (email === owner.email || members.some((m) => m.user.email === email))
    throw new UserError("CONFLICT", "This person is already in the team.")
  const others = (await openInvites(ctx, customer.id)).filter((i) => i.email !== email)
  if (members.length + others.length >= MAX_TEAM_MEMBERS)
    throw new UserError(
      "PRECONDITION_FAILED",
      `A team can have up to ${MAX_TEAM_MEMBERS} people besides the owner.`,
    )
  const now = ctx.now()
  const values = { role: input.role, invitedBy: user.id, expiresAt: now + INVITE_TTL_MS }
  await ctx.db
    .insert(teamInvites)
    .values({ id: newId("inv"), customerId: customer.id, email, createdAt: now, ...values })
    .onConflictDoUpdate({ target: [teamInvites.customerId, teamInvites.email], set: values })
  await ctx.teamAudit(customer.id, "team.invited", user.id, undefined, input.role)
  const name = teamName(customer, owner)
  const emailed = await sendMailTo(ctx, email, `invite-${customer.id}-${now}`, {
    subject: `Join ${name} on Agentbox`,
    text: [
      `${user.email} invited you to the team "${name}" on Agentbox.`,
      `Sign in or sign up with this email address (${email}) to join.`,
    ],
    button: { label: "Join the team", url: `${ctx.cfg.appUrl}/team` },
    note: "The invitation is valid for 14 days. If you do not know the sender, ignore this email.",
  })
  return { emailed }
}

export async function revokeInvite(ctx: Ctx, customerId: string, id: string) {
  const res = await ctx.db
    .delete(teamInvites)
    .where(and(eq(teamInvites.id, id), eq(teamInvites.customerId, customerId)))
    .run()
  if (res.meta.changes === 0) throw new UserError("NOT_FOUND", "Invitation not found")
}

export async function setRole(
  ctx: Ctx,
  { user, customer }: SessionInfo,
  input: { userId: string; role: MemberRole },
) {
  const res = await ctx.db
    .update(teamMembers)
    .set({ role: input.role })
    .where(membership(customer.id, input.userId))
    .run()
  if (res.meta.changes === 0) throw new UserError("NOT_FOUND", "Person not found")
  if (input.role === "member") await endInvitesBy(ctx, customer.id, input.userId)
  await ctx.teamAudit(customer.id, "team.role", user.id, input.userId, input.role)
}

/** Without the rights of an admin, their open invitations end too: one could be their own way back. */
const endInvitesBy = (ctx: Ctx, customerId: string, userId: string) =>
  ctx.db
    .delete(teamInvites)
    .where(and(eq(teamInvites.customerId, customerId), eq(teamInvites.invitedBy, userId)))

/** Everybody may leave; removing others takes an admin. The owner is not in the table. */
export async function removeMember(
  ctx: Ctx,
  { user, customer, role }: SessionInfo,
  userId: string,
) {
  if (userId !== user.id && role === "member")
    throw new UserError("FORBIDDEN", "Ask an admin of the team to do this.")
  const res = await ctx.db.delete(teamMembers).where(membership(customer.id, userId)).run()
  if (res.meta.changes === 0) throw new UserError("NOT_FOUND", "Person not found")
  await endInvitesBy(ctx, customer.id, userId)
  await ctx.teamAudit(customer.id, "team.removed", user.id, userId)
}

/** Limits a box to some members of the team; null opens it to all of them again. */
export async function setBoxAccess(
  ctx: Ctx,
  { user, customer }: SessionInfo,
  boxId: string,
  userIds: string[] | null,
) {
  const team = await membersOf(ctx, customer.id)
  const access = userIds && team.map((m) => m.user.id).filter((id) => userIds.includes(id))
  await ctx.db
    .update(boxes)
    .set({ access: access && JSON.stringify(access) })
    .where(eq(boxes.id, boxId))
  await ctx.teamAudit(customer.id, "box.access", user.id, boxId, access ? "some" : "all")
}

const useTeam = (ctx: Ctx, sessionId: string, teamId: string) =>
  ctx.db.update(sessions).set({ teamId }).where(eq(sessions.id, sessionId))

export async function switchTeam(ctx: Ctx, session: SessionInfo, id: string) {
  const { teams } = await myTeams(ctx, session)
  if (!teams.some((t) => t.id === id)) throw new UserError("NOT_FOUND", "Team not found")
  await useTeam(ctx, session.id, id)
}

async function myInvite(ctx: Ctx, user: UserRow, id: string) {
  const row = user.emailVerified
    ? await ctx.db.query.teamInvites.findFirst({
        where: and(eq(teamInvites.id, id), invitesFor(ctx, user)),
      })
    : undefined
  if (!row) throw new UserError("NOT_FOUND", "This invitation is no longer valid.")
  return row
}

const endInvite = (ctx: Ctx, id: string) => ctx.db.delete(teamInvites).where(eq(teamInvites.id, id))

export async function acceptInvite(ctx: Ctx, { id: sessionId, user }: SessionInfo, id: string) {
  const { customerId, role } = await myInvite(ctx, user, id)
  await ctx.db.batch([
    ctx.db
      .insert(teamMembers)
      .values({ customerId, userId: user.id, role, createdAt: ctx.now() })
      .onConflictDoNothing(),
    endInvite(ctx, id),
  ])
  await useTeam(ctx, sessionId, customerId)
  await ctx.teamAudit(customerId, "team.joined", user.id, undefined, role)
}

export async function declineInvite(ctx: Ctx, user: UserRow, id: string) {
  await endInvite(ctx, (await myInvite(ctx, user, id)).id)
}

/** Whether somebody may open a box: its owner, or somebody of the team the box is open to. */
export async function mayOpen(ctx: Ctx, boxId: string, userId: string) {
  const [row] = await ctx.db
    .select({ ownerId: customers.userId, role: teamMembers.role, access: boxes.access })
    .from(boxes)
    .innerJoin(customers, eq(customers.id, boxes.customerId))
    .leftJoin(
      teamMembers,
      and(eq(teamMembers.customerId, customers.id), eq(teamMembers.userId, userId)),
    )
    .where(and(eq(boxes.id, boxId), isNull(boxes.deletedAt)))
    .limit(1)
  if (!row) return false
  return row.ownerId === userId || (row.role !== null && mayUse(row, row.role, userId))
}

/** Every box somebody may use, in all of their teams, their own first. */
export async function boxesOf(ctx: Ctx, user: UserRow) {
  const own = await ctx.db.query.customers.findFirst({ where: eq(customers.userId, user.id) })
  const joined = await ctx.db
    .select({ customer: customers, owner: users, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(customers, eq(customers.id, teamMembers.customerId))
    .innerJoin(users, eq(users.id, customers.userId))
    .where(eq(teamMembers.userId, user.id))
    .orderBy(asc(teamMembers.createdAt))
  const teams = [
    ...(own ? [{ customer: own, owner: user, role: "owner" as const }] : []),
    ...joined,
  ]
  const found = await Promise.all(
    teams.map(async ({ customer, owner, role }) =>
      (await listBoxes(ctx, customer.id))
        .filter((box) => box.desiredState !== "deleted" && box.state !== "requested")
        .filter((box) => mayUse(box, role, user.id))
        .map((box) => ({ box, customer, role, team: teamName(customer, owner) })),
    ),
  )
  return found.flat()
}

/** Everybody who may open a box, for the team on the box itself. Open invitations are not in it. */
export async function boxPeople(
  ctx: Ctx,
  box: Pick<BoxRow, "customerId" | "access">,
): Promise<BoxPerson[]> {
  const [owner] = await ctx.db
    .select({ user: users })
    .from(customers)
    .innerJoin(users, eq(users.id, customers.userId))
    .where(eq(customers.id, box.customerId))
  // Never an answer without the owner: the box takes the list as complete.
  if (!owner) throw new Error("owner row missing")
  const members = (await membersOf(ctx, box.customerId)).filter((m) =>
    mayUse(box, m.role, m.user.id),
  )
  return [{ user: owner.user, role: "owner" as const }, ...members].map(({ user, role }) => ({
    id: user.id,
    name: user.name || null,
    email: user.email,
    role,
  }))
}

/** Account deletion: the user leaves every team, and their own team ends. */
export async function deleteTeamsOf(ctx: Ctx, user: UserRow, customerId: string) {
  await ctx.db.batch([
    ctx.db
      .delete(teamMembers)
      .where(or(eq(teamMembers.userId, user.id), eq(teamMembers.customerId, customerId))),
    ctx.db
      .delete(teamInvites)
      .where(
        or(
          eq(teamInvites.customerId, customerId),
          eq(teamInvites.invitedBy, user.id),
          eq(teamInvites.email, user.email),
        ),
      ),
    ctx.db.update(customers).set({ teamName: null }).where(eq(customers.id, customerId)),
  ])
}
