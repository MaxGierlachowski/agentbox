"use client"

import { useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { Spinner } from "@workspace/ui/components/spinner"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { KeyValueList } from "@workspace/ui/composites/key-value-list"
import { PageHeader } from "@workspace/ui/composites/page-header"
import { StatusBadge } from "@workspace/ui/composites/status-badge"
import { CreditCardIcon } from "lucide-react"
import {
  checkoutLabel,
  day,
  needsCheckout,
  SUBSCRIPTION_LABEL,
  useCheckout,
  usePortal,
} from "../../../lib/billing"
import { errorMessage, orpc } from "../../../lib/orpc"

const TONE = {
  trialing: "ok",
  active: "ok",
  past_due: "warn",
  suspended: "fail",
  canceled: "pending",
} as const

export default function BillingPage() {
  const billing = useQuery(orpc.billing.status.queryOptions())
  const checkout = useCheckout()
  const portal = usePortal()

  return (
    <>
      <PageHeader
        title="Billing"
        description="Payments run through Stripe. We never see your card number."
      />
      {billing.isPending ? (
        <Skeleton className="h-48" />
      ) : billing.isError ? (
        <ErrorState
          title="Could not load billing"
          message={errorMessage(billing.error)}
          onRetry={() => void billing.refetch()}
          retrying={billing.isFetching}
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>agentbox Hosted</CardTitle>
            <CardDescription>
              {!needsCheckout(billing.data)
                ? "Billed per box and month. Change your card, see invoices or cancel in the Stripe portal."
                : billing.data.trialAvailable
                  ? "7 days free, then billed per box and month. Card required, cancel any time before the trial ends."
                  : "Billed per box and month through Stripe. Cancel any time."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <KeyValueList
              className="[&_dd]:font-sans [&_dd]:text-sm"
              items={[
                {
                  label: "Status",
                  value: billing.data.subscription ? (
                    <StatusBadge
                      status={TONE[billing.data.subscription]}
                      label={SUBSCRIPTION_LABEL[billing.data.subscription]}
                    />
                  ) : (
                    "No subscription yet"
                  ),
                },
                ...(billing.data.trialEndsAt && billing.data.subscription === "trialing"
                  ? [{ label: "Trial ends", value: day(billing.data.trialEndsAt) }]
                  : billing.data.currentPeriodEnd && billing.data.subscription === "active"
                    ? [{ label: "Renews", value: day(billing.data.currentPeriodEnd) }]
                    : []),
                {
                  label: "Boxes",
                  value: `${billing.data.boxesUsed} of ${billing.data.boxQuota}`,
                },
              ]}
            />
          </CardContent>
          <CardFooter>
            {needsCheckout(billing.data) ? (
              <Button disabled={checkout.isPending} onClick={() => checkout.mutate({})}>
                {checkout.isPending ? <Spinner /> : <CreditCardIcon />}
                {checkoutLabel(billing.data)}
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={portal.isPending}
                onClick={() => portal.mutate({})}
              >
                {portal.isPending ? <Spinner /> : <CreditCardIcon />}
                Manage billing
              </Button>
            )}
          </CardFooter>
        </Card>
      )}
    </>
  )
}
