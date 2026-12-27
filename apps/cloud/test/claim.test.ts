import { describe, expect, test } from "bun:test"
import { CLAIM_TTL_SECONDS, loadClaimKey, signClaimToken, verifyClaimToken } from "../src/claim"
import { TEST_CLAIM_JWK, TEST_CLAIM_PUBLIC } from "./helpers"

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const ISSUER = "https://app.test.example"
const claimInput = {
  issuer: ISSUER,
  boxId: "box_a",
  userId: "usr_1",
  email: "a@example.com",
  now: NOW,
}

describe("claim token", () => {
  test("signs the ADR 0016 claims with a fixed key", async () => {
    const key = await loadClaimKey(TEST_CLAIM_JWK)
    expect(key.publicKey).toBe(TEST_CLAIM_PUBLIC)
    const { token, jti, expiresAt } = await signClaimToken(key, claimInput)
    const payload = await verifyClaimToken(token, TEST_CLAIM_PUBLIC, {
      issuer: ISSUER,
      boxId: "box_a",
      now: NOW,
    })
    expect(payload).toMatchObject({
      iss: ISSUER,
      aud: "box_a",
      sub: "usr_1",
      email: "a@example.com",
      jti,
    })
    expect(payload).not.toHaveProperty("name")
    const named = await signClaimToken(key, { ...claimInput, name: "Ana Lima" })
    expect(
      await verifyClaimToken(named.token, TEST_CLAIM_PUBLIC, {
        issuer: ISSUER,
        boxId: "box_a",
        now: NOW,
      }),
    ).toMatchObject({ name: "Ana Lima" })
    expect(payload.exp).toBe(NOW / 1000 + CLAIM_TTL_SECONDS)
    expect(expiresAt).toBe(NOW + CLAIM_TTL_SECONDS * 1000)
  })

  test("lifetime is capped at 24 hours", async () => {
    const key = await loadClaimKey(TEST_CLAIM_JWK)
    const { expiresAt } = await signClaimToken(key, { ...claimInput, ttlSeconds: 7 * 86400 })
    expect(expiresAt - NOW).toBe(CLAIM_TTL_SECONDS * 1000)
  })

  test("rejects another box, an expired token and a foreign key", async () => {
    const key = await loadClaimKey(TEST_CLAIM_JWK)
    const { token } = await signClaimToken(key, claimInput)
    const expected = { issuer: ISSUER, boxId: "box_a", now: NOW }
    expect(
      verifyClaimToken(token, TEST_CLAIM_PUBLIC, { ...expected, boxId: "box_b" }),
    ).rejects.toThrow()
    expect(
      verifyClaimToken(token, TEST_CLAIM_PUBLIC, {
        ...expected,
        now: NOW + (CLAIM_TTL_SECONDS + 60) * 1000,
      }),
    ).rejects.toThrow()
    expect(
      verifyClaimToken(token, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", expected),
    ).rejects.toThrow()
  })

  test("every token has its own jti", async () => {
    const key = await loadClaimKey(TEST_CLAIM_JWK)
    const a = await signClaimToken(key, claimInput)
    const b = await signClaimToken(key, claimInput)
    expect(a.jti).not.toBe(b.jti)
  })

  test("refuses keys that are not Ed25519 private JWKs", async () => {
    expect(loadClaimKey('{"kty":"OKP","crv":"Ed25519","x":"abc"}')).rejects.toThrow()
  })
})
