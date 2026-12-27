import { exportJWK, generateKeyPair, importJWK, type JWK, jwtVerify, SignJWT } from "jose"
import { newId } from "./lib/crypto"

export const CLAIM_TTL_SECONDS = 24 * 60 * 60
const ALG = "EdDSA"

export interface ClaimKey {
  privateKey: CryptoKey
  /** base64url Ed25519 public key (JWK `x`), written to the box's cloud.toml. */
  publicKey: string
}

/** Parses the `CLAIM_SIGNING_KEY` secret (Ed25519 private JWK JSON). */
export async function loadClaimKey(jwkJson: string): Promise<ClaimKey> {
  const jwk = JSON.parse(jwkJson) as JWK
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.d || !jwk.x)
    throw new Error("CLAIM_SIGNING_KEY must be an Ed25519 private JWK")
  const privateKey = (await importJWK({ ...jwk, alg: ALG }, ALG)) as CryptoKey
  return { privateKey, publicKey: jwk.x }
}

/** An ephemeral key for the fake provider and tests. */
export async function generateClaimKey(): Promise<ClaimKey & { privateJwk: JWK }> {
  const { privateKey, publicKey } = await generateKeyPair(ALG, {
    crv: "Ed25519",
    extractable: true,
  })
  const privateJwk = await exportJWK(privateKey)
  const pub = await exportJWK(publicKey)
  return { privateKey, publicKey: pub.x as string, privateJwk }
}

export interface ClaimInput {
  issuer: string
  boxId: string
  userId: string
  email: string
  /** The real name, if the account has one. */
  name?: string
  /** Unix milliseconds. */
  now: number
  ttlSeconds?: number
}

/** Signs the single-use claim token (ADR 0016): iss, aud = box id, sub = user id, email, name, exp, jti. */
export async function signClaimToken(key: ClaimKey, input: ClaimInput) {
  const iat = Math.floor(input.now / 1000)
  const ttl = Math.min(input.ttlSeconds ?? CLAIM_TTL_SECONDS, CLAIM_TTL_SECONDS)
  const jti = newId("clm")
  const token = await new SignJWT({ email: input.email, name: input.name || undefined })
    .setProtectedHeader({ alg: ALG, typ: "JWT" })
    .setIssuer(input.issuer)
    .setAudience(input.boxId)
    .setSubject(input.userId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttl)
    .setJti(jti)
    .sign(key.privateKey)
  return { token, jti, expiresAt: (iat + ttl) * 1000 }
}

/** Verifies a claim token like the box does (tests and diagnostics). */
export async function verifyClaimToken(
  token: string,
  publicKey: string,
  expected: { issuer: string; boxId: string; now: number },
) {
  const key = await importJWK({ kty: "OKP", crv: "Ed25519", x: publicKey, alg: ALG }, ALG)
  const { payload } = await jwtVerify(token, key, {
    issuer: expected.issuer,
    audience: expected.boxId,
    algorithms: [ALG],
    currentDate: new Date(expected.now),
  })
  return payload
}
