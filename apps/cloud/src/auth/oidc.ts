/**
 * Logto as OpenID Connect provider (ADR 0019): the Worker is a confidential client (Logto
 * "Traditional web" app) using the authorization code flow with PKCE. Small own code on `jose` and
 * fetch, so it runs the same on Workers and Bun.
 */
import {
  createLocalJWKSet,
  type JSONWebKeySet,
  type JWTPayload,
  errors as joseErrors,
  jwtVerify,
} from "jose"
import type { Ctx } from "../ctx"
import type { LogtoConfig } from "../env"
import { base64url, randomBytes } from "../lib/crypto"
import type { Fetch } from "../lib/fetch"

export const SCOPES = "openid profile email"
const DISCOVERY_TTL_MS = 60 * 60_000
const JWKS_TTL_MS = 10 * 60_000
const ALGORITHMS = ["ES256", "ES384", "ES512", "RS256", "RS384", "RS512", "PS256", "EdDSA"]

/** Something on the Logto side failed or could not be verified. Never shown to users verbatim. */
export class OidcError extends Error {}

export interface Discovery {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  end_session_endpoint?: string
}

interface Cached<T> {
  at: number
  value: T
}

/** Caches per outbound fetch function: one per isolate in production, one per test setup. */
const caches = new WeakMap<
  Fetch,
  { discovery: Map<string, Cached<Discovery>>; jwks: Map<string, Cached<JSONWebKeySet>> }
>()

function cacheFor(http: Fetch) {
  let c = caches.get(http)
  if (!c) {
    c = { discovery: new Map(), jwks: new Map() }
    caches.set(http, c)
  }
  return c
}

async function getJson(http: Fetch, url: string, init?: RequestInit): Promise<unknown> {
  let res: Response
  try {
    res = await http(url, { ...init, headers: { accept: "application/json", ...init?.headers } })
  } catch {
    throw new OidcError(`request to ${new URL(url).pathname} failed`)
  }
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new OidcError(`${new URL(url).pathname} answered ${res.status}`)
  return body
}

const isHttpUrl = (v: unknown): v is string => {
  if (typeof v !== "string") return false
  try {
    return ["https:", "http:"].includes(new URL(v).protocol)
  } catch {
    return false
  }
}

/** `<endpoint>/oidc/.well-known/openid-configuration`, cached for an hour. */
export async function discover(ctx: Ctx, logto: LogtoConfig): Promise<Discovery> {
  const cache = cacheFor(ctx.http).discovery
  const hit = cache.get(logto.issuer)
  if (hit && ctx.now() - hit.at < DISCOVERY_TTL_MS) return hit.value
  const doc = (await getJson(
    ctx.http,
    `${logto.issuer}/.well-known/openid-configuration`,
  )) as Partial<Discovery> | null
  if (
    !doc ||
    doc.issuer !== logto.issuer ||
    !isHttpUrl(doc.authorization_endpoint) ||
    !isHttpUrl(doc.token_endpoint) ||
    !isHttpUrl(doc.jwks_uri)
  )
    throw new OidcError("discovery document does not match the configured issuer")
  const value: Discovery = {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
    end_session_endpoint: isHttpUrl(doc.end_session_endpoint)
      ? doc.end_session_endpoint
      : undefined,
  }
  cache.set(logto.issuer, { at: ctx.now(), value })
  return value
}

async function jwks(ctx: Ctx, uri: string, force: boolean): Promise<JSONWebKeySet> {
  const cache = cacheFor(ctx.http).jwks
  const hit = cache.get(uri)
  if (!force && hit && ctx.now() - hit.at < JWKS_TTL_MS) return hit.value
  const set = (await getJson(ctx.http, uri)) as JSONWebKeySet | null
  if (!set || !Array.isArray(set.keys)) throw new OidcError("JWKS is not a key set")
  cache.set(uri, { at: ctx.now(), value: set })
  return set
}

// ---- PKCE, state, nonce ----------------------------------------------------------------------

export const randomValue = () => base64url(randomBytes(32))

export async function codeChallenge(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

export async function authorizeUrl(
  ctx: Ctx,
  logto: LogtoConfig,
  input: {
    state: string
    nonce: string
    verifier: string
    mode: "signIn" | "signUp"
    /** Ask who signs in, also when Logto still knows somebody. */
    otherAccount: boolean
  },
) {
  const { authorization_endpoint } = await discover(ctx, logto)
  const url = new URL(authorization_endpoint)
  const p = url.searchParams
  p.set("response_type", "code")
  p.set("client_id", logto.appId)
  p.set("redirect_uri", logto.redirectUri)
  p.set("scope", SCOPES)
  p.set("state", input.state)
  p.set("nonce", input.nonce)
  p.set("code_challenge", await codeChallenge(input.verifier))
  p.set("code_challenge_method", "S256")
  if (input.otherAccount) p.set("prompt", "login")
  if (input.mode === "signUp") {
    p.set("first_screen", "register")
    // Older Logto versions read the legacy parameter instead.
    p.set("interaction_mode", "signUp")
  }
  return url.toString()
}

// ---- token exchange and ID token -------------------------------------------------------------

const basicAuth = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`

export async function exchangeCode(
  ctx: Ctx,
  logto: LogtoConfig,
  input: { code: string; verifier: string },
): Promise<string> {
  const { token_endpoint } = await discover(ctx, logto)
  const body = (await getJson(ctx.http, token_endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: basicAuth(logto.appId, logto.appSecret),
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: logto.redirectUri,
      code_verifier: input.verifier,
    }).toString(),
  })) as { id_token?: unknown } | null
  if (typeof body?.id_token !== "string") throw new OidcError("token response has no id_token")
  return body.id_token
}

export interface IdClaims {
  sub: string
  email: string | null
  emailVerified: boolean
  name: string | null
}

/**
 * Verifies signature (JWKS, refetched once for an unknown key), issuer, audience, expiry and
 * nonce, and returns the claims we use.
 */
export async function verifyIdToken(
  ctx: Ctx,
  logto: LogtoConfig,
  idToken: string,
  nonce: string,
): Promise<IdClaims> {
  const { jwks_uri } = await discover(ctx, logto)
  const verify = async (force: boolean) =>
    jwtVerify(idToken, createLocalJWKSet(await jwks(ctx, jwks_uri, force)), {
      issuer: logto.issuer,
      audience: logto.appId,
      algorithms: ALGORITHMS,
      currentDate: new Date(ctx.now()),
      clockTolerance: 60,
      requiredClaims: ["sub", "exp", "iat"],
    })
  let payload: JWTPayload
  try {
    payload = (
      await verify(false).catch((err) => {
        if (err instanceof joseErrors.JWKSNoMatchingKey) return verify(true)
        throw err
      })
    ).payload
  } catch (err) {
    if (err instanceof OidcError) throw err
    throw new OidcError(`id token rejected: ${err instanceof Error ? err.name : "unknown"}`)
  }
  if (payload.nonce !== nonce) throw new OidcError("id token nonce does not match")
  if (typeof payload.sub !== "string" || !payload.sub) throw new OidcError("id token has no sub")
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
  return {
    sub: payload.sub,
    email: str(payload.email),
    emailVerified: payload.email_verified === true,
    name: str(payload.name) ?? str(payload.username),
  }
}

/** Logto's end session URL back to `/login`; derived from the issuer when discovery fails. */
export async function endSessionUrl(ctx: Ctx, logto: LogtoConfig) {
  const doc = await discover(ctx, logto).catch(() => null)
  const url = new URL(doc?.end_session_endpoint ?? `${logto.issuer}/session/end`)
  url.searchParams.set("client_id", logto.appId)
  url.searchParams.set("post_logout_redirect_uri", logto.postLogoutRedirectUri)
  return url.toString()
}

// ---- Management API (machine-to-machine app) -------------------------------------------------

const m2mTokens = new WeakMap<Fetch, Map<string, { token: string; expiresAt: number }>>()

async function managementToken(ctx: Ctx, logto: LogtoConfig) {
  const m = logto.management
  if (!m) throw new OidcError("management API is not configured")
  let cache = m2mTokens.get(ctx.http)
  if (!cache) {
    cache = new Map()
    m2mTokens.set(ctx.http, cache)
  }
  const key = `${m.appId}|${m.resource}`
  const hit = cache.get(key)
  if (hit && hit.expiresAt > ctx.now() + 60_000) return hit.token
  const { token_endpoint } = await discover(ctx, logto)
  const body = (await getJson(ctx.http, token_endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: basicAuth(m.appId, m.appSecret),
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      resource: m.resource,
      scope: "all",
    }).toString(),
  })) as { access_token?: unknown; expires_in?: unknown } | null
  if (typeof body?.access_token !== "string") throw new OidcError("no management access token")
  const ttl = typeof body.expires_in === "number" ? body.expires_in * 1000 : 10 * 60_000
  cache.set(key, { token: body.access_token, expiresAt: ctx.now() + ttl })
  return body.access_token
}

async function management(
  ctx: Ctx,
  logto: LogtoConfig,
  method: "GET" | "POST" | "DELETE" | "PATCH",
  path: string,
  json?: unknown,
) {
  const token = await managementToken(ctx, logto)
  let res: Response
  try {
    res = await ctx.http(`${logto.endpoint}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    })
  } catch {
    throw new OidcError(`management ${method} failed`)
  }
  return res
}

/** Deletes the Logto user; an already deleted user counts as done. */
export async function deleteLogtoUser(ctx: Ctx, logto: LogtoConfig, sub: string) {
  const res = await management(ctx, logto, "DELETE", `/users/${encodeURIComponent(sub)}`)
  if (!res.ok && res.status !== 404) throw new OidcError(`management delete answered ${res.status}`)
}

/** Keeps the Logto profile name in step with the panel (best effort, callers ignore failures). */
export async function updateLogtoName(ctx: Ctx, logto: LogtoConfig, sub: string, name: string) {
  const res = await management(ctx, logto, "PATCH", `/users/${encodeURIComponent(sub)}`, { name })
  if (!res.ok) throw new OidcError(`management patch answered ${res.status}`)
}

export interface LogtoUser {
  id: string
  name: string | null
  isSuspended: boolean
}

/** The user with this verified address, or null. */
export async function findLogtoUser(ctx: Ctx, logto: LogtoConfig, email: string) {
  const query = new URLSearchParams({
    "search.primaryEmail": email,
    "mode.primaryEmail": "exact",
    page_size: "2",
  })
  const res = await management(ctx, logto, "GET", `/users?${query}`)
  if (!res.ok) throw new OidcError(`management search answered ${res.status}`)
  const found = (await res.json()) as (LogtoUser & { primaryEmail: string | null })[]
  return found.find((user) => user.primaryEmail?.toLowerCase() === email) ?? null
}

/** False also for a user without a password. Logto does not limit the tries: callers must. */
export async function isLogtoPassword(
  ctx: Ctx,
  logto: LogtoConfig,
  sub: string,
  password: string,
): Promise<boolean> {
  const path = `/users/${encodeURIComponent(sub)}/password/verify`
  const res = await management(ctx, logto, "POST", path, { password })
  if (res.ok) return true
  if (res.status >= 400 && res.status < 500 && ![401, 403, 429].includes(res.status)) return false
  throw new OidcError(`management password check answered ${res.status}`)
}

/** Whether signing in at Logto asks for more than the password (a code or a passkey). */
export async function hasSecondFactor(ctx: Ctx, logto: LogtoConfig, sub: string) {
  const path = `/users/${encodeURIComponent(sub)}/mfa-verifications`
  const res = await management(ctx, logto, "GET", path)
  if (!res.ok) throw new OidcError(`management mfa answered ${res.status}`)
  return ((await res.json()) as unknown[]).length > 0
}
