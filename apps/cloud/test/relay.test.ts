import { describe, expect, test } from "bun:test"
import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { sha256Hex } from "../src/lib/crypto"
import { customerWithBox, type TestOptions } from "./helpers"

const TOKEN = "known-callback-token"
const BOX = "a".repeat(64)
const PHONE = "b".repeat(64)
const LAPTOP = "c".repeat(64)

async function reportingBox(options?: TestOptions) {
  const { t, box } = await customerWithBox("owner@example.com", "home-box", options)
  await t.db
    .update(boxes)
    .set({ callbackTokenHash: await sha256Hex(TOKEN), state: "ready" })
    .where(eq(boxes.id, box.id))
  const report = (extra: object = {}) =>
    t.app.request(
      "https://app.test.example/api/box/callback",
      {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          ...{ box_id: box.id, version: "1.2.3", healthy: true, onboarding_complete: true },
          ...{ endpoint_id: BOX, ...extra },
        }),
      },
      t.env,
    )
  /** true: known, false: a guest while pairing, null: refused. */
  const access = async (endpoint: string) => {
    const res = await t.app.request(
      `https://app.test.example/api/relay/access?endpoint=${endpoint}`,
      {},
      t.env,
    )
    return res.status === 200 ? ((await res.json()) as { known: boolean }).known : null
  }
  return { t, box, report, access }
}

describe("relay", () => {
  test("lets in the boxes and exactly their current devices", async () => {
    const { report, access } = await reportingBox()
    expect(await access(BOX)).toBeNull()
    await report({ devices: [PHONE, LAPTOP] })
    expect(await Promise.all([BOX, PHONE, LAPTOP].map(access))).toEqual([true, true, true])
    expect(await access("d".repeat(64))).toBeNull()
    expect(await access("nonsense")).toBeNull()

    await report({ devices: [LAPTOP] })
    expect(await access(PHONE)).toBeNull()
    // A box from before this reports no devices: that removes nobody.
    await report()
    expect(await access(LAPTOP)).toBe(true)
  })

  test("lets in unknown devices only while somebody pairs one", async () => {
    const { t, report, access } = await reportingBox()
    const until = (ms: number) => new Date(t.clock.now + ms).toISOString()
    await report({ devices: [], pairing_until: until(24 * 3600_000) })
    expect(await access(PHONE)).toBe(false)
    // Ten minutes at most, whatever the box says.
    t.clock.now += 11 * 60_000
    expect(await access(PHONE)).toBeNull()

    await report({ devices: [], pairing_until: until(60_000) })
    expect(await access(PHONE)).toBe(false)
    await report({ devices: [], pairing_until: null })
    expect(await access(PHONE)).toBeNull()
  })

  test("refuses a deleted box and its devices", async () => {
    const { t, box, report, access } = await reportingBox()
    await report({ devices: [PHONE] })
    await t.db
      .update(boxes)
      .set({ state: "deleted", deletedAt: t.clock.now })
      .where(eq(boxes.id, box.id))
    expect(await access(BOX)).toBeNull()
    expect(await access(PHONE)).toBeNull()
  })

  test("tells the box which relay to use", async () => {
    const { report } = await reportingBox({ env: { RELAY_URL: "https://relay.test.example" } })
    expect(await (await report()).json()).toMatchObject({
      relay: { url: "https://relay.test.example" },
    })
    const without = await reportingBox()
    expect(await (await without.report()).json()).toMatchObject({ relay: null })
  })
})
