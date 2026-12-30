import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto"
import type { JoinRefusal } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, eq, isNull, lt } from "drizzle-orm"
import { hashToken, randomToken } from "../auth/auth"

const { joinLinks } = schema
export type JoinLink = typeof joinLinks.$inferSelect
type Ended = NonNullable<JoinLink["ended"]>
type Reason = JoinRefusal["reason"]

/** Ended links say why they do not work for this long. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** What PKCS#8 puts before the 32 bytes of an Ed25519 key. */
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex")

const hex = (part: string | undefined) => Buffer.from(part ?? "", "base64url").toString("hex")

/** A one-time iroh identity. It is the only stranger the gateway lets in, and reaches only the routes to join. */
export function newKey() {
  const { d, x } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" })
  return { key: hex(d), irohId: hex(x) }
}

/** The endpoint id of a secret key; null when it is none. */
export function irohIdOf(key: string) {
  if (!/^[0-9a-f]{64}$/.test(key)) return null
  const der = Buffer.concat([PKCS8, Buffer.from(key, "hex")])
  const secret = createPrivateKey({ key: der, format: "der", type: "pkcs8" })
  return hex(createPublicKey(secret).export({ format: "jwk" }).x)
}

const TEXTS: Record<Exclude<Reason, "password">, string> = {
  unknown: "This link does not exist. Check that you copied all of it.",
  expired: "This link has expired. Ask for a new one.",
  used: "This link was already used. Ask for a new one.",
  revoked: "This invitation was taken back.",
  renewed: "There is a newer link. Ask for it.",
}

/** A link that does not work, with the reason for the page. */
export class LinkRefused extends Error {
  constructor(readonly reason: keyof typeof TEXTS) {
    super(TEXTS[reason])
  }
}

/** Links to join or to set a new password. The box keeps only the hash of the code. */
export class JoinLinks {
  constructor(private readonly db: Db) {}

  /** The only time code and key exist outside the link. */
  create(given: Pick<JoinLink, "kind" | "target" | "createdBy" | "expiresAt">) {
    this.end({ target: given.target }, "renewed")
    const code = randomToken()
    const { key, irohId } = newKey()
    this.db
      .insert(joinLinks)
      .values({ ...given, id: hashToken(code), irohId })
      .run()
    const old = new Date(Date.now() - KEEP_MS)
    this.db.delete(joinLinks).where(lt(joinLinks.expiresAt, old)).run()
    return { code, key }
  }

  /** The working link of a code. One for another box opens nothing for a person, and the other way round. */
  find(code: string, isForBox = false): JoinLink {
    const link = this.any(code)
    if (!link || (link.kind === "box") !== isForBox) throw new LinkRefused("unknown")
    if (link.ended) throw new LinkRefused(link.ended)
    if (link.expiresAt <= new Date()) throw new LinkRefused("expired")
    return link
  }

  /** Links that still work, unless they are too old. */
  open() {
    return this.db.select().from(joinLinks).where(isNull(joinLinks.ended)).all()
  }

  /** Also one that ended. */
  any(code: string) {
    const { id } = joinLinks
    return this.db
      .select()
      .from(joinLinks)
      .where(eq(id, hashToken(code)))
      .get()
  }

  of(target: string) {
    return this.db.select().from(joinLinks).where(eq(joinLinks.target, target)).get()
  }

  /** Who made the link, also after it was used. */
  creator(code: string) {
    return this.any(code)?.createdBy ?? null
  }

  /** Takes back that it was taken back. */
  restore(target: string) {
    const revoked = and(eq(joinLinks.target, target), eq(joinLinks.ended, "revoked"))
    this.db.update(joinLinks).set({ ended: null }).where(revoked).run()
  }

  end(of: Partial<Pick<JoinLink, "id" | "target" | "createdBy">>, ended: Ended) {
    const same = [
      of.id ? eq(joinLinks.id, of.id) : undefined,
      of.target ? eq(joinLinks.target, of.target) : undefined,
      of.createdBy ? eq(joinLinks.createdBy, of.createdBy) : undefined,
    ].filter((c) => c !== undefined)
    if (!same.length) return
    this.db
      .update(joinLinks)
      .set({ ended })
      .where(and(isNull(joinLinks.ended), ...same))
      .run()
  }
}
