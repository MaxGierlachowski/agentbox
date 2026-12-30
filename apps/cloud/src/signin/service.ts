import {
  type CloudSignedIn,
  type DeviceSignIn,
  type NewDevice,
  SIGN_IN_REFUSALS,
  type SignInReason,
} from "@workspace/cloud-contract"
import { SignInRefused, upsertLogtoUser } from "../auth/account"
import { findLogtoUser, hasSecondFactor, isLogtoPassword, OidcError } from "../auth/oidc"
import type { UserRow } from "../auth/session"
import { isOpenable, ticketPerson } from "../boxes/service"
import type { Ctx } from "../ctx"
import { deviceTicket } from "../edge"
import { sha256Hex } from "../lib/crypto"
import { resetLimit, waitFor } from "../lib/rate-limit"
import { boxesOf } from "../team/service"

const TEXTS = {
  password: "The email address or password is not right.",
  browser: "This account signs in in the browser.",
  wait: "Too many tries. Wait a while and try again.",
  suspended: "This account is suspended.",
  ticket: "This sign in is no longer valid. Start again.",
} satisfies Partial<Record<SignInReason, string>>

export class Refused extends Error {
  readonly status: 400 | 404 | 409 | 429
  constructor(
    readonly reason: keyof typeof TEXTS,
    readonly retryAfter?: number,
  ) {
    super(TEXTS[reason])
    this.status = SIGN_IN_REFUSALS[reason]
  }
}

/** A wrong password takes a multiple of this, so the time does not tell whether the account exists. */
const REFUSAL_STEP_MS = 1500

/** Checks address and password with Logto, for `POST /api/signin`. */
export async function signInWithPassword(
  ctx: Ctx,
  ip: string,
  { login, password }: Pick<DeviceSignIn, "login" | "password">,
): Promise<UserRow> {
  const { logto } = ctx.cfg
  if (!logto) throw new OidcError("Logto is not configured")
  // Without this access nobody can check a password here, the page of Logto can.
  if (!logto.management) throw new Refused("browser")
  const started = ctx.now()
  const subject = await sha256Hex(login)
  // Counted before the check, so that tries at the same moment do not pass together.
  const wait = (await waitFor(ctx, "passwordIp", ip)) || (await waitFor(ctx, "password", subject))
  if (wait) throw new Refused("wait", wait)

  const found = await findLogtoUser(ctx, logto, login)
  if (!found || !(await isLogtoPassword(ctx, logto, found.id, password))) {
    await ctx.sleep(REFUSAL_STEP_MS - ((ctx.now() - started) % REFUSAL_STEP_MS))
    throw new Refused("password")
  }
  await resetLimit(ctx, "password", subject)
  if (found.isSuspended) throw new Refused("suspended")
  if (await hasSecondFactor(ctx, logto, found.id)) throw new Refused("browser")
  try {
    // Logto only has verified addresses.
    const claims = { sub: found.id, email: login, emailVerified: true, name: found.name }
    return await upsertLogtoUser(ctx, claims)
  } catch (err) {
    // The page in the browser says why.
    if (err instanceof SignInRefused) throw new Refused("browser")
    throw err
  }
}

/** The answer for a signed in person: their boxes, each with a ticket for this device only. */
export async function signedIn(ctx: Ctx, user: UserRow, device: NewDevice): Promise<CloudSignedIn> {
  const key = await ctx.claimKey()
  const boxes = await Promise.all(
    (await boxesOf(ctx, user)).map(async ({ box, customer, role, team }) => {
      const host = `${box.name}.${ctx.cfg.boxDomain}`
      const ticket =
        key && isOpenable(ctx, box)
          ? await deviceTicket(ctx, key, host, {
              ...ticketPerson({ customer, user, role }),
              boxId: box.id,
              endpointId: box.endpointId,
              device,
            })
          : null
      return { id: box.id, name: box.name, team, host, ready: ticket !== null, ticket }
    }),
  )
  await ctx.audit("account.device_signed_in", user.id, undefined, device.kind)
  return { person: { name: user.name || user.email }, boxes }
}
