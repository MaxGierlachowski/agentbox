import type { Ctx } from "../ctx"

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

/** Verifies a Turnstile token when TURNSTILE_SECRET is set; without the secret it is skipped. */
export async function verifyTurnstile(ctx: Ctx, token: string | null | undefined, ip: string) {
  if (!ctx.cfg.turnstile) return true
  if (!token || token.length > 4096) return false
  const body = new URLSearchParams({ secret: ctx.cfg.turnstile.secret, response: token })
  if (ip !== "unknown") body.set("remoteip", ip)
  try {
    const res = await ctx.http(VERIFY_URL, { method: "POST", body })
    const data = (await res.json()) as { success?: boolean }
    return data.success === true
  } catch {
    return false
  }
}
