"use client"

import { useQuery } from "@tanstack/react-query"
import { Spinner } from "@workspace/ui/components/spinner"
import { Textarea } from "@workspace/ui/components/textarea"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { ArrowRightIcon, CircleAlertIcon, CircleCheckIcon } from "lucide-react"
import { useId } from "react"
import { Choice } from "@/components/choice"
import { InstallStatus } from "@/components/install-status"
import { SetupList, useSetupAreas } from "@/components/setup-list"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"

/** Works on every box, without any account. */
const ANY_TASK = "Give me a short tour of this box and three things you could do for me today."

/** Last screen: what Ace set up for the owner, what else there is, and the way into Agentbox. */
export function ApplyStep() {
  const w = useWizard()
  const taskId = useId()
  const areas = useSetupAreas()
  const { about, firstTask, firstTaskAlternatives } = w.state
  const { task, cloneRunId } = w.answers
  const done = areas.data?.filter((a) => a.done).length

  const repo = areas.data?.find((a) => a.id === "repos")?.names.find((n) => n.includes("/"))
  const ideas = [
    ...(repo ? [`Look through ${repo.split("/").at(-1)} and suggest three improvements.`] : []),
    ...[firstTask, ...firstTaskAlternatives].filter(Boolean),
  ]
  if (!ideas.length) ideas.push(ANY_TASK)

  return (
    <section
      aria-labelledby="handoff-title"
      className="mx-auto flex w-full max-w-[760px] flex-col items-center px-4 pt-8 pb-16"
    >
      <h1
        id="handoff-title"
        className="ob-display text-center font-semibold text-4xl leading-[1.05] sm:text-5xl"
      >
        Your Agentbox.
      </h1>
      <p className="mt-3 text-balance text-center text-ob-ink-muted leading-relaxed sm:text-lg">
        {about ? `Set up for “${about}”. ` : ""}
        {done ? `${done} of ${areas.data?.length} parts are ready. ` : ""}
        Everything else can wait: you find this list any time in Agentbox under Settings.
      </p>

      <BeamCard className="mt-6 w-full space-y-4">
        <SetupList from="apply" />
        <div className="space-y-2 border-ob-hairline border-t pt-4">
          <InstallStatus
            selection={w.state.selection}
            lastRunId={w.state.applyRunId}
            onRun={(id) => void w.save({ applyRunId: id }).catch(() => {})}
            onConnect={() => w.goto("accounts")}
          />
          {cloneRunId ? <CloneLine runId={cloneRunId} /> : null}
        </div>
      </BeamCard>

      <BeamCard beam={false} className="mt-4 w-full space-y-3">
        <h2 id={taskId} className="font-semibold text-[17px] text-ob-ink tracking-tight">
          Should Ace start with something?
        </h2>
        <div className="flex flex-wrap gap-2">
          {[...new Set(ideas)].slice(0, 4).map((idea) => (
            <Choice
              key={idea}
              on={idea === task}
              onClick={() => w.setAnswers({ task: idea === task ? "" : idea })}
            >
              {idea}
            </Choice>
          ))}
        </div>
        <Textarea
          aria-label="First task"
          placeholder="Or write your own first task"
          value={task}
          onChange={(e) => w.setAnswers({ task: e.target.value })}
          className="min-h-16 border-ob-hairline-strong bg-ob-surface-sunken text-ob-ink leading-relaxed md:text-[15px] dark:bg-ob-surface-sunken"
        />
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="min-w-48 flex-1 text-ob-ink-muted text-xs">
            {task.trim()
              ? "Agentbox opens with this task. Nothing is sent until you press Send."
              : "Nothing picked? That is fine, Ace is ready anyway."}
          </p>
          <ShimmerButton
            className="w-full sm:w-auto"
            onClick={() => void w.openHermes(task.trim())}
            disabled={w.busy}
            data-testid="continue"
          >
            {w.busy ? <Spinner /> : null}
            {task.trim() ? "Open with this task" : "Open Agentbox"}
            <ArrowRightIcon />
          </ShimmerButton>
        </div>
      </BeamCard>
    </section>
  )
}

/** The projects on their way to the box, as one line. */
function CloneLine({ runId }: { runId: string }) {
  const run = useQuery({
    ...orpc.runs.get.queryOptions({ input: { id: runId } }),
    refetchInterval: (q) =>
      ["pending", "running"].includes(q.state.data?.status ?? "pending") ? 2000 : false,
  })
  const status = run.data?.status ?? "pending"
  return (
    <p className="flex items-center gap-2 text-ob-ink-muted text-sm" aria-live="polite">
      {status === "succeeded" ? (
        <CircleCheckIcon className="size-4 text-ob-live" aria-hidden />
      ) : status === "failed" || status === "cancelled" ? (
        <CircleAlertIcon className="size-4 text-ob-caution" aria-hidden />
      ) : (
        <Spinner className="size-4" />
      )}
      {status === "succeeded"
        ? "Your projects are on your box."
        : status === "failed" || status === "cancelled"
          ? "Some projects did not arrive. Open Code and projects to try again."
          : "Bringing your projects to your box. You can go on already."}
    </p>
  )
}
