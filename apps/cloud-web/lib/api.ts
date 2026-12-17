import type {
  MagicLinkRequest,
  PasskeyOptionsResponse,
  PasskeyVerifyRequest,
  PublicConfig,
  RegisterOptionsRequest,
  SignedInResponse,
} from "@workspace/cloud-contract"

/**
 * Plain auth routes of the control plane (they set cookies, so they live outside oRPC).
 * Errors come back as `{ error }` with a matching status.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) {
    const fallback =
      res.status === 429
        ? "Too many attempts. Wait a minute and try again."
        : "Something went wrong."
    throw new ApiError(data.error ?? fallback, res.status)
  }
  return data as T
}

export const api = {
  config: () => call<PublicConfig>("GET", "/api/config"),
  registerOptions: (input: RegisterOptionsRequest) =>
    call<PasskeyOptionsResponse>("POST", "/api/auth/passkey/register/options", input),
  registerVerify: (input: PasskeyVerifyRequest) =>
    call<SignedInResponse>("POST", "/api/auth/passkey/register/verify", input),
  loginOptions: (input: { email?: string }) =>
    call<PasskeyOptionsResponse>("POST", "/api/auth/passkey/login/options", input),
  loginVerify: (input: PasskeyVerifyRequest) =>
    call<SignedInResponse>("POST", "/api/auth/passkey/login/verify", input),
  magicLink: (input: MagicLinkRequest) =>
    call<{ ok: true }>("POST", "/api/auth/magic/request", input),
  logout: () => call<{ ok: true }>("POST", "/api/auth/logout"),
}

export const configQuery = {
  queryKey: ["config"] as const,
  queryFn: api.config,
  staleTime: Number.POSITIVE_INFINITY,
}
