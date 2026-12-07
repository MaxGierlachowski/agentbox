import { expect, test } from "bun:test"
import {
  BOX_LOCATIONS,
  BOX_SIZES,
  BoxLocation,
  BoxSize,
  CreateBox,
  NextPath,
  safeNext,
} from "./domain"

test("a new box defaults to the standard size in Falkenstein", () => {
  expect(CreateBox.parse({ name: " dev " })).toEqual({
    name: "dev",
    location: "fsn1",
    size: "standard",
  })
  expect(CreateBox.safeParse({ name: "" }).success).toBe(false)
  expect(CreateBox.safeParse({ name: "x", size: "huge" }).success).toBe(false)
})

test("next is only ever a path on the panel's origin", () => {
  expect(safeNext("/api/edge/authorize?box=a1&next=%2F")).toBe(
    "/api/edge/authorize?box=a1&next=%2F",
  )
  expect(safeNext("/billing/")).toBe("/billing/")
  for (const bad of [
    null,
    "",
    "billing",
    "//evil.example/x",
    "/\\evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
    "/x\ny",
  ])
    expect(safeNext(bad)).toBeNull()
  expect(NextPath.safeParse("//evil.example").success).toBe(false)
})

test("every size and location has a label", () => {
  expect(Object.keys(BOX_SIZES)).toEqual(BoxSize.options)
  expect(Object.keys(BOX_LOCATIONS)).toEqual(BoxLocation.options)
})
