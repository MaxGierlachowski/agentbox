import { describe, expect, test } from "bun:test"
import { customers, sessions, users } from "@workspace/cloud-db"
import { generateKeyPair } from "jose"
import { mockSub } from "../src/auth/mock-idp"
import { FLOW_TTL_MS } from "../src/auth/routes"
import { defaultManagementResource, MOCK_IDP_PATH } from "../src/env"
import { LOGTO_ENDPOINT, ORIGIN, setup } from "./helpers"

describe("security basics", () => {
  test("state-changing API requests need the panel origin", async () => {
    const t = await setup()
    const b = t.browser()
    const foreign = await b.request("/api/auth/logout", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    })
    expect(foreign.status).toBe(403)
    const missing = await t.app.request(`${ORIGIN}/api/auth/logout`, { method: "POST" }, t.env)
    expect(missing.status).toBe(403)
    const rpc = await b.request("/api/rpc/boxes/create", {
      json: { json: { name: "abc", location: "fsn1", size: "standard" } },
      headers: { origin: "https://app.test.example.evil.example" },
    })
    expect(rpc.status).toBe(403)
    expect((await b.request("/api/auth/logout", { method: "POST" })).status).toBe(200)
  })

  test("API responses carry security headers", async () => {
    const t = await setup()
    const res = await t.browser().request("/api/healthz")
    expect(res.status).toBe(200)
    expect(res.headers.get("strict-transport-security")).toContain("preload")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    )
  })

  test("healthz reports version and the last cron run", async () => {
    const t = await setup()
    const before = (await (await t.browser().request("/api/healthz")).json()) as {
      lastCronAt: string | null
    }
    expect(before.lastCronAt).toBeNull()
    await t.advance(5)
    const after = (await (await t.browser().request("/api/healthz")).json()) as Record<
      string,
      unknown
    >
    expect(after).toMatchObject({
      ok: true,
      version: expect.any(String),
      lastCronAt: expect.any(String),
    })
  })

  test("public config reflects missing secrets", async () => {
    const t = await setup()
    const res = await t.browser().request("/api/config")
    expect(await res.json()).toEqual({
      authConfigured: true,
      accountUrl:
        "https://id.test.example/account?redirect=https%3A%2F%2Fapp.test.example%2Faccount",
      billingConfigured: false,
      environment: "production",
      boxDomain: "box.test.example",
      emailConfigured: false,
      planForAce: false,
      journey: false,
    })
    const on = await setup({ env: { JOURNEY: "1" } })
    expect(await (await on.browser().request("/api/config")).json()).toMatchObject({
      journey: true,
    })
  })

  test("procedures need a session", async () => {
    const t = await setup()
    expect(await t.browser().rpcStatus("me")).toBe(401)
    expect(await t.browser().rpcStatus("boxes/list")).toBe(401)
  })
})

const signInPath = (mode = "signIn", next?: string) =>
  `/api/auth/sign-in?mode=${mode}${next === undefined ? "" : `&next=${encodeURIComponent(next)}`}`

describe("Logto sign up and sign in", () => {
  test("sign up: PKCE redirect to the registration screen, then a host-only secure session", async () => {
    const t = await setup()
    const b = t.browser()
    const { start, authorize, callback } = await t.signInFlow(b, "Ana@Example.com", {
      mode: "signUp",
      name: "Ana",
    })
    expect(start.status).toBe(302)
    const flowCookie = start.headers.getSetCookie().find((c) => c.startsWith("__Host-ab_oidc="))
    expect(flowCookie).toContain("HttpOnly")
    expect(flowCookie).toContain("Secure")
    expect(flowCookie).toContain("SameSite=Lax")
    const p = authorize?.searchParams as URLSearchParams
    expect(authorize?.origin + (authorize?.pathname ?? "")).toBe(`${LOGTO_ENDPOINT}/oidc/auth`)
    expect(p.get("client_id")).toBe("test-app")
    expect(p.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback`)
    expect(p.get("response_type")).toBe("code")
    expect(p.get("scope")).toBe("openid profile email")
    expect(p.get("code_challenge_method")).toBe("S256")
    expect(p.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(p.get("first_screen")).toBe("register")
    expect(p.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(p.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Nothing secret travels in the URL: the verifier stays on the server.
    const flow = await t.db.query.oidcFlows.findFirst()
    expect(authorize?.toString()).not.toContain(flow?.codeVerifier ?? "-")
    expect(flow?.stateHash).not.toBe(p.get("state"))

    expect(callback?.status).toBe(303)
    expect(callback?.headers.get("location")).toBe("/")
    const cookie = callback?.headers.getSetCookie().find((c) => c.startsWith("__Host-ab_session="))
    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("Secure")
    expect(cookie).toContain("SameSite=Lax")
    expect(cookie).toContain("Path=/")
    expect(cookie).not.toContain("Domain")
    expect(b.jar.has("__Host-ab_oidc")).toBe(false)
    const token = b.jar.get("__Host-ab_session") as string
    const rows = await t.db.select().from(sessions)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.tokenHash).not.toBe(token)
    expect(rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    const me = await b.rpc<{
      user: { email: string; name: string; emailVerified: boolean }
      next: string
    }>("me")
    expect(me.user).toMatchObject({ email: "ana@example.com", name: "Ana", emailVerified: true })
    expect(me.next).toBe("new-box")
    const user = await t.db.query.users.findFirst()
    expect(user?.logtoSub).toBe(await mockSub("ana@example.com"))
  })

  test("signing in again finds the same user by sub; sign in opens the sign in screen", async () => {
    const t = await setup()
    await t.signUp("same@example.com")
    const b = t.browser()
    const { authorize, callback } = await t.signInFlow(b, "same@example.com")
    expect(authorize?.searchParams.has("first_screen")).toBe(false)
    expect(callback?.headers.get("location")).toBe("/")
    expect(await t.db.select().from(users)).toHaveLength(1)
    expect(await b.rpcStatus("me")).toBe(200)
  })

  test("a changed email at Logto follows the user (upsert by sub)", async () => {
    const t = await setup()
    await t.signUp("before@example.com", "Bea", undefined, { sub: "logto_user_1" })
    const b = t.browser()
    await t.signInFlow(b, "after@example.com", { sub: "logto_user_1" })
    const all = await t.db.select().from(users)
    expect(all).toHaveLength(1)
    expect(all[0]?.email).toBe("after@example.com")
    expect((await b.rpc<{ user: { email: string } }>("me")).user.email).toBe("after@example.com")
  })

  test("development uses plain cookies that work on http://localhost", async () => {
    const t = await setup({ env: { ENVIRONMENT: "development" } })
    const b = await t.signUp("dev@example.com")
    expect(b.jar.has("ab_session")).toBe(true)
    expect(b.jar.has("__Host-ab_session")).toBe(false)
    expect(await b.rpcStatus("me")).toBe(200)
  })

  test("a wrong or missing state does not sign in", async () => {
    const t = await setup()
    const b = t.browser()
    const start = await b.request(signInPath())
    const authorize = new URL(start.headers.get("location") ?? "")
    authorize.searchParams.set("login_hint", "x@example.com")
    const back = new URL(
      (await t.idp.handle(new Request(authorize)))?.headers.get("location") ?? "",
    )
    const wrong = new URL(back)
    wrong.searchParams.set("state", "not-the-state")
    const res = await b.request(`${wrong.pathname}${wrong.search}`)
    expect(res.headers.get("location")).toBe("/login?error=expired")
    const missing = await t.browser().request(`/api/auth/callback?code=abc`)
    expect(missing.headers.get("location")).toBe("/login?error=expired")
    expect(await t.db.select().from(users)).toHaveLength(0)
    expect(await t.db.select().from(sessions)).toHaveLength(0)
  })

  test("a callback is single use and only works in the browser that started it", async () => {
    const t = await setup()
    const b = t.browser()
    const start = await b.request(signInPath())
    const authorize = new URL(start.headers.get("location") ?? "")
    authorize.searchParams.set("login_hint", "x@example.com")
    const back = new URL(
      (await t.idp.handle(new Request(authorize)))?.headers.get("location") ?? "",
    )
    const path = `${back.pathname}${back.search}`
    // Another browser (an attacker who got the link) has no binding cookie.
    const other = await t.browser("198.51.100.9").request(path)
    expect(other.headers.get("location")).toBe("/login?error=expired")
    expect(await t.db.select().from(sessions)).toHaveLength(0)
    // The original browser still can, once.
    const binding = b.jar.get("__Host-ab_oidc") as string
    const ok = await b.request(path)
    expect(ok.headers.get("location")).toBe("/")
    b.jar.set("__Host-ab_oidc", binding)
    const replay = await b.request(path)
    expect(replay.headers.get("location")).toBe("/login?error=expired")
    expect(await t.db.select().from(sessions)).toHaveLength(1)
  })

  test("a sign in expires after 10 minutes", async () => {
    const t = await setup()
    const b = t.browser()
    const start = await b.request(signInPath())
    const authorize = new URL(start.headers.get("location") ?? "")
    authorize.searchParams.set("login_hint", "slow@example.com")
    const back = new URL(
      (await t.idp.handle(new Request(authorize)))?.headers.get("location") ?? "",
    )
    t.clock.now += FLOW_TTL_MS + 1000
    const res = await b.request(`${back.pathname}${back.search}`)
    expect(res.headers.get("location")).toBe("/login?error=expired")
  })

  const rejected: [string, (t: Awaited<ReturnType<typeof setup>>) => Promise<void> | void][] = [
    [
      "a wrong nonce",
      (t) => {
        t.idp.tamper.claims = { nonce: "other" }
      },
    ],
    [
      "a wrong audience",
      (t) => {
        t.idp.tamper.claims = { aud: "another-app" }
      },
    ],
    [
      "a wrong issuer",
      (t) => {
        t.idp.tamper.claims = { iss: "https://evil.example/oidc" }
      },
    ],
    [
      "an expired token",
      (t) => {
        const iat = Math.floor(t.clock.now / 1000) - 7200
        t.idp.tamper.claims = { iat, exp: iat + 3600 }
      },
    ],
    [
      "a token signed by another key",
      async (t) => {
        const { privateKey } = await generateKeyPair("ES384")
        t.idp.tamper.key = privateKey
      },
    ],
    [
      "a token signed by an unknown key id",
      async (t) => {
        const { privateKey } = await generateKeyPair("ES384")
        t.idp.tamper.key = privateKey
        t.idp.tamper.kid = "unknown"
      },
    ],
  ]
  for (const [name, tamper] of rejected) {
    test(`${name} in the ID token does not sign in`, async () => {
      const t = await setup()
      await tamper(t)
      const b = t.browser()
      const { callback } = await t.signInFlow(b, "victim@example.com")
      expect(callback?.headers.get("location")).toBe("/login?error=failed")
      expect(await t.db.select().from(users)).toHaveLength(0)
      expect(await b.rpcStatus("me")).toBe(401)
    })
  }

  test("canceling at Logto leads back with a note", async () => {
    const t = await setup()
    const { callback } = await t.signInFlow(t.browser(), "c@example.com", {
      error: "access_denied",
    })
    expect(callback?.headers.get("location")).toBe("/login?error=denied")
  })

  test("an account needs an email address, and not a throwaway one", async () => {
    const t = await setup()
    t.idp.tamper.claims = { email: undefined }
    const none = await t.signInFlow(t.browser(), "noemail@example.com")
    expect(none.callback?.headers.get("location")).toBe("/login?error=email")
    t.idp.tamper.claims = {}
    const throwaway = await t.signInFlow(t.browser(), "x@mailinator.com")
    expect(throwaway.callback?.headers.get("location")).toBe("/login?error=disposable")
    expect(await t.db.select().from(users)).toHaveLength(0)
  })

  test("only invited addresses get in when there is a list", async () => {
    const t = await setup({ env: { ALLOWED_EMAILS: "Max@example.com, dee@example.com" } })
    const stranger = await t.signInFlow(t.browser(), "stranger@example.com")
    expect(stranger.callback?.headers.get("location")).toBe("/login?error=not_invited")
    t.idp.tamper.claims = { email_verified: false }
    const unproven = await t.signInFlow(t.browser(), "max@example.com")
    expect(unproven.callback?.headers.get("location")).toBe("/login?error=not_invited")
    expect(await t.db.select().from(users)).toHaveLength(0)
    t.idp.tamper.claims = {}
    await t.signUp("max@example.com")
    await t.signUp("dee@example.com")
    expect(await t.db.select().from(users)).toHaveLength(2)
  })

  test("where only invited people may enter, a missing list lets nobody in", async () => {
    for (const ALLOWED_EMAILS of [undefined, "", " "]) {
      const t = await setup({ env: { INVITE_ONLY: "1", ALLOWED_EMAILS } })
      const { callback } = await t.signInFlow(t.browser(), "max@example.com")
      expect(callback?.headers.get("location")).toBe("/login?error=not_invited")
    }
    const t = await setup({ env: { INVITE_ONLY: "1", ALLOWED_EMAILS: "max@example.com" } })
    await t.signUp("max@example.com")
  })

  test("a refused account can be swapped for another one", async () => {
    const t = await setup({ env: { ALLOWED_EMAILS: "max@example.com" } })
    const b = t.browser()
    const first = await t.signInFlow(b, "stranger@example.com")
    expect(first.authorize?.searchParams.has("prompt")).toBe(false)
    // Logto still knows the refused account and would sign it in again without asking.
    const second = await t.signInFlow(b, "max@example.com")
    expect(second.authorize?.searchParams.get("prompt")).toBe("login")
    expect(second.callback?.headers.get("location")).toBe("/")
    const third = await t.signInFlow(b, "max@example.com")
    expect(third.authorize?.searchParams.has("prompt")).toBe(false)
  })

  test("a session ends when its address leaves the list", async () => {
    const t = await setup()
    const b = await t.signUp("out@example.com")
    t.env.ALLOWED_EMAILS = "in@example.com"
    expect(await b.rpcStatus("me")).toBe(401)
    t.env.ALLOWED_EMAILS = "out@example.com"
    expect(await b.rpcStatus("me")).toBe(200)
  })

  test("an account from before Logto is linked by its verified email", async () => {
    const t = await setup()
    await t.db.insert(users).values({
      id: "usr_legacy",
      email: "legacy@example.com",
      name: "Legacy",
      emailVerified: false,
      createdAt: 1,
    })
    await t.db.insert(customers).values({ id: "cus_legacy", userId: "usr_legacy", createdAt: 1 })
    // A session the unverified account had (maybe not the owner's) ends on linking.
    await t.db.insert(sessions).values({
      id: "ses_old",
      tokenHash: "x".repeat(64),
      userId: "usr_legacy",
      createdAt: 1,
      lastSeenAt: t.clock.now,
      expiresAt: t.clock.now + 86_400_000,
    })
    // An unverified email at Logto does not link.
    t.idp.tamper.claims = { email_verified: false }
    const unverified = await t.signInFlow(t.browser(), "legacy@example.com")
    expect(unverified.callback?.headers.get("location")).toBe("/login?error=conflict")
    t.idp.tamper.claims = {}
    const b = t.browser()
    await t.signInFlow(b, "legacy@example.com")
    const me = await b.rpc<{ user: { id: string; emailVerified: boolean } }>("me")
    expect(me.user).toMatchObject({ id: "usr_legacy", emailVerified: true })
    expect((await t.db.select().from(sessions)).map((s) => s.id)).not.toContain("ses_old")
  })

  test("an email that belongs to another Logto user is a conflict", async () => {
    const t = await setup()
    await t.signUp("taken@example.com", "A", undefined, { sub: "logto_a" })
    const { callback } = await t.signInFlow(t.browser(), "taken@example.com", { sub: "logto_b" })
    expect(callback?.headers.get("location")).toBe("/login?error=conflict")
    expect(await t.db.select().from(users)).toHaveLength(1)
  })

  test("next is followed only for paths on the panel's own origin", async () => {
    const t = await setup()
    const land = async (next: string) => {
      const { callback } = await t.signInFlow(t.browser(), "nav@example.com", { next })
      return callback?.headers.get("location")
    }
    expect(await land("/boxes?id=1#x")).toBe("/boxes?id=1#x")
    for (const evil of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "/\\/evil.example",
      "/x/..//evil.example/x",
      "/.//evil.example/x",
      "/\t/evil.example",
      "javascript:alert(1)",
      " /boxes",
      "/api/rpc/me",
      "evil",
    ])
      expect(await land(evil)).toBe("/")
  })

  test("sign in starts are limited per network", async () => {
    const t = await setup()
    const b = t.browser("192.0.2.77")
    for (let i = 0; i < 30; i++) expect((await b.request(signInPath())).status).toBe(302)
    const res = await b.request(signInPath())
    expect(res.headers.get("location")).toBe("/login?error=rate")
  })

  test("logout ends the session and returns Logto's end session URL", async () => {
    const t = await setup()
    const b = await t.signUp("o@example.com")
    const res = await b.request("/api/auth/logout", { method: "POST" })
    const body = (await res.json()) as { ok: boolean; endSessionUrl: string }
    expect(body.ok).toBe(true)
    const url = new URL(body.endSessionUrl)
    expect(`${url.origin}${url.pathname}`).toBe(`${LOGTO_ENDPOINT}/oidc/session/end`)
    expect(url.searchParams.get("client_id")).toBe("test-app")
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(`${ORIGIN}/login`)
    expect(await t.db.select().from(sessions)).toHaveLength(0)
    expect(await b.rpcStatus("me")).toBe(401)
  })
})

describe("without Logto", () => {
  test("config says so, sign in leads to a clear note, logout still works", async () => {
    const t = await setup({ logto: false })
    const config = (await (await t.browser().request("/api/config")).json()) as {
      authConfigured: boolean
      accountUrl: string | null
    }
    expect(config).toMatchObject({ authConfigured: false, accountUrl: null })
    const res = await t.browser().request(signInPath("signUp"))
    expect(res.headers.get("location")).toBe("/login?error=unavailable")
    const out = await t.browser().request("/api/auth/logout", { method: "POST" })
    expect(await out.json()).toEqual({ ok: true, endSessionUrl: null })
  })

  test("the mock IdP is never enabled in production", async () => {
    const t = await setup({
      env: { LOGTO_ENDPOINT: "mock", LOGTO_APP_ID: "mock-app", LOGTO_APP_SECRET: "mock-secret" },
    })
    expect(t.ctx.cfg.logto).toBeNull()
    const res = await t.browser().request(signInPath())
    expect(res.headers.get("location")).toBe("/login?error=unavailable")
    const mockPath = await t.browser().request(`${MOCK_IDP_PATH}/oidc/auth?login_hint=a@b.c`)
    expect(mockPath.status).toBe(404)
    // In development the same setting points at the dev server's mock.
    const dev = await setup({
      env: {
        ENVIRONMENT: "development",
        LOGTO_ENDPOINT: "mock",
        LOGTO_APP_ID: "mock-app",
        LOGTO_APP_SECRET: "mock-secret",
      },
    })
    expect(dev.ctx.cfg.logto?.issuer).toBe(`${ORIGIN}${MOCK_IDP_PATH}/oidc`)
  })

  test("plain http endpoints are refused outside development", async () => {
    const t = await setup({ env: { LOGTO_ENDPOINT: "http://id.test.example" } })
    expect(t.ctx.cfg.logto).toBeNull()
  })

  test("the Management API resource follows the tenant kind", () => {
    expect(defaultManagementResource("https://abc123.logto.app")).toBe(
      "https://abc123.logto.app/api",
    )
    expect(defaultManagementResource("https://auth.example.com")).toBe(
      "https://default.logto.app/api",
    )
  })
})

describe("Logto webhook", () => {
  const updated = (sub: string, data: object, createdAt = "2026-12-17T12:00:00.000Z") => ({
    hookId: "hook_1",
    deliveryId: "dlv_1",
    event: "User.Data.Updated",
    createdAt,
    params: { userId: sub },
    data: { id: sub, ...data },
  })

  test("needs the signing key and a valid signature", async () => {
    const none = await setup({ env: { LOGTO_WEBHOOK_SECRET: "" } })
    expect((await none.logtoWebhook({ event: "User.Deleted" })).status).toBe(503)
    const t = await setup()
    const bad = await t.logtoWebhook(updated("x", {}), "wrong-key")
    expect(bad.status).toBe(400)
    const unsigned = await t.app.request(
      `${ORIGIN}/api/logto/webhook`,
      { method: "POST", body: "{}" },
      t.env,
    )
    expect(unsigned.status).toBe(400)
  })

  test("User.Data.Updated changes email and name; late deliveries are skipped", async () => {
    const t = await setup()
    const b = await t.signUp("old@example.com", "Old", undefined, { sub: "logto_w1" })
    const res = await t.logtoWebhook(
      updated("logto_w1", { primaryEmail: "New@Example.com", name: "New" }),
    )
    expect(await res.json()).toEqual({ received: true, result: "updated" })
    const me = await b.rpc<{ user: { email: string; name: string } }>("me")
    expect(me.user).toMatchObject({ email: "new@example.com", name: "New" })
    // An older event delivered late does not undo the change.
    await t.logtoWebhook(
      updated("logto_w1", { primaryEmail: "old@example.com" }, "2026-12-17T11:00:00.000Z"),
    )
    expect((await t.db.query.users.findFirst())?.email).toBe("new@example.com")
    // Unknown users and other events are ignored.
    const other = await t.logtoWebhook({ event: "User.Created", data: { id: "logto_w1" } })
    expect(await other.json()).toEqual({ received: true, result: "ignored" })
  })

  test("User.Deleted deletes the local account", async () => {
    const t = await setup()
    const b = await t.signUp("bye@example.com", "Bye", undefined, { sub: "logto_w2" })
    await b.rpc("boxes/create", { name: "bye-box", location: "fsn1", size: "standard" })
    const res = await t.logtoWebhook({
      event: "User.Deleted",
      createdAt: "2026-12-17T12:00:00.000Z",
      params: { userId: "logto_w2" },
      data: null,
    })
    expect(await res.json()).toEqual({ received: true, result: "deleted" })
    expect(await b.rpcStatus("me")).toBe(401)
    const user = await t.db.query.users.findFirst()
    expect(user?.email).not.toContain("bye@")
    expect(user?.logtoSub).toBeNull()
    expect((await t.db.query.boxes.findFirst())?.desiredState).toBe("deleted")
    // Deleting at Logto does not call Logto back.
    expect(t.idp.managementCalls).toHaveLength(0)
  })
})

describe("account deletion and profile at Logto", () => {
  test("deleting the account deletes the Logto user through the Management API", async () => {
    const t = await setup()
    const b = await t.signUp("del@example.com", "Del", undefined, { sub: "logto_d1" })
    await b.rpc("account/delete", { confirmEmail: "del@example.com" })
    expect(t.idp.managementCalls).toEqual([
      { method: "DELETE", path: "/api/users/logto_d1", body: "" },
    ])
    const tokenCall = t.outbound.find(
      (c) => c.url === `${LOGTO_ENDPOINT}/oidc/token` && c.body.includes("client_credentials"),
    )
    expect(tokenCall?.body).toContain(
      `resource=${encodeURIComponent("https://default.logto.app/api")}`,
    )
    expect(await b.rpcStatus("me")).toBe(401)
    // Signing in again with the same Logto id (if it still existed) makes a new account.
    expect((await t.db.query.users.findFirst())?.logtoSub).toBeNull()
  })

  test("without the M2M app, or when Logto fails, the account stays", async () => {
    const noM2m = await setup({ env: { LOGTO_M2M_APP_ID: "" } })
    const a = await noM2m.signUp("keep@example.com")
    expect(await a.rpcStatus("account/delete", { confirmEmail: "keep@example.com" })).toBe(412)
    expect(await a.rpcStatus("me")).toBe(200)

    const t = await setup()
    const b = await t.signUp("keep2@example.com")
    t.idp.managementStatus = 500
    expect(await b.rpcStatus("account/delete", { confirmEmail: "keep2@example.com" })).toBe(502)
    expect(await b.rpcStatus("me")).toBe(200)
  })

  test("an empty name is filled from Logto at the next sign in, a set one stays", async () => {
    const t = await setup()
    const name = async (logtoName: string) => {
      t.idp.tamper.claims = { name: logtoName }
      const b = await t.signUp("late@example.com", "x", undefined, { sub: "logto_n0" })
      return (await b.rpc<{ user: { name: string } }>("me")).user.name
    }
    expect(await name("")).toBe("")
    expect(await name("Late Name")).toBe("Late Name")
    expect(await name("Other Name")).toBe("Late Name")
  })

  test("a new name is copied to the Logto profile", async () => {
    const t = await setup()
    const b = await t.signUp("name@example.com", "First", undefined, { sub: "logto_n1" })
    await b.rpc("account/update", { name: "Second" })
    expect(t.idp.managementCalls).toEqual([
      { method: "PATCH", path: "/api/users/logto_n1", body: JSON.stringify({ name: "Second" }) },
    ])
    // A failing Logto does not block the local change.
    t.idp.managementStatus = 500
    await b.rpc("account/update", { name: "Third" })
    expect((await b.rpc<{ user: { name: string } }>("me")).user.name).toBe("Third")
  })
})
