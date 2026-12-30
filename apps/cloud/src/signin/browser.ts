import {
  type BrowserSignIn,
  type BrowserSignInFinish,
  type BrowserSignInStarted,
  type CloudSignedIn,
  type ConnectConfirm,
  type ConnectRequest,
  NewDevice,
} from "@workspace/cloud-contract"
import { browserSignIns, users } from "@workspace/cloud-db"
import { and, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm"
import { codeChallenge } from "../auth/oidc"
import { isInvited } from "../auth/session"
import { UserError } from "../boxes/service"
import type { Ctx } from "../ctx"
import { newId, randomBytes } from "../lib/crypto"
import { waitFor } from "../lib/rate-limit"
import { Refused, signedIn } from "./service"

const TTL_MS = 10 * 60_000
const MAX_WRONG_CODES = 5

const fourDigits = () => {
  const [a = 0, b = 0] = randomBytes(2)
  return String((a * 256 + b) % 10_000).padStart(4, "0")
}

export async function startBrowserSignIn(
  ctx: Ctx,
  ip: string,
  { device, challenge }: BrowserSignIn,
): Promise<BrowserSignInStarted> {
  const wait = await waitFor(ctx, "browserSignIn", ip)
  if (wait) throw new Refused("wait", wait)
  const id = newId("con")
  const code = fourDigits()
  const expiresAt = ctx.now() + TTL_MS
  await ctx.db
    .insert(browserSignIns)
    .values({ id, code, challenge, device: JSON.stringify(device), expiresAt })
  const url = `${ctx.cfg.appUrl}/connect?id=${id}`
  return { id, code, url, expiresAt: new Date(expiresAt).toISOString() }
}

/** Null until somebody confirmed it. Answers with the boxes once. */
export async function finishBrowserSignIn(
  ctx: Ctx,
  { id, verifier }: BrowserSignInFinish,
): Promise<CloudSignedIn | null> {
  const mine = and(
    eq(browserSignIns.id, id),
    eq(browserSignIns.challenge, await codeChallenge(verifier)),
    gt(browserSignIns.expiresAt, ctx.now()),
  )
  const [done] = await ctx.db
    .delete(browserSignIns)
    .where(and(mine, isNotNull(browserSignIns.userId)))
    .returning()
  if (!done?.userId) {
    if (await ctx.db.query.browserSignIns.findFirst({ where: mine })) return null
    throw new Refused("ticket")
  }
  const user = await ctx.db.query.users.findFirst({ where: eq(users.id, done.userId) })
  if (!user || user.deletedAt || !isInvited(ctx, user.email, user.emailVerified))
    throw new Refused("ticket")
  return signedIn(ctx, user, NewDevice.parse(JSON.parse(done.device)))
}

const waiting = (ctx: Ctx, id: string) =>
  and(
    eq(browserSignIns.id, id),
    isNull(browserSignIns.userId),
    lt(browserSignIns.wrongCodes, MAX_WRONG_CODES),
    gt(browserSignIns.expiresAt, ctx.now()),
  )

const gone = () =>
  new UserError("NOT_FOUND", "This request is no longer valid. Start again in the app.")

export async function connectRequest(ctx: Ctx, id: string): Promise<ConnectRequest> {
  const row = await ctx.db.query.browserSignIns.findFirst({ where: waiting(ctx, id) })
  if (!row) throw gone()
  const { name, kind } = NewDevice.parse(JSON.parse(row.device))
  return { device: { name, kind }, expiresAt: new Date(row.expiresAt).toISOString() }
}

export async function confirmConnect(ctx: Ctx, userId: string, { id, code }: ConnectConfirm) {
  const [confirmed] = await ctx.db
    .update(browserSignIns)
    .set({ userId })
    .where(and(waiting(ctx, id), eq(browserSignIns.code, code)))
    .returning()
  if (confirmed) return
  const [wrong] = await ctx.db
    .update(browserSignIns)
    .set({ wrongCodes: sql`${browserSignIns.wrongCodes} + 1` })
    .where(waiting(ctx, id))
    .returning()
  if (!wrong || wrong.wrongCodes >= MAX_WRONG_CODES) throw gone()
  throw new UserError("BAD_REQUEST", "This is not the code the app shows.")
}
