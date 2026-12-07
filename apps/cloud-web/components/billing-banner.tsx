"use client"

import { useQuery } from "@tanstack/react-query"
import type { BillingStatus } from "@workspace/cloud-contract"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { CircleAlertIcon } from "lucide-react"
import { checkoutLabel, day, useCheckout, usePortal } from "../lib/billing"
import { orpc } from "../lib/orpc"

function copyFor(s: BillingStatus) {
  const deleted = s.deletesAt
    ? `Their disks are deleted on ${day(s.deletesAt)}.`
    : "Their disks are kept for 30 days."
  switch (s.subscription) {
    case "past_due":
      return {
        title: "Your last payment failed",
        text: `Update your payment method${s.suspendsAt ? ` by ${day(s.suspendsAt)}` : " within 7 days"}, or your boxes will be stopped.`,
        action: "Update payment",
      }
    case "suspended":
      return {
        title: "Your boxes are stopped",
        text: `Payment failed, so we powered your boxes off. ${deleted} Update your payment method to start them again.`,
        action: "Update payment",
      }
    case "canceled":
      return {
        title: "Your subscription has ended",
        text: `Your boxes are stopped. ${deleted} Subscribe again to keep them.`,
        action: checkoutLabel(s),
      }
    default:
      return null
  }
}

/** Shown above every panel page while billing needs the customer's attention. */
export function BillingBanner() {
  const billing = useQuery(orpc.billing.status.queryOptions())
  const checkout = useCheckout()
  const portal = usePortal()
  const copy = billing.data ? copyFor(billing.data) : null
  if (!copy) return null
  const action = billing.data?.subscription === "canceled" ? checkout : portal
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
