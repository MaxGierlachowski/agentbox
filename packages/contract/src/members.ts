import { z } from "zod"
import { PERSON_COLORS, RIGHTS, type Right } from "./rights"

// The team of a box (ADR 0025). Rights and rules are in rights.ts.

export const RightId = z.enum(RIGHTS as [Right, ...Right[]])
const Color = z.enum(PERSON_COLORS)

/** Ids of agentbox-ui's projects (`default` is the one without a repository); null: all, also later ones. */
export const ProjectAccess = z.array(z.string().min(1).max(200)).max(200).nullable()

const PersonName = z.string().trim().min(1).max(60)
const Email = z.email().max(200)
/** For people without a mail address. No `@`, so it is never one. */
export const Username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/)
/** What people sign in with: their mail address or username. Both are unique on the box, in any case. */
export const SignInName = z.union([Email.toLowerCase(), Username])
const Password = z.string().min(12).max(1000)
/** The person a device belongs to. */
export const PersonRef = z.object({ id: z.string(), name: z.string() })
export type PersonRef = z.infer<typeof PersonRef>
/** A fixed role (`owner`, `admin`, `member`, `viewer`) or the id of an own one. */
const RoleRef = z.string().min(1).max(64)

export const TeamPerson = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  /** People can have a mail address, a username, both, or neither while they use paired devices only. */
  username: z.string().nullable(),
  color: Color,
  role: RoleRef,
  /** Name of an own role; null for the fixed ones, which every surface names in its own language. */
  roleName: z.string().nullable(),
  /** `rights` were changed for this person alone ("Member, adjusted"). */
  adjusted: z.boolean(),
  /** What counts, whatever it comes from. */
  rights: z.array(RightId),
  projects: ProjectAccess,
  status: z.enum(["active", "suspended"]),
  /** `cloud`: comes from the team of Agentbox Cloud and can only be removed there. */
  source: z.enum(["box", "cloud"]),
  /** Cloud people: role or rights were set on the box, so the Cloud no longer changes them. */
  setHere: z.boolean(),
  hasPassword: z.boolean(),
  devices: z.number().int(),
  lastSeenAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
})
export type TeamPerson = z.infer<typeof TeamPerson>

export const Team = z.object({
  name: z.string(),
  /** Everybody who can get in. With one, no surface shows who did something. */
  people: z.number().int(),
  /** Hosted box: where its team is managed; null when self hosted. */
  cloud: z.object({ access: z.string(), syncedAt: z.iso.datetime().nullable() }).nullable(),
})
export type Team = z.infer<typeof Team>

/** The person who asks, for the app's `can()`. */
export const Me = TeamPerson.pick({
  id: true,
  name: true,
  email: true,
  username: true,
  color: true,
  role: true,
  roleName: true,
  adjusted: true,
  rights: true,
  projects: true,
  source: true,
  hasPassword: true,
}).extend({
  team: Team,
  /**
   * The device that asks; null in a browser. `confirmed: false`: it is from before boxes had a team, so the app
   * asks once whether it belongs to this person (`devices/confirm`).
   */
  device: z.object({ id: z.string(), name: z.string(), confirmed: z.boolean() }).nullable(),
})
export type Me = z.infer<typeof Me>

/** Names for cards, messages and the log. `gone`: no longer in the team; stays for what they did. */
export const DirectoryEntry = z.object({
  id: z.string(),
  name: z.string(),
  color: Color,
  gone: z.boolean(),
})
export type DirectoryEntry = z.infer<typeof DirectoryEntry>

export const TeamRole = z.object({
  id: RoleRef,
  /** Null for the fixed ones. */
  name: z.string().nullable(),
  fixed: z.boolean(),
  rights: z.array(RightId),
  /** How many people and open invitations use it. */
  used: z.number().int(),
})
export type TeamRole = z.infer<typeof TeamRole>

export const Invite = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  role: RoleRef,
  roleName: z.string().nullable(),
  projects: ProjectAccess,
  /** Name of who invited. */
  invitedBy: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  expired: z.boolean(),
})
export type Invite = z.infer<typeof Invite>

/** The only answer that ever holds the links: the box keeps just a hash. */
export const InviteLink = z.object({
  invite: Invite,
  /** Opens the app or web app from anywhere, also as a QR code. */
  link: z.string(),
  /** For a browser in the same network; null when the box does not listen there. */
  lanLink: z.string().nullable(),
})
export type InviteLink = z.infer<typeof InviteLink>

export const ActivityEntry = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  /** `system`: the box itself, such as an automatic update or the sync with the Cloud. */
  by: z.object({
    kind: z.enum(["person", "ace", "system"]),
    id: z.string().nullable(),
    name: z.string(),
  }),
  /** The procedure (`toolkit/apply`), or `auth/login`, `join/redeem`, `data/download`, `data/restore`. */
  action: z.string(),
  /** What it was done to, as a name. Never contents, values or secrets. */
  target: z.string().nullable(),
})
export type ActivityEntry = z.infer<typeof ActivityEntry>

/** The owner's mail server for invitations. The password goes in only. */
export const MailServer = z.object({
  host: z.string().trim().min(1).max(253),
  /** 465 is TLS from the start, 587 STARTTLS. 25 is not offered. */
  port: z.union([z.literal(465), z.literal(587)]),
  user: z.string().max(200),
  from: Email,
})
export type MailServer = z.infer<typeof MailServer>
export const MailState = MailServer.extend({ passwordSet: z.boolean() })
export type MailState = z.infer<typeof MailState>

// ---- inputs --------------------------------------------------------------------------------

/** Whoever has a password keeps a mail address or a username. The address of Cloud people comes from there. */
export const MyChanges = z.object({
  name: PersonName.optional(),
  color: Color.optional(),
  email: Email.toLowerCase().nullable().optional(),
  username: Username.nullable().optional(),
})
export type MyChanges = z.infer<typeof MyChanges>
export const PersonChanges = z.object({
  id: z.string(),
  role: RoleRef.optional(),
  /** Only for this person; null: back to those of the role. A new `role` alone does that, too. */
  rights: z.array(RightId).nullable().optional(),
  projects: ProjectAccess.optional(),
  /** Cloud people: role and rights follow the Cloud team again. Not together with the others. */
  asInCloud: z.literal(true).optional(),
})
export type PersonChanges = z.infer<typeof PersonChanges>
export const NewInvite = z.object({
  name: PersonName,
  email: Email.optional(),
  role: RoleRef,
  projects: ProjectAccess,
})
export type NewInvite = z.infer<typeof NewInvite>
/** Without `id` a new one. */
export const RoleDraft = z.object({
  id: RoleRef.optional(),
  name: z.string().trim().min(1).max(40),
  rights: z.array(RightId),
})
export type RoleDraft = z.infer<typeof RoleDraft>

// ---- plain routes --------------------------------------------------------------------------
// Open without a sign in and rate limited, also below /hermes/ for the app. They never answer 401 or 403.

const Code = z.string().min(16).max(200)
/** The device names its own lasting iroh id. It connects with that from then on. */
export const NewDevice = z.object({
  irohId: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["phone", "laptop", "other"]),
})
export type NewDevice = z.infer<typeof NewDevice>

/** `POST /api/join/look`: what a link is for. Does not use it up. */
export const JoinLook = z.object({ code: Code })
export const JoinOffer = z.object({
  /** `password`: a link to set a new password, for `POST /api/join/password`. */
  kind: z.enum(["invite", "password"]),
  team: z.string(),
  /** Who is meant. */
  name: z.string(),
  email: z.string().nullable(),
  invitedBy: z.string().nullable(),
  expiresAt: z.iso.datetime(),
})
export type JoinOffer = z.infer<typeof JoinOffer>

/**
 * `POST /api/join/redeem`, once. Everybody chooses what they sign in with from then on. `device`: the one that came
 * with the one-time key of the link; without it a browser in the same network, which gets the session cookie.
 */
export const JoinRedeem = z.object({
  code: Code,
  name: PersonName,
  login: SignInName,
  password: Password,
  device: NewDevice.optional(),
})
export type JoinRedeem = z.infer<typeof JoinRedeem>

/** The answer to it, and to `POST /api/devices/pair/redeem`: who the device or browser is signed in as. */
export const Joined = z.object({
  ok: z.literal(true),
  person: PersonRef,
  /** Host to enter as server on other devices: the saved domain, on a hosted box its own. Null: there is none. */
  server: z.string().nullish(),
})
export type Joined = z.infer<typeof Joined>

/** `POST /api/join/password`, once. Ends the person's sessions. */
export const JoinPassword = z.object({ code: Code, password: Password })

/** Why a link does not work: 404 for `unknown`, else 410. */
export const JoinRefusal = z.object({
  error: z.string(),
  reason: z.enum(["unknown", "expired", "used", "revoked", "renewed"]),
})
export type JoinRefusal = z.infer<typeof JoinRefusal>

/** `POST /api/setup/claim`: makes the owner. Older pages send `email` instead of `login`. */
export const ClaimRequest = z
  .object({
    otp: z.string().min(3).max(200),
    name: z.string().trim().min(1).max(100),
    login: SignInName.optional(),
    email: Email.toLowerCase().optional(),
    password: Password,
    remember: z.boolean().optional(),
  })
  .refine((claim) => claim.login ?? claim.email, { path: ["login"], message: "login required" })
export type ClaimRequest = z.infer<typeof ClaimRequest>
/** `POST /api/auth/login`. The page always asks for both; without `login` (older pages) it is the owner. */
export const LoginRequest = z.object({
  login: z.string().trim().toLowerCase().max(200).optional(),
  password: z.string().min(1).max(1000),
  remember: z.boolean().optional(),
})
export type LoginRequest = z.infer<typeof LoginRequest>

/** Somebody with access to this box in the Cloud team. The report's answer holds all of them (part M3). */
export const CloudPerson = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  role: z.enum(["owner", "admin", "member"]),
})
export type CloudPerson = z.infer<typeof CloudPerson>
