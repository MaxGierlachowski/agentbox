// Email addresses: the form accounts use, the form trials are counted by, and the disposable
// domains we turn away (cloud.md §7). The list is short on purpose: the common throwaway services.

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

/**
 * One mailbox, one trial: `A.d.a+x@gmail.com` and `ada@googlemail.com` count as the same person.
 * Only for counting trials, never for delivery.
 */
export function mailboxKey(email: string) {
  const [local = "", domain = ""] = normalizeEmail(email).split("@")
  let user = local.split("+")[0] ?? ""
  let host = domain
  if (host === "googlemail.com") host = "gmail.com"
  if (host === "gmail.com") user = user.replaceAll(".", "")
  return `${user}@${host}`
}

const DISPOSABLE = new Set([
  "10minutemail.com",
  "20minutemail.com",
  "burnermail.io",
  "discard.email",
  "dispostable.com",
  "emailondeck.com",
  "fakeinbox.com",
  "getnada.com",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "grr.la",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mintemail.com",
  "mohmal.com",
  "moakt.com",
  "sharklasers.com",
  "spamgourmet.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempail.com",
  "tempmail.com",
  "tempmail.dev",
  "tempmailo.com",
  "tempr.email",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.de",
  "yopmail.com",
  "yopmail.fr",
])

/** True for a disposable domain or any of its subdomains. */
export function isDisposable(email: string) {
  const parts = (normalizeEmail(email).split("@")[1] ?? "").split(".")
  for (let i = 0; i < parts.length - 1; i++) {
    if (DISPOSABLE.has(parts.slice(i).join("."))) return true
  }
  return false
}
