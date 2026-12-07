import { useMutation } from "@tanstack/react-query"
import type { BillingStatus } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { errorMessage, go, orpc } from "./orpc"

const leave = {
  onSuccess: ({ url }: { url: string }) => go(url),
  onError: (err: unknown) => toast.error(errorMessage(err)),
}

/** Stripe Checkout: starts the trial (or a new subscription after cancelling). */
export const useCheckout = () => useMutation(orpc.billing.checkout.mutationOptions(leave))

/** Stripe Customer Portal: card, invoices, cancel. */
export const usePortal = () => useMutation(orpc.billing.portal.mutationOptions(leave))

/** Checkout when there is nothing to manage yet, the Portal otherwise. */
export const needsCheckout = (s: BillingStatus) =>
  s.subscription === null || s.subscription === "canceled"

export const SUBSCRIPTION_LABEL: Record<NonNullable<BillingStatus["subscription"]>, string> = {
  trialing: "Trial",
  active: "Active",
  past_due: "Payment failed",
  suspended: "Suspended",
  canceled: "Canceled",
}
