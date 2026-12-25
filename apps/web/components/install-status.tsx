"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { CatalogKind, Selection, ToolkitState } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { usePendingToolkit } from "@/app/onboarding/use-pending-toolkit"
import { CancelButton } from "@/components/run-log"
import { StepList, type StepState } from "@/components/step-list"
import { selectionIds, useCatalogHits } from "@/lib/catalog"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"

const tools = (n: number) => `${n} tool${n === 1 ? "" : "s"}`

/**
 * The background install of the picked tools as one quiet line. Starts what nobody has started yet,
 * follows a run that is already going, and offers a retry for what failed. Details lists every tool.
 */
export function InstallStatus({
  selection,
  lastRunId,
  onRun,
  onConnect,
}: {
  selection: Selection
  lastRunId: string | null
  onRun: (runId: string) => void
  onConnect: () => void
}) {
  const queryClient = useQueryClient()
  const { toolkit, installed, wanted, issues, todo } = usePendingToolkit(selection)
  const [details, setDetails] = useState(false)
  const apply = useMutation(
    orpc.toolkit.apply.mutationOptions({
      onSuccess: (r) => {
        onRun(r.id)
        return queryClient.invalidateQueries({ queryKey: orpc.toolkit.key() })
      },
      onError: (e) => toast.error("Could not start the install", { description: errorMessage(e) }),
    }),
  )
  const install = (add: string[]) => apply.mutate({ add, remove: [] })
  const last = useQuery({
    ...orpc.runs.get.queryOptions({ input: { id: lastRunId ?? "" } }),
    enabled: lastRunId !== null,
    retry: false,
  })

  // Starts missing tools once per visit, unless the owner stopped the install.
  const started = useRef(false)
  const run = toolkit.data?.run ?? null
  const settled = toolkit.isSuccess && !toolkit.isFetching && !(lastRunId && last.isPending)
  const canStart = settled && !run && todo.length > 0 && last.data?.status !== "cancelled"
  const autoStart = useEffectEvent(() => {
    started.current = true
    install(todo)
  })
  useEffect(() => {
    if (canStart && !started.current) autoStart()
  }, [canStart])

  if (!toolkit.data) return null
  const mine = issues.filter((i) => wanted.includes(i.id))
  const failed = mine.filter((i) => i.state === "failed")
  const waiting = mine.filter((i) => i.state === "waiting")
  const have = wanted.filter((id) => installed.has(id)).length
  const missing = [...failed.map((i) => i.id), ...todo]
  const busy = apply.isPending || run !== null

  let line = `${tools(have)} installed.`
  if (run && run.total > 0 && run.done === run.total)
    line = "Almost done, Ace is loading your new tools"
  else if (run) line = `Installing your tools, ${have} of ${wanted.length} ready`
  else if (apply.isPending) line = "Installing your tools"
  else if (failed.length)
    line = `${have} of ${wanted.length} tools installed. Not installed: ${failed.map((i) => i.name).join(", ")}.`
  else if (todo.length) line = `${tools(todo.length)} not installed yet.`
  else if (!wanted.length) line = "No extra tools picked. You can add some later in Settings."

  return (
    <div className="w-full space-y-3 text-ob-ink-muted text-sm" data-testid="install-status">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex items-center gap-2" aria-live="polite">
          {busy ? (
            <Spinner className="size-4 shrink-0" />
          ) : missing.length ? (
            <CircleAlertIcon className="size-4 shrink-0 text-ob-caution" aria-hidden />
          ) : wanted.length ? (
            <CircleCheckIcon className="size-4 shrink-0 text-ob-live" aria-hidden />
          ) : null}
          {line}
        </p>
        {!busy && missing.length ? (
          <LineButton onClick={() => install(missing)}>
            {failed.length ? "Try again" : "Install"}
          </LineButton>
        ) : null}
        {wanted.length ? (
          <LineButton expanded={details} onClick={() => setDetails((d) => !d)}>
            {details ? "Hide details" : "Details"}
          </LineButton>
        ) : null}
      </div>
      {!busy && waiting.length ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {waiting.map((i) => i.name).join(", ")} {waiting.length === 1 ? "waits" : "wait"} for a
          sign in or key.
          <LineButton onClick={onConnect}>Connect</LineButton>
        </p>
      ) : null}
      {details && wanted.length ? <ToolList wanted={wanted} toolkit={toolkit.data} /> : null}
    </div>
  )
}

const WORDS: Record<StepState, string> = {
  done: "Ready",
  running: "Installing",
  next: "Up next",
  waiting: "Needs a sign in or key",
  failed: "Could not be installed",
}
/** The summaries in the catalog are written for developers and for Ace. */
const KINDS: Record<CatalogKind, string> = {
  skill: "New skill for Ace",
  mcp: "Connection to a service",
  cli: "Helper in the background",
}
/** What needs attention or happens right now comes first. */
const ORDER: StepState[] = ["failed", "waiting", "running", "next", "done"]

function ToolList({ wanted, toolkit }: { wanted: string[]; toolkit: ToolkitState }) {
  const hits = useCatalogHits(wanted, [])
  const installed = new Set(selectionIds(toolkit.installed))
  const stateOf = (id: string): StepState => {
    const name = hits.get(id)?.name
    if (name && toolkit.run?.current === name) return "running"
    if (installed.has(id)) return "done"
    return toolkit.issues.find((i) => i.id === id)?.state ?? "next"
  }
  const items = wanted
    .map((id) => {
      const hit = hits.get(id)
      return { id, name: hit?.name ?? "Loading", note: hit && KINDS[hit.kind], state: stateOf(id) }
    })
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))
  return (
    <div className="space-y-2">
      <StepList label="Your tools" items={items} words={WORDS} />
      {toolkit.run ? <CancelButton runId={toolkit.run.id} status="running" /> : null}
    </div>
  )
}

function LineButton({
  children,
  onClick,
  expanded,
}: {
  children: string
  onClick: () => void
  expanded?: boolean
}) {
  return (
    <Button
      variant="link"
      size="sm"
      className="h-8 p-0 text-ob-brand-ink"
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}
