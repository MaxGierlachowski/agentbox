import { type APIRequestContext, expect, test } from "@playwright/test"
import { MOCK } from "./sign-in"

// The team of a box as the contract describes it, against the mock that the pages are built with.

const BOX = `${MOCK}/hermes/api/box`

async function as(request: APIRequestContext, person: string) {
  await request.post(`${MOCK}/__mock/as`, { data: { person } })
}
async function get(request: APIRequestContext, route: string) {
  const res = await request.get(`${BOX}/${route}`)
  return { status: res.status(), json: (await res.json()).json }
}
async function post(request: APIRequestContext, route: string, json: object) {
  const res = await request.post(`${BOX}/${route}`, { data: { json } })
  return { status: res.status(), json: (await res.json()).json }
}
const join = (request: APIRequestContext, step: string, data: object) =>
  request.post(`${MOCK}/hermes/api/join/${step}`, { data })

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__mock/reset`, { data: { preset: "team" } })
})

test("a missing right is a 409 with a code and signs nobody out", async ({ request }) => {
  await as(request, "person_mia")
  const refused = await get(request, "members/list")
  expect(refused.status).toBe(409)
  expect(refused.json).toMatchObject({ code: "missing_right" })
  const me = await get(request, "members/me")
  expect(me.json).toMatchObject({ role: "viewer", rights: ["board.view", "files.view"] })
  expect(me.json.team).toMatchObject({ name: "Example Studio", people: 4, cloud: null })
})

test("an invitation works once and brings its role", async ({ request, playwright }) => {
  await as(request, "person_diana")
  const { json } = await post(request, "members/invite", {
    name: "Tim",
    role: "viewer",
    projects: ["default"],
  })
  const code = new URLSearchParams(json.link.split("#")[1]).get("invite")
  const guest = await playwright.request.newContext()
  expect(await (await join(guest, "look", { code })).json()).toMatchObject({
    kind: "invite",
    name: "Tim",
    invitedBy: "Diana Example",
  })
  const answers = { code, name: "Tim", login: "Tim", password: "long-enough-word" }
  expect((await join(guest, "redeem", answers)).status()).toBe(200)
  expect((await get(guest, "members/me")).json).toMatchObject({
    name: "Tim",
    username: "tim",
    role: "viewer",
    projects: ["default"],
  })
  const again = await join(guest, "redeem", answers)
  expect(again.status()).toBe(410)
  expect(await again.json()).toMatchObject({ reason: "used" })
})

test("links that ended say why", async ({ request }) => {
  for (const reason of ["expired", "used", "revoked", "renewed"]) {
    const res = await join(request, "look", { code: `demo-invite-${reason}` })
    expect(res.status()).toBe(410)
    expect(await res.json()).toMatchObject({ reason })
  }
  expect((await join(request, "look", { code: "not-a-code-of-this-box" })).status()).toBe(404)
})

test("nobody gives or changes more than they may", async ({ request }) => {
  await as(request, "person_diana")
  const refused = [
    ["members/saveRole", { name: "Backup", rights: ["box.data"] }],
    ["members/invite", { name: "Tim", role: "owner", projects: null }],
    ["members/update", { id: "person_ada", role: "member" }],
    ["members/update", { id: "person_diana", role: "member" }],
    ["members/remove", { id: "person_ada" }],
  ] as const
  for (const [route, input] of refused) expect((await post(request, route, input)).status).toBe(400)
  expect((await post(request, "members/transfer", { id: "person_jonas" })).status).toBe(409)

  const jonas = { id: "person_jonas", rights: ["cards.all"] }
  expect((await post(request, "members/update", jonas)).json).toMatchObject({
    role: "member",
    adjusted: true,
    rights: ["cards.own", "cards.all", "board.view"],
  })
  expect((await post(request, "members/update", { ...jonas, rights: null })).json.adjusted).toBe(
    false,
  )
})

test("calls that wait for the box are not for somebody with chosen projects", async ({
  request,
}) => {
  await as(request, "person_diana")
  expect((await get(request, "writes/list")).status).toBe(200)
  await as(request, "person_ada")
  await post(request, "members/update", { id: "person_diana", projects: ["default"] })
  await as(request, "person_diana")
  const refused = await get(request, "writes/list")
  expect(refused.status).toBe(409)
  expect(refused.json).toMatchObject({ code: "missing_right" })
})

test("a suspended person is out, their name stays", async ({ request, playwright }) => {
  const jonas = await playwright.request.newContext()
  await as(jonas, "person_jonas")
  await as(request, "person_ada")
  await post(request, "members/suspend", { id: "person_jonas", suspended: true })
  expect((await get(jonas, "members/me")).status).toBe(401)
  await post(request, "members/remove", { id: "person_jonas" })
  const { json } = await get(request, "members/directory")
  expect(json).toContainEqual({
    id: "person_jonas",
    name: "Jonas Example",
    color: "amber",
    gone: true,
  })
})

test("a box with only its owner stays as it was", async ({ request }) => {
  await request.post(`${MOCK}/__mock/reset`, { data: { preset: "onboarded" } })
  const password = "correct-horse-battery-staple"
  await request.post(`${MOCK}/api/auth/login`, { data: { password } })
  const { json } = await get(request, "members/me")
  expect(json).toMatchObject({ role: "owner", team: { people: 1 } })
  expect(json.rights).toHaveLength(20)
})

test("the first person claims the box with a username and signs in with it", async ({
  request,
}) => {
  await request.post(`${MOCK}/__mock/reset`, { data: { preset: "fresh" } })
  const claim = { otp: "river-lamp-oak-mint-fold-acre", name: "Max", password: "long-enough-word" }
  const claimed = await request.post(`${MOCK}/api/setup/claim`, {
    data: { ...claim, login: "Max" },
  })
  expect(claimed.ok()).toBe(true)
  await request.post(`${MOCK}/auth/logout`)
  const login = (name: string) =>
    request.post(`${MOCK}/api/auth/login`, { data: { login: name, password: claim.password } })
  expect((await login("moritz")).status()).toBe(401)
  expect((await login("max")).status()).toBe(200)
  expect((await get(request, "members/me")).json).toMatchObject({
    ...{ name: "Max", email: null, username: "max", role: "owner", hasPassword: true },
  })
})

test("the owner of a cloud box sets a first password, then signs in anywhere with the link", async ({
  request,
}) => {
  const data = { preset: "onboarded", cloudOwner: true }
  await request.post(`${MOCK}/__mock/reset`, { data })
  await as(request, "person_ada")
  expect((await get(request, "members/me")).json).toMatchObject({ hasPassword: false })
  expect((await get(request, "members/signInLink")).json).toBeNull()

  await post(request, "members/setPassword", { next: "long-enough-word" })
  const again = await post(request, "members/setPassword", { next: "another-long-word" })
  expect(again.status).toBe(400)

  const { link } = (await get(request, "members/signInLink")).json
  const signin = new URLSearchParams(link.split("#")[1]).get("signin")
  const device = { irohId: "ab".repeat(32), name: "Laptop", kind: "laptop" }
  const redeem = (password: string) =>
    request.post(`${MOCK}/hermes/api/signin/redeem`, { data: { signin, password, device } })
  const wrong = await redeem("not-the-password")
  expect(wrong.status()).toBe(400)
  expect(await wrong.json()).toMatchObject({ reason: "password" })
  const person = { id: "person_ada", name: "Ada Example" }
  expect(await (await redeem("long-enough-word")).json()).toEqual({ ok: true, person })
  expect((await get(request, "devices/list")).json).toContainEqual(
    expect.objectContaining({ name: "Laptop", person }),
  )

  await post(request, "members/signInLinkRenew", {})
  expect((await redeem("long-enough-word")).status()).toBe(404)
})

test("a paired device belongs to who showed the code", async ({ request }) => {
  await as(request, "person_mia")
  const { json } = await post(request, "devices/pairStart", { kind: "phone" })
  const mia = { id: "person_mia", name: "Mia Example" }
  expect(json.person).toEqual(mia)
  await request.post(`${MOCK}/__mock/pair`, { data: { name: "Phone" } })
  expect((await get(request, "devices/list")).json).toMatchObject([{ name: "Phone", person: mia }])
})
