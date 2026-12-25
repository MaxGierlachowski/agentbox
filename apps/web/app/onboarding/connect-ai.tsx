"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type AiStatus, type ApiKeyProvider, detectKeyProvider } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { Spinner } from "@workspace/ui/components/spinner"
import { AgentMessage } from "@workspace/ui/composites/onboarding/agent-message"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { SecretField } from "@workspace/ui/composites/onboarding/secret-field"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import { ArrowRightIcon, CircleCheckIcon, CircleXIcon, ExternalLinkIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { providers } from "@/components/ai-settings"
import { ClaudePasteForm } from "@/components/claude-paste-form"
import { ModelPicker } from "@/components/model-picker"
import { errorMessage } from "@/lib/errors"
import { client, orpc } from "@/lib/orpc"
import { useAceCheck } from "@/lib/use-ace-check"
import { useClaudeSignIn } from "@/lib/use-claude-sign-in"
import { useWizard } from "./context"

const linkClass =
  "rounded text-ob-brand-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ob-brand"

/** What a key runs, in one line. */
const POWERS: Record<ApiKeyProvider, string> = {
  anthropic: "Anthropic key. It runs Ace and your coding agents.",
  openrouter: "OpenRouter key. It runs Ace and your coding agents.",
  openai:
    "OpenAI key. It runs Ace. Your coding agents also need a Claude plan or an Anthropic key.",
}

/** First screen of the setup: one API key, then everything else happens by itself. */
export function ConnectAi() {
  const w = useWizard()
  // Used once, for the question about the work.
  const template = !w.state.completed.includes("role") && w.state.template
  const queryClient = useQueryClient()
  const status = useQuery(orpc.ai.status.queryOptions())
  const check = useAceCheck()
  const [replacing, setReplacing] = useState(false)
  const onSignedIn = () => {
    check.reset()
    void queryClient.invalidateQueries({ queryKey: orpc.ai.key() })
  }
  const plan = useClaudeSignIn(
    "coding",
    () => client.ai.accountLoginStart({ label: "Personal" }),
    onSignedIn,
  )
  const separate = useClaudeSignIn("ace", () => client.ai.hermesLoginStart({}), onSignedIn)
  const ace = status.data?.hermes
  // One Claude sign in for everything, where the box may do that.
  const shared = status.data?.planForAce === "shared"
  const planFirst = shared && ace?.source === "none"
  // Where Ace runs on a login of its own, that is the one to renew.
  const again = shared ? plan : separate

  // Go on as soon as Ace answered, but never away from a sign in that is still open.
  const goOn = check.passed && !replacing && !plan.active && !separate.active
  const left = useRef(false)
  const { advance } = w
  const next = useRef(advance)
  useEffect(() => {
    next.current = advance
  })
  useEffect(() => {
    if (!goOn || left.current) return
    const timer = setTimeout(() => {
      left.current = true
      next.current().catch(() => undefined) // shown as a toast; the Continue button stays
    }, 800)
    return () => clearTimeout(timer)
  }, [goOn])

  const onSaved = (saved: AiStatus) => {
    queryClient.setQueryData(orpc.ai.status.queryKey(), saved)
    check.reset()
    setReplacing(false)
  }

  return (
    <AgentMessage name="Ace">
      <h1 className="font-semibold text-[22px] text-ob-ink leading-snug tracking-tight">
        Welcome to your box. I am Ace, your assistant.
      </h1>
      <p className="text-ob-ink-muted">
        {template
          ? `This box comes with the template ${template}. Connect an AI and I set it up.`
          : "Connect an AI and I can start working for you."}
      </p>
      <BeamCard className="p-4 sm:p-5">
        {status.isError && !ace ? (
          <Problem text={errorMessage(status.error)} onRetry={() => void status.refetch()} />
        ) : !status.data || !ace ? (
          <Skeleton className="h-24" />
        ) : planFirst ? (
          <div className="space-y-5">
            <PlanFirst signIn={plan} />
            {plan.active ? null : (
              <>
                <p className="flex items-center gap-3 text-ob-ink-muted text-sm before:h-px before:flex-1 before:bg-ob-hairline-strong after:h-px after:flex-1 after:bg-ob-hairline-strong">
                  or
                </p>
                <KeyForm onSaved={onSaved} />
              </>
            )}
          </div>
        ) : ace.source === "none" || replacing ? (
          <KeyForm
            onSaved={onSaved}
            cancel={check.problem ? "Back" : "Keep the current one"}
            onCancel={replacing ? () => setReplacing(false) : undefined}
          />
        ) : ace.source === "claude-account" && again.active ? (
          <ClaudePasteForm id="plan-code" signIn={again} />
        ) : check.checking ? (
          <p role="status" className="flex items-center gap-3 py-2 text-ob-ink">
            <Spinner className="size-5 text-ob-brand-ink" />
            Checking that Ace answers…
          </p>
        ) : check.problem ? (
          <NoAnswer
            status={status.data}
            problem={check.problem}
            signIn={ace.source === "claude-account" ? again : undefined}
            onRetry={check.run}
            onSaved={onSaved}
            onReplace={() => setReplacing(true)}
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <SignalPill tone="live">Connected</SignalPill>
              <p className="min-w-0 break-words text-ob-ink text-sm">
                Ace uses <span className="font-mono">{ace.model}</span>.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                className={`${linkClass} text-sm`}
                onClick={() => setReplacing(true)}
              >
                {ace.source === "claude-account" ? "Use an API key instead" : "Use another key"}
              </button>
              <ShimmerButton
                onClick={() => void w.advance().catch(() => undefined)}
                disabled={w.busy}
                data-testid="continue"
              >
                {w.busy ? <Spinner /> : null}
                Continue
                <ArrowRightIcon />
              </ShimmerButton>
            </div>
          </div>
        )}
      </BeamCard>
      {!status.data || planFirst || ace?.source === "claude-account" ? null : (
        <ClaudePlan
          signIn={plan}
          connected={status.data.accounts.some((a) => a.status === "ready")}
        />
      )}
      <p className="text-ob-ink-muted text-sm">
        You can change this and add more accounts later in Settings.
      </p>
    </AgentMessage>
  )
}

/** One sign in with a Claude plan runs Ace and the coding agents. */
function PlanFirst({ signIn }: { signIn: ReturnType<typeof useClaudeSignIn> }) {
  if (signIn.active) return <ClaudePasteForm id="plan-code" signIn={signIn} />
  return (
    <div className="space-y-3">
      <ShimmerButton className="w-full" onClick={() => signIn.begin()}>
        Sign in with Claude
        <ExternalLinkIcon />
      </ShimmerButton>
      <p className="text-ob-ink-muted text-sm">
        Use your Claude plan. One sign in for Ace and your coding agents.
      </p>
      {signIn.startError ? (
        <p className="text-destructive text-sm" role="alert">
          {errorMessage(signIn.startError)}
        </p>
      ) : null}
    </div>
  )
}

function KeyForm({
  onSaved,
  cancel,
  onCancel,
}: {
  onSaved: (status: AiStatus) => void
  cancel?: string
  onCancel?: () => void
}) {
  const save = useMutation(orpc.ai.setApiKey.mutationOptions({ onSuccess: onSaved }))
  const [key, setKey] = useState("")
  const provider = detectKeyProvider(key)
  const unknown = key.trim().length >= 8 && !provider
  return (
    <div className="space-y-3">
      <SecretField
        id="ai-key"
        label="Paste your API key"
        placeholder="sk-…"
        action="Connect"
        pending={save.isPending}
        error={
          unknown
            ? "This does not look like a key from Anthropic, OpenAI or OpenRouter."
            : save.isError
              ? errorMessage(save.error)
              : undefined
        }
        hint={provider ? POWERS[provider] : "Stored encrypted on your box and never shown again."}
        onValueChange={(value) => {
          setKey(value)
          if (save.isError) save.reset()
        }}
        onSave={(value) => {
          const detected = detectKeyProvider(value)
          return detected
            ? save.mutateAsync({ provider: detected, key: value, use: true })
            : Promise.resolve(false)
        }}
      />
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ob-ink-muted text-sm">
        No key yet? Create one (billed by the provider per use):
        {providers.map((p) => (
          <a
            key={p.id}
            href={p.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${linkClass} inline-flex items-center gap-1`}
          >
            {p.name}
            <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        ))}
      </p>
      {onCancel ? (
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {cancel}
        </Button>
      ) : null}
    </div>
  )
}

function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p role="alert" className="flex min-w-0 flex-1 basis-60 gap-2 text-destructive text-sm">
        <CircleXIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        {text}
      </p>
      <Button className="rounded-full" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}

/** Ace is connected, but the test message failed: sign in or try again, another model, or a key. */
function NoAnswer({
  status,
  problem,
  signIn,
  onRetry,
  onSaved,
  onReplace,
}: {
  status: AiStatus
  problem: string
  /** Ace runs on a Claude login: signing in again is the most likely fix. */
  signIn?: ReturnType<typeof useClaudeSignIn>
  onRetry: () => void
  onSaved: (status: AiStatus) => void
  onReplace: () => void
}) {
  const { source, provider, model } = status.hermes
  const apply = useMutation(orpc.ai.setHermesModel.mutationOptions({ onSuccess: onSaved }))
  return (
    <div className="space-y-4">
      <Problem text={apply.isError ? errorMessage(apply.error) : problem} onRetry={onRetry} />
      {signIn ? (
        <ShimmerButton className="w-full" onClick={() => signIn.begin()}>
          Sign in with Claude again
          <ExternalLinkIcon />
        </ShimmerButton>
      ) : null}
      {signIn?.startError ? (
        <p className="text-destructive text-sm" role="alert">
          {errorMessage(signIn.startError)}
        </p>
      ) : null}
      <div className="grid gap-1.5">
        <label htmlFor="ai-model" className="font-medium text-ob-ink text-sm">
          Model
        </label>
        <ModelPicker
          id="ai-model"
          models={(!apply.isPending && provider && status.models[provider]) || []}
          value={apply.variables?.model ?? model}
          onChange={(next) =>
            provider && source !== "none" && apply.mutate({ source, provider, model: next })
          }
        />
      </div>
      <button type="button" className={`${linkClass} text-sm`} onClick={onReplace}>
        {signIn ? "Use an API key instead" : "Use another key"}
      </button>
    </div>
  )
}

/** Optional: Claude Code signs in with the owner's plan. Ace itself always runs on the key. */
function ClaudePlan({
  signIn,
  connected,
}: {
  signIn: ReturnType<typeof useClaudeSignIn>
  connected: boolean
}) {
  if (signIn.active) return <ClaudePasteForm id="plan-code" signIn={signIn} />
  if (connected)
    return (
      <p className="flex items-center gap-2 text-ob-live text-sm">
        <CircleCheckIcon className="size-4 shrink-0" aria-hidden />
        Your coding agents use your Claude plan.
      </p>
    )
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ob-hairline-strong p-4">
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-medium text-ob-ink text-sm">Use your Claude plan for coding agents</p>
        <p className="text-ob-ink-muted text-sm">
          Optional, for Pro and Max. Ace itself still needs an API key.
        </p>
      </div>
      <Button variant="outline" className="rounded-full" onClick={() => signIn.begin()}>
        Sign in with Claude
        <ExternalLinkIcon />
      </Button>
      {signIn.startError ? (
        <p className="basis-full text-destructive text-sm" role="alert">
          {errorMessage(signIn.startError)}
        </p>
      ) : null}
    </div>
  )
}
