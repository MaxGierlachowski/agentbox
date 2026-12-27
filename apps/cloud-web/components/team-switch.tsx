"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { Me } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { useRouter } from "next/navigation"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { client } from "@/lib/orpc"

/** Changes the team this browser works in. Only for people in more than one. */
export function TeamSwitch({ me }: { me: Me }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: (id: string) => client.team.switch({ id }),
    onSuccess: async () => {
      // Boxes of the other team must not show up for a moment.
      await queryClient.resetQueries()
      router.push("/boxes")
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  if (me.teams.length < 2) return null
  return (
    <select
      aria-label={t("Team")}
      value={me.team.id}
      disabled={change.isPending}
      onChange={(e) => change.mutate(e.target.value)}
      className="h-[30px] max-w-36 cursor-pointer truncate rounded-lg border border-hairline-strong bg-surface-raised px-2 text-[13px] text-ink sm:max-w-52"
    >
      {me.teams.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </select>
  )
}
