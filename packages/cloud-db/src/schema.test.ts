import { describe, expect, test } from "bun:test"
import { eq, getTableColumns, getTableName } from "drizzle-orm"
import type { SQLiteTable } from "drizzle-orm/sqlite-core"
import * as schema from "./schema"
import { createTestDb, MIGRATIONS_DIR } from "./testing"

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

  test("existing boxes keep the backend their server is on", async () => {
    const { d1 } = createTestDb()
    const { sqlite } = d1
    const sql = await Bun.file(`${MIGRATIONS_DIR}/0013_backends.sql`).text()
    sqlite.exec("DROP TABLE backend_access; ALTER TABLE boxes DROP COLUMN backend")
    sqlite.exec("INSERT INTO users (id, email, name, created_at) VALUES ('u', 'a@b.c', 'A', 1)")
    sqlite.exec("INSERT INTO customers (id, user_id, created_at) VALUES ('c', 'u', 1)")
    for (const [id, server] of [
      ["simulated", "'srv_abc'"],
      ["real", "'9001'"],
      ["unpaid", "NULL"],
    ])
      sqlite.exec(`INSERT INTO boxes (id, customer_id, name, location, size, state, desired_state,
        provider_server_id, created_at, updated_at, state_changed_at)
        VALUES ('${id}', 'c', '${id}', 'fsn1', 'standard', 'ready', 'running', ${server}, 1, 1, 1)`)
    sqlite.exec(sql)
    expect(sqlite.query("SELECT id, backend FROM boxes ORDER BY id").values()).toEqual([
      ["real", "proxmox"],
      ["simulated", "fake"],
      ["unpaid", null],
    ])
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
