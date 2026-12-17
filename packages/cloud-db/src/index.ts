import { type AnyD1Database, type DrizzleD1Database, drizzle } from "drizzle-orm/d1"
import * as schema from "./schema"

export * from "./schema"
export { schema }

export type Db = DrizzleD1Database<typeof schema>

/**
 * Drizzle on a D1 binding. Tests and local dev pass the bun:sqlite D1 shim from
 * `@workspace/cloud-db/testing`, so production and tests run the same async code path.
 */
export function createDb(d1: AnyD1Database): Db {
  return drizzle(d1, { schema })
}
