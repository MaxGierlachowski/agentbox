import type { BoxSize, Location } from "@workspace/cloud-contract"

/*
 * Plain copies of the plan constants in @workspace/cloud-contract (domain.ts). Importing values
 * from the contract would pull zod (~90 kB gzip) into every page; types are free.
 * lib/plans.test.ts fails when they drift apart.
 */

export const TRIAL_DAYS = 7

export const LOCATIONS: Record<Location, { city: string; country: string }> = {
  fsn1: { city: "Falkenstein", country: "DE" },
  nbg1: { city: "Nuremberg", country: "DE" },
  hel1: { city: "Helsinki", country: "FI" },
}

export const SIZES: Record<
  BoxSize,
  { vcpu: number; ramGb: number; diskGb: number; priceEur: number; available: boolean }
> = {
  standard: { vcpu: 4, ramGb: 8, diskGb: 80, priceEur: 29, available: true },
  lite: { vcpu: 2, ramGb: 4, diskGb: 40, priceEur: 15, available: false },
}

/** Same rule as BoxSlug: 3 to 32 chars, a to z, 0 to 9 and dashes, no dash at either end. */
export const BOX_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/
