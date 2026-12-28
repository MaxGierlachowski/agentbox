/**
 * The look of all our emails, also those of the sign in (`logto/emails.ts`): tables and inline styles,
 * as mail clients need. The inline colors are the light ones, because mail apps without support for
 * `prefers-color-scheme` turn a light email dark themselves, and a dark one light.
 */
const DARK = `
.page{background:#07070a!important;color:#9d9da8!important}
.card{background:#111115!important;border-color:#212127!important;border-top-color:#7c7aff!important}
.title{color:#f4f4f6!important}
.small{color:#83838e!important}
.link{color:#a3a1ff!important}
.code{background:#0c0c10!important;border-color:#2a2a33!important;color:#a3a1ff!important}`

const HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme:dark){${DARK}}</style>`

export const link = (href: string, label: string) =>
  `<a class="link" href="${href}" style="color:#4f46e5">${label}</a>`

export const button = (href: string, label: string) =>
  `<p style="margin:24px 0 0"><a href="${href}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#615fff;color:#ffffff;font-weight:600;text-decoration:none">${label}</a></p>`

export const code = (value: string) =>
  `<div class="code" style="margin:24px 0 0;padding:20px 8px;background:#f4f4f6;border:1px solid #dcdce3;border-radius:12px;text-align:center;font:600 34px/1.2 Menlo,Consolas,monospace;letter-spacing:8px;color:#4f46e5">${value}</div>`

/** All values are HTML: escape what a person wrote. */
export function mailHtml(mail: {
  title: string
  paragraphs: string[]
  /** A `button` or a `code`. */
  action: string
  note?: string
}) {
  const text = mail.paragraphs.map((p) => `<p style="margin:0 0 12px">${p}</p>`).join("")
  const note = mail.note
    ? `<p class="small" style="margin:24px 0 0;font-size:13px;color:#6b6b76">${mail.note}</p>`
    : ""
  return `<!doctype html><html lang="en"><head>${HEAD}<title>${mail.title}</title></head><body class="page" style="margin:0;background:#f4f4f6"><table class="page" role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f6"><tr><td class="page" align="center" style="padding:40px 16px;font:15px/1.6 Geist,Inter,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#55555f"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px"><tr><td class="title" style="padding:0 4px 20px;font-size:22px;font-weight:700;letter-spacing:-0.5px;color:#14141a">agentbox</td></tr><tr><td class="card" style="padding:32px 28px;background:#ffffff;border:1px solid #e4e4e9;border-top:3px solid #7c7aff;border-radius:14px"><h1 class="title" style="margin:0 0 12px;font-size:24px;line-height:1.25;letter-spacing:-0.5px;color:#14141a">${mail.title}</h1>${text}${mail.action}${note}</td></tr></table></td></tr></table></body></html>`
}
