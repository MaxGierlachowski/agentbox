"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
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
import {
  isDeleting,
  isPaid,
  isRestarting,
  minutes,
  timeLeft,
  useBuild,
  useOpenBox,
} from "@/lib/boxes"
import { BUILD_TIME, DEMO_URL, SUPPORT_URL } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { clock, eur, locationLabel, longDate } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { SIZES } from "@/lib/plans"
import { useConfig } from "@/lib/use-config"
import { NotifyWhenReady } from "./notify-when-ready"

/** When we admit that a build takes longer than usual, in seconds. */
const SLOW_AFTER = 6 * 60
/** Stripe's webhook normally lands within seconds; after this we offer a way out. */
const PAYMENT_WAIT = 2 * 60

type Step = BoxProgress["steps"][number]
type Status = Step["status"]

export function Provisioning() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [id] = useQueryState("id")
  // Set by the checkout on its way back.
  const [checkoutSession] = useQueryState("session_id")
  const progress = useBuild(id)
  const emails = useConfig()?.emailConfigured
  const now = useNow()
  const [openedAt] = useState(() => Date.now())
  const box = progress.data?.box
  const ready = box?.state === "ready"

  useEffect(() => {
    if (ready) queryClient.invalidateQueries({ queryKey: orpc.me.key() })
  }, [ready, queryClient])

  const elsewhere = box ? betterPage(box) : null
  useEffect(() => {
    if (elsewhere) router.replace(elsewhere)
  }, [elsewhere, router])

  useEffect(() => {
    if (progress.isError && isUnauthorized(progress.error)) router.replace(loginHere())
  }, [progress.isError, progress.error, router])

  const title = progress.data && !elsewhere ? tabTitle(progress.data) : null
  useEffect(() => {
    if (title) document.title = title
  }, [title])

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

  const { steps, installing, etaSeconds } = progress.data
  const failed = box.state === "failed"
  const building = !failed && !ready && isPaid(box.subscription)
  const byId = Object.fromEntries(steps.map((s) => [s.id, s])) as Record<Step["id"], Step>
  const paid = failed || isPaid(box.subscription)
  const paymentStatus: Status = paid ? "done" : "running"
  const elapsed = byId.server.at
    ? Math.max(0, (now - new Date(byId.server.at).getTime()) / 1000)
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
      boxId={box.id}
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
              ? "The build stopped. You can build it again right away."
              : ready
                ? box.setup.onboardingComplete
                  ? "Your box is up and running."
                  : "Three short steps, then Ace starts working for you."
                : paid
                  ? `Your private server is coming up in ${locationLabel(box.location)}.`
                  : "Stripe tells us in a few seconds. The build starts on its own after that."}
          </p>
          {ready && <OpenBox box={box} />}
          {!paid && (now - openedAt) / 1000 > PAYMENT_WAIT && (
            <PaymentLate box={box} fromCheckout={checkoutSession !== null} />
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
              title={NODE_TITLES.server[byId.server.status]}
              note={`${spec.vcpu} vCPU · ${spec.ramGb} GB`}
              icon={<Server className="size-6" />}
            />
            <Node
              status={byId.boot.status}
              title={NODE_TITLES.system[byId.boot.status]}
              note="Ubuntu 24.04"
              icon={<Power className="size-6" />}
            />
            <Node
              status={installStatus}
              title={NODE_TITLES.install[installStatus]}
              note="Ace, coding agents, Chrome"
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
            <div className="rounded-2xl border border-hairline bg-surface-raised p-[18px] sm:p-6">
              <h2 className="font-[650] text-[17px] tracking-[-0.01em]">
                {building ? "What is happening" : failed ? "What happened" : "All done"}
              </h2>
              <ul
                aria-live="polite"
                className="mt-4 flex flex-col gap-3.5 text-[15px] leading-snug"
              >
                {steps.map(({ id, status }) => (
                  <li key={id} className="flex gap-3">
                    <StepIcon status={status} />
                    <div className={cn(status === "pending" && "text-ink-faint")}>
                      {STEP_TEXT[id][status === "pending" ? "running" : status]}
                      <span className="sr-only">: {STATUS_TEXT[status]}</span>
                      {status === "running" && (
                        <p className="mt-1 text-[13.5px] text-ink-muted">
                          {id === "install" && installing
                            ? `Right now: ${installing}.`
                            : STEP_TEXT[id].hint}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            {building && <WhileYouWait elapsed={elapsed} etaSeconds={etaSeconds} />}
          </section>
        )}
        <div className="flex flex-col items-center gap-3 text-center text-[13px] text-ink-muted">
          {building && (
            <p>
              You can close this tab, the build goes on
              {emails ? " and we email you when it is ready." : ". Come back any time to check."}
            </p>
          )}
          {/* Stays mounted when the build ends: that is when it speaks up. */}
          <NotifyWhenReady box={box} building={building} />
          <Link href="/boxes" className="text-[13.5px] text-brand-ink underline underline-offset-4">
            Go to your boxes
          </Link>
        </div>
      </main>
    </Shell>
  )
}

const tabTitle = ({ box, etaSeconds }: BoxProgress) => {
  const state =
    box.state === "ready"
      ? "Ready"
      : box.state === "failed"
        ? "Build stopped"
        : !isPaid(box.subscription)
          ? "Confirming payment"
          : etaSeconds !== null
            ? `${minutes(etaSeconds)} min left`
            : "Building"
  return `${state} · ${box.name}`
}

const NODE_TITLES: Record<"server" | "system" | "install", Record<Status, string>> = {
  server: {
    pending: "Create server",
    running: "Creating server",
    done: "Server created",
    failed: "No server",
  },
  system: {
    pending: "Start system",
    running: "Starting system",
    done: "System started",
    failed: "System did not start",
  },
  install: {
    pending: "Install",
    running: "Installing",
    done: "Installed",
    failed: "Install stopped",
  },
}

/** The build in everyday words, for people who never set up a server. */
const STEP_TEXT: Record<
  Step["id"],
  { running: string; done: string; failed: string; hint?: string }
> = {
  server: {
    running: "Getting your own private computer",
    done: "Your private computer is reserved",
    failed: "We could not get a private computer for you",
    hint: "It runs in a data center, so yours can stay off.",
  },
  boot: {
    running: "Switching it on",
    done: "It is switched on",
    failed: "It did not switch on",
    hint: "The first start takes a moment.",
  },
  install: {
    running: "Setting up your assistant and tools",
    done: "Your assistant and tools are set up",
    failed: "Setting up your assistant and tools stopped",
    hint: "Ace, your coding agents and your browser.",
  },
  claim: {
    running: "Connecting it to your account",
    done: "Connected to your account",
    failed: "It could not be connected to your account",
  },
  ready: {
    running: "Ready for you",
    done: "Ready for you",
    failed: "It did not get ready",
  },
}

/** The way into a finished box. */
function OpenBox({ box }: { box: Box }) {
  const open = useOpenBox(box.id)
  return (
    <div className="mt-4 flex flex-col items-center gap-2">
      <ShimmerButton
        size="lg"
        arrow
        loading={open.isPending || open.isSuccess}
        disabled={!box.openable}
        onClick={() => open.mutate(undefined)}
      >
        {box.setup.onboardingComplete ? "Open" : "Start setup"}
      </ShimmerButton>
      {!box.openable && (
        <p role="status" className="text-[12.5px] text-ink-muted">
          Getting the connection ready
        </p>
      )}
    </div>
  )
}

/** Stripe has not told us about a payment. Someone who finished the checkout must not pay twice. */
function PaymentLate({ box, fromCheckout }: { box: Box; fromCheckout: boolean }) {
  return (
    <div role="status" className="mt-3 flex flex-col items-center gap-3">
      <p className="max-w-md text-ink-muted text-sm">
        {fromCheckout
          ? "This takes longer than usual. You do not need to pay again, we keep checking."
          : "No payment yet. Did you leave the checkout before it was finished?"}
      </p>
      <ShimmerButton asChild tone={fromCheckout ? "ghost" : "brand"}>
        {fromCheckout ? (
          <a href={SUPPORT_URL}>Contact support</a>
        ) : (
          <Link href={`/new?box=${encodeURIComponent(box.id)}`}>Go to checkout</Link>
        )}
      </ShimmerButton>
    </div>
  )
}

/** Where a box belongs that has no build to show, or null. */
function betterPage(box: Box) {
  if (
    isDeleting(box) ||
    isRestarting(box) ||
    box.desiredState === "stopped" ||
    ["stopped", "suspended"].includes(box.state)
  )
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
      <p className="mt-1 text-ink-muted">{failedBilling(box)}</p>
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

/** What a failed build means for the payment. */
function failedBilling({ subscription: sub }: Box) {
  if (sub.status === "trialing")
    return `Nothing was charged. ${sub.trialEndsAt ? `Your trial runs until ${longDate(sub.trialEndsAt)}. ` : ""}Delete the box before it ends and you pay nothing.`
  if (isPaid(sub)) return "Your subscription keeps running. Building it again costs nothing extra."
  return "Your subscription ended, so nothing more is charged."
}

function WhileYouWait({ elapsed, etaSeconds }: { elapsed: number; etaSeconds: number | null }) {
  const planForAce = useConfig()?.planForAce
  const slow = elapsed > SLOW_AFTER
  const percent =
    etaSeconds === null ? 95 : Math.min(95, Math.round((elapsed / (elapsed + etaSeconds)) * 100))
  return (
    <div className="flex flex-col gap-3.5">
      <div className="rounded-2xl border border-hairline bg-surface-raised p-[18px]">
        <p className="font-[650] text-[22px] leading-tight tracking-[-0.02em]">
          {slow
            ? "Taking longer than usual"
            : etaSeconds === null
              ? "Almost done"
              : timeLeft(etaSeconds)}
        </p>
        <p className="mt-1.5 mb-3 text-[13px] text-ink-muted tabular-nums">
          {clock(elapsed)} so far.{" "}
          {slow ? (
            <>
              We keep going, or{" "}
              <a href={SUPPORT_URL} className="text-brand-ink underline underline-offset-4">
                contact support
              </a>
              .
            </>
          ) : (
            `Usually ${BUILD_TIME}.`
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
        {planForAce ? (
          "Have your Claude account ready. Signing in with it is the first step."
        ) : (
          <>
            Have your AI key ready. Connecting it is the first step. No key yet? Create one in the{" "}
            <a
              href="https://console.anthropic.com/settings/keys"
              target="_blank"
              rel="noreferrer"
              className="text-brand-ink underline underline-offset-4"
            >
              Claude Console
            </a>
            .
          </>
        )}
        <p className="mt-2.5">
          Curious?{" "}
          <a
            href={DEMO_URL}
            target="_blank"
            rel="noreferrer"
            className="text-brand-ink underline underline-offset-4"
          >
            Look around the live demo
          </a>
          . Your box looks the same.
        </p>
      </div>
    </div>
  )
}

function Shell({ crumb, boxId, children }: { crumb: string; boxId?: string; children: ReactNode }) {
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <FlowBar crumb={crumb} step={3} boxId={boxId} />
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
  if (status === "done") return <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-live" />
  if (status === "failed") return <X aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
  if (status === "running")
    return (
      <LoaderCircle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 animate-spin text-brand-ink motion-reduce:animate-none"
      />
    )
  return (
    <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
      <i className="size-1.5 rounded-full bg-ink-faint" />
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
