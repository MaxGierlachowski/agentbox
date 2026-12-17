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
import { BoxCard } from "./box-card"

const MOVING = ["requested", "provisioning", "booting", "converging", "destroying"]

export function BoxesView() {
  return (
    <PanelShell
      crumb="Boxes"
      title="Your boxes"
      description="One box during the trial, up to three after."
      action={
        <ShimmerButton tone="ghost" asChild>
          <Link href="/new">New box</Link>
        </ShimmerButton>
      }
    >
      {(me) => <Boxes me={me} />}
    </PanelShell>
  )
}

function Boxes({ me }: { me: Me }) {
  const boxes = useQuery({
    ...orpc.boxes.list.queryOptions(),
    refetchInterval: (q) => (q.state.data?.some(inFlight) ? 3_000 : 30_000),
  })
  const trial = me.billing.status === "trialing"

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
          <AnotherBox disabled={trial} />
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

function AnotherBox({ disabled }: { disabled: boolean }) {
  const body = (
    <>
      <span className="inline-flex size-10 items-center justify-center rounded-xl border border-hairline-strong text-ink-muted">
        <Plus aria-hidden className="size-[18px]" />
      </span>
      <span className="font-[550] text-ink">Another box</span>
      <span className="max-w-[220px] text-[12.5px] leading-normal">
        One per project or client keeps agents, accounts and secrets apart.
        {disabled ? " Available after the trial." : ""}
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
