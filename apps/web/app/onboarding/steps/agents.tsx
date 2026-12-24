"use client"

import { useQuery } from "@tanstack/react-query"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { useState } from "react"
import { AgentDraftCard, type DraftState, useAcceptAll } from "@/components/agent-drafts"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

export function AgentsStep() {
  const w = useWizard()
  const { roles, about } = w.state
  const drafted = useQuery({
    ...orpc.profiles.draft.queryOptions(),
    // Other answers mean other drafts.
    queryKey: [...orpc.profiles.draft.queryKey(), roles, about],
    staleTime: Number.POSITIVE_INFINITY,
  })
  const profiles = useQuery(orpc.profiles.list.queryOptions())
  const [edited, setDrafts] = useState<DraftState[] | null>(null)
  const existing = new Set(profiles.data?.map((p) => p.slug))
  const drafts =
    edited ??
    drafted.data?.profiles.map((draft) => ({ draft, created: existing.has(draft.slug) })) ??
    []
  const acceptAll = useAcceptAll(drafts, setDrafts)
  const open = drafts.filter((d) => !d.created)

  async function onContinue() {
    if (open.length) {
      const ok = await acceptAll.mutateAsync().then(
        () => true,
        () => false,
      )
      if (!ok) return
    }
    await w.advance()
  }

  return (
    <StepLayout
      title="Extra assistants"
      description="Ace is enough to start. Specialists have their own instructions and a chat of their own. Change or discard the drafts, then create the rest."
      onContinue={onContinue}
      continueLabel={open.length ? `Create ${open.length}` : "Done"}
      continueDisabled={drafted.isPending || open.some((d) => !d.draft.name.trim())}
      pending={acceptAll.isPending}
      hint={drafted.isPending ? "Your AI is writing drafts…" : undefined}
    >
      {drafted.isPending ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-60" />
          <Skeleton className="h-60" />
        </div>
      ) : drafted.isError ? (
        <ErrorState title="Could not write drafts" onRetry={() => void drafted.refetch()} />
      ) : drafts.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {drafts.map((d, i) => (
            <AgentDraftCard
              key={d.draft.slug}
              value={d}
              onChange={(next) => setDrafts(drafts.map((x, j) => (j === i ? next : x)))}
              onRemove={() => setDrafts(drafts.filter((_, j) => j !== i))}
            />
          ))}
        </div>
      ) : (
        <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground text-sm">
          No drafts left. You can get new ones later under Agents.
        </p>
      )}
    </StepLayout>
  )
}
