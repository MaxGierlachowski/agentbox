"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { RoleId } from "@workspace/contract"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { Textarea } from "@workspace/ui/components/textarea"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { SuggestionChip } from "@workspace/ui/composites/onboarding/suggestion-chip"
import {
  ArrowRightIcon,
  BotIcon,
  CheckIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyRoundIcon,
  SmartphoneIcon,
} from "lucide-react"
import { type ReactNode, useState } from "react"
import { CliLoginCard } from "@/components/connect-cards"
import { InstallStatus } from "@/components/install-status"
import { PairDialog } from "@/components/pair-device"
import { ACE_RULES, rulesIn, withRules } from "@/lib/ace-rules"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"

/** Works on every box, without any account. */
const ANY_TASK = "Give me a short tour of this box and three things you could do for me today."

/** Work that has no use for code repositories. */
const NO_CODE: RoleId[] = ["manager", "founder-ops", "support", "designer-marketer"]

const toggle = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item]

/** Last screen: a few questions to tap through. None is needed to open Agentbox. */
export function ApplyStep() {
  const w = useWizard()
  const queryClient = useQueryClient()
  const { roles, firstTask, firstTaskAlternatives } = w.state
  const { repos, rules, task } = w.answers
  const [pairing, setPairing] = useState(false)
  const soul = useQuery(orpc.soul.get.queryOptions())
  const saveSoul = useMutation(
    orpc.soul.save.mutationOptions({
      onSuccess: (s) => queryClient.setQueryData(orpc.soul.get.queryKey(), s),
    }),
  )
  const clone = useMutation(orpc.repos.clone.mutationOptions())
  const busy = w.busy || saveSoul.isPending || clone.isPending
  const code = !roles.length || roles.some((r) => !NO_CODE.includes(r))
  const picked = rules ?? rulesIn(soul.data?.markdown ?? "")

  const repoName = repos[0]?.replace(/^.*[/:]/, "").replace(/\.git$/, "")
  const ideas = [
    ...(repoName ? [`Look through ${repoName} and suggest three things worth improving.`] : []),
    ...[firstTask, ...firstTaskAlternatives].filter(Boolean),
  ]
  if (!ideas.length) ideas.push(ANY_TASK)

  async function start() {
    try {
      if (rules && soul.data)
        await saveSoul.mutateAsync({ markdown: withRules(soul.data.markdown, rules) })
      if (repos.length) await clone.mutateAsync({ repos })
    } catch (err) {
      toast.error("Could not save your answers", { description: errorMessage(err) })
      return
    }
    await w.openHermes(task.trim())
  }

  const later = [
    ...(code
      ? []
      : [{ label: "Connect accounts", icon: GitBranchIcon, open: () => w.goto("accounts") }]),
    { label: "Pair your phone", icon: SmartphoneIcon, open: () => setPairing(true) },
    { label: "Extra assistants", icon: BotIcon, open: () => w.goto("agents") },
    { label: "Browser logins", icon: GlobeIcon, open: () => w.goto("browser") },
    { label: "AI accounts", icon: KeyRoundIcon, open: () => w.goto("ai") },
  ]

  return (
    <section
      aria-labelledby="handoff-title"
      className="mx-auto flex w-full max-w-[720px] flex-col items-center px-4 pt-8 pb-16"
    >
      <h1
        id="handoff-title"
        className="ob-display text-center font-semibold text-4xl leading-[1.05] sm:text-5xl"
      >
        Your box is ready.
      </h1>
      <p className="mt-3 text-balance text-center text-ob-ink-muted leading-relaxed sm:text-lg">
        Tap what fits, or just open Agentbox. You can change all of it later.
      </p>

      <BeamCard className="mt-6 w-full space-y-6">
        {code ? (
          <Question title="Which repositories should your agents work on?">
            <RepoChoice />
          </Question>
        ) : null}

        <Question title="How should Ace work?">
          <div className="flex flex-wrap gap-2">
            {ACE_RULES.map(({ label, line }) => (
              <Choice
                key={line}
                on={picked.includes(line)}
                disabled={!soul.data}
                onClick={() => w.setAnswers({ rules: toggle(picked, line) })}
              >
                {label}
              </Choice>
            ))}
          </div>
        </Question>

        <Question title="Should Ace start with something?">
          <div className="flex flex-wrap gap-2">
            {[...new Set(ideas)].slice(0, 4).map((idea) => (
              <Choice
                key={idea}
                on={idea === task}
                onClick={() => w.setAnswers({ task: idea === task ? "" : idea })}
              >
                {idea}
              </Choice>
            ))}
          </div>
          <Textarea
            aria-label="First task"
            placeholder="Or write your own first task"
            value={task}
            onChange={(e) => w.setAnswers({ task: e.target.value })}
            className="min-h-16 border-ob-hairline-strong bg-ob-surface-sunken text-ob-ink leading-relaxed md:text-[15px] dark:bg-ob-surface-sunken"
          />
        </Question>

        <div className="flex flex-wrap items-center justify-end gap-3 border-ob-hairline border-t pt-5">
          <p className="min-w-48 flex-1 text-ob-ink-muted text-xs">
            {task.trim()
              ? "Agentbox opens with this task. Nothing is sent until you press Send."
              : "Nothing picked? That is fine, Ace is ready anyway."}
          </p>
          <ShimmerButton
            className="w-full sm:w-auto"
            onClick={() => void start()}
            disabled={busy}
            data-testid="continue"
          >
            {busy ? <Spinner /> : null}
            {task.trim() ? "Open with this task" : "Open Agentbox"}
            <ArrowRightIcon />
          </ShimmerButton>
        </div>
      </BeamCard>

      <div className="mt-4 w-full px-1">
        <InstallStatus
          selection={w.state.selection}
          lastRunId={w.state.applyRunId}
          onRun={(id) => void w.save({ applyRunId: id }).catch(() => {})}
          onConnect={() => w.goto("accounts")}
        />
      </div>

      <nav aria-labelledby="later-title" className="mt-8 w-full">
        <h2 id="later-title" className="text-center text-ob-ink-muted text-sm">
          More to set up, now or any time later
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

function Question({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="font-semibold text-[17px] text-ob-ink tracking-tight">{title}</legend>
      {children}
    </fieldset>
  )
}

/** An answer that can be tapped on and off. */
function Choice({
  on,
  children,
  ...props
}: { on: boolean } & React.ComponentProps<typeof SuggestionChip>) {
  return (
    <SuggestionChip
      aria-pressed={on}
      className="h-auto min-h-9 gap-1.5 rounded-2xl py-1.5 text-left aria-pressed:border-ob-brand aria-pressed:bg-ob-brand-soft"
      {...props}
    >
      {on ? <CheckIcon className="size-3.5 shrink-0 text-ob-brand-ink" aria-hidden /> : null}
      {children}
    </SuggestionChip>
  )
}

/** The latest repositories to tap, or the GitHub sign-in when nothing is connected yet. */
function RepoChoice() {
  const w = useWizard()
  const { repos: picked } = w.answers
  const clis = useQuery(orpc.clis.status.queryOptions())
  const authed = (id: string) => clis.data?.some((c) => c.id === id && c.authed)
  const host = authed("gh") ? "github.com" : authed("glab") ? "gitlab.com" : null
  const repos = useQuery({
    ...orpc.repos.list.queryOptions({ input: { host: host ?? "github.com" } }),
    enabled: host !== null,
  })
  const latest = [...(repos.data ?? [])]
    .sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""))
    .slice(0, 6)
  const more = (label: string) => (
    <Button
      variant="link"
      size="sm"
      className="h-8 p-0 text-ob-brand-ink"
      onClick={() => w.goto("repos")}
    >
      {label}
    </Button>
  )

  if (!clis.data || (host && repos.isPending)) return <Skeleton className="h-9 w-full" />
  if (!host)
    return (
      <>
        <CliLoginCard cli="gh" />
        {more("Use GitLab instead")}
      </>
    )
  return (
    <>
      {repos.isError ? (
        <p className="text-ob-ink-muted text-sm" role="alert">
          Could not load your repositories.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {latest.map((r) => (
          <Choice
            key={r.sshUrl}
            on={r.cloned || picked.includes(r.sshUrl)}
            disabled={r.cloned}
            onClick={() => w.setAnswers({ repos: toggle(picked, r.sshUrl) })}
          >
            {r.fullName}
          </Choice>
        ))}
      </div>
      {more("Show all repositories")}
    </>
  )
}
