"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { Me } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { useRouter } from "next/navigation"
import { errorMessage } from "@/lib/errors"
import { t, tx } from "@/lib/i18n"
import { client } from "@/lib/orpc"
import { Notice } from "./field"

type Invitation = Me["invites"][number]

/** Open invitations to other teams, above every page of the panel. */
export function Invitations({ me }: { me: Me }) {
  if (me.invites.length === 0) return null
  return (
    <div className="mb-[18px] flex flex-col gap-3">
      {me.invites.map((i) => (
        <InvitationCard key={i.id} invitation={i} />
      ))}
    </div>
  )
}

function InvitationCard({ invitation: { id, team, invitedBy } }: { invitation: Invitation }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const onError = (err: Error) => {
    toast.error(errorMessage(err))
    return queryClient.invalidateQueries()
  }
  const accept = useMutation({
    mutationFn: () => client.team.accept({ id }),
    onSuccess: async () => {
      toast.success(t("Welcome to {team}.", { team }))
      await queryClient.resetQueries()
      router.push("/boxes")
    },
    onError,
  })
  const decline = useMutation({
    mutationFn: () => client.team.decline({ id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError,
  })
  const busy = accept.isPending || decline.isPending
  return (
    <Notice
      role="status"
      tone="live"
      className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <span className="wrap-anywhere">
        {tx("{person} invited you to the team {team}.", {
          person: <b className="font-[550]">{invitedBy}</b>,
          team: <b className="font-[550]">{team}</b>,
        })}
      </span>
      <span className="flex shrink-0 gap-2">
        <ShimmerButton
          tone="ghost"
          loading={decline.isPending}
          disabled={busy}
          aria-label={t("Decline the invitation to {team}", { team })}
          onClick={() => decline.mutate()}
        >
          {t("Decline")}
        </ShimmerButton>
        <ShimmerButton
          loading={accept.isPending}
          disabled={busy}
          aria-label={t("Join team {team}", { team })}
          onClick={() => accept.mutate()}
        >
          {t("Join team")}
        </ShimmerButton>
      </span>
    </Notice>
  )
}
