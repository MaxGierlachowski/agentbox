import { describe, expect, test } from "bun:test"
import { boxes, googleRequests } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import type { Env } from "../src/env"
import { base64url, sha256Hex } from "../src/lib/crypto"
import { customerWithBox, type Outbound, type TestOptions } from "./helpers"

const googleEnv: Partial<Env> = {
  GOOGLE_CLIENT_ID: "google-app",
  GOOGLE_CLIENT_SECRET: "google-secret",
}
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const TOKEN = "known-callback-token"
const VERIFIER = "v".repeat(43)
const S = "https://www.googleapis.com/auth/"
const CALENDAR = `${S}calendar.calendarlist.readonly ${S}calendar.events.freebusy ${S}calendar.events`

async function boxAndOwner(options: TestOptions = { env: googleEnv }) {
  let answer: () => Response = () =>
    Response.json({
      ...{ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3599 },
      ...{ scope: CALENDAR, id_token: "not passed on" },
    })
  const respond = (call: Outbound) => (call.url === TOKEN_URL ? answer() : undefined)
  const { t, b, box } = await customerWithBox("owner@example.com", "home-box", {
    ...options,
    respond,
  })
  await t.db
    .update(boxes)
    .set({ callbackTokenHash: await sha256Hex(TOKEN), state: "ready" })
    .where(eq(boxes.id, box.id))
  const call = (path: string, input: object, token = TOKEN) =>
    t.app.request(
      `https://app.test.example/api/box/google/${path}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ box_id: box.id, ...input }),
      },
      t.env,
    )
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER))
  const start = async () => {
    const res = await call("start", {
      service: "calendar",
      code_challenge: base64url(new Uint8Array(digest)),
    })
    return (await res.json()) as { request_id: string; url: string }
  }
  /** The owner clicks on to Google; returns the address there. */
  const open = async (who: typeof b, request: string) => {
    const res = await who.request("/api/google/open", {
      method: "POST",
      body: new URLSearchParams({ request }),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    })
    return new URL(res.headers.get("location") ?? "https://none.example/")
  }
  const collect = (request_id: string) => call("token", { request_id, code_verifier: VERIFIER })
  const google = { answers: (next: () => Response) => (answer = next) }
  return { t, b, box, call, start, open, collect, google }
}

describe("Google for a box", () => {
  test("start, consent, and the box collects the tokens once", async () => {
    const { t, b, box, start, open, collect } = await boxAndOwner()
    const { request_id, url } = await start()
    expect(url).toBe(`https://app.test.example/connect-google?request=${request_id}`)

    const page = await b.request(`/connect-google?request=${request_id}`)
    expect(await page.text()).toContain(`Connect Google Calendar to ${box.name}?`)
    expect(page.headers.get("content-security-policy")).toContain("https://accounts.google.com")
    expect((await collect(request_id)).status).toBe(202)

    const to = await open(b, request_id)
    expect(to.origin).toBe("https://accounts.google.com")
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: "google-app",
      redirect_uri: "https://app.test.example/api/google/callback",
      scope: CALENDAR,
      access_type: "offline",
      code_challenge_method: "S256",
    })
    const back = `/api/google/callback?code=code-1&state=${to.searchParams.get("state")}`
    expect(await (await b.request(back)).text()).toContain("Done.")

    const res = await collect(request_id)
    expect(await res.json()).toEqual({
      tokens: {
        ...{ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3599 },
        ...{ scope: CALENDAR, token_type: "Bearer" },
      },
    })
    const sent = new URLSearchParams(t.outbound.find((o) => o.url === TOKEN_URL)?.body)
    expect(sent.get("code_verifier")).toBe(VERIFIER)
    expect(sent.get("client_secret")).toBe("google-secret")
    // Once only, also for the way back.
    expect(await (await collect(request_id)).json()).toEqual({ error: "expired" })
    expect((await b.request(back)).status).toBe(404)
    expect(await t.db.select().from(googleRequests)).toEqual([])
  })

  test("only the owner, and only in the sign in that went to Google", async () => {
    const { t, b, start, open, collect } = await boxAndOwner()
    const { request_id } = await start()
    const other = await t.signUp("other@example.com")
    expect((await other.request(`/connect-google?request=${request_id}`)).status).toBe(404)
    expect((await open(other, request_id)).origin).toBe("https://none.example")

    const to = await open(b, request_id)
    const back = `/api/google/callback?code=code-1&state=${to.searchParams.get("state")}`
    expect((await other.request(back)).status).toBe(404)
    expect((await t.browser().request(back)).status).toBe(404)
    // The owner on another device is another sign in.
    expect((await (await t.signUp("owner@example.com")).request(back)).status).toBe(404)
    expect((await collect(request_id)).status).toBe(202)
  })

  test("signed out: the sign in comes first and leads back", async () => {
    const { t, start } = await boxAndOwner()
    const { request_id } = await start()
    const res = await t.browser().request(`/connect-google?request=${request_id}`)
    const to = new URL(res.headers.get("location") ?? "", "https://app.test.example")
    expect(to.pathname).toBe("/login")
    expect(to.searchParams.get("next")).toBe(`/connect-google?request=${request_id}`)
  })

  test("a form on another site cannot start it", async () => {
    const { b, start } = await boxAndOwner()
    const { request_id } = await start()
    const res = await b.request("/api/google/open", {
      method: "POST",
      body: new URLSearchParams({ request: request_id }),
      headers: { origin: "https://evil.example" },
    })
    expect(res.status).toBe(403)
  })

  test("a no, too few permissions and a late box each say what happened", async () => {
    const { t, b, start, open, collect, google } = await boxAndOwner()
    const consent = async (query: string) => {
      const { request_id } = await start()
      const state = (await open(b, request_id)).searchParams.get("state")
      await b.request(`/api/google/callback?${query}&state=${state}`)
      return request_id
    }
    const error = async (id: string) =>
      ((await (await collect(id)).json()) as { error: string }).error
    expect(await error(await consent("error=access_denied"))).toBe("denied")
    expect(await error(await consent("error=admin_policy_enforced"))).toBe("blocked_by_admin")
    google.answers(() => Response.json({ access_token: "a", scope: `${S}calendar.events` }))
    expect(await error(await consent("code=c"))).toBe("missing_scope")
    const late = await consent("code=c")
    t.clock.now += 11 * 60_000
    expect(await error(late)).toBe("expired")
  })

  test("a fresh token, and an ended sign in", async () => {
    const { call, google } = await boxAndOwner()
    google.answers(() => Response.json({ access_token: "access-2", expires_in: 3599 }))
    const fresh = await call("refresh", { refresh_token: "refresh-1" })
    expect(await fresh.json()).toMatchObject({ tokens: { access_token: "access-2" } })
    google.answers(() => Response.json({ error: "invalid_grant" }, { status: 400 }))
    const ended = await call("refresh", { refresh_token: "refresh-1" })
    expect([ended.status, await ended.json()]).toEqual([409, { error: "expired" }])
    google.answers(() => Response.json({ error: "invalid_client" }, { status: 401 }))
    expect((await call("refresh", { refresh_token: "refresh-1" })).status).toBe(502)
  })

  test("needs the token of this box", async () => {
    const { call } = await boxAndOwner()
    expect((await call("refresh", { refresh_token: "r" }, "wrong")).status).toBe(401)
    expect((await call("refresh", { box_id: "box_other", refresh_token: "r" })).status).toBe(401)
  })

  test("without the app at Google everything stays off", async () => {
    const { b, call } = await boxAndOwner({ env: { GOOGLE_CLIENT_ID: "google-app" } })
    expect((await call("refresh", { refresh_token: "r" })).status).toBe(404)
    expect((await b.request("/connect-google?request=x")).status).toBe(404)
  })
})
