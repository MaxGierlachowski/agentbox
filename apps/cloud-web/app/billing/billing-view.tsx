"use client"

import { useQuery } from "@tanstack/react-query"
import type { BillingHistory, Box } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import Link from "next/link"
import { Notice } from "@/components/field"
import { PageError, PageLoading } from "@/components/loading"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import {
  canCancel,
  canKeep,
  needsCard,
  subscriptionInfo,
  useBoxes,
  useKeepSubscription,
  usePortal,
} from "@/lib/boxes"
import { errorMessage } from "@/lib/errors"
import { eur, euros, longDate } from "@/lib/format"
import { orpc } from "@/lib/orpc"
import { SIZES, TRIAL_DAYS } from "@/lib/plans"
import { canManage } from "@/lib/session"

type Card = BillingHistory["cards"][number]

export function BillingView() {
  return (
    <PanelShell
      crumb="Billing"
      title="Billing"
      description={`${eur(SIZES.standard.priceEur)} per box and month. The first box starts with a ${TRIAL_DAYS} day trial. Stripe handles cards and invoices.`}
    >
      {(me) =>
        canManage(me) ? (
          <BillingDetails />
        ) : (
          <Notice>The admins of {me.team.name} take care of billing.</Notice>
        )
      }
    </PanelShell>
  )
}

function BillingDetails() {
  const billing = useQuery(orpc.billing.get.queryOptions())
  const boxes = useBoxes()
  const history = useQuery(orpc.billing.history.queryOptions())
  const portal = usePortal()
  const failed = [billing, boxes].find((q) => q.isLoadingError)
  if (failed)
    return <PageError message={errorMessage(failed.error)} onRetry={() => failed.refetch()} />
  if (!billing.data || !boxes.data) return <PageLoading label="Loading billing" />
  const b = billing.data
  const known = b.status !== "none"
  const subscribed = boxes.data.filter(
    (x) => !["none", "incomplete"].includes(x.subscription.status),
  )

  return (
    <div className="flex flex-col gap-[18px]">
      {!b.configured && (
        <Notice tone="caution" role="status">
          Billing is not set up on this server yet. Trials and payments start once it is.
        </Notice>
      )}
      <Section
        title="Subscriptions"
        description={
          subscribed.length > 0
            ? "Every box has its own subscription. Deleting a box ends it right away."
            : b.trialAvailable
              ? "No active subscription. Your trial starts at the checkout of your first box."
              : "No active subscription, nothing is charged."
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
        title="Payment method and billing address"
        description="Change your card, address and tax number at Stripe."
        action={
          known ? (
            <ShimmerButton
              tone="ghost"
              arrow
              loading={portal.isPending || portal.isSuccess}
              disabled={!b.configured}
              onClick={() => portal.mutate({})}
            >
              Manage billing
            </ShimmerButton>
          ) : (
            <ShimmerButton asChild arrow>
              <Link href="/new">Configure a box</Link>
            </ShimmerButton>
          )
        }
      />
    </div>
  )
}

function Subscription({ box, card }: { box: Box; card?: Card }) {
  const portal = usePortal()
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
      <p className="text-[13.5px] text-ink-muted">{text}</p>
      {card && (
        <p className="text-[13.5px] text-ink-muted">
          Paid with <span className="capitalize">{card.brand}</span> ending in {card.last4}, valid
          until {card.expMonth}/{card.expYear}.
        </p>
      )}
      {needsCard(box.subscription) && (
        <TextButton
          className="self-start text-brand-ink underline"
          disabled={busy}
          onClick={() => portal.mutate({ boxId: box.id, flow: "payment_method" })}
        >
          Update card
        </TextButton>
      )}
      {canKeep(box.subscription) && (
        <TextButton
          className="self-start text-brand-ink underline"
          disabled={keep.isPending}
          aria-label={`Keep subscription of ${box.name}`}
          onClick={() => keep.mutate()}
        >
          Keep subscription
        </TextButton>
      )}
      {canCancel(box.subscription) && (
        <TextButton
          className="self-start underline"
          disabled={busy}
          aria-label={`Cancel subscription of ${box.name}`}
          onClick={() => portal.mutate({ boxId: box.id, flow: "cancel" })}
        >
          Cancel subscription
        </TextButton>
      )}
      {box.subscription.status === "canceled" && (
        <Link
          href="/boxes"
          className="self-start text-[13.5px] text-brand-ink underline underline-offset-4"
        >
          Reactivate on the Boxes page
        </Link>
      )}
    </li>
  )
}

const INVOICE_STATUS = {
  paid: { label: "Paid", tone: "live" },
  open: { label: "Open", tone: "caution" },
  uncollectible: { label: "Not paid", tone: "caution" },
  void: { label: "Canceled", tone: "muted" },
} as const

function Invoices() {
  const history = useQuery(orpc.billing.history.queryOptions())
  if (history.isLoadingError)
    return <PageError message={errorMessage(history.error)} onRetry={() => history.refetch()} />
  if (!history.data) return <PageLoading label="Loading invoices" />
  const { paidCents, invoices } = history.data
  return (
    <Section
      title="Invoices"
      description={
        invoices.length > 0
          ? "Open an invoice to download it as a PDF."
          : "No invoices yet. The first one comes with your first payment."
      }
      action={
        <p className="sm:text-right">
          <span className="block text-ink-faint text-xs">Paid so far</span>
          <span className="font-[650] text-xl tabular-nums">{euros(paidCents)}</span>
        </p>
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
      <SignalPill tone={tone}>{label}</SignalPill>
      <span className="tabular-nums">{euros(invoice.totalCents)}</span>
      {invoice.url && (
        <a
          href={invoice.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open invoice of ${date}`}
          className="text-brand-ink underline underline-offset-4"
        >
          Open
        </a>
      )}
    </li>
  )
}
