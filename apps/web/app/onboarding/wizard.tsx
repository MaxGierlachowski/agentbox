"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ONBOARDING_STEPS, type OnboardingPatch, type OnboardingStep } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { ConfirmDialog } from "@workspace/ui/composites/confirm-dialog"
import { StageLink } from "@workspace/ui/composites/onboarding/stage-top-bar"
import { ArrowLeftIcon, ListChecksIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { parseAsStringLiteral, useQueryStates } from "nuqs"
import { useEffect, useState } from "react"
import { Brand } from "@/components/brand"
import { CloudStageLink } from "@/components/cloud-links"
import { FullPageSpinner } from "@/components/gate"
import { RouteFocus } from "@/components/route-focus"
import { go } from "@/lib/api"
import { errorMessage } from "@/lib/errors"
import { browserLanguage, browserTimezone } from "@/lib/locale"
import { nextScreen, titleOf } from "@/lib/onboarding"
import { client, orpc } from "@/lib/orpc"
import { ConnectAi } from "./connect-ai"
import { type LastAnswers, type WizardApi, WizardContext } from "./context"
import { Guide } from "./guide"
import { screens } from "./screens"
import { AcePill, ServicesPill, Stage, StageProgress, StageRail, useBoxCrumb } from "./stage"

const SETTINGS = "/settings/"
const AGENTBOX = "/hermes/"
/** The animated introduction in agentbox-ui; it comes back to the setup. */
const INTRO = "/hermes/onboarding?setup=1"

/**
 * The first run: Connect your AI, then the chat with Ace, then a few optional questions. `?step=` opens any
 * setup form on its own (from the chat, the last screen or Settings) and returns when it is done.
 */
export function Wizard() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const onboarding = useQuery(orpc.onboarding.get.queryOptions())
  const [{ step: param, from }, setParams] = useQueryStates(
    {
      step: parseAsStringLiteral(ONBOARDING_STEPS),
      // Where a form was opened and goes back to: the last screen or Agentbox. Without it, the chat.
      from: parseAsStringLiteral(["apply", "agentbox"] as const),
    },
    { history: "push", scroll: true },
  )
  const [leaving, setLeaving] = useState(false)
  const [confirmSkip, setConfirmSkip] = useState(false)
  const [answers, setAnswers] = useState<LastAnswers>({ task: "", cloneRunId: null })

  const saveMutation = useMutation(
    orpc.onboarding.save.mutationOptions({
      onSuccess: (s) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), s),
    }),
  )
  const complete = useMutation(orpc.onboarding.complete.mutationOptions())
  const state = onboarding.data
  const rerun = !!state?.finishedAt
  const screen = param ?? (state?.completed.includes("ai") ? "role" : "ai")
  const crumb = useBoxCrumb(rerun ? "Settings" : param === "apply" ? titleOf("apply") : "Setup")

  // Right away: Ace restarts once the AI is connected and then knows the time where the owner is.
  const saveLocale = saveMutation.mutate
  useEffect(() => {
    if (state && !state.timezone)
      saveLocale({
        timezone: browserTimezone(),
        language: state.language || browserLanguage(),
      })
  }, [state, saveLocale])
  // Once the AI is connected, Ace introduces Agentbox before asking anything.
  const intro = !!state && !param && !rerun && !state.introSeen && screen === "role"
  useEffect(() => {
    if (intro)
      void client.onboarding.save({ introSeen: true }).finally(() => window.location.replace(INTRO))
  }, [intro])
  if (!state || intro) return <FullPageSpinner />

  const save = (patch: OnboardingPatch) => saveMutation.mutateAsync(patch)
  const open = (step: OnboardingStep | null) => setParams({ step, from: null })

  /** Leaves a form to where it was opened. */
  const leave = async () => {
    if (from === "agentbox") go(AGENTBOX)
    else if (from) await open(from)
    else if (rerun) router.push(SETTINGS)
    else await open(null)
  }

  const finish = async (patch: OnboardingPatch, done: () => Promise<unknown>) => {
    try {
      await save(patch)
      await done()
    } catch (err) {
      toast.error("Could not save", { description: errorMessage(err) })
      throw err
    }
  }

  const api: WizardApi = {
    state,
    step: screen,
    rerun,
    busy: saveMutation.isPending || leaving,
    save,
    advance: (patch = {}) => {
      const next = state.completed.includes(screen) || rerun || from ? null : nextScreen(screen)
      return finish({ ...patch, completed: [screen] }, () => (next ? open(next) : leave()))
    },
    skip: () => finish({ skipped: [screen] }, leave),
    goto: (step) => void setParams({ step, from: param === "apply" ? "apply" : from }),
    back: () => void leave(),
    answers,
    setAnswers: (patch) => setAnswers((a) => ({ ...a, ...patch })),
    openHermes: async (task = "") => {
      setLeaving(true)
      try {
        // Agentbox opens with `firstTask`: only what the owner chose goes there, the rest stay ideas.
        const { firstTask, firstTaskAlternatives } = state
        const ideas = [firstTask, ...firstTaskAlternatives].filter((t) => t && t !== task)
        await save({ firstTask: task, firstTaskAlternatives: [...new Set(ideas)] })
        const { redirect } = await complete.mutateAsync({})
        await queryClient.invalidateQueries({ queryKey: orpc.onboarding.key() })
        go(redirect)
      } catch (err) {
        setLeaving(false)
        toast.error("Could not open Agentbox", { description: errorMessage(err) })
      }
    },
  }

  const Screen = screens[screen]
  const chat = param === null && screen === "role"
  const back = (label: string) => (
    <StageLink onClick={api.back} disabled={leaving} aria-label={label}>
      <ArrowLeftIcon />
      <span className="hidden sm:inline">{label}</span>
    </StageLink>
  )

  // A form opened from Settings keeps the look of the console.
  if (rerun && param && param !== "apply")
    return (
      <WizardContext value={api}>
        <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur supports-backdrop-filter:bg-background/70">
          <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
            <Brand subtitle="Settings" />
            <Button variant="ghost" size="sm" className="ml-auto" asChild>
              <a href={from === "agentbox" ? AGENTBOX : SETTINGS}>
                <ArrowLeftIcon />
                {from === "agentbox" ? "Back to Agentbox" : "Back to settings"}
              </a>
            </Button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-5xl px-4 pt-6 pb-28 lg:pt-10" key={screen}>
          <Screen />
        </main>
        <RouteFocus watch={param} />
      </WizardContext>
    )

  const actions = (
    <>
      {param
        ? back(
            from === "agentbox"
              ? "Back to Agentbox"
              : from
                ? "Back to your Agentbox setup"
                : rerun
                  ? "Back to settings"
                  : "Back",
          )
        : null}
      {chat && !rerun && !state.completed.includes("role") ? (
        <StageLink
          onClick={() => api.goto("role")}
          data-testid="use-form"
          aria-label="Use a form instead"
        >
          <ListChecksIcon className="sm:hidden" />
          <span className="hidden sm:inline">Use a form instead</span>
        </StageLink>
      ) : null}
      {!param && rerun ? back("Back to settings") : null}
      {!rerun ? (
        <StageLink
          // Nothing is lost on the last screen, so it does not ask.
          onClick={() => (param === "apply" ? void api.openHermes() : setConfirmSkip(true))}
          disabled={leaving}
          data-testid="skip-to-hermes"
          aria-label={param === "apply" ? "Skip and open Agentbox" : "Skip setup and open Agentbox"}
        >
          {leaving ? <Spinner /> : null}
          {param === "apply" ? "Skip" : "Skip setup"}
        </StageLink>
      ) : null}
      <CloudStageLink />
      <span className="hidden sm:contents">
        {param === "apply" ? <ServicesPill /> : <AcePill chat={chat} />}
      </span>
    </>
  )

  return (
    <WizardContext value={api}>
      <Stage crumb={crumb} actions={actions}>
        {param === "apply" ? (
          <main className="flex flex-1 flex-col" key="apply">
            <div className="px-4 pt-5 sm:px-7">
              <StageProgress state={state} now="apply" />
            </div>
            <Screen />
          </main>
        ) : param ? (
          <main className="mx-auto w-full max-w-5xl px-4 pt-6 pb-28 lg:pt-10" key={param}>
            <Screen />
          </main>
        ) : (
          <div className="mx-auto grid w-full max-w-[1440px] flex-1 gap-8 px-4 sm:px-7 lg:grid-cols-[268px_minmax(0,1fr)]">
            <div className="hidden lg:block lg:pt-8">
              <StageRail state={state} now={screen} />
            </div>
            <main className="mx-auto flex w-full min-w-0 max-w-[760px] flex-col gap-5 pt-5 lg:pt-8">
              <StageProgress state={state} now={screen} className="lg:hidden" />
              {chat ? <Guide wizard={api} /> : <ConnectAi />}
            </main>
          </div>
        )}
      </Stage>
      <ConfirmDialog
        open={confirmSkip}
        onOpenChange={setConfirmSkip}
        title="Skip the rest of setup?"
        description="Agentbox opens without what Ace would set up for you. You find every part of the setup in Agentbox under Settings, Set up Agentbox."
        cancelLabel="Keep setting up"
        confirmLabel="Open Agentbox"
        onConfirm={() => void api.openHermes()}
      />
      <RouteFocus watch={param ?? ""} />
    </WizardContext>
  )
}
