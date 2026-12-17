"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { Billing, Box } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill, type SignalTone } from "@workspace/ui/composites/stage/signal-pill"
import { AgentboxMark } from "@workspace/ui/composites/stage/stage-top-bar"
import { cn } from "@workspace/ui/lib/utils"
import { Check } from "lucide-react"
import Link from "next/link"
import { useState } from "react"
import { Notice } from "@/components/field"
import { TypedConfirm } from "@/components/typed-confirm"
import { errorMessage } from "@/lib/errors"
import { locationLabel, since, sizeLabel } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"

const BUILDING = ["provisioning", "booting", "converging"]

function status(box: Box, billing: Billing): { label: string; tone: SignalTone } {
  if (box.desiredState === "deleted" || box.state === "destroying")
    return { label: "Deleting", tone: "muted" }
  if (box.state === "ready" && box.desiredState === "stopped")
    return { label: "Stopping", tone: "muted" }
  if (box.state === "stopped" && box.desiredState === "running")
    return { label: "Starting", tone: "brand" }
  switch (box.state) {
    case "ready":
      return { label: "Running", tone: "live" }
    case "requested":
      return ["trialing", "active"].includes(billing.status)
        ? { label: "Queued", tone: "brand" }
        : { label: "Trial not started", tone: "muted" }
    case "stopped":
      return { label: "Stopped", tone: "muted" }
    case "suspended":
      return { label: "Suspended", tone: "caution" }
    case "failed":
      return { label: "Failed", tone: "danger" }
    default:
      return { label: "Building", tone: "brand" }
  }
}

const CHECKS = [
  { key: "claimed", label: "Box claimed in your name" },
  { key: "aiConnected", label: "Connect your AI" },
  { key: "onboardingComplete", label: "Tell Hermes what you work on" },
] as const

export function BoxCard({ box, billing }: { box: Box; billing: Billing }) {
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [openNote, setOpenNote] = useState<string | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.boxes.key() })

  const open = useMutation({
    mutationFn: () => client.boxes.openUrl({ id: box.id }),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (err) => {
      const msg = errorMessage(err)
      setOpenNote(msg)
      toast(msg)
    },
  })
  const power = useMutation({
    mutationFn: (to: "start" | "stop") =>
      to === "start" ? client.boxes.start({ id: box.id }) : client.boxes.stop({ id: box.id }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })

  const pill = status(box, billing)
  const ready = box.state === "ready" && box.desiredState === "running"
  const setupDone = box.setup.onboardingComplete
  const deleting = box.desiredState === "deleted" || box.state === "destroying"

  return (
    <BeamCard beam={ready && !setupDone} className="p-6 sm:p-7">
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
            <p className="truncate font-mono text-[13px] text-ink-muted">{box.host}</p>
          </div>
          <SignalPill tone={pill.tone} className="shrink-0 self-start sm:self-center">
            {pill.label}
          </SignalPill>
        </header>

        <dl className="grid grid-cols-2 gap-4 border-hairline border-y py-4 sm:grid-cols-4">
          <Kv label="Location" value={locationLabel(box.location)} />
          <Kv label="Size" value={sizeLabel(box.size)} />
          <Kv label="Version" value={box.version ? `agentbox ${box.version}` : "–"} />
          <Kv label="Up since" value={box.readyAt && ready ? since(box.readyAt) : "–"} />
        </dl>

        <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
          <div className="flex flex-1 flex-col gap-[9px]">
            {ready && !setupDone ? (
              <p className="flex items-center gap-2.5 font-semibold text-sm">
                <HermesOrb state="thinking" />
                Hermes is ready to set up your box with you
              </p>
            ) : (
              <p className="font-semibold text-sm">Setup</p>
            )}
            <ul className="flex flex-col gap-[9px]">
              {CHECKS.map((c) => {
                const done = box.setup[c.key]
                return (
                  <li
                    key={c.key}
                    className={cn(
                      "flex items-center gap-2.5 text-[13.5px]",
                      !done && "text-ink-muted",
                    )}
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
          <div className="flex flex-col items-stretch gap-2.5 sm:items-end">
            <PrimaryAction
              box={box}
              billing={billing}
              ready={ready}
              setupDone={setupDone}
              open={() => open.mutate()}
              opening={open.isPending}
            />
          </div>
        </div>

        {openNote && (
          <Notice role="status" tone="caution">
            {openNote}
          </Notice>
        )}

        {!deleting && (
          <footer className="flex flex-wrap gap-x-5 gap-y-2 border-hairline border-t pt-4 text-[13px]">
            {box.state === "ready" && box.desiredState === "running" && (
              <TextButton onClick={() => power.mutate("stop")} disabled={power.isPending}>
                Stop box
              </TextButton>
            )}
            {box.state === "stopped" && box.desiredState === "stopped" && (
              <TextButton onClick={() => power.mutate("start")} disabled={power.isPending}>
                Start box
              </TextButton>
            )}
            <TextButton danger onClick={() => setConfirmDelete(true)}>
              Delete box
            </TextButton>
          </footer>
        )}
      </article>
      <TypedConfirm
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${box.name}?`}
        description="The server and its disk are destroyed. Agents, accounts and files on this box cannot be recovered."
        expected={box.name}
        fieldLabel="Type the box name to confirm"
        confirmLabel="Delete box"
        onConfirm={async (typed) => {
          await client.boxes.delete({ id: box.id, confirmName: typed })
          toast.success(`${box.name} is being deleted.`)
          await refresh()
        }}
      />
    </BeamCard>
  )
}

function PrimaryAction({
  box,
  billing,
  ready,
  setupDone,
  open,
  opening,
}: {
  box: Box
  billing: Billing
  ready: boolean
  setupDone: boolean
  open: () => void
  opening: boolean
}) {
  if (ready)
    return (
      <>
        <ShimmerButton
          size="lg"
          arrow
          tone={setupDone ? "light" : "brand"}
          loading={opening}
          onClick={open}
          aria-describedby={!box.openable ? `open-hint-${box.id}` : undefined}
        >
          {setupDone ? "Open" : "Finish setup"}
        </ShimmerButton>
        <span id={`open-hint-${box.id}`} className="text-[12.5px] text-ink-faint">
          {box.openable
            ? setupDone
              ? box.host
              : "about 6 minutes"
            : "Opening from the panel comes soon"}
        </span>
      </>
    )
  if (BUILDING.includes(box.state) || box.state === "failed")
    return (
      <ShimmerButton asChild tone={box.state === "failed" ? "brand" : "ghost"} arrow>
        <Link href={`/boxes/provisioning?id=${encodeURIComponent(box.id)}`}>
          {box.state === "failed" ? "See what happened" : "View progress"}
        </Link>
      </ShimmerButton>
    )
  if (box.state === "requested" && !["trialing", "active"].includes(billing.status))
    return (
      <ShimmerButton asChild arrow size="lg">
        <Link href={`/new?box=${encodeURIComponent(box.id)}`}>Start trial</Link>
      </ShimmerButton>
    )
  if (box.state === "suspended")
    return (
      <ShimmerButton asChild tone="ghost">
        <Link href="/billing">Manage billing</Link>
      </ShimmerButton>
    )
  return null
}

function Kv({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className="text-ink-faint text-xs">{label}</dt>
      <dd className="text-sm tabular-nums">{value}</dd>
    </div>
  )
}

function TextButton({
  danger,
  className,
  ...props
}: React.ComponentProps<"button"> & { danger?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "cursor-pointer rounded text-ink-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-50",
        danger && "text-danger hover:text-danger",
        className,
      )}
      {...props}
    />
  )
}
