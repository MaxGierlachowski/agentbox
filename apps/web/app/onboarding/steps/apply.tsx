"use client"

import { useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import { Label } from "@workspace/ui/components/label"
import { Spinner } from "@workspace/ui/components/spinner"
import { Textarea } from "@workspace/ui/components/textarea"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { OrbitHero } from "@workspace/ui/composites/onboarding/orbit-hero"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import {
  ArrowRightIcon,
  BotIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyRoundIcon,
  SmartphoneIcon,
} from "lucide-react"
import { useState } from "react"
import { InstallStatus } from "@/components/install-status"
import { PairDialog } from "@/components/pair-device"
import { selectionIds } from "@/lib/catalog"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

/** Works on every box, without any account. */
const ANY_TASK = "Give me a short tour of this box and three things you could do for me today."

/** Last screen: the first task. Everything else on it is optional and never in the way. */
export function ApplyStep() {
  const w = useWizard()
  const clis = useQuery(orpc.clis.status.queryOptions())
  const [draft, setDraft] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)
  // Kept while the text is edited, so the original stays among the ideas.
  const [suggested] = useState(w.state.firstTask || ANY_TASK)
  const task = draft ?? (w.state.firstTask || suggested)
  const ideas = [suggested, ...w.state.firstTaskAlternatives].filter(
    (t, i, all) => t && all.indexOf(t) === i,
  )
  const save = (firstTask: string) => void w.save({ firstTask }).catch(() => {})

  async function start() {
    try {
      const { completed } = w.state
      await w.save({
        firstTask: task.trim(),
        completed: completed.includes("apply") ? completed : [...completed, "apply"],
      })
    } catch {
      // Opening Agentbox matters more than the saved step; it reports its own errors.
    }
    await w.openHermes()
  }

  const status = (
    <InstallStatus
      selection={w.state.selection}
      lastRunId={w.state.applyRunId}
      onRun={(id) => void w.save({ applyRunId: id }).catch(() => {})}
      onConnect={() => w.goto("accounts")}
    />
  )
  const label = task.trim() ? "Start this task" : "Open Agentbox"

  const taskField = (
    <div className="space-y-3">
      <Label htmlFor="first-task" className="sr-only">
        First task
      </Label>
      <Textarea
        id="first-task"
        value={task}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft?.trim() && draft !== w.state.firstTask) save(draft)
        }}
        className="min-h-20 border-ob-hairline-strong bg-ob-surface-sunken text-ob-ink leading-relaxed md:text-[15px] dark:bg-ob-surface-sunken"
      />
      {ideas.length > 1 ? (
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Other ideas</legend>
          {ideas.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setDraft(t)}
              aria-pressed={t === task}
              className={cn(
                "rounded-2xl border border-ob-hairline-strong px-3 py-1.5 text-left text-ob-ink-muted text-xs outline-none transition-colors hover:text-ob-ink focus-visible:ring-2 focus-visible:ring-ob-brand",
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

  // Inside the setup chat: the same task and status, without the page around it.
  if (w.embedded) {
    return (
      <StepLayout
        title="Your first task"
        description="Change it if you like. Agentbox opens with it, and nothing is sent until you press Send."
        onContinue={start}
        continueLabel={label}
        hideSkip
      >
        {taskField}
        {status}
      </StepLayout>
    )
  }

  const github = clis.data?.find((c) => c.id === "gh")
  const later = [
    ...(github?.authed
      ? []
      : [{ label: "Connect GitHub", icon: GitBranchIcon, open: () => w.goto("accounts") }]),
    { label: "Pair your phone", icon: SmartphoneIcon, open: () => setPairing(true) },
    { label: "Extra assistants", icon: BotIcon, open: () => w.goto("agents") },
    { label: "Browser logins", icon: GlobeIcon, open: () => w.goto("browser") },
    { label: "AI accounts", icon: KeyRoundIcon, open: () => w.goto("ai") },
  ]
  const orbit = selectionIds(w.state.selection)
    .slice(0, 9)
    .map((id) => monogram(id.replace(/^\w+\./, "")))

  return (
    <section
      aria-labelledby="handoff-title"
      className="mx-auto flex w-full max-w-[720px] flex-col items-center px-4 pt-8 pb-16 sm:pt-0"
    >
      <OrbitHero items={orbit} className="hidden sm:block sm:size-[280px]" />
      <h1
        id="handoff-title"
        className="ob-display text-center font-semibold text-4xl leading-[1.05] sm:text-5xl"
      >
        Your box is ready.
      </h1>
      <p className="mt-3 text-balance text-center text-ob-ink-muted leading-relaxed sm:text-lg">
        Give Ace a first task. You can change the text.
      </p>

      <BeamCard className="mt-6 w-full space-y-4">
        {taskField}
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="min-w-48 flex-1 text-ob-ink-muted text-xs">
            Agentbox opens with this text. Nothing is sent until you press Send.
          </p>
          <ShimmerButton
            className="w-full sm:w-auto"
            onClick={() => void start()}
            disabled={w.busy}
            data-testid="continue"
          >
            {w.busy ? <Spinner /> : null}
            {label}
            <ArrowRightIcon />
          </ShimmerButton>
        </div>
      </BeamCard>

      <div className="mt-4 w-full px-1">{status}</div>

      <nav aria-labelledby="later-title" className="mt-8 w-full">
        <h2 id="later-title" className="text-center text-ob-ink-muted text-sm">
          Optional, now or any time later
        </h2>
        <ul className="mt-3 flex flex-wrap justify-center gap-2">
          {later.map((l) => (
            <li key={l.label}>
              <Button
                variant="outline"
                size="sm"
                className="h-9 rounded-full px-3"
                onClick={l.open}
              >
                <l.icon />
                {l.label}
              </Button>
            </li>
          ))}
        </ul>
      </nav>
      <PairDialog open={pairing} onOpenChange={setPairing} />
    </section>
  )
}

const monogram = (name: string) => {
  const clean = name.replace(/[^a-z0-9]/gi, "")
  return clean.slice(0, 1).toUpperCase() + clean.slice(1, 2)
}
