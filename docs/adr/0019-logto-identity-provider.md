# 0019 – Logto as identity provider for Agentbox Cloud

- Status: accepted
- Date: 2026-12-17
- Supersedes: the sign in line of 0018 (own passkey and magic link code, Turnstile)

## Context

Agentbox Cloud shipped its own sign in: passkeys (WebAuthn) with an email link fallback, Turnstile
on public forms and Resend for mail. User management for a SaaS needs more than that (password
reset, MFA, email change, social and enterprise sign in, admin tools, audit), and every piece of it
is security sensitive. The owner runs Logto (open source OIDC provider, self hosted or Logto Cloud).

## Decision

- Logto is the identity provider for the cloud panel. The Worker is a confidential OIDC client
  (Logto "Traditional web" app): authorization code flow with PKCE, `client_secret_basic`, scope
  `openid profile email`. Own small code on `jose` and fetch (`apps/cloud/src/auth/oidc.ts`), no SDK.
- `state`, `nonce` and the PKCE verifier stay server side in D1 (`oidc_flows`, 10 minutes, single
  use), bound to the browser by an HttpOnly cookie. ID tokens are verified against the JWKS from
  discovery (issuer `<LOGTO_ENDPOINT>/oidc`, audience = app ID, expiry, nonce).
- After the callback the Worker issues its own session cookie as before (`__Host-ab_session`,
  hashed in D1). Logto tokens are not kept. Users are matched by `sub` (`users.logto_sub`); an
  older account is linked once by its verified email.
- Logto owns credentials: password, passkeys, MFA, email change (Account Center). The panel links
  there (`PublicConfig.accountUrl`). Sign out ends our session and then Logto's (end session URL).
- Account deletion deletes the Logto user through the Management API (M2M app) before the local
  data. An optional Logto webhook (`User.Deleted`, `User.Data.Updated`, HMAC signed) keeps both in step.
- Removed: WebAuthn, magic links, Resend, Turnstile and their tables (migration `0003_logto.sql`).
- The endpoint is configurable (`LOGTO_ENDPOINT`), so Logto Cloud and self hosted both work. Without
  configuration the panel says sign in is being set up. `LOGTO_ENDPOINT=mock` enables an in-process
  mock IdP on the dev server only; tests use the same mock.

## Consequences

One more service in the sign in path: when Logto is down nobody can sign in (existing sessions keep
working for up to 30 days). Bot protection, sign in rate limits, email delivery and MFA are
configured in Logto, not in this repo. Setup steps for the owner: `docs/cloud-logto-setup.md`.
