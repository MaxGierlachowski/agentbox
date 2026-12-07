"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { GuideItem, GuideState, OnboardingPatch } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { Textarea } from "@workspace/ui/components/textarea"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { ArrowUpIcon, CheckIcon, PencilIcon, RotateCcwIcon, ShieldAlertIcon } from "lucide-react"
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

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pt-6 pb-40">
      <ol className="space-y-4" aria-label="Setup chat" aria-live="polite">
        {items.map((item) => (
          <li key={item.id}>
            <Item
              item={item}
              wizard={wizard}
              panelApi={panelApi}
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
          <li className="flex items-center gap-2 text-muted-foreground text-sm">
            <Spinner /> Hermes is thinking…
          </li>
        ) : null}
      </ol>
      <div ref={bottom} />

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/90 backdrop-blur supports-backdrop-filter:bg-background/75">
        <form
          className="mx-auto flex max-w-3xl items-end gap-2 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Start over"
            title="Start over"
            disabled={busy || reset.isPending || !items.length}
            onClick={() => {
              started.current = false
              reset.mutate({})
            }}
          >
            <RotateCcwIcon />
          </Button>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder="Answer Hermes…"
            aria-label="Message to Hermes"
            rows={1}
            className="max-h-40 min-h-10 resize-none"
            data-testid="guide-input"
          />
          <Button type="submit" size="icon" aria-label="Send" disabled={!draft.trim()}>
            <ArrowUpIcon />
          </Button>
        </form>
      </div>
    </div>
  )
}

function Item({
  item,
  wizard,
  panelApi,
  onApprove,
}: {
  item: GuideItem
  wizard: WizardApi
  panelApi: (item: Extract<GuideItem, { kind: "panel" }>) => WizardApi
  onApprove: (choice: string) => void
}) {
  switch (item.kind) {
    case "user":
      return (
        <div className="ml-auto w-fit max-w-[85%] rounded-2xl bg-primary px-4 py-2 text-primary-foreground">
          <p className="whitespace-pre-wrap">{item.text}</p>
        </div>
      )
    case "assistant":
      return (
        <div className="max-w-[95%]" data-testid="guide-reply">
          <ChatText text={item.text} />
        </div>
      )
    case "note":
      return (
        <p className="flex items-center justify-center gap-1.5 text-muted-foreground text-xs">
          <CheckIcon className="size-3.5" aria-hidden />
          {item.text}
        </p>
      )
    case "tool":
      return (
        <p className="flex items-center gap-2 truncate text-muted-foreground text-xs">
          {item.status === "running" ? (
            <Spinner className="size-3" />
          ) : (
            <CheckIcon className="size-3" aria-hidden />
          )}
          <span className="truncate font-mono">{item.label}</span>
        </p>
      )
    case "error":
      return (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 px-3 py-2 text-destructive text-sm"
        >
          {item.text}
        </p>
      )
    case "approval":
      return (
        <div className="space-y-3 rounded-xl border p-4">
          <p className="flex items-center gap-2 font-medium text-sm">
            <ShieldAlertIcon className="size-4" aria-hidden /> Hermes asks before running this
          </p>
          <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{item.command}</pre>
          {item.answer ? (
            <p className="text-muted-foreground text-sm">
              Answered: {CHOICES[item.answer] ?? item.answer}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {item.choices.map((c) => (
                <Button
                  key={c}
                  size="sm"
                  variant={c === "deny" ? "outline" : "default"}
                  onClick={() => onApprove(c)}
                >
                  {CHOICES[c] ?? c}
                </Button>
              ))}
            </div>
          )}
        </div>
      )
    case "panel": {
      if (item.done)
        return (
          <div className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-2 text-sm">
            <CheckIcon className="size-4 text-muted-foreground" aria-hidden />
            <span className="flex-1">{titleOf(item.step)}</span>
            <Button variant="ghost" size="sm" onClick={() => wizard.goto(item.step)}>
              <PencilIcon />
              Edit
            </Button>
          </div>
        )
      const Screen = screens[item.step]
      return (
        <div
          className="rounded-2xl border bg-card p-4 sm:p-6"
          data-testid={`guide-panel-${item.step}`}
        >
          <WizardContext value={panelApi(item)}>
            <Screen />
          </WizardContext>
        </div>
      )
    }
  }
}
