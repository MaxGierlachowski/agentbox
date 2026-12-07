import { useMutation } from "@tanstack/react-query"
import type { BillingStatus } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { format } from "date-fns"
import { errorMessage, go, orpc } from "./orpc"

const leave = {
  onSuccess: ({ url }: { url: string }) => go(url),
  onError: (err: unknown) => toast.error(errorMessage(err)),
}

/** Stripe Checkout: starts the trial (or a subscription without one). */
export const useCheckout = () => useMutation(orpc.billing.checkout.mutationOptions(leave))

/** Stripe Customer Portal: card, invoices, cancel. */
export const usePortal = () => useMutation(orpc.billing.portal.mutationOptions(leave))

/** Checkout when there is no subscription to manage, the Portal otherwise. */
export const needsCheckout = (s: BillingStatus) =>
  s.subscription === null || s.subscription === "canceled"

export const checkoutLabel = (s: BillingStatus) =>
  s.trialAvailable ? "Start 7-day trial" : "Subscribe"

export const SUBSCRIPTION_LABEL: Record<NonNullable<BillingStatus["subscription"]>, string> = {
  trialing: "Trial",
  active: "Active",
  past_due: "Payment failed",
  suspended: "Suspended",
  canceled: "Canceled",
}

export const day = (iso: string) => format(new Date(iso), "d MMMM yyyy")
