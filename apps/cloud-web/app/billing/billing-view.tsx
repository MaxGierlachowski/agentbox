"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import type { Billing } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill, type SignalTone } from "@workspace/ui/composites/stage/signal-pill"
import Link from "next/link"
import { Notice } from "@/components/field"
import { PageError, PageLoading } from "@/components/loading"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { errorMessage } from "@/lib/errors"
import { eur, longDate } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { SIZES, TRIAL_DAYS } from "@/lib/plans"

const STATUS: Record<Billing["status"], { label: string; tone: SignalTone; text: string }> = {
  none: {
    label: "No subscription",
    tone: "muted",
    text: "Start a trial when you configure a box.",
  },
  incomplete: { label: "Incomplete", tone: "caution", text: "Checkout was not finished." },
  trialing: { label: "Trial", tone: "brand", text: `Your ${TRIAL_DAYS} day trial is running.` },
  active: { label: "Active", tone: "live", text: "Your subscription is active." },
  past_due: {
    label: "Payment failed",
    tone: "caution",
    text: "Your last payment failed. Update your card so your box keeps running.",
  },
  canceled: { label: "Canceled", tone: "caution", text: "Your subscription ended." },
  unpaid: { label: "Unpaid", tone: "caution", text: "Your subscription is unpaid." },
}

export function BillingView() {
  return (
    <PanelShell
      crumb="Billing"
      title="Billing"
      description={`${eur(SIZES.standard.priceEur)} per box and month after a ${TRIAL_DAYS} day trial. Stripe handles cards and invoices.`}
    >
      {() => <BillingDetails />}
    </PanelShell>
  )
}

function BillingDetails() {
  const billing = useQuery(orpc.billing.get.queryOptions())
  const portal = useMutation({
    mutationFn: () => client.billing.portal(),
    onSuccess: ({ url }) => window.location.assign(url),
  })
  if (billing.isPending) return <PageLoading label="Loading billing" />
  if (billing.isError)
    return <PageError message={errorMessage(billing.error)} onRetry={() => billing.refetch()} />
  const b = billing.data
  const s = STATUS[b.status]
  const hasSubscription = b.status !== "none"

  return (
    <div className="flex flex-col gap-[18px]">
      {!b.configured && (
        <Notice tone="caution" role="status">
          Billing is not set up on this server yet. Trials and payments start once it is.
        </Notice>
      )}
      <Section
        title="Subscription"
        description={s.text}
        action={<SignalPill tone={s.tone}>{s.label}</SignalPill>}
      >
        <dl className="grid gap-4 sm:grid-cols-3">
          {b.trialEndsAt && <Item label="Trial ends" value={longDate(b.trialEndsAt)} />}
          {b.currentPeriodEnd && (
            <Item
              label={b.cancelAtPeriodEnd ? "Ends on" : "Next charge"}
              value={longDate(b.currentPeriodEnd)}
            />
          )}
          <Item label="Price" value={`${eur(SIZES.standard.priceEur)} / month per box`} />
        </dl>
        {b.cancelAtPeriodEnd && (
          <Notice className="mt-4" role="status">
            Your subscription is canceled and will not renew. You can resume it in the billing
            portal.
          </Notice>
        )}
      </Section>
      <Section
        title="Payment method and invoices"
        description="Change your card, download invoices or cancel in the Stripe customer portal."
        action={
          hasSubscription ? (
            <ShimmerButton
              tone="ghost"
              arrow
              loading={portal.isPending || portal.isSuccess}
              disabled={!b.configured}
              onClick={() => portal.mutate()}
            >
              Manage billing
            </ShimmerButton>
          ) : (
            <ShimmerButton asChild arrow>
              <Link href="/new">Configure a box</Link>
            </ShimmerButton>
          )
        }
      >
        {portal.error && (
          <Notice tone="danger" role="alert">
            {errorMessage(portal.error)}
          </Notice>
        )}
      </Section>
    </div>
  )
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className="text-ink-faint text-xs">{label}</dt>
      <dd className="text-sm tabular-nums">{value}</dd>
    </div>
  )
}
