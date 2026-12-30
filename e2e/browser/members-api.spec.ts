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
  const answers = { code, name: "Tim", email: "tim@example.org", password: "long-enough-word" }
  expect((await join(guest, "redeem", answers)).status()).toBe(200)
  expect((await get(guest, "members/me")).json).toMatchObject({
    name: "Tim",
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
  expect(await (await request.get(`${MOCK}/api/setup/status`)).json()).toEqual({
    claimed: true,
    askEmail: false,
  })
  const password = "correct-horse-battery-staple"
  await request.post(`${MOCK}/api/auth/login`, { data: { password } })
  const { json } = await get(request, "members/me")
  expect(json).toMatchObject({ role: "owner", team: { people: 1 } })
  expect(json.rights).toHaveLength(20)
})
