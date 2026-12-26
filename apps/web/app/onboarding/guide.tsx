"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { GuideItem, GuideState, OnboardingState, RunStatus } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { AgentMessage, UserMessage } from "@workspace/ui/composites/onboarding/agent-message"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { PromptInput, PromptTool } from "@workspace/ui/composites/onboarding/prompt-input"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import { SuggestionChip } from "@workspace/ui/composites/onboarding/suggestion-chip"
import { ToolCallRow } from "@workspace/ui/composites/onboarding/tool-call-row"
import {
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  PencilIcon,
  RotateCcwIcon,
  RotateCwIcon,
  ShieldAlertIcon,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { ChatText } from "@/components/chat-text"
import { Choice, toggle } from "@/components/choice"
import { errorMessage } from "@/lib/errors"
import { browserLanguage, browserTimezone } from "@/lib/locale"
import { titleOf } from "@/lib/onboarding"
import { orpc } from "@/lib/orpc"
import { type WizardApi, WizardContext } from "./context"
import { screens } from "./screens"

type Panel = Extract<GuideItem, { kind: "panel" }>

const CHOICES: Record<string, string> = {
  once: "Allow once",
  session: "Allow for this chat",
  always: "Always allow",
  deny: "Deny",
}

const smooth = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"

/** Keeps the end of the page in view while it grows, until the reader scrolls up. */
function useStickToEnd() {
  const stickRef = useRef(true)
  useEffect(() => {
    let y = window.scrollY
    const onScroll = () => {
      const left = document.documentElement.scrollHeight - window.innerHeight - window.scrollY
      if (left < 80) stickRef.current = true
      else if (window.scrollY < y) stickRef.current = false
      y = window.scrollY
    }
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => window.removeEventListener("scroll", onScroll)
  }, [])
  return stickRef
}

/** Second screen of the first run: Ace asks what the owner works on and sets up the box. */
export function Guide({ wizard }: { wizard: WizardApi }) {
  const queryClient = useQueryClient()
  const key = orpc.guide.get.queryKey()
  const guide = useQuery({
    ...orpc.guide.get.queryOptions(),
    refetchInterval: (q) => (q.state.data?.busy ? 700 : false),
  })
  const update = { onSuccess: (s: GuideState) => queryClient.setQueryData(key, s) }
  const start = useMutation(orpc.guide.start.mutationOptions(update))
  const send = useMutation(orpc.guide.send.mutationOptions(update))
  const close = useMutation(orpc.guide.close.mutationOptions(update))
  const approve = useMutation(orpc.guide.approve.mutationOptions(update))
  const retry = useMutation(orpc.guide.retry.mutationOptions(update))
  const reset = useMutation(orpc.guide.reset.mutationOptions(update))
  const [draft, setDraft] = useState("")
  const bottom = useRef<HTMLDivElement>(null)
  const started = useRef(false)
  const stickRef = useStickToEnd()
  // Coming back to a longer chat starts at its end, without the ride.
  const opened = useRef(false)

  // The way to the last screen has its own card below the chat.
  const items = (guide.data?.items ?? []).filter((i) => i.kind !== "panel" || i.step !== "apply")
  const busy = guide.data?.busy ?? false
  const state = wizard.state

  // First visit: the browser's timezone and language, then Ace says hello in that language.
  useEffect(() => {
    if (!guide.data || guide.data.items.length || started.current) return
    started.current = true
    const { timezone, language } = wizard.state
    const locale =
      timezone && language
        ? Promise.resolve()
        : wizard.save({
            timezone: timezone || browserTimezone(),
            language: language || browserLanguage(),
          })
    void locale.catch(() => {}).then(() => start.mutate({}))
  }, [guide.data, wizard, start])

  const count = items.length
  const last = items.at(-1)
  const tail = last && "text" in last ? last.text.length : 0
  const sinceUser = items.slice(items.findLastIndex((i) => i.kind === "user") + 1)
  const openPanel = sinceUser.findLast((i) => i.kind === "panel" && !i.done)?.id
  const left = guide.data?.left ?? 0
  const known = state.completed.includes("role")
  const asked = items.some((i) => i.kind === "question" && !i.answer)
  const ready = !busy && known && !left && !asked

  // Ace changes the setup (roles, tools) through the API: the cards must show its latest state.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: orpc.onboarding.key() })
    void queryClient.invalidateQueries({ queryKey: orpc.toolkit.key() })
  }, [count, busy, queryClient])
  useEffect(() => {
    if (!count) return
    if (stickRef.current)
      bottom.current?.scrollIntoView({ behavior: opened.current ? smooth() : "auto", block: "end" })
    opened.current = true
  }, [count, tail, busy, ready, stickRef])
  // A new form is read from its top, and stays there while Ace goes on writing.
  useEffect(() => {
    if (!openPanel) return
    stickRef.current = false
    document.getElementById(openPanel)?.scrollIntoView({ behavior: smooth(), block: "start" })
  }, [openPanel, stickRef])

  if (guide.isError && !guide.data)
    return <ErrorState title="Could not load the setup chat" onRetry={() => void guide.refetch()} />

  const say = (text: string) => {
    stickRef.current = true
    // A message that did not arrive goes back into the field.
    send.mutate({ text, note: false }, { onError: () => setDraft((d) => d || text) })
  }
  const submit = () => {
    const text = draft.trim()
    if (!text) return
    setDraft("")
    say(text)
  }

  /** A setup form inside the chat: finishing or skipping it tells Ace. */
  const panelApi = (item: Panel): WizardApi => {
    const done = async (finished: boolean, patch = {}) => {
      try {
        await wizard.save({ ...patch, [finished ? "completed" : "skipped"]: [item.step] })
        const label = finished ? "Done" : "Skipped"
        await close.mutateAsync({ id: item.id, note: `${label}: ${titleOf(item.step)}` })
      } catch (err) {
        toast.error("Could not save", { description: errorMessage(err) })
      }
    }
    return {
      ...wizard,
      step: item.step,
      embedded: true,
      busy: wizard.busy || close.isPending,
      advance: (patch) => done(true, patch),
      skip: () => done(false),
      back: () => {},
    }
  }

  const userSpoke = items.some((i) => i.kind === "user")
  const pendingApproval = items.some((i) => i.kind === "approval" && !i.answer)
  const firstReply = items.find((i) => i.kind === "assistant")?.id
  const chips = !busy && !userSpoke && last?.kind === "assistant" && !state.roles.length
  const placeholder = pendingApproval
    ? "Ask why, or tell Ace to skip this…"
    : state.roles.length
      ? "Ask Ace anything, or add a tool…"
      : "Tell Ace what you work on…"

  return (
    <div className="flex flex-1 flex-col">
      <h1 className="sr-only">Set up your box with Ace</h1>
      {!userSpoke ? <Connected onChange={() => wizard.goto("ai")} /> : null}
      <ol
        className="mt-6 space-y-5"
        aria-label="Setup chat"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {items.map((item) => (
          <li key={item.id} id={item.id} className="scroll-mt-20 scroll-mb-48">
            <Item
              item={item}
              wizard={wizard}
              panelApi={panelApi}
              hero={item.id === firstReply && !userSpoke}
              streaming={busy && item === last && item.kind === "assistant"}
              retrying={retry.isPending}
              onRetry={() => retry.mutate({})}
              onAnswer={say}
              onApprove={(choice) =>
                approve.mutate(
                  { id: item.id, choice },
                  { onError: (err) => toast.error("Not sent", { description: errorMessage(err) }) },
                )
              }
            />
          </li>
        ))}
        {busy && (guide.data?.restarting || last?.kind !== "assistant") ? (
          <li>
            <Thinking restarting={guide.data?.restarting ?? false} />
          </li>
        ) : null}
      </ol>
      {chips ? (
        <fieldset className={`${INDENT} mt-4 flex flex-wrap gap-2`}>
          <legend className="sr-only">Quick answers</legend>
          {suggestions(state.language).map((text) => (
            <SuggestionChip key={text} onClick={() => say(text)} disabled={send.isPending}>
              {text}
            </SuggestionChip>
          ))}
        </fieldset>
      ) : null}
      {ready ? (
        <NextCard
          state={state}
          onChange={() => wizard.goto("toolkit")}
          onContinue={() => wizard.goto("apply")}
        />
      ) : null}
      {known && !ready && !busy ? (
        <div className="mt-4 text-center">
          <TextButton onClick={() => wizard.goto("apply")}>
            Finish now, set up the rest later
          </TextButton>
        </div>
      ) : null}
      <div ref={bottom} className="h-6 scroll-mb-36" />

      <div className="sticky bottom-0 z-20 mt-auto space-y-2 bg-linear-to-t from-ob-stage via-ob-stage/95 to-transparent pt-8 pb-3 sm:pb-5">
        {send.isError ? (
          <p role="alert" className="rounded-xl bg-ob-stage px-3 text-destructive text-sm">
            {errorMessage(send.error)}
          </p>
        ) : null}
        <PromptInput
          value={draft}
          onChange={(text) => {
            setDraft(text)
            if (send.isError) send.reset()
          }}
          onSubmit={submit}
          label="Message to Ace"
          placeholder={placeholder}
          textareaProps={{ "data-testid": "guide-input" }}
          note="Never enter keys or passwords here. Ace opens a safe form for them."
          className="max-sm:[&>p]:hidden"
          tools={
            userSpoke ? (
              <PromptTool
                aria-label="Start over"
                title="Start over"
                disabled={busy || reset.isPending}
                onClick={() => {
                  started.current = false
                  reset.mutate({})
                }}
              >
                <RotateCcwIcon />
              </PromptTool>
            ) : null
          }
        />
      </div>
    </div>
  )
}

const INDENT = "sm:pl-11"

/** Quick answers in the language Ace says hello in. */
const suggestions = (language: string | null) =>
  language === "German"
    ? [
        "Ich baue Web Apps",
        "Ich leite die Finanzen",
        "Ich führe eine kleine Agentur",
        "DevOps und Infrastruktur",
        "Daten und Auswertungen",
        "Zeig mir, was du kannst",
      ]
    : [
        "I build web apps",
        "I lead finance",
        "I run a small agency",
        "DevOps and infra",
        "Data and analytics",
        "Show me what you can do",
      ]

function Thinking({ restarting }: { restarting: boolean }) {
  return (
    <AgentMessage thinking meta={restarting ? undefined : "thinking…"}>
      {restarting ? (
        <p className="text-ob-ink-muted">Ace is restarting with your new tools…</p>
      ) : (
        <p className="sr-only">Ace is thinking…</p>
      )}
      <span className="flex gap-1 pt-1" aria-hidden>
        <span className="size-1.5 animate-pulse rounded-full bg-ob-ink-muted motion-reduce:animate-none" />
        <span className="size-1.5 animate-pulse rounded-full bg-ob-ink-muted [animation-delay:150ms] motion-reduce:animate-none" />
        <span className="size-1.5 animate-pulse rounded-full bg-ob-ink-muted [animation-delay:300ms] motion-reduce:animate-none" />
      </span>
    </AgentMessage>
  )
}

/** Which model Ace runs on, with a way back to the AI form. */
function Connected({ onChange }: { onChange: () => void }) {
  const ai = useQuery(orpc.ai.status.queryOptions())
  const h = ai.data?.hermes
  if (!h?.ready) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-ob-live/25 bg-ob-live-soft/40 px-4 py-3">
      <SignalPill tone="live">Connected</SignalPill>
      <p className="min-w-0 flex-1 text-ob-ink text-sm">
        Ace thinks with <span className="font-mono">{h.model}</span>.
      </p>
      <TextButton onClick={onChange}>Change</TextButton>
    </div>
  )
}

function TextButton(props: { onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      className="rounded text-ob-ink-muted text-sm underline underline-offset-4 outline-none hover:text-ob-ink focus-visible:ring-2 focus-visible:ring-ob-brand"
      {...props}
    />
  )
}

/** The end of the chat: the background install as one line, and the way to the last screen. */
function NextCard({
  state,
  onChange,
  onContinue,
}: {
  state: OnboardingState
  onChange: () => void
  onContinue: () => void
}) {
  return (
    <div className={`${INDENT} mt-5`}>
      <BeamCard className="space-y-4" data-testid="next-card">
        <InstallLine state={state} onChange={onChange} />
        <div className="flex flex-wrap items-end justify-between gap-4 border-ob-hairline border-t pt-4">
          <div className="min-w-0 flex-1 basis-64 space-y-1">
            <h2 className="font-semibold text-[17px] text-ob-ink tracking-tight">
              Your box is ready to use
            </h2>
            <p className="text-ob-ink-muted text-sm">
              See what Ace set up for you and what else your Agentbox can do.
            </p>
          </div>
          <ShimmerButton onClick={onContinue} data-testid="to-last-step">
            Show my Agentbox
            <ArrowRightIcon />
          </ShimmerButton>
        </div>
      </BeamCard>
    </div>
  )
}

const KIND_OF_TOOLS: Partial<Record<string, string>> = {
  developer: "developer tools",
  data: "data tools",
  devops: "DevOps tools",
  support: "support tools",
}

function InstallLine({ state, onChange }: { state: OnboardingState; onChange: () => void }) {
  const id = state.applyRunId
  const run = useQuery({
    ...orpc.runs.get.queryOptions({ input: { id: id ?? "" } }),
    enabled: id !== null,
    refetchInterval: (q) => (isRunning(q.state.data?.status) ? 3000 : false),
  })
  const tools = (state.roles.length === 1 && KIND_OF_TOOLS[state.roles[0] ?? ""]) || "tools"
  const status = run.data?.status
  const text =
    status === "succeeded"
      ? `Your ${tools} are installed`
      : status === "failed" || status === "cancelled"
        ? `Some of your ${tools} are not installed yet`
        : isRunning(status)
          ? `Installing your ${tools}`
          : `Your ${tools} are picked`
  return (
    <p className="flex items-center gap-2.5 text-ob-ink text-sm" aria-live="polite">
      {isRunning(status) ? (
        <Spinner className="size-4 text-ob-brand-ink" />
      ) : status === "failed" || status === "cancelled" ? (
        <CircleAlertIcon className="size-4 text-ob-caution" aria-hidden />
      ) : (
        <CheckIcon className="size-4 text-ob-live" aria-hidden />
      )}
      <span className="min-w-0 flex-1">{text}</span>
      <TextButton onClick={onChange}>Change</TextButton>
    </p>
  )
}

const isRunning = (s: RunStatus | undefined) => s === "running" || s === "pending"

/** Ace asks something: one tap answers, or several are picked and sent together. */
function Question({
  item,
  onAnswer,
}: {
  item: Extract<GuideItem, { kind: "question" }>
  onAnswer: (text: string) => void
}) {
  const [picked, setPicked] = useState<string[]>([])
  if (item.answer !== null)
    return (
      <AgentMessage>
        <p>{item.text}</p>
      </AgentMessage>
    )
  return (
    <div className={INDENT}>
      <BeamCard data-testid="guide-question">
        <fieldset className="min-w-0 space-y-4">
          <legend className="mb-4 font-semibold text-[17px] text-ob-ink tracking-tight">
            {item.text}
          </legend>
          <div className="flex flex-wrap gap-2">
            {item.options.map((option) => (
              <Choice
                key={option}
                on={picked.includes(option)}
                onClick={() => (item.multi ? setPicked(toggle(picked, option)) : onAnswer(option))}
              >
                {option}
              </Choice>
            ))}
          </div>
          {item.multi ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-ob-ink-muted text-sm">
                Pick what fits, or write your own answer below.
              </p>
              <ShimmerButton
                disabled={!picked.length}
                onClick={() => onAnswer(picked.join(", "))}
                data-testid="send-answers"
              >
                Send
                <ArrowRightIcon />
              </ShimmerButton>
            </div>
          ) : null}
        </fieldset>
      </BeamCard>
    </div>
  )
}

/** The first reply opens big: its first sentence as a headline. */
function splitHero(text: string): [string, string] {
  const m = /^(.+?[.!?])\s+([\s\S]*)$/.exec(text.trim())
  return m ? [m[1] ?? text, m[2] ?? ""] : [text, ""]
}

function Item({
  item,
  wizard,
  panelApi,
  hero,
  streaming,
  retrying,
  onRetry,
  onAnswer,
  onApprove,
}: {
  item: GuideItem
  wizard: WizardApi
  panelApi: (item: Panel) => WizardApi
  hero: boolean
  streaming: boolean
  retrying: boolean
  onRetry: () => void
  onAnswer: (text: string) => void
  onApprove: (choice: string) => void
}) {
  switch (item.kind) {
    case "user":
      return <UserMessage>{item.text}</UserMessage>
    case "assistant": {
      const [head, rest] = hero ? splitHero(item.text) : ["", item.text]
      return (
        <AgentMessage meta={streaming ? "typing…" : undefined}>
          <div data-testid="guide-reply" className="space-y-3">
            {head ? (
              <p className="font-semibold text-[22px] text-ob-ink leading-snug tracking-tight">
                {head}
              </p>
            ) : null}
            {rest ? <ChatText text={rest} /> : null}
            {streaming ? <span className="ob-caret" aria-hidden /> : null}
          </div>
        </AgentMessage>
      )
    }
    case "note":
      return (
        <p className="flex items-center justify-center gap-1.5 text-ob-ink-muted text-xs">
          <CheckIcon className="size-3.5 text-ob-live" aria-hidden />
          {item.text}
        </p>
      )
    case "tool":
      return (
        <div className={INDENT}>
          <ToolCallRow label={item.label} running={item.status === "running"} />
        </div>
      )
    case "error":
      return (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/40 px-4 py-3 text-ob-ink text-sm sm:ml-11"
        >
          <CircleAlertIcon className="size-4 shrink-0 text-destructive" aria-hidden />
          <p className="min-w-0 flex-1 basis-56">{item.text}</p>
          <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
            <RotateCwIcon />
            Try again
          </Button>
          <TextButton onClick={() => wizard.goto("ai")}>AI connection</TextButton>
        </div>
      )
    case "question":
      return <Question item={item} onAnswer={onAnswer} />
    case "approval":
      return (
        <div className={INDENT}>
          <div className="space-y-3 rounded-[22px] border border-ob-caution/35 bg-[linear-gradient(180deg,var(--ob-caution-soft),transparent)] p-4">
            <p className="flex items-center gap-2 font-semibold text-ob-caution text-sm">
              <ShieldAlertIcon className="size-4" aria-hidden /> Ace asks before running this
            </p>
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-ob-hairline bg-ob-surface-sunken p-3 font-mono text-[13px] text-ob-ink">
              {item.command}
            </pre>
            {item.answer === "expired" ? (
              <p className="text-ob-ink-muted text-sm">
                This request has expired. Ask Ace to try again if you still need it.
              </p>
            ) : item.answer ? (
              <p className="text-ob-ink-muted text-sm">
                Answered: {CHOICES[item.answer] ?? item.answer}
              </p>
            ) : (
              <>
                <p className="text-ob-ink-muted text-sm">
                  Not sure? Choose Deny and ask Ace what it does.
                </p>
                <div className="flex flex-wrap gap-2">
                  {item.choices.map((c, i) => (
                    <Button
                      key={c}
                      variant={c === "deny" || i > 0 ? "outline" : "default"}
                      className={c === "deny" ? "sm:ml-auto" : undefined}
                      onClick={() => onApprove(c)}
                    >
                      {CHOICES[c] ?? c}
                    </Button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )
    case "panel": {
      if (item.done)
        return (
          <div className={`${INDENT} flex items-center gap-2 text-ob-ink-muted text-sm`}>
            <div className="flex flex-1 items-center gap-2 rounded-xl border border-ob-hairline border-dashed px-4 py-1.5">
              <CheckIcon className="size-4 text-ob-live" aria-hidden />
              <span className="flex-1 text-ob-ink">{titleOf(item.step)}</span>
              <Button variant="ghost" size="sm" onClick={() => wizard.goto(item.step)}>
                <PencilIcon />
                Edit
              </Button>
            </div>
          </div>
        )
      const Screen = screens[item.step]
      return (
        <div className={INDENT}>
          <BeamCard data-testid={`guide-panel-${item.step}`}>
            <WizardContext value={panelApi(item)}>
              <Screen />
            </WizardContext>
          </BeamCard>
        </div>
      )
    }
  }
}
