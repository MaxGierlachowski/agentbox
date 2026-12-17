"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { GuideItem, GuideState, OnboardingPatch } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { toast } from "@workspace/ui/components/sonner"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { AgentMessage, UserMessage } from "@workspace/ui/composites/onboarding/agent-message"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { PromptInput, PromptTool } from "@workspace/ui/composites/onboarding/prompt-input"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import { SuggestionChip } from "@workspace/ui/composites/onboarding/suggestion-chip"
import { ToolCallRow } from "@workspace/ui/composites/onboarding/tool-call-row"
import { CheckIcon, PencilIcon, RotateCcwIcon, ShieldAlertIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { ChatText } from "@/components/chat-text"
import { errorMessage } from "@/lib/errors"
import { browserLanguage, browserTimezone } from "@/lib/locale"
import { STEPS, withItem, without } from "@/lib/onboarding"
import { client, orpc } from "@/lib/orpc"
import { type WizardApi, WizardContext } from "./context"
import { screens } from "./screens"

const CHOICES: Record<string, string> = {
  once: "Allow once",
  session: "Allow for this chat",
  always: "Always allow",
  deny: "Deny",
}

const titleOf = (step: string) => STEPS.find((s) => s.id === step)?.title ?? step

/** Setup after Connect AI: Hermes chats with the owner and opens step screens inline. */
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
  const reset = useMutation(orpc.guide.reset.mutationOptions(update))
  const [draft, setDraft] = useState("")
  const bottom = useRef<HTMLDivElement>(null)
  const started = useRef(false)

  const items = guide.data?.items ?? []
  const busy = guide.data?.busy ?? false

  // First visit: the browser's timezone and language, then Hermes says hello.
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
    void locale.then(() => start.mutateAsync({})).catch(() => {})
  }, [guide.data, wizard, start])

  const count = items.length
  const lastText = items.at(-1)
  const tail = lastText && "text" in lastText ? lastText.text.length : 0
  // Hermes changes the setup (roles, toolkit) through the API: screens must show its latest state.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when a turn ends or grows
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: orpc.onboarding.key() })
    void queryClient.invalidateQueries({ queryKey: orpc.toolkit.key() })
  }, [count, busy, queryClient])
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the transcript grows
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" })
  }, [count, tail, busy])

  if (guide.isError)
    return <ErrorState title="Could not load the setup chat" onRetry={() => void guide.refetch()} />

  const submit = () => {
    const text = draft.trim()
    if (!text) return
    setDraft("")
    send.mutate(
      { text, note: false },
      { onError: (err) => toast.error("Message not sent", { description: errorMessage(err) }) },
    )
  }

  /** A step screen inside the chat: finishing or skipping it tells Hermes. */
  const panelApi = (item: Extract<GuideItem, { kind: "panel" }>): WizardApi => {
    // Progress is merged into the server's latest state: Hermes may have saved steps meanwhile.
    const done = async (finished: boolean, patch: OnboardingPatch = {}) => {
      try {
        const { completed, skipped } = await client.onboarding.get()
        await wizard.save({
          ...patch,
          completed: finished ? withItem(completed, item.step) : completed,
          skipped: finished ? without(skipped, item.step) : withItem(skipped, item.step),
        })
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
  const chips = !busy && !userSpoke && lastText?.kind === "assistant" && !wizard.state.roles.length
  const placeholder = pendingApproval
    ? "Ask why, or tell Hermes to skip this…"
    : wizard.state.roles.length
      ? "Ask Hermes to add or drop something…"
      : "Tell Hermes what you work on…"
  const say = (text: string) =>
    send.mutate(
      { text, note: false },
      { onError: (err) => toast.error("Message not sent", { description: errorMessage(err) }) },
    )

  return (
    <div className="flex flex-1 flex-col">
      <h1 className="sr-only">Set up your box with Hermes</h1>
      <Connected onChange={() => wizard.goto("ai")} />
      <ol
        className="mt-6 space-y-5 [&>li]:scroll-mb-48"
        aria-label="Setup chat"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {items.map((item) => (
          <li key={item.id}>
            <Item
              item={item}
              wizard={wizard}
              panelApi={panelApi}
              hero={item.id === firstReply && !userSpoke}
              streaming={busy && item === lastText && item.kind === "assistant"}
              onApprove={(choice) =>
                approve.mutate(
                  { id: item.id, choice },
                  { onError: (err) => toast.error("Not sent", { description: errorMessage(err) }) },
                )
              }
            />
          </li>
        ))}
        {busy && lastText?.kind !== "assistant" ? (
          <li>
            <AgentMessage thinking meta="thinking…">
              <p className="sr-only">Hermes is thinking…</p>
              <span className="flex gap-1 pt-1" aria-hidden>
                <span className="size-1.5 animate-pulse rounded-full bg-ob-ink-muted motion-reduce:animate-none" />
                <span className="size-1.5 animate-pulse rounded-full bg-ob-ink-muted [animation-delay:150ms] motion-reduce:animate-none" />
                <span className="size-1.5 animate-pulse rounded-full bg-ob-ink-muted [animation-delay:300ms] motion-reduce:animate-none" />
              </span>
            </AgentMessage>
          </li>
        ) : null}
      </ol>
      {chips ? (
        <fieldset className={`${INDENT} mt-4 flex flex-wrap gap-2`}>
          <legend className="sr-only">Quick answers</legend>
          {SUGGESTIONS.map((text) => (
            <SuggestionChip key={text} onClick={() => say(text)} disabled={send.isPending}>
              {text}
            </SuggestionChip>
          ))}
        </fieldset>
      ) : null}
      <div ref={bottom} className="h-6" />

      <div className="sticky bottom-0 z-20 mt-auto bg-linear-to-t from-ob-stage via-ob-stage/95 to-transparent pt-8 pb-5">
        <PromptInput
          value={draft}
          onChange={setDraft}
          onSubmit={submit}
          label="Message to Hermes"
          placeholder={placeholder}
          textareaProps={{ "data-testid": "guide-input" }}
          note="Keys and passwords go into the cards Hermes opens, never into the chat."
          tools={
            <PromptTool
              aria-label="Start over"
              title="Start over"
              disabled={busy || reset.isPending || !items.length}
              onClick={() => {
                started.current = false
                reset.mutate({})
              }}
            >
              <RotateCcwIcon />
            </PromptTool>
          }
        />
      </div>
    </div>
  )
}

const INDENT = "sm:pl-11"

const SUGGESTIONS = [
  "I build web apps",
  "I run a small agency",
  "DevOps and infra",
  "Data and analytics",
  "Show me what you can do",
]

/** "Connected": which model Hermes runs on, with a way back to Connect AI. */
function Connected({ onChange }: { onChange: () => void }) {
  const ai = useQuery(orpc.ai.status.queryOptions())
  const h = ai.data?.hermes
  if (!h?.ready) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-ob-live/25 bg-ob-live-soft/40 px-4 py-3">
      <SignalPill tone="live">Connected</SignalPill>
      <p className="min-w-0 flex-1 text-ob-ink text-sm">
        Hermes thinks with <span className="font-mono">{h.model}</span> via{" "}
        {h.source === "claude-account" ? "your Claude subscription" : h.provider}.
      </p>
      <button
        type="button"
        onClick={onChange}
        className="rounded text-ob-ink-muted text-sm outline-none hover:text-ob-ink focus-visible:ring-2 focus-visible:ring-ob-brand"
      >
        Change
      </button>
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
  onApprove,
}: {
  item: GuideItem
  wizard: WizardApi
  panelApi: (item: Extract<GuideItem, { kind: "panel" }>) => WizardApi
  hero: boolean
  streaming: boolean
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
        <p
          role="alert"
          className={`${INDENT} rounded-xl border border-destructive/40 px-3 py-2 text-destructive text-sm`}
        >
          {item.text}
        </p>
      )
    case "approval":
      return (
        <div className={INDENT}>
          <div className="space-y-3 rounded-[22px] border border-ob-caution/35 bg-[linear-gradient(180deg,var(--ob-caution-soft),transparent)] p-4">
            <p className="flex items-center gap-2 font-semibold text-ob-caution text-sm">
              <ShieldAlertIcon className="size-4" aria-hidden /> Hermes asks before running this
            </p>
            <pre className="overflow-x-auto rounded-xl border border-ob-hairline bg-ob-surface-sunken p-3 font-mono text-[13px] text-ob-ink">
              {item.command}
            </pre>
            {item.answer ? (
              <p className="text-ob-ink-muted text-sm">
                Answered: {CHOICES[item.answer] ?? item.answer}
              </p>
            ) : (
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
