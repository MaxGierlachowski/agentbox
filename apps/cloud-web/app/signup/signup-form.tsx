"use client"

import { useQueryClient } from "@tanstack/react-query"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { type FormEvent, useState } from "react"
import { Field, Notice } from "@/components/field"
import { Turnstile } from "@/components/turnstile"
import { ApiError } from "@/lib/api"
import { browserSupportsWebAuthn, passkeyError, registerPasskey } from "@/lib/passkey"
import { nextPath } from "@/lib/session"
import { useConfig } from "@/lib/use-config"

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type Errors = { name?: string; email?: string; form?: string; exists?: boolean }

export function SignupForm() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const config = useConfig()
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [token, setToken] = useState<string | null>(null)
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)

  const needsTurnstile = Boolean(config?.turnstileSiteKey)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const next: Errors = {}
    if (!name.trim()) next.name = "Enter your name."
    if (!EMAIL.test(email.trim())) next.email = "Enter a valid email address."
    if (!next.name && !next.email && needsTurnstile && !token)
      next.form = "Wait for the security check to finish."
    if (!browserSupportsWebAuthn())
      next.form =
        "This browser does not support passkeys. Use a current Chrome, Safari, Edge or Firefox."
    setErrors(next)
    if (next.name || next.email) {
      // Start the fix where the first problem is.
      document
        .querySelector<HTMLInputElement>(`input[name="${next.name ? "name" : "email"}"]`)
        ?.focus()
      return
    }
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      const res = await registerPasskey({
        name: name.trim(),
        email: email.trim(),
        turnstileToken: token ?? undefined,
      })
      await queryClient.invalidateQueries()
      router.replace(nextPath({ next: res.next, boxId: null }))
    } catch (err) {
      const exists = err instanceof ApiError && err.status === 409
      setErrors({ form: passkeyError(err), exists })
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">Create your account</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          No password to remember. Your box comes pre claimed in your name, so there is no setup
          code to copy.
        </p>
      </div>
      <form noValidate onSubmit={submit} className="flex flex-col gap-[18px]">
        <Field
          label="Name"
          name="name"
          autoComplete="name"
          placeholder="Ada Lovelace"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          maxLength={80}
          required
        />
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email webauthn"
          inputMode="email"
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
          maxLength={254}
          required
        />
        {needsTurnstile && config && (
          <Turnstile siteKey={config.turnstileSiteKey} onToken={setToken} />
        )}
        {errors.form && (
          <Notice tone="danger" role="alert">
            {errors.form}{" "}
            {errors.exists && (
              <Link href="/login" className="text-brand-ink underline underline-offset-4">
                Sign in
              </Link>
            )}
          </Notice>
        )}
        <ShimmerButton type="submit" size="lg" arrow loading={busy} className="w-full">
          Create account with a passkey
        </ShimmerButton>
      </form>
      <p className="text-[12.5px] text-ink-faint leading-normal">
        Your device stores the passkey (Face ID, Touch ID, Windows Hello or a security key). By
        continuing you agree to the Terms and the Acceptable use policy.
      </p>
      <p className="text-[13.5px] text-ink-muted">
        Already have an account?{" "}
        <Link href="/login" className="text-brand-ink underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </div>
  )
}
