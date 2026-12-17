import { describe, expect, test } from "bun:test"
import { BoxCallback, BoxSlug, LogoutResponse, SignInQuery } from "./index"

describe("constants entry", () => {
  test("imports nothing (no zod), and the schemas use the same values", async () => {
    const source = await Bun.file(new URL("./constants.ts", import.meta.url)).text()
    expect(source).not.toMatch(/^import/m)
    const constants = await import("./constants")
    for (const name of ["ab", "studio", "-x1", "x".repeat(32), "x".repeat(33)])
      expect(constants.BOX_SLUG.test(name)).toBe(BoxSlug.safeParse(name).success)
  })
})

describe("cloud contract schemas", () => {
  test("box slugs", () => {
    expect(BoxSlug.safeParse("my-box-1").success).toBe(true)
    for (const bad of ["ab", "-abc", "abc-", "ABC", "a".repeat(33), "a_b"])
      expect(BoxSlug.safeParse(bad).success).toBe(false)
  })

  test("auth routes", () => {
    expect(SignInQuery.parse({})).toEqual({ mode: "signIn" })
    expect(SignInQuery.safeParse({ mode: "signUp", next: "/boxes" }).success).toBe(true)
    expect(SignInQuery.safeParse({ mode: "register" }).success).toBe(false)
    expect(LogoutResponse.safeParse({ ok: true, endSessionUrl: null }).success).toBe(true)
  })

  test("box callback accepts only the documented fields", () => {
    const body = {
      box_id: "b",
      version: "1",
      healthy: true,
      onboarding_complete: false,
      endpoint_id: "e",
    }
    expect(BoxCallback.parse({ ...body, secret: "leak" })).toEqual(body)
  })
})
