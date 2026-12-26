import type { Ctx } from "../ctx"
import { hmacSha256Hex, timingSafeEqual } from "../lib/crypto"

export const SIGNATURE_TOLERANCE_SECONDS = 300

/**
 * Verifies a `Stripe-Signature` header (`t=…,v1=…`): HMAC SHA-256 over `${t}.${payload}`,
 * any v1 may match, timestamp within the tolerance, constant time comparison.
 */
export async function verifyStripeSignature(
  payload: string,
  header: string | null | undefined,
  secret: string,
  nowMs: number,
): Promise<boolean> {
  if (!header) return false
  let timestamp = ""
  const signatures: string[] = []
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim())
    if (k === "t" && v) timestamp = v
    if (k === "v1" && v) signatures.push(v)
  }
  const t = Number(timestamp)
  if (!/^\d+$/.test(timestamp) || signatures.length === 0) return false
  if (Math.abs(nowMs / 1000 - t) > SIGNATURE_TOLERANCE_SECONDS) return false
  const expected = await hmacSha256Hex(secret, `${timestamp}.${payload}`)
  let ok = false
  for (const sig of signatures) ok = timingSafeEqual(sig, expected) || ok
  return ok
}

/** Builds the header for tests and local tooling. */
export async function signStripePayload(payload: string, secret: string, nowMs: number) {
  const t = Math.floor(nowMs / 1000)
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${payload}`)}`
}

type FormValue = string | number | boolean | null | undefined | FormObject | FormValue[]
interface FormObject {
  [key: string]: FormValue
}

/** Stripe's form encoding: nested keys become `a[b][0][c]=v`. */
export function toStripeForm(data: FormObject): URLSearchParams {
  const out = new URLSearchParams()
  const walk = (prefix: string, value: FormValue) => {
    if (value === undefined || value === null) return
    if (Array.isArray(value)) {
      for (const [i, v] of value.entries()) walk(`${prefix}[${i}]`, v)
    } else if (typeof value === "object")
      for (const [k, v] of Object.entries(value)) walk(prefix ? `${prefix}[${k}]` : k, v)
    else out.append(prefix, String(value))
  }
  walk("", data)
  return out
}

export class StripeError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code = "",
  ) {
    super(message)
  }
}

/** The version the code was written against; without it the account default decides. */
const STRIPE_VERSION = "2025-09-30.clover"

/** Every object of a Stripe list, newest first. `path` has a query. */
export async function stripeList<T extends { id: string }>(ctx: Ctx, path: string): Promise<T[]> {
  const all: T[] = []
  let more = true
  while (more) {
    const after = all.at(-1)?.id
    const page = await stripe<{ data: T[]; has_more?: boolean }>(
      ctx,
      "GET",
      `${path}&limit=100${after ? `&starting_after=${encodeURIComponent(after)}` : ""}`,
    )
    all.push(...page.data)
    more = page.has_more === true && page.data.length > 0
  }
  return all
}

/** Minimal Stripe REST client over fetch. Never logs request bodies or keys. */
export async function stripe<T>(
  ctx: Ctx,
  method: "GET" | "POST" | "DELETE",
  path: string,
  data?: FormObject,
  idempotencyKey?: string,
): Promise<T> {
  if (!ctx.cfg.stripe) throw new StripeError("Billing is not configured.")
  const res = await ctx.http(`https://api.stripe.com/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${ctx.cfg.stripe.secretKey}`,
      "stripe-version": STRIPE_VERSION,
      ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: data ? toStripeForm(data) : undefined,
  })
  const json = (await res.json().catch(() => ({}))) as T & {
    error?: { type?: string; code?: string }
  }
  if (!res.ok) {
    console.warn(
      "stripe:",
      method,
      path.split("/").slice(0, 2).join("/"),
      res.status,
      json.error?.type,
    )
    throw new StripeError(`Stripe request failed (${res.status})`, res.status, json.error?.code)
  }
  return json
}
