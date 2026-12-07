"use client"

import { useQuery } from "@tanstack/react-query"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { CircleAlertIcon } from "lucide-react"
import { useCheckout, usePortal } from "../lib/billing"
import { orpc } from "../lib/orpc"

const COPY = {
  past_due: {
    title: "Your last payment failed",
    text: "Update your payment method within 7 days, or your boxes will be stopped.",
    action: "Update payment",
  },
  suspended: {
    title: "Your boxes are stopped",
    text: "Payment failed, so we powered your boxes off. Their disks are kept for 30 days. Update your payment method to start them again.",
    action: "Update payment",
  },
  canceled: {
    title: "Your subscription has ended",
    text: "Your boxes are stopped and their disks are deleted 30 days after the end. Subscribe again to keep them.",
    action: "Subscribe",
  },
} as const

/** Shown above every panel page while billing needs the customer's attention. */
export function BillingBanner() {
  const billing = useQuery(orpc.billing.status.queryOptions())
  const checkout = useCheckout()
  const portal = usePortal()
  const status = billing.data?.subscription
  if (status !== "past_due" && status !== "suspended" && status !== "canceled") return null
  const copy = COPY[status]
  const action = status === "canceled" ? checkout : portal
  return (
    <Alert variant="destructive" data-testid="billing-banner">
      <CircleAlertIcon />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.text}</AlertDescription>
      <AlertAction>
        <Button
          size="sm"
          variant="outline"
          disabled={action.isPending}
          onClick={() => action.mutate({})}
        >
          {action.isPending ? <Spinner /> : null}
          {copy.action}
        </Button>
      </AlertAction>
    </Alert>
  )
}
