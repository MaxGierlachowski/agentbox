import { expect, test } from "bun:test"
import { safeNextPath } from "./next-path"

test("a page on this site stays as it is", () => {
  for (const path of ["/", "/new?box=b1", "/from-box?box=b&to=billing#x", "/%2F%2Fevil.example"])
    expect(safeNextPath(path)).toBe(path)
  expect(safeNextPath("/a/../billing")).toBe("/billing")
})

test("everything else is refused", () => {
  for (const next of [
    undefined,
    null,
    "",
    "billing",
    "https://evil.example/",
    "https://site.invalid/billing",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/x/..//evil.example/x",
    "/.//evil.example/x",
    "/%2e//evil.example/x",
    "/x/%2E%2e//evil.example/x",
    "/api/auth/logout",
    "/x/../api/auth/logout",
    `/${"a".repeat(600)}`,
  ])
    expect(safeNextPath(next)).toBeNull()
})
