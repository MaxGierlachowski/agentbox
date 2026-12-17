"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ONBOARDING_STEPS, type OnboardingPatch, type OnboardingStep } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { ConfirmDialog } from "@workspace/ui/composites/confirm-dialog"
import { StageLink } from "@workspace/ui/composites/onboarding/stage-top-bar"
import { StepRail } from "@workspace/ui/composites/step-rail"
import { ArrowLeftIcon, ArrowRightIcon, ListChecksIcon, MessageCircleIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { parseAsStringLiteral, useQueryState } from "nuqs"
import { useState } from "react"
import { Brand } from "@/components/brand"
import { FullPageSpinner } from "@/components/gate"
import { RouteFocus } from "@/components/route-focus"
import { go } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { nextStep, prevStep, STEPS, withItem, without } from "@/lib/onboarding"
import { orpc } from "@/lib/orpc"
import { ConnectAi } from "./connect-ai"
import { type WizardApi, WizardContext } from "./context"
import { Guide } from "./guide"
import { screens } from "./screens"
import { HermesPill, ServicesPill, Stage, StageProgress, StageRail, useBoxCrumb } from "./stage"
import { items, usePendingToolkit } from "./use-pending-toolkit"

export function Wizard() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const onboarding = useQuery(orpc.onboarding.get.queryOptions())
  const [param, setParam] = useQueryState(
    "step",
    parseAsStringLiteral(ONBOARDING_STEPS).withOptions({ history: "push", scroll: true }),
  )
  const [leaving, setLeaving] = useState(false)
  const [confirmSkip, setConfirmSkip] = useState(false)
  const crumbSetup = useBoxCrumb(onboarding.data?.finishedAt ? "Settings · onboarding" : "Setup")
  const crumbDone = useBoxCrumb("Setup complete")
  const { todo } = usePendingToolkit(
    onboarding.data?.selection ?? { skills: [], mcps: [], clis: [] },
  )

  const saveMutation = useMutation(
    orpc.onboarding.save.mutationOptions({
      onSuccess: (s) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), s),
    }),
  )
  const complete = useMutation(orpc.onboarding.complete.mutationOptions())

  const state = onboarding.data
  if (!state) return <FullPageSpinner />

  // A reload without ?step= resumes where the server says the user left off.
  const step: OnboardingStep = param ?? state.step
  const rerun = state.finishedAt !== null
  // Guided setup: Connect AI as a form, then a chat with Hermes; ?step= still opens any form.
  const guided = state.mode === "guide"
  const chat = guided && param === null && state.completed.includes("ai")
  // Before that, Hermes asks for a model on the same stage (Onboarding 1).
  const connect = guided && param === null && !state.completed.includes("ai")
  // The hand-off screen (Onboarding 5) in both modes.
  const handoff = step === "apply" && !(guided && param === null)

  const save = (patch: OnboardingPatch) => saveMutation.mutateAsync(patch)

  const moveTo = async (target: OnboardingStep | null, patch: OnboardingPatch) => {
    try {
      await save({ ...patch, ...(target ? { step: target } : {}) })
      if (target) await setParam(target)
      else if (param) await setParam(null)
    } catch (err) {
      toast.error("Could not save your progress", { description: errorMessage(err) })
      throw err
    }
  }

  const api: WizardApi = {
    state,
    step,
    rerun,
    busy: saveMutation.isPending || leaving,
    save,
    advance: (patch = {}) =>
      moveTo(guided && step === "ai" ? null : nextStep(step), {
        ...patch,
        completed: withItem(state.completed, step),
        skipped: without(state.skipped, step),
      }),
    skip: () =>
      moveTo(nextStep(step), {
        skipped: state.completed.includes(step) ? state.skipped : withItem(state.skipped, step),
      }),
    goto: (target) => void setParam(target),
    back: () => {
      const prev = prevStep(step)
      if (prev) void setParam(prev)
    },
    openHermes: async () => {
      setLeaving(true)
      try {
        const { redirect } = await complete.mutateAsync({})
        await queryClient.invalidateQueries({ queryKey: orpc.onboarding.key() })
        go(redirect)
      } catch (err) {
        setLeaving(false)
        toast.error("Could not finish onboarding", { description: errorMessage(err) })
      }
    },
  }

  const Screen = screens[step]
  const switchMode = async () => {
    if (connect) {
      await save({ mode: "steps" })
      await setParam("ai")
    } else if (chat) {
      const next = await save({ mode: "steps" })
      await setParam(next.step === "ai" ? "role" : next.step)
    } else {
      if (!guided) await save({ mode: "guide" })
      await setParam(null)
    }
  }
  const skipDialog = (
    <ConfirmDialog
      open={confirmSkip}
      onOpenChange={setConfirmSkip}
      title={rerun ? "Leave setup and open Agentbox UI?" : "Skip the rest of setup?"}
      description={
        <>
          {todo.length
            ? `${items(todo.length)} you picked ${todo.length === 1 ? "is" : "are"} not installed yet, and the steps you have not done are skipped. `
            : "The steps you have not done are skipped. "}
          You can come back to any step under Settings → Setup steps.
        </>
      }
      cancelLabel="Keep setting up"
      confirmLabel="Open Agentbox UI"
      onConfirm={() => void api.openHermes()}
    />
  )

  if (connect || chat || handoff) {
    const actions = (
      <>
        {handoff ? (
          <StageLink onClick={() => (guided ? void setParam(null) : api.back())} disabled={leaving}>
            <ArrowLeftIcon />
            <span className="hidden sm:inline">{guided ? "Back to chat" : "Back"}</span>
          </StageLink>
        ) : (
          <StageLink
            onClick={() => void switchMode()}
            disabled={saveMutation.isPending}
            data-testid="switch-mode"
            aria-label="Step by step"
          >
            <ListChecksIcon className="sm:hidden" />
            <span className="hidden sm:inline">Step by step</span>
          </StageLink>
        )}
        {rerun ? (
          <StageLink onClick={() => router.push("/settings/")}>
            <ArrowLeftIcon />
            <span className="hidden sm:inline">Back to console</span>
          </StageLink>
        ) : null}
        {!handoff ? (
          <StageLink
            onClick={() => setConfirmSkip(true)}
            disabled={leaving}
            data-testid="skip-to-hermes"
            aria-label="Skip setup and open Agentbox UI"
          >
            {leaving ? <Spinner /> : null}
            Skip setup
          </StageLink>
        ) : null}
        <span className="hidden sm:contents">
          {handoff ? <ServicesPill /> : <HermesPill chat={chat} />}
        </span>
      </>
    )
    return (
      <WizardContext value={api}>
        <Stage crumb={handoff ? crumbDone : crumbSetup} actions={actions}>
          {handoff ? (
            <main className="flex flex-1 flex-col" key="apply">
              <Screen />
            </main>
          ) : (
            <div className="mx-auto grid w-full max-w-[1440px] flex-1 gap-8 px-4 sm:px-7 lg:grid-cols-[268px_minmax(0,1fr)]">
              <div className="lg:pt-8">
                <StageRail
                  state={state}
                  note={
                    connect
                      ? "This first card is the only form. As soon as Hermes has a model, it takes over and walks you through the rest in a chat."
                      : undefined
                  }
                />
              </div>
              <main className="mx-auto flex w-full min-w-0 max-w-[760px] flex-col gap-5 pt-5 lg:pt-8">
                <StageProgress state={state} />
                {connect ? <ConnectAi /> : <Guide wizard={api} />}
              </main>
            </div>
          )}
        </Stage>
        {skipDialog}
        <RouteFocus watch={param ?? ""} />
      </WizardContext>
    )
  }

  return (
    <WizardContext value={api}>
      <div className="flex min-h-svh flex-col">
        <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur supports-backdrop-filter:bg-background/70">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
            <Brand subtitle={rerun ? "Settings · onboarding" : "Setup"} />
            <div className="ml-auto flex items-center gap-1">
              {state.completed.includes("ai") ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void switchMode()}
                  disabled={saveMutation.isPending}
                  data-testid="switch-mode"
                  aria-label="Chat with Hermes"
                >
                  <MessageCircleIcon />
                  <span className="hidden sm:inline">Chat with Hermes</span>
                </Button>
              ) : null}
              {rerun ? (
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/settings/">
                    <ArrowLeftIcon />
                    Back to console
                  </Link>
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmSkip(true)}
                disabled={leaving}
                data-testid="skip-to-hermes"
              >
                {leaving ? <Spinner /> : null}
                <span className="hidden sm:inline">Skip →</span> Open Agentbox UI
                <ArrowRightIcon className="sm:hidden" />
              </Button>
            </div>
          </div>
        </header>
        <div className="mx-auto grid w-full max-w-6xl flex-1 gap-6 px-4 pt-5 pb-28 lg:grid-cols-[15rem_1fr] lg:gap-12 lg:pt-10">
          <aside className="hidden lg:block">
            <div className="sticky top-24">
              <StepRail
                steps={STEPS}
                current={step}
                completed={state.completed}
                skipped={state.skipped}
                onSelect={(id) => api.goto(id as OnboardingStep)}
              />
            </div>
          </aside>
          <StepRail
            className="lg:hidden"
            variant="compact"
            steps={STEPS}
            current={step}
            completed={state.completed}
            skipped={state.skipped}
            onSelect={(id) => api.goto(id as OnboardingStep)}
          />
          <main className="min-w-0" key={step}>
            <Screen />
          </main>
        </div>
      </div>
      {skipDialog}
      <RouteFocus watch={param ?? ""} />
    </WizardContext>
  )
}
