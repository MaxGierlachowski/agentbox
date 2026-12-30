// The links a box hands out (docs/plan/v1-interfaces.md, "People and rights"): a pairing code of Settings → Devices, or
// an invitation with its one-time key.
export interface BoxLink {
  endpointId: string
  relay?: { url: string; token?: string }
  code?: string
  invite?: { code: string; key: string }
}

/** Null for anything that is not a whole link. */
export function parseLink(text: string): BoxLink | null {
  const params = new URLSearchParams(text.trim().replace(/^[^#]*#/, ""))
  const endpointId = params.get("iroh")?.toLowerCase() ?? ""
  if (!/^[0-9a-f]{64}$/.test(endpointId)) return null
  const [url, token, code] = [params.get("relay"), params.get("rt"), params.get("pair")]
  const [invite, key] = [params.get("invite"), params.get("key")?.toLowerCase() ?? ""]
  if (invite && !/^[0-9a-f]{64}$/.test(key)) return null
  return {
    endpointId,
    ...(url && { relay: { url, ...(token && { token }) } }),
    ...(code && { code }),
    ...(invite && { invite: { code: invite, key } }),
  }
}
