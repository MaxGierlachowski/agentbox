"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box, BoxProgress } from "@workspace/cloud-contract"
import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import { Check, CreditCard, LoaderCircle, Package, Power, Server, X } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useQueryState } from "nuqs"
import { type ReactNode, useEffect, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Notice } from "@/components/field"
import { FlowBar } from "@/components/flow-bar"
import { ConnectionLost, PageError, PageLoading } from "@/components/loading"
import { loginHere } from "@/lib/auth"
import { isDeleting, isPaid, isRestarting } from "@/lib/boxes"
import { BUILD_TIME, SUPPORT_URL } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { clock, dateTime, eur } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { LOCATIONS, SIZES } from "@/lib/plans"
import { useConfig } from "@/lib/use-config"

/** The end of the usual build time, in seconds, and when we admit that it takes longer. */
const FULL_BAR = 10 * 60
const SLOW_AFTER = 12 * 60
/** Stripe's webhook normally lands within seconds; after this we offer the way back to checkout. */
const PAYMENT_WAIT = 30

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
  const emails = useConfig()?.emailConfigured
  const now = useNow()
  const [openedAt] = useState(() => Date.now())
  const box = progress.data?.box
  const ready = box?.state === "ready"

  useEffect(() => {
    if (!ready) return
    queryClient.invalidateQueries({ queryKey: orpc.me.key() })
    const t = setTimeout(() => router.replace("/boxes"), 1_500)
    return () => clearTimeout(t)
  }, [ready, router, queryClient])

  const elsewhere = box ? betterPage(box) : null
  useEffect(() => {
    if (elsewhere) router.replace(elsewhere)
  }, [elsewhere, router])

  useEffect(() => {
    if (progress.isError && isUnauthorized(progress.error)) router.replace(loginHere())
  }, [progress.isError, progress.error, router])

  if (!id)
    return (
      <Shell crumb="Building">
        <PageError message="No box selected." onRetry={() => router.replace("/boxes")} />
      </Shell>
    )
  if (progress.isLoadingError && !isUnauthorized(progress.error))
    return (
      <Shell crumb="Building">
        <PageError
          message={errorMessage(progress.error)}
          onRetry={() => progress.refetch()}
          boxesLink
        />
      </Shell>
    )
  if (!progress.data || !box || elsewhere)
    return (
      <Shell crumb="Building">
        <main className="relative">
          <h1 className="sr-only">Building your box</h1>
          <PageLoading label="Loading your box" />
        </main>
      </Shell>
    )

  const { steps, installing } = progress.data
  const failed = box.state === "failed"
  const building = !failed && isPaid(box.subscription)
  const byId = Object.fromEntries(steps.map((s) => [s.id, s])) as Record<Step["id"], Step>
  const paid = failed || isPaid(box.subscription)
  const paymentStatus: Status = paid ? "done" : "running"
  const end = ready && box.readyAt ? new Date(box.readyAt).getTime() : now
  const elapsed = byId.server.at
    ? Math.max(0, (end - new Date(byId.server.at).getTime()) / 1000)
    : 0
  const trial = box.subscription.status === "trialing"
  const spec = SIZES[box.size]
  const installStatus: Status =
    byId.install.status === "failed" || byId.claim.status === "failed"
      ? "failed"
      : byId.install.status === "done" && byId.claim.status === "done"
        ? "done"
        : byId.install.status === "pending"
          ? "pending"
          : "running"

  return (
    <Shell
      crumb={`${box.name} · ${ready ? "ready" : failed ? "failed" : paid ? "building" : "payment"}`}
    >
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
            {ready
              ? "Ready: "
              : failed
                ? "We could not build "
                : paid
                  ? "Building "
                  : "Confirming your payment"}
            {paid && <Breakable text={box.name} />}
          </h1>
          <p className="text-[15.5px] text-ink-muted">
            {failed
              ? "The build stopped. Build it again or contact support."
              : ready
                ? "Taking you to your boxes."
                : paid
                  ? `Your private VM is coming up in ${LOCATIONS[box.location].city}.`
                  : "Stripe tells us in a few seconds. The build starts on its own after that."}
          </p>
          {!paid && (now - openedAt) / 1000 > PAYMENT_WAIT && (
            <div className="mt-3 flex flex-col items-center gap-3">
              <p className="text-ink-muted text-sm">
                No payment yet. Did you leave the checkout before it was finished?
              </p>
              <ShimmerButton asChild>
                <Link href={`/new?box=${encodeURIComponent(box.id)}`}>Go to checkout</Link>
              </ShimmerButton>
            </div>
          )}
        </div>

        <div className="relative w-full">
          <Connectors
            statuses={
              [
                paymentStatus,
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
              status={paymentStatus}
              title={!paid ? "Payment" : trial ? "Trial started" : "Payment confirmed"}
              note={
                !paid ? "waiting for Stripe" : trial ? "€0 today" : `${eur(spec.priceEur)} / month`
              }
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
              icon={<Package className="size-6" />}
            />
            <Node
              status={byId.ready.status}
              title="Ready for you"
              note="linked to your account"
              icon={<HermesOrb />}
            />
          </ol>
        </div>

        {progress.isError && <ConnectionLost className="w-full" />}
        {box.error && !failed && !ready && (
          <Notice tone="caution" role="status" className="w-full">
            {box.error}
          </Notice>
        )}
        {failed && <BuildAgain box={box} />}

        {paid && (
          <section
            className={cn("grid w-full gap-5", building && "md:grid-cols-[minmax(0,1fr)_300px]")}
          >
            <div className="overflow-hidden rounded-2xl border border-hairline bg-surface-sunken">
              <div className="flex h-[34px] items-center gap-1.5 border-hairline border-b px-3.5 text-ink-faint text-xs">
                <i aria-hidden className="size-[9px] rounded-full bg-hairline-strong" />
                <i aria-hidden className="size-[9px] rounded-full bg-hairline-strong" />
                <i aria-hidden className="size-[9px] rounded-full bg-hairline-strong" />
                <h2 className="ml-2 truncate">
                  {failed ? "Build log" : "Building"} · {box.name}
                </h2>
              </div>
              <ul
                aria-live="polite"
                className="flex flex-col gap-0.5 px-4 py-3.5 font-mono text-[12.5px] text-ink-muted leading-[1.75]"
              >
                {steps.map((s) => (
                  <li key={s.id} className="flex items-center gap-2.5">
                    <StepIcon status={s.status} />
                    <span className={cn(s.status === "pending" && "text-ink-faint")}>
                      {s.label}
                      {s.id === "install" && s.status === "running" && installing && (
                        <span className="text-ink-faint">: {installing}</span>
                      )}
                    </span>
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
            {building && <WhileYouWait elapsed={elapsed} ready={ready} />}
          </section>
        )}
        {building && !ready && (
          <p className="text-center text-[13px] text-ink-muted">
            You can close this tab, the build goes on
            {emails ? " and we email you when it is ready." : ". Come back any time to check."}
          </p>
        )}
        <Link href="/boxes" className="text-[13.5px] text-brand-ink underline underline-offset-4">
          Go to your boxes
        </Link>
      </main>
    </Shell>
  )
}

/** Where a box belongs that has no build to show, or null. */
function betterPage(box: Box) {
  if (isDeleting(box) || isRestarting(box) || ["stopped", "suspended"].includes(box.state))
    return "/boxes"
  if (box.state === "requested" && ["canceled", "unpaid"].includes(box.subscription.status))
    return `/new?box=${encodeURIComponent(box.id)}`
  return null
}

/** The failed build: what went wrong and a fresh start. A box that was in use loses its disk. */
function BuildAgain({ box }: { box: Box }) {
  const queryClient = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const wasReady = box.readyAt !== null
  const retry = useMutation({
    mutationFn: (confirmName?: string) => client.boxes.retry({ id: box.id, confirmName }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.boxes.key() }),
  })
  return (
    <Notice tone="danger" role="alert" className="w-full">
      <p>{box.error ?? "Something went wrong while building your box."}</p>
      <div className="mt-3 flex flex-wrap gap-2.5">
        <ShimmerButton
          loading={retry.isPending}
          onClick={() => (wasReady ? setConfirm(true) : retry.mutate(undefined))}
        >
          Build it again
        </ShimmerButton>
        <ShimmerButton tone="ghost" asChild>
          <a href={SUPPORT_URL}>Contact support</a>
        </ShimmerButton>
      </div>
      {retry.error && !confirm && <p className="mt-2 text-danger">{errorMessage(retry.error)}</p>}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Build ${box.name} again?`}
        description="We build a new server. The disk of the old one is lost: agents, accounts and files on this box cannot be recovered. Write to support first if you need something from it."
        typed={{ expected: box.name, label: "Type the box name to confirm" }}
        confirmLabel="Build it again"
        onConfirm={(typed) => retry.mutateAsync(typed)}
      />
    </Notice>
  )
}

function WhileYouWait({ elapsed, ready }: { elapsed: number; ready: boolean }) {
  const slow = !ready && elapsed > SLOW_AFTER
  const percent = ready ? 100 : Math.min(95, Math.round((elapsed / FULL_BAR) * 100))
  return (
    <div className="flex flex-col gap-3.5">
      <div className="rounded-2xl border border-hairline bg-surface-raised p-[18px]">
        <p className="text-ink-faint text-xs uppercase tracking-[.08em]">Elapsed</p>
        <p className="mt-1 font-[680] text-[44px] tabular-nums leading-tight tracking-[-0.04em]">
          {clock(elapsed)}
        </p>
        <p className="mb-3 text-[13px] text-ink-muted">
          {slow ? (
            <>
              Taking longer than usual. We keep going, or{" "}
              <a href={SUPPORT_URL} className="text-brand-ink underline underline-offset-4">
                contact support
              </a>
              .
            </>
          ) : (
            `Usually ${BUILD_TIME}`
          )}
        </p>
        <div
          role="progressbar"
          aria-label="Build progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1.5 overflow-hidden rounded-full bg-hairline"
        >
          <i
            className="block h-full rounded-full bg-[linear-gradient(90deg,var(--brand),#c4c3ff)] shadow-[0_0_16px_var(--brand-glow)] transition-[width] duration-700"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
      <div className="rounded-2xl border border-hairline-strong border-dashed p-4 text-[13px] text-ink-muted leading-[1.55]">
        <b className="mb-1 block font-semibold text-ink">While you wait</b>
        Have your Claude Pro or Max login ready. Connecting it is the first thing Hermes asks for.
      </div>
    </div>
  )
}

function Shell({ crumb, children }: { crumb: string; children: ReactNode }) {
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <FlowBar crumb={crumb} step={3} />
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
