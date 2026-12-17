import { generateAuthenticationOptions, generateRegistrationOptions } from "@simplewebauthn/server"
import {
  LoginOptionsRequest,
  MagicLinkRequest,
  PasskeyVerifyRequest,
  RegisterOptionsRequest,
} from "@workspace/cloud-contract"
import {
  customers,
  loginTokens,
  passkeys,
  sessions,
  users,
  webauthnChallenges,
} from "@workspace/cloud-db"
import { and, eq, gt, isNull } from "drizzle-orm"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import type { z } from "zod"
import { nextStep } from "../boxes/service"
import type { Ctx } from "../ctx"
import { newId, randomToken, sha256Hex } from "../lib/crypto"
import { isDisposableEmail, normalizeEmail } from "../lib/disposable"
import { clientIp, type HonoEnv } from "../lib/http"
import { escapeHtml, sendMail } from "../lib/mail"
import { hit } from "../lib/rate-limit"
import { verifyTurnstile } from "../lib/turnstile"
import {
  clearSessionCookie,
  createSession,
  destroySession,
  readSession,
  sessionToken,
  setSessionCookie,
} from "./session"

export const CHALLENGE_TTL_MS = 5 * 60_000
export const MAGIC_TTL_MS = 15 * 60_000
const RP_NAME = "Agentbox"

type C = Context<HonoEnv>

const fail = (c: C, status: 400 | 401 | 403 | 409 | 429 | 503, error: string) =>
  c.json({ error }, status)

async function body<T extends z.ZodType>(c: C, schema: T): Promise<z.infer<T> | null> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? parsed.data : null
}

const emailKey = (email: string) => sha256Hex(`email:${email}`)

async function createUser(
  ctx: Ctx,
  input: { id?: string; email: string; name: string; verified: boolean },
) {
  const now = ctx.now()
  const id = input.id ?? newId("usr")
  await ctx.db.batch([
    ctx.db.insert(users).values({
      id,
      email: input.email,
      name: input.name,
      emailVerified: input.verified,
      createdAt: now,
    }),
    ctx.db.insert(customers).values({ id: newId("cus"), userId: id, createdAt: now }),
  ])
  await ctx.audit("account.created", id)
  return id
}

/** Marks a challenge used and returns it, only if it is unused, unexpired and of the right kind. */
async function consumeChallenge(ctx: Ctx, flowId: string, kind: "register" | "login") {
  const now = ctx.now()
  const [row] = await ctx.db
    .update(webauthnChallenges)
    .set({ usedAt: now })
    .where(
      and(
        eq(webauthnChallenges.id, flowId),
        eq(webauthnChallenges.kind, kind),
        isNull(webauthnChallenges.usedAt),
        gt(webauthnChallenges.expiresAt, now),
      ),
    )
    .returning()
  return row ?? null
}

function passkeyLabel(userAgent: string) {
  const platforms: [RegExp, string][] = [
    [/iPhone|iPad/, "iPhone or iPad"],
    [/Android/, "Android"],
    [/Mac OS X|Macintosh/, "Mac"],
    [/Windows/, "Windows"],
    [/Linux/, "Linux"],
  ]
  const hitPlatform = platforms.find(([re]) => re.test(userAgent))
  return hitPlatform ? `Passkey on ${hitPlatform[1]}` : "Passkey"
}

async function signIn(c: C, userId: string, customerId: string) {
  const ctx = c.get("ctx")
  const token = await createSession(ctx, userId, c.req.header("user-agent") ?? "")
  setSessionCookie(c, ctx, token)
  const { next } = await nextStep(ctx, customerId)
  return c.json({ ok: true as const, next })
}

async function customerOf(ctx: Ctx, userId: string) {
  const row = await ctx.db.query.customers.findFirst({ where: eq(customers.userId, userId) })
  if (!row) throw new Error("customer row missing")
  return row
}

const turnstileToken = (c: C, fromBody?: string) => fromBody ?? c.req.header("x-turnstile-token")

export function authRoutes() {
  const app = new Hono<HonoEnv>()
  app.use(bodyLimit({ maxSize: 32 * 1024 }))

  // ---- passkey registration: signup when signed out, add a passkey when signed in ----------

  app.post("/passkey/register/options", async (c) => {
    const ctx = c.get("ctx")
    const input = await body(c, RegisterOptionsRequest)
    if (!input) return fail(c, 400, "Check the form fields.")
    const session = await readSession(ctx, sessionToken(c, ctx))
    const now = ctx.now()
    const flowId = newId("wan")
    let userId: string
    let email: string
    let name: string
    let exclude: { id: string }[] = []
    if (session) {
      userId = session.user.id
      email = session.user.email
      name = session.user.name
      exclude = (
        await ctx.db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId))
      ).map((p) => ({ id: p.id }))
    } else {
      if (!input.email || !input.name) return fail(c, 400, "Enter your email and name.")
      email = normalizeEmail(input.email)
      name = input.name
      const ip = clientIp(c)
      if (!(await hit(ctx, "signup", ip)))
        return fail(c, 429, "Too many sign ups from your network. Try again in an hour.")
      if (!(await verifyTurnstile(ctx, turnstileToken(c, input.turnstileToken), ip)))
        return fail(
          c,
          403,
          "We could not verify that you are human. Reload the page and try again.",
        )
      if (isDisposableEmail(email)) return fail(c, 400, "Use a permanent email address.")
      const existing = await ctx.db.query.users.findFirst({ where: eq(users.email, email) })
      if (existing) return fail(c, 409, "This email already has an account. Sign in instead.")
      userId = newId("usr")
    }
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: ctx.cfg.rpId,
      userName: email,
      userDisplayName: name,
      userID: new TextEncoder().encode(userId),
      attestationType: "none",
      excludeCredentials: exclude,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      timeout: CHALLENGE_TTL_MS,
    })
    await ctx.db.insert(webauthnChallenges).values({
      id: flowId,
      kind: "register",
      challenge: options.challenge,
      userId,
      pendingEmail: session ? null : email,
      pendingName: session ? null : name,
      createdAt: now,
      expiresAt: now + CHALLENGE_TTL_MS,
    })
    return c.json({ flowId, options })
  })

  app.post("/passkey/register/verify", async (c) => {
    const ctx = c.get("ctx")
    const input = await body(c, PasskeyVerifyRequest)
    if (!input) return fail(c, 400, "Invalid request.")
    const challenge = await consumeChallenge(ctx, input.flowId, "register")
    if (!challenge?.userId) return fail(c, 400, "This passkey request expired. Start again.")
    const session = await readSession(ctx, sessionToken(c, ctx))
    const signup = challenge.pendingEmail !== null
    // Adding a passkey needs the same signed-in user that asked for the options.
    if (!signup && session?.user.id !== challenge.userId) return fail(c, 401, "Sign in again.")
    const credential = await ctx.webauthn.verifyRegistration(input.response, {
      challenge: challenge.challenge,
      origin: ctx.cfg.origin,
      rpId: ctx.cfg.rpId,
    })
    if (!credential) return fail(c, 400, "We could not verify the passkey. Try again.")
    if (signup) {
      const email = challenge.pendingEmail as string
      const taken = await ctx.db.query.users.findFirst({ where: eq(users.email, email) })
      if (taken) return fail(c, 409, "This email already has an account. Sign in instead.")
      await createUser(ctx, {
        id: challenge.userId,
        email,
        name: challenge.pendingName ?? email.split("@")[0] ?? "",
        verified: false,
      })
    }
    const now = ctx.now()
    await ctx.db.insert(passkeys).values({
      id: credential.id,
      userId: challenge.userId,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: JSON.stringify(credential.transports),
      label: input.label || passkeyLabel(c.req.header("user-agent") ?? ""),
      createdAt: now,
      lastUsedAt: now,
    })
    await ctx.audit("passkey.added", challenge.userId)
    if (session && !signup) {
      return c.json({ ok: true as const, next: (await nextStep(ctx, session.customer.id)).next })
    }
    return signIn(c, challenge.userId, (await customerOf(ctx, challenge.userId)).id)
  })

  // ---- passkey sign in ---------------------------------------------------------------------

  app.post("/passkey/login/options", async (c) => {
    const ctx = c.get("ctx")
    const input = await body(c, LoginOptionsRequest)
    if (!input) return fail(c, 400, "Invalid request.")
    const ip = clientIp(c)
    if (!(await hit(ctx, "loginOptions", ip)))
      return fail(c, 429, "Too many sign in attempts. Try again in 15 minutes.")
    const options = await generateAuthenticationOptions({
      rpID: ctx.cfg.rpId,
      userVerification: "required",
      timeout: CHALLENGE_TTL_MS,
    })
    const flowId = newId("wan")
    const now = ctx.now()
    await ctx.db.insert(webauthnChallenges).values({
      id: flowId,
      kind: "login",
      challenge: options.challenge,
      createdAt: now,
      expiresAt: now + CHALLENGE_TTL_MS,
    })
    return c.json({ flowId, options })
  })

  app.post("/passkey/login/verify", async (c) => {
    const ctx = c.get("ctx")
    const input = await body(c, PasskeyVerifyRequest)
    if (!input) return fail(c, 400, "Invalid request.")
    const credentialId = typeof input.response.id === "string" ? input.response.id : ""
    const passkey = credentialId
      ? await ctx.db.query.passkeys.findFirst({ where: eq(passkeys.id, credentialId) })
      : undefined
    const owner = passkey
      ? await ctx.db.query.users.findFirst({ where: eq(users.id, passkey.userId) })
      : undefined
    const limitKey = `${clientIp(c)}:${owner ? await emailKey(owner.email) : "-"}`
    if (!(await hit(ctx, "login", limitKey)))
      return fail(c, 429, "Too many sign in attempts. Try again in 15 minutes.")
    const challenge = await consumeChallenge(ctx, input.flowId, "login")
    if (!challenge) return fail(c, 400, "This sign in request expired. Try again.")
    if (!passkey || !owner || owner.deletedAt)
      return fail(c, 401, "This passkey is not registered with Agentbox.")
    const result = await ctx.webauthn.verifyAuthentication(
      input.response,
      { challenge: challenge.challenge, origin: ctx.cfg.origin, rpId: ctx.cfg.rpId },
      {
        id: passkey.id,
        publicKey: passkey.publicKey,
        counter: passkey.counter,
        transports: JSON.parse(passkey.transports),
      },
    )
    if (!result) return fail(c, 401, "We could not verify the passkey. Try again.")
    await ctx.db
      .update(passkeys)
      .set({ counter: result.newCounter, lastUsedAt: ctx.now() })
      .where(eq(passkeys.id, passkey.id))
    await ctx.audit("login.passkey", owner.id)
    return signIn(c, owner.id, (await customerOf(ctx, owner.id)).id)
  })

  // ---- magic link --------------------------------------------------------------------------

  app.post("/magic/request", async (c) => {
    const ctx = c.get("ctx")
    if (!ctx.cfg.mail) return fail(c, 503, "Email sign in is not available. Use your passkey.")
    const input = await body(c, MagicLinkRequest)
    if (!input) return fail(c, 400, "Enter a valid email address.")
    const email = normalizeEmail(input.email)
    const ip = clientIp(c)
    if (!(await hit(ctx, "magicIp", ip)) || !(await hit(ctx, "magic", await emailKey(email))))
      return fail(c, 429, "Too many emails requested. Try again in an hour.")
    if (!(await verifyTurnstile(ctx, turnstileToken(c, input.turnstileToken), ip)))
      return fail(c, 403, "We could not verify that you are human. Reload the page and try again.")
    if (isDisposableEmail(email)) return fail(c, 400, "Use a permanent email address.")

    const token = randomToken()
    const binding = randomToken()
    const now = ctx.now()
    await ctx.db.insert(loginTokens).values({
      tokenHash: await sha256Hex(token),
      email,
      name: input.name ?? null,
      bindingHash: await sha256Hex(binding),
      createdAt: now,
      expiresAt: now + MAGIC_TTL_MS,
    })
    setCookie(c, magicCookie(ctx), binding, {
      httpOnly: true,
      secure: ctx.cfg.secureCookies,
      sameSite: "Lax",
      path: "/",
      maxAge: MAGIC_TTL_MS / 1000,
    })
    const exists = await ctx.db.query.users.findFirst({ where: eq(users.email, email) })
    const link = `${ctx.cfg.appUrl}/api/auth/magic/verify?token=${token}`
    const action = exists ? "Sign in to Agentbox" : "Create your Agentbox account"
    await sendMail(ctx, {
      to: email,
      subject: action,
      text: `${action}: ${link}\n\nThe link works for 15 minutes, once, in the browser where you asked for it. If you did not ask for it, ignore this email.`,
      html: `<p><a href="${escapeHtml(link)}">${escapeHtml(action)}</a></p><p>The link works for 15 minutes, once, in the browser where you asked for it. If you did not ask for it, ignore this email.</p>`,
    })
    // Same answer whether or not the account exists.
    return c.json({ ok: true })
  })

  app.get("/magic/verify", async (c) => {
    const ctx = c.get("ctx")
    const bad = () => c.redirect("/login?error=link", 303)
    const token = c.req.query("token") ?? ""
    const binding = getCookie(c, magicCookie(ctx))
    if (!token || token.length > 100 || !binding) return bad()
    const tokenHash = await sha256Hex(token)
    const row = await ctx.db.query.loginTokens.findFirst({
      where: eq(loginTokens.tokenHash, tokenHash),
    })
    if (!row || row.bindingHash !== (await sha256Hex(binding))) return bad()
    const now = ctx.now()
    const [used] = await ctx.db
      .update(loginTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(loginTokens.tokenHash, tokenHash),
          isNull(loginTokens.usedAt),
          gt(loginTokens.expiresAt, now),
        ),
      )
      .returning()
    if (!used) return bad()
    deleteCookie(c, magicCookie(ctx), { path: "/", secure: ctx.cfg.secureCookies })
    let user = await ctx.db.query.users.findFirst({ where: eq(users.email, used.email) })
    if (!user) {
      const id = await createUser(ctx, {
        email: used.email,
        name: used.name ?? used.email.split("@")[0] ?? "",
        verified: true,
      })
      user = await ctx.db.query.users.findFirst({ where: eq(users.id, id) })
    } else if (!user.emailVerified) {
      // Account pre-hijacking: anyone can sign up with a passkey under an address they do not
      // own. Unless this browser is already signed in as that account, the passkeys and sessions
      // made before the address was proven are not the owner's: remove them.
      const current = await readSession(ctx, sessionToken(c, ctx))
      if (current?.user.id !== user.id) {
        await ctx.db.batch([
          ctx.db.delete(passkeys).where(eq(passkeys.userId, user.id)),
          ctx.db.delete(sessions).where(eq(sessions.userId, user.id)),
          ctx.db.delete(webauthnChallenges).where(eq(webauthnChallenges.userId, user.id)),
        ])
        await ctx.audit("account.unverified_credentials_removed", user.id)
      }
      await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id))
    }
    if (!user) return bad()
    const sessionTokenValue = await createSession(ctx, user.id, c.req.header("user-agent") ?? "")
    setSessionCookie(c, ctx, sessionTokenValue)
    await ctx.audit("login.magic", user.id)
    return c.redirect("/", 303)
  })

  // Lets signed-out pages check the session without a 401 in the console.
  app.get("/session", async (c) => {
    const ctx = c.get("ctx")
    const session = await readSession(ctx, sessionToken(c, ctx))
    return c.json({ signedIn: session !== null })
  })

  app.post("/logout", async (c) => {
    const ctx = c.get("ctx")
    await destroySession(ctx, sessionToken(c, ctx))
    clearSessionCookie(c, ctx)
    return c.json({ ok: true })
  })

  return app
}

const magicCookie = (ctx: Ctx) => (ctx.cfg.secureCookies ? "__Host-ab_magic" : "ab_magic")
