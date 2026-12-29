"use client"

import { useQuery } from "@tanstack/react-query"
import type { BillingHistory, Box } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { Notice } from "@/components/field"
import { InTheBox } from "@/components/in-the-box"
import { PageError, PageLoading } from "@/components/loading"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import {
  blockedReason,
  canCancel,
  canKeep,
  needsCard,
  subscriptionInfo,
  useBoxes,
  useKeepSubscription,
  usePortal,
} from "@/lib/boxes"
import { errorMessage } from "@/lib/errors"
import { eur, euros, longDate, plural, shortDate, since } from "@/lib/format"
import { t, tx } from "@/lib/i18n"
import { orpc } from "@/lib/orpc"
import { SIZES, TRIAL_DAYS } from "@/lib/plans"
import { canManage } from "@/lib/session"
import { useJourney } from "@/lib/use-config"

type Card = BillingHistory["cards"][number]

export function BillingView() {
  return (
    <PanelShell
      crumb={t("Billing")}
      title={t("Billing")}
      description={t(
        "{price} per box and month. The first box starts with a {trialDays} day trial. Stripe handles cards and invoices.",
        { price: eur(SIZES.standard.priceEur), trialDays: TRIAL_DAYS },
      )}
    >
      {(me) =>
        canManage(me) ? (
          <BillingDetails />
        ) : (
          <Notice>{t("The admins of {team} take care of billing.", { team: me.team.name })}</Notice>
        )
      }
    </PanelShell>
  )
}

function BillingDetails() {
  const journey = useJourney()
  const billing = useQuery(orpc.billing.get.queryOptions())
  const boxes = useBoxes()
  const history = useQuery(orpc.billing.history.queryOptions())
  const portal = usePortal()
  const failed = [billing, boxes].find((q) => q.isLoadingError)
  if (failed)
    return <PageError message={errorMessage(failed.error)} onRetry={() => failed.refetch()} />
  if (!billing.data || !boxes.data) return <PageLoading label={t("Loading billing")} />
  const b = billing.data
  const known = b.status !== "none"
  const subscribed = boxes.data.filter(
    (x) => !["none", "incomplete"].includes(x.subscription.status),
  )

  return (
    <div className="flex flex-col gap-[18px]">
      {!b.configured && (
        <Notice tone="caution" role="status">
          {t("Billing is not set up on this server yet. Trials and payments start once it is.")}
        </Notice>
      )}
      {journey && <Stats boxes={boxes.data} history={history.data} />}
      <Section
        title={t("Subscriptions")}
        description={
          subscribed.length > 0
            ? t("Every box has its own subscription. Deleting a box ends it right away.")
            : b.trialAvailable
              ? t("No active subscription. Your trial starts at the checkout of your first box.")
              : t("No active subscription, nothing is charged.")
        }
        action={
          journey &&
          !blockedReason(boxes.data) && (
            <ShimmerButton tone="ghost" asChild>
              <Link href="/new">
                {boxes.data.length > 0 ? t("Add another box") : t("Configure a box")}
              </Link>
            </ShimmerButton>
          )
        }
      >
        {subscribed.length > 0 && (
          <ul className="divide-y divide-hairline rounded-2xl border border-hairline">
            {subscribed.map((box) => (
              <Subscription
                key={box.id}
                box={box}
                card={history.data?.cards.find((c) => c.boxId === box.id)}
              />
            ))}
          </ul>
        )}
      </Section>
      {known && b.configured && <Invoices />}
      <Section
        title={t("Payment method and billing address")}
        description={t("Change your card, address and tax number at Stripe.")}
        action={
          known ? (
            <ShimmerButton
              tone="ghost"
              arrow
              loading={portal.isPending || portal.isSuccess}
              disabled={!b.configured}
              onClick={() => portal.mutate({})}
            >
              {journey ? t("Manage at Stripe") : t("Manage billing")}
            </ShimmerButton>
          ) : (
            !journey && (
              <ShimmerButton asChild arrow>
                <Link href="/new">{t("Configure a box")}</Link>
              </ShimmerButton>
            )
          )
        }
      />
      <InTheBox
        text={t(
          "This is what your boxes cost. What Ace uses of your AI access, and a limit for it, you find in the box.",
        )}
        links={[
          [t("Usage of Ace"), "usage"],
          [t("AI account"), "ai"],
        ]}
      />
    </div>
  )
}

/** When the next money leaves the card and how much, over all boxes. */
function nextPayment(boxes: Box[]) {
  const due = boxes
    .filter((b) => ["trialing", "active"].includes(b.subscription.status))
    .filter((b) => !b.subscription.cancelAtPeriodEnd)
    .map(({ size, subscription: { status, trialEndsAt, currentPeriodEnd, nextChargeCents } }) => ({
      day: (status === "trialing" ? trialEndsAt : currentPeriodEnd)?.slice(0, 10) ?? "",
      cents: nextChargeCents ?? SIZES[size].priceEur * 100,
    }))
    .filter((p) => p.day && p.cents > 0)
    .sort((a, b) => a.day.localeCompare(b.day))
  const day = due[0]?.day
  if (!day) return null
  const total = due.filter((p) => p.day === day).reduce((sum, p) => sum + p.cents, 0)
  return { day: `${day}T12:00:00Z`, cents: total }
}

function Stats({ boxes, history }: { boxes: Box[]; history?: BillingHistory }) {
  const next = nextPayment(boxes)
  const oldest = boxes.map((b) => b.createdAt).sort()[0]
  const paid = history?.invoices.filter((i) => i.status === "paid").length
  return (
    <dl className="grid gap-[18px] sm:grid-cols-3">
      <Stat
        label={t("Paid so far")}
        value={history ? euros(history.paidCents) : "–"}
        note={paid ? plural(paid, "invoice") : history ? t("Nothing charged yet") : ""}
      />
      <Stat
        label={t("Next payment")}
        value={euros(next?.cents ?? 0)}
        note={next ? shortDate(next.day) : t("Nothing planned")}
      />
      <Stat
        label={t("Boxes")}
        value={String(boxes.length)}
        note={oldest ? t("Oldest since {date}", { date: longDate(oldest) }) : t("None yet")}
      />
    </dl>
  )
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-3xl border border-hairline bg-surface-raised p-5">
      <dt className="text-ink-faint text-xs">{label}</dt>
      <dd className="mt-1.5 font-[650] text-2xl tabular-nums tracking-[-0.02em]">{value}</dd>
      <dd className="mt-0.5 min-h-5 text-[13px] text-ink-muted">{note}</dd>
    </div>
  )
}

function Subscription({ box, card }: { box: Box; card?: Card }) {
  const portal = usePortal()
  const journey = useJourney()
  const keep = useKeepSubscription(box)
  const { label, tone, text } = subscriptionInfo(box)
  const busy = portal.isPending || portal.isSuccess
  return (
    <li className="flex flex-col gap-1.5 px-4 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="min-w-0 truncate font-medium text-sm">{box.name}</h3>
        <SignalPill tone={tone} className="shrink-0">
          {label}
        </SignalPill>
      </div>
      <p className="text-[13.5px] text-ink-muted">
        {text}
        {journey && box.upSince && ` ${t("Running for {time}.", { time: since(box.upSince) })}`}
      </p>
      {card && (
        <p className="text-[13.5px] text-ink-muted">
          {tx("Paid with {brand} ending in {last4}, valid until {expiry}.", {
            brand: <span className="capitalize">{card.brand}</span>,
            last4: card.last4,
            expiry: `${card.expMonth}/${card.expYear}`,
          })}
        </p>
      )}
      {needsCard(box.subscription) && (
        <TextButton
          className="self-start text-brand-ink underline"
          disabled={busy}
          onClick={() => portal.mutate({ boxId: box.id, flow: "payment_method" })}
        >
          {t("Update card")}
        </TextButton>
      )}
      {canKeep(box.subscription) && (
        <TextButton
          className="self-start text-brand-ink underline"
          disabled={keep.isPending}
          aria-label={t("Keep subscription of {name}", { name: box.name })}
          onClick={() => keep.mutate()}
        >
          {t("Keep subscription")}
        </TextButton>
      )}
      {canCancel(box.subscription) && (
        <TextButton
          className="self-start underline"
          disabled={busy}
          aria-label={t("Cancel subscription of {name}", { name: box.name })}
          onClick={() => portal.mutate({ boxId: box.id, flow: "cancel" })}
        >
          {t("Cancel subscription")}
        </TextButton>
      )}
      {box.subscription.status === "canceled" && (
        <Link
          href="/boxes"
          className="self-start text-[13.5px] text-brand-ink underline underline-offset-4"
        >
          {t("Reactivate on the Boxes page")}
        </Link>
      )}
    </li>
  )
}

const INVOICE_STATUS = {
  paid: { label: "Paid", tone: "live" },
  open: { label: "Not paid yet", tone: "caution" },
  uncollectible: { label: "Not paid", tone: "caution" },
  void: { label: "Voided", tone: "muted" },
} as const

function Invoices() {
  const journey = useJourney()
  const history = useQuery(orpc.billing.history.queryOptions())
  if (history.isLoadingError)
    return <PageError message={errorMessage(history.error)} onRetry={() => history.refetch()} />
  if (!history.data) return <PageLoading label={t("Loading invoices")} />
  const { paidCents, invoices } = history.data
  return (
    <Section
      title={t("Invoices")}
      description={
        invoices.length > 0
          ? t("Open an invoice to download it as a PDF.")
          : t("No invoices yet. The first one comes with your first payment.")
      }
      action={
        !journey && (
          <p className="sm:text-right">
            <span className="block text-ink-faint text-xs">{t("Paid so far")}</span>
            <span className="font-[650] text-xl tabular-nums">{euros(paidCents)}</span>
          </p>
        )
      }
    >
      {invoices.length > 0 && (
        <ul className="divide-y divide-hairline rounded-2xl border border-hairline">
          {invoices.map((invoice) => (
            <Invoice key={invoice.id} invoice={invoice} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function Invoice({ invoice }: { invoice: BillingHistory["invoices"][number] }) {
  const journey = useJourney()
  const { label, tone } = INVOICE_STATUS[invoice.status]
  const date = longDate(invoice.createdAt)
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3.5 text-sm">
      <div className="min-w-0 max-sm:basis-full sm:flex-1">
        <p className="font-medium">{date}</p>
        <p className="truncate text-[13px] text-ink-muted">
          {[invoice.box, invoice.number].filter(Boolean).join(" · ")}
        </p>
      </div>
      <SignalPill tone={tone}>{t(label)}</SignalPill>
      <span className="tabular-nums">{euros(invoice.totalCents)}</span>
      {invoice.url && (
        <a
          href={invoice.url}
          target="_blank"
          rel="noreferrer"
          aria-label={t("Open invoice of {date}", { date })}
          className={cn(
            "text-brand-ink underline-offset-4",
            journey ? "text-[13px] hover:underline" : "underline",
          )}
        >
          {t("Open")}
        </a>
      )}
    </li>
  )
}
