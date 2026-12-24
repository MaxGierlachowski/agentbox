"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { AiStatus, ApiKeyProvider } from "@workspace/contract"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { Field, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { RadioGroup, RadioGroupItem } from "@workspace/ui/components/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { StatusBadge } from "@workspace/ui/composites/status-badge"
import {
  CheckIcon,
  CircleCheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  PlusIcon,
  StarIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react"
import { type FormEvent, useState } from "react"
import { ClaudePasteForm } from "@/components/claude-paste-form"
import { ModelPicker } from "@/components/model-picker"
import { PasswordInput } from "@/components/password-field"
import { errorMessage } from "@/lib/errors"
import { client, orpc } from "@/lib/orpc"
import { useAceCheck } from "@/lib/use-ace-check"
import { useClaudeSignIn } from "@/lib/use-claude-sign-in"

function useAiStatus() {
  return useQuery(orpc.ai.status.queryOptions())
}

function useInvalidateAi() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: orpc.ai.key() })
}

// ---------------------------------------------------------------------------------------------
// Claude subscription accounts

export function ClaudeAccountsCard() {
  const status = useAiStatus()
  const invalidate = useInvalidateAi()
  const [adding, setAdding] = useState(false)
  const accounts = status.data?.accounts ?? []
  const suggestedLabel = accounts.length ? `Account ${accounts.length + 1}` : "Personal"
  const signIn = useClaudeSignIn(
    "coding",
    (label: string | undefined) => client.ai.accountLoginStart({ label: label ?? suggestedLabel }),
    () => {
      setAdding(false)
      toast.success("Claude account added")
      void invalidate()
    },
  )
  // An unfinished sign in shows as the form below, not as an account.
  const listed = signIn.active ? accounts.filter((a) => a.status === "ready") : accounts
  const remove = useMutation(
    orpc.ai.accountRemove.mutationOptions({
      onSuccess: invalidate,
      onError: (e) => toast.error("Could not remove the account", { description: errorMessage(e) }),
    }),
  )
  const setDefault = useMutation(
    orpc.ai.accountSetDefault.mutationOptions({
      onSuccess: invalidate,
      onError: (e) => toast.error("Could not switch the account", { description: errorMessage(e) }),
    }),
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>Claude plans for coding agents</CardTitle>
        <CardDescription>
          Your coding agents use the default account here. Without one they use your Anthropic or
          OpenRouter key. You can add more accounts and use different ones for Ace and for coding.
        </CardDescription>
        {!adding && !signIn.active ? (
          <CardAction>
            <Button
              size="sm"
              variant={accounts.length ? "outline" : "default"}
              onClick={() => setAdding(true)}
            >
              <PlusIcon />
              Add account
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-3">
        {status.isPending ? <Skeleton className="h-12" /> : null}
        {listed.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {listed.map((a) => (
              <li key={a.slug} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium text-sm">
                    {a.label}
                    {a.isDefault ? (
                      <Badge variant="secondary" className="h-5 px-1.5 font-normal text-[0.7rem]">
                        Default
                      </Badge>
                    ) : null}
                  </p>
                  <p className="truncate text-muted-foreground text-xs">
                    {a.email ?? a.message ?? "Not signed in yet"}
                  </p>
                </div>
                <StatusBadge
                  status={a.status === "ready" ? "ok" : a.status === "error" ? "fail" : "pending"}
                  label={
                    a.status === "ready" ? "Ready" : a.status === "error" ? "Error" : "Pending"
                  }
                />
                {!a.isDefault && a.status === "ready" ? (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Make ${a.label} the default`}
                    title="Make default"
                    onClick={() => setDefault.mutate({ slug: a.slug })}
                  >
                    <StarIcon />
                  </Button>
                ) : null}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${a.label}`}
                  title="Remove"
                  onClick={() => remove.mutate({ slug: a.slug })}
                >
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {signIn.active ? (
          <ClaudePasteForm id="claude-code" signIn={signIn} />
        ) : adding || signIn.startError ? (
          <AddClaudeAccount
            suggestedLabel={suggestedLabel}
            error={signIn.startError}
            onStart={signIn.begin}
            onCancel={() => setAdding(false)}
          />
        ) : !status.isPending && accounts.length === 0 ? (
          <p className="text-muted-foreground text-sm">No Claude plan connected yet.</p>
        ) : null}
        <p className="text-muted-foreground text-xs">
          Claude Code uses your plan on your own box, like on your laptop. Check that this fits
          Anthropic's terms for your plan. For shared or automated use an API key is safer.
        </p>
      </CardContent>
    </Card>
  )
}

function AddClaudeAccount({
  suggestedLabel,
  error,
  onStart,
  onCancel,
}: {
  suggestedLabel: string
  error: Error | null
  onStart: (label: string) => void
  onCancel: () => void
}) {
  const [label, setLabel] = useState(suggestedLabel)
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/30 p-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        if (label.trim()) onStart(label.trim())
      }}
    >
      <Field className="min-w-48 flex-1">
        <FieldLabel htmlFor="claude-label">Name for this account</FieldLabel>
        <Input
          id="claude-label"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={40}
        />
      </Field>
      <Button type="submit" disabled={!label.trim()}>
        Sign in with Claude
        <ExternalLinkIcon />
      </Button>
      <Button type="button" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      {error ? (
        <p className="basis-full text-destructive text-sm" role="alert">
          {errorMessage(error)}
        </p>
      ) : null}
    </form>
  )
}

// ---------------------------------------------------------------------------------------------
// API keys (write-only: the API returns at most `last4`)

export const providers: { id: ApiKeyProvider; name: string; url: string; placeholder: string }[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    url: "https://console.anthropic.com/settings/keys",
    placeholder: "sk-ant-…",
  },
  {
    id: "openai",
    name: "OpenAI",
    url: "https://platform.openai.com/api-keys",
    placeholder: "sk-…",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    url: "https://openrouter.ai/settings/keys",
    placeholder: "sk-or-…",
  },
]

const providerName = (id: string | null | undefined) =>
  providers.find((p) => p.id === id)?.name ?? id ?? ""

export function ApiKeysCard() {
  const status = useAiStatus()
  return (
    <Card>
      <CardHeader>
        <CardTitle>API keys</CardTitle>
        <CardDescription>
          Pay per use. Any key can run Ace. Anthropic and OpenRouter keys also run your coding
          agents. Keys are stored encrypted on the box and never shown again.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        {providers.map((p) => (
          <ApiKeyRow
            key={p.id}
            provider={p}
            state={status.data?.apiKeys.find((k) => k.provider === p.id)}
          />
        ))}
      </CardContent>
    </Card>
  )
}

function ApiKeyRow({
  provider,
  state,
}: {
  provider: (typeof providers)[number]
  state: AiStatus["apiKeys"][number] | undefined
}) {
  const invalidate = useInvalidateAi()
  const [key, setKey] = useState("")
  const [editing, setEditing] = useState(false)
  const save = useMutation(
    orpc.ai.setApiKey.mutationOptions({
      onSuccess: () => {
        setKey("")
        setEditing(false)
        toast.success(`${provider.name} key saved`)
        void invalidate()
      },
    }),
  )
  const remove = useMutation(
    orpc.ai.removeApiKey.mutationOptions({
      onSuccess: invalidate,
      onError: (e) => toast.error("Could not remove the key", { description: errorMessage(e) }),
    }),
  )
  const id = `key-${provider.id}`
  const showInput = !state?.set || editing

  return (
    <div className="space-y-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="font-medium text-sm">
          {provider.name}
        </label>
        {state?.set ? (
          <span className="flex items-center gap-1 text-emerald-700 text-xs dark:text-emerald-400">
            <CircleCheckIcon className="size-3.5" aria-hidden />
            Saved · <span className="font-mono">••••{state.last4}</span>
          </span>
        ) : null}
        <a
          href={provider.url}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto inline-flex items-center gap-1 text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
        >
          Get a key
          <ExternalLinkIcon className="size-3" aria-hidden />
        </a>
      </div>
      {showInput ? (
        <form
          className="flex gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (key.trim().length >= 8) save.mutate({ provider: provider.id, key: key.trim() })
          }}
        >
          <div className="flex-1">
            <PasswordInput
              id={id}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={provider.placeholder}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-invalid={save.isError || undefined}
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            disabled={key.trim().length < 8 || save.isPending}
          >
            {save.isPending ? <Spinner /> : null}
            {save.isPending ? "Checking" : "Save"}
          </Button>
          {editing ? (
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          ) : null}
        </form>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Replace
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ provider: provider.id })}
          >
            Remove
          </Button>
        </div>
      )}
      {save.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {errorMessage(save.error)}
        </p>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// The assistant's model

/** `plan`: also offer the assistant's own Claude sign in (Settings only, not in the first setup). */
export function HermesModelCard({ plan = true }: { plan?: boolean }) {
  const status = useAiStatus()
  const queryClient = useQueryClient()
  const invalidate = useInvalidateAi()
  const check = useAceCheck()
  const data = status.data
  const ace = data?.hermes
  const keyProviders = data?.apiKeys.filter((k) => k.set).map((k) => k.provider) ?? []
  const onPlan = ace?.source === "claude-account"

  const [wayChoice, setWay] = useState<"claude" | "api-key" | null>(null)
  const [provider, setProvider] = useState<string | null>(null)
  const [model, setModel] = useState<string | null>(null)
  const way = wayChoice ?? (onPlan ? "claude" : "api-key")
  const activeProvider = ace?.source === "api-key" ? ace.provider : null
  const prov =
    way === "claude" ? "anthropic" : (provider ?? activeProvider ?? keyProviders[0] ?? null)
  const models = (prov && data?.models[prov]) || []
  const sameSource = way === "claude" ? onPlan : activeProvider !== null && activeProvider === prov
  const current = sameSource ? (ace?.model ?? null) : null
  const mdl = model ?? current ?? (prov && data?.defaultModels[prov]) ?? null
  const inUse = current !== null && current === mdl

  const signIn = useClaudeSignIn(
    "ace",
    () => client.ai.hermesLoginStart({ model: (way === "claude" && mdl) || undefined }),
    () => {
      check.reset()
      void invalidate()
    },
  )
  const apply = useMutation(
    orpc.ai.setHermesModel.mutationOptions({
      onSuccess: (s) => {
        queryClient.setQueryData(orpc.ai.status.queryKey(), s)
        check.reset()
      },
    }),
  )
  const canApply =
    !!mdl && !inUse && (way === "claude" ? onPlan : keyProviders.some((p) => p === prov))

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ace's model</CardTitle>
        <CardDescription>The model your assistant thinks with.</CardDescription>
        <CardAction>
          {!data ? null : check.checking ? (
            <StatusBadge status="pending" label="Checking" />
          ) : ace?.ready ? (
            <StatusBadge status="ok" label="Ready" />
          ) : (
            <StatusBadge
              status={ace?.source === "none" ? "warn" : "fail"}
              label={ace?.source === "none" ? "Not set" : "No answer"}
            />
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {(plan && data?.planForAce !== "never") || onPlan ? (
          <RadioGroup
            value={way}
            onValueChange={(v) => {
              setWay(v as typeof way)
              setModel(null)
            }}
            className="grid gap-2 sm:grid-cols-2"
            aria-label="How Ace gets its model"
          >
            <SourceOption
              value="api-key"
              title="API key"
              hint={
                keyProviders.length
                  ? keyProviders.map(providerName).join(", ")
                  : "Add a key above first"
              }
            />
            <SourceOption
              value="claude"
              title="Claude plan"
              hint={onPlan ? "Ace is signed in" : "Needs its own sign in"}
            />
          </RadioGroup>
        ) : null}

        {signIn.active ? (
          <ClaudePasteForm id="ace-code" signIn={signIn} />
        ) : way === "claude" && !onPlan ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
            <p className="min-w-56 flex-1 text-sm">
              Ace signs in separately from your coding agents. You can use the same Claude account.
            </p>
            <Button onClick={() => signIn.begin()}>
              Sign in with Claude
              <ExternalLinkIcon />
            </Button>
            {signIn.startError ? (
              <p className="basis-full text-destructive text-sm" role="alert">
                {errorMessage(signIn.startError)}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          {way === "api-key" ? (
            <Field>
              <FieldLabel htmlFor="ace-provider">Provider</FieldLabel>
              <Select
                value={prov ?? ""}
                onValueChange={(v) => {
                  setProvider(v)
                  setModel(null)
                }}
                disabled={!keyProviders.length}
              >
                <SelectTrigger id="ace-provider" className="w-full">
                  <SelectValue placeholder="No API key yet" />
                </SelectTrigger>
                <SelectContent>
                  {keyProviders.map((p) => (
                    <SelectItem key={p} value={p}>
                      {providerName(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor="ace-model">Model</FieldLabel>
            <ModelPicker id="ace-model" models={models} value={mdl} onChange={setModel} />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={inUse ? "secondary" : "default"}
            disabled={!canApply || apply.isPending}
            onClick={() =>
              prov &&
              mdl &&
              apply.mutate({
                source: way === "claude" ? "claude-account" : "api-key",
                provider: prov,
                model: mdl,
              })
            }
          >
            {apply.isPending ? <Spinner /> : inUse ? <CheckIcon /> : null}
            {inUse ? "In use" : "Use this model"}
          </Button>
          <Button
            variant="outline"
            disabled={!ace || ace.source === "none" || check.checking}
            onClick={check.run}
          >
            {check.checking ? <Spinner /> : <ZapIcon />}
            Test Ace
          </Button>
          {ace?.ready ? (
            <span className="min-w-0 break-words text-muted-foreground text-xs">
              Now: <span className="font-mono">{ace.model}</span> with{" "}
              {onPlan ? "your Claude plan" : `your ${providerName(ace.provider)} key`}
            </span>
          ) : null}
        </div>
        {apply.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(apply.error)}
          </p>
        ) : null}
        <AceCheckResult check={check} />
      </CardContent>
    </Card>
  )
}

function AceCheckResult({ check }: { check: ReturnType<typeof useAceCheck> }) {
  if (check.checking)
    return (
      <p role="status" className="text-muted-foreground text-sm">
        Checking that Ace answers…
      </p>
    )
  if (check.problem)
    return (
      <p role="alert" className="flex items-center gap-2 text-destructive text-sm">
        <CircleXIcon className="size-4 shrink-0" aria-hidden />
        {check.problem}
      </p>
    )
  return check.passed ? (
    <p
      role="status"
      className="flex items-center gap-2 text-emerald-700 text-sm dark:text-emerald-400"
    >
      <CircleCheckIcon className="size-4 shrink-0" aria-hidden />
      Ace answered.
    </p>
  ) : null
}

function SourceOption({ value, title, hint }: { value: string; title: string; hint: string }) {
  const id = `src-${value}`
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50 has-data-checked:border-primary/40 has-data-checked:bg-primary/5"
    >
      <RadioGroupItem id={id} value={value} className="mt-0.5" />
      <span className="grid">
        <span className="font-medium text-sm">{title}</span>
        <span className="text-muted-foreground text-xs">{hint}</span>
      </span>
    </label>
  )
}
