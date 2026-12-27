"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box, BoxPage, BoxSubscription } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import type { SignalTone } from "@workspace/ui/composites/stage/signal-pill"
import { useEffect } from "react"
import { errorMessage } from "./errors"
import { eur, longDate, plural, shortDate } from "./format"
import { client, orpc } from "./orpc"
import { MAX_BOXES, SIZES } from "./plans"

export const isPaid = (sub: BoxSubscription) =>
  ["trialing", "active", "past_due"].includes(sub.status)

/** The payment is stuck: the card has to change in Stripe's portal, a new checkout would not help. */
export const needsCard = (sub: BoxSubscription) => ["past_due", "unpaid"].includes(sub.status)

/** The subscription runs and nobody canceled it yet. */
export const canCancel = (sub: BoxSubscription) => isPaid(sub) && !sub.cancelAtPeriodEnd

/** Canceled, but it still runs: the owner can change their mind. */
export const canKeep = (sub: BoxSubscription) => isPaid(sub) && sub.cancelAtPeriodEnd

export const isDeleting = (box: Box) =>
  box.desiredState === "deleted" || ["destroying", "deleted"].includes(box.state)

/** Powering on again. The same states as a build, but the box was ready before. */
export const isRestarting = (box: Box) =>
  (["stopped", "suspended"].includes(box.state) &&
    box.desiredState === "running" &&
    isPaid(box.subscription) &&
    !isOverdue(box.subscription)) ||
  (["booting", "converging"].includes(box.state) && box.readyAt !== null)

export const isBuilding = (box: Box) =>
  ["provisioning", "booting", "converging"].includes(box.state) && !isRestarting(box)

const isStopping = (box: Box) => box.state === "ready" && box.desiredState === "stopped"

/** past_due for so long that the box is off. */
const isOverdue = (sub: BoxSubscription) =>
  sub.powerOffAt !== null && new Date(sub.powerOffAt).getTime() <= Date.now()

/** Something is about to change on its own: poll faster. */
const isMoving = (box: Box) =>
  isDeleting(box) ||
  isBuilding(box) ||
  isRestarting(box) ||
  isStopping(box) ||
  box.state === "requested" ||
  (box.state === "ready" && (!box.openable || box.error !== null))

export function boxStatus(box: Box): { label: string; tone: SignalTone } {
  if (isDeleting(box)) return { label: "Deleting", tone: "muted" }
  if (isStopping(box)) return { label: "Stopping", tone: "muted" }
  if (isRestarting(box)) return { label: "Starting", tone: "brand" }
  switch (box.state) {
    case "ready":
      return box.silent
        ? { label: "Not answering", tone: "caution" }
        : { label: "Running", tone: "live" }
    case "requested":
      return isPaid(box.subscription)
        ? { label: "Queued", tone: "brand" }
        : { label: "Not started", tone: "muted" }
    case "stopped":
      return { label: "Stopped", tone: "muted" }
    case "suspended":
      return { label: "Powered off", tone: "caution" }
    case "failed":
      return { label: "Failed", tone: "danger" }
    default:
      return { label: "Building", tone: "brand" }
  }
}

const afterEnd = "The box is powered off then. Its files are deleted 30 days later."

/** What the subscription of a box means for its owner. */
export function subscriptionInfo({ subscription: sub, size }: Pick<Box, "subscription" | "size">): {
  label: string
  tone: SignalTone
  text: string
} {
  const price = eur(SIZES[size].priceEur)
  const deleted = sub.deletesAt
    ? `The box and its disk are deleted on ${longDate(sub.deletesAt)}`
    : "The box and its disk are deleted after 30 days"
  switch (sub.status) {
    case "trialing":
      return {
        label: "Trial",
        tone: "brand",
        text: !sub.trialEndsAt
          ? "Your trial is running."
          : sub.cancelAtPeriodEnd
            ? `Canceled. The trial ends on ${longDate(sub.trialEndsAt)} and you are not charged. ${afterEnd}`
            : `The trial ends on ${longDate(sub.trialEndsAt)}. Then ${price} per month.`,
      }
    case "active":
      return {
        label: sub.cancelAtPeriodEnd ? "Canceled" : "Active",
        tone: sub.cancelAtPeriodEnd ? "caution" : "live",
        text: !sub.currentPeriodEnd
          ? `${price} per month.`
          : sub.cancelAtPeriodEnd
            ? `Canceled. Paid until ${longDate(sub.currentPeriodEnd)}. ${afterEnd}`
            : `Next charge: ${price} on ${longDate(sub.currentPeriodEnd)}.`,
      }
    case "past_due":
      return {
        label: "Payment failed",
        tone: "caution",
        text: isOverdue(sub)
          ? "Your payment failed, so this box is powered off. Update your card to start it again."
          : sub.powerOffAt
            ? `Your last payment failed. Update your card by ${shortDate(sub.powerOffAt)} or this box is powered off.`
            : "Your last payment failed. Update your card so this box keeps running.",
      }
    case "unpaid":
      return {
        label: "Payment failed",
        tone: "caution",
        text: `Your payment failed, so this box is powered off. ${deleted} unless you update your card.`,
      }
    case "canceled":
      return {
        label: "Ended",
        tone: "caution",
        text: `The subscription ended, so this box is powered off. ${deleted} unless you reactivate it.`,
      }
    default:
      return { label: "Not started", tone: "muted", text: "Checkout is not finished yet." }
  }
}

export const useBoxes = (enabled = true) =>
  useQuery({
    ...orpc.boxes.list.queryOptions(),
    enabled,
    refetchInterval: (q) => (q.state.data?.some(isMoving) ? 3_000 : 30_000),
  })

/** A box that was named but not paid. The server keeps one of these. */
export const openOrder = (boxes: Box[]) =>
  boxes.find((b) => !isDeleting(b) && b.state === "requested" && !isPaid(b.subscription))

/** Why another box cannot be ordered right now, or null. */
export function blockedReason(boxes: Box[]) {
  const live = boxes.filter((b) => !isDeleting(b))
  const open = openOrder(live)
  if (open) return `Finish the checkout of ${open.name} first.`
  const trial = live.find((b) => b.subscription.status === "trialing")?.subscription
  if (trial)
    return trial.trialEndsAt
      ? `Available after the trial, from ${shortDate(trial.trialEndsAt)}.`
      : "Available after the trial."
  if (live.length >= MAX_BOXES) return `You can have up to ${MAX_BOXES} boxes.`
  return null
}

/** How long a build still takes, for example "About 4 minutes left". */
export const timeLeft = (seconds: number) =>
  seconds < 60 ? "Less than a minute left" : `About ${plural(minutes(seconds), "minute")} left`

export const minutes = (seconds: number) => Math.ceil(seconds / 60)

/** The build of a box. Polls while it runs, also in a background tab (title, notification). */
export const useBuild = (id: string | null, enabled = true) =>
  useQuery({
    ...orpc.boxes.progress.queryOptions({ input: { id: id ?? "" } }),
    enabled: enabled && Boolean(id),
    refetchInterval: (q) => {
      const box = q.state.data?.box
      if (box?.state === "failed" || (box?.state === "ready" && box.openable)) return false
      return box?.state === "ready" ? 5_000 : 2_000
    },
    refetchIntervalInBackground: true,
  })

/**
 * For buttons that lead to another site and keep loading until it shows. Going back brings this
 * page up exactly as it was left, so the button has to be told that the person is here again.
 */
export function useResetOnReturn<T extends { reset: () => void }>(mutation: T) {
  const { reset } = mutation
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => e.persisted && reset()
    window.addEventListener("pageshow", onShow)
    return () => window.removeEventListener("pageshow", onShow)
  }, [reset])
  return mutation
}

/** Opens the box: its setup until that is done, the box itself after that. */
export const useOpenBox = (id: string) =>
  useResetOnReturn(
    useMutation({
      mutationFn: (page?: BoxPage) => client.boxes.openUrl({ id, page }),
      onSuccess: ({ url }) => window.location.assign(url),
      onError: (err) => toast.error(errorMessage(err)),
    }),
  )

/** The introduction to Ace, if this browser has not seen it, then the setup in the box. */
export const meetUrl = (id: string) => `/meet?id=${encodeURIComponent(id)}`

type PortalTask = { boxId?: string; flow?: "cancel" | "payment_method" }

/** Stripe's customer portal: invoices and card, or directly one task. */
export const usePortal = () =>
  useResetOnReturn(
    useMutation({
      mutationFn: (task: PortalTask) => client.billing.portal(task),
      onSuccess: ({ url }) => window.location.assign(url),
      onError: (err) => toast.error(errorMessage(err)),
    }),
  )

/** Takes back the cancellation of a box's subscription. */
export function useKeepSubscription(box: Box) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => client.billing.keep({ boxId: box.id }),
    onSuccess: () => {
      toast.success(`The subscription of ${box.name} continues.`)
      return queryClient.invalidateQueries()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
}

export const useCheckout = (boxId: string) =>
  useResetOnReturn(
    useMutation({
      mutationFn: () => client.billing.checkout({ boxId }),
      onSuccess: ({ url }) => window.location.assign(url),
      onError: (err) => toast.error(errorMessage(err)),
    }),
  )
