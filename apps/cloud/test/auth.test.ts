import { describe, expect, test } from "bun:test"
import { loginTokens, sessions, webauthnChallenges } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { CHALLENGE_TTL_MS, MAGIC_TTL_MS } from "../src/auth/routes"
import { credId, ORIGIN, setup } from "./helpers"

const mailEnv = { RESEND_API_KEY: "re_test_only", MAIL_FROM: "Agentbox <test@example.com>" }

async function loginOptions(b: ReturnType<Awaited<ReturnType<typeof setup>>["browser"]>) {
  const res = await b.request("/api/auth/passkey/login/options", { json: {} })
  return (await res.json()) as { flowId: string; options: { challenge: string; rpId: string } }
}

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
      turnstileSiteKey: "",
      billingConfigured: false,
      emailLoginAvailable: false,
      environment: "production",
      boxDomain: "box.test.example",
    })
  })

  test("procedures need a session", async () => {
    const t = await setup()
    expect(await t.browser().rpcStatus("me")).toBe(401)
    expect(await t.browser().rpcStatus("boxes/list")).toBe(401)
  })
})

describe("passkey signup and sign in", () => {
  test("signup sets a host-only, secure session cookie and stores only its hash", async () => {
    const t = await setup()
    const b = t.browser()
    const opt = await b.request("/api/auth/passkey/register/options", {
      json: { email: "Ana@Example.com", name: "Ana" },
    })
    const { flowId, options } = (await opt.json()) as {
      flowId: string
      options: {
        challenge: string
        rp: unknown
        authenticatorSelection: { userVerification: string }
      }
    }
    expect(options.rp).toEqual({ name: "Agentbox", id: "app.test.example" })
    expect(options.authenticatorSelection.userVerification).toBe("required")
    const res = await b.request("/api/auth/passkey/register/verify", {
      json: { flowId, response: { id: "cred-ana", challenge: options.challenge } },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, next: "new-box" })
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("__Host-ab_session="))
    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("Secure")
    expect(cookie).toContain("SameSite=Lax")
    expect(cookie).toContain("Path=/")
    expect(cookie).not.toContain("Domain")
    const token = b.jar.get("__Host-ab_session") as string
    const rows = await t.db.select().from(sessions)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.tokenHash).not.toBe(token)
    expect(rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    const me = await b.rpc<{ user: { email: string; emailVerified: boolean }; next: string }>("me")
    expect(me.user.email).toBe("ana@example.com")
    expect(me.user.emailVerified).toBe(false)
    expect(me.next).toBe("new-box")
  })

  test("development uses a plain cookie that works on http://localhost", async () => {
    const t = await setup({ env: { ENVIRONMENT: "development" } })
    const b = await t.signUp("dev@example.com")
    expect(b.jar.has("ab_session")).toBe(true)
    expect(b.jar.has("__Host-ab_session")).toBe(false)
    expect(await b.rpcStatus("me")).toBe(200)
  })

  test("the pending user exists only after verification", async () => {
    const t = await setup()
    const b = t.browser()
    await b.request("/api/auth/passkey/register/options", {
      json: { email: "p@example.com", name: "P" },
    })
    expect(await t.db.query.users.findMany()).toHaveLength(0)
  })

  test("signup refuses disposable domains and existing accounts", async () => {
    const t = await setup()
    const b = t.browser()
    const disposable = await b.request("/api/auth/passkey/register/options", {
      json: { email: "x@mailinator.com", name: "X" },
    })
    expect(disposable.status).toBe(400)
    await t.signUp("dup@example.com")
    const dup = await t.browser().request("/api/auth/passkey/register/options", {
      json: { email: "dup@example.com", name: "D" },
    })
    expect(dup.status).toBe(409)
  })

  test("challenges are single use", async () => {
    const t = await setup()
    const b = t.browser()
    const opt = await b.request("/api/auth/passkey/register/options", {
      json: { email: "s@example.com", name: "S" },
    })
    const { flowId, options } = (await opt.json()) as {
      flowId: string
      options: { challenge: string }
    }
    const body = { flowId, response: { id: "cred-s", challenge: options.challenge } }
    expect((await b.request("/api/auth/passkey/register/verify", { json: body })).status).toBe(200)
    expect((await b.request("/api/auth/passkey/register/verify", { json: body })).status).toBe(400)
    const row = await t.db.query.webauthnChallenges.findFirst({
      where: eq(webauthnChallenges.id, flowId),
    })
    expect(row?.usedAt).not.toBeNull()
  })

  test("challenges expire after 5 minutes", async () => {
    const t = await setup()
    await t.signUp("e@example.com")
    const b = t.browser()
    const { flowId, options } = await loginOptions(b)
    t.clock.now += CHALLENGE_TTL_MS + 1
    const res = await b.request("/api/auth/passkey/login/verify", {
      json: {
        flowId,
        response: { id: credId("e@example.com"), ok: true, challenge: options.challenge },
      },
    })
    expect(res.status).toBe(400)
  })

  test("sign in with a passkey, counter is updated", async () => {
    const t = await setup()
    await t.signUp("l@example.com")
    const b = t.browser()
    const { flowId, options } = await loginOptions(b)
    expect(options.rpId).toBe("app.test.example")
    const res = await b.request("/api/auth/passkey/login/verify", {
      json: {
        flowId,
        response: { id: credId("l@example.com"), ok: true, challenge: options.challenge },
      },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, next: "new-box" })
    const pk = await t.db.query.passkeys.findFirst()
    expect(pk?.counter).toBe(1)
    expect((await b.rpc<{ user: { email: string } }>("me")).user.email).toBe("l@example.com")
  })

  test("a wrong signature or unknown passkey does not sign in", async () => {
    const t = await setup()
    await t.signUp("w@example.com")
    const b = t.browser()
    let o = await loginOptions(b)
    const bad = await b.request("/api/auth/passkey/login/verify", {
      json: {
        flowId: o.flowId,
        response: { id: credId("w@example.com"), ok: false, challenge: o.options.challenge },
      },
    })
    expect(bad.status).toBe(401)
    o = await loginOptions(b)
    const unknown = await b.request("/api/auth/passkey/login/verify", {
      json: {
        flowId: o.flowId,
        response: { id: "cred-nobody", ok: true, challenge: o.options.challenge },
      },
    })
    expect(unknown.status).toBe(401)
    expect(b.jar.size).toBe(0)
  })

  test("the 11th login attempt within 15 minutes gets 429", async () => {
    const t = await setup()
    await t.signUp("r@example.com")
    const b = t.browser("198.51.100.7")
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) {
      const { flowId, options } = await loginOptions(b)
      const res = await b.request("/api/auth/passkey/login/verify", {
        json: {
          flowId,
          response: { id: credId("r@example.com"), ok: false, challenge: options.challenge },
        },
      })
      statuses.push(res.status)
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true)
    expect(statuses[10]).toBe(429)
    // Another address is not affected, and the window resets.
    const other = t.browser("198.51.100.8")
    const o = await loginOptions(other)
    const ok = await other.request("/api/auth/passkey/login/verify", {
      json: {
        flowId: o.flowId,
        response: { id: credId("r@example.com"), ok: true, challenge: o.options.challenge },
      },
    })
    expect(ok.status).toBe(200)
    t.clock.now += 15 * 60_000 + 1
    const again = await loginOptions(b)
    const afterWindow = await b.request("/api/auth/passkey/login/verify", {
      json: {
        flowId: again.flowId,
        response: { id: credId("r@example.com"), ok: true, challenge: again.options.challenge },
      },
    })
    expect(afterWindow.status).toBe(200)
  })

  test("signup is limited to 5 per hour per address", async () => {
    const t = await setup()
    const b = t.browser("192.0.2.50")
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      const res = await b.request("/api/auth/passkey/register/options", {
        json: { email: `u${i}@example.com`, name: "U" },
      })
      statuses.push(res.status)
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429])
  })

  test("a signed-in user can add a passkey; another user's flow is refused", async () => {
    const t = await setup()
    const a = await t.signUp("add@example.com")
    const opt = await a.request("/api/auth/passkey/register/options", { json: {} })
    const { flowId, options } = (await opt.json()) as {
      flowId: string
      options: { challenge: string; excludeCredentials: unknown[] }
    }
    expect(options.excludeCredentials).toHaveLength(1)
    const intruder = await t.signUp("intruder@example.com")
    const stolen = await intruder.request("/api/auth/passkey/register/verify", {
      json: { flowId, response: { id: "cred-x", challenge: options.challenge } },
    })
    expect(stolen.status).toBe(401)
    const opt2 = await a.request("/api/auth/passkey/register/options", { json: {} })
    const o2 = (await opt2.json()) as { flowId: string; options: { challenge: string } }
    const res = await a.request("/api/auth/passkey/register/verify", {
      json: {
        flowId: o2.flowId,
        response: { id: "cred-second", challenge: o2.options.challenge },
        label: "Work laptop",
      },
    })
    expect(res.status).toBe(200)
    const list = await a.rpc<{ label: string }[]>("account/passkeys")
    expect(list.map((p) => p.label).sort()).toEqual(["Passkey on Mac", "Work laptop"])
  })

  test("logout ends the session", async () => {
    const t = await setup()
    const b = await t.signUp("o@example.com")
    expect((await b.request("/api/auth/logout", { method: "POST" })).status).toBe(200)
    expect(await t.db.select().from(sessions)).toHaveLength(0)
    expect(await b.rpcStatus("me")).toBe(401)
  })

  test("Turnstile is checked when the secret is set", async () => {
    const t = await setup({
      env: { TURNSTILE_SECRET: "ts_test_only" },
      respond: (call) =>
        call.url.includes("turnstile")
          ? Response.json({ success: call.body.includes("response=good") })
          : undefined,
    })
    const b = t.browser()
    const missing = await b.request("/api/auth/passkey/register/options", {
      json: { email: "t@example.com", name: "T" },
    })
    expect(missing.status).toBe(403)
    const ok = await b.request("/api/auth/passkey/register/options", {
      json: { email: "t@example.com", name: "T" },
      headers: { "x-turnstile-token": "good" },
    })
    expect(ok.status).toBe(200)
  })
})

describe("magic link", () => {
  test("is unavailable without a mail key", async () => {
    const t = await setup()
    const res = await t
      .browser()
      .request("/api/auth/magic/request", { json: { email: "m@example.com" } })
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: string }).error).toContain("not available")
  })

  test("answers the same for known and unknown emails", async () => {
    const t = await setup({ env: mailEnv })
    await t.signUp("known@example.com")
    const known = await t
      .browser()
      .request("/api/auth/magic/request", { json: { email: "known@example.com" } })
    const unknown = await t
      .browser()
      .request("/api/auth/magic/request", { json: { email: "new@example.com" } })
    expect(known.status).toBe(200)
    expect(unknown.status).toBe(200)
    expect(await known.json()).toEqual(await unknown.json())
    expect(t.outbound.filter((c) => c.url.includes("resend"))).toHaveLength(2)
  })

  const linkFrom = (t: Awaited<ReturnType<typeof setup>>) => {
    const mail = t.outbound.findLast((c) => c.url.includes("resend"))
    const match = /token=([A-Za-z0-9_-]+)/.exec(mail?.body ?? "")
    return `/api/auth/magic/verify?token=${match?.[1]}`
  }

  test("signs in once, only in the requesting browser, within 15 minutes", async () => {
    const t = await setup({ env: mailEnv })
    const b = t.browser()
    await b.request("/api/auth/magic/request", {
      json: { email: "link@example.com", name: "Link" },
    })
    const link = linkFrom(t)
    const elsewhere = await t.browser().request(link)
    expect(elsewhere.status).toBe(303)
    expect(elsewhere.headers.get("location")).toBe("/login?error=link")
    const res = await b.request(link)
    expect(res.headers.get("location")).toBe("/")
    const me = await b.rpc<{ user: { email: string; name: string; emailVerified: boolean } }>("me")
    expect(me.user).toMatchObject({ email: "link@example.com", name: "Link", emailVerified: true })
    const reuse = t.browser()
    await reuse.request("/api/auth/magic/request", { json: { email: "link@example.com" } })
    const second = linkFrom(t)
    t.clock.now += MAGIC_TTL_MS + 1
    expect((await reuse.request(second)).headers.get("location")).toBe("/login?error=link")
    const stored = await t.db.select().from(loginTokens)
    expect(stored.every((r) => r.tokenHash.length === 64)).toBe(true)
  })

  test("3 links per hour per email", async () => {
    const t = await setup({ env: mailEnv })
    const statuses: number[] = []
    for (let i = 0; i < 4; i++) {
      const res = await t
        .browser(`192.0.2.${i}`)
        .request("/api/auth/magic/request", { json: { email: "lim@example.com" } })
      statuses.push(res.status)
    }
    expect(statuses).toEqual([200, 200, 200, 429])
  })
})
