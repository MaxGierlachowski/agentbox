import { createHash } from "node:crypto"
import { type APIRequestContext, expect, test } from "@playwright/test"
import * as cloud from "@workspace/cloud-contract"
import * as box from "@workspace/contract"
import { MOCK } from "./sign-in"

// Signing in on a new device as the contracts describe it, against the mock that the apps are built with.

const ada = { login: "ada@example.org", password: "correct-horse-battery-staple" }
const device = { irohId: "ab".repeat(32), name: "iPhone", kind: "phone" }
const reset = (request: APIRequestContext, signIn = {}) =>
  request.post(`${MOCK}/__mock/reset`, { data: { preset: "team", signIn } })
const signIn = (request: APIRequestContext, data: object, base = "") =>
  request.post(`${MOCK}${base}/api/signin`, { data: { ...ada, device, ...data } })
const me = async (request: APIRequestContext) =>
  (await (await request.get(`${MOCK}/hermes/api/box/members/me`)).json()).json

test.beforeEach(({ request }) => reset(request))

test("box and Cloud describe the same", async ({ request }) => {
  const server = await (await request.get(`${MOCK}/.well-known/agentbox`)).json()
  const signedIn = await (await signIn(request, {})).json()
  for (const contract of [box, cloud]) {
    expect(contract.SignInServer.parse(server)).toEqual(server)
    expect(contract.SignedIn.parse(signedIn)).toEqual(signedIn)
  }
  const asked = { ...ada, device }
  expect(cloud.DeviceSignIn.parse(asked)).toEqual(box.SignInRequest.parse(asked))
  expect(cloud.SIGN_IN_REFUSALS).toMatchObject(box.SIGN_IN_REFUSALS)
})

test("an address and a password let a device in, from every origin", async ({ request }) => {
  const res = await signIn(request, {})
  expect(res.headers()).toMatchObject({ "access-control-allow-origin": "*" })
  expect(res.headers()["set-cookie"]).toBeUndefined()
  expect(await res.json()).toMatchObject({
    person: { id: "person_ada", name: "Ada Example" },
    box: { name: "Example Studio", base: "/hermes", relay: null },
  })
  const { devices } = await (await request.get(`${MOCK}/__mock/state`)).json()
  expect(devices).toContainEqual(expect.objectContaining({ ...device, confirmed: true }))
})

test("refusals look the same for a wrong name and never sign anybody out", async ({ request }) => {
  const wrong = await signIn(request, { password: "wrong" })
  const nobody = await signIn(request, { login: "nobody@example.org" })
  expect([wrong.status(), nobody.status()]).toEqual([400, 400])
  expect(await wrong.json()).toEqual(await nobody.json())

  const suspended = await signIn(request, { login: "noah@example.org" })
  expect(suspended.status()).toBe(409)
  expect(await suspended.json()).toMatchObject({ reason: "suspended" })

  await signIn(request, {})
  const taken = await signIn(request, { login: "diana@example.org" })
  expect(taken.status()).toBe(409)
  expect(await taken.json()).toMatchObject({ reason: "other_person" })

  for (let i = 0; i < 10; i++) await signIn(request, { login: "x", password: "wrong" })
  const wait = await signIn(request, { login: "x" })
  expect(wait.status()).toBe(429)
  expect(Number(wait.headers()["retry-after"])).toBeGreaterThan(0)
})

test("a device from before is asked once, and can become somebody else's", async ({ request }) => {
  const connect = () => request.post(`${MOCK}/__mock/as`, { data: { device: "dev_laptop" } })
  const confirm = () => request.post(`${MOCK}/hermes/api/box/devices/confirm`, { data: {} })
  await connect()
  expect(await me(request)).toMatchObject({ id: "person_ada", device: { confirmed: false } })
  await confirm()
  expect(await me(request)).toMatchObject({ id: "person_ada", device: { confirmed: true } })

  await reset(request)
  await connect()
  const { devices } = await (await request.get(`${MOCK}/__mock/state`)).json()
  const { irohId, name, kind } = devices[0]
  const data = { login: "diana@example.org", device: { irohId, name, kind } }
  expect((await signIn(request, data, "/hermes")).status()).toBe(200)
  expect(await me(request)).toMatchObject({ id: "person_diana", device: { confirmed: true } })
})

test("the Cloud lists boxes, and a ticket works once", async ({ request }) => {
  await reset(request, { server: "cloud", boxes: 2 })
  const { boxes } = cloud.CloudSignedIn.parse(await (await signIn(request, {})).json())
  expect(boxes.map(({ ready, ticket }) => [ready, ticket !== null])).toEqual([
    [true, true],
    [false, false],
  ])
  const add = () => request.post(`${MOCK}/.edge/device`, { data: { ticket: boxes[0]?.ticket } })
  expect(cloud.SignedIn.parse(await (await add()).json()).person.id).toBe("person_ada")
  expect((await add()).status()).toBe(404)
})

test("an account with a second factor signs in in the browser", async ({ request }) => {
  await reset(request, { server: "cloud", needsBrowser: true })
  expect(await (await signIn(request, {})).json()).toMatchObject({ reason: "browser" })
  const verifier = "v".repeat(43)
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const started = await request.post(`${MOCK}/api/signin/start`, { data: { device, challenge } })
  const { id, code } = cloud.BrowserSignInStarted.parse(await started.json())
  const finish = (data = { id, verifier }) => request.post(`${MOCK}/api/signin/finish`, { data })
  expect((await finish()).status()).toBe(202)
  expect((await finish({ id, verifier: "w".repeat(43) })).status()).toBe(404)
  await request.post(`${MOCK}/__mock/connect`, { data: { code, person: "person_diana" } })
  const done = cloud.CloudSignedIn.parse(await (await finish()).json())
  expect(done.person.name).toBe("Diana Example")
  expect((await finish()).status()).toBe(404)
})

test("the owner opens a domain to sign in from outside; a member may not", async ({ request }) => {
  const as = (person: string) => request.post(`${MOCK}/__mock/as`, { data: { person } })
  const door = (name: string, json = {}) =>
    request.post(`${MOCK}/hermes/api/box/signin/${name}`, { data: { json } })
  await as("person_ada")
  const saved = await (await door("saveDoor", { domain: "certificate.example.org" })).json()
  expect(saved.json).toMatchObject({ domain: "certificate.example.org", key: null })
  expect((await (await door("checkDoor")).json()).json).toMatchObject({ result: "certificate" })
  expect((await (await door("makeKey")).json()).json.key).toHaveLength(64)
  expect((await (await door("removeKey")).json()).json).toMatchObject({ key: null })
  await as("person_jonas")
  expect((await door("checkDoor")).status()).toBe(409)
})
