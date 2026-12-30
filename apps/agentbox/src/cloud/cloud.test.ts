import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb, schema } from "@workspace/infra/db"
import { eq } from "drizzle-orm"
import { importJWK, type JWTPayload, SignJWT } from "jose"
import { Auth, hashToken } from "../auth/auth"
import { type Config, loadConfig, paths } from "../config"
import { DeviceService } from "../devices/service"
import { People } from "../members/people"
import { CLI, PROXY, testBox } from "../members/test-box"
import {
  type BoxReport,
  type CallbackDeps,
  CHECK_EVERY_MS,
  CHECK_STARTING_MS,
  CloudCallback,
  REPORT_EVERY_MS,
  STARTING_FOR_MS,
} from "./callback"
import { ClaimError, verifyClaimToken } from "./claim"
import { type CloudConfig, readCloudConfig } from "./config"
import { verifyEdgeIdentity } from "./edge"

// Fixed Ed25519 test keys (never used anywhere else).
const CONTROL = {
  kty: "OKP",
  crv: "Ed25519",
  d: "L_GySQfGLIz7JZDcHOI-4cE5JceUTpd4QUDlNfRlbH0",
  x: "aWwC3jIgNbWDaozZTaVr7NI1sg078amYBpMvCOQY7po",
}
const OTHER = {
  kty: "OKP",
  crv: "Ed25519",
  d: "RFK0dEUy23-lhaGtbyPunwOGAt2KmzfhbHmH6gWXRHw",
  x: "XqArH54RbhQgpGxvyxAt2FT8hwipSJIj4sRo8bRzqfk",
}
const ISS = "https://app.agentbox.test"
const BOX = "box_test_1"
const NOW = new Date("2026-12-17T12:00:00Z")
const NOW_S = Math.floor(NOW.getTime() / 1000)

const cloud: CloudConfig = {
  enabled: true,
  boxId: BOX,
  controlPlane: ISS,
  publicKey: CONTROL.x,
  edge: { publicKey: "", endpointId: "" },
  planForAce: false,
  autoUpdate: false,
  template: null,
  callback: { url: `${ISS}/api/box/callback`, token: "callback-token-0123456789" },
}

interface Claims extends JWTPayload {
  email?: string
  name?: string
  member?: string
  memberName?: string
}

async function sign(claims: Claims = {}, key = CONTROL, iat = NOW_S) {
  const k = await importJWK({ ...key }, "EdDSA")
  return new SignJWT({ email: "Ada@Example.com", ...claims })
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT" })
    .setIssuer(claims.iss ?? ISS)
    .setAudience(claims.aud ?? BOX)
    .setSubject(claims.sub ?? "usr_1")
    .setIssuedAt(claims.iat ?? iat)
    .setExpirationTime(claims.exp ?? iat + 3600)
    .setJti(claims.jti ?? "clm_1")
    .sign(k)
}

const rejects = async (token: Promise<string>, match: RegExp) => {
  const err = await verifyClaimToken(await token, cloud, NOW).catch((e) => e)
  expect(err).toBeInstanceOf(ClaimError)
  expect((err as Error).message).toMatch(match)
}

// ---- claim token -------------------------------------------------------------------------------

test("a valid claim token verifies", async () => {
  expect(await verifyClaimToken(await sign({ name: " Ada " }), cloud, NOW)).toEqual({
    jti: "clm_1",
    sub: "usr_1",
    email: "ada@example.com",
    name: "Ada",
  })
  // Without a name in the account there is none: the start of the address is not a name.
  expect((await verifyClaimToken(await sign(), cloud, NOW)).name).toBe("")
})

test("expired, foreign, forged and overlong claim tokens are rejected", async () => {
  await rejects(sign({ exp: NOW_S - 600 }, CONTROL, NOW_S - 3600), /exp/)
  await rejects(sign({ aud: "box_other" }), /aud/)
  await rejects(sign({ iss: "https://evil.test" }), /iss/)
  await rejects(sign({}, OTHER), /signature/)
  await rejects(sign({ exp: NOW_S + 25 * 3600 }), /24 h/)
  await rejects(sign({ iat: NOW_S - 25 * 3600, exp: NOW_S + 3600 }), /iat/)
  await rejects(sign({ iat: NOW_S + 3600, exp: NOW_S + 7200 }), /iat/)
  await rejects(sign({ nbf: NOW_S + 3600 }), /nbf/)
  await rejects(sign({ email: "not-an-email" }), /email/)
})

test("tokens with another algorithm are rejected", async () => {
  const hs = await new SignJWT({ email: "a@b.c" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISS)
    .setAudience(BOX)
    .setSubject("usr_1")
    .setIssuedAt(NOW_S)
    .setExpirationTime(NOW_S + 60)
    .setJti("clm_x")
    .sign(new TextEncoder().encode("x".repeat(32)))
  await rejects(Promise.resolve(hs), /alg/)
})

// ---- owner creation ----------------------------------------------------------------------------

let dir: string
let config: Config

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentbox-cloud-"))
  config = loadConfig("production", { dataDir: dir, etcDir: dir, runtimeDir: dir, home: dir })
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const claim = { jti: "clm_1", sub: "usr_1", email: "ada@example.com", name: "Ada" }

test("a claim creates a passwordless cloud owner once; a re-run is a no-op", async () => {
  const db = openDb(":memory:")
  const auth = new Auth(db, config, CLI)
  expect(auth.claimCloud(claim)).toBe("claimed")
  const owner = auth.owner()
  expect(owner).toMatchObject({
    email: "ada@example.com",
    authProvider: "cloud",
    externalId: "usr_1",
    passwordHash: "",
  })
  expect(await auth.verifyLogin(undefined, "")).toBeNull()
  expect(auth.claimCloud(claim)).toBe("unchanged")
  expect(() => auth.claimCloud({ ...claim, jti: "clm_2" })).toThrow(/already claimed/)
  expect(db.select().from(schema.users).all()).toHaveLength(1)
})

test("a recorded jti never claims again", () => {
  const db = openDb(":memory:")
  const auth = new Auth(db, config, CLI)
  auth.claimCloud(claim)
  db.delete(schema.users).where(eq(schema.users.role, "owner")).run()
  expect(() => auth.claimCloud(claim)).toThrow(/already used/)
  expect(() => auth.claimCloud({ ...claim, sub: "usr_2", jti: "clm_1" })).toThrow(/already used/)
})

// ---- server routes -----------------------------------------------------------------------------

async function app(cloudConfig: CloudConfig | null) {
  const webRoot = join(dir, "web")
  await mkdir(join(webRoot, "setup"), { recursive: true })
  await writeFile(join(webRoot, "setup", "index.html"), "setup")
  await writeFile(join(webRoot, "404.html"), "missing")
  const db = openDb(":memory:")
  const cfg = { ...config, cloud: cloudConfig }
  const { auth, devices, members, app: a } = testBox(db, cfg, webRoot)
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    a.fetch(
      new Request(`http://127.0.0.1:7777${path}`, {
        method: body === undefined ? "GET" : "POST",
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { host: "127.0.0.1:7777", "content-type": "application/json", ...headers },
      }),
    )
  return { auth, db, devices, members, call }
}

const realSign = (claims: Claims = {}) => sign(claims, CONTROL, Math.floor(Date.now() / 1000))
const cli = { authorization: `Bearer ${CLI}` }
const setupClaim = {
  otp: "x x x x x x",
  name: "Ada",
  email: "ada@example.com",
  password: "correct horse battery",
}

test("the CLI claims a hosted box; a repeated up is idempotent, another token is rejected", async () => {
  const { call, auth } = await app(cloud)
  const token = await realSign()
  expect((await call("/api/cloud/claim", { token })).status).toBe(401) // no CLI token
  const first = await call("/api/cloud/claim", { token }, cli)
  expect(await first.json()).toEqual({ ok: true, status: "claimed", email: "ada@example.com" })
  const again = await call("/api/cloud/claim", { token }, cli)
  expect(((await again.json()) as { status: string }).status).toBe("unchanged")
  const other = await call("/api/cloud/claim", { token: await realSign({ jti: "clm_2" }) }, cli)
  expect(other.status).toBe(401)
  expect(auth.owner()?.externalId).toBe("usr_1")
})

test("cloud mode has no setup page or console claim until root issues a code", async () => {
  const { call, auth } = await app(cloud)
  expect((await call("/setup/")).status).toBe(404)
  expect((await call("/api/setup/claim", setupClaim)).status).toBe(404)
  // Break glass: `sudo agentbox otp` reopens the console claim.
  const { otp } = auth.issueOtp("claim")
  expect((await call("/setup/")).status).toBe(200)
  const res = await call("/api/setup/claim", { ...setupClaim, otp })
  expect(res.status).toBe(200)
  expect(auth.owner()?.authProvider).toBe("local")
})

test("a self-hosted box keeps the OTP claim and has no cloud claim", async () => {
  expect(config.cloud).toBeNull()
  const { call, auth } = await app(null)
  expect((await call("/api/cloud/claim", { token: await realSign() }, cli)).status).toBe(404)
  expect((await call("/setup/")).status).toBe(200)
  const { otp } = auth.issueOtp("claim")
  expect((await call("/api/setup/claim", { ...setupClaim, otp })).status).toBe(200)
  // The page stays, to say that the box has an owner.
  const page = await call("/setup/")
  expect([page.status, await page.text()]).toEqual([404, "setup"])
})

// ---- edge --------------------------------------------------------------------------------------

const EDGE_ID = "e".repeat(64)
const PHONE_ID = "a".repeat(64)
const edgeCloud: CloudConfig = { ...cloud, edge: { publicKey: OTHER.x, endpointId: EDGE_ID } }

const viaIroh = (irohId: string, identity?: string) => ({
  "x-agentbox-proxy-secret": PROXY,
  "x-agentbox-via": "iroh",
  "x-iroh-remote-id": irohId,
  ...(identity ? { "x-agentbox-edge-identity": identity } : {}),
})

async function identity(claims: Claims = {}, key = OTHER, typ = "edge-identity") {
  const iat = claims.iat ?? Math.floor(Date.now() / 1000)
  const { member, memberName, memberRole, memberEmail, openedAt } = claims
  return new SignJWT({ member, memberName, memberRole, memberEmail, openedAt })
    .setProtectedHeader({ alg: "EdDSA", typ })
    .setAudience(claims.aud ?? BOX)
    .setSubject(claims.sub ?? "usr_1")
    .setIssuedAt(iat)
    .setExpirationTime(claims.exp ?? iat + 60)
    .sign(await importJWK({ ...key }, "EdDSA"))
}

async function claimedBox() {
  const box = await app(edgeCloud)
  await box.call("/api/cloud/claim", { token: await realSign() }, cli)
  const check = async (headers: Record<string, string>) =>
    (await box.call("/api/auth/check", undefined, headers)).status
  return { ...box, check }
}

test("the claim lets the pinned edge connect, hidden from the device list", async () => {
  const { devices } = await claimedBox()
  const access = await readFile(paths(config).irohEnv, "utf8")
  expect(access).toContain(`IROH_ALLOW_CLIENTS=${EDGE_ID}\n`)
  expect(devices.list()).toEqual([])
  expect(devices.trustsEdge()).toBe(true)
})

test("the edge counts only with a signed identity of the owner", async () => {
  const { check } = await claimedBox()
  const now = Math.floor(Date.now() / 1000)
  expect(await check(viaIroh(EDGE_ID, await identity()))).toBe(200)
  expect(await check(viaIroh(EDGE_ID))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, "garbage"))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, await identity({ sub: "usr_2" })))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, await identity({ aud: "box_other" })))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, await identity({ iat: now - 600 })))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, await identity({ iat: now - 600, exp: now + 60 })))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, await identity({}, CONTROL)))).toBe(401)
  expect(await check(viaIroh(EDGE_ID, await identity({}, OTHER, "JWT")))).toBe(401)
})

test("the edge says who asks, an older one less", async () => {
  const now = Math.floor(Date.now() / 1000)
  const read = async (claims: object) =>
    verifyEdgeIdentity(await identity(claims as Claims), edgeCloud)
  const zoe = { member: "usr_2", memberName: "Zoë" }
  expect(await read(zoe)).toMatchObject({ ...zoe, memberRole: null, openedAt: null })
  const more = { ...zoe, memberEmail: "zoe@example.com", openedAt: now }
  expect(await read({ ...more, memberRole: "admin" })).toEqual({
    ...{ ...more, sub: "usr_1", memberRole: "admin" },
    openedAt: new Date(now * 1000),
  })
  expect(await read({ ...more, memberRole: "owner" })).toMatchObject({ memberRole: null })
})

test("an identity from anyone but the edge over iroh is worthless", async () => {
  const { check } = await claimedBox()
  const token = await identity()
  expect(await check(viaIroh(PHONE_ID, token))).toBe(401)
  expect(await check({ ...viaIroh(EDGE_ID, token), "x-agentbox-via": "local" })).toBe(401)
})

test("the edge cannot pair itself into a device that needs no identity", async () => {
  const { check, call, db } = await claimedBox()
  const owner = db.select().from(schema.users).get()
  expect(owner).toBeTruthy()
  db.insert(schema.pairings)
    .values({
      id: "p1",
      codeHash: hashToken("ABCD2345"),
      kind: "laptop",
      expiresAt: new Date(Date.now() + 60_000),
    })
    .run()
  const res = await call("/api/devices/pair/redeem", { code: "ABCD2345" }, viaIroh(EDGE_ID))
  expect(res.status).toBe(401)
  expect(await check(viaIroh(EDGE_ID))).toBe(401)
})

test("a device paired by a team member goes when the member does", async () => {
  const { call, check, members } = await claimedBox()
  await Bun.write(paths(config).irohEndpointId, "endpoint123\n")
  const pair = async (irohId: string, member?: string) => {
    const memberName = member && "Zoë"
    const edge = viaIroh(EDGE_ID, await identity({ member, memberName }))
    const res = await call("/api/rpc/devices/pairStart", { json: { kind: "phone" } }, edge)
    const { json } = (await res.json()) as { json: { code: string } }
    const paired = await call("/api/devices/pair/redeem", { code: json.code }, viaIroh(irohId))
    expect(paired.status).toBe(200)
  }
  const OWNER_PHONE = "b".repeat(64)
  await pair(PHONE_ID, "usr_2")
  await pair(OWNER_PHONE)
  expect(members.cloudIds()).toEqual(["usr_2"])
  expect(await check(viaIroh(PHONE_ID))).toBe(200)
  // The app learns who writes, and gets no name for the owner.
  const name = async (irohId: string) =>
    (await call("/api/auth/check", undefined, viaIroh(irohId))).headers.get("x-agentbox-member")
  expect(await name(PHONE_ID)).toBe("Zo%C3%AB")
  expect(await name(OWNER_PHONE)).toBeNull()

  await members.removeCloud(["usr_2"])
  expect(members.cloudIds()).toEqual([])
  expect(await check(viaIroh(PHONE_ID))).toBe(401)
  expect(await check(viaIroh(OWNER_PHONE))).toBe(200)
})

test("the edge adds the device of whoever signed in at the Cloud, unless they are paused here", async () => {
  const { call, check, members, auth } = await claimedBox()
  await Bun.write(paths(config).irohEndpointId, "endpoint123\n")
  const openedAt = Math.floor(Date.now() / 1000)
  const zoe = { member: "usr_2", memberName: "Zoë", memberRole: "admin", openedAt }
  const add = async (claims: object, irohId = PHONE_ID) => {
    const edge = viaIroh(EDGE_ID, await identity(claims as Claims))
    const device = { irohId, name: "iPhone", kind: "phone" }
    const res = await call("/api/rpc/devices/add", { json: device }, edge)
    return {
      status: res.status,
      json: ((await res.json()) as { json: Record<string, unknown> }).json,
    }
  }
  expect((await add(zoe)).json).toMatchObject({
    ...{ person: { name: "Zoë" }, box: { endpointId: "endpoint123", base: "/hermes" } },
  })
  expect(await check(viaIroh(PHONE_ID))).toBe(200)
  const row = auth.people.byCloudId("usr_2")
  expect(row?.role).toBe("admin")
  // The owner cannot take it over, and the edge itself is no device.
  expect(await add({})).toMatchObject({ status: 409, json: { code: "other_person" } })
  expect((await add({}, EDGE_ID)).status).toBe(409)

  const ada = auth.people.person(auth.people.owner() as never)
  await members.suspend(ada, row?.id ?? "", true)
  expect(await add(zoe)).toMatchObject({ status: 409, json: { code: "suspended" } })
  expect(await check(viaIroh(PHONE_ID))).toBe(401)
  // Without a valid identity nothing is said about anybody.
  const body = { json: { irohId: PHONE_ID, name: "x", kind: "phone" } }
  expect((await call("/api/rpc/devices/add", body, viaIroh(EDGE_ID))).status).toBe(401)
  expect((await call("/api/rpc/devices/add", body, viaIroh(PHONE_ID))).status).toBe(401)
})

test("a new edge replaces the old one; without an edge none is left", async () => {
  const { db } = await claimedBox()
  const edges = () =>
    db
      .select()
      .from(schema.devices)
      .all()
      .map((d) => d.irohId)
  const next = { ...edgeCloud, edge: { publicKey: OTHER.x, endpointId: PHONE_ID } }
  await new DeviceService(db, { ...config, cloud: next }, new People(db)).trustEdge()
  expect(edges()).toEqual([PHONE_ID])
  await new DeviceService(db, { ...config, cloud }, new People(db)).trustEdge()
  expect(edges()).toEqual([])
})

// ---- config ------------------------------------------------------------------------------------

test("cloud.toml as written by cloud-init is read; a malformed one fails loudly", async () => {
  const file = join(dir, "cloud.toml")
  await writeFile(
    file,
    [
      "[cloud]",
      "enabled = true",
      `box_id = "${BOX}"`,
      `control_plane = "${ISS}"`,
      `public_key = "${CONTROL.x}"`,
      "",
      "[edge]",
      'public_key = ""',
      'endpoint_id = ""',
      "",
      "[callback]",
      `url = "${ISS}/api/box/callback"`,
      'token = "callback-token-0123456789"',
      "",
    ].join("\n"),
  )
  expect(loadConfig("production", { etcDir: dir }).cloud).toEqual(cloud)
  await writeFile(file, '[cloud]\nenabled = true\nbox_id = "b"\ncontrol_plane = "http://x.test"\n')
  expect(() => readCloudConfig(file)).toThrow(/control_plane|public_key/)
})

test("the template of the order is read; an unreadable one is ignored", async () => {
  const file = join(dir, "cloud-template.toml")
  const read = async (value: string) => {
    await writeFile(
      file,
      `[cloud]\nbox_id = "b"\ncontrol_plane = "${ISS}"\npublic_key = "${CONTROL.x}"\ntemplate = "${value}"\n`,
    )
    return readCloudConfig(file)?.template
  }
  const routine = {
    name: "Week",
    prompt: "Plan my week.",
    repeat: "weekly" as const,
    time: "08:00",
    timezone: "Europe/Vienna",
  }
  const template = {
    name: "Büro",
    roles: ["data", "astronaut"],
    instructions: 'Say "hello".\n- Never pay.',
    assistants: [{ name: "Planner", purpose: "Plans." }],
    routines: [routine, { ...routine, repeat: "hourly" }],
    first_task: "Plan my week.",
  }
  expect(await read(Buffer.from(JSON.stringify(template)).toString("base64url"))).toEqual({
    name: "Büro",
    roles: ["data"],
    instructions: template.instructions,
    assistants: template.assistants,
    routines: [routine],
    firstTask: "Plan my week.",
  })
  expect(await read("bm90IGpzb24")).toBeNull()
})

// ---- callback ----------------------------------------------------------------------------------

function reporter(
  responses: number[],
  answer: object = { ok: true },
  onPeople?: CallbackDeps["onPeople"],
) {
  const calls: { url: string; init: RequestInit }[] = []
  const sleeps: number[] = []
  let now = 0
  let state: BoxReport = {
    healthy: true,
    onboarding_complete: false,
    ai_connected: false,
    endpoint_id: "e".repeat(64),
    edge_trusted: true,
    members: [],
    devices: [],
    pairing_until: null,
  }
  const gone: string[] = []
  const hosts: (string | null)[] = []
  const cb = new CloudCallback({
    onHost: (host) => void hosts.push(host),
    boxId: BOX,
    version: "1.2.3",
    url: cloud.callback?.url ?? "",
    token: cloud.callback?.token ?? "",
    report: async () => state,
    onGone: async (members) => {
      gone.push(...members)
    },
    onPeople,
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return Response.json(answer, { status: responses.shift() ?? 200 })
    }) as unknown as typeof fetch,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0.5,
  })
  return {
    cb,
    calls,
    sleeps,
    gone,
    hosts,
    advance: (ms: number) => {
      now += ms
    },
    set: (patch: Partial<BoxReport>) => {
      state = { ...state, ...patch }
    },
  }
}

test("the callback posts exactly the agreed body with the bearer token", async () => {
  const r = reporter([])
  expect(await r.cb.tick()).toBe(true)
  const [call] = r.calls
  expect(call?.url).toBe(`${ISS}/api/box/callback`)
  expect(call?.init.method).toBe("POST")
  expect(new Headers(call?.init.headers).get("authorization")).toBe(
    "Bearer callback-token-0123456789",
  )
  expect(JSON.parse(call?.init.body as string)).toEqual({
    box_id: BOX,
    version: "1.2.3",
    healthy: true,
    onboarding_complete: false,
    ai_connected: false,
    endpoint_id: "e".repeat(64),
    edge_trusted: true,
    members: [],
    devices: [],
    pairing_until: null,
    setup_in_app: true,
    members_in_box: false,
  })
})

test("the answer to a report names the members who lost access", async () => {
  const r = reporter([500], { ok: true, gone: ["usr_2", "usr_unknown"] })
  await r.cb.tick()
  expect(r.gone).toEqual([])
  r.set({ members: ["usr_2", "usr_3"] })
  expect(await r.cb.tick()).toBe(true)
  expect(r.gone).toEqual(["usr_2"])
})

test("the people of the Cloud team arrive as a complete list, or not at all", async () => {
  const got: unknown[] = []
  const take: CallbackDeps["onPeople"] = async (people, asOf) => {
    got.push([people.map((p) => p.id), asOf.getTime()])
  }
  const ada = { id: "usr_1", name: "Ada", email: "ada@example.com", role: "owner" }
  const r = reporter([], { people: [ada], gone: ["usr_2"] }, take)
  r.set({ members: ["usr_2"] })
  r.advance(1000)
  await r.cb.tick()
  expect(JSON.parse(r.calls[0]?.init.body as string).members_in_box).toBe(true)
  // Who is missing in the list is gone, so nobody has to say it twice.
  expect([got, r.gone]).toEqual([[[["usr_1"], 1000]], []])
  // Asked for, it does not wait for the next report.
  expect(await r.cb.tick()).toBe(false)
  expect(await r.cb.syncNow()).toBe(true)
  expect(got).toHaveLength(2)

  got.length = 0
  await reporter([], { people: [] }, take).cb.tick()
  expect(got).toEqual([[[], 0]])
  got.length = 0
  // An older control plane, one that is down, and one that sends something unknown.
  await reporter([], { ok: true }, take).cb.tick()
  expect(await reporter([500, 500, 500], { people: [] }, take).cb.syncNow()).toBe(false)
  await reporter([], { people: [ada, { ...ada, role: "boss" }] }, take).cb.tick()
  expect(got).toEqual([])
})

test("the answer to a report names the address of the box", async () => {
  const told = async (host?: string) => {
    const r = reporter([], { ok: true, host })
    await r.cb.tick()
    return r.hosts
  }
  expect(await told("ada.box.example.org")).toEqual(["ada.box.example.org"])
  expect(await told()).toEqual([null])
  expect(await told("https://evil.example/x")).toEqual([null])
})

test("a sync during a report waits and asks again", async () => {
  const r = reporter([], { people: [] }, async () => {})
  const all = await Promise.all([r.cb.tick(), r.cb.syncNow(), r.cb.syncNow()])
  expect(all).toEqual([true, true, true])
  expect(r.calls).toHaveLength(2)
})

test("the callback reports on change and every 5 minutes, not in between", async () => {
  const r = reporter([])
  await r.cb.tick()
  r.advance(60_000)
  expect(await r.cb.tick()).toBe(false)
  r.set({ onboarding_complete: true })
  expect(await r.cb.tick()).toBe(true)
  r.advance(REPORT_EVERY_MS)
  expect(await r.cb.tick()).toBe(true)
  expect(r.calls).toHaveLength(3)
})

test("the callback looks every 5 seconds until the box can be opened, but not forever", async () => {
  const r = reporter([])
  r.set({ healthy: false, edge_trusted: false })
  await r.cb.tick()
  expect(r.cb.nextCheckMs()).toBe(CHECK_STARTING_MS)
  r.set({ healthy: true })
  await r.cb.tick()
  expect(r.cb.nextCheckMs()).toBe(CHECK_STARTING_MS)
  r.set({ edge_trusted: true })
  await r.cb.tick()
  expect(r.cb.nextCheckMs()).toBe(CHECK_EVERY_MS)

  const refused = reporter([401])
  await refused.cb.tick()
  expect(refused.cb.nextCheckMs()).toBe(CHECK_STARTING_MS)
  refused.advance(STARTING_FOR_MS)
  expect(refused.cb.nextCheckMs()).toBe(CHECK_EVERY_MS)
})

test("the callback retries server errors with jitter and gives up on client errors", async () => {
  const r = reporter([503, 502, 200])
  expect(await r.cb.tick()).toBe(true)
  expect(r.calls).toHaveLength(3)
  expect(r.sleeps).toEqual([2000, 4000])
  const denied = reporter([401])
  expect(await denied.cb.tick()).toBe(false)
  expect(denied.calls).toHaveLength(1)
  // Not recorded as sent: the next tick tries again.
  expect(await denied.cb.tick()).toBe(true)
})
