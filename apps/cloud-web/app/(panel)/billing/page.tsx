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
import { format } from "date-fns"
import { CreditCardIcon } from "lucide-react"
import { needsCheckout, SUBSCRIPTION_LABEL, useCheckout, usePortal } from "../../../lib/billing"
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
              {billing.data.subscription === null
                ? "7 days free, then billed per box and month. Card required, cancel any time before the trial ends."
                : "Billed per box and month. Change your card, see invoices or cancel in the Stripe portal."}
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
                  ? [
                      {
                        label: "Trial ends",
                        value: format(new Date(billing.data.trialEndsAt), "d MMMM yyyy"),
                      },
                    ]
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
                {billing.data.subscription === null ? "Start 7-day trial" : "Subscribe"}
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
