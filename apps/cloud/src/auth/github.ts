// Sign-in with GitHub: OAuth web flow with state and PKCE (S256). The account is found by GitHub id,
// else by the primary verified email (which links the GitHub id to it), else created.
import { createHash } from "node:crypto"
import { users } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import type { User } from "../api/session"
import type { Deps } from "../deps"
import { isDisposable, normalizeEmail } from "./email"

export const GITHUB_PATH = "/api/auth/github"
export const GITHUB_CALLBACK_PATH = "/api/auth/github/callback"
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
const TOKEN_URL = "https://github.com/login/oauth/access_token"
const API = "https://api.github.com"

/** `code` goes into the redirect back to the panel (`/?auth_error=<code>`). */
export class GithubError extends Error {
  constructor(
    readonly code: "github_failed" | "github_conflict" | "email_blocked",
    message: string,
  ) {
    super(message)
  }
}

export interface GithubIdentity {
  id: string
  login: string
  name: string | null
  email: string
}

export const githubEnabled = (d: Deps) =>
  Boolean(d.config.githubClientId && d.config.secrets.githubClientSecret)

const redirectUri = (d: Deps) => `${d.config.appUrl}${GITHUB_CALLBACK_PATH}`

export const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url")

export function authorizeUrl(d: Deps, state: string, verifier: string) {
  const q = new URLSearchParams({
    client_id: d.config.githubClientId ?? "",
    redirect_uri: redirectUri(d),
    scope: "read:user user:email",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    allow_signup: "true",
  })
  return `${AUTHORIZE_URL}?${q}`
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new GithubError("github_failed", `${what}: HTTP ${res.status}`)
  return (await res.json()) as T
}

/** Exchanges the code and reads who signed in. Needs a primary, verified email. */
export async function githubIdentity(
  d: Deps,
  code: string,
  verifier: string,
): Promise<GithubIdentity> {
  const token = await json<{ access_token?: string; error?: string }>(
    await d.fetch(TOKEN_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: d.config.githubClientId ?? "",
        client_secret: d.config.secrets.githubClientSecret ?? "",
        code,
        redirect_uri: redirectUri(d),
        code_verifier: verifier,
      }),
    }),
    "token exchange",
  )
  if (!token.access_token)
    throw new GithubError("github_failed", `token exchange: ${token.error ?? "no token"}`)
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token.access_token}`,
    "user-agent": "agentbox-cloud",
    "x-github-api-version": "2022-11-28",
  }
  const user = await json<{ id: number; login: string; name: string | null }>(
    await d.fetch(`${API}/user`, { headers }),
    "user",
  )
  const emails = await json<{ email: string; primary: boolean; verified: boolean }[]>(
    await d.fetch(`${API}/user/emails`, { headers }),
    "emails",
  )
  const primary = emails.find((e) => e.primary && e.verified)
  if (!primary) throw new GithubError("github_failed", "no primary verified email on GitHub")
  return { id: String(user.id), login: user.login, name: user.name, email: primary.email }
}

/** The account for a GitHub identity: by GitHub id, else by verified email (linked), else new. */
export async function userForGithub(d: Deps, gh: GithubIdentity): Promise<User> {
  const [byId] = await d.db.select().from(users).where(eq(users.githubId, gh.id))
  if (byId) return byId
  const email = normalizeEmail(gh.email)
  const [byEmail] = await d.db.select().from(users).where(eq(users.email, email))
  if (byEmail) {
    if (byEmail.githubId && byEmail.githubId !== gh.id)
      throw new GithubError("github_conflict", "the account is linked to another GitHub user")
    const [linked] = await d.db
      .update(users)
      .set({ githubId: gh.id, name: byEmail.name ?? gh.name })
      .where(eq(users.id, byEmail.id))
      .returning()
    d.log.info("auth.github_linked", { user_id: byEmail.id })
    return linked ?? byEmail
  }
  if (isDisposable(email)) throw new GithubError("email_blocked", "disposable email address")
  const [created] = await d.db
    .insert(users)
    .values({
      id: d.ids.id("usr"),
      email,
      name: gh.name ?? gh.login,
      githubId: gh.id,
      createdAt: d.clock.now(),
    })
    .returning()
  if (!created) throw new Error("insert failed")
  return created
}
