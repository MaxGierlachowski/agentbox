"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ApiKeyProvider } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Spinner } from "@workspace/ui/components/spinner"
import { AgentMessage } from "@workspace/ui/composites/onboarding/agent-message"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { PromptInput } from "@workspace/ui/composites/onboarding/prompt-input"
import {
  ProviderOption,
  ProviderOptions,
} from "@workspace/ui/composites/onboarding/provider-option"
import { SecretField } from "@workspace/ui/composites/onboarding/secret-field"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import {
  ArrowRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  SparklesIcon,
  ZapIcon,
} from "lucide-react"
import { useState } from "react"
import { PasteLogin, providers } from "@/components/ai-settings"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"
import { useWizard } from "./context"

type Way = "claude" | "anthropic" | "openai"

function ClaudeMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-5 text-[#d97757]" aria-hidden>
      <g stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        {[0, 30, 60, 90, 120, 150].map((a) => (
          <line key={a} x1="12" y1="3" x2="12" y2="21" transform={`rotate(${a} 12 12)`} />
        ))}
      </g>
    </svg>
  )
}

/** Onboarding 1 of the guided setup: Hermes asks for a model before it can lead the chat. */
export function ConnectAi() {
  const w = useWizard()
  const queryClient = useQueryClient()
  const status = useQuery(orpc.ai.status.queryOptions())
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.ai.key() })
  const hermes = status.data?.hermes
  const keys = status.data?.apiKeys.filter((k) => k.set).map((k) => k.provider) ?? []
  const [choice, setChoice] = useState<Way | null>(null)
  const way: Way =
    choice ??
    (hermes?.source === "api-key" && hermes.provider !== "anthropic"
      ? "openai"
      : hermes?.source === "api-key" || keys.includes("anthropic")
        ? "anthropic"
        : "claude")
  const ready = hermes?.ready === true

  return (
    <div className="flex flex-1 flex-col">
      <AgentMessage meta="setup assistant · wakes up after this step">
        <h1 className="font-semibold text-[22px] text-ob-ink leading-snug tracking-tight">
          Welcome to your box. I am Hermes, and I need a brain before I can help.
        </h1>
        <p className="text-ob-ink-muted">
          Connect a Claude subscription or an API key. I use it to think, and your coding agents use
          it to write code. Everything stays on this box.
        </p>
        <BeamCard className="space-y-5 p-3.5">
          <ProviderOptions
            value={way}
            onValueChange={(v) => setChoice(v as Way)}
            label="How Hermes gets its model"
          >
            <ProviderOption
              value="claude"
              title="Claude subscription"
              badge="Recommended"
              description="Pro or Max. Sign in once with your Claude account."
              icon={<ClaudeMark />}
            />
            <ProviderOption
              value="anthropic"
              title="Anthropic API key"
              badge="Pay per use"
              description="Best for shared or automated use. Billed by Anthropic."
              icon={<span className="font-bold text-ob-ink text-sm tracking-tighter">A\</span>}
            />
            <ProviderOption
              value="openai"
              title="OpenAI or OpenRouter key"
              badge="Other models"
              description="Hermes can run on any OpenAI compatible model."
              icon={<SparklesIcon className="size-5 text-ob-brand-ink" />}
            />
          </ProviderOptions>
          <div className="border-ob-hairline border-t pt-5">
            {ready ? (
              <Ready
                model={hermes?.model ?? ""}
                via={hermes?.source === "claude-account" ? "Claude subscription" : hermes?.provider}
                onContinue={() => void w.advance()}
                busy={w.busy}
              />
            ) : way === "claude" ? (
              <ClaudeSignIn onDone={() => void invalidate()} />
            ) : (
              <KeyPath
                key={way}
                providerIds={way === "anthropic" ? ["anthropic"] : ["openai", "openrouter"]}
                saved={keys}
                models={status.data?.models ?? {}}
              />
            )}
          </div>
        </BeamCard>
        <p className="text-ob-ink-muted text-sm">
          More Claude accounts for your agents, or several keys at once?{" "}
          <button
            type="button"
            className="rounded text-ob-brand-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ob-brand"
            onClick={() => w.goto("ai")}
          >
            Open all AI settings
          </button>
        </p>
      </AgentMessage>
      <div className="sticky bottom-0 mt-auto bg-linear-to-t from-ob-stage via-ob-stage/95 to-transparent pt-10 pb-5">
        <PromptInput
          value=""
          onChange={() => {}}
          onSubmit={() => {}}
          disabled
          label="Message to Hermes"
          placeholder="Hermes can chat once an AI is connected…"
          note="Keys and passwords go into the cards Hermes opens, never into the chat."
        />
      </div>
    </div>
  )
}

function Ready({
  model,
  via,
  onContinue,
  busy,
}: {
  model: string
  via: string | null | undefined
  onContinue: () => void
  busy: boolean
}) {
  const probe = useMutation(orpc.ai.probe.mutationOptions())
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SignalPill tone="live">Connected</SignalPill>
        <p className="min-w-0 flex-1 text-ob-ink text-sm">
          Now: <span className="font-mono">{model}</span> via {via}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          variant="outline"
          className="rounded-full"
          disabled={probe.isPending}
          onClick={() => probe.mutate({})}
        >
          {probe.isPending ? <Spinner /> : <ZapIcon />}
          Test Hermes
        </Button>
        <ShimmerButton onClick={onContinue} disabled={busy} data-testid="continue">
          {busy ? <Spinner /> : null}
          Continue with Hermes
          <ArrowRightIcon />
        </ShimmerButton>
      </div>
      {probe.data ? (
        <p
          role="status"
          className={
            probe.data.ok
              ? "flex items-center gap-2 text-ob-live text-sm"
              : "flex items-center gap-2 text-destructive text-sm"
          }
        >
          {probe.data.ok ? (
            <CircleCheckIcon className="size-4" aria-hidden />
          ) : (
            <CircleXIcon className="size-4" aria-hidden />
          )}
          {probe.data.ok ? `Hermes answered: “${probe.data.reply}”` : probe.data.message}
        </p>
      ) : null}
    </div>
  )
}

function ClaudeSignIn({ onDone }: { onDone: () => void }) {
  const login = useMutation(orpc.ai.hermesLoginStart.mutationOptions())
  if (login.data)
    return (
      <PasteLogin
        started={login.data}
        idPrefix="hermes"
        intro="Open the Claude sign-in page and log in with your Pro or Max account."
        onDone={() => {
          login.reset()
          onDone()
        }}
        onCancel={() => login.reset()}
      />
    )
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <p className="max-w-sm text-ob-ink-muted text-sm">
        Opens claude.ai in a new tab. Paste the code you get back here, like signing in on a TV.
      </p>
      <ShimmerButton onClick={() => login.mutate({})} disabled={login.isPending}>
        {login.isPending ? <Spinner /> : null}
        Sign in with Claude
        <ArrowRightIcon />
      </ShimmerButton>
      {login.isError ? (
        <p className="basis-full text-destructive text-sm" role="alert">
          {errorMessage(login.error)}
        </p>
      ) : null}
    </div>
  )
}

/** An API key (write-only), then the model Hermes uses with it. */
function KeyPath({
  providerIds,
  saved,
  models,
}: {
  providerIds: ApiKeyProvider[]
  saved: ApiKeyProvider[]
  models: Record<string, string[]>
}) {
  const queryClient = useQueryClient()
  const [prov, setProv] = useState<ApiKeyProvider>(
    providerIds.find((p) => saved.includes(p)) ?? (providerIds[0] as ApiKeyProvider),
  )
  const p = providers.find((x) => x.id === prov) ?? providers[0]
  const save = useMutation(
    orpc.ai.setApiKey.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries({ queryKey: orpc.ai.key() }),
    }),
  )
  const apply = useMutation(
    orpc.ai.setHermesModel.mutationOptions({
      onSuccess: (s) => queryClient.setQueryData(orpc.ai.status.queryKey(), s),
    }),
  )
  const list = models[prov] ?? []
  const [model, setModel] = useState<string | null>(null)
  const mdl = model && list.includes(model) ? model : (list[0] ?? null)
  const hasKey = saved.includes(prov)
  if (!p) return null

  return (
    <div className="space-y-4">
      {providerIds.length > 1 ? (
        <fieldset className="flex gap-1 rounded-full border border-ob-hairline-strong p-1 text-sm">
          <legend className="sr-only">Provider</legend>
          {providerIds.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={prov === id}
              onClick={() => setProv(id)}
              className="flex-1 rounded-full px-3 py-1 text-ob-ink-muted outline-none transition-colors hover:text-ob-ink focus-visible:ring-2 focus-visible:ring-ob-brand aria-pressed:bg-ob-ink aria-pressed:text-ob-stage"
            >
              {providers.find((x) => x.id === id)?.name ?? id}
            </button>
          ))}
        </fieldset>
      ) : null}
      {hasKey ? (
        <p className="flex items-center gap-2 text-ob-live text-sm">
          <KeyRoundIcon className="size-4" aria-hidden />
          {p.name} key saved. Pick the model Hermes thinks with.
        </p>
      ) : (
        <SecretField
          key={prov}
          id={`stage-key-${prov}`}
          label={`${p.name} API key`}
          placeholder={p.placeholder}
          pending={save.isPending}
          error={save.isError ? errorMessage(save.error) : undefined}
          hint="Encrypted on your box. Write only, never shown again."
          aside={
            <a
              href={p.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded text-ob-brand-ink text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ob-brand"
            >
              Get a key
              <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
          }
          onSave={(key) =>
            save.mutateAsync({ provider: prov, key }).then(
              () => true,
              () => false,
            )
          }
        />
      )}
      {hasKey ? (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid min-w-56 flex-1 gap-1.5">
            <label htmlFor="stage-model" className="font-medium text-ob-ink text-sm">
              Model
            </label>
            <Select value={mdl ?? ""} onValueChange={setModel} disabled={!list.length}>
              <SelectTrigger id="stage-model" className="w-full">
                <SelectValue placeholder="Pick a model" />
              </SelectTrigger>
              <SelectContent>
                {list.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <ShimmerButton
            disabled={!mdl || apply.isPending}
            onClick={() => mdl && apply.mutate({ source: "api-key", provider: prov, model: mdl })}
          >
            {apply.isPending ? <Spinner /> : null}
            Use this model
            <ArrowRightIcon />
          </ShimmerButton>
          {apply.isError ? (
            <p className="basis-full text-destructive text-sm" role="alert">
              {errorMessage(apply.error)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
