import { SIZES, type Voucher } from "@workspace/cloud-contract"
import type { CustomerRow } from "../auth/session"
import { UserError } from "../boxes/service"
import type { Ctx } from "../ctx"
import { stripeList } from "./stripe"

/** Vouchers are Stripe promotion codes: made, limited and ended in the Stripe dashboard. */
export interface StripeCoupon {
  percent_off?: number | null
  amount_off?: number | null
  currency?: string | null
  duration: Voucher["duration"]
  duration_in_months?: number | null
}

interface PromotionCode {
  id: string
  code: string
  customer?: string | null
  promotion: { coupon: StripeCoupon }
}

export const VOUCHER_UNKNOWN = "This voucher code is not valid or was used up."
export const VOUCHER_REFUSED = "This voucher code cannot be used for this order."

export const discounted = (cents: number, coupon: StripeCoupon) =>
  coupon.percent_off
    ? Math.round(cents * (1 - coupon.percent_off / 100))
    : Math.max(0, cents - (coupon.amount_off ?? 0))

export async function findVoucher(
  ctx: Ctx,
  customer: CustomerRow,
  code: string,
): Promise<Voucher & { promotionCode: string }> {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  const found = await stripeList<PromotionCode>(
    ctx,
    `/promotion_codes?code=${encodeURIComponent(code)}&active=true&expand[]=data.promotion.coupon`,
  )
  // Stripe can limit a code to one customer.
  const match = found.find((p) => !p.customer || p.customer === customer.stripeCustomerId)
  if (!match) throw new UserError("BAD_REQUEST", VOUCHER_UNKNOWN)
  const { coupon } = match.promotion
  if (coupon.amount_off && coupon.currency !== "eur")
    throw new UserError("BAD_REQUEST", VOUCHER_REFUSED)
  return {
    promotionCode: match.id,
    code: match.code,
    duration: coupon.duration,
    months: coupon.duration_in_months ?? null,
    todayCents: discounted(SIZES.standard.priceEur * 100, coupon),
  }
}
