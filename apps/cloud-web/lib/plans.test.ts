import { expect, test } from "bun:test"
import * as contract from "@workspace/cloud-contract"
import { BOX_SLUG, LOCATIONS, SIZES, TRIAL_DAYS } from "./plans"

test("plan constants match the cloud contract", () => {
  expect(LOCATIONS).toEqual(contract.LOCATIONS)
  expect(SIZES).toEqual(contract.SIZES)
  expect(TRIAL_DAYS).toBe(contract.TRIAL_DAYS)
})

test("box slug rule matches BoxSlug", () => {
  for (const name of [
    "studio",
    "a1b",
    "my-box-2",
    "-bad",
    "bad-",
    "ab",
    "UPPER",
    "a".repeat(33),
    "x".repeat(32),
  ])
    expect(BOX_SLUG.test(name)).toBe(contract.BoxSlug.safeParse(name).success)
})
