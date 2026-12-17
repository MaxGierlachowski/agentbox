import type { Ctx } from "../ctx"

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
}

/** Sends through the Resend HTTP API. Returns false when mail is not configured or fails. */
export async function sendMail(ctx: Ctx, mail: Mail): Promise<boolean> {
  if (!ctx.cfg.mail) return false
  try {
    const res = await ctx.http("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.cfg.mail.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: ctx.cfg.mail.from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      }),
    })
    if (!res.ok) console.warn("mail: resend responded", res.status)
    return res.ok
  } catch {
    console.warn("mail: resend request failed")
    return false
  }
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
