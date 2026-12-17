"use client"

import { useQuery } from "@tanstack/react-query"
import type { Box, Me } from "@workspace/cloud-contract"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { Plus } from "lucide-react"
import Link from "next/link"
import { PageError, PageLoading } from "@/components/loading"
import { PanelShell } from "@/components/panel-shell"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"

import { useMe } from "@/lib/session"
import { BoxCard } from "./box-card"

/** Same as MAX_BOXES in @workspace/cloud-contract (lib/plans.ts explains why it is copied). */
const MAX_BOXES = 3

const MOVING = ["requested", "provisioning", "booting", "converging", "destroying"]

export function BoxesView() {
  return (
    <PanelShell
      crumb="Boxes"
      title="Your boxes"
      description="One box during the trial, up to three after."
      action={<NewBoxAction />}
    >
      {(me) => <Boxes me={me} />}
    </PanelShell>
  )
}

const useBoxes = () =>
  useQuery({
    ...orpc.boxes.list.queryOptions(),
    refetchInterval: (q) => (q.state.data?.some(inFlight) ? 3_000 : 30_000),
  })

/** Why another box cannot be added right now, or null. */
function blockedReason(me: Me | undefined, boxes: Box[] | undefined) {
  if (!me || !boxes) return null
  const live = boxes.filter((b) => b.desiredState !== "deleted" && b.state !== "deleted")
  if (me.billing.status === "trialing" && live.length > 0) return "Available after the trial."
  if (live.length >= MAX_BOXES) return `You can have up to ${MAX_BOXES} boxes.`
  return null
}

/** "New box" in the heading; disabled with its reason while another box is not possible. */
function NewBoxAction() {
  const me = useMe()
  const boxes = useBoxes()
  const reason = blockedReason(me.data, boxes.data)
  if (reason)
    return (
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <ShimmerButton tone="ghost" disabled aria-describedby="new-box-reason">
          New box
        </ShimmerButton>
        <span id="new-box-reason" className="text-[12.5px] text-ink-faint">
          {reason}
        </span>
      </div>
    )
  return (
    <ShimmerButton tone="ghost" asChild>
      <Link href="/new">New box</Link>
    </ShimmerButton>
  )
}

function Boxes({ me }: { me: Me }) {
  const boxes = useBoxes()
  const reason = blockedReason(me, boxes.data)

  return (
    <>
      {boxes.isPending ? (
        <PageLoading label="Loading your boxes" />
      ) : boxes.isError ? (
        <PageError message={errorMessage(boxes.error)} onRetry={() => boxes.refetch()} />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-[18px] lg:grid-cols-[minmax(0,1fr)_300px]">
          {boxes.data.length === 0 ? (
            <EmptyState />
          ) : (
            <ul className="flex flex-col gap-[18px]">
              {boxes.data.map((b) => (
                <li key={b.id}>
                  <BoxCard box={b} billing={me.billing} />
                </li>
              ))}
            </ul>
          )}
          <AnotherBox reason={reason} />
        </div>
      )}
    </>
  )
}

/** Building, deleting, or a start or stop that has not landed yet: poll faster. */
const inFlight = (b: Box) =>
  MOVING.includes(b.state) ||
  (b.state === "ready" && b.desiredState === "stopped") ||
  (b.state === "stopped" && b.desiredState === "running")

function EmptyState() {
  return (
    <div className="flex flex-col items-start gap-4 rounded-3xl border border-hairline bg-surface-raised p-8">
      <h2 className="font-[650] text-xl tracking-[-0.02em]">No box yet</h2>
      <p className="max-w-md text-ink-muted text-sm">
        Configure your first box. The 7 day trial starts at checkout and nothing is charged today.
      </p>
      <ShimmerButton asChild size="lg" arrow>
        <Link href="/new">Configure your box</Link>
      </ShimmerButton>
    </div>
  )
}

function AnotherBox({ reason }: { reason: string | null }) {
  const disabled = reason !== null
  const body = (
    <>
      <span className="inline-flex size-10 items-center justify-center rounded-xl border border-hairline-strong text-ink-muted">
        <Plus aria-hidden className="size-[18px]" />
      </span>
      <span className="font-[550] text-ink">Another box</span>
      <span className="max-w-[220px] text-[12.5px] leading-normal">
        One per project or client keeps agents, accounts and secrets apart.
        {reason ? ` ${reason}` : ""}
      </span>
    </>
  )
  const cls =
    "flex min-h-[220px] flex-col items-center justify-center gap-2 rounded-3xl border border-hairline-strong border-dashed p-6 text-center text-[13.5px] text-ink-muted"
  if (disabled) return <div className={cls}>{body}</div>
  return (
    <Link href="/new" className={`${cls} transition-colors hover:border-brand hover:text-ink`}>
      {body}
    </Link>
  )
}
