// The operator view (D2): find a customer, read their boxes and timeline, suspend or lift a
// suspension. Operators are the addresses in ADMIN_EMAILS. Nothing here opens a customer's box:
// suspending only stops the boxes (billing/service.ts `enforce`), the disks stay.

import type { AdminCustomer } from "@workspace/cloud-contract"
import { boxEvents, boxes, customers, users } from "@workspace/cloud-db"
import { desc, eq, ilike, inArray } from "drizzle-orm"
import type { User } from "./api/session"
import { enforce } from "./billing/service"
import { BoxError, boxesUsed, customerFor, subscriptionOf, toBox } from "./boxes/service"
import type { Deps } from "./deps"

export const isAdmin = (d: Deps, email: string) =>
  d.config.adminEmails.includes(email.toLowerCase())

async function userById(d: Deps, userId: string) {
  const [user] = await d.db.select().from(users).where(eq(users.id, userId))
  if (!user) throw new BoxError("NOT_FOUND", "No such customer.")
  return user
}

async function summarize(d: Deps, user: User): Promise<AdminCustomer> {
  const [customer] = await d.db.select().from(customers).where(eq(customers.userId, user.id))
  const sub = customer ? await subscriptionOf(d, customer.id) : null
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt.toISOString(),
    subscription: sub?.status ?? null,
    suspended: customer?.abuseFlag ?? false,
    trialUsed: customer?.trialUsed ?? false,
    boxes: customer ? await boxesUsed(d.db, customer.id) : 0,
  }
}

/** The 50 newest customers whose address contains `query`. */
export async function findCustomers(d: Deps, query = "") {
  const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`
  const rows = await d.db
    .select()
    .from(users)
    .where(query ? ilike(users.email, pattern) : undefined)
    .orderBy(desc(users.createdAt))
    .limit(50)
  return Promise.all(rows.map((u) => summarize(d, u)))
}

export async function customerDetail(d: Deps, userId: string) {
  const user = await userById(d, userId)
  const [customer] = await d.db.select().from(customers).where(eq(customers.userId, user.id))
  const rows = customer
    ? await d.db
        .select()
        .from(boxes)
        .where(eq(boxes.customerId, customer.id))
        .orderBy(desc(boxes.createdAt))
    : []
  const events = rows.length
    ? await d.db
        .select()
        .from(boxEvents)
        .where(
          inArray(
            boxEvents.boxId,
            rows.map((r) => r.id),
          ),
        )
        .orderBy(desc(boxEvents.id))
        .limit(100)
    : []
  return {
    customer: await summarize(d, user),
    boxes: rows.map(toBox),
    events: events.map((e) => ({
      boxId: e.boxId,
      at: e.at.toISOString(),
      kind: e.kind,
      fromState: e.fromState,
      toState: e.toState,
      message: e.message,
    })),
  }
}

/** Suspends (boxes stop, nothing starts, no new trial) or lifts it (the customer starts again). */
export async function setSuspended(
  d: Deps,
  admin: User,
  userId: string,
  suspended: boolean,
  reason: string,
) {
  const user = await userById(d, userId)
  const customer = await customerFor(d, user.id)
  await d.db.update(customers).set({ abuseFlag: suspended }).where(eq(customers.id, customer.id))
  d.log.warn(suspended ? "admin.suspended" : "admin.unsuspended", {
    admin_id: admin.id,
    customer_id: customer.id,
    reason,
  })
  if (suspended) await enforce(d, customer.id)
  return summarize(d, user)
}
