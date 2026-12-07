import { mkdirSync } from "node:fs"
import { SQL } from "bun"
import { sql } from "drizzle-orm"
import { drizzle as bunSql } from "drizzle-orm/bun-sql"
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import { migrations } from "./migrations.gen"
import * as schema from "./schema"

export * from "./schema"
export { schema }

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>
/** A transaction or the database: functions that take one work inside and outside transactions. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db

export interface Database {
  db: Db
  close: () => Promise<void>
}

/**
 * Opens Postgres (`postgres://…` through Bun's built-in driver) or PGlite (`{ pglite: dir }`,
 * in memory without a dir) and applies pending migrations.
 */
export async function createDb(target: string | { pglite?: string }): Promise<Database> {
  let database: Database
  if (typeof target === "string") {
    const client = new SQL(target)
    database = { db: bunSql({ client, schema }) as unknown as Db, close: () => client.close() }
  } else {
    // Loaded only when used: PGlite is for tests and `bun run dev`, never in the binary.
    const { PGlite } = await import("@electric-sql/pglite")
    const { drizzle } = await import("drizzle-orm/pglite")
    if (target.pglite) mkdirSync(target.pglite, { recursive: true })
    const client = new PGlite(target.pglite)
    database = { db: drizzle({ client, schema }) as unknown as Db, close: () => client.close() }
  }
  await migrate(database.db)
  return database
}

/** Any number of api and worker tasks may start at once: an advisory lock serialises them. */
async function migrate(db: Db) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7311)`)
    await tx.execute(
      sql`create table if not exists __migrations (tag text primary key, applied_at timestamptz not null)`,
    )
    const rows = await tx.execute<{ tag: string }>(sql`select tag from __migrations`)
    const applied = new Set(rowsOf<{ tag: string }>(rows).map((r) => r.tag))
    for (const m of migrations) {
      if (applied.has(m.tag)) continue
      for (const statement of m.sql.split("--> statement-breakpoint")) {
        if (statement.trim()) await tx.execute(sql.raw(statement))
      }
      await tx.execute(sql`insert into __migrations (tag, applied_at) values (${m.tag}, now())`)
    }
  })
}

/** Raw `execute` results differ per driver: PGlite returns `{ rows }`, Bun's driver an array. */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  return ((result as { rows?: T[] }).rows ?? []) as T[]
}
