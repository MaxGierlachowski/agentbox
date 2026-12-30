/**
 * A tiny OpenID Connect provider that behaves like Logto, for tests and the local dev server
 * (`LOGTO_ENDPOINT=mock`, see dev.ts). Never imported by the Worker: the Worker bundle only
 * contains what `worker.ts` imports, and `loadConfig` ignores `mock` outside development.
 *
 * Authorize takes the user from `login_hint` (plus `mock_name`, `mock_sub`, `mock_error`) and
 * redirects back right away; without `login_hint` it shows a small form (dev server).
 */
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose"
import { base64url, randomToken, sha256Hex } from "../lib/crypto"

export interface MockIdpOptions {
  /** Tenant endpoint, e.g. `https://id.test.example` (the issuer is `<endpoint>/oidc`). */
  endpoint: string
  clientId: string
  clientSecret: string
  m2m?: { id: string; secret: string }
  now?: () => number
}

interface PendingCode {
  clientId: string
  redirectUri: string
  challenge: string
  nonce: string
  sub: string
  email: string
  name: string
}

export interface MockIdp {
  readonly endpoint: string
  readonly issuer: string
  /** Answers requests under the endpoint; null for other URLs. */
  handle(request: Request): Promise<Response | null>
  /** Changes the next ID token: extra or replaced claims, or another signing key. */
  tamper: {
    claims?: JWTPayload
    key?: CryptoKey
    kid?: string
  }
  /** Management API calls received (method and path). */
  managementCalls: { method: string; path: string; body: string }[]
  /** Status the Management API answers with (default 204 for DELETE, 200 for PATCH). */
  managementStatus: number | null
  /** Users with a password, by email: for signing in in the apps. */
  users: Map<string, MockUser>
}

export interface MockUser {
  id: string
  password: string | null
  name?: string
  isSuspended?: boolean
  secondFactor?: boolean
}

/** Deterministic Logto-like user id for an email, so signing in again finds the same user. */
export const mockSub = async (email: string) =>
  `mock_${(await sha256Hex(email.trim().toLowerCase())).slice(0, 12)}`

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } })

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

export async function createMockIdp(opts: MockIdpOptions): Promise<MockIdp> {
  const endpoint = opts.endpoint.replace(/\/+$/, "")
  const issuer = `${endpoint}/oidc`
  const now = opts.now ?? Date.now
  const { privateKey, publicKey } = await generateKeyPair("ES384", { extractable: true })
  const kid = `mock-${randomToken().slice(0, 8)}`
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "ES384", use: "sig" }
  const codes = new Map<string, PendingCode>()
  const accessTokens = new Set<string>()

  const basic = (req: Request) => {
    const auth = req.headers.get("authorization") ?? ""
    if (!auth.startsWith("Basic ")) return null
    const [id, secret] = atob(auth.slice(6)).split(":").map(decodeURIComponent)
    return { id, secret }
  }

  const idp: MockIdp = {
    endpoint,
    issuer,
    tamper: {},
    managementCalls: [],
    managementStatus: null,
    users: new Map(),
    async handle(request) {
      const url = new URL(request.url)
      if (!url.href.startsWith(`${endpoint}/`)) return null
      const path = url.pathname.slice(new URL(endpoint).pathname.replace(/\/$/, "").length)
      const q = url.searchParams

      if (path === "/oidc/.well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/auth`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          end_session_endpoint: `${issuer}/session/end`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          id_token_signing_alg_values_supported: ["ES384"],
        })

      if (path === "/oidc/jwks") return Response.json({ keys: [jwk] })

      if (path === "/oidc/auth") {
        const redirectUri = q.get("redirect_uri") ?? ""
        if (
          q.get("client_id") !== opts.clientId ||
          q.get("response_type") !== "code" ||
          q.get("code_challenge_method") !== "S256" ||
          !q.get("code_challenge") ||
          !redirectUri
        )
          return html("<h1>Invalid authorization request</h1>", 400)
        const back = new URL(redirectUri)
        back.searchParams.set("state", q.get("state") ?? "")
        const error = q.get("mock_error")
        if (error) {
          back.searchParams.set("error", error)
          return Response.redirect(back.toString(), 302)
        }
        const email = q.get("login_hint")?.trim()
        if (!email) return html(signInForm(q))
        const code = randomToken()
        codes.set(code, {
          clientId: opts.clientId,
          redirectUri,
          challenge: q.get("code_challenge") ?? "",
          nonce: q.get("nonce") ?? "",
          sub: q.get("mock_sub") || (await mockSub(email)),
          email,
          name: q.get("mock_name")?.trim() || email.split("@")[0] || "",
        })
        back.searchParams.set("code", code)
        return Response.redirect(back.toString(), 302)
      }

      if (path === "/oidc/token" && request.method === "POST") {
        const client = basic(request)
        const form = new URLSearchParams(await request.text())
        const grant = form.get("grant_type")
        if (grant === "client_credentials") {
          if (!opts.m2m || client?.id !== opts.m2m.id || client.secret !== opts.m2m.secret)
            return Response.json({ error: "invalid_client" }, { status: 401 })
          const token = randomToken()
          accessTokens.add(token)
          return Response.json({ access_token: token, expires_in: 3600, token_type: "Bearer" })
        }
        if (client?.id !== opts.clientId || client.secret !== opts.clientSecret)
          return Response.json({ error: "invalid_client" }, { status: 401 })
        const pending = codes.get(form.get("code") ?? "")
        codes.delete(form.get("code") ?? "")
        if (grant !== "authorization_code" || !pending)
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(form.get("code_verifier") ?? ""),
        )
        if (
          base64url(new Uint8Array(digest)) !== pending.challenge ||
          form.get("redirect_uri") !== pending.redirectUri
        )
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        const iat = Math.floor(now() / 1000)
        const claims: JWTPayload = {
          iss: issuer,
          aud: opts.clientId,
          sub: pending.sub,
          email: pending.email,
          email_verified: true,
          name: pending.name,
          nonce: pending.nonce,
          iat,
          exp: iat + 3600,
          ...idp.tamper.claims,
        }
        const id_token = await new SignJWT(claims)
          .setProtectedHeader({ alg: "ES384", kid: idp.tamper.kid ?? kid })
          .sign(idp.tamper.key ?? privateKey)
        return Response.json({ id_token, access_token: randomToken(), token_type: "Bearer" })
      }

      if (path === "/oidc/session/end") {
        const back = q.get("post_logout_redirect_uri")
        if (q.get("client_id") !== opts.clientId || !back) return html("<h1>Signed out</h1>", 400)
        return Response.redirect(back, 302)
      }

      if (path === "/api/users" || path.startsWith("/api/users/")) {
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "")
        if (!accessTokens.has(token))
          return Response.json({ code: "auth.unauthorized" }, { status: 401 })
        const body = await request.text()
        idp.managementCalls.push({ method: request.method, path, body })
        const answer = idp.managementStatus ? null : userApi(idp.users, path, q, body)
        if (answer) return answer
        const status = idp.managementStatus ?? (request.method === "DELETE" ? 204 : 200)
        return status === 204 ? new Response(null, { status }) : Response.json({}, { status })
      }

      return Response.json({ error: "not_found" }, { status: 404 })
    },
  }
  return idp
}

/** The parts of the Management API that check a password. */
function userApi(
  users: Map<string, MockUser>,
  path: string,
  query: URLSearchParams,
  body: string,
): Response | null {
  if (path === "/api/users") {
    const email = query.get("search.primaryEmail") ?? ""
    const user = users.get(email)
    const { password: _, ...profile } = user ?? { password: null }
    return Response.json(user ? [{ isSuspended: false, primaryEmail: email, ...profile }] : [])
  }
  const [, id, action] = path.match(/^\/api\/users\/([^/]+)\/(.+)$/) ?? []
  const user = [...users.values()].find((u) => u.id === id)
  if (action === "mfa-verifications") return Response.json(user?.secondFactor ? [{}] : [])
  if (action !== "password/verify") return null
  const right = user?.password && user.password === JSON.parse(body).password
  return right
    ? new Response(null, { status: 204 })
    : Response.json({ code: "session.invalid_credentials" }, { status: 422 })
}

/** The dev server's stand-in for Logto's sign in page. */
function signInForm(q: URLSearchParams) {
  const hidden = [...q]
    .filter(([k]) => !["login_hint", "mock_name"].includes(k))
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("")
  const signUp = q.get("first_screen") === "register"
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mock Logto</title>
<style>body{font:16px system-ui;background:#0b0b10;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}form{display:grid;gap:12px;width:min(340px,90vw)}input{padding:10px;border-radius:8px;border:1px solid #555;background:#15151c;color:#eee}button{padding:10px;border-radius:8px;border:0;background:#7c7aff;color:#000;font-weight:600}p{color:#aaa;font-size:14px}</style></head>
<body><main><h1>${signUp ? "Create account" : "Sign in"}</h1><p>Development only: a mock of Logto. No password needed.</p>
<form method="get">${hidden}<label>Email <input name="login_hint" type="email" autocomplete="email" required></label><label>Name <input name="mock_name" autocomplete="name"></label><button type="submit">Continue as this user</button></form></main></body></html>`
}
