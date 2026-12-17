"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { BoxProgress } from "@workspace/cloud-contract"
import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import { Box, Check, CreditCard, LoaderCircle, Power, Server, X } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useQueryState } from "nuqs"
import { type ReactNode, useEffect, useState } from "react"
import { Notice } from "@/components/field"
import { FlowBar } from "@/components/flow-bar"
import { PageError, PageLoading } from "@/components/loading"
import { SUPPORT_URL } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { clock, dateTime } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { LOCATIONS, SIZES } from "@/lib/plans"

type Step = BoxProgress["steps"][number]
type Status = Step["status"]

export function Provisioning() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [id] = useQueryState("id")
  const progress = useQuery({
    ...orpc.boxes.progress.queryOptions({ input: { id: id ?? "" } }),
    enabled: Boolean(id),
    refetchInterval: (q) =>
      ["ready", "failed"].includes(q.state.data?.box.state ?? "") ? false : 2_000,
  })
  const billing = useQuery(orpc.billing.get.queryOptions())
  const now = useNow()
  const box = progress.data?.box
  const ready = box?.state === "ready"

  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => router.replace("/boxes"), 1_500)
    return () => clearTimeout(t)
  }, [ready, router])

  useEffect(() => {
    if (progress.isError && isUnauthorized(progress.error)) router.replace("/login")
  }, [progress.isError, progress.error, router])

  const retry = useMutation({
    mutationFn: () => client.boxes.retry({ id: id ?? "" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.boxes.key() }),
  })

  if (!id)
    return (
      <Shell crumb="Building">
        <PageError message="No box selected." onRetry={() => router.replace("/boxes")} />
      </Shell>
    )
  if (progress.isError && !isUnauthorized(progress.error))
    return (
      <Shell crumb="Building">
        <PageError message={errorMessage(progress.error)} onRetry={() => progress.refetch()} />
      </Shell>
    )
  if (!progress.data || !box)
    return (
      <Shell crumb="Building">
        <main className="relative">
          <h1 className="sr-only">Building your box</h1>
          <PageLoading label="Loading your box" />
        </main>
      </Shell>
    )

  const { steps, etaSeconds } = progress.data
  const failed = box.state === "failed"
  const byId = Object.fromEntries(steps.map((s) => [s.id, s])) as Record<Step["id"], Step>
  const started = new Date(byId.server.at ?? box.createdAt).getTime()
  const elapsed = Math.max(
    0,
    ((box.readyAt ? new Date(box.readyAt).getTime() : now) - started) / 1000,
  )
  const total = elapsed + (etaSeconds ?? 0)
  const trialStarted = ["trialing", "active"].includes(billing.data?.status ?? "")
  const spec = SIZES[box.size]
  const installStatus: Status =
    byId.install.status === "failed" || byId.claim.status === "failed"
      ? "failed"
      : byId.claim.status === "done"
        ? "done"
        : byId.install.status === "pending"
          ? "pending"
          : "running"

  return (
    <Shell crumb={`${box.name} · ${ready ? "ready" : failed ? "failed" : "building"}`}>
      <div
        aria-hidden
        className="stage-dots pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_60%_50%_at_50%_35%,#000_20%,transparent_70%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute top-[60px] left-1/2 h-[400px] w-[500px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.3),transparent)]"
      />
      <main className="relative mx-auto flex max-w-[964px] flex-col items-center gap-10 px-5 pt-12 pb-20 sm:gap-12 sm:px-8 lg:gap-[70px] lg:pt-[95px]">
        <div className="flex flex-col items-center gap-2.5 text-center">
          <h1 className="font-[680] text-[28px] leading-tight tracking-display sm:text-4xl">
            {ready ? "Ready: " : failed ? "We could not build " : "Building "}
            <Breakable text={box.host} />
          </h1>
          <p className="text-[15.5px] text-ink-muted">
            {failed
              ? "Nothing is lost. Retry builds the box again from scratch."
              : ready
                ? "Taking you to your boxes."
                : `${trialStarted ? "Your trial is active. " : ""}Your private VM is coming up in ${LOCATIONS[box.location].city}.`}
          </p>
        </div>

        <div className="relative w-full">
          <Connectors
            statuses={
              [
                trialStarted ? "done" : "pending",
                byId.server.status,
                byId.boot.status,
                installStatus,
                byId.ready.status,
              ] as Status[]
            }
          />
          <ol
            aria-label="Build progress"
            className="relative grid w-full grid-cols-5 gap-x-1 sm:gap-x-0"
          >
            <Node
              status={trialStarted ? "done" : "pending"}
              title="Trial started"
              note="€0 today"
              icon={<CreditCard className="size-6" />}
            />
            <Node
              status={byId.server.status}
              title="Server created"
              note={`${spec.vcpu} vCPU · ${spec.ramGb} GB · ${LOCATIONS[box.location].country}`}
              icon={<Server className="size-6" />}
            />
            <Node
              status={byId.boot.status}
              title="System started"
              note="Ubuntu 24.04"
              icon={<Power className="size-6" />}
            />
            <Node
              status={installStatus}
              title="Installing"
              note="Hermes, Paseo, Chrome"
              icon={<Box className="size-6" />}
            />
            <Node
              status={byId.ready.status}
              title="Ready for you"
              note="pre claimed for you"
              icon={<HermesOrb />}
            />
          </ol>
        </div>

        {failed && (
          <Notice tone="danger" role="alert" className="w-full">
            <p>{box.error ?? "Something went wrong while building your box."}</p>
            <div className="mt-3 flex flex-wrap gap-2.5">
              <ShimmerButton loading={retry.isPending} onClick={() => retry.mutate()}>
                Retry
              </ShimmerButton>
              <ShimmerButton tone="ghost" asChild>
                <a href={SUPPORT_URL}>Contact support</a>
              </ShimmerButton>
            </div>
            {retry.error && <p className="mt-2 text-danger">{errorMessage(retry.error)}</p>}
          </Notice>
        )}

        <section className="grid w-full gap-5 md:grid-cols-[1fr_300px]">
          <div className="overflow-hidden rounded-2xl border border-hairline bg-surface-sunken">
            <div className="flex h-[34px] items-center gap-1.5 border-hairline border-b px-3.5 text-ink-faint text-xs">
              <i aria-hidden className="size-[9px] rounded-full bg-hairline-strong" />
              <i aria-hidden className="size-[9px] rounded-full bg-hairline-strong" />
              <i aria-hidden className="size-[9px] rounded-full bg-hairline-strong" />
              <h2 className="ml-2 truncate">agentbox up --claim-token · {box.name}</h2>
            </div>
            <ul
              aria-live="polite"
              className="flex flex-col gap-0.5 px-4 py-3.5 font-mono text-[12.5px] text-ink-muted leading-[1.75]"
            >
              {steps.map((s) => (
                <li key={s.id} className="flex items-center gap-2.5">
                  <StepIcon status={s.status} />
                  <span className={cn(s.status === "pending" && "text-ink-faint")}>{s.label}</span>
                  {s.at && s.status !== "pending" && (
                    <span className="ml-auto hidden text-ink-faint sm:inline">
                      {dateTime(s.at)}
                    </span>
                  )}
                  <span className="sr-only">: {s.status}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col gap-3.5">
            <div className="rounded-2xl border border-hairline bg-surface-raised p-[18px]">
              <p className="text-ink-faint text-xs uppercase tracking-[.08em]">Elapsed</p>
              <p className="mt-1 mb-3 font-[680] text-[44px] tabular-nums leading-tight tracking-[-0.04em]">
                {clock(elapsed)}
                {!ready && !failed && etaSeconds !== null && (
                  <span className="font-medium text-base text-ink-faint tracking-normal">
                    {" "}
                    of about {clock(total)}
                  </span>
                )}
              </p>
              <div
                role="progressbar"
                aria-label="Build progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(ready ? 100 : total ? (elapsed / total) * 100 : 0)}
                className="h-1.5 overflow-hidden rounded-full bg-hairline"
              >
                <i
                  className="block h-full rounded-full bg-[linear-gradient(90deg,var(--brand),#c4c3ff)] shadow-[0_0_16px_var(--brand-glow)] transition-[width] duration-700"
                  style={{
                    width: `${ready ? 100 : total ? Math.min(98, (elapsed / total) * 100) : 5}%`,
                  }}
                />
              </div>
            </div>
            <div className="rounded-2xl border border-hairline-strong border-dashed p-4 text-[13px] text-ink-muted leading-[1.55]">
              <b className="mb-1 block font-semibold text-ink">While you wait</b>
              Have your Claude Pro or Max login ready. Connecting it is the first thing Hermes asks
              for.
            </div>
          </div>
        </section>
        <p className="text-center text-[13px] text-ink-muted md:hidden">
          You can close this tab, we email you when it is ready.
        </p>
        <Link href="/boxes" className="text-[13.5px] text-brand-ink underline underline-offset-4">
          Go to your boxes
        </Link>
      </main>
    </Shell>
  )
}

function Shell({ crumb, children }: { crumb: string; children: ReactNode }) {
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <FlowBar crumb={crumb} note="You can close this tab, we email you when it is ready" />
      {children}
    </div>
  )
}

/** A clock that ticks every second for the elapsed timer. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(t)
  }, [])
  return now
}

const STATUS_TEXT: Record<Status, string> = {
  done: "done",
  running: "in progress",
  failed: "failed",
  pending: "waiting",
}

/** Lines between the nodes; the one leading into the running step carries the animated beam. */
function Connectors({ statuses }: { statuses: Status[] }) {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 hidden h-16 w-full sm:block"
    >
      <defs>
        <linearGradient id="beam" x1="0" x2="1">
          <stop offset="0" stopColor="#34d399" stopOpacity=".2" />
          <stop offset=".6" stopColor="#a3a1ff" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
      </defs>
      {statuses.slice(1).map((to, i) => {
        const x1 = `${14 + 20 * i}%`
        const x2 = `${26 + 20 * i}%`
        const reached = to !== "pending"
        return (
          <g key={i}>
            <line
              x1={x1}
              x2={x2}
              y1="32"
              y2="32"
              stroke={reached ? "rgba(52,211,153,.45)" : "var(--hairline-strong)"}
              strokeDasharray={reached ? undefined : "3 5"}
            />
            {to === "running" && (
              <line
                x1={x1}
                x2={x2}
                y1="32"
                y2="32"
                stroke="url(#beam)"
                strokeWidth="2"
                className="stage-flow"
              />
            )}
          </g>
        )
      })}
    </svg>
  )
}

function Node({
  status,
  title,
  note,
  icon,
}: {
  status: Status
  title: string
  note: string
  icon: ReactNode
}) {
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col items-center gap-2 text-center sm:gap-2.5",
        status === "pending" && "text-ink-muted",
      )}
    >
      <span
        className={cn(
          "flex size-12 items-center justify-center rounded-[14px] border border-hairline-strong bg-surface-raised text-ink-muted shadow-[0_14px_40px_-14px_rgba(0,0,0,.8)] sm:size-16 sm:rounded-[18px] [&_svg]:size-5 sm:[&_svg]:size-6",
          status === "pending" && "opacity-50",
          status === "done" && "border-[rgba(52,211,153,.35)] text-live",
          status === "running" &&
            "border-brand text-brand-ink shadow-[0_0_0_6px_rgba(124,122,255,.12),0_0_50px_-6px_var(--brand-glow)]",
          status === "failed" && "border-danger text-danger",
        )}
      >
        {icon}
      </span>
      <span className="font-[550] text-[11.5px] leading-tight sm:text-[13.5px]">{title}</span>
      <span className="-mt-1.5 hidden text-ink-faint text-xs sm:block">{note}</span>
      <span className="sr-only">{STATUS_TEXT[status]}</span>
    </li>
  )
}

function StepIcon({ status }: { status: Status }) {
  if (status === "done") return <Check aria-hidden className="size-3.5 shrink-0 text-live" />
  if (status === "failed") return <X aria-hidden className="size-3.5 shrink-0 text-danger" />
  if (status === "running")
    return (
      <LoaderCircle
        aria-hidden
        className="size-3.5 shrink-0 animate-spin text-brand-ink motion-reduce:animate-none"
      />
    )
  return (
    <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
      <i className="size-1 rounded-full bg-ink-faint" />
    </span>
  )
}

/** A host name that may wrap after its dots and dashes, never inside a word. */
function Breakable({ text }: { text: string }) {
  const parts = text.split(/(?<=[.-])/)
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <wbr />}
        </span>
      ))}
    </>
  )
}
