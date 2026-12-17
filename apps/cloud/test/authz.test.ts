import { describe, expect, test } from "bun:test"
import type { Box } from "@workspace/cloud-contract"
import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { setup, stripeEnv } from "./helpers"

/** Every procedure that takes a box id, with an input for it (S7). */
const BOX_PROCEDURES: [string, (id: string) => object][] = [
  ["boxes/get", (id) => ({ id })],
  ["boxes/progress", (id) => ({ id })],
  ["boxes/start", (id) => ({ id })],
  ["boxes/stop", (id) => ({ id })],
  ["boxes/retry", (id) => ({ id })],
  ["boxes/delete", (id) => ({ id, confirmName: "alice-box" })],
  ["boxes/openUrl", (id) => ({ id })],
  ["billing/checkout", (id) => ({ boxId: id })],
]

describe("authorization", () => {
  test("user B can neither read nor act on user A's box", async () => {
    const t = await setup({ env: stripeEnv })
    const alice = await t.signUp("alice@example.com")
    const bob = await t.signUp("bob@example.com")
    const box = await alice.rpc<Box>("boxes/create", {
      name: "alice-box",
      location: "fsn1",
      size: "standard",
    })
    await t.db.update(boxes).set({ state: "failed", error: "x" }).where(eq(boxes.id, box.id))
    const before = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })

    for (const [path, input] of BOX_PROCEDURES) {
      const status = await bob.rpcStatus(path, input(box.id))
      expect({ path, status }).toEqual({ path, status: 404 })
    }
    expect(await bob.rpc<Box[]>("boxes/list")).toEqual([])
    expect(await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })).toEqual(before)
    expect(t.outbound.filter((c) => c.url.includes("stripe"))).toHaveLength(0)

    // Alice still can.
    expect(await alice.rpcStatus("boxes/get", { id: box.id })).toBe(200)
    expect((await alice.rpc<Box[]>("boxes/list")).map((b) => b.id)).toEqual([box.id])
  })

  test("user B cannot revoke A's sessions or remove A's passkeys", async () => {
    const t = await setup()
    const alice = await t.signUp("alice@example.com")
    const bob = await t.signUp("bob@example.com")
    const [aliceSession] = await alice.rpc<{ id: string }[]>("account/sessions")
    const [alicePasskey] = await alice.rpc<{ id: string }[]>("account/passkeys")
    expect(await bob.rpcStatus("account/revokeSession", { id: aliceSession?.id })).toBe(404)
    expect(await bob.rpcStatus("account/removePasskey", { id: alicePasskey?.id })).toBe(404)
    expect(await alice.rpcStatus("me")).toBe(200)
    expect(await bob.rpc<unknown[]>("account/sessions")).toHaveLength(1)
  })

  test("unknown ids answer the same as foreign ones", async () => {
    const t = await setup()
    const bob = await t.signUp("bob@example.com")
    expect(await bob.rpcStatus("boxes/get", { id: "box_doesnotexist" })).toBe(404)
  })
})
