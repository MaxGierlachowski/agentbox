import { createIrohFetch, type IrohFetch } from "iroh-fetch"
import type { Config } from "./config"

/** For each of the two tries. The apps wait 25 seconds. */
const TIMEOUT_MS = 10_000

export type AskBox = (path: string, init?: RequestInit) => Promise<Response>

/** The connection to the box over iroh. It opens with the first request and again after a failure. */
export function irohBox(cfg: Config): AskBox {
  let client: Promise<IrohFetch> | null = null
  const connect = () => {
    client ??= createIrohFetch({
      endpointId: cfg.BOX_ID.toLowerCase(),
      secretKey: cfg.BOX_KEY.toLowerCase(),
      cookies: false,
      // While its own relay is down, the box uses the public ones ("n0").
      ...(cfg.RELAY_URL && { relayUrl: [cfg.RELAY_URL, "n0"], relayToken: cfg.RELAY_TOKEN }),
    }).catch((err) => {
      client = null
      throw err
    })
    return client
  }
  const send: AskBox = async (path, init) =>
    (await connect()).fetch(path, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  // After a reboot of the box the old connection fails once.
  return (path, init) => send(path, init).catch(() => send(path, init))
}
