import { Database, type SQLQueryBindings } from "bun:sqlite"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createDb, type Db } from "./index"

export const MIGRATIONS_DIR = join(import.meta.dir, "..", "migrations")

/**
 * Applies `migrations/*.sql` in order, like `wrangler d1 migrations apply` (same bookkeeping
 * table name, so a dev database can also be inspected with wrangler tooling).
 */
export function applyMigrations(sqlite: Database, dir = MIGRATIONS_DIR) {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL)",
  )
  const applied = new Set(
    sqlite
      .query<{ name: string }, []>("SELECT name FROM d1_migrations")
      .all()
      .map((r) => r.name),
  )
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  for (const file of files) {
    if (applied.has(file)) continue
    sqlite.transaction(() => {
      sqlite.exec(readFileSync(join(dir, file), "utf8"))
      sqlite
        .query("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)")
        .run(file, new Date().toISOString())
    })()
  }
}

type Params = SQLQueryBindings[]

const toParams = (values: unknown[]): Params =>
  values.map((v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v)) as Params

/** The subset of the D1 API that drizzle-orm/d1 and our code use, backed by bun:sqlite. */
class ShimStatement {
  constructor(
    private readonly sqlite: Database,
    private readonly sql: string,
    private readonly params: Params = [],
  ) {}

  bind(...values: unknown[]) {
    return new ShimStatement(this.sqlite, this.sql, toParams(values))
  }

  async all<T = Record<string, unknown>>() {
    return this.allSync<T>()
  }

  allSync<T>() {
    const results = this.sqlite.query(this.sql).all(...this.params) as T[]
    return { results, success: true as const, meta: { changes: 0 } }
  }

  async first<T = Record<string, unknown>>(column?: string) {
    const row = this.sqlite.query(this.sql).get(...this.params) as Record<string, unknown> | null
    if (!row) return null
    return (column ? row[column] : row) as T
  }

  async run() {
    const r = this.sqlite.query(this.sql).run(...this.params)
    return {
      results: [],
      success: true as const,
      meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) },
    }
  }

  async raw<T = unknown[]>() {
    return this.sqlite.query(this.sql).values(...this.params) as T[]
  }
}

export class SqliteD1 {
  constructor(readonly sqlite: Database) {}

  prepare(sql: string) {
    return new ShimStatement(this.sqlite, sql)
  }

  async batch(statements: ShimStatement[]) {
    return this.sqlite.transaction(() => statements.map((s) => s.allSync()))()
  }

  async exec(sql: string) {
    this.sqlite.exec(sql)
    return { count: 1, duration: 0 }
  }
}

/** Opens (or creates) a SQLite database, applies migrations and wraps it as a D1 binding. */
export function openSqliteD1(path = ":memory:") {
  const sqlite = new Database(path, { create: true })
  sqlite.exec("PRAGMA foreign_keys = ON")
  if (path !== ":memory:") sqlite.exec("PRAGMA journal_mode = WAL")
  applyMigrations(sqlite)
  return new SqliteD1(sqlite)
}

/** A fresh in-memory database for tests: `{ d1, db }`. */
export function createTestDb(): { d1: SqliteD1; db: Db } {
  const d1 = openSqliteD1()
  return { d1, db: createDb(d1 as never) }
}
