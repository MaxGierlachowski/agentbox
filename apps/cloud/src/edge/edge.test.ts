// The edge end to end: login hop through the api, forwarding into a local server that stands in
// for the box (the transport the tests swap for iroh), WebSockets and SSE.
import { afterEach, describe, expect, test } from "bun:test"
import { EDGE_IDENTITY_HEADER, verifyEdgeIdentity } from "@workspace/box-cloud"
import { boxes } from "@workspace/cloud-db"
import type { Server } from "bun"
import { eq } from "drizzle-orm"
import { createSession, SESSION_COOKIE } from "../api/session"
import { seconds } from "../runtime"
import { APP_URL, setup } from "../testing"
import { createEdge } from "./edge"
import { EDGE_COOKIE, mintCode, safeNext, sealSession } from "./login"
import { httpTransport } from "./transport"

const DOMAIN = "box.example.test"

type Ctx = Awaited<ReturnType<typeof start>>
let ctx: Ctx | undefined
afterEach(async () => {
  await ctx?.stop()
  ctx = undefined
})

/** A box: echoes what it got, sets cookies, streams SSE when released, echoes WebSockets. */
function fakeBox() {
  let release = () => {}
  const server = Bun.serve<undefined>({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url)
      if (url.pathname === "/ws")
        return srv.upgrade(req) ? undefined : new Response("", { status: 400 })
      if (url.pathname === "/cookies") {
        const h = new Headers()
        h.append("set-cookie", "agentbox_session=box; Path=/; HttpOnly")
        h.append("set-cookie", "wide=1; Domain=box.example.test; Path=/")
        h.append("set-cookie", `${EDGE_COOKIE}=forged; Path=/; Secure`)
        return new Response("ok", { headers: h })
      }
      if (url.pathname === "/sse") {
        const enc = new TextEncoder()
        const body = new ReadableStream({
          async start(c) {
            c.enqueue(enc.encode("data: one\n\n"))
            await new Promise<void>((r) => {
              release = r
            })
            c.enqueue(enc.encode("data: two\n\n"))
            c.close()
          },
        })
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      if (url.pathname === "/moved")
        return new Response(null, { status: 302, headers: { location: "/x" } })
      return Response.json({
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(req.headers),
        body: await req.text(),
      })
    },
    websocket: {
      message(ws, m) {
        ws.send(m)
      },
    },
  })
  return { server, release: () => release() }
}

async function start() {
  const t = await setup()
  const box = fakeBox()
  const edge = createEdge({
    config: t.d.config,
    db: t.db,
    clock: t.clock,
    log: t.d.log,
    signingKey: t.d.config.secrets.edgeSigningKey ?? "",
    transport: httpTransport((id) =>
      id === "ep-1" ? `http://127.0.0.1:${box.server.port}` : undefined,
    ),
  })
  const server: Server<unknown> = Bun.serve({
    port: 0,
    fetch: edge.fetch as never,
    websocket: edge.websocket as never,
  })

  /** A ready box of `email`, reachable at endpoint ep-1. */
  async function readyBox(email = "ada@example.org", state: "ready" | "booting" = "ready") {
    const { user, rpc } = await t.client(email)
    const created = await rpc.boxes.create({ name: "dev" })
    await t.db.update(boxes).set({ state, endpointId: "ep-1" }).where(eq(boxes.id, created.id))
    const { token } = await createSession(t.d, user.id)
    return { user, box: created, host: `${created.slug}.${DOMAIN}`, session: token }
  }

  /** A request to the edge as the browser sends it to `https://<host>`. */
  const edgeFetch = (host: string, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set("host", host)
    return fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers, redirect: "manual" })
  }

  /** authorize (api) → callback (edge): the edge cookie for `host`. */
  async function signIn(slug: string, session: string, next = "/") {
    const auth = await t.api.request(
      `${APP_URL}/api/edge/authorize?box=${slug}&next=${encodeURIComponent(next)}`,
      { headers: { cookie: `${SESSION_COOKIE}=${session}` } },
    )
    expect(auth.status).toBe(302)
    const to = new URL(auth.headers.get("location") ?? "")
    expect(to.origin).toBe(`https://${slug}.${DOMAIN}`)
    const cb = await edgeFetch(to.host, `${to.pathname}${to.search}`)
    return { cb, callbackPath: `${to.pathname}${to.search}` }
  }

  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${EDGE_COOKIE}=`))
      ?.split(";")[0] ?? ""

  return {
    t,
    box,
    port: server.port,
    readyBox,
    edgeFetch,
    signIn,
    cookieOf,
    async stop() {
      server.stop(true)
      box.server.stop(true)
      await t.close()
    },
  }
}

describe("edge login hop", () => {
  test("authorize → callback → cookie → forward, with a valid identity and no edge cookie", async () => {
    ctx = await start()
    const { t, readyBox, edgeFetch, signIn, cookieOf } = ctx
    const { user, box, host, session } = await readyBox()

    const first = await edgeFetch(host, "/hermes/?x=1")
    expect(first.status).toBe(302)
    expect(first.headers.get("location")).toBe(
      `${APP_URL}/api/edge/authorize?box=${box.slug}&next=${encodeURIComponent("/hermes/?x=1")}`,
    )

    const { cb } = await signIn(box.slug, session, "/hermes/?x=1")
    expect(cb.status).toBe(302)
    expect(cb.headers.get("location")).toBe("/hermes/?x=1")
    const set = cb.headers.getSetCookie().join("\n")
    expect(set).toContain("Secure")
    expect(set).toContain("HttpOnly")
    expect(set).toContain("SameSite=Lax")
    expect(set).toContain("Max-Age=28800")
    expect(set).not.toContain("Domain")

    const res = await edgeFetch(host, "/echo?q=1", {
      headers: {
        cookie: `${cookieOf(cb)}; agentbox_session=box-own`,
        [EDGE_IDENTITY_HEADER]: "forged",
        "x-iroh-remote-id": "forged",
        "x-agentbox-via": "lan",
        "x-forwarded-for": "1.2.3.4",
        "accept-language": "en",
      },
    })
    expect(res.status).toBe(200)
    const seen = (await res.json()) as { path: string; headers: Record<string, string> }
    expect(seen.path).toBe("/echo?q=1")
    expect(seen.headers.cookie).toBe("agentbox_session=box-own")
    expect(seen.headers["x-iroh-remote-id"]).toBeUndefined()
    expect(seen.headers["x-agentbox-via"]).toBeUndefined()
    expect(seen.headers["x-forwarded-for"]).toBeUndefined()
    expect(seen.headers["accept-language"]).toBe("en")
    const claims = await verifyEdgeIdentity(seen.headers[EDGE_IDENTITY_HEADER] ?? "", {
      boxId: box.id,
      publicKeys: [t.keys.edge.publicKey],
      at: seconds(t.clock.now()),
    })
    expect(claims).toMatchObject({ sub: user.id, email: "ada@example.org", aud: box.id })
  })

  test("someone else's box: the api refuses; no session: sign in first", async () => {
    ctx = await start()
    const { t, readyBox } = ctx
    const { box } = await readyBox("ada@example.org")
    const { session: bob } = await readyBox("bob@example.org")
    const url = `${APP_URL}/api/edge/authorize?box=${box.slug}&next=%2F`
    const denied = await t.api.request(url, { headers: { cookie: `${SESSION_COOKIE}=${bob}` } })
    expect(denied.status).toBe(404)
    const anonymous = await t.api.request(url)
    expect(anonymous.status).toBe(302)
    expect(anonymous.headers.get("location")).toStartWith(
      "/sign-in/?next=%2Fapi%2Fedge%2Fauthorize",
    )
  })

  test("a code works once, within 60 s, for its own box only", async () => {
    ctx = await start()
    const { t, readyBox, edgeFetch, signIn } = ctx
    const a = await readyBox()
    const { cb, callbackPath } = await signIn(a.box.slug, a.session)
    expect(cb.status).toBe(302)
    expect((await edgeFetch(a.host, callbackPath)).status).toBe(400)

    await mintCode(t.db, t.clock.now(), "late-code", a.box.id, a.user.id)
    t.clock.advance(61_000)
    expect((await edgeFetch(a.host, "/__edge/callback?code=late-code&next=%2F")).status).toBe(400)

    const b = await readyBox("ada@example.org")
    await mintCode(t.db, t.clock.now(), "a-code", a.box.id, a.user.id)
    expect((await edgeFetch(b.host, "/__edge/callback?code=a-code&next=%2F")).status).toBe(400)
  })

  test("a cookie for one box does not open another", async () => {
    ctx = await start()
    const { readyBox, edgeFetch, signIn, cookieOf } = ctx
    const a = await readyBox()
    const b = await readyBox()
    const { cb } = await signIn(a.box.slug, a.session)
    const res = await edgeFetch(b.host, "/", { headers: { cookie: cookieOf(cb) } })
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toContain("/api/edge/authorize")
  })

  test("open redirects are refused on both hops", async () => {
    ctx = await start()
    const { t, readyBox, edgeFetch } = ctx
    const a = await readyBox()
    for (const next of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "evil",
      "/\u0000x",
    ]) {
      expect(safeNext(next)).toBeNull()
      const res = await t.api.request(
        `${APP_URL}/api/edge/authorize?box=${a.box.slug}&next=${encodeURIComponent(next)}`,
        { headers: { cookie: `${SESSION_COOKIE}=${a.session}` } },
      )
      expect(res.status).toBe(400)
      await mintCode(t.db, t.clock.now(), "c", a.box.id, a.user.id)
      const cb = await edgeFetch(a.host, `/__edge/callback?code=c&next=${encodeURIComponent(next)}`)
      expect(cb.status).toBe(400)
      expect(cb.headers.get("location")).toBeNull()
      await t.db.execute("delete from edge_codes" as never)
    }
    expect(safeNext("/a/b?c=1#d")).toBe("/a/b?c=1#d")
  })
})

describe("edge forwarding", () => {
  async function signedIn(state: "ready" | "booting" = "ready") {
    ctx = await start()
    const a = await ctx.readyBox("ada@example.org", state)
    const { cb } = await ctx.signIn(a.box.slug, a.session)
    const origin = `https://${a.host}`
    return { ...a, ctx, cookie: ctx.cookieOf(cb), origin }
  }

  test("box cookies pass, unless they reach beyond the box's host or forge the edge's", async () => {
    const { ctx, host, cookie } = await signedIn()
    const res = await ctx.edgeFetch(host, "/cookies", { headers: { cookie } })
    expect(res.headers.getSetCookie()).toEqual(["agentbox_session=box; Path=/; HttpOnly"])
  })

  test("redirects from the box come back as they are", async () => {
    const { ctx, host, cookie } = await signedIn()
    const res = await ctx.edgeFetch(host, "/moved", { headers: { cookie } })
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toBe("/x")
  })

  test("writes need the box's own origin; the box gets them without Origin", async () => {
    const { ctx, host, cookie, origin } = await signedIn()
    const post = (o: string) =>
      ctx.edgeFetch(host, "/api/rpc/x", {
        method: "POST",
        headers: { cookie, origin: o, "content-type": "application/json" },
        body: '{"a":1}',
      })
    const sibling = await post(`https://other.${DOMAIN}`)
    expect(sibling.status).toBe(403)
    const own = await post(origin)
    const seen = (await own.json()) as {
      method: string
      body: string
      headers: Record<string, string>
    }
    expect(seen).toMatchObject({ method: "POST", body: '{"a":1}' })
    expect(seen.headers.origin).toBeUndefined()
  })

  test("SSE arrives chunk by chunk", async () => {
    const { ctx, host, cookie } = await signedIn()
    const res = await ctx.edgeFetch(host, "/sse", { headers: { cookie } })
    expect(res.headers.get("content-type")).toBe("text/event-stream")
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    const dec = new TextDecoder()
    // The box holds the second event back until the first one has arrived here.
    expect(dec.decode((await reader.read()).value)).toBe("data: one\n\n")
    ctx.box.release()
    let rest = ""
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += dec.decode(r.value)
    expect(rest).toBe("data: two\n\n")
  })

  test("WebSockets echo through the edge, only from the box's own origin", async () => {
    const { ctx, host, cookie, origin } = await signedIn()
    const open = (o: string) =>
      new WebSocket(`ws://127.0.0.1:${ctx.port}/ws`, {
        headers: { host, cookie, origin: o },
      } as never)

    const ws = open(origin)
    const echoed = await new Promise<string>((resolve, reject) => {
      ws.onopen = () => ws.send("hello")
      ws.onmessage = (e) => resolve(String(e.data))
      ws.onerror = () => reject(new Error("socket failed"))
    })
    expect(echoed).toBe("hello")
    ws.close()

    const refused = open(`https://other.${DOMAIN}`)
    const outcome = await new Promise<string>((resolve) => {
      refused.onopen = () => resolve("open")
      refused.onerror = () => resolve("refused")
    })
    expect(outcome).toBe("refused")
  })

  test("a box that is not ready shows a page instead", async () => {
    const { ctx, host, cookie } = await signedIn("booting")
    const res = await ctx.edgeFetch(host, "/", { headers: { cookie } })
    expect(res.status).toBe(503)
    expect(await res.text()).toContain("Your box is starting")
  })

  test("unknown hosts and slugs: not found; the load balancer gets its health check", async () => {
    ctx = await start()
    expect((await ctx.edgeFetch(`nobox.${DOMAIN}`, "/")).status).toBe(404)
    expect((await ctx.edgeFetch("10.0.0.1:8080", "/healthz")).status).toBe(200)
    expect((await ctx.edgeFetch("elsewhere.example", "/")).status).toBe(404)
  })

  test("a forged or expired edge cookie leads to the login hop", async () => {
    const { ctx, host, box, user } = await signedIn()
    const key = ctx.t.d.config.secrets.edgeSigningKey ?? ""
    const expired = sealSession(
      { box: box.id, user: user.id, exp: seconds(ctx.t.clock.now()) },
      key,
    )
    const forged = sealSession({ box: box.id, user: user.id, exp: 2e9 }, "another key")
    for (const value of [expired, forged]) {
      const res = await ctx.edgeFetch(host, "/", { headers: { cookie: `${EDGE_COOKIE}=${value}` } })
      expect(res.status).toBe(302)
    }
  })
})
