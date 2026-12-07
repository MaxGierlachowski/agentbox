import { describe, expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { createDb, jobs, rowsOf, users } from "./index"
import { migrations } from "./migrations.gen"

describe("cloud-db on PGlite", () => {
  test("migrations apply once and the schema works", async () => {
    const { db, close } = await createDb({})
    const applied = rowsOf<{ tag: string }>(await db.execute("select tag from __migrations"))
    expect(applied.map((r) => r.tag)).toEqual(migrations.map((m) => m.tag))

    const at = new Date("2026-12-07T10:00:00Z")
    await db.insert(users).values({ id: "usr_1", email: "ada@example.org", createdAt: at })
    const [row] = await db.select().from(users).where(eq(users.id, "usr_1"))
    expect(row?.createdAt.toISOString()).toBe(at.toISOString())
    await close()
  })

  test("a due job can be claimed with FOR UPDATE SKIP LOCKED", async () => {
    const { db, close } = await createDb({})
    const at = new Date("2026-12-07T10:00:00Z")
    await db
      .insert(jobs)
      .values({ id: "job_1", key: "janitor", kind: "janitor", runAt: at, createdAt: at })
    const claimed = await db.transaction((tx) =>
      tx.select().from(jobs).limit(1).for("update", { skipLocked: true }),
    )
    expect(claimed.map((j) => j.key)).toEqual(["janitor"])
    await close()
  })
})

// Set CLOUD_TEST_DATABASE_URL to a throwaway Postgres to run these through Bun's driver.
const url = process.env.CLOUD_TEST_DATABASE_URL ?? ""
test.if(!!url)("Postgres: tasks starting together migrate once", async () => {
  const all = await Promise.all([createDb(url), createDb(url), createDb(url)])
  const rows = rowsOf<{ n: number }>(
    await all[0]?.db.execute("select count(*)::int as n from __migrations"),
  )
  expect(rows[0]?.n).toBe(migrations.length)
  await Promise.all(all.map((d) => d.close()))
})
