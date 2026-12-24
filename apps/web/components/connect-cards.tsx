"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { CatalogHit, LoginFlow } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import { Field, FieldDescription, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { TierBadge } from "@workspace/ui/composites/catalog-item"
import { DeviceFlowCard, type DeviceFlowState } from "@workspace/ui/composites/device-flow-card"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  KeyRoundIcon,
  PlugZapIcon,
} from "lucide-react"
import { type FormEvent, useEffect, useEffectEvent, useState } from "react"
import { PasswordInput } from "@/components/password-field"
import { useToolkit } from "@/lib/catalog"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"
import { useLoginFlow } from "@/lib/use-login-flow"
import { BrowserFrame } from "./browser-frame"

// ---------------------------------------------------------------------------------------------
// gh / glab device flows

const CLI_META = {
  gh: { title: "GitHub", defaultHost: "github.com" },
  glab: { title: "GitLab", defaultHost: "gitlab.com" },
} as const

function GitHubMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden fill="currentColor">
      <path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.2-3.1-.1-.4-.5-1.6.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.6 18.3 5 18.3 5c.7 1.6.3 2.8.1 3.2.8.8 1.2 1.9 1.2 3.1 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z" />
    </svg>
  )
}

function GitLabMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden fill="currentColor">
      <path d="m23.6 9.6-.03-.09-3.25-8.48a.85.85 0 0 0-1.62.06l-2.2 6.72H7.5L5.3 1.09a.85.85 0 0 0-1.62-.06L.43 9.5l-.03.09a6.03 6.03 0 0 0 2 6.97l.01.01.03.02 4.95 3.71 2.45 1.85 1.49 1.13a1 1 0 0 0 1.21 0l1.49-1.13 2.45-1.85 4.98-3.73.01-.01a6.03 6.03 0 0 0 2-6.96Z" />
    </svg>
  )
}

export function CliLoginCard({ cli }: { cli: "gh" | "glab" }) {
  const meta = CLI_META[cli]
  const queryClient = useQueryClient()
  const [flowStart, setFlowStart] = useState<LoginFlow | null>(null)
  const [host, setHost] = useState<string>(meta.defaultHost)
  const status = useQuery({
    ...orpc.clis.status.queryOptions(),
    refetchInterval: (q) => (q.state.data?.find((c) => c.id === cli)?.installed ? false : 2000),
  })
  const s = status.data?.find((c) => c.id === cli)
  // A sign-in from before a reload goes on with the same code.
  const active = flowStart ?? s?.flow ?? null
  const flow = useLoginFlow(active?.flowId ?? null, active)
  const start = useMutation(
    orpc.clis.authStart.mutationOptions({
      onSuccess: setFlowStart,
      onError: (e) =>
        toast.error(`Could not start the ${meta.title} sign-in`, { description: errorMessage(e) }),
    }),
  )
  const cancel = useMutation(
    orpc.flows.cancel.mutationOptions({ onSettled: () => void flow.refetch() }),
  )
  const f = flow.data

  const flowDone = f?.state === "done"
  useEffect(() => {
    if (!flowDone) return
    // The sign-in also sets the git identity and finishes connectors that waited for it.
    for (const queryKey of [orpc.clis.key(), orpc.git.key(), orpc.toolkit.key(), orpc.repos.key()])
      void queryClient.invalidateQueries({ queryKey })
  }, [flowDone, queryClient])

  let state: DeviceFlowState = "idle"
  if (!s?.installed) state = "unavailable"
  else if (s.authed) state = "done"
  else if (start.isPending) state = "starting"
  // The box forgets a sign-in when its code runs out.
  else if (flow.isError) state = "error"
  else if (f) state = f.state
  const expired = flow.isError || /expired/i.test(f?.message ?? "")

  return (
    <DeviceFlowCard
      title={meta.title}
      description={
        s?.authed
          ? `Your agents can use your repositories on ${s.host}.`
          : "Lets your agents clone your repositories and work with issues and pull requests."
      }
      icon={cli === "gh" ? <GitHubMark /> : <GitLabMark />}
      state={state}
      code={f?.code}
      url={f?.url}
      user={s?.user ?? f?.user}
      message={
        state === "unavailable"
          ? s
            ? `Preparing ${meta.title} on the box…`
            : "Checking…"
          : state === "error"
            ? expired
              ? "This code has expired."
              : "The sign in did not finish."
            : null
      }
      startLabel={`Sign in to ${meta.title}`}
      retryLabel={expired ? "Get a new one" : "Try again"}
      onStart={() => start.mutate({ cli, host: host === meta.defaultHost ? undefined : host })}
      onCancel={f ? () => cancel.mutate({ flowId: f.flowId }) : undefined}
      footer={state === "done" ? null : <TokenFallback cli={cli} host={host} setHost={setHost} />}
    />
  )
}

function TokenFallback({
  cli,
  host,
  setHost,
}: {
  cli: "gh" | "glab"
  host: string
  setHost: (h: string) => void
}) {
  const queryClient = useQueryClient()
  const [token, setToken] = useState("")
  const save = useMutation(
    orpc.clis.setToken.mutationOptions({
      onSuccess: () => {
        setToken("")
        void queryClient.invalidateQueries({ queryKey: orpc.clis.key() })
      },
    }),
  )
  return (
    <Collapsible className="border-t pt-3">
      <CollapsibleTrigger className="group flex items-center gap-1 rounded text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        {cli === "glab"
          ? "Self-hosted GitLab or a personal access token"
          : "Use a personal access token instead"}
        <ChevronDownIcon className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (token.length >= 8) save.mutate({ cli, host, token })
          }}
        >
          <Field>
            <FieldLabel htmlFor={`${cli}-host`}>Host</FieldLabel>
            <Input
              id={`${cli}-host`}
              value={host}
              onChange={(e) => setHost(e.target.value.trim())}
            />
            {cli === "glab" ? (
              <FieldDescription>Device sign-in needs GitLab 17.9 or newer.</FieldDescription>
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`${cli}-token`}>Token</FieldLabel>
            <PasswordInput
              id={`${cli}-token`}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
              className="font-mono"
            />
          </Field>
          <div className="flex items-center gap-3 sm:col-span-2">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={token.length < 8 || save.isPending}
            >
              {save.isPending ? <Spinner /> : null}
              Save token
            </Button>
            {save.isError ? (
              <span className="text-destructive text-xs" role="alert">
                {errorMessage(save.error)}
              </span>
            ) : null}
          </div>
        </form>
      </CollapsibleContent>
    </Collapsible>
  )
}

// ---------------------------------------------------------------------------------------------
// Catalog items with env (API keys) or OAuth

interface EnvVar {
  name: string
  secret: boolean
  required?: boolean
  help_url?: string
  description?: string
}
export interface ItemDetail {
  auth?: { type: "none" | "api_key" | "oauth" | "device" | "derived"; from?: string }
  env?: EnvVar[]
  notes?: string
}
export const asDetail = (d: unknown): ItemDetail =>
  d && typeof d === "object" ? (d as ItemDetail) : {}

function ItemHeader({ hit, icon }: { hit: CatalogHit; icon: React.ReactNode }) {
  return (
    <header className="flex items-start gap-3">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background [&_svg]:size-4">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="flex flex-wrap items-center gap-1.5 font-medium leading-tight">
          {hit.name}
          <TierBadge tier={hit.tier} />
        </h3>
        <p className="mt-0.5 text-muted-foreground text-sm">{hit.summary}</p>
      </div>
    </header>
  )
}

/**
 * Values for an item's env (API keys …). They go straight to the server with an install of
 * that item and are never shown again.
 */
export function EnvCard({ hit, env, done }: { hit: CatalogHit; env: EnvVar[]; done: boolean }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [runId, setRunId] = useState<string | null>(null)
  const toolkit = useToolkit()
  const queryClient = useQueryClient()
  const apply = useMutation(
    orpc.toolkit.apply.mutationOptions({
      onSuccess: (r) => {
        setValues({})
        setRunId(r.id)
        return queryClient.invalidateQueries({ queryKey: orpc.toolkit.key() })
      },
    }),
  )
  // The item may have joined a longer install, so its own state counts, not the end of the run.
  const installing = apply.isPending || (runId !== null && toolkit.data?.run?.id === runId)
  const failed =
    runId !== null &&
    !installing &&
    toolkit.data?.issues.some((i) => i.id === hit.id && i.state === "failed")
  const missing = env.filter((v) => v.required !== false && !values[v.name]?.trim())
  const saved = done

  return (
    <section
      aria-label={hit.name}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 data-[done=true]:border-emerald-600/30 sm:p-5"
      data-done={saved}
    >
      <ItemHeader hit={hit} icon={<KeyRoundIcon />} />
      {saved ? (
        <p className="flex items-center gap-1.5 font-medium text-emerald-700 text-sm dark:text-emerald-400">
          <CircleCheckIcon className="size-4" aria-hidden />
          Saved and installed
        </p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (missing.length) return
            const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()))
            apply.mutate({ add: [hit.id], remove: [], env: { [hit.id]: clean } })
          }}
        >
          {env.map((v) => {
            const id = `${hit.id}-${v.name}`
            const props = {
              id,
              value: values[v.name] ?? "",
              onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                setValues((s) => ({ ...s, [v.name]: e.target.value })),
              autoComplete: "off",
              spellCheck: false,
              className: "font-mono",
            }
            return (
              <Field key={v.name}>
                <div className="flex items-baseline justify-between gap-2">
                  <FieldLabel htmlFor={id} className="font-mono text-xs">
                    {v.name}
                    {v.required === false ? (
                      <span className="font-sans text-muted-foreground"> (optional)</span>
                    ) : null}
                  </FieldLabel>
                  {v.help_url ? (
                    <a
                      href={v.help_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
                    >
                      Get it
                      <ExternalLinkIcon className="size-3" aria-hidden />
                    </a>
                  ) : null}
                </div>
                {v.secret ? <PasswordInput {...props} /> : <Input {...props} />}
                {v.description ? <FieldDescription>{v.description}</FieldDescription> : null}
              </Field>
            )
          })}
          <div className="flex items-center gap-3">
            <Button type="submit" variant="outline" disabled={missing.length > 0 || installing}>
              {installing ? <Spinner /> : null}
              Save &amp; install
            </Button>
            {apply.isError ? (
              <span className="text-destructive text-sm" role="alert">
                {errorMessage(apply.error)}
              </span>
            ) : failed ? (
              <span className="text-destructive text-sm" role="alert">
                This could not be installed. Check the value and try again.
              </span>
            ) : (
              <span className="text-muted-foreground text-xs">
                Stored encrypted; never shown again.
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  )
}

/**
 * OAuth connector (Linear, Notion …): the consent page opens inside the box's browser, so the
 * callback lands on the box. Installs the item first when needed.
 */
export function OAuthCard({ hit }: { hit: CatalogHit }) {
  const queryClient = useQueryClient()
  const toolkit = useToolkit()
  const [wanted, setWanted] = useState(false)
  const [flowStart, setFlowStart] = useState<LoginFlow | null>(null)
  const flow = useLoginFlow(flowStart?.flowId ?? null, flowStart)
  const connect = useMutation(
    orpc.toolkit.connect.mutationOptions({
      onSuccess: setFlowStart,
      onError: (e) =>
        toast.error(`Could not connect ${hit.name}`, { description: errorMessage(e) }),
    }),
  )
  const install = useMutation(
    orpc.toolkit.apply.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.toolkit.key() }),
      onError: (e) => {
        setWanted(false)
        toast.error(`Could not install ${hit.name}`, { description: errorMessage(e) })
      },
    }),
  )
  const installed = toolkit.data?.installed.mcps.includes(hit.id) ?? false
  const stuck = toolkit.data?.issues.find((i) => i.id === hit.id)
  const installing = wanted && !installed && !stuck
  const f = flow.data
  const connected = toolkit.data?.connected.includes(hit.id) || f?.state === "done"
  const waiting = !connected && !flow.isError && (f?.state === "waiting" || f?.state === "starting")
  const failed = !waiting && (flow.isError || f?.state === "error" || f?.state === "cancelled")

  // "Connect" on an item that was not there yet goes on by itself once it is installed.
  const signIn = useEffectEvent(() => connect.mutate({ id: hit.id }))
  useEffect(() => {
    if (wanted && installed) signIn()
  }, [wanted, installed])

  const start = () => {
    if (installed) return connect.mutate({ id: hit.id })
    setWanted(true)
    install.mutate({ add: [hit.id], remove: [] })
  }

  return (
    <section
      aria-label={hit.name}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 data-[done=true]:border-emerald-600/30 sm:p-5"
      data-done={connected}
    >
      <ItemHeader hit={hit} icon={<PlugZapIcon />} />
      {connected ? (
        <p
          className="flex items-center gap-1.5 font-medium text-emerald-700 text-sm dark:text-emerald-400"
          aria-live="polite"
        >
          <CircleCheckIcon className="size-4" aria-hidden />
          Connected
        </p>
      ) : waiting ? (
        <div className="space-y-3" aria-live="polite">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Spinner className="size-4" />
            Finish signing in in the box browser below.
          </p>
          <BrowserFrame className="h-[28rem]" />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={start} disabled={installing || connect.isPending}>
            {installing || connect.isPending ? <Spinner /> : null}
            {installing ? "Installing…" : `Connect ${hit.name}`}
          </Button>
          {failed ? (
            <span className="text-destructive text-sm" role="alert">
              The sign in did not finish. Try again.
            </span>
          ) : stuck && !installing ? (
            <span className="text-destructive text-sm" role="alert">
              {stuck.message}
            </span>
          ) : (
            <span className="text-muted-foreground text-xs">
              Opens the sign-in page in the box's browser.
            </span>
          )}
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------------------------
// git identity

/** The commit identity form: prefilled from the box or the owner, saved with the button or by `save`. */
export function useGitIdentity() {
  const queryClient = useQueryClient()
  const identity = useQuery(orpc.git.identity.queryOptions())
  const me = useQuery(orpc.auth.me.queryOptions())
  const [draft, setDraft] = useState<{ name?: string; email?: string }>({})
  const name = draft.name ?? identity.data?.name ?? me.data?.name ?? ""
  const email =
    draft.email ?? identity.data?.email ?? (me.data?.login.includes("@") ? me.data.login : "")
  const mutation = useMutation(
    orpc.git.setIdentity.mutationOptions({
      onSuccess: (d) => {
        queryClient.setQueryData(orpc.git.identity.queryKey(), d)
        setDraft({})
      },
      onError: (e) =>
        toast.error("Could not save the commit name", { description: errorMessage(e) }),
    }),
  )
  const dirty = name !== (identity.data?.name ?? "") || email !== (identity.data?.email ?? "")
  const valid = !identity.isPending && name.trim() !== "" && email.includes("@")
  return {
    name,
    email,
    setName: (v: string) => setDraft((d) => ({ ...d, name: v })),
    setEmail: (v: string) => setDraft((d) => ({ ...d, email: v })),
    canSave: dirty && valid,
    saved: Boolean(identity.data) && !dirty,
    saving: mutation.isPending,
    save: () => mutation.mutateAsync({ name: name.trim(), email: email.trim() }),
  }
}

export function GitIdentityCard({ identity }: { identity: ReturnType<typeof useGitIdentity> }) {
  return (
    <section aria-labelledby="git-identity" className="rounded-xl border bg-card p-4 sm:p-5">
      <header className="mb-4 flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background">
          <GitBranchIcon className="size-4" aria-hidden />
        </div>
        <div>
          <h3 id="git-identity" className="font-medium leading-tight">
            Git identity
          </h3>
          <p className="mt-0.5 text-muted-foreground text-sm">
            Name and email on commits made by your agents.
          </p>
        </div>
      </header>
      <form
        className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(ev: FormEvent) => {
          ev.preventDefault()
          if (identity.canSave) void identity.save().catch(() => {})
        }}
      >
        <Field>
          <FieldLabel htmlFor="git-name">Name</FieldLabel>
          <Input
            id="git-name"
            value={identity.name}
            onChange={(ev) => identity.setName(ev.target.value)}
            autoComplete="name"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="git-email">Email</FieldLabel>
          <Input
            id="git-email"
            type="email"
            value={identity.email}
            onChange={(ev) => identity.setEmail(ev.target.value)}
            autoComplete="email"
          />
        </Field>
        <Button type="submit" variant="outline" disabled={!identity.canSave || identity.saving}>
          {identity.saving ? <Spinner /> : identity.saved ? <CircleCheckIcon /> : null}
          {identity.saved ? "Saved" : "Save"}
        </Button>
      </form>
    </section>
  )
}
