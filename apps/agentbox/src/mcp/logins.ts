import {
  auth,
  discoverOAuthServerInfo,
  type OAuthClientProvider,
  refreshAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js"
import { OAuthError, ServerError } from "@modelcontextprotocol/sdk/server/auth/errors.js"
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import type { GoogleService, LoginFlow } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import { type CloudGoogle, GoogleEnded } from "../cloud/google"
import type { FlowRegistry } from "../flows/flows"

export const CALLBACK_PATH = "/api/connect/callback"

/** What a service has to be asked for, where its address alone does not tell. */
export interface LoginTarget {
  /** Name of the connector. */
  name: string
  url: string
  /** A client the owner registered at the service. */
  client?: { client_id: string; client_secret?: string }
  scopes?: string[]
  /** Without a client of the owner: through Agentbox's own app at Google. */
  google?: GoogleService
}

/** One sign in, as it lies in the secret store. */
interface Login {
  redirectUrl: string
  /** Made by Agentbox's own app at Google, which alone can renew it. */
  viaCloud?: boolean
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  discovery?: Awaited<ReturnType<NonNullable<OAuthClientProvider["discoveryState"]>>>
}

interface Pending {
  target: LoginTarget
  login: Login
  verifier: string
  finish: (error: string | null) => void
}

const PENDING_MS = 15 * 60_000
const COLLECT_EVERY_MS = 2000

export class SignInMissing extends Error {}

/**
 * The sign ins of the connectors. The box itself is the app the owner allows ("Agentbox"); Ace and
 * the coding agents never see a token.
 */
export class McpLogins {
  private readonly pending = new Map<string, Pending>()
  private readonly refreshing = new Map<string, Promise<string>>()

  constructor(
    private readonly d: {
      secrets: Pick<SecretStore, "has" | "reveal" | "set" | "delete">
      flows: FlowRegistry
      google: CloudGoogle
      collectEveryMs?: number
      /** Keeps a value out of every log. */
      redact: (value: string) => void
      onSignedIn: (name: string) => void
    },
  ) {}

  private ref = (name: string) => `mcp_login.${name}`

  private read(name: string): Login | null {
    const ref = this.ref(name)
    return this.d.secrets.has(ref) ? (JSON.parse(this.d.secrets.reveal(ref)) as Login) : null
  }

  private async write(name: string, login: Login) {
    const { access_token, refresh_token } = login.tokens ?? {}
    for (const value of [access_token, refresh_token]) if (value) this.d.redact(value)
    await this.d.secrets.set(this.ref(name), JSON.stringify(login), "token")
  }

  has(name: string) {
    return Boolean(this.read(name)?.tokens)
  }

  token(name: string) {
    return this.read(name)?.tokens?.access_token ?? null
  }

  /** `names`: the other connectors, which may have a sign in at Google too. */
  async forget(name: string, names: string[] = []) {
    const old = this.read(name)
    const ok = await this.d.secrets.delete(this.ref(name))
    const isLast = !names.some((other) => other !== name && this.read(other)?.viaCloud)
    const token = old?.tokens?.refresh_token
    if (old?.viaCloud && token && isLast) void this.d.google.revoke(token)
    return ok
  }

  /** Takes over a sign in Hermes made before the box did this itself. */
  async adopt(name: string, client: OAuthClientInformationMixed, tokens: OAuthTokens) {
    if (!this.has(name)) await this.write(name, { redirectUrl: "", client, tokens })
  }

  /** The SDK's view of one sign in. `save` is null while the owner has not come back yet. */
  private provider(
    target: LoginTarget,
    login: Login,
    save: (() => Promise<void>) | null,
    step: { state?: string; verifier?: string; url?: URL } = {},
  ): OAuthClientProvider {
    return {
      redirectUrl: login.redirectUrl,
      clientMetadata: {
        client_name: "Agentbox",
        client_uri: "https://agentbox.mxgi.io",
        redirect_uris: [login.redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      state: () => step.state ?? "",
      clientInformation: () => target.client ?? login.client,
      // A client of the owner cannot be registered again.
      ...(!target.client && {
        saveClientInformation: async (client: OAuthClientInformationMixed) => {
          login.client = client
          await save?.()
        },
      }),
      tokens: () => login.tokens,
      saveTokens: async (tokens) => {
        // Many services send a new refresh token only sometimes.
        login.tokens = { refresh_token: login.tokens?.refresh_token, ...tokens }
        await save?.()
      },
      discoveryState: () => login.discovery,
      saveDiscoveryState: (discovery) => {
        login.discovery = discovery
      },
      redirectToAuthorization: (url) => {
        step.url = url
      },
      saveCodeVerifier: (verifier) => {
        step.verifier = verifier
      },
      codeVerifier: () => step.verifier ?? "",
    }
  }

  /** Starts a sign in that comes back to `origin`. The old one counts until the new one is done. */
  async start(target: LoginTarget, origin: string): Promise<LoginFlow> {
    if (target.google) return this.startAtGoogle(target.name, target.google)
    const login: Login = { redirectUrl: `${origin}${CALLBACK_PATH}` }
    const state = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
    const step: { state: string; verifier?: string; url?: URL } = { state }
    await auth(this.provider(target, login, null, step), {
      serverUrl: target.url,
      scope: target.scopes?.join(" "),
    })
    if (!step.url || !step.verifier) throw new Error("The service did not offer a sign in.")
    if (step.url.protocol !== "https:" && step.url.hostname !== "127.0.0.1")
      throw new Error("The service has no safe sign in page.")
    if (step.url.hostname === "accounts.google.com") {
      step.url.searchParams.set("access_type", "offline")
      step.url.searchParams.set("prompt", "consent")
    }
    const { flow, finish } = this.d.flows.startInBrowser(step.url.href)
    this.pending.set(state, { target, login, verifier: step.verifier, finish })
    setTimeout(() => this.pending.delete(state), PENDING_MS).unref()
    return flow
  }

  private async startAtGoogle(name: string, service: GoogleService) {
    const { url, collect } = await this.d.google.start(service)
    const { flow, finish } = this.d.flows.startInBrowser(url)
    const look = async () => {
      while (this.d.flows.pending(flow.flowId)) {
        await Bun.sleep(this.d.collectEveryMs ?? COLLECT_EVERY_MS)
        const tokens = await collect()
        if (!tokens) continue
        await this.write(name, { redirectUrl: "", viaCloud: true, tokens })
        this.d.onSignedIn(name)
        return finish(null)
      }
    }
    void look().catch((err) => finish((err as Error).message.slice(0, 300)))
    return flow
  }

  /** The owner comes back from the service. `state` proves that this box sent them. */
  async finish(query: { state?: string; code?: string; error?: string }) {
    const pending = this.pending.get(query.state ?? "")
    if (!pending) throw new Error("This sign in is over. Start it again.")
    this.pending.delete(query.state ?? "")
    const { target, login, verifier, finish } = pending
    try {
      if (!query.code) {
        const denied = query.error === "access_denied"
        throw new Error(denied ? "You did not allow it." : "The service refused the sign in.")
      }
      await auth(
        this.provider(target, login, () => this.write(target.name, login), { verifier }),
        { serverUrl: target.url, authorizationCode: query.code },
      )
      this.d.onSignedIn(target.name)
      finish(null)
    } catch (err) {
      finish((err as Error).message.slice(0, 300))
      throw err
    }
  }

  /**
   * A token in place of the `refused` one. Everybody who asks meanwhile waits for the same one, and
   * who comes too late gets the one that is there.
   */
  async refresh(target: LoginTarget, refused: string): Promise<string> {
    const running = this.refreshing.get(target.name)
    if (running) return running
    const current = this.token(target.name)
    if (current && current !== refused) return current
    const work = this.renew(target).finally(() => this.refreshing.delete(target.name))
    this.refreshing.set(target.name, work)
    return work
  }

  private async renew(target: LoginTarget) {
    const login = this.read(target.name)
    const refreshToken = login?.tokens?.refresh_token
    if (!login || !refreshToken) throw new SignInMissing("Sign in again.")
    const tokens = login.viaCloud
      ? await this.d.google.refresh(refreshToken).catch((err) => {
          throw err instanceof GoogleEnded ? new SignInMissing(err.message) : err
        })
      : await this.renewAtService(target, login, refreshToken)
    // Signed out meanwhile: it stays signed out.
    if (!this.has(target.name)) throw new SignInMissing("Sign in again.")
    login.tokens = { ...login.tokens, ...tokens }
    await this.write(target.name, login)
    return tokens.access_token
  }

  private async renewAtService(target: LoginTarget, login: Login, refreshToken: string) {
    const client = target.client ?? login.client
    if (!client) throw new SignInMissing("Sign in again.")
    login.discovery ??= await discoverOAuthServerInfo(target.url)
    const { authorizationServerUrl, authorizationServerMetadata, resourceMetadata } =
      login.discovery
    return refreshAuthorization(authorizationServerUrl, {
      metadata: authorizationServerMetadata,
      clientInformation: client,
      refreshToken,
      resource: resourceMetadata?.resource,
    }).catch((err) => {
      // Only a clear no ends the sign in; a service that is down keeps it.
      if (err instanceof OAuthError && !(err instanceof ServerError))
        throw new SignInMissing(err.message.slice(0, 300))
      throw err
    })
  }
}
