import type { Relay } from "@workspace/contract"

export const RELAY_ENV = "/etc/agentbox/env/iroh.env"

/** Both end up in an environment file that root writes: nothing but one plain word each. */
const URL_SHAPE = process.env.AGENTBOX_PLAIN_RELAY
  ? /^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/ // only for e2e/two-boxes: iroh trusts no certificate of our own
  : /^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/
const TOKEN_SHAPE = /^[\w.~+/=-]{1,512}$/

/** `relay.example.com/` becomes `https://relay.example.com`; null when it is no address. */
export function relayUrl(input: string) {
  const text = input.trim()
  const url = URL.parse(text.includes("://") ? text : `https://${text}`)
  if (!url || url.username || url.pathname !== "/" || url.search || url.hash) return null
  return URL_SHAPE.test(url.origin) ? url.origin : null
}

export const isRelayToken = (token: string) => TOKEN_SHAPE.test(token)

/** The gateway's variables; null: its default, the public relays. Throws on anything unexpected. */
export function relayEnv(relay: Relay | null) {
  if (!relay) return {}
  const { url, token } = relay
  if (!URL_SHAPE.test(url)) throw new Error("Invalid relay address")
  if (token !== undefined && !isRelayToken(token)) throw new Error("Invalid relay token")
  return { IROH_RELAY_URL: url, ...(token ? { IROH_RELAY_TOKEN: token } : {}) }
}

export function renderRelayEnv(relay: Relay | null) {
  const lines = Object.entries(relayEnv(relay)).map(([name, value]) => `${name}=${value}`)
  return `${["# Rendered by agentbox. Do not edit.", ...lines].join("\n")}\n`
}
