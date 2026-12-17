"use client"

import type { Me } from "@workspace/cloud-contract"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { type ReactNode, useEffect } from "react"
import { BANNER_KEY } from "@/lib/banner"
import { DOCS_URL, SUPPORT_URL } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { daysUntil, eur, plural, shortDate } from "@/lib/format"
import { SIZES } from "@/lib/plans"
import { useMe } from "@/lib/session"
import { TopBar } from "./brand-link"
import { PageError, PageLoading } from "./loading"

const TABS = [
  { href: "/boxes", label: "Boxes" },
  { href: "/billing", label: "Billing" },
  { href: "/account", label: "Account" },
]

const initials = (name: string, email: string) =>
  (name.trim() || email)
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("")

/**
 * Frame Cloud 5 chrome: billing banner, top bar, tabs and the page heading. The heading is part
 * of the static HTML (first paint); children render once the user is known.
 */
export function PanelShell({
  crumb,
  title,
  description,
  action,
  children,
}: {
  crumb: string
  title: string
  description: ReactNode
  action?: ReactNode
  children: (me: Me) => ReactNode
}) {
  const me = useMe()
  const path = usePathname().replace(/\/$/, "")

  let body: ReactNode
  if (me.data) body = children(me.data)
  else if (me.isError && !isUnauthorized(me.error))
    body = <PageError message={errorMessage(me.error)} onRetry={() => me.refetch()} />
  else body = <PageLoading />

  return (
    <div className="flex min-h-dvh flex-col">
      <div className="banner-slot">{me.data && <BillingBanner me={me.data} />}</div>
      <TopBar
        crumb={crumb}
        actions={
          <>
            <a href={DOCS_URL} className="hidden rounded hover:text-ink sm:inline">
              Docs
            </a>
            <a href={SUPPORT_URL} className="rounded hover:text-ink">
              Support
            </a>
            {me.data && (
              <Link
                href="/account"
                aria-label={`${initials(me.data.user.name, me.data.user.email)}, your account`}
                className="inline-flex size-[30px] items-center justify-center rounded-full border border-hairline-strong bg-surface-raised font-semibold text-ink text-xs"
              >
                {initials(me.data.user.name, me.data.user.email)}
              </Link>
            )}
          </>
        }
      />
      <nav
        aria-label="Panel"
        className="flex gap-6 overflow-x-auto border-hairline border-b px-4 text-sm sm:px-7"
      >
        {TABS.map((t) => {
          const active = path === t.href || path.startsWith(`${t.href}/`)
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "py-3 text-ink-muted transition-colors hover:text-ink",
                active && "text-ink shadow-[inset_0_-2px_0_var(--ink)]",
              )}
            >
              {t.label}
            </Link>
          )
        })}
      </nav>
      <main className="mx-auto w-full max-w-[1140px] flex-1 px-4 pt-10 pb-20 sm:px-8 lg:pt-[50px] xl:px-0">
        <div className="mb-[26px] flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-[680] text-4xl leading-none tracking-display">{title}</h1>
            <p className="mt-2.5 break-words text-[15px] text-ink-muted">{description}</p>
          </div>
          {action}
        </div>
        {body}
      </main>
    </div>
  )
}

function BillingBanner({ me }: { me: Me }) {
  const { billing } = me
  const price = eur(SIZES.standard.priceEur)
  let tone: "brand" | "caution" = "brand"
  let pill = ""
  let text: ReactNode = null
  if (billing.status === "trialing" && billing.trialEndsAt) {
    const days = daysUntil(billing.trialEndsAt)
    pill = "Trial"
    text = billing.cancelAtPeriodEnd ? (
      <>
        <b className="font-[550] text-ink">{plural(days, "day")} left</b>
        <span className="hidden sm:inline">
          {" "}
          in your trial. It ends on {shortDate(billing.trialEndsAt)} and you will not be charged.
        </span>
      </>
    ) : (
      <>
        <b className="font-[550] text-ink">{plural(days, "day")} left</b>
        <span className="hidden sm:inline">
          {" "}
          in your trial. Your card is charged {price} on {shortDate(billing.trialEndsAt)} unless you
          cancel.
        </span>
      </>
    )
  } else if (billing.status === "past_due") {
    tone = "caution"
    pill = "Payment failed"
    text = "Your last payment failed. Update your card so your box keeps running."
  } else if (billing.status === "canceled" || billing.status === "unpaid") {
    tone = "caution"
    pill = "Ended"
    text = "Your subscription ended. Your boxes are powered off, their disks are kept for 30 days."
  }
  useBannerHint(Boolean(text))
  if (!text) return null
  return (
    <div
      className={cn(
        "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-hairline border-b px-4 py-2.5 text-[13.5px] text-ink-muted sm:px-7",
        tone === "brand"
          ? "bg-[linear-gradient(90deg,var(--brand-soft),transparent)]"
          : "bg-[linear-gradient(90deg,var(--caution-soft),transparent)]",
      )}
    >
      <SignalPill tone={tone}>{pill}</SignalPill>
      <span className="min-w-0 flex-1">{text}</span>
      <Link href="/billing" className="text-brand-ink underline-offset-4 hover:underline">
        Manage billing
      </Link>
    </div>
  )
}

/** Remembers whether a banner showed, so the next first paint reserves its slot (layout.tsx). */
function useBannerHint(shown: boolean) {
  useEffect(() => {
    try {
      if (shown) localStorage.setItem(BANNER_KEY, "1")
      else localStorage.removeItem(BANNER_KEY)
    } catch {}
    if (shown) document.documentElement.dataset.banner = "1"
    else delete document.documentElement.dataset.banner
  }, [shown])
}
