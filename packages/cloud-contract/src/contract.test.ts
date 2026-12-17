import { describe, expect, test } from "bun:test"
import {
  BoxCallback,
  BoxSlug,
  MagicLinkRequest,
  PasskeyVerifyRequest,
  RegisterOptionsRequest,
} from "./index"

describe("cloud contract schemas", () => {
  test("box slugs", () => {
    expect(BoxSlug.safeParse("my-box-1").success).toBe(true)
    for (const bad of ["ab", "-abc", "abc-", "ABC", "a".repeat(33), "a_b"])
      expect(BoxSlug.safeParse(bad).success).toBe(false)
  })

  test("auth request bodies", () => {
    expect(RegisterOptionsRequest.safeParse({}).success).toBe(true)
    expect(RegisterOptionsRequest.safeParse({ email: "nope" }).success).toBe(false)
    expect(MagicLinkRequest.safeParse({ email: "a@example.com", name: "A" }).success).toBe(true)
    expect(PasskeyVerifyRequest.safeParse({ flowId: "f", response: { id: "x" } }).success).toBe(
      true,
    )
    expect(PasskeyVerifyRequest.safeParse({ flowId: "f", response: "x" }).success).toBe(false)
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
