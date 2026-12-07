import { afterEach, expect, test } from "bun:test"
import { jobs } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { claim, enqueue, finish, retry } from "./jobs"
import { setup } from "./testing"

let t: Awaited<ReturnType<typeof setup>>
afterEach(() => t?.close())

const row = async () => (await t.db.select().from(jobs).where(eq(jobs.key, "janitor")))[0]

test("a job enqueued while it runs runs again instead of being lost", async () => {
  t = await setup()
  await enqueue(t.db, t.d, { kind: "janitor", key: "janitor" })
  const job = await claim(t.db, "w1", t.clock.now())
  expect(job?.lockedBy).toBe("w1")
  expect(await claim(t.db, "w2", t.clock.now())).toBeNull()

  await enqueue(t.db, t.d, { kind: "janitor", key: "janitor" })
  if (!job) throw new Error("no job")
  await finish(t.db, job, t.clock.now())
  expect((await row())?.doneAt).toBeNull()

  const again = await claim(t.db, "w2", t.clock.now())
  if (!again) throw new Error("not claimable")
  await finish(t.db, again, t.clock.now())
  expect((await row())?.doneAt).not.toBeNull()
})

test("failures back off and a lost worker's lease expires", async () => {
  t = await setup()
  await enqueue(t.db, t.d, { kind: "janitor", key: "janitor" })
  const job = await claim(t.db, "w1", t.clock.now())
  if (!job) throw new Error("no job")
  expect(await retry(t.db, job, t.clock.now(), "boom")).toBe(1)
  expect(await claim(t.db, "w1", t.clock.now())).toBeNull()
  t.clock.advance(5_000)
  const second = await claim(t.db, "w1", t.clock.now())
  expect(second?.attempts).toBe(1)

  // w1 dies holding it: after the lease anyone may take it.
  expect(await claim(t.db, "w2", t.clock.now())).toBeNull()
  t.clock.advance(5 * 60_000 + 1)
  expect((await claim(t.db, "w2", t.clock.now()))?.lockedBy).toBe("w2")
})

// Needs real connections: PGlite has only one.
test.if(!!process.env.CLOUD_TEST_DATABASE_URL)(
  "concurrent workers never claim the same job",
  async () => {
    t = await setup()
    for (const key of ["a", "b", "c"]) await enqueue(t.db, t.d, { kind: "janitor", key })
    const now = t.clock.now()
    const claimed = await Promise.all(["w1", "w2", "w3", "w4"].map((w) => claim(t.db, w, now)))
    const keys = claimed.flatMap((j) => (j ? [j.key] : []))
    expect(keys.sort()).toEqual(["a", "b", "c"])
  },
)
