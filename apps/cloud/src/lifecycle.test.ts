// The whole box lifecycle on the fake provider with an injected clock (cloud.md §4).
import { afterEach, describe, expect, test } from "bun:test"
import { CLAIM_TOKEN_FILE, verifyClaimToken } from "@workspace/box-cloud"
import { boxEvents, boxes, claimTokens, images, jobs } from "@workspace/cloud-db"
import { asc, eq } from "drizzle-orm"
import { janitor } from "./boxes/janitor"
import { BOOT_TIMEOUT_MS } from "./boxes/reconcile"
import { MAX_RETRIES } from "./boxes/state"
import { BOX_ID_LABEL, BOX_ROLE_LABEL } from "./provider/provider"
import { APP_URL, setup } from "./testing"

type T = Awaited<ReturnType<typeof setup>>
let t: T
afterEach(() => t?.close())

const box = async (id: string) => (await t.db.select().from(boxes).where(eq(boxes.id, id)))[0]
const stateIs = (id: string, state: string) => async () => (await box(id))?.state === state
const events = async (id: string) =>
  (
    await t.db.select().from(boxEvents).where(eq(boxEvents.boxId, id)).orderBy(asc(boxEvents.id))
  ).map((e) => (e.kind === "state" ? `${e.fromState}→${e.toState}` : e.kind))

/** The two files cloud-init writes that matter here, read back from the user data. */
function fromUserData(userData: string) {
  const file = (path: string) =>
    userData.split(`  - path: ${path}\n`)[1]?.split("content: |\n")[1]?.split("\n")[0]?.trim() ?? ""
  return { claim: file(CLAIM_TOKEN_FILE), callback: file("/run/agentbox/callback.token") }
}

async function report(boxId: string, token: string, extra: Record<string, unknown> = {}) {
  return t.api.request("/api/box/callback", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      box_id: boxId,
      version: "0.1.0",
      healthy: true,
      onboarding_complete: false,
      endpoint_id: "box-endpoint",
      ...extra,
    }),
  })
}

/** Creates a box and brings it to ready the way a real box does: boot, then call back. */
async function readyBox(rpc: Awaited<ReturnType<T["client"]>>["rpc"], name = "dev") {
  const created = await rpc.boxes.create({ name })
  await t.until(stateIs(created.id, "converging"))
  const server = t.fake.servers.get((await box(created.id))?.serverId ?? "")
  if (!server) throw new Error("no server")
  const res = await report(created.id, fromUserData(server.userData).callback)
  expect(res.status).toBe(200)
  return { id: created.id, server }
}

describe("box lifecycle", () => {
  test("create → ready through the callback, with a verifiable claim token", async () => {
    t = await setup()
    const { rpc, user } = await t.client()
    const created = await rpc.boxes.create({ name: "dev", location: "nbg1" })
    expect(created).toMatchObject({ state: "requested", desiredState: "running", location: "nbg1" })

    await t.until(stateIs(created.id, "converging"))
    const row = await box(created.id)
    const server = t.fake.servers.get(row?.serverId ?? "")
    expect(server).toMatchObject({
      name: `box-${created.slug}`,
      location: "nbg1",
      serverType: "cx33",
      image: "ubuntu-24.04",
      labels: { [BOX_ROLE_LABEL]: "box", [BOX_ID_LABEL]: created.id },
    })
    const ud = server?.userData ?? ""
    expect(ud).toContain(`box_id = "${created.id}"`)
    expect(ud).toContain(`url = "${APP_URL}/api/box/callback"`)
    expect(ud).toContain("--trusted-device edge-endpoint")
    expect(ud).toContain("install.sh")

    const files = fromUserData(ud)
    const claims = await verifyClaimToken(files.claim, {
      boxId: created.id,
      publicKeys: [t.keys.claim.publicKey],
      at: Math.floor(t.clock.now().getTime() / 1000),
    })
    expect(claims).toMatchObject({ sub: user.id, email: "ada@example.org" })
    const [jti] = await t.db.select().from(claimTokens).where(eq(claimTokens.jti, claims.jti))
    expect(jti?.usedAt).toBeNull()

    await expect(rpc.boxes.open({ id: created.id })).rejects.toThrow("not ready")
    expect((await report(created.id, files.callback)).status).toBe(200)

    const ready = await rpc.boxes.get({ id: created.id })
    expect(ready).toMatchObject({
      state: "ready",
      agentboxVersion: "0.1.0",
      healthy: true,
      onboardingComplete: false,
    })
    expect((await box(created.id))?.endpointId).toBe("box-endpoint")
    const [used] = await t.db.select().from(claimTokens).where(eq(claimTokens.jti, claims.jti))
    expect(used?.usedAt).not.toBeNull()
    expect(await rpc.boxes.open({ id: created.id })).toEqual({
      url: `https://${created.slug}.box.example.test/`,
    })

    // Settled: the reconcile job is done once it sees the box ready.
    await t.until(async () => {
      const [job] = await t.db.select().from(jobs).where(eq(jobs.boxId, created.id))
      return job?.doneAt != null
    })
    expect(await events(created.id)).toEqual([
      "created",
      "requested→provisioning",
      "provisioning→booting",
      "booting→converging",
      "converging→ready",
    ])

    await report(created.id, files.callback, { onboarding_complete: true, version: "0.1.1" })
    expect(await rpc.boxes.get({ id: created.id })).toMatchObject({
      onboardingComplete: true,
      agentboxVersion: "0.1.1",
    })
    expect((await events(created.id)).slice(-2)).toEqual(["version", "onboarding_complete"])
  })

  test("the callback rejects bad bodies and other boxes' tokens", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const a = await readyBox(rpc, "a")
    const b = await rpc.boxes.create({ name: "b" })
    const tokenA = fromUserData(a.server.userData).callback
    expect((await report(b.id, tokenA)).status).toBe(401)
    expect((await report(a.id, "nope")).status).toBe(401)
    expect((await report("box_unknown", tokenA)).status).toBe(401)
    const bad = await t.api.request("/api/box/callback", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ box_id: a.id }),
    })
    expect(bad.status).toBe(400)
  })

  test("stop and start follow the server's power state", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const { id, server } = await readyBox(rpc)

    expect((await rpc.boxes.start({ id })).state).toBe("ready")
    expect((await rpc.boxes.stop({ id })).desiredState).toBe("stopped")
    await t.until(stateIs(id, "stopped"))
    expect(t.fake.servers.get(server.id)?.status).toBe("off")

    await rpc.boxes.start({ id })
    await t.until(stateIs(id, "ready"))
    expect(t.fake.servers.get(server.id)?.status).toBe("running")
    expect((await events(id)).slice(-4)).toEqual([
      "desired_stopped",
      "ready→stopped",
      "desired_running",
      "stopped→ready",
    ])
  })

  test("delete destroys the server and hides the box", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const { id } = await readyBox(rpc)
    await rpc.boxes.delete({ id })
    await t.until(stateIs(id, "deleted"))
    expect(t.fake.servers.size).toBe(0)
    expect(await rpc.boxes.list()).toEqual([])
    await expect(rpc.boxes.get({ id })).rejects.toThrow("No such box")
    expect((await events(id)).slice(-3)).toEqual([
      "desired_deleted",
      "ready→destroying",
      "destroying→deleted",
    ])
  })

  test("a box deleted while it boots never leaves a server behind", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const created = await rpc.boxes.create({ name: "dev" })
    await t.until(stateIs(created.id, "booting"))
    await expect(rpc.boxes.stop({ id: created.id })).rejects.toThrow("cannot be stopped")
    await rpc.boxes.delete({ id: created.id })
    await t.until(stateIs(created.id, "deleted"))
    expect(t.fake.servers.size).toBe(0)
  })

  test("a boot that hangs is retried three times, then the server is destroyed", async () => {
    t = await setup()
    t.fake.hangBoots = true
    const { rpc } = await t.client()
    const created = await rpc.boxes.create({ name: "dev" })
    await t.until(async () => {
      const b = await box(created.id)
      return b?.state === "failed" && b.failures > MAX_RETRIES && t.fake.servers.size === 0
    }, BOOT_TIMEOUT_MS / 4)

    expect(t.fake.created).toHaveLength(MAX_RETRIES + 1)
    const failed = await rpc.boxes.get({ id: created.id })
    expect(failed).toMatchObject({ state: "failed", lastError: expect.stringContaining("boot") })
    const kinds = await events(created.id)
    expect(kinds.filter((k) => k === "booting→failed")).toHaveLength(MAX_RETRIES + 1)
    expect(kinds.filter((k) => k === "failed→requested")).toHaveLength(MAX_RETRIES)
    expect(kinds.at(-1)).toBe("gave_up")
    const alarms = t.lines.filter((l) => l.level === "error" && l.event === "box.failed")
    expect(alarms).toHaveLength(MAX_RETRIES + 1)
    expect(alarms[0]).toMatchObject({ box_id: created.id })

    // Given up: nothing else happens until the customer deletes it.
    t.clock.advance(3600_000)
    await t.until(() => true)
    expect(t.fake.created).toHaveLength(MAX_RETRIES + 1)
    await rpc.boxes.delete({ id: created.id })
    await t.until(stateIs(created.id, "deleted"))
  })

  test("provider errors are retried with backoff and recorded on the job", async () => {
    t = await setup()
    t.fake.failNext("create")
    t.fake.failNext("create")
    const { rpc } = await t.client()
    const created = await rpc.boxes.create({ name: "dev" })
    await t.until(async () => {
      const [job] = await t.db.select().from(jobs).where(eq(jobs.boxId, created.id))
      return job?.attempts === 1
    }, 1_000)
    const [job] = await t.db.select().from(jobs).where(eq(jobs.boxId, created.id))
    expect(job?.lastError).toContain("injected failure")
    await t.until(stateIs(created.id, "converging"))
    expect(t.fake.created).toHaveLength(1)
    expect((await box(created.id))?.failures).toBe(0)
  })

  test("a server type that is sold out falls through to the next", async () => {
    t = await setup()
    t.fake.unavailableTypes.add("cx33")
    const { rpc } = await t.client()
    const created = await rpc.boxes.create({ name: "dev" })
    await t.until(stateIs(created.id, "booting"))
    expect(t.fake.created[0]?.serverType).toBe("cpx32")
  })

  test("a release snapshot is used when there is one for the location", async () => {
    t = await setup({ AGENTBOX_RELEASE: "0.1.0" })
    await t.db.insert(images).values({
      id: "img_1",
      release: "0.1.0",
      location: "fsn1",
      snapshotId: "424242",
      createdAt: t.clock.now(),
    })
    const { rpc } = await t.client()
    const created = await rpc.boxes.create({ name: "dev" })
    await t.until(stateIs(created.id, "booting"))
    expect(t.fake.created[0]?.image).toBe("424242")
    expect(t.fake.created[0]?.userData).not.toContain("install.sh")
    expect((await box(created.id))?.image).toBe("424242")
  })

  test("a baked snapshot is found by its labels and remembered", async () => {
    t = await setup({ AGENTBOX_RELEASE: "0.1.0" })
    t.fake.images.set("555", { [BOX_ROLE_LABEL]: "image", "agentbox-release": "0.0.9" })
    t.fake.images.set("777", { [BOX_ROLE_LABEL]: "image", "agentbox-release": "0.1.0" })
    const { rpc } = await t.client()
    const created = await rpc.boxes.create({ name: "dev" })
    await t.until(stateIs(created.id, "booting"))
    expect(t.fake.created[0]?.image).toBe("777")
    const [row] = await t.db.select().from(images)
    expect(row).toMatchObject({ release: "0.1.0", location: "fsn1", snapshotId: "777" })
  })
})

describe("janitor", () => {
  test("deletes servers with the box label but no box", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const { id, server } = await readyBox(rpc)
    const orphan = await t.fake.create({
      name: "box-ghost",
      serverTypes: ["cx33"],
      location: "fsn1",
      image: "ubuntu-24.04",
      labels: { [BOX_ROLE_LABEL]: "box", [BOX_ID_LABEL]: "box_ghost" },
      userData: "",
    })
    const unrelated = await t.fake.create({
      name: "other",
      serverTypes: ["cx33"],
      location: "fsn1",
      image: "ubuntu-24.04",
      labels: {},
      userData: "",
    })
    await janitor(t.d)
    expect([...t.fake.servers.keys()].sort()).toEqual([server.id, unrelated.id].sort())
    expect(t.fake.servers.has(orphan.id)).toBe(false)
    expect((await box(id))?.state).toBe("ready")
  })

  test("a box whose server vanished fails and is provisioned again", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const { id, server } = await readyBox(rpc)
    t.fake.servers.delete(server.id)
    t.clock.advance(1_000)
    await janitor(t.d)
    expect((await box(id))?.state).toBe("failed")
    await t.until(stateIs(id, "converging"))
    expect((await box(id))?.serverId).not.toBe(server.id)
    expect((await events(id)).slice(-5)).toEqual([
      "ready→failed",
      "failed→requested",
      "requested→provisioning",
      "provisioning→booting",
      "booting→converging",
    ])
  })

  test("runs every 10 minutes from the job queue", async () => {
    t = await setup()
    const { ensureJanitor } = await import("./worker")
    await ensureJanitor(t.d)
    await t.until(() => true)
    const runs = () => t.lines.filter((l) => l.event === "janitor.done").length
    expect(runs()).toBe(1)
    t.clock.advance(9 * 60_000)
    await t.until(() => true)
    expect(runs()).toBe(1)
    t.clock.advance(60_000)
    await t.until(() => true)
    expect(runs()).toBe(2)
  })
})

describe("quota", () => {
  test("three boxes per customer, one during the trial", async () => {
    t = await setup()
    const { rpc } = await t.client()
    for (const name of ["a", "b", "c"]) await rpc.boxes.create({ name })
    await expect(rpc.boxes.create({ name: "d" })).rejects.toThrow("3 boxes")
    expect(await rpc.billing.status()).toMatchObject({ boxQuota: 3, boxesUsed: 3 })

    const other = await t.client("bob@example.org", { subscription: "trialing" })
    await other.rpc.boxes.create({ name: "a" })
    await expect(other.rpc.boxes.create({ name: "b" })).rejects.toThrow("1 box at a time")
    // Other customers' boxes are invisible.
    expect((await other.rpc.boxes.list()).map((b) => b.name)).toEqual(["a"])
  })

  test("the api needs a session", async () => {
    t = await setup()
    const res = await t.api.request("/api/rpc/boxes/list")
    expect(res.status).toBe(401)
    const forged = await t.api.request("/api/rpc/boxes/create", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ json: { name: "x" } }),
    })
    expect(forged.status).toBe(403)
    expect((await t.api.request("/healthz")).status).toBe(200)
  })
})
