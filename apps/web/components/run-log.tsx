"use client"

import { useMutation } from "@tanstack/react-query"
import type { RunStatus } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { RunDrawer } from "@workspace/ui/composites/run-drawer"
import { ExternalLinkIcon, SquareIcon } from "lucide-react"
import Link from "next/link"
import { StepList, type StepState } from "@/components/step-list"
import { orpc } from "@/lib/orpc"
import { type RunStreamState, useRunEvents } from "@/lib/use-run-events"

export const runStatus = (s: RunStreamState): RunStatus =>
  s.status === "connecting" ? "pending" : s.status

export function CancelButton({ runId, status }: { runId: string; status: RunStatus }) {
  const cancel = useMutation(orpc.runs.cancel.mutationOptions())
  if (status !== "running" && status !== "pending") return null
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => cancel.mutate({ id: runId })}
      disabled={cancel.isPending}
    >
      <SquareIcon />
      Cancel
    </Button>
  )
}

/** A run's live log in the bottom drawer. Closing the drawer does not stop the run. */
export function RunLogDrawer({
  runId,
  title,
  open,
  onOpenChange,
}: {
  runId: string | null
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const stream = useRunEvents(runId)
  const status = runStatus(stream)
  if (!runId) return null
  return (
    <RunDrawer
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      status={status}
      chunks={stream.chunks}
      streamKey={runId}
      description={stream.error ? `Log stream interrupted: ${stream.error}` : undefined}
      actions={
        <>
          <CancelButton runId={runId} status={status} />
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/runs/?id=${runId}`}>
              Run page
              <ExternalLinkIcon />
            </Link>
          </Button>
        </>
      }
    />
  )
}

const WORDS: Record<StepState, string> = {
  done: "Done",
  running: "In progress",
  next: "Up next",
  waiting: "Waiting",
  failed: "Did not work",
}

/** A run as a plain list of its steps, for people who should not have to read a log. */
export function RunSteps({ runId, label }: { runId: string; label: string }) {
  const { events, error } = useRunEvents(runId)
  const steps = new Map<string, StepState>()
  for (const e of events) {
    if (e.type === "provider.started") steps.set(e.provider, "running")
    if (e.type === "provider.finished")
      steps.set(e.provider, e.outcome === "ok" ? "done" : "failed")
  }
  if (error) return <p className="text-muted-foreground text-sm">Connection lost. Trying again.</p>
  if (!steps.size) return null
  const items = [...steps].map(([name, state]) => ({ id: name, name, state }))
  return <StepList label={label} items={items} words={WORDS} />
}
