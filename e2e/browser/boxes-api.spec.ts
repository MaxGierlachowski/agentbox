import { type APIRequestContext, expect, test } from "@playwright/test"
import { BOX_REFUSALS, Connected } from "@workspace/contract"
import { demoBoxLink } from "../mock-server/boxes"
import { MOCK } from "./sign-in"

// Connecting boxes as the contract describes it, against the mock that the apps are built with.

const reset = (request: APIRequestContext, boxes?: boolean) =>
  request.post(`${MOCK}/__mock/reset`, { data: { preset: "team", boxes } })
const as = (request: APIRequestContext, person: string) =>
  request.post(`${MOCK}/__mock/as`, { data: { person } })
const other = (request: APIRequestContext, id: string, does: string) =>
  request.post(`${MOCK}/__mock/boxes`, { data: { id, does } })
const list = async (request: APIRequestContext) => {
  const res = await request.get(`${MOCK}/hermes/api/box/boxes/list`)
  return { status: res.status(), json: (await res.json()).json }
}
const call = async (request: APIRequestContext, name: string, json = {}) => {
  const res = await request.post(`${MOCK}/hermes/api/box/boxes/${name}`, { data: { json } })
  return { status: res.status(), json: (await res.json()).json }
}

test("switched off, the box does not have it", async ({ request }) => {
  await reset(request, false)
  for (const person of ["person_ada", "person_mia"]) {
    await as(request, person)
    expect((await list(request)).status).toBe(404)
    expect((await call(request, "invite")).status).toBe(404)
  }
})

test("everyone sees the connected boxes, only some the rest", async ({ request }) => {
  await reset(request, true)
  await as(request, "person_diana")
  const { json } = await list(request)
  expect(Connected.array().parse(json)).toEqual(json)
  expect(json.map((b: Connected) => [b.name, b.online])).toEqual([
    ["Bookkeeping", false],
    ["Studio Nord", true],
  ])
  await call(request, "invite")

  await as(request, "person_mia")
  const seen = (await list(request)).json
  expect(seen).toHaveLength(2)
  for (const box of seen) expect(box.details).toBeNull()
  const refused = await call(request, "end", { id: "box_studio" })
  expect(refused).toMatchObject({ status: 409, json: { code: "missing_right" } })
})

test("a link connects two boxes once somebody compared the code", async ({ request }) => {
  await reset(request, true)
  await as(request, "person_ada")
  const { json } = await call(request, "invite")
  const { id } = json.box
  expect((await call(request, "look", { link: json.link })).json.code).toBe("own")

  await call(request, "inviteRevoke", { id })
  expect((await list(request)).json).toHaveLength(2)
  expect((await call(request, "inviteRestore", { id })).json.state).toBe("invited")

  await other(request, id, "join")
  const [box] = (await list(request)).json
  expect(box).toMatchObject({ state: "confirm", name: "Workshop", details: { code: "402817" } })
  const confirmed = await call(request, "confirm", { id })
  expect(confirmed.json).toMatchObject({ state: "active", details: { code: null } })
  expect((await call(request, "end", { id })).json.state).toBe("ended")
})

test("a link of another box is taken once and says why it does not work", async ({ request }) => {
  await reset(request, true)
  await as(request, "person_ada")
  const link = demoBoxLink("studio")
  expect((await call(request, "look", { link })).json).toMatchObject({ person: "Clara Example" })
  const { json } = await call(request, "accept", { link })
  expect(json.state).toBe("waiting")
  await other(request, json.id, "confirm")
  expect((await list(request)).json).toContainEqual(expect.objectContaining({ state: "active" }))

  expect((await call(request, "accept", { link })).json.code).toBe("used")
  for (const [code, message] of Object.entries(BOX_REFUSALS)) {
    const answer = await call(request, "look", { link: demoBoxLink(code) })
    expect(answer).toMatchObject({ status: 409, json: { code, message } })
  }
})
