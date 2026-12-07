"use client"

import { useQuery } from "@tanstack/react-query"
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
import { Spinner } from "@workspace/ui/components/spinner"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { PageHeader } from "@workspace/ui/composites/page-header"
import { BoxIcon, GiftIcon, PlusIcon } from "lucide-react"
import { useState } from "react"
import { BoxCard } from "../../components/box-card"
import { CreateBoxDialog } from "../../components/create-box-dialog"
import { useCheckout } from "../../lib/billing"
import { phaseOf } from "../../lib/boxes"
import { errorMessage, orpc } from "../../lib/orpc"

/** While a box changes state the list refreshes every few seconds. */
const POLL_MS = 2_000

export default function BoxesPage() {
  const [creating, setCreating] = useState(false)
  const boxes = useQuery(
    orpc.boxes.list.queryOptions({
      refetchInterval: (q) => (q.state.data?.some((b) => !phaseOf(b).settled) ? POLL_MS : false),
    }),
  )
  const billing = useQuery(orpc.billing.status.queryOptions())
  const atQuota = billing.data ? billing.data.boxesUsed >= billing.data.boxQuota : false

  return (
    <>
      <PageHeader
        title="Your boxes"
        description="Each box is a server of its own. Open one to set it up or use it."
        actions={
          <Button onClick={() => setCreating(true)} disabled={atQuota}>
            <PlusIcon />
            New box
          </Button>
        }
      />
      {billing.data?.subscription === null ? <TrialCallout /> : null}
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
          {boxes.data.map((b) => (
            <BoxCard key={b.id} box={b} />
          ))}
          {atQuota && billing.data ? (
            <p className="text-muted-foreground text-sm">
              You have {billing.data.boxQuota} of {billing.data.boxQuota} boxes
              {billing.data.subscription === "trialing" ? " during the trial" : ""}.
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
            <Button variant="outline" onClick={() => setCreating(true)}>
              Create your first box
            </Button>
          </EmptyContent>
        </Empty>
      )}
      <CreateBoxDialog open={creating} onOpenChange={setCreating} />
    </>
  )
}

function TrialCallout() {
  const checkout = useCheckout()
  return (
    <Alert data-testid="trial-callout">
      <GiftIcon />
      <AlertTitle>Start your free week</AlertTitle>
      <AlertDescription>
        Try a box free for 7 days. Card required, cancel any time before the trial ends.
      </AlertDescription>
      <AlertAction>
        <Button size="sm" disabled={checkout.isPending} onClick={() => checkout.mutate({})}>
          {checkout.isPending ? <Spinner /> : null}
          Start trial
        </Button>
      </AlertAction>
    </Alert>
  )
}
