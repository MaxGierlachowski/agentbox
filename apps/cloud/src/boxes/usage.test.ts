// The trial guard stops a trial box above the limits for an hour, leaves paying customers alone.
import { afterEach, expect, test } from "bun:test"
import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { setup } from "../testing"
import { usageGuard } from "./usage"

let t: Awaited<ReturnType<typeof setup>>
afterEach(() => t?.close())

async function runningBox(email: string, subscription: "trialing" | "active") {
  const { rpc } = await t.client(email, { subscription })
  const box = await rpc.boxes.create({ name: "dev" })
  await t.until(async () => (await row(box.id))?.serverId != null)
  // Ready as after the first report; the guard looks only at ready boxes.
  await t.db.update(boxes).set({ state: "ready" }).where(eq(boxes.id, box.id))
  const serverId = (await row(box.id))?.serverId ?? ""
  t.fake.usages.set(serverId, { cpu: 395, egressBytesPerSecond: 1_000 })
  return box.id
}

const row = async (id: string) => (await t.db.select().from(boxes).where(eq(boxes.id, id)))[0]

test("a trial box flat out for an hour is stopped; a paying one is not", async () => {
  t = await setup()
  const trial = await runningBox("trial@example.org", "trialing")
  const paying = await runningBox("paying@example.org", "active")

  await usageGuard(t.d)

  expect((await row(trial))?.desiredState).toBe("stopped")
  expect((await row(paying))?.desiredState).toBe("running")
  expect(t.lines.some((l) => l.event === "trial.auto_stopped" && l.box_id === trial)).toBe(true)
})
