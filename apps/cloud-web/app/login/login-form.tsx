"use client"

import { useQueryClient } from "@tanstack/react-query"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { KeyRound } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useQueryState } from "nuqs"
import { type FormEvent, Suspense, useState } from "react"
import { Field, Notice } from "@/components/field"
import { Turnstile } from "@/components/turnstile"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { passkeyError, signInWithPasskey } from "@/lib/passkey"
import { nextPath } from "@/lib/session"
import { useConfig } from "@/lib/use-config"

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function LoginForm() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const config = useConfig()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function passkey() {
    setBusy(true)
    setError(null)
    try {
      const res = await signInWithPasskey()
      await queryClient.invalidateQueries()
      router.replace(nextPath({ next: res.next, boxId: null }))
    } catch (err) {
      setError(passkeyError(err))
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">Welcome back</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          Sign in with the passkey you created for Agentbox. Your device asks for your face,
          fingerprint or PIN.
        </p>
      </div>
      <Suspense>
        <LinkError />
      </Suspense>
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      <ShimmerButton size="lg" loading={busy} onClick={passkey} className="w-full">
        <KeyRound aria-hidden className="relative size-4" />
        Sign in with a passkey
      </ShimmerButton>
      {config?.emailLoginAvailable && <MagicLinkForm siteKey={config.turnstileSiteKey} />}
      <p className="text-[13.5px] text-ink-muted">
        New to Agentbox?{" "}
        <Link href="/signup" className="text-brand-ink underline underline-offset-4">
          Create an account
        </Link>
      </p>
    </div>
  )
}

/** `?error=link` from GET /api/auth/magic/verify. Only this part waits for the search params. */
function LinkError() {
  const [error] = useQueryState("error")
  const [expired] = useQueryState("expired")
  if (expired && error !== "link")
    return (
      <Notice tone="caution" role="status">
        Your session ended. Sign in again to continue.
      </Notice>
    )
  if (error !== "link") return null
  return (
    <Notice tone="danger" role="alert">
      This sign in link does not work any more. Links expire after 15 minutes, work once and only in
      the browser that asked for them. Request a new one or use your passkey.
    </Notice>
  )
}

function MagicLinkForm({ siteKey }: { siteKey: string }) {
  const [email, setEmail] = useState("")
  const [token, setToken] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!EMAIL.test(email.trim())) {
      setFieldError("Enter a valid email address.")
      document.querySelector<HTMLInputElement>('form input[name="email"]')?.focus()
      return
    }
    setFieldError(null)
    if (siteKey && !token) return setError("Wait for the security check to finish.")
    setBusy(true)
    try {
      await api.magicLink({ email: email.trim(), turnstileToken: token ?? undefined })
      setSent(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (sent)
    return (
      <Notice tone="live" role="status">
        Check your inbox. If {email.trim()} has an account, a sign in link is on its way. Open it in
        this browser within 15 minutes.
      </Notice>
    )

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-[18px]">
      <div className="flex items-center gap-3 text-ink-faint text-xs before:h-px before:flex-1 before:bg-hairline after:h-px after:flex-1 after:bg-hairline">
        or with email
      </div>
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        placeholder="you@company.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={fieldError}
        required
      />
      {siteKey && <Turnstile siteKey={siteKey} onToken={setToken} />}
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      <ShimmerButton type="submit" tone="ghost" size="lg" loading={busy} className="w-full">
        Email me a sign in link
      </ShimmerButton>
    </form>
  )
}
