"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Checkbox } from "@workspace/ui/components/checkbox"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { HermesOrb } from "@workspace/ui/composites/onboarding/hermes-orb"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import { ArrowRightIcon, CircleAlertIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { type FormEvent, type ReactNode, useEffect, useState } from "react"
import { CertExplainer } from "@/components/cert-explainer"
import { FullPageSpinner } from "@/components/gate"
import { PasswordInput, PasswordMeter } from "@/components/password-field"
import { ApiError, api, setupStatusQuery } from "@/lib/api"
import { passwordStrength } from "@/lib/password"
import { useMounted } from "@/lib/use-mounted"
import { Stage } from "../onboarding/stage"

export function SetupForm() {
  const mounted = useMounted()
  const status = useQuery(setupStatusQuery)
  if (!mounted || status.isPending) return <FullPageSpinner />
  if (status.data?.claimed) {
    return (
      <ClaimStage>
        <BeamCard beam={false} className="space-y-5 p-6 sm:p-8">
          <div className="space-y-2 text-center">
            <HermesOrb size={32} className="mx-auto" />
            <h1 className="font-semibold text-2xl text-ob-ink tracking-tight">
              This box already has an owner
            </h1>
            <p className="text-ob-ink-muted text-sm">
              Setup runs only once. Sign in with the owner's password instead.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <ShimmerButton asChild>
              <Link href="/login/">Sign in</Link>
            </ShimmerButton>
            <Button asChild variant="outline" className="h-10 rounded-full px-4">
              <Link href="/reset/">Forgot the password?</Link>
            </Button>
          </div>
        </BeamCard>
      </ClaimStage>
    )
  }
  return <ClaimForm />
}

/** The one-time code travels in the URL fragment, so it never reaches a server log. */
function otpFromHash(): string {
  const params = new URLSearchParams(window.location.hash.slice(1))
  return (params.get("otp") ?? "").replaceAll("-", " ").trim()
}

function ClaimForm() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [otp, setOtp] = useState(otpFromHash)
  const [prefilled] = useState(() => otp !== "")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [remember, setRemember] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  // Drop the fragment from the address bar and history once it has been read. A link opened
  // while this page is already showing only changes the hash, so listen for that too.
  useEffect(() => {
    const strip = () => {
      if (window.location.hash) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search)
      }
    }
    const onHash = () => {
      const code = otpFromHash()
      if (code) setOtp(code)
      strip()
    }
    strip()
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])

  const strength = passwordStrength(password, [name, email])
  const canSubmit = otp.trim() && name.trim() && email.includes("@") && strength.score >= 3

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setPending(true)
    setError(null)
    try {
      await api.claim({
        otp: otp
          .trim()
          .toLowerCase()
          .split(/[\s-]+/)
          .join("-"),
        name: name.trim(),
        email: email.trim(),
        password,
        remember,
      })
      await queryClient.invalidateQueries()
      router.replace("/onboarding/")
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? "This box has already been claimed. Sign in instead."
          : err instanceof Error
            ? err.message
            : String(err),
      )
      setPending(false)
    }
  }

  const words = otp
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean).length

  return (
    <ClaimStage>
      <BeamCard className="p-6 sm:p-8">
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          <div className="space-y-2 text-center">
            <HermesOrb size={30} className="mx-auto" />
            <h1 className="font-semibold text-[28px] text-ob-ink tracking-tight">Claim this box</h1>
            <p className="text-balance text-ob-ink-muted text-sm leading-relaxed">
              Whoever enters the code first becomes the only owner.
              {prefilled ? " We filled it in from the link the installer printed." : ""}
            </p>
          </div>
          {error ? (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="space-y-2">
            <label htmlFor="otp" className={LABEL}>
              One-time code
            </label>
            <Input
              id="otp"
              name="otp"
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="river lamp oak mint fold acre"
              required
              aria-describedby="otp-help"
              className={cn(
                INPUT,
                "h-14 text-center font-mono text-[17px] tracking-wide",
                words === 6 && "border-ob-live/50",
              )}
            />
            <p id="otp-help" className="text-center text-ob-ink-muted text-xs">
              {prefilled
                ? "Six words from the link in your console."
                : "Six words printed by sudo agentbox up. Lost it? Run sudo agentbox otp."}
            </p>
          </div>
          <div className="space-y-2">
            <label htmlFor="name" className={LABEL}>
              Your name
            </label>
            <Input
              id="name"
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              required
              autoFocus={prefilled}
              className={INPUT}
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="email" className={LABEL}>
              Email
            </label>
            <Input
              id="email"
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              aria-describedby="email-help"
              className={INPUT}
            />
            <p id="email-help" className="text-ob-ink-muted text-xs">
              Your login name and a recovery hint. agentbox never sends mail.
            </p>
          </div>
          <div className="space-y-2">
            <label htmlFor="password" className={LABEL}>
              Password
            </label>
            <PasswordInput
              id="password"
              name="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="At least 12 characters"
              required
              minLength={12}
              aria-describedby="password-meter"
              className={INPUT}
            />
            <PasswordMeter id="password-meter" password={password} userInputs={[name, email]} />
          </div>
          <div className="flex items-center gap-2.5">
            <Checkbox
              id="remember"
              checked={remember}
              onCheckedChange={(v) => setRemember(v === true)}
            />
            <label htmlFor="remember" className="text-ob-ink-muted text-sm">
              Keep me signed in on this device for 30 days
            </label>
          </div>
          <ShimmerButton
            type="submit"
            size="lg"
            disabled={!canSubmit || pending}
            className="w-full"
          >
            {pending ? <Spinner /> : null}
            Claim and meet Hermes
            {!pending ? <ArrowRightIcon /> : null}
          </ShimmerButton>
        </form>
      </BeamCard>
    </ClaimStage>
  )
}

const LABEL = "block font-medium text-ob-ink text-sm"
const INPUT =
  "h-11 rounded-xl border-ob-hairline-strong bg-ob-surface-sunken px-3.5 text-[15px] text-ob-ink placeholder:text-ob-ink-muted dark:bg-ob-surface-sunken"

/** Onboarding 0: the claim card on the dark stage, the certificate note under it. */
function ClaimStage({ children }: { children: ReactNode }) {
  return (
    <Stage
      crumb="Setup"
      actions={<SignalPill tone="live">Box online</SignalPill>}
      className="items-center justify-center px-4 py-10 sm:py-16"
    >
      <main className="w-full max-w-[440px] space-y-4">
        {children}
        <CertExplainer />
      </main>
    </Stage>
  )
}
