"use client"

import type { Box, Me } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { type ReactNode, useEffect } from "react"
import { BANNER_KEY } from "@/lib/banner"
import { meetUrl, needsCard, useBoxes, useOpenBox, usePortal } from "@/lib/boxes"
import { SUPPORT_URL, WEBSITE_URL } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { daysUntil, eur, plural, shortDate } from "@/lib/format"
import { type Text, t } from "@/lib/i18n"
import { SIZES } from "@/lib/plans"
import { canManage, useMe } from "@/lib/session"
import { useJourney } from "@/lib/use-config"
import { useLogout } from "@/lib/use-logout"
import { TopBar } from "./brand-link"
import { Invitations } from "./invitations"
import { LegalFooter } from "./legal"
import { PageError, PageLoading } from "./loading"
import { TeamSwitch } from "./team-switch"

type Tab = { href: string; label: Text; also?: string }

const TABS: Tab[] = [
  { href: "/boxes", label: "Boxes" },
  { href: "/templates", label: "Templates" },
  { href: "/team", label: "Team" },
  { href: "/billing", label: "Billing" },
  { href: "/account", label: "Account" },
]

/** The team belongs to the access. */
const JOURNEY_TABS: Tab[] = [
  { href: "/boxes", label: "Boxes" },
  { href: "/templates", label: "Templates" },
  { href: "/access", label: "Access", also: "/team" },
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
  const journey = useJourney()
  const tabs = journey ? JOURNEY_TABS : TABS

  let body: ReactNode
  if (me.data) body = children(me.data)
  else if (me.isError && !isUnauthorized(me.error))
    body = <PageError message={errorMessage(me.error)} onRetry={() => me.refetch()} />
  else body = <PageLoading />

  return (
    <div className="flex min-h-dvh flex-col">
      <section aria-label={t("Billing status")} className="banner-slot">
        {me.data && canManage(me.data) && <BillingBanner me={me.data} />}
      </section>
      <TopBar
        crumb={crumb}
        actions={
          <>
            {me.data && <TeamSwitch me={me.data} />}
            <a href={WEBSITE_URL} className="hidden rounded hover:text-ink sm:inline">
              {t("Website")}
            </a>
            <a
              href={SUPPORT_URL}
              className={cn("rounded hover:text-ink", journey && "hidden sm:inline")}
            >
              {t("Support")}
            </a>
            {me.data && <SignOut className="hidden sm:inline" />}
            {journey && <OpenBox />}
            {me.data && !journey && (
              <Link
                href="/account"
                aria-label={t("{initials}, your account", {
                  initials: initials(me.data.user.name, me.data.user.email),
                })}
                className="inline-flex size-[30px] items-center justify-center rounded-full border border-hairline-strong bg-surface-raised font-semibold text-ink text-xs"
              >
                {initials(me.data.user.name, me.data.user.email)}
              </Link>
            )}
          </>
        }
      />
      <nav
        aria-label={t("Panel")}
        className="flex gap-5 overflow-x-auto border-hairline border-b px-4 text-sm sm:gap-6 sm:px-7"
      >
        {tabs
          .filter((tab) => tab.href !== "/billing" || canManage(me.data))
          .map((tab) => {
            const active = [tab.href, tab.also].some(
              (p) => p && (path === p || path.startsWith(`${p}/`)),
            )
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "py-3 text-ink-muted transition-colors hover:text-ink",
                  active && "text-ink shadow-[inset_0_-2px_0_var(--ink)]",
                )}
              >
                {t(tab.label)}
              </Link>
            )
          })}
        {/* The top bar is too narrow for it on a phone. */}
        {me.data && !journey && <SignOut className="ml-auto text-ink-muted sm:hidden" />}
      </nav>
      <main className="mx-auto w-full max-w-[1140px] flex-1 px-4 pt-10 pb-20 sm:px-8 lg:pt-[50px] xl:px-0">
        <div className="mb-[26px] flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-[680] text-4xl leading-none tracking-display">{title}</h1>
            <p className="mt-2.5 break-words text-[15px] text-ink-muted">{description}</p>
          </div>
          {action}
        </div>
        {me.data && <Invitations me={me.data} />}
        {body}
      </main>
      {journey && (
        <footer className="flex flex-wrap justify-center gap-x-6 px-4 pb-6 text-[13.5px] text-ink-muted sm:hidden">
          <a href={WEBSITE_URL} className="inline-flex min-h-11 items-center rounded">
            {t("Website")}
          </a>
          <a href={SUPPORT_URL} className="inline-flex min-h-11 items-center rounded">
            {t("Support")}
          </a>
          {me.data && <SignOut className="min-h-11" />}
        </footer>
      )}
      <LegalFooter />
    </div>
  )
}

/** The way into the first box that runs. */
function OpenBox() {
  const box = useBoxes().data?.find((b) => b.openable)
  const open = useOpenBox(box?.id ?? "")
  const router = useRouter()
  if (!box) return null
  return (
    <ShimmerButton
      tone="light"
      arrow
      loading={open.isPending || open.isSuccess}
      onClick={() =>
        box.setup.onboardingComplete ? open.mutate("board") : router.push(meetUrl(box.id))
      }
    >
      <span className="block max-w-36 truncate">
        <span aria-hidden className="sm:hidden">
          {t("Open")}
        </span>
        <span className="max-sm:sr-only">{t("Open {name}", { name: box.name })}</span>
      </span>
    </ShimmerButton>
  )
}

function SignOut({ className }: { className: string }) {
  const logout = useLogout()
  return (
    <button
      type="button"
      disabled={logout.isPending}
      onClick={() => logout.mutate()}
      className={cn(
        "cursor-pointer whitespace-nowrap rounded hover:text-ink disabled:opacity-50",
        className,
      )}
    >
      {t("Sign out")}
    </button>
  )
}

const earliest = (dates: (string | null)[]) => dates.filter((d) => d !== null).sort()[0]

/** Failed payments and ended subscriptions, over all boxes. The box cards have the details. */
function paymentProblem(boxes: Box[]) {
  const overdue = boxes.filter((b) => b.subscription.status === "past_due")
  if (overdue.length > 0) {
    const date = earliest(overdue.map((b) => b.subscription.powerOffAt))
    const deadline = date && new Date(date).getTime() > Date.now()
    return {
      pill: t("Payment failed"),
      text: deadline
        ? t(
            overdue.length > 1
              ? "Update your card by {date} or your boxes are powered off."
              : "Update your card by {date} or your box is powered off.",
            { date: shortDate(date) },
          )
        : t(
            overdue.length > 1
              ? "Update your card to start your boxes again."
              : "Update your card to start your box again.",
          ),
      card: true,
      boxId: overdue[0]?.id,
    }
  }
  const ended = boxes.filter((b) => b.subscription.deletesAt)
  const date = earliest(ended.map((b) => b.subscription.deletesAt))
  if (!date) return null
  const card = ended.every((b) => needsCard(b.subscription))
  const many = ended.length > 1
  const vars = { name: ended[0]?.name ?? "", date: shortDate(date) }
  return {
    pill: card ? t("Payment failed") : t("Subscription ended"),
    text: card
      ? t(
          many
            ? "Boxes are powered off. Update your card by {date} or they are deleted."
            : "{name} is powered off. Update your card by {date} or it is deleted.",
          vars,
        )
      : t(
          many
            ? "Boxes are powered off and will be deleted on {date}."
            : "{name} is powered off and will be deleted on {date}.",
          vars,
        ),
    card,
    boxId: ended[0]?.id,
  }
}

function BillingBanner({ me }: { me: Me }) {
  const { billing } = me
  const boxes = useBoxes(billing.status !== "none")
  const portal = usePortal()
  const here = usePathname().startsWith("/billing")
  const journey = useJourney()
  const problem = paymentProblem(boxes.data ?? [])
  const trialEnd = billing.status === "trialing" ? billing.trialEndsAt : null
  const shown = Boolean(problem || trialEnd)
  useBannerHint(shown || billing.status === "none" || !boxes.isPending ? shown : undefined)
  if (!shown) return null
  return (
    <div
      className={cn(
        "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-hairline border-b px-4 py-2.5 text-[13.5px] text-ink-muted sm:px-7",
        problem
          ? "bg-[linear-gradient(90deg,var(--caution-soft),transparent)]"
          : "bg-[linear-gradient(90deg,var(--brand-soft),transparent)]",
      )}
    >
      <SignalPill tone={problem ? "caution" : "brand"}>{problem?.pill ?? t("Trial")}</SignalPill>
      <span
        className={cn(
          "min-w-0 flex-1 break-words",
          problem && "max-sm:order-last max-sm:basis-full",
        )}
      >
        {problem?.text ??
          (trialEnd && <TrialText end={trialEnd} canceled={billing.cancelAtPeriodEnd} />)}
      </span>
      {problem?.card ? (
        <button
          type="button"
          disabled={portal.isPending}
          onClick={() => portal.mutate({ boxId: problem.boxId, flow: "payment_method" })}
          className="ml-auto cursor-pointer text-brand-ink underline-offset-4 hover:underline"
        >
          {t("Update card")}
        </button>
      ) : journey && here && !problem ? null : (
        <Link
          href={problem ? "/boxes" : "/billing"}
          className="ml-auto text-brand-ink underline-offset-4 hover:underline"
        >
          {problem ? t("Your boxes") : t("Manage billing")}
        </Link>
      )}
    </div>
  )
}

function TrialText({ end, canceled }: { end: string; canceled: boolean }) {
  const price = eur(SIZES.standard.priceEur)
  const date = shortDate(end)
  return (
    <>
      <b className="font-[550] text-ink">
        {t("{time} left", { time: plural(daysUntil(end), "day") })}
      </b>
      <span className="sm:hidden">
        ,{" "}
        {canceled
          ? t("ends {date}, no charge", { date })
          : t("then {price} on {date}", { price, date })}
      </span>
      <span className="hidden sm:inline">
        {" "}
        {canceled
          ? t("in your trial. It ends on {date} and you will not be charged.", { date })
          : t("in your trial. Your card is charged {price} on {date} unless you cancel.", {
              price,
              date,
            })}
      </span>
    </>
  )
}

/** Remembers whether a banner showed, so the next first paint reserves its slot (layout.tsx). */
function useBannerHint(shown: boolean | undefined) {
  useEffect(() => {
    if (shown === undefined) return
    try {
      if (shown) localStorage.setItem(BANNER_KEY, "1")
      else localStorage.removeItem(BANNER_KEY)
    } catch {}
    if (shown) document.documentElement.dataset.banner = "1"
    else delete document.documentElement.dataset.banner
  }, [shown])
}
