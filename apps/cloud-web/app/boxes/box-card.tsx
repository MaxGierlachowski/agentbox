"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { Box } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { AgentboxMark } from "@workspace/ui/composites/stage/stage-top-bar"
import { cn } from "@workspace/ui/lib/utils"
import { ArrowRight, Check } from "lucide-react"
import Link from "next/link"
import { type ReactNode, useState } from "react"
import { AceWaiting } from "@/components/ace-waiting"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Notice } from "@/components/field"
import { TextButton } from "@/components/text-button"
import {
  boxStatus,
  canCancel,
  canKeep,
  isBuilding,
  isDeleting,
  isPaid,
  meetUrl,
  needsCard,
  subscriptionInfo,
  timeLeft,
  useBuild,
  useCheckout,
  useKeepSubscription,
  useOpenBox,
  usePortal,
} from "@/lib/boxes"
import { errorMessage } from "@/lib/errors"
import { eur, locationLabel, longDate, since, sizeLabel } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { SIZES } from "@/lib/plans"
import { useJourney } from "@/lib/use-config"
import { AccessDialog } from "./access-dialog"
import { RestoreDialog } from "./restore-dialog"

const CHECKS = [
  { key: "claimed", label: "Box linked to your account" },
  { key: "aiConnected", label: "Connect your AI" },
  { key: "onboardingComplete", label: "Tell Ace what you work on" },
] as const

export function BoxCard({
  box,
  trialAvailable,
  manage,
}: {
  box: Box
  trialAvailable: boolean
  /** May pay for the box and delete it. */
  manage: boolean
}) {
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const [showBackups, setShowBackups] = useState(false)
  const [showAccess, setShowAccess] = useState(false)
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.boxes.key() })

  const open = useOpenBox(box.id)
  const portal = usePortal()
  const start = useMutation({
    mutationFn: () => client.boxes.start({ id: box.id }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })

  const journey = useJourney()
  const ready = box.state === "ready" && box.desiredState === "running"
  // Also a way out when a restarted box does not answer.
  const restarted = ["booting", "converging"].includes(box.state) && box.readyAt !== null
  const canStop = ready || (restarted && box.desiredState === "running")
  const canRestart = ready && !box.error
  const setupDone = box.setup.onboardingComplete
  const deleting = isDeleting(box)
  const settingUp = ready && !setupDone
  const pill =
    journey && settingUp && !box.silent
      ? ({ label: "Ready for setup", tone: "brand" } as const)
      : boxStatus(box)

  return (
    <BeamCard beam={settingUp} className="p-6 sm:p-7">
      <article aria-labelledby={`box-${box.id}`} className="flex flex-col gap-[22px]">
        <header className="flex items-center gap-3.5">
          <AgentboxMark className="hidden size-12 shrink-0 rounded-[14px] sm:inline-flex [&_svg]:size-[22px]" />
          <div className="min-w-0 flex-1">
            <h2
              id={`box-${box.id}`}
              className="break-all font-[650] text-xl tracking-[-0.02em] sm:break-normal"
            >
              {box.name}
            </h2>
            <p className={cn("truncate text-[13px] text-ink-muted", !journey && "font-mono")}>
              {box.host}
            </p>
          </div>
          <SignalPill tone={pill.tone} className="shrink-0 self-start sm:self-center">
            {pill.label}
          </SignalPill>
        </header>

        <dl className="grid grid-cols-2 gap-4 border-hairline border-y py-4 sm:grid-cols-3">
          <Kv label="Location" value={locationLabel(box.location)} />
          <Kv label="Size" value={sizeLabel(box.size)} />
          <Kv label="Version" value={box.version ? `agentbox ${box.version}` : "–"} />
          <Kv label="Up for" value={box.upSince && ready ? since(box.upSince) : "–"} />
          <Kv label="Created" value={longDate(box.createdAt)} />
          {manage && (
            <Kv
              label="Plan"
              value={
                <Link href="/billing" className="text-brand-ink underline underline-offset-4">
                  {box.subscription.status === "trialing"
                    ? `Trial, then ${eur(SIZES[box.size].priceEur)}/month`
                    : `${eur(SIZES[box.size].priceEur)}/month`}
                </Link>
              }
            />
          )}
        </dl>

        {!deleting && <Notes box={box} manage={manage} />}

        {box.silent && (
          <Notice
            role="status"
            tone="caution"
            className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
          >
            {box.name} has not answered for {since(box.lastSeenAt ?? box.createdAt)}. Your files are
            safe, a restart usually helps.
            <ShimmerButton onClick={() => setConfirmRestart(true)}>Restart box</ShimmerButton>
          </Notice>
        )}

        {isBuilding(box) && (journey ? <BuildBar id={box.id} /> : <BuildStatus id={box.id} />)}

        {settingUp && <SetupChecks box={box} />}

        <div
          className={cn(
            "flex flex-col gap-4 empty:hidden sm:flex-row-reverse sm:items-center sm:justify-between",
            journey && "items-start",
          )}
        >
          <PrimaryAction
            box={box}
            trialAvailable={trialAvailable}
            manage={manage}
            ready={ready}
            setupDone={setupDone}
            journey={journey}
            open={() => open.mutate(undefined)}
            opening={open.isPending || open.isSuccess}
            start={() => start.mutate()}
            starting={start.isPending}
          />
          {!deleting && (
            <div className="flex flex-wrap gap-x-6 sm:mr-auto">
              {box.update && box.openable && setupDone && (
                <TextButton disabled={open.isPending} onClick={() => open.mutate("update")}>
                  Update to {box.update}
                </TextButton>
              )}
              {ready && box.openable && setupDone && (
                <TextButton disabled={open.isPending} onClick={() => open.mutate("settings")}>
                  Box settings
                </TextButton>
              )}
              {canRestart && !box.silent && (
                <TextButton onClick={() => setConfirmRestart(true)}>Restart box</TextButton>
              )}
              {canStop && <TextButton onClick={() => setConfirmStop(true)}>Stop box</TextButton>}
              {manage && box.backups && (
                <TextButton onClick={() => setShowBackups(true)}>Backups</TextButton>
              )}
              {manage && (
                <TextButton onClick={() => setShowAccess(true)}>
                  {box.access ? "Limited access" : "Access"}
                </TextButton>
              )}
              {manage && (
                <TextButton danger onClick={() => setConfirmDelete(true)}>
                  Delete box
                </TextButton>
              )}
            </div>
          )}
        </div>
      </article>
      {showAccess && <AccessDialog box={box} onClose={() => setShowAccess(false)} />}
      {showBackups && <RestoreDialog box={box} onClose={() => setShowBackups(false)} />}
      <ConfirmDialog
        open={confirmRestart}
        onOpenChange={setConfirmRestart}
        title={`Restart ${box.name}?`}
        description="Whatever Ace and the agents are doing right now stops. Your files stay. The box is back in a few minutes."
        confirmLabel="Restart box"
        onConfirm={async () => {
          await client.boxes.restart({ id: box.id })
          await refresh()
        }}
      />
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={`Stop ${box.name}?`}
        description={`Running agents and ${journey ? "routines" : "scheduled jobs"} stop and the box cannot be opened. Your files stay, and so does the subscription. You can start it again any time.`}
        confirmLabel="Stop box"
        danger
        onConfirm={async () => {
          await client.boxes.stop({ id: box.id })
          await refresh()
        }}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${box.name}?`}
        description={deleteText(box)}
        alternative={
          canCancel(box.subscription) &&
          box.state !== "failed" && (
            <p className="text-ink-muted text-sm">
              {box.subscription.status === "trialing"
                ? "Want to use the rest of your trial?"
                : "Want to use the time you paid for?"}{" "}
              <button
                type="button"
                disabled={portal.isPending || portal.isSuccess}
                onClick={() => portal.mutate({ boxId: box.id, flow: "cancel" })}
                className="cursor-pointer rounded text-brand-ink underline underline-offset-4"
              >
                Cancel the subscription instead
              </button>
              .
            </p>
          )
        }
        typed={{ expected: box.name, label: "Type the box name to confirm" }}
        confirmLabel="Delete box"
        onConfirm={async (typed) => {
          await client.boxes.delete({ id: box.id, confirmName: typed })
          toast.success(`${box.name} is being deleted.`)
          await queryClient.invalidateQueries()
        }}
      />
    </BeamCard>
  )
}

/** What is left of the setup on the box. */
function SetupChecks({ box }: { box: Box }) {
  return (
    <div className="flex flex-col gap-[9px]">
      <p className="flex items-center gap-2.5 font-semibold text-sm">
        <AceWaiting />
        Ace is ready to set up your box with you
      </p>
      <ul className="flex flex-col gap-[9px]">
        {CHECKS.map((c) => {
          const done = box.setup[c.key]
          return (
            <li
              key={c.key}
              className={cn("flex items-center gap-2.5 text-[13.5px]", !done && "text-ink-muted")}
            >
              {done ? (
                <span className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-live text-stage">
                  <Check aria-hidden className="size-2.5" strokeWidth={3.5} />
                </span>
              ) : (
                <span
                  aria-hidden
                  className="size-[18px] shrink-0 rounded-full border-[1.5px] border-hairline-strong"
                />
              )}
              {c.label}
              <span className="sr-only">{done ? "(done)" : "(to do)"}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The step a build is at and how long it still takes. */
function BuildStatus({ id }: { id: string }) {
  const build = useBuild(id).data
  if (!build) return null
  const step = build.steps.find((s) => s.status === "running")
  const text = [
    step && (build.installing ? `Installing ${build.installing}` : step.label),
    build.etaSeconds !== null && timeLeft(build.etaSeconds),
  ].filter(Boolean)
  if (text.length === 0) return null
  return (
    <p role="status" className="text-ink-muted text-sm">
      {text.join(" · ")}
    </p>
  )
}

const BUILD_TEXT = {
  server: "Reserving your private computer",
  boot: "Switching it on",
  install: "Setting up your assistant and tools",
  claim: "Connecting it to your account",
  ready: "Almost done",
}

/** The same with a bar, which only moves when a step of the build is done. */
function BuildBar({ id }: { id: string }) {
  const build = useBuild(id).data
  if (!build) return null
  const { steps, etaSeconds } = build
  const step = steps.find((s) => s.status !== "done")?.id ?? "ready"
  const done = steps.filter((s) => s.status === "done").length
  return (
    <div>
      <p role="status" className="text-ink-muted text-sm">
        {[BUILD_TEXT[step], etaSeconds !== null && timeLeft(etaSeconds)]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <progress
        aria-label="Build progress"
        max={steps.length}
        value={done + 0.5}
        className="build-bar mt-2.5"
      />
    </div>
  )
}

const deleteText = ({ subscription: sub, state }: Box) =>
  [
    "The server and its disk are destroyed. Agents, accounts and files on this box cannot be recovered.",
    state === "ready" && "To keep your work, open the box first and download it in the settings.",
    sub.status === "trialing" && "Your trial ends now and you are not charged.",
    ["active", "past_due", "unpaid"].includes(sub.status) &&
      "The subscription of this box ends now. The rest of the month is not refunded.",
  ]
    .filter(Boolean)
    .join(" ")

/** What the owner should know or do about this box: its payment, and what we are still fixing. */
function Notes({ box, manage }: { box: Box; manage: boolean }) {
  const portal = usePortal()
  const checkout = useCheckout(box.id)
  const keep = useKeepSubscription(box)
  const sub = box.subscription
  const ended = sub.status === "canceled" && box.state !== "requested"
  return (
    <>
      {box.error && (
        <Notice role="status" tone={box.state === "failed" ? "danger" : "caution"}>
          {box.error}
        </Notice>
      )}
      {!manage && (needsCard(sub) || ended) && (
        <Notice role="status" tone="caution">
          This box is off or about to go off because of its payment. Tell an admin of your team.
        </Notice>
      )}
      {manage && (needsCard(sub) || ended || canKeep(sub)) && (
        <Notice
          role="status"
          tone="caution"
          className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
        >
          {subscriptionInfo(box).text}
          {ended ? (
            <ShimmerButton
              loading={checkout.isPending || checkout.isSuccess}
              onClick={() => checkout.mutate()}
            >
              Reactivate for {eur(SIZES[box.size].priceEur)}/month
            </ShimmerButton>
          ) : needsCard(sub) ? (
            <ShimmerButton
              loading={portal.isPending || portal.isSuccess}
              onClick={() => portal.mutate({ boxId: box.id, flow: "payment_method" })}
            >
              Update card
            </ShimmerButton>
          ) : (
            <ShimmerButton tone="ghost" loading={keep.isPending} onClick={() => keep.mutate()}>
              Keep subscription
            </ShimmerButton>
          )}
        </Notice>
      )}
    </>
  )
}

function PrimaryAction({
  box,
  trialAvailable,
  manage,
  ready,
  setupDone,
  journey,
  open,
  opening,
  start,
  starting,
}: {
  box: Box
  trialAvailable: boolean
  manage: boolean
  ready: boolean
  setupDone: boolean
  journey: boolean
  open: () => void
  opening: boolean
  start: () => void
  starting: boolean
}) {
  // The introduction plays first if this browser has not seen it, then the chat opens.
  if (ready && journey && !setupDone)
    return (
      <ShimmerButton asChild arrow size="lg">
        <Link href={meetUrl(box.id)}>
          Finish setup
          <ArrowRight aria-hidden className="size-4" />
        </Link>
      </ShimmerButton>
    )
  if (ready)
    return (
      <div className="flex flex-col items-stretch gap-2 text-center sm:items-end sm:text-right">
        <ShimmerButton
          size="lg"
          arrow
          tone={setupDone ? "light" : "brand"}
          loading={opening}
          disabled={!box.openable}
          onClick={open}
          aria-describedby={`open-hint-${box.id}`}
        >
          {setupDone ? "Open" : "Finish setup"}
        </ShimmerButton>
        <span id={`open-hint-${box.id}`} className="text-[12.5px] text-ink-faint empty:hidden">
          {!box.openable ? "Getting the connection ready" : setupDone ? null : "Three short steps"}
        </span>
      </div>
    )
  if (box.state === "stopped" && box.desiredState === "stopped" && isPaid(box.subscription))
    return (
      <ShimmerButton size="lg" loading={starting} onClick={start}>
        Start box
      </ShimmerButton>
    )
  if (isBuilding(box) || box.state === "failed")
    return (
      <ShimmerButton asChild tone={box.state === "failed" ? "brand" : "ghost"} arrow>
        <Link href={`/boxes/provisioning?id=${encodeURIComponent(box.id)}`}>
          {box.state === "failed" ? "See what happened" : "View progress"}
        </Link>
      </ShimmerButton>
    )
  if (manage && box.state === "requested" && !isPaid(box.subscription))
    return (
      <ShimmerButton asChild arrow size="lg">
        <Link href={`/new?box=${encodeURIComponent(box.id)}`}>
          {trialAvailable ? "Start trial" : "Go to checkout"}
        </Link>
      </ShimmerButton>
    )
  return null
}

function Kv({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className="text-ink-faint text-xs">{label}</dt>
      <dd className="text-sm tabular-nums">{value}</dd>
    </div>
  )
}
