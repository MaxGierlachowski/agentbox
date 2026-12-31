import { describe, expect, test } from "bun:test"
import {
  type Actor,
  allows,
  ClaimRequest,
  completeRights,
  contract,
  DoorDomain,
  decodeActor,
  encodeActor,
  FIXED_ROLES,
  type FixedRole,
  INVITE_KEY_PATHS,
  JoinRedeem,
  LoginRequest,
  mayAnswer,
  mayAssign,
  mayChangeCard,
  mayGive,
  mayManage,
  NOT_FOR_ACE,
  PROCEDURE_ACCESS,
  type Procedure,
  RIGHTS,
  type Right,
  SERVICE_KEY_PATHS,
  switchRight,
} from "./index"

const person = (id: string, role: FixedRole, projects: string[] | null = null) => ({
  id,
  role,
  rights: FIXED_ROLES[role],
  projects,
})
const owner = person("max", "owner")
const admin = person("diana", "admin")
const member = person("jonas", "member")
const viewer = person("mia", "viewer")

test("the fixed roles are the matrix of the plan", () => {
  expect(RIGHTS).toHaveLength(21)
  expect(new Set(RIGHTS).size).toBe(21)
  expect(FIXED_ROLES.owner).toEqual(RIGHTS)
  expect(RIGHTS.filter((r) => !FIXED_ROLES.admin.includes(r))).toEqual(["box.data"])
  expect([...FIXED_ROLES.member].sort()).toEqual([
    "approvals.answer",
    "board.view",
    "cards.create",
    "cards.own",
    "cards.write",
    "files.view",
  ])
  expect([...FIXED_ROLES.viewer]).toEqual(["board.view", "files.view"])
  for (const rights of Object.values(FIXED_ROLES))
    expect(completeRights(rights)).toEqual(RIGHTS.filter((r) => rights.includes(r)))
})

test("a right brings what it needs, and goes with it", () => {
  expect(completeRights(["cards.all"])).toEqual(["cards.own", "cards.all", "board.view"])
  expect(switchRight(["cards.all", "usage.view"], "board.view", false)).toEqual(["usage.view"])
  expect(switchRight(["cards.all"], "cards.own", false)).toEqual(["board.view"])
  expect(switchRight([], "files.view", true)).toEqual(["board.view", "files.view"])
})

describe("cards", () => {
  const own = { createdBy: "jonas", assignee: "diana" }
  const mine = { createdBy: "diana", assignee: "jonas" }
  const other = { createdBy: "diana", assignee: null }

  test("a member changes and answers own cards, an admin all, a viewer none", () => {
    for (const check of [mayChangeCard, mayAnswer]) {
      expect([own, mine, other, {}].map((card) => check(member, card))).toEqual([
        true,
        true,
        false,
        false,
      ])
      expect(check(admin, {})).toBe(true)
      expect(check(viewer, { createdBy: "mia" })).toBe(false)
    }
  })

  test("a free card can be taken, not given to somebody else", () => {
    expect(mayAssign(member, other, "jonas")).toBe(true)
    expect(mayAssign(member, other, "mia")).toBe(false)
    expect(mayAssign(member, own, "jonas")).toBe(false)
    expect(mayAssign(viewer, other, "mia")).toBe(false)
    expect(mayAssign(admin, own, null)).toBe(true)
  })
})

describe("giving rights", () => {
  test("nobody gives what they do not have", () => {
    expect(mayGive(admin, { rights: ["ai.manage"], projects: null })).toBe(true)
    expect(mayGive(admin, { rights: ["box.data"], projects: null })).toBe(false)
    const limited = person("diana", "admin", ["a", "b"])
    expect(mayGive(limited, { rights: [], projects: ["a"] })).toBe(true)
    expect(mayGive(limited, { rights: [], projects: ["a", "c"] })).toBe(false)
    expect(mayGive(limited, { rights: [], projects: null })).toBe(false)
  })

  test("nobody changes themselves, the owner or somebody who may do more", () => {
    expect(mayManage(admin, member)).toBe(true)
    expect(mayManage(admin, person("tom", "admin"))).toBe(true)
    expect(mayManage(admin, admin)).toBe(false)
    expect(mayManage(admin, owner)).toBe(false)
    expect(mayManage(owner, owner)).toBe(false)
    expect(mayManage(member, viewer)).toBe(false)
    expect(mayManage(person("diana", "admin", ["a"]), viewer)).toBe(false)
  })
})

describe("procedures", () => {
  const open = (who: { role: string; rights: readonly Right[] }) =>
    Object.entries(PROCEDURE_ACCESS)
      .filter(([, access]) => allows(who, access))
      .map(([name]) => name)

  test("a viewer reaches only what is their own", () => {
    expect(open(viewer).sort()).toEqual([
      "ai/connected",
      "auth/changePassword",
      "auth/me",
      "boxes/list",
      "devices/add",
      "devices/confirm",
      "devices/list",
      "devices/pairStart",
      "devices/rename",
      "devices/revoke",
      "members/directory",
      "members/me",
      "members/setPassword",
      "members/team",
      "members/updateMe",
      "relay/get",
      "system/info",
    ])
  })

  test("a member gets the ideas for a new chat on top, but no calls that wait for the box", () => {
    expect(open(member).filter((name) => !open(viewer).includes(name))).toEqual([
      "onboarding/ideas",
    ])
  })

  test("Ace changes nothing in the team and lets no device in", () => {
    for (const [name, procedure] of Object.entries(contract.members)) {
      const reads = procedure["~orpc"].route.method === "GET"
      expect(NOT_FOR_ACE.includes(`members/${name}` as Procedure), name).toBe(!reads)
    }
    for (const name of Object.keys(contract.signin))
      expect(NOT_FOR_ACE, name).toContain(`signin/${name}` as Procedure)
    expect(NOT_FOR_ACE).toContain("devices/add")
    expect(NOT_FOR_ACE).toContain("devices/confirm")
  })

  test("what is only for root stays closed for the owner", () => {
    expect(Object.keys(PROCEDURE_ACCESS).filter((name) => !open(owner).includes(name))).toEqual([
      "admin/issueOtp",
    ])
    expect(open(owner).filter((name) => !open(admin).includes(name))).toEqual([
      "programs/look",
      "programs/answer",
      "programs/configure",
      "programs/screen",
      "programs/type",
      "members/transfer",
    ])
  })

  test("only the owner adds a program, sets it up and types into it; Ace never", () => {
    for (const name of ["look", "answer", "configure", "screen", "type"]) {
      expect(PROCEDURE_ACCESS[`programs/${name}` as Procedure], name).toBe("owner")
      expect(NOT_FOR_ACE, name).toContain(`programs/${name}` as Procedure)
    }
  })
})

describe("the person in the header", () => {
  const actor: Actor = {
    id: "p1",
    name: "Zoë 🦊 “Ж”",
    color: "teal",
    role: "member",
    rights: ["board.view"],
    projects: ["default"],
    device: null,
  }
  const raw = (value: unknown) => encodeActor(value as Actor)

  test("survives the way, as plain ASCII", () => {
    expect(encodeActor(actor)).toMatch(/^[\w-]+$/)
    expect(decodeActor(encodeActor(actor))).toEqual(actor)
  })

  test("broken or missing means nobody, never more than was sent", () => {
    const { projects: _, ...withoutProjects } = actor
    for (const bad of [null, undefined, "", "%%%", "e30", raw(null), raw(withoutProjects)])
      expect(decodeActor(bad)).toBeNull()
    expect(decodeActor(raw({ ...actor, id: "" }))).toBeNull()
    expect(decodeActor(raw({ ...actor, projects: "all" }))).toBeNull()
    expect(decodeActor(raw({ ...actor, rights: "all" }))).toBeNull()
    expect(decodeActor(raw({ ...actor, rights: ["board.view", "later.right"] }))?.rights).toEqual([
      "board.view",
    ])
  })
})

describe("signing in", () => {
  const claim = { otp: "river-lamp", name: "Max", password: "long-enough-word" }

  test("the owner is claimed with a mail address or a username, older pages send the address", () => {
    expect(ClaimRequest.parse({ ...claim, login: " Max.G " }).login).toBe("max.g")
    expect(ClaimRequest.parse({ ...claim, login: "Max@Example.org" }).login).toBe("max@example.org")
    expect(ClaimRequest.parse({ ...claim, email: "Max@Example.org" }).email).toBe("max@example.org")
    for (const login of [undefined, "", "m", "max g", "@max", "max@"])
      expect(ClaimRequest.safeParse({ ...claim, login }).success).toBe(false)
  })

  test("an older login page asks for the password alone", () => {
    expect(LoginRequest.parse({ password: "x" }).login).toBeUndefined()
    expect(LoginRequest.parse({ login: " Max ", password: "x" }).login).toBe("max")
  })

  test("nobody joins without something to sign in with", () => {
    const device = { irohId: "ab".repeat(32), name: "iPhone", kind: "phone" }
    const join = { code: "demo-invite-for-tom", name: "Tom", device }
    expect(JoinRedeem.safeParse(join).success).toBe(false)
    const { login } = JoinRedeem.parse({ ...join, login: "Tom", password: claim.password })
    expect(login).toBe("tom")
  })

  test("the key of an invitation and that of the sign-in service open different doors", () => {
    const both = INVITE_KEY_PATHS.filter((path) => SERVICE_KEY_PATHS.includes(path as never))
    expect(both).toEqual([])
  })

  test("the domain is a plain host name", () => {
    expect(DoorDomain.parse(" Box.Example.org ")).toBe("box.example.org")
    for (const bad of ["", "box", "https://box.example.org", "box.example.org:8443", "10.0.0.1"])
      expect(DoorDomain.safeParse(bad).success, bad).toBe(false)
    for (const bad of ["box.example.org/x", "a b.example.org", "x.org {", "-a.example.org"])
      expect(DoorDomain.safeParse(bad).success, bad).toBe(false)
  })
})
