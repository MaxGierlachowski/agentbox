import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from "@simplewebauthn/browser"
import { api } from "./api"
import { isNetworkError, OFFLINE_MESSAGE } from "./errors"
import { deviceName } from "./format"

export { browserSupportsWebAuthn }

type Json = Parameters<typeof startRegistration>[0]["optionsJSON"]
type AuthJson = Parameters<typeof startAuthentication>[0]["optionsJSON"]

const label = () => deviceName(navigator.userAgent)

/** Signup (signed out) or adding a passkey (signed in). */
export async function registerPasskey(input: {
  email?: string
  name?: string
  turnstileToken?: string
}) {
  const { flowId, options } = await api.registerOptions(input)
  const response = await startRegistration({ optionsJSON: options as unknown as Json })
  return api.registerVerify({
    flowId,
    response: response as unknown as Record<string, unknown>,
    label: label(),
  })
}

export async function signInWithPasskey() {
  const { flowId, options } = await api.loginOptions({})
  const response = await startAuthentication({ optionsJSON: options as unknown as AuthJson })
  return api.loginVerify({ flowId, response: response as unknown as Record<string, unknown> })
}

/** Readable text for WebAuthn failures; the browser's own messages are technical. */
export function passkeyError(error: unknown): string {
  const cause = error instanceof WebAuthnError ? (error.cause as Error | undefined) : undefined
  const name = cause?.name ?? (error instanceof Error ? error.name : "")
  if (error instanceof WebAuthnError && error.code === "ERROR_CEREMONY_ABORTED")
    return "The passkey prompt was closed. Try again."
  if (name === "NotAllowedError" || name === "AbortError")
    return "The passkey prompt was closed or timed out. Try again."
  if (name === "InvalidStateError") return "This device already has a passkey for this account."
  if (isNetworkError(error)) return OFFLINE_MESSAGE
  if (error instanceof Error && error.message) return error.message
  return "Something went wrong with the passkey. Try again."
}
