import { customers, users } from "@workspace/cloud-db"
import { and, eq, isNull } from "drizzle-orm"
import type { Ctx } from "../ctx"

export interface Mail {
  subject: string
  /** Paragraphs of plain text. */
  text: string[]
  /** The one thing to do next. */
  button: { label: string; url: string }
  /** Small print below the button. */
  note?: string
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** Addresses as links of our own: mail apps turn them into dark blue ones otherwise. */
const withLinks = (text: string) =>
  text.replace(
    /[^\s()<>&;]+@[^\s()<>&;]+\.[a-z]+/gi,
    '<a href="mailto:$&" style="color:#a3a1ff">$&</a>',
  )

/** The same look as the emails of the sign in (Logto): tables and inline styles, as mail clients need. */
function html({ subject, text, button, note }: Mail) {
  const paragraphs = text
    .map((p) => `<p style="margin:0 0 12px">${withLinks(escapeHtml(p))}</p>`)
    .join("")
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="dark"><title>${escapeHtml(subject)}</title></head><body style="margin:0;background:#07070a"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#07070a"><tr><td align="center" style="padding:40px 16px;font:15px/1.6 Geist,Inter,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#9d9da8"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px"><tr><td style="padding:0 4px 20px;font-size:22px;font-weight:700;letter-spacing:-0.5px;color:#f4f4f6">agentbox</td></tr><tr><td bgcolor="#111115" style="padding:32px 28px;border:1px solid #212127;border-top:3px solid #7c7aff;border-radius:14px"><h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;letter-spacing:-0.5px;color:#f4f4f6">${escapeHtml(subject)}</h1>${paragraphs}<p style="margin:24px 0 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#615fff;color:#ffffff;font-weight:600;text-decoration:none">${escapeHtml(button.label)}</a></p>${note ? `<p style="margin:24px 0 0;font-size:13px;color:#83838e">${escapeHtml(note)}</p>` : ""}</td></tr></table></td></tr></table></body></html>`
}

const plain = ({ text, button, note }: Mail) =>
  [...text, `${button.label}: ${button.url}`, ...(note ? [note] : []), "Agentbox"].join("\n\n")

/**
 * Emails a customer through Resend. Best effort: an email never holds up a box or a payment.
 * Returns whether it was sent.
 */
export async function sendMail(
  ctx: Ctx,
  customerId: string,
  /** The same key within a day sends nothing twice. */
  key: string,
  mail: Mail,
): Promise<boolean> {
  if (!ctx.cfg.mail) return false
  try {
    const [user] = await ctx.db
      .select({ email: users.email })
      .from(customers)
      .innerJoin(users, eq(users.id, customers.userId))
      .where(and(eq(customers.id, customerId), isNull(users.deletedAt)))
      .limit(1)
    return user ? await sendMailTo(ctx, user.email, key, mail) : false
  } catch (err) {
    console.warn("mail failed", err instanceof Error ? err.name : "unknown")
    return false
  }
}

/** Emails any address. Returns whether Resend took it. */
export async function sendMailTo(ctx: Ctx, to: string, key: string, content: Mail) {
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
        subject: content.subject,
        text: plain(content),
        html: html(content),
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
