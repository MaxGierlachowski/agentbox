// Sign-in: magic links (rate limits, single use, expiry) and GitHub OAuth against a fake GitHub.
import { afterEach, describe, expect, test } from "bun:test"
import { loginTokens, users } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { SESSION_COOKIE } from "../api/session"
import type { Fetch } from "../deps"
import { APP_URL, setup } from "../testing"
import { isDisposable, mailboxKey } from "./email"
import { pkceChallenge } from "./github"
import { LINK_TTL_MS, PER_EMAIL, PER_IP } from "./link"

type T = Awaited<ReturnType<typeof setup>>
let t: T
afterEach(() => t?.close())

const anon = (ip = "198.51.100.7") => t.rpcClient({ "x-forwarded-for": `10.0.0.1, ${ip}` })
const linkToken = (i = -1) => {
  const text = t.mailer.sent.at(i)?.text ?? ""
  return new URL(text.match(/https:\S+/)?.[0] ?? "https://x").searchParams.get("token") ?? ""
}
const cookieOf = (res: Response, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? ""
const cookiePair = (setCookie: string) => setCookie.split(";")[0] ?? ""
const me = (cookie: string) => t.rpcClient({ cookie }).auth.me()
/** What the panel's /sign-in/confirm/ page does after the click: post the mailed token. */
const confirm = (token: string, next?: string) =>
  t.api.request("/api/rpc/auth/consumeLink", {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP_URL },
    body: JSON.stringify({ json: { token, ...(next ? { next } : {}) } }),
  })
const nextOf = async (res: Response) => ((await res.json()) as { json: { next: string } }).json.next

describe("magic link", () => {
  test("mails a single-use link that signs in and creates the account", async () => {
    t = await setup()
    expect(await anon().auth.requestLink({ email: " Grace@Example.org " })).toEqual({ ok: true })
    const mail = t.mailer.sent[0]
    expect(mail).toMatchObject({ to: "grace@example.org", subject: "Sign in to Agentbox" })
    expect(mail?.text).toContain(`${APP_URL}/sign-in/confirm/?token=`)
    // No account before the link is used; only the token's hash is stored.
    expect(await t.db.select().from(users)).toEqual([])
    const token = linkToken()
    const [row] = await t.db.select().from(loginTokens)
    expect(row?.tokenHash).not.toBe(token)
    expect(row?.ipHash).not.toContain("198.51")

    // Opening the link (a mail scanner) only loads the panel page; nothing is used up.
    expect(await t.db.select().from(users)).toEqual([])
    const res = await confirm(token)
    expect(res.status).toBe(200)
    expect(await nextOf(res)).toBe("/")
    const session = cookieOf(res, SESSION_COOKIE)
    expect(session).toContain("HttpOnly")
    expect(session).toContain("Secure")
    expect(session).toContain("SameSite=Lax")
    expect(session).toContain("Path=/")
    expect(session).not.toContain("Domain")
    expect(await me(cookiePair(session))).toMatchObject({ email: "grace@example.org" })

    const again = await confirm(token)
    expect(again.status).toBe(400)
    expect(cookieOf(again, SESSION_COOKIE)).toBe("")
  })

  test("expires after 15 minutes; an existing account gets the same answer", async () => {
    t = await setup()
    const { user } = await t.client("ada@example.org")
    await anon().auth.requestLink({ email: "ada@example.org" })
    t.clock.advance(LINK_TTL_MS + 1)
    expect((await confirm(linkToken())).status).toBe(400)

    await anon().auth.requestLink({ email: "ada@example.org" })
    const ok = await confirm(linkToken())
    expect(await me(cookiePair(cookieOf(ok, SESSION_COOKIE)))).toMatchObject({ id: user.id })
  })

  test("rate limits per address (quietly) and per client IP", async () => {
    t = await setup()
    for (let i = 0; i < PER_EMAIL + 2; i++)
      expect(await anon().auth.requestLink({ email: "ada@example.org" })).toEqual({ ok: true })
    expect(t.mailer.sent).toHaveLength(PER_EMAIL)

    t.mailer.sent.length = 0
    for (let i = 0; i < PER_IP; i++)
      await anon("203.0.113.9").auth.requestLink({ email: `u${i}@example.org` })
    await expect(
      anon("203.0.113.9").auth.requestLink({ email: "late@example.org" }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" })
    expect(await anon("203.0.113.10").auth.requestLink({ email: "x@example.org" })).toEqual({
      ok: true,
    })
    // An hour later the address may ask again.
    t.clock.advance(60 * 60_000 + 1)
    await anon().auth.requestLink({ email: "ada@example.org" })
    expect(t.mailer.sent.at(-1)?.to).toBe("ada@example.org")
  })

  test("disposable addresses are turned away", async () => {
    t = await setup()
    await expect(anon().auth.requestLink({ email: "x@mailinator.com" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
    expect(t.mailer.sent).toEqual([])
    expect(isDisposable("a@eu.yopmail.com")).toBe(true)
    expect(isDisposable("a@example.org")).toBe(false)
  })

  test("returns to a same-origin `next`, never elsewhere", async () => {
    t = await setup()
    const next = "/api/edge/authorize?box=b1&next=%2Fchat"
    await anon().auth.requestLink({ email: "ada@example.org", next })
    expect(t.mailer.sent[0]?.text).toContain(`next=${encodeURIComponent(next)}`)
    expect(await nextOf(await confirm(linkToken(), next))).toBe(next)

    for (const evil of ["//evil.example/x", "https://evil.example/", "/\\evil.example"]) {
      await anon().auth.requestLink({ email: "ada@example.org", next: evil })
      expect(t.mailer.sent.at(-1)?.text).not.toContain("next=")
      expect(await nextOf(await confirm(linkToken(), evil))).toBe("/")
    }
  })

  test("logout ends the session", async () => {
    t = await setup()
    await anon().auth.requestLink({ email: "ada@example.org" })
    const res = await confirm(linkToken())
    const cookie = cookiePair(cookieOf(res, SESSION_COOKIE))
    expect(await t.rpcClient({ cookie }).auth.logout()).toEqual({ ok: true })
    await expect(me(cookie)).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })
})

test("trials count one mailbox once", () => {
  expect(mailboxKey("A.d.a+box@GoogleMail.com")).toBe("ada@gmail.com")
  expect(mailboxKey("ada+x@example.org")).toBe("ada@example.org")
  expect(mailboxKey("a.da@example.org")).toBe("a.da@example.org")
})

/** GitHub as far as the flow sees it. Checks the PKCE verifier against the challenge it saw. */
function fakeGithub(o: {
  id?: number
  emails?: { email: string; primary: boolean; verified: boolean }[]
}) {
  const seen = { challenge: "", verifier: "" }
  const fetch: Fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === "https://github.com/login/oauth/access_token") {
      const body = new URLSearchParams(String(init?.body))
      seen.verifier = body.get("code_verifier") ?? ""
      const ok = body.get("code") === "good-code" && pkceChallenge(seen.verifier) === seen.challenge
      return Response.json(ok ? { access_token: "gho_token" } : { error: "bad_verification_code" })
    }
    const auth = new Headers(init?.headers).get("authorization")
    if (auth !== "Bearer gho_token") return new Response("unauthorized", { status: 401 })
    if (url === "https://api.github.com/user")
      return Response.json({ id: o.id ?? 4242, login: "grace", name: "Grace Hopper" })
    if (url === "https://api.github.com/user/emails")
      return Response.json(
        o.emails ?? [
          { email: "old@example.org", primary: false, verified: true },
          { email: "Grace@Example.org", primary: true, verified: true },
        ],
      )
    return new Response("not found", { status: 404 })
  }
  return { fetch, seen }
}

const GITHUB_ENV = { GITHUB_CLIENT_ID: "gh-client", GITHUB_CLIENT_SECRET: "gh-secret" }

/** Runs the flow: start, "GitHub" redirects back with `code`, callback. Returns the callback. */
async function githubSignIn(
  gh: ReturnType<typeof fakeGithub>,
  o: { code?: string; state?: string; next?: string } = {},
) {
  t.d.fetch = gh.fetch
  const q0 = o.next ? `?next=${encodeURIComponent(o.next)}` : ""
  const start = await t.api.request(`/api/auth/github${q0}`)
  expect(start.status).toBe(302)
  const to = new URL(start.headers.get("location") ?? "")
  gh.seen.challenge = to.searchParams.get("code_challenge") ?? ""
  const state = cookieOf(start, "agentbox_github_state")
  const q = new URLSearchParams({
    code: o.code ?? "good-code",
    state: o.state ?? to.searchParams.get("state") ?? "",
  })
  return t.api.request(`/api/auth/github/callback?${q}`, { headers: { cookie: cookiePair(state) } })
}

describe("GitHub", () => {
  test("authorize URL with state and PKCE, then a new account from the verified email", async () => {
    t = await setup(GITHUB_ENV)
    const start = await t.api.request("/api/auth/github")
    const to = new URL(start.headers.get("location") ?? "")
    expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize")
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: "gh-client",
      redirect_uri: `${APP_URL}/api/auth/github/callback`,
      scope: "read:user user:email",
      code_challenge_method: "S256",
    })
    const state = cookieOf(start, "agentbox_github_state")
    expect(state).toContain("HttpOnly")
    expect(state).toContain("Path=/api/auth/github/callback")

    const gh = fakeGithub({})
    const res = await githubSignIn(gh)
    expect(res.headers.get("location")).toBe("/")
    expect(await me(cookiePair(cookieOf(res, SESSION_COOKIE)))).toMatchObject({
      email: "grace@example.org",
      name: "Grace Hopper",
    })
    const [user] = await t.db.select().from(users).where(eq(users.email, "grace@example.org"))
    expect(user?.githubId).toBe("4242")
  })

  test("links an existing account by verified email, then finds it by GitHub id", async () => {
    t = await setup(GITHUB_ENV)
    const { user } = await t.client("grace@example.org")
    const first = await githubSignIn(fakeGithub({}))
    expect(await me(cookiePair(cookieOf(first, SESSION_COOKIE)))).toMatchObject({ id: user.id })
    // GitHub's primary email changed; the GitHub id still finds the account.
    const moved = fakeGithub({
      emails: [{ email: "new@example.org", primary: true, verified: true }],
    })
    const second = await githubSignIn(moved)
    expect(await me(cookiePair(cookieOf(second, SESSION_COOKIE)))).toMatchObject({ id: user.id })
  })

  test("rejects a bad state, a bad code, an unverified email and a linked account", async () => {
    t = await setup(GITHUB_ENV)
    const location = async (p: Promise<Response>) => (await p).headers.get("location")
    expect(await location(githubSignIn(fakeGithub({}), { state: "forged" }))).toBe(
      "/?auth_error=github_failed",
    )
    expect(await location(githubSignIn(fakeGithub({}), { code: "stolen" }))).toBe(
      "/?auth_error=github_failed",
    )
    const unverified = fakeGithub({
      emails: [{ email: "g@example.org", primary: true, verified: false }],
    })
    expect(await location(githubSignIn(unverified))).toBe("/?auth_error=github_failed")
    const callback = await t.api.request("/api/auth/github/callback?code=good-code&state=x")
    expect(callback.headers.get("location")).toBe("/?auth_error=github_failed")

    const { user } = await t.client("grace@example.org")
    await t.db.update(users).set({ githubId: "1" }).where(eq(users.id, user.id))
    expect(await location(githubSignIn(fakeGithub({ id: 2 })))).toBe("/?auth_error=github_conflict")
    const disposable = fakeGithub({
      id: 3,
      emails: [{ email: "g@yopmail.com", primary: true, verified: true }],
    })
    expect(await location(githubSignIn(disposable))).toBe("/?auth_error=email_blocked")
    expect(t.lines.some((l) => JSON.stringify(l).includes("gho_token"))).toBe(false)
  })

  test("returns to a same-origin `next`", async () => {
    t = await setup(GITHUB_ENV)
    const next = "/api/edge/authorize?box=b1&next=%2F"
    expect((await githubSignIn(fakeGithub({}), { next })).headers.get("location")).toBe(next)
    const evil = await githubSignIn(fakeGithub({}), { next: "//evil.example" })
    expect(evil.headers.get("location")).toBe("/")
  })

  test("off without a client id", async () => {
    t = await setup()
    const res = await t.api.request("/api/auth/github")
    expect(res.headers.get("location")).toBe("/?auth_error=github_unavailable")
  })
})
