import { createHash, randomBytes } from "node:crypto"
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js"
import type { GoogleService } from "@workspace/contract"
import type { Kv } from "../kv"

const OFFERED = "cloud.google"
const REVOKE_URL = "https://oauth2.googleapis.com/revoke"
const TIMEOUT_MS = 20_000

/** Why the control plane did not hand over tokens, in words for the owner. */
const REASONS: Record<string, string> = {
  denied: "You did not allow it.",
  missing_scope: "Google needs every permission on the list. Start again and tick all of them.",
  blocked_by_admin: "The administrator of this Google account does not allow Agentbox.",
  expired: "This sign in is over. Start it again.",
}

export class GoogleEnded extends Error {}

/**
 * Google through Agentbox's own app there. Its secret stays in the control plane, which passes the
 * tokens on once and keeps none; this box holds them (`McpLogins`).
 */
export class CloudGoogle {
  constructor(
    private readonly d: {
      /** Where this hosted box reports to; null for a self-hosted one. */
      callback: { url: string; token: string } | null
      boxId: string
      kv: Kv
      fetch?: typeof fetch
    },
  ) {}

  /** The control plane says so with every report. */
  setOffered(offered: boolean) {
    if (offered !== this.offered()) this.d.kv.set(OFFERED, offered)
  }

  offered() {
    return this.d.callback !== null && this.d.kv.get<boolean>(OFFERED) === true
  }

  private async post(path: string, input: object) {
    if (!this.d.callback) throw new Error("This box is not hosted")
    const res = await (this.d.fetch ?? fetch)(new URL(`google/${path}`, this.d.callback.url), {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.d.callback.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ box_id: this.d.boxId, ...input }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const answer = (await res.json().catch(() => ({}))) as {
      error?: string
      tokens?: OAuthTokens
      url?: string
      request_id?: string
    }
    return { status: res.status, ...answer }
  }

  /** The page the owner opens in their own browser, and the way to the tokens afterwards. */
  async start(service: GoogleService) {
    const verifier = randomBytes(32).toString("base64url")
    const code_challenge = createHash("sha256").update(verifier).digest("base64url")
    const { url, request_id } = await this.post("start", { service, code_challenge })
    if (!url || !request_id) throw new Error("Google cannot be reached right now. Try again later.")
    /** Null while the owner is still at it. */
    const collect = async (): Promise<OAuthTokens | null> => {
      const { status, tokens, error } = await this.post("token", {
        ...{ request_id, code_verifier: verifier },
      })
      if (status === 202) return null
      if (tokens) return tokens
      throw new Error(REASONS[error ?? ""] ?? "Google did not answer as expected. Try again.")
    }
    return { url, collect }
  }

  async refresh(refresh_token: string): Promise<OAuthTokens> {
    const { tokens, error } = await this.post("refresh", { refresh_token })
    if (tokens) return tokens
    if (error === "expired") throw new GoogleEnded("Sign in again.")
    throw new Error("Google did not renew the sign in.")
  }

  /** Google forgets every permission of this account for Agentbox, not only the one of this token. */
  async revoke(token: string) {
    const body = new URLSearchParams({ token })
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    await (this.d.fetch ?? fetch)(REVOKE_URL, { method: "POST", body, signal }).catch(() => null)
  }
}
