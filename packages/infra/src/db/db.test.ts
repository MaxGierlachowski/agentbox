import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { openDb, schema } from "./index"
import { migrations } from "./migrations.gen"

test("migrations apply and are idempotent", () => {
  const path = `/tmp/agentbox-db-test-${crypto.randomUUID()}.db`
  const db = openDb(path)
  db.insert(schema.runs)
    .values({
      id: "r1",
      workspace: "ws",
      kind: "apply",
      status: "running",
      actor: "test",
      startedAt: new Date().toISOString(),
    })
    .run()
  db.insert(schema.runEvents)
    .values({ runId: "r1", seq: 0, type: "run.started", payload: { a: 1 }, at: "now" })
    .run()

  const again = openDb(path)
  const events = again.select().from(schema.runEvents).where(eq(schema.runEvents.runId, "r1")).all()
  expect(events).toHaveLength(1)
  expect(events[0]?.payload).toEqual({ a: 1 })
})

test("a box from before the team keeps everybody who had access, each as their own person", () => {
  const path = `/tmp/agentbox-db-test-${crypto.randomUUID()}.db`
  const old = new Database(path, { create: true })
  old.exec("CREATE TABLE __migrations (tag TEXT PRIMARY KEY, applied_at TEXT NOT NULL)")
  for (const { tag, sql } of migrations.slice(0, 4)) {
    old.exec(sql.replaceAll("--> statement-breakpoint", ""))
    old.query("INSERT INTO __migrations VALUES (?, 'now')").run(tag)
  }
  old.exec(`
    INSERT INTO users (id, email, name, password_hash, role, auth_provider, external_id, created_at)
      VALUES ('u1', 'ada@example.com', 'Ada', 'hash', 'owner', 'cloud', 'cloud-ada', 1);
    INSERT INTO devices (id, user_id, name, kind, iroh_id, created_at, member, member_name, revoked_at) VALUES
      ('d1', 'u1', 'Mac', 'laptop', 'i1', 1, NULL, NULL, NULL),
      ('d2', 'u1', 'iPhone', 'phone', 'i2', 5, 'cloud-ben', 'Ben', NULL),
      ('d3', 'u1', 'iPad', 'phone', 'i3', 7, 'cloud-ben', 'Ben', NULL),
      ('d4', 'u1', 'Old', 'phone', 'i4', 7, 'cloud-gone', 'Gone', 9);
    INSERT INTO sessions (id, login, created_at, expires_at) VALUES ('s1', 'ada@example.com', 1, 2);
    INSERT INTO pairings (id, code_hash, kind, expires_at, member) VALUES
      ('p1', 'h1', 'phone', 9, NULL), ('p2', 'h2', 'phone', 9, 'cloud-ben');
  `)
  old.close()

  const db = openDb(path)
  const people = db.select().from(schema.users).all()
  expect(people).toHaveLength(2)
  expect(people[0]).toMatchObject({ id: "u1", role: "owner", passwordHash: "hash", rights: null })
  const ben = { name: "Ben", role: "member", externalId: "cloud-ben", authProvider: "cloud" }
  expect(people[1]).toMatchObject({ ...ben, projects: null, removedAt: null, roleSetHere: false })
  const id = people[1]?.id
  const owners = db.select().from(schema.devices).all()
  expect(owners.map((d) => [d.id, d.userId])).toEqual([
    ["d1", "u1"],
    ["d2", id],
    ["d3", id],
    ["d4", "u1"],
  ] as [string, string][])
  expect(db.select().from(schema.sessions).get()?.userId).toBe("u1")
  expect(db.select().from(schema.pairings).all()).toMatchObject([{ id: "p1", userId: "u1" }])
})
