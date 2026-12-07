// Once a day: rows that only ever expire. Sign-in links, sessions, edge codes and claim tokens a
// day past their expiry, and Stripe event ids long past Stripe's retry window (3 days).

import { claimTokens, edgeCodes, loginTokens, sessions, stripeEvents } from "@workspace/cloud-db"
import { lt } from "drizzle-orm"
import type { Deps } from "./deps"

export const CLEANUP_INTERVAL_MS = 24 * 3_600_000
const DAY = 86_400_000

export async function cleanup(d: Deps) {
  const now = d.clock.now().getTime()
  const dayAgo = new Date(now - DAY)
  const monthAgo = new Date(now - 30 * DAY)
  const removed = {
    login_tokens: await d.db
      .delete(loginTokens)
      .where(lt(loginTokens.expiresAt, dayAgo))
      .returning({ k: loginTokens.tokenHash }),
    sessions: await d.db
      .delete(sessions)
      .where(lt(sessions.expiresAt, dayAgo))
      .returning({ k: sessions.id }),
    edge_codes: await d.db
      .delete(edgeCodes)
      .where(lt(edgeCodes.expiresAt, dayAgo))
      .returning({ k: edgeCodes.codeHash }),
    claim_tokens: await d.db
      .delete(claimTokens)
      .where(lt(claimTokens.expiresAt, dayAgo))
      .returning({ k: claimTokens.jti }),
    stripe_events: await d.db
      .delete(stripeEvents)
      .where(lt(stripeEvents.createdAt, monthAgo))
      .returning({ k: stripeEvents.id }),
  }
  d.log.info(
    "cleanup.done",
    Object.fromEntries(Object.entries(removed).map(([table, rows]) => [table, rows.length])),
  )
}
