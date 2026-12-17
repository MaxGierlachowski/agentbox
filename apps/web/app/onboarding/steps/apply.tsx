"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import type { RunStatus } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Label } from "@workspace/ui/components/label"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { Textarea } from "@workspace/ui/components/textarea"
import { ConfirmDialog } from "@workspace/ui/composites/confirm-dialog"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { OrbitHero } from "@workspace/ui/composites/onboarding/orbit-hero"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import { ArrowRightIcon, RotateCwIcon, SmartphoneIcon } from "lucide-react"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { PairPanel } from "@/components/pair-device"
import { InlineRunLog } from "@/components/run-log"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"
import { items, usePendingToolkit } from "../use-pending-toolkit"

const short = (id: string) => id.replace(/^(skill|mcp|cli)\./, "")

export function ApplyStep() {
  const w = useWizard()
  const { toolkit, installed, wanted, todo } = usePendingToolkit(w.state.selection)
  const profiles = useQuery(orpc.profiles.list.queryOptions())
  const repos = useQuery(orpc.repos.local.queryOptions())
  // Stored server side, so a reload reattaches to the live (or finished) log.
  const [runId, setRunId] = useState<string | null>(w.state.applyRunId)
  const stored = useQuery({
    ...orpc.runs.get.queryOptions({ input: { id: runId ?? "" } }),
    enabled: runId !== null,
    retry: false,
  })
  // A stored run that is gone (pruned, box reset) is forgotten.
  const liveRunId = runId !== null && !stored.isError ? runId : null
  const [result, setResult] = useState<RunStatus | null>(null)
  const [task, setTask] = useState(w.state.firstTask)
  const [pairing, setPairing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const apply = useMutation(
    orpc.toolkit.apply.mutationOptions({
      onSuccess: (r) => {
        setRunId(r.id)
        setResult(null)
        void w.save({ applyRunId: r.id }).catch(() => {})
      },
      onError: (e) => toast.error("Could not start the install", { description: errorMessage(e) }),
    }),
  )

  const alternatives = [w.state.firstTask, ...w.state.firstTaskAlternatives].filter(
    (t, i, all) => t && all.indexOf(t) === i,
  )
  const running = apply.isPending || (liveRunId !== null && result === null)
  const failed = result === "failed" || result === "cancelled"
  const install = () => apply.mutate({ add: todo, remove: [] })

  // Entering the step starts the install once, unless a run is already there to reattach to.
  const autoStarted = useRef(false)
  const reattaching = runId !== null && stored.isPending
  const canAutoStart =
    toolkit.isSuccess && todo.length > 0 && liveRunId === null && !reattaching && !apply.isPending
  const autoStart = useEffectEvent(() => {
    autoStarted.current = true
    install()
  })
  useEffect(() => {
    if (canAutoStart && !autoStarted.current) autoStart()
  }, [canAutoStart])

  async function openHermes() {
    await w.save({
      firstTask: task.trim(),
      completed: w.state.completed.includes("apply")
        ? w.state.completed
        : [...w.state.completed, "apply"],
    })
    await w.openHermes()
  }

  const unfinished = running || failed || todo.length > 0
  const them = todo.length === 1 ? "it" : "them"
  const missing = `${items(todo.length)} ${todo.length === 1 ? "is" : "are"} not installed`
  const confirmText = running
    ? "The install is still running. It finishes in the background, and Hermes restarts once when it is done."
    : failed
      ? `The install ${result === "cancelled" ? "was cancelled" : "failed"}: ${missing}. Hermes works without ${them}; retry here or add ${them} later under Toolkit.`
      : `${missing} yet. Hermes works without ${them}; add ${them} later under Toolkit.`

  const hint = running
    ? "Installing… you can open Agentbox UI any time; the install keeps running."
    : failed
      ? "The install did not finish. Retry, or open Agentbox UI without the missing items."
      : result === "succeeded"
        ? todo.length
          ? `Installed. ${todo.length} item${todo.length === 1 ? " waits" : "s wait"} for a sign-in or key; add ${todo.length === 1 ? "it" : "them"} again under Toolkit once connected.`
          : "Everything is installed."
        : undefined
  const onContinue = () => (unfinished ? setConfirming(true) : openHermes())

  const installArea = (
    <>
      {liveRunId ? (
        <InlineRunLog
          runId={liveRunId}
          title="Installing your toolkit"
          onFinished={(status) => {
            setResult(status)
            void toolkit.refetch()
          }}
        />
      ) : apply.isPending ? (
        <p className="flex items-center gap-2 text-ob-ink-muted text-sm">
          <Spinner /> Starting the install…
        </p>
      ) : null}
      {!running && toolkit.isSuccess && todo.length > 0 ? (
        <Button
          variant={liveRunId ? "outline" : "default"}
          className="rounded-full"
          onClick={install}
          data-testid="install"
        >
          {liveRunId ? <RotateCwIcon /> : null}
          {liveRunId ? `Retry ${items(todo.length)}` : `Install ${items(todo.length)}`}
        </Button>
      ) : null}
    </>
  )

  const taskField = (
    <div className="space-y-3">
      <Label htmlFor="first-task" className="sr-only">
        First task
      </Label>
      <Textarea
        id="first-task"
        value={task}
        onChange={(e) => setTask(e.target.value)}
        className="min-h-20 border-ob-hairline-strong bg-ob-surface-sunken text-[15px] text-ob-ink leading-relaxed dark:bg-ob-surface-sunken"
      />
      {alternatives.length > 1 ? (
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Suggested first tasks</legend>
          {alternatives.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTask(t)}
              aria-pressed={t === task}
              className={cn(
                "rounded-full border border-ob-hairline-strong px-3 py-1 text-left text-ob-ink-muted text-xs outline-none transition-colors hover:text-ob-ink focus-visible:ring-2 focus-visible:ring-ob-brand",
                t === task && "border-ob-brand/50 bg-ob-brand-soft text-ob-ink",
              )}
            >
              {t}
            </button>
          ))}
        </fieldset>
      ) : null}
    </div>
  )

  const confirm = (
    <ConfirmDialog
      open={confirming}
      onOpenChange={setConfirming}
      title="Open Agentbox UI now?"
      description={confirmText}
      cancelLabel="Stay here"
      confirmLabel="Open Agentbox UI anyway"
      onConfirm={() => void openHermes()}
    />
  )

  // Inside the setup chat: install status and the first task, with the full hand-off one click away.
  if (w.embedded) {
    return (
      <StepLayout
        title="Install and hand off"
        description="One run installs your toolkit and restarts Hermes. Then Agentbox UI opens with your first task ready to send."
        onContinue={onContinue}
        continueLabel="Start it in Agentbox UI"
        hint={hint}
        secondary={
          <Button
            variant="outline"
            className="h-10 rounded-full px-4"
            onClick={() => w.goto("apply")}
          >
            See your box
          </Button>
        }
      >
        <div className="space-y-4">{installArea}</div>
        {taskField}
        {confirm}
      </StepLayout>
    )
  }

  const profileCount = profiles.data?.length ?? 0
  const repoCount = repos.data?.length ?? 0
  const orbit = wanted.slice(0, 9).map((id) => monogram(short(id)))
  const stats = [
    { value: installed.size, label: installed.size === 1 ? "tool installed" : "tools installed" },
    { value: profileCount, label: profileCount === 1 ? "agent profile" : "agent profiles" },
    { value: repoCount, label: repoCount === 1 ? "repo cloned" : "repos cloned" },
  ]

  return (
    <section
      aria-labelledby="handoff-title"
      className="mx-auto flex w-full max-w-[1060px] flex-col items-center px-4 pb-16"
    >
      <OrbitHero items={orbit} className="-mb-4 sm:-mb-6" />
      <h1
        id="handoff-title"
        className="ob-display text-center font-semibold text-[44px] leading-[1.05] sm:text-6xl"
      >
        {running ? "Your box is getting ready." : failed ? "Almost ready." : "Your box is ready."}
      </h1>
      <p className="mt-4 max-w-xl text-balance text-center text-lg text-ob-ink-muted leading-relaxed">
        {running
          ? "Hermes is installing your toolkit. You can give it the first job already; the install keeps running."
          : "Hermes knows your stack, your agents have their tools, and the shared browser is ready. Give it the first job."}
      </p>
      <dl className="mt-7 flex divide-x divide-ob-hairline-strong border-ob-hairline-strong border-x">
        {stats.map((s) => (
          <div key={s.label} className="flex flex-col-reverse items-center px-5 sm:px-8">
            <dt className="text-ob-ink-muted text-xs sm:text-sm">{s.label}</dt>
            <dd className="font-semibold text-2xl text-ob-ink tabular-nums sm:text-[28px]">
              {s.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-8 grid w-full grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[minmax(0,1fr)_340px]">
        <BeamCard className="space-y-4">
          <h2 className="font-medium text-[11px] text-ob-ink-muted uppercase tracking-[0.12em]">
            First task, written by Hermes
          </h2>
          {taskField}
          <p className="text-ob-ink-muted text-xs">
            Agentbox UI opens with this in the composer. Nothing is sent until you press Send.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="min-w-0 flex-1 text-ob-ink-muted text-sm">{hint}</span>
            <ShimmerButton onClick={onContinue} disabled={w.busy} data-testid="continue">
              {w.busy ? <Spinner /> : null}
              Start it in Agentbox UI
              <ArrowRightIcon />
            </ShimmerButton>
          </div>
        </BeamCard>
        <BeamCard beam={false} className="min-w-0 space-y-4">
          <div className="flex items-start gap-3">
            <SmartphoneIcon className="mt-0.5 size-5 shrink-0 text-ob-brand-ink" aria-hidden />
            <div className="space-y-1">
              <h2 className="font-semibold text-ob-ink text-sm">Take it with you</h2>
              <p className="text-ob-ink-muted text-sm leading-relaxed">
                Scan with the Agentbox app. End to end encrypted over iroh, no open ports.
              </p>
            </div>
          </div>
          {pairing ? (
            <PairPanel />
          ) : (
            <Button
              variant="outline"
              className="w-full rounded-full"
              onClick={() => setPairing(true)}
            >
              Show pairing code
            </Button>
          )}
        </BeamCard>
      </div>

      {liveRunId || todo.length ? (
        <div className="mt-4 w-full space-y-3 rounded-[22px] border border-ob-hairline bg-ob-surface-raised p-5">
          {installArea}
        </div>
      ) : null}
      {confirm}
    </section>
  )
}

const monogram = (name: string) => {
  const clean = name.replace(/[^a-z0-9]/gi, "")
  return clean.slice(0, 1).toUpperCase() + clean.slice(1, 2)
}
