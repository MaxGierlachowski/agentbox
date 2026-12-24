"use client"

import type { SignInMode } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { ArrowRight } from "lucide-react"
import { useQueryState } from "nuqs"
import { Suspense } from "react"
import { Notice } from "@/components/field"
import { authErrorMessage, signInHref } from "@/lib/auth"
import { useConfig } from "@/lib/use-config"

/**
 * The one action on /login and /signup: a plain link to the control plane, which redirects to
 * the Agentbox account service (Logto). A link, not a form: top-level navigation needs no CSP
 * change and works without JavaScript.
 */
export function ContinueWithAccount({ mode, label }: { mode: SignInMode; label: string }) {
  const config = useConfig()
  const unavailable = config !== undefined && !config.authConfigured
  return (
    <div className="flex flex-col gap-[18px]">
      <Suspense>
        <AuthNotices unavailable={unavailable} />
      </Suspense>
      {unavailable ? (
        <ShimmerButton size="lg" disabled className="w-full">
          {label}
        </ShimmerButton>
      ) : (
        <Suspense fallback={<ContinueLink mode={mode} label={label} />}>
          <ContinueWithNext mode={mode} label={label} />
        </Suspense>
      )}
    </div>
  )
}

function ContinueWithNext({ mode, label }: { mode: SignInMode; label: string }) {
  const [next] = useQueryState("next")
  return <ContinueLink mode={mode} label={label} next={next} />
}

function ContinueLink({
  mode,
  label,
  next,
}: {
  mode: SignInMode
  label: string
  next?: string | null
}) {
  return (
    <ShimmerButton asChild size="lg" className="w-full">
      <a
        href={signInHref(mode, next)}
        className="outline-none focus-visible:shadow-[0_0_0_3px_var(--stage,#0b0b10),0_0_0_5px_var(--brand)]"
      >
        <span aria-hidden className="stage-shine" />
        <span className="relative">{label}</span>
        <ArrowRight aria-hidden className="relative size-4" />
      </a>
    </ShimmerButton>
  )
}

/** `?error=` from the sign in callback, `?expired=1` after a session ended, or setup pending. */
function AuthNotices({ unavailable }: { unavailable: boolean }) {
  const [error] = useQueryState("error")
  const [expired] = useQueryState("expired")
  const message = unavailable ? authErrorMessage("unavailable") : authErrorMessage(error)
  if (message)
    return (
      <Notice tone={unavailable || error === "unavailable" ? "caution" : "danger"} role="alert">
        {message}
      </Notice>
    )
  if (expired)
    return (
      <Notice tone="caution" role="status">
        You are signed out. Sign in to continue where you left off.
      </Notice>
    )
  return null
}
