import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server"
import { base64url, fromBase64url } from "../lib/crypto"

export interface Expected {
  challenge: string
  origin: string
  rpId: string
}

export interface NewCredential {
  id: string
  /** base64url COSE public key. */
  publicKey: string
  counter: number
  transports: string[]
}

export interface StoredCredential extends NewCredential {}

/** The seam between our routes and WebAuthn verification, so tests can stub the crypto. */
export interface WebAuthnVerifier {
  verifyRegistration(response: unknown, expected: Expected): Promise<NewCredential | null>
  verifyAuthentication(
    response: unknown,
    expected: Expected,
    credential: StoredCredential,
  ): Promise<{ newCounter: number } | null>
}

export const simpleWebAuthn: WebAuthnVerifier = {
  async verifyRegistration(response, expected) {
    const result = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: expected.challenge,
      expectedOrigin: expected.origin,
      expectedRPID: expected.rpId,
      requireUserVerification: true,
    }).catch(() => null)
    if (!result?.verified) return null
    const { credential } = result.registrationInfo
    return {
      id: credential.id,
      publicKey: base64url(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
    }
  },
  async verifyAuthentication(response, expected, credential) {
    const result = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON,
      expectedChallenge: expected.challenge,
      expectedOrigin: expected.origin,
      expectedRPID: expected.rpId,
      requireUserVerification: true,
      credential: {
        id: credential.id,
        publicKey: fromBase64url(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports as never,
      },
    }).catch(() => null)
    if (!result?.verified) return null
    return { newCounter: result.authenticationInfo.newCounter }
  },
}
