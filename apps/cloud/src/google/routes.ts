/**
 * Google for hosted boxes: Agentbox's own app at Google, whose secret never leaves this Worker.
 * A box asks for a consent (`start`), its owner allows it here and at Google, and the box collects the
 * tokens with a verifier only it knows (`token`). Tokens pass through and are never stored or logged.
 */
import { boxes, customers, googleRequests } from "@workspace/cloud-db"
import { and, eq, gt, isNotNull, isNull, or } from "drizzle-orm"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { readSession, sessionToken } from "../auth/session"
import { boxByToken } from "../boxes/service"
import type { Ctx } from "../ctx"
import { newId, randomToken, sha256Hex } from "../lib/crypto"
import type { HonoEnv } from "../lib/http"
import { hit } from "../lib/rate-limit"
import { GOOGLE_AUTH, googlePage } from "./page"

const TOKEN_URL = "https://oauth2.googleapis.com/token"
const TTL_MS = 10 * 60_000
const SCOPE = "https://www.googleapis.com/auth/"

/** Only what a service needs, and each service on its own. */
export const GOOGLE_SCOPES = {
  gmail: ["gmail.readonly", "gmail.compose"],
  calendar: ["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events"],
  drive: ["drive.file", "drive.readonly"],
} as const
type Service = keyof typeof GOOGLE_SCOPES
const scopesOf = (service: Service) => GOOGLE_SCOPES[service].map((s) => `${SCOPE}${s}`)

const Start = z.object({
  box_id: z.string().max(100),
  service: z.enum(["gmail", "calendar", "drive"]),
  code_challenge: z.string().regex(/^[\w-]{43}$/),
})
const Collect = z.object({
  box_id: z.string().max(100),
  request_id: z.string().max(100),
  code_verifier: z.string().regex(/^[\w-]{43,128}$/),
})
const Refresh = z.object({ box_id: z.string().max(100), refresh_token: z.string().max(2048) })

type C = Context<HonoEnv>

/** Why it did not work, as the box knows it. */
type Failure = "off" | "not_connected" | "expired" | "denied" | "missing_scope" | "blocked_by_admin"
const failed = (c: C, error: Failure | "failed", status: 404 | 409 | 502 = 409) =>
  c.json({ error }, status)

const redirectUri = (ctx: Ctx) => `${ctx.cfg.appUrl}/api/google/callback`

/** Asks Google's token endpoint with our secret. Google's own words are not passed on. */
async function askGoogle(ctx: Ctx, params: Record<string, string>) {
  const { google } = ctx.cfg
  if (!google) return { error: "off" }
  const client = { client_id: google.clientId, client_secret: google.clientSecret }
  const res = await ctx
    .http(TOKEN_URL, { method: "POST", body: new URLSearchParams({ ...client, ...params }) })
    .catch(() => null)
  const answer = (await res?.json().catch(() => null)) as Record<string, unknown> | null
  if (res?.ok && typeof answer?.access_token === "string") {
    const { access_token, refresh_token, expires_in, scope } = answer
    return { tokens: { access_token, refresh_token, expires_in, scope, token_type: "Bearer" } }
  }
  const error = typeof answer?.error === "string" ? answer.error.slice(0, 60) : "no answer"
  console.warn("google token request failed", res?.status ?? 0, error)
  return { error }
}

/** Called by a box with the token from its cloud-init. */
export function googleBoxRoutes() {
  const app = new Hono<HonoEnv>()
  app.use(bodyLimit({ maxSize: 8 * 1024 }))

  /** The body of a box that may ask, or the answer that refuses it. */
  const read = async <T extends { box_id: string }>(c: C, schema: z.ZodType<T>) => {
    const ctx = c.get("ctx")
    if (!ctx.cfg.google) return { refused: failed(c, "off", 404) }
    const parsed = schema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return { refused: c.json({ error: "Invalid request." }, 400) }
    const box = await boxByToken(ctx, parsed.data.box_id, c.req.header("authorization"))
    if (!box) return { refused: c.json({ error: "Unauthorized." }, 401) }
    return { ctx, box, input: parsed.data }
  }

  app.post("/start", async (c) => {
    const { refused, ctx, box, input } = await read(c, Start)
    if (refused) return refused
    if (!(await hit(ctx, "googleStart", box.id)))
      return c.json({ error: "Too many requests." }, 429)
    const id = newId("goo")
    await ctx.db.insert(googleRequests).values({
      ...{ id, boxId: box.id, service: input.service, codeChallenge: input.code_challenge },
      ...{ createdAt: ctx.now(), expiresAt: ctx.now() + TTL_MS },
    })
    return c.json({ request_id: id, url: `${ctx.cfg.appUrl}/connect-google?request=${id}` })
  })

  app.post("/token", async (c) => {
    const { refused, ctx, box, input } = await read(c, Collect)
    if (refused) return refused
    const own = and(eq(googleRequests.id, input.request_id), eq(googleRequests.boxId, box.id))
    // Taken out in one step: a code is used once.
    const [row] = await ctx.db
      .delete(googleRequests)
      .where(
        and(
          own,
          gt(googleRequests.expiresAt, ctx.now()),
          or(isNotNull(googleRequests.code), isNotNull(googleRequests.error)),
        ),
      )
      .returning()
    if (!row) {
      const waits = await ctx.db.query.googleRequests.findFirst({
        where: and(own, gt(googleRequests.expiresAt, ctx.now())),
      })
      return waits ? c.json({ pending: true }, 202) : failed(c, "expired")
    }
    if (!row.code) return failed(c, row.error as Failure)
    const { tokens } = await askGoogle(ctx, {
      grant_type: "authorization_code",
      code: row.code,
      code_verifier: input.code_verifier,
      redirect_uri: redirectUri(ctx),
    })
    if (!tokens) return failed(c, "failed", 502)
    // Google lets people leave out single permissions.
    const granted = String(tokens.scope ?? "").split(" ")
    if (!scopesOf(row.service).every((s) => granted.includes(s))) return failed(c, "missing_scope")
    return c.json({ tokens })
  })

  app.post("/refresh", async (c) => {
    const { refused, ctx, box, input } = await read(c, Refresh)
    if (refused) return refused
    if (!(await hit(ctx, "googleRefresh", box.id)))
      return c.json({ error: "Too many requests." }, 429)
    const { refresh_token } = input
    const { tokens, error } = await askGoogle(ctx, { grant_type: "refresh_token", refresh_token })
    if (tokens) return c.json({ tokens })
    return error === "invalid_grant" ? failed(c, "expired") : failed(c, "failed", 502)
  })

  return app
}

/** What the owner sees and clicks, in their own browser. */
export function googleOwnerRoutes() {
  const app = new Hono<HonoEnv>()

  /** The open request of a box this person owns. */
  const requestOf = async (ctx: Ctx, id: string, userId: string) => {
    const [row] = await ctx.db
      .select({ request: googleRequests, box: boxes })
      .from(googleRequests)
      .innerJoin(boxes, eq(boxes.id, googleRequests.boxId))
      .innerJoin(customers, eq(customers.id, boxes.customerId))
      .where(
        and(
          eq(googleRequests.id, id),
          eq(customers.userId, userId),
          gt(googleRequests.expiresAt, ctx.now()),
          isNull(googleRequests.code),
        ),
      )
    return row
  }

  app.get("/connect-google", async (c) => {
    const ctx = c.get("ctx")
    if (!ctx.cfg.google) return googlePage(c, { state: "gone" })
    const session = await readSession(ctx, sessionToken(c, ctx))
    if (!session) {
      const { pathname, search } = new URL(c.req.url)
      return c.redirect(`/login?${new URLSearchParams({ next: `${pathname}${search}` })}`, 303)
    }
    const row = await requestOf(ctx, c.req.query("request") ?? "", session.user.id)
    if (!row) return googlePage(c, { state: "gone" })
    const { id, service } = row.request
    return googlePage(c, { state: "ask", request: id, service, box: row.box.name })
  })

  // A form, so that nobody is sent to Google by a link alone.
  app.post("/api/google/open", bodyLimit({ maxSize: 1024 }), async (c) => {
    const ctx = c.get("ctx")
    const { google } = ctx.cfg
    const session = await readSession(ctx, sessionToken(c, ctx))
    const id = String((await c.req.parseBody()).request ?? "")
    const row = google && session && (await requestOf(ctx, id, session.user.id))
    if (!row) return googlePage(c, { state: "gone" })
    const state = randomToken()
    await ctx.db
      .update(googleRequests)
      .set({ stateHash: await sha256Hex(state), sessionId: session.id })
      .where(eq(googleRequests.id, id))
    const query = new URLSearchParams({
      client_id: google.clientId,
      redirect_uri: redirectUri(ctx),
      response_type: "code",
      scope: scopesOf(row.request.service).join(" "),
      access_type: "offline",
      prompt: "consent",
      code_challenge: row.request.codeChallenge,
      code_challenge_method: "S256",
      state,
    })
    return c.redirect(`${GOOGLE_AUTH}/o/oauth2/v2/auth?${query}`, 303)
  })

  app.get("/api/google/callback", async (c) => {
    const ctx = c.get("ctx")
    // The same sign in that went to Google: a link sent to somebody else must not connect their account.
    const session = await readSession(ctx, sessionToken(c, ctx))
    const state = c.req.query("state") ?? ""
    if (!session || !state || state.length > 200) return googlePage(c, { state: "gone" })
    const code = c.req.query("code")
    const denied = c.req.query("error")
    const error: Failure | "failed" =
      denied === "access_denied"
        ? "denied"
        : denied === "admin_policy_enforced"
          ? "blocked_by_admin"
          : "failed"
    const ok = !denied && code !== undefined && code.length <= 2048
    const [row] = await ctx.db
      .update(googleRequests)
      .set({ stateHash: null, ...(ok ? { code } : { error }) })
      .where(
        and(
          eq(googleRequests.stateHash, await sha256Hex(state)),
          eq(googleRequests.sessionId, session.id),
          gt(googleRequests.expiresAt, ctx.now()),
        ),
      )
      .returning()
    if (!row) return googlePage(c, { state: "gone" })
    await ctx.audit(
      ok ? "google.allowed" : "google.refused",
      session.user.id,
      row.boxId,
      row.service,
    )
    return googlePage(c, { state: ok ? "done" : error === "denied" ? "denied" : "failed" })
  })

  return app
}
