import { describe, expect, test } from "bun:test"
import { eq, getTableColumns, getTableName } from "drizzle-orm"
import type { SQLiteTable } from "drizzle-orm/sqlite-core"
import * as schema from "./schema"
import { createTestDb } from "./testing"

const tables = (Object.values(schema) as unknown[]).filter(
  (v): v is SQLiteTable => typeof v === "object" && v !== null && "getSQL" in v,
)

describe("migrations", () => {
  test("every drizzle column exists in the SQL migrations", () => {
    const { d1 } = createTestDb()
    expect(tables.length).toBeGreaterThan(10)
    for (const table of tables) {
      const name = getTableName(table)
      const cols = d1.sqlite
        .query<{ name: string }, []>(`PRAGMA table_info(${name})`)
        .all()
        .map((c) => c.name)
      expect(cols.length).toBeGreaterThan(0)
      for (const col of Object.values(getTableColumns(table))) expect(cols).toContain(col.name)
      expect(cols.length).toBe(Object.keys(getTableColumns(table)).length)
    }
  })

  test("drizzle works through the D1 shim", async () => {
    const { db } = createTestDb()
    await db
      .insert(schema.users)
      .values({ id: "u1", email: "a@example.com", name: "A", createdAt: 1 })
    const row = await db.query.users.findFirst({ where: eq(schema.users.id, "u1") })
    expect(row?.emailVerified).toBe(false)
    const updated = await db
      .update(schema.users)
      .set({ name: "B" })
      .where(eq(schema.users.id, "u1"))
      .returning()
    expect(updated[0]?.name).toBe("B")
    const res = await db.delete(schema.users).where(eq(schema.users.id, "u1")).run()
    expect(res.meta.changes).toBe(1)
  })

  test("box names are unique among live boxes only", async () => {
    const { db } = createTestDb()
    await db
      .insert(schema.users)
      .values({ id: "u1", email: "a@example.com", name: "A", createdAt: 1 })
    await db.insert(schema.customers).values({ id: "c1", userId: "u1", createdAt: 1 })
    const box = (id: string, deletedAt: number | null) => ({
      id,
      customerId: "c1",
      name: "same",
      location: "fsn1",
      size: "standard",
      state: "requested",
      desiredState: "running",
      createdAt: 1,
      updatedAt: 1,
      stateChangedAt: 1,
      deletedAt,
    })
    await db.insert(schema.boxes).values(box("b1", 5))
    await db.insert(schema.boxes).values(box("b2", null))
    await expect(db.insert(schema.boxes).values(box("b3", null)).run()).rejects.toThrow()
  })
})
