import { describe, expect, test } from "bun:test"
import type { Box, BoxPerson, Me, TeamActivity, TeamPeople } from "@workspace/cloud-contract"
import { MAX_TEAM_MEMBERS } from "@workspace/cloud-contract"
import { TEAM_HEADER } from "@workspace/cloud-contract/constants"
import { boxes, users } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { decodeJwt } from "jose"
import { sha256Hex } from "../src/lib/crypto"
import { customerWithBox, mailEnv, type TestOptions } from "./helpers"

const EDGE_KEY = "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg"

/** Alice has a box, Bob joined her team with `role` and works in it. */
async function withMember(role: "admin" | "member", options: TestOptions = {}) {
  const c = await customerWithBox("alice@example.com", "alice-box", options)
  const alice = c.b
  await alice.rpc("team/invite", { email: "Bob@Example.com", role })
  const bob = await c.t.signUp("bob@example.com", "Bob")
  const [invitation] = (await bob.rpc<Me>("me")).invites
  await bob.rpc("team/accept", { id: invitation?.id })
  const bobId = (await bob.rpc<Me>("me")).user.id
  await alice.rpc("boxes/setAccess", { id: c.box.id, members: null })
  return { ...c, alice, bob, bobId }
}

describe("invitations", () => {
  test("only the invited address sees and accepts one, once", async () => {
    const {
      t,
      b: alice,
      box,
    } = await customerWithBox("alice@example.com", "alice-box", {
      env: mailEnv,
    })
    expect(await alice.rpc("team/invite", { email: "bob@example.com", role: "member" })).toEqual({
      emailed: true,
    })
    const mail = t.outbound.find((c) => c.url.includes("resend"))
    const sent = JSON.parse(mail?.body ?? "{}")
    expect(sent).toMatchObject({
      to: ["bob@example.com"],
      subject: "Join Test User team on Agentbox",
    })
    for (const body of [sent.text, sent.html]) {
      expect(body.replace(/<[^>]+>/g, "")).toContain("alice@example.com invited you")
      expect(body).toMatch(/https?:\/\/[^"\s]+\/team/)
    }
    expect(sent.html).toContain("&#34;Test User team&#34;")
    // Light, with dark colors for mail apps in dark mode.
    expect(sent.html).toContain('content="light dark"')
    expect(sent.html).toContain("prefers-color-scheme:dark")

    const bob = await t.signUp("bob@example.com", "Bob")
    const eve = await t.signUp("eve@example.com", "Eve")
    const me = await bob.rpc<Me>("me")
    expect(me).toMatchObject({ next: "team", team: { role: "owner" } })
    expect(me.invites).toMatchObject([{ invitedBy: "alice@example.com", role: "member" }])
    const id = me.invites[0]?.id
    expect((await eve.rpc<Me>("me")).invites).toEqual([])
    expect(await eve.rpcStatus("team/accept", { id })).toBe(404)

    await bob.rpc("team/accept", { id })
    expect(await bob.rpcStatus("team/accept", { id })).toBe(404)
    const joined = await bob.rpc<Me>("me")
    expect(joined).toMatchObject({ next: "boxes", team: { role: "member" }, invites: [] })
    expect(joined.teams.map((x) => x.role)).toEqual(["owner", "member"])
    // A new box is not for the team until an admin shares it, also not by its address.
    const edge = async () => {
      const query = `box=${box.id}&user=${joined.user.id}`
      return (await t.browser().request(`/api/edge/access?${query}`)).status
    }
    expect(await bob.rpc<Box[]>("boxes/list")).toEqual([])
    expect(await bob.rpcStatus("boxes/openUrl", { id: box.id })).toBe(404)
    expect(await edge()).toBe(403)
    await alice.rpc("boxes/setAccess", { id: box.id, members: null })
    expect((await bob.rpc<Box[]>("boxes/list")).map((x) => x.name)).toEqual(["alice-box"])
    expect(await edge()).toBe(200)
  })

  test("an unverified address gets nothing", async () => {
    const { t, b: alice } = await customerWithBox()
    const bob = await t.signUp("bob@example.com")
    await alice.rpc("team/invite", { email: "bob@example.com", role: "member" })
    const id = (await bob.rpc<Me>("me")).invites[0]?.id
    await t.db.update(users).set({ emailVerified: false }).where(eq(users.email, "bob@example.com"))
    expect((await bob.rpc<Me>("me")).invites).toEqual([])
    expect(await bob.rpcStatus("team/accept", { id })).toBe(404)
  })

  test("expire, can be revoked, declined and renewed", async () => {
    const { t, b: alice } = await customerWithBox()
    const bob = await t.signUp("bob@example.com")
    const invite = () => alice.rpc("team/invite", { email: "bob@example.com", role: "member" })
    const invites = async () => (await bob.rpc<Me>("me")).invites
    await invite()
    t.clock.now += 15 * 24 * 60 * 60_000
    expect(await invites()).toEqual([])
    await invite()
    const [open] = await invites()
    expect(open).toBeDefined()
    expect(await bob.rpcStatus("team/revokeInvite", { id: open?.id })).toBe(404)
    await alice.rpc("team/revokeInvite", { id: open?.id })
    expect(await invites()).toEqual([])
    await invite()
    await bob.rpc("team/decline", { id: (await invites())[0]?.id })
    expect((await alice.rpc<TeamPeople>("team/people")).invites).toEqual([])
  })

  test("a team has a limit, and nobody is in it twice", async () => {
    const { b: alice } = await customerWithBox("alice@example.com")
    const invite = (email: string) => alice.rpcStatus("team/invite", { email, role: "member" })
    expect(await invite("alice@example.com")).toBe(409)
    for (let i = 0; i < MAX_TEAM_MEMBERS; i++) expect(await invite(`p${i}@example.com`)).toBe(200)
    expect(await invite("p0@example.com")).toBe(200)
    expect(await invite("one-more@example.com")).toBe(412)
  })

  test("a team name cannot carry a link into the email", async () => {
    const { b: alice } = await customerWithBox()
    expect(await alice.rpcStatus("team/rename", { name: "https://evil.example" })).toBe(400)
    await alice.rpc("team/rename", { name: "Finance" })
    expect((await alice.rpc<Me>("me")).team.name).toBe("Finance")
  })
})

describe("roles", () => {
  test("a member uses boxes, but does not order, delete, pay or invite", async () => {
    const { bob, box, bobId, t } = await withMember("member")
    expect(await bob.rpcStatus("boxes/get", { id: box.id })).toBe(200)
    expect(await bob.rpcStatus("boxes/stop", { id: box.id })).toBe(200)
    expect(await bob.rpcStatus("boxes/start", { id: box.id })).toBe(200)
    const forbidden: [string, object?][] = [
      ["boxes/create", { name: "bobs-box", location: "fsn1", size: "standard" }],
      ["boxes/retry", { id: box.id }],
      ["boxes/backups", { id: box.id }],
      ["boxes/restore", { id: box.id, backupId: "x", confirmName: box.name }],
      ["boxes/delete", { id: box.id, confirmName: box.name }],
      ["billing/get"],
      ["billing/history"],
      ["billing/checkout", { boxId: box.id }],
      ["billing/portal", {}],
      ["billing/keep", { boxId: box.id }],
      ["team/rename", { name: "Mine" }],
      ["team/invite", { email: "x@example.com", role: "admin" }],
      ["team/setRole", { userId: bobId, role: "admin" }],
      ["team/revokeInvite", { id: "inv_x" }],
      ["team/remove", { userId: (await t.db.query.customers.findFirst())?.userId }],
    ]
    for (const [path, input] of forbidden)
      expect({ path, status: await bob.rpcStatus(path, input) }).toEqual({ path, status: 403 })
  })

  test("an admin orders for the team and the owner gets the invoice", async () => {
    const { bob, alice, box, t } = await withMember("admin")
    expect(await bob.rpcStatus("billing/checkout", { boxId: box.id })).toBe(200)
    const created = t.outbound.find((c) => c.url.endsWith("/v1/customers"))
    expect(new URLSearchParams(created?.body).get("email")).toBe("alice@example.com")
    const owner = (await alice.rpc<Me>("me")).user.id
    expect(await bob.rpcStatus("team/remove", { userId: owner })).toBe(404)
    expect(await bob.rpcStatus("team/setRole", { userId: owner, role: "member" })).toBe(404)
  })

  test("a box can be limited to some members", async () => {
    const { bob, bobId, alice, box, t } = await withMember("member")
    const edge = async () =>
      (await t.browser().request(`/api/edge/access?box=${box.id}&user=${bobId}`)).status
    const limit = (members: string[] | null) =>
      alice.rpc<Box>("boxes/setAccess", { id: box.id, members })
    expect(await bob.rpcStatus("boxes/setAccess", { id: box.id, members: null })).toBe(403)

    expect((await limit(["usr_stranger"])).access).toEqual([])
    expect(await bob.rpc<Box[]>("boxes/list")).toEqual([])
    for (const path of ["get", "progress", "stop", "openUrl"])
      expect(await bob.rpcStatus(`boxes/${path}`, { id: box.id })).toBe(404)
    expect(await edge()).toBe(403)
    expect(await alice.rpc<Box[]>("boxes/list")).toHaveLength(1)

    expect((await limit([bobId])).access).toEqual([bobId])
    expect(await bob.rpc<Box[]>("boxes/list")).toHaveLength(1)
    expect(await edge()).toBe(200)

    // The box reports who paired a device and learns who may no longer use it.
    const token = "known-callback-token"
    await t.db
      .update(boxes)
      .set({ callbackTokenHash: await sha256Hex(token) })
      .where(eq(boxes.id, box.id))
    const report = async (extra = {}) => {
      const res = await t.browser().request("/api/box/callback", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          box_id: box.id,
          version: "1.2.3",
          healthy: true,
          onboarding_complete: true,
          endpoint_id: "ep1",
          members: [bobId, "usr_stranger"],
          ...extra,
        }),
      })
      return (await res.json()) as { gone: string[]; people?: BoxPerson[] }
    }
    const gone = async () => (await report()).gone
    expect(await gone()).toEqual(["usr_stranger"])

    await limit([])
    expect(await gone()).toEqual([bobId, "usr_stranger"])

    // A box with a team of its own gets everybody who may use it, others no names at all.
    expect(await report()).not.toHaveProperty("people")
    expect(await report()).not.toHaveProperty("host")
    t.env.EDGE_PUBLIC_KEY = EDGE_KEY
    expect(await report()).toMatchObject({ host: "alice-box.box.test.example" })
    const people = async () => (await report({ members_in_box: true })).people
    const owner = { name: "Test User", email: "alice@example.com", role: "owner" }
    expect(await people()).toMatchObject([owner])
    expect(await alice.rpc("boxes/get", { id: box.id })).toMatchObject({ membersInBox: true })
    await alice.rpc("team/invite", { email: "eve@example.com", role: "admin" })
    await limit([bobId])
    expect(await people()).toMatchObject([owner, { id: bobId, role: "member" }])
    await limit([])
    await alice.rpc("team/setRole", { userId: bobId, role: "admin" })
    expect(await edge()).toBe(200)
    expect(await people()).toMatchObject([owner, { id: bobId, role: "admin" }])
    await alice.rpc("team/setRole", { userId: bobId, role: "member" })
    await limit(null)
    expect(await edge()).toBe(200)
  })

  test("the box sees its owner, the edge learns who it really is", async () => {
    const { bob, bobId, alice, box, makeReady, t } = await withMember("member", {
      env: { EDGE_PUBLIC_KEY: EDGE_KEY },
      respond: ({ url }) =>
        url.endsWith("/identity") ? Response.json({ endpointId: "e".repeat(64) }) : undefined,
    })
    await makeReady()
    await t.db
      .update(boxes)
      .set({ edgeTrusted: true, endpointId: "e".repeat(64) })
      .where(eq(boxes.id, box.id))
    const claims = async (who: typeof bob) => {
      const { url } = await who.rpc<{ url: string }>("boxes/openUrl", { id: box.id })
      return decodeJwt(new URL(url).searchParams.get("ticket") ?? "")
    }
    const aliceId = (await alice.rpc<Me>("me")).user.id
    expect(await claims(bob)).toMatchObject({
      sub: aliceId,
      member: bobId,
      memberName: expect.any(String),
      memberRole: "member",
      memberEmail: "bob@example.com",
    })
    const own = await claims(alice)
    expect(own.sub).toBe(aliceId)
    expect(own.member).toBeUndefined()
    expect(own.memberName).toBeUndefined()
  })
})

describe("leaving", () => {
  test("a removed member loses the team at once, also at the edge", async () => {
    const { bob, bobId, alice, box, t } = await withMember("member")
    const access = async (user: string) =>
      (await t.browser().request(`/api/edge/access?box=${box.id}&user=${user}`)).status
    expect(await access(bobId)).toBe(200)
    await alice.rpc("team/remove", { userId: bobId })
    expect(await access(bobId)).toBe(403)
    expect(await bob.rpc<Box[]>("boxes/list")).toEqual([])
    expect(await bob.rpcStatus("boxes/get", { id: box.id })).toBe(404)
    expect((await bob.rpc<Me>("me")).team.role).toBe("owner")
  })

  test("an admin who is removed cannot come back through their own invitation", async () => {
    const { t, alice, bob, bobId } = await withMember("admin")
    const second = await t.signUp("bob2@example.com")
    const invites = async () => (await second.rpc<Me>("me")).invites
    await bob.rpc("team/invite", { email: "bob2@example.com", role: "admin" })
    expect(await invites()).toHaveLength(1)
    await alice.rpc("team/setRole", { userId: bobId, role: "member" })
    expect(await invites()).toEqual([])
    await alice.rpc("team/setRole", { userId: bobId, role: "admin" })
    await bob.rpc("team/invite", { email: "bob2@example.com", role: "admin" })
    await alice.rpc("team/remove", { userId: bobId })
    expect(await invites()).toEqual([])
  })

  test("nothing is ordered for a team the page does not show", async () => {
    const { bob, box } = await withMember("admin")
    const { team, teams } = await bob.rpc<Me>("me")
    const own = teams.find((x) => x.id !== team.id)
    const checkout = async (shown?: string) =>
      (
        await bob.request("/api/rpc/billing/checkout", {
          json: { json: { boxId: box.id } },
          headers: { [TEAM_HEADER]: shown ?? "" },
        })
      ).status
    expect(await checkout(own?.id)).toBe(409)
    expect(await checkout(team.id)).toBe(200)
  })

  test("leaving a team does not hit the one another tab switched to", async () => {
    const { bob, bobId, alice } = await withMember("member")
    const { team, teams } = await bob.rpc<Me>("me")
    const leave = async (shown?: string) =>
      (
        await bob.request("/api/rpc/team/remove", {
          json: { json: { userId: bobId } },
          headers: { [TEAM_HEADER]: shown ?? "" },
        })
      ).status
    expect(await leave(teams.find((x) => x.id !== team.id)?.id)).toBe(409)
    expect((await alice.rpc<TeamPeople>("team/people")).members).toHaveLength(2)
    expect(await leave(team.id)).toBe(200)
  })

  test("the way back from Stripe leads to the team that was billed", async () => {
    const { bob } = await withMember("admin")
    const { team, teams } = await bob.rpc<Me>("me")
    const own = teams.find((x) => x.id !== team.id)
    await bob.rpc("team/switch", { id: own?.id })
    await bob.request(`/api/billing/return?team=${team.id}`)
    expect((await bob.rpc<Me>("me")).team.id).toBe(team.id)
    await bob.request("/api/billing/return?team=cus_stranger")
    expect((await bob.rpc<Me>("me")).team.id).toBe(team.id)
  })

  test("a link from a box leads to the team of the box", async () => {
    const { bob, box } = await withMember("admin")
    const { team, teams } = await bob.rpc<Me>("me")
    const own = teams.find((x) => x.id !== team.id)
    await bob.rpc("team/switch", { id: own?.id })
    const open = async (query: string) =>
      (await bob.request(`/from-box?${query}`)).headers.get("location")
    expect(await open("box=box_unknown&to=billing")).toBe("/boxes")
    expect((await bob.rpc<Me>("me")).team.id).toBe(own?.id ?? "")
    expect(await open(`box=${box.id}&to=billing`)).toBe("/billing")
    expect((await bob.rpc<Me>("me")).team.id).toBe(team.id)
    expect(await open(`box=${box.id}&to=new`)).toBe("/new")
    expect(await open(`box=${box.id}&to=//evil.example`)).toBe("/boxes")
  })

  test("a link from a box shows a stranger, a member and a visitor nothing of its billing", async () => {
    const { t, bob, box } = await withMember("member")
    const link = `/from-box?box=${box.id}&to=billing`
    const open = async (b: typeof bob) => (await b.request(link)).headers.get("location")
    expect(await open(bob)).toBe("/boxes")
    expect(await open(await t.signUp("stranger@example.com"))).toBe("/boxes")
    expect(await open(t.browser())).toBe(`/login?next=${encodeURIComponent(link)}`)
  })

  test("in the new journey every link from a box leads to the page it names", async () => {
    for (const [role, billing, order] of [
      ["admin", "/billing", "/new"],
      ["member", "/billing", "/boxes"],
    ] as const) {
      const { t, bob, box } = await withMember(role, { env: { JOURNEY: "1" } })
      const { team, teams } = await bob.rpc<Me>("me")
      const own = teams.find((x) => x.id !== team.id)
      const open = async (to: string) => {
        await bob.rpc("team/switch", { id: own?.id })
        const res = await bob.request(`/from-box?${new URLSearchParams({ box: box.id, to })}`)
        return res.headers.get("location")
      }
      const expected = { boxes: "/boxes", access: "/access", billing, new: order }
      for (const [to, page] of Object.entries(expected)) {
        expect({ to, page: await open(to) }).toEqual({ to, page })
        expect((await bob.rpc<Me>("me")).team.id).toBe(team.id)
      }
      expect(await open("account")).toBe("/account")
      for (const to of ["//evil.example", "https://evil.example", "constructor", ""])
        expect(await open(to)).toBe("/boxes")
      const stranger = await t.signUp("stranger@example.com")
      const res = await stranger.request(`/from-box?box=${box.id}&to=billing`)
      expect(res.headers.get("location")).toBe("/boxes")
    }
  })

  test("without the new journey, access leads to the team page", async () => {
    const { bob, box } = await withMember("member")
    const res = await bob.request(`/from-box?box=${box.id}&to=access`)
    expect(res.headers.get("location")).toBe("/team")
  })

  test("a member cannot change billing through the way back from Stripe", async () => {
    const { t, bob } = await withMember("member")
    const calls = t.outbound.length
    const res = await bob.request("/api/billing/return?flow=portal&card=x")
    expect(res.headers.get("location")).toBe("/boxes")
    expect(t.outbound).toHaveLength(calls)
  })

  test("a personal name cannot carry a link into the email", async () => {
    const { t, b: alice } = await customerWithBox("a@example.com", "a-box", { env: mailEnv })
    await alice.rpc("account/update", { name: "Refund https://evil.example" })
    await alice.rpc("team/invite", { email: "bob@example.com", role: "member" })
    const mail = t.outbound.find((c) => c.url.includes("resend"))
    expect(mail?.body).not.toContain("https://evil")
  })

  test("a new browser starts in the team with the box, not at the order of one", async () => {
    const { t, box } = await withMember("member")
    const again = await t.signUp("bob@example.com", "Bob")
    expect(await again.rpc<Me>("me")).toMatchObject({ next: "boxes", team: { role: "member" } })
    expect(await again.rpc<Box[]>("boxes/list")).toMatchObject([{ id: box.id }])
    // Who has an own box starts at that one, member elsewhere or not.
    const owner = await t.signUp("alice@example.com")
    expect(await owner.rpc<Me>("me")).toMatchObject({ team: { role: "owner" } })
  })

  test("switching goes only to teams of the user, and a member can leave", async () => {
    const { bob, bobId, alice, t } = await withMember("member")
    const { teams } = await bob.rpc<Me>("me")
    await bob.rpc("team/switch", { id: teams[0]?.id })
    expect(await bob.rpc<Box[]>("boxes/list")).toEqual([])
    await bob.rpc("team/switch", { id: teams[1]?.id })
    expect(await bob.rpc<Box[]>("boxes/list")).toHaveLength(1)
    const eve = await t.signUp("eve@example.com")
    expect(await eve.rpcStatus("team/switch", { id: teams[1]?.id })).toBe(404)
    await bob.rpc("team/remove", { userId: bobId })
    expect((await alice.rpc<TeamPeople>("team/people")).members).toHaveLength(1)
  })

  test("a member who deletes their account leaves the boxes of the team alone", async () => {
    const { bob, alice, box } = await withMember("admin")
    await bob.rpc("account/delete", { confirmEmail: "bob@example.com" })
    expect((await alice.rpc<Box>("boxes/get", { id: box.id })).desiredState).toBe("running")
    expect((await alice.rpc<TeamPeople>("team/people")).members).toHaveLength(1)
  })

  test("a team ends with the account of its owner", async () => {
    const { bob, alice } = await withMember("member")
    await alice.rpc("account/delete", { confirmEmail: "alice@example.com" })
    const me = await bob.rpc<Me>("me")
    expect(me.teams).toHaveLength(1)
    expect(me.team.role).toBe("owner")
    expect(await bob.rpc<Box[]>("boxes/list")).toEqual([])
  })
})

describe("activity", () => {
  const story = (list: TeamActivity[]) =>
    list.map((a) => [a.by, a.action, a.target, a.detail].filter(Boolean).join(" "))

  test("admins see who did what, repeats count once, other teams see nothing", async () => {
    const { alice, bob, bobId, box, makeReady } = await withMember("member")
    await makeReady()
    await bob.rpc("boxes/stop", { id: box.id })
    await bob.rpc("boxes/stop", { id: box.id })
    await alice.rpc("team/setRole", { userId: bobId, role: "admin" })
    const seen = await bob.rpc<TeamActivity[]>("team/activity")
    expect(story(seen).slice(0, 5)).toEqual([
      "Test User team.role Bob admin",
      "Bob box.stopped alice-box",
      "Test User box.access alice-box all",
      "Bob team.joined member",
      "Test User team.invited member",
    ])
    await alice.rpc("team/remove", { userId: bobId })
    expect(story(await alice.rpc<TeamActivity[]>("team/activity"))[0]).toBe(
      "Test User team.removed Bob",
    )
    // Back in his own team, where nothing happened.
    expect(await bob.rpc<TeamActivity[]>("team/activity")).toEqual([])
  })

  test("members do not see it", async () => {
    const { bob } = await withMember("member")
    expect(await bob.rpcStatus("team/activity")).toBe(403)
  })
})
