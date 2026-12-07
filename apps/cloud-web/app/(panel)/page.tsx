"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { BillingStatus } from "@workspace/cloud-contract"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { PageHeader } from "@workspace/ui/composites/page-header"
import { BoxIcon, GiftIcon, PlusIcon } from "lucide-react"
import { parseAsString, useQueryState } from "nuqs"
import { Suspense, useEffect, useState } from "react"
import { BoxCard } from "../../components/box-card"
import { CreateBoxDialog } from "../../components/create-box-dialog"
import { checkoutLabel, useCheckout } from "../../lib/billing"
import { phaseOf } from "../../lib/boxes"
import { errorMessage, orpc } from "../../lib/orpc"

/** While a box changes state the list refreshes every few seconds. */
const POLL_MS = 2_000

function Boxes() {
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const boxes = useQuery(
    orpc.boxes.list.queryOptions({
      refetchInterval: (q) => (q.state.data?.some((b) => !phaseOf(b).settled) ? POLL_MS : false),
    }),
  )
  const billing = useQuery(orpc.billing.status.queryOptions())
  const b = billing.data
  const atQuota = b ? b.boxesUsed >= b.boxQuota : false
  const canCreate = !!b?.canRunBoxes && !atQuota

  // Stripe Checkout returns here with ?checkout=success.
  const [checkout, setCheckout] = useQueryState("checkout", parseAsString)
  useEffect(() => {
    if (checkout !== "success") return
    toast.success("You are subscribed. Create your first box.")
    void queryClient.invalidateQueries({ queryKey: orpc.billing.key() })
    void setCheckout(null)
  }, [checkout, setCheckout, queryClient])

  return (
    <>
      <PageHeader
        title="Your boxes"
        description="Each box is a server of its own. Open one to set it up or use it."
        actions={
          <Button onClick={() => setCreating(true)} disabled={!canCreate}>
            <PlusIcon />
            New box
          </Button>
        }
      />
      {b?.subscription === null ? <SubscribeCallout status={b} /> : null}
      {boxes.isPending ? (
        <Skeleton className="h-32" />
      ) : boxes.isError ? (
        <ErrorState
          title="Could not load your boxes"
          message={errorMessage(boxes.error)}
          onRetry={() => void boxes.refetch()}
          retrying={boxes.isFetching}
        />
      ) : boxes.data.length ? (
        <div className="grid gap-4">
          {boxes.data.map((box) => (
            <BoxCard key={box.id} box={box} />
          ))}
          {b?.canRunBoxes && atQuota ? (
            <p className="text-muted-foreground text-sm">
              You have {b.boxQuota} of {b.boxQuota} {b.boxQuota === 1 ? "box" : "boxes"}
              {b.subscription === "trialing" ? " during the trial" : ""}.
            </p>
          ) : null}
        </div>
      ) : (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BoxIcon />
            </EmptyMedia>
            <EmptyTitle>No boxes yet</EmptyTitle>
            <EmptyDescription>
              Create a box and open it in about two minutes. Its setup walks you through connecting
              your AI account.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={() => setCreating(true)} disabled={!canCreate}>
              Create your first box
            </Button>
          </EmptyContent>
        </Empty>
      )}
      <CreateBoxDialog open={creating} onOpenChange={setCreating} />
    </>
  )
}

function SubscribeCallout({ status }: { status: BillingStatus }) {
  const checkout = useCheckout()
  return (
    <Alert data-testid="trial-callout">
      <GiftIcon />
      <AlertTitle>
        {status.trialAvailable ? "Start your free week" : "Subscribe to create boxes"}
      </AlertTitle>
      <AlertDescription>
        {status.trialAvailable
          ? "Try a box free for 7 days. Card required, cancel any time before the trial ends."
          : "Billed per box and month through Stripe. Cancel any time."}
      </AlertDescription>
      <AlertAction>
        <Button size="sm" disabled={checkout.isPending} onClick={() => checkout.mutate({})}>
          {checkout.isPending ? <Spinner /> : null}
          {checkoutLabel(status)}
        </Button>
      </AlertAction>
    </Alert>
  )
}

export default function BoxesPage() {
  return (
    <Suspense fallback={<Skeleton className="h-32" />}>
      <Boxes />
    </Suspense>
  )
}
