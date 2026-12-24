import { describe, expect, test } from "bun:test"
import type { Box, BoxProgress, Me } from "@workspace/cloud-contract"
import { boxEvents, boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { applyCallback, applyInstallStep } from "../src/boxes/reconcile"
import { BUILD_SECONDS, FAILED_MESSAGES, TRYING_MESSAGES } from "../src/boxes/state"
import { customerWithBox } from "./helpers"

const input = (name: string) => ({ name, location: "fsn1", size: "standard" })
const healthy = { version: "1", healthy: true, onboarding_complete: false, endpoint_id: "e" }

/** Like customerWithBox, but nothing plays the part of the box: the test reports for it. */
async function silentBox(email = "build@example.com") {
  const w = await customerWithBox(email)
  Object.assign(w.t.provider, { kind: "hetzner" })
  const row = async () => {
    const found = await w.t.db.query.boxes.findFirst({ where: eq(boxes.id, w.box.id) })
    if (!found) throw new Error("box missing")
    return found
  }
  const progress = () => w.b.rpc<BoxProgress>("boxes/progress", { id: w.box.id })
  return { ...w, row, progress }
}

describe("reports of a new box", () => {
  test("a slow step cannot take a ready box back into the build", async () => {
    const { t, subscription, row } = await silentBox()
    await subscription("created")
    await t.advance(40)
    const stale = await row()
    await applyCallback(t.ctx, stale, healthy)
    await applyInstallStep(t.ctx, stale, "Firewall and edge")
    expect((await row()).state).toBe("ready")
    const events = await t.db.select().from(boxEvents)
    expect(events.filter((e) => e.kind === "install")).toHaveLength(0)
  })

  test("a healthy report counts even when a step was faster", async () => {
    const { t, subscription, row } = await silentBox()
    await subscription("created")
    await t.advance(40)
    const stale = await row()
    await applyInstallStep(t.ctx, stale, "Google Chrome")
    await applyCallback(t.ctx, stale, healthy)
    expect(await row()).toMatchObject({ state: "ready", setupClaimed: true })
  })

  test("a report of a server that was replaced meanwhile is dropped", async () => {
    const { t, subscription, row } = await silentBox()
    await subscription("created")
    await t.advance(40)
    const stale = await row()
    await t.db.update(boxes).set({ state: "requested", callbackTokenHash: null })
    await applyCallback(t.ctx, stale, healthy)
    expect(await row()).toMatchObject({ state: "requested", setupClaimed: false })
  })

  test("a step that arrives before we saw the server run is not lost", async () => {
    const { t, subscription, row, progress } = await silentBox()
    await subscription("created")
    expect((await row()).state).toBe("provisioning")
    await applyInstallStep(t.ctx, await row(), "Paseo 0.4.1")
    await t.advance(30)
    expect(await progress()).toMatchObject({
      installing: "Coding agents",
      box: { state: "converging" },
    })
  })
})

describe("building", () => {
  test("the server gets its full time to boot after a slow create", async () => {
    const { t, subscription, getBox, progress } = await silentBox()
    t.provider.failNext.create = 5
    await subscription("created")
    expect((await progress()).etaSeconds).toBeNull()
    // 30 s, 1, 2, 4 and 8 minutes between the attempts.
    await t.advance(16 * 60, 5)
    expect(await getBox()).toMatchObject({ state: "booting", error: null })
    expect((await progress()).etaSeconds).toBeGreaterThan(BUILD_SECONDS - 120)
  })

  test("a first build that gets stuck is built again once, without the customer", async () => {
    const { t, subscription, getBox, row } = await silentBox()
    await subscription("created")
    await t.advance(60)
    const first = (await row()).providerServerId
    await t.advance(21 * 60, 30)
    expect(["provisioning", "booting"]).toContain((await getBox()).state)
    expect((await row()).providerServerId).not.toBe(first)
    expect(await t.provider.listByLabel({})).toHaveLength(1)
    await t.advance(25 * 60, 30)
    expect(await getBox()).toMatchObject({
      state: "failed",
      error: FAILED_MESSAGES.setupTimeout,
    })
  })

  test("a rebuild forgets what the old server reported", async () => {
    const { t, b, box, subscription, row, progress } = await silentBox()
    await subscription("created")
    await t.advance(40)
    await applyCallback(t.ctx, await row(), {
      ...healthy,
      onboarding_complete: true,
      ai_connected: true,
      edge_trusted: true,
    })
    await t.provider.destroy((await row()).providerServerId ?? "")
    await t.advance(10)
    await b.rpc("boxes/retry", { id: box.id, confirmName: box.name })
    expect((await progress()).box.setup).toEqual({
      claimed: false,
      aiConnected: false,
      onboardingComplete: false,
    })
    expect(await row()).toMatchObject({ edgeTrusted: false, endpointId: null })
  })
})

describe("no free servers", () => {
  test("nobody is charged for a box that has no place", async () => {
    const { t, b, box } = await customerWithBox()
    type Refusal = { status: number; data: { json: { message: string } } }
    const checkout = () =>
      b.rpc("billing/checkout", { boxId: box.id }).catch((e) => e) as Promise<Refusal>
    t.provider.full = true
    expect(await checkout()).toMatchObject({
      status: 412,
      data: { json: { message: "We have no free servers right now. Nothing was charged." } },
    })
    t.provider.hasCapacity = async () => {
      throw new Error("runner down")
    }
    expect((await checkout()).data.json.message).toStartWith("We cannot reach our servers")
    expect(t.stripe.sessions.size).toBe(0)
  })

  test("a box that keeps its server can be paid for again", async () => {
    const { t, b, box, subscription, makeReady } = await customerWithBox()
    await makeReady()
    await subscription("deleted", { status: "canceled" })
    await t.advance(30)
    t.provider.full = true
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(200)
  })

  test("a paid box waits for a place and is then built", async () => {
    const { t, subscription, getBox } = await customerWithBox()
    t.provider.full = true
    await subscription("created")
    await t.advance(2 * 60 * 60, 60)
    expect(await getBox()).toMatchObject({ state: "provisioning", error: TRYING_MESSAGES.full })
    t.provider.full = false
    await t.advance(120)
    expect(await getBox()).toMatchObject({ state: "ready", error: null })
  })
})

describe("names and orders", () => {
  test("an abandoned second order does not hide the first box", async () => {
    const { b, subscription, makeReady } = await customerWithBox()
    await makeReady()
    await subscription("updated", { status: "active" })
    const second = await b.rpc<Box>("boxes/create", input("second"))
    await b.rpc("billing/checkout", { boxId: second.id })
    expect(await b.rpc<Me>("me")).toMatchObject({ next: "boxes", boxId: null })
  })

  test("the name of a deleted box says that it is still being removed", async () => {
    const { t, b, box, makeReady } = await customerWithBox()
    await makeReady()
    t.provider.failNext.destroy = 1
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    const check = (x: typeof b) => x.rpc("boxes/checkName", { name: box.name })
    expect(await check(b)).toMatchObject({ reason: "Your old box is still being removed." })
    // Nobody else's business.
    const other = await t.signUp("other@example.com")
    expect(await check(other)).toMatchObject({ reason: "This name is taken." })
    await t.advance(60)
    expect(await check(b)).toMatchObject({ available: true })
  })

  test("ordering again does not rename a box that was just paid", async () => {
    const { t, b, box, payWithoutWebhook, getBox } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await payWithoutWebhook()
    // One box during the trial, and that is the paid one.
    expect(await b.rpcStatus("boxes/create", input("renamed"))).toBe(412)
    await t.advance(60)
    expect(await getBox()).toMatchObject({ name: box.name, state: "ready" })
  })
})
