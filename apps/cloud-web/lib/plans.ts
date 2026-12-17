/*
 * Plan constants from the cloud contract's zod-free entry, so pages do not pull in zod.
 * `BOX_SLUG` is the same rule as `BoxSlug`.
 */
export {
  BOX_SLUG,
  LOCATIONS,
  SIZES,
  TRIAL_DAYS,
} from "@workspace/cloud-contract/constants"
