/**
 * Test hook (e2e only, Bun): Stripe is not configured in dev, so this stands in for the
 * `customer.subscription.created` webhook and marks the box's subscription as trialing.
 * The reconciler of the dev server then provisions the box with the fake provider.
 *
 *   bun e2e/start-trial.ts <boxId>
 */
import { Database } from "bun:sqlite"
import { join } from "node:path"

const boxId = process.argv[2]
if (!boxId) throw new Error("usage: start-trial.ts <boxId>")
const db = new Database(
  join(import.meta.dir, "..", "..", "cloud", ".data", process.env.DEV_DB ?? "dev.sqlite"),
)
db.exec("PRAGMA busy_timeout = 5000")
const box = db.query("select customer_id from boxes where id = ?").get(boxId) as {
  customer_id: string
} | null
if (!box) throw new Error(`box ${boxId} not found`)
const now = Date.now()
db.query(
  `insert into subscriptions (id, customer_id, box_id, status, trial_end, current_period_end,
     cancel_at_period_end, status_changed_at, updated_at)
   values (?, ?, ?, 'trialing', ?, ?, 0, ?, ?)`,
).run(
  `sub_e2e_${boxId}`,
  box.customer_id,
  boxId,
  now + 7 * 86_400_000,
  now + 7 * 86_400_000,
  now,
  now,
)
console.log(`trialing: ${boxId}`)
