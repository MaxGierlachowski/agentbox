import { generateKeyPair, publicKeyOf } from "@workspace/box-cloud"
import type { Db } from "@workspace/cloud-db"
import type { Mailer } from "./auth/mail"
import type { Billing } from "./billing/billing"
import type { Config } from "./config"
import { irohEndpointId, newIrohKey } from "./edge/iroh-key"
import type { Log } from "./log"
import type { BoxProvider } from "./provider/provider"
import type { Clock, Ids } from "./runtime"

/** Key material derived once at start. Each part is missing in roles that do not need it. */
export interface Keys {
  claim?: { privateKey: string; publicKey: string }
  edge?: { publicKey: string; endpointId: string }
  callbackSecret?: string
}

/** Everything the api and the worker share; tests build it with fakes. */
export interface Deps {
  config: Config
  db: Db
  clock: Clock
  ids: Ids
  log: Log
  provider: BoxProvider
  keys: Keys
  mailer: Mailer
  billing: Billing
  /** Outbound HTTP to third parties (GitHub); tests pass a fake. */
  fetch: Fetch
}

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export async function deriveKeys(c: Config): Promise<Keys> {
  const s = c.secrets
  return {
    claim: s.claimSigningKey
      ? { privateKey: s.claimSigningKey, publicKey: await publicKeyOf(s.claimSigningKey) }
      : undefined,
    edge:
      s.edgeSigningKey && c.edgeEndpointId
        ? { publicKey: await publicKeyOf(s.edgeSigningKey), endpointId: c.edgeEndpointId }
        : undefined,
    callbackSecret: s.boxCallbackSecret,
  }
}

/** Development only: throwaway keys for whatever is not set, so `bun run dev` needs no setup. */
export async function fillDevSecrets(c: Config, secret: () => string) {
  const s = c.secrets
  s.claimSigningKey ??= (await generateKeyPair()).privateKey
  s.edgeSigningKey ??= (await generateKeyPair()).privateKey
  s.boxCallbackSecret ??= secret()
  s.sessionSecret ??= secret()
  s.stripeWebhookSecret ??= `whsec_${secret()}`
  c.prices.standard ??= "price_dev_standard"
  s.edgeIrohKey ??= newIrohKey().secretKey
  c.edgeEndpointId ??= irohEndpointId(s.edgeIrohKey)
}
