// Operators: the admin procedures answer only ADMIN_EMAILS, suspending stops a customer's boxes
// and blocks starts until lifted; the daily cleanup drops expired rows only.
import { afterEach, describe, expect, test } from "bun:test"
import { loginTokens } from "@workspace/cloud-db"
import { callbackToken } from "./boxes/provision"
import { cleanup } from "./cleanup"
import { setup } from "./testing"

let t: Awaited<ReturnType<typeof setup>>
afterEach(() => t?.close())

const DAY = 86_400_000

/** The worker brings the box up, then it reports ready. */
async function ready(id: string, rpc: Awaited<ReturnType<typeof t.client>>["rpc"]) {
  await t.until(async () => (await rpc.boxes.get({ id })).state === "converging")
  await t.api.request("/api/box/callback", {
    method: "POST",
    headers: {
      authorization: `Bearer ${callbackToken(id, "callback-secret")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      box_id: id,
      version: "0.1.0",
      healthy: true,
      onboarding_complete: true,
      endpoint_id: "e",
    }),
  })
  expect((await rpc.boxes.get({ id })).state).toBe("ready")
}

describe("admin", () => {
  test("only operators get in", async () => {
    t = await setup({ ADMIN_EMAILS: " Ops@Example.org " })
    const customer = await t.client("ada@example.org")
    const ops = await t.client("ops@example.org", { subscription: null })
    expect((await customer.rpc.auth.me()).admin).toBe(false)
    expect((await ops.rpc.auth.me()).admin).toBe(true)
    await expect(customer.rpc.admin.customers({})).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(t.rpcClient().admin.customers({})).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  test("suspending stops the boxes and blocks starts until lifted", async () => {
    t = await setup({ ADMIN_EMAILS: "ops@example.org" })
    const { user, rpc } = await t.client("ada@example.org")
    const ops = (await t.client("ops@example.org", { subscription: null })).rpc
    const box = await rpc.boxes.create({ name: "dev" })
    await ready(box.id, rpc)

    const [found] = await ops.admin.customers({ query: "ada@" })
    expect(found).toMatchObject({ userId: user.id, subscription: "active", boxes: 1 })
    expect(await ops.admin.customers({ query: "%" })).toEqual([])

    const off = await ops.admin.suspend({ userId: user.id, suspended: true, reason: "spam relay" })
    expect(off.suspended).toBe(true)
    expect((await rpc.boxes.get({ id: box.id })).desiredState).toBe("stopped")
    await t.until(async () => (await rpc.boxes.get({ id: box.id })).state === "stopped")
    await expect(rpc.boxes.create({ name: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(rpc.boxes.start({ id: box.id })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(t.lines.some((l) => l.event === "admin.suspended" && l.reason === "spam relay")).toBe(
      true,
    )

    const detail = await ops.admin.customer({ userId: user.id })
    expect(detail.boxes.map((b) => b.id)).toEqual([box.id])
    expect(detail.events.some((e) => e.kind === "billing_stopped")).toBe(true)

    await ops.admin.suspend({ userId: user.id, suspended: false, reason: "cleared" })
    expect((await rpc.boxes.start({ id: box.id })).desiredState).toBe("running")
    await expect(ops.admin.customer({ userId: "usr_missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  }, 30_000)
})

test("cleanup drops what expired a day ago and keeps the rest", async () => {
  t = await setup()
  const now = t.clock.now().getTime()
  const token = (hash: string, expires: number) => ({
    tokenHash: hash,
    email: "ada@example.org",
    expiresAt: new Date(expires),
    createdAt: new Date(expires - 900_000),
  })
  await t.db
    .insert(loginTokens)
    .values([token("old", now - 2 * DAY), token("recent", now - 3_600_000), token("live", now + 1)])
  await cleanup(t.d)
  const left = await t.db.select({ h: loginTokens.tokenHash }).from(loginTokens)
  expect(left.map((r) => r.h).sort()).toEqual(["live", "recent"])
})
