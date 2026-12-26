"use client"

import type { Me } from "@workspace/cloud-contract"
import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { AgentboxMark } from "@workspace/ui/composites/stage/stage-top-bar"
import Link from "next/link"
import { Notice } from "@/components/field"
import { InTheBox } from "@/components/in-the-box"
import { ConnectionLost, PageError, PageLoading } from "@/components/loading"
import { PanelShell } from "@/components/panel-shell"
import { blockedReason, useBoxes } from "@/lib/boxes"
import { BUILD_TIME } from "@/lib/constants"
import { errorMessage } from "@/lib/errors"
import { eur } from "@/lib/format"
import { SIZES, TRIAL_DAYS } from "@/lib/plans"
import { canManage, useMe } from "@/lib/session"
import { useJourney } from "@/lib/use-config"
import { BoxCard } from "./box-card"

export function BoxesView() {
  return (
    <PanelShell crumb="Boxes" title="Your boxes" description={<Description />} action={<Actions />}>
      {(me) => <Boxes me={me} />}
    </PanelShell>
  )
}

function Description() {
  const me = useMe().data
  const journey = useJourney()
  if (me && !canManage(me)) return `Boxes of ${me.team.name}.`
  if (journey) return "Every box is its own private server with its own Ace."
  const trial = me?.billing.status === "trialing"
  return trial
    ? "One box during the trial, up to three after it."
    : "One per project or client keeps agents, accounts and secrets apart."
}

function Actions() {
  const journey = useJourney()
  if (!journey) return <NewBoxAction />
  return (
    <div className="flex flex-wrap items-start gap-2.5">
      <ShimmerButton tone="ghost" asChild>
        <Link href="/templates">Templates</Link>
      </ShimmerButton>
      <NewBoxAction />
    </div>
  )
}

/** "New box" in the heading; disabled with its reason while another box is not possible. */
function NewBoxAction() {
  const me = useMe().data
  const journey = useJourney()
  const boxes = useBoxes().data
  // Without a box, the empty state has the button.
  if (!boxes?.length || !canManage(me)) return null
  const reason = blockedReason(boxes)
  if (reason)
    return (
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <ShimmerButton tone="ghost" disabled aria-describedby="new-box-reason">
          New box
        </ShimmerButton>
        <span id="new-box-reason" className="wrap-anywhere text-[12.5px] text-ink-faint">
          {reason}
        </span>
      </div>
    )
  return (
    <ShimmerButton tone={journey ? "brand" : "ghost"} asChild>
      <Link href="/new">New box</Link>
    </ShimmerButton>
  )
}

function Boxes({ me }: { me: Me }) {
  const boxes = useBoxes()

  return (
    <>
      {boxes.isPending ? (
        <PageLoading label="Loading your boxes" />
      ) : boxes.isLoadingError ? (
        <PageError message={errorMessage(boxes.error)} onRetry={() => boxes.refetch()} />
      ) : (
        <>
          {boxes.isError && <ConnectionLost className="mb-[18px]" />}
          {boxes.data.length === 0 ? (
            <EmptyState me={me} />
          ) : (
            <ul className="flex flex-col gap-[18px]">
              {boxes.data.map((b) => (
                <li key={b.id}>
                  <BoxCard
                    box={b}
                    trialAvailable={me.billing.trialAvailable}
                    manage={canManage(me)}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-[18px]">
            <InTheBox
              text="Here you manage your boxes themselves. What Ace knows, your Claude account, GitHub, apps, skills and routines live inside the box."
              links={[
                ["AI account", "ai"],
                ["Code and projects", "code"],
                ["Apps and services", "apps"],
                ["How Ace works", "bot"],
              ]}
            />
          </div>
        </>
      )}
    </>
  )
}

function EmptyState({ me }: { me: Me }) {
  const { billing, team } = me
  const journey = useJourney()
  if (!canManage(me))
    return (
      <Notice>{team.name} has no box for you yet. An admin of the team can give you access.</Notice>
    )
  const price = billing.trialAvailable
    ? `The ${TRIAL_DAYS} day trial starts at checkout and nothing is charged today.`
    : `A box costs ${eur(SIZES.standard.priceEur)} per month. The first month is charged at checkout.`
  if (journey)
    return (
      <BeamCard beam className="flex flex-col items-center gap-3 py-14 text-center">
        <AgentboxMark className="size-12 rounded-[14px] [&_svg]:size-[22px]" />
        <h2 className="font-[650] text-xl tracking-[-0.02em]">No box yet</h2>
        <p className="max-w-sm text-ink-muted text-sm">
          Pick a name and a location. Your private server is ready {BUILD_TIME} later. {price}
        </p>
        <ShimmerButton asChild size="lg" arrow className="mt-2">
          <Link href="/new">Configure your box</Link>
        </ShimmerButton>
      </BeamCard>
    )
  return (
    <div className="flex flex-col items-start gap-4 rounded-3xl border border-hairline bg-surface-raised p-8">
      <h2 className="font-[650] text-xl tracking-[-0.02em]">No box yet</h2>
      <p className="max-w-md text-ink-muted text-sm">
        {billing.trialAvailable
          ? `Configure your first box. The ${TRIAL_DAYS} day trial starts at checkout and nothing is charged today.`
          : `Configure a box for ${eur(SIZES.standard.priceEur)} per month. The first month is charged at checkout.`}
      </p>
      <ShimmerButton asChild size="lg" arrow>
        <Link href="/new">Configure your box</Link>
      </ShimmerButton>
    </div>
  )
}
