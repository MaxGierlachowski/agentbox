import { customers, users } from "@workspace/cloud-db"
import { and, eq, isNull } from "drizzle-orm"
import type { Ctx } from "../ctx"

export interface Mail {
  subject: string
  /** Paragraphs of plain text. */
  text: string[]
}

/** Emails a customer through Resend. Best effort: an email never holds up a box or a payment. */
export async function sendMail(
  ctx: Ctx,
  customerId: string,
  /** The same key within a day sends nothing twice. */
  key: string,
  mail: Mail,
) {
  if (!ctx.cfg.mail) return
  try {
    const [user] = await ctx.db
      .select({ email: users.email })
      .from(customers)
      .innerJoin(users, eq(users.id, customers.userId))
      .where(and(eq(customers.id, customerId), isNull(users.deletedAt)))
      .limit(1)
    if (user) await sendMailTo(ctx, user.email, key, mail)
  } catch (err) {
    console.warn("mail failed", err instanceof Error ? err.name : "unknown")
  }
}

/** Emails any address. Returns whether Resend took it. */
export async function sendMailTo(ctx: Ctx, to: string, key: string, { subject, text }: Mail) {
  const { mail } = ctx.cfg
  if (!mail) return false
  try {
    const res = await ctx.http("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${mail.apiKey}`,
        "content-type": "application/json",
        "user-agent": "agentbox-cloud",
        "idempotency-key": key,
      },
      body: JSON.stringify({
        from: mail.from,
        to: [to],
        subject,
        text: [...text, "Agentbox"].join("\n\n"),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.warn("mail failed", res.status)
    return res.ok
  } catch (err) {
    console.warn("mail failed", err instanceof Error ? err.name : "unknown")
    return false
  }
}
