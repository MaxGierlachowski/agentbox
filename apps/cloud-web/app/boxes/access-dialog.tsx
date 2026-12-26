"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import Link from "next/link"
import { useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { errorMessage } from "@/lib/errors"
import { client, orpc } from "@/lib/orpc"
import { useJourney } from "@/lib/use-config"

/** Who of the team can use a box: everybody, or only the chosen members. Admins always can. */
export function AccessDialog({ box, onClose }: { box: Box; onClose: () => void }) {
  const queryClient = useQueryClient()
  const journey = useJourney()
  const people = useQuery(orpc.team.people.queryOptions())
  const members = people.data?.members.filter((m) => m.role === "member")
  const [chosen, setChosen] = useState(box.access)
  const toggle = (id: string) =>
    setChosen((ids) => (ids?.includes(id) ? ids.filter((i) => i !== id) : [...(ids ?? []), id]))
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Who can use ${box.name}?`}
      description="Whoever uses a box sees its files, its browser and every account connected on it. Admins can use every box."
      alternative={
        people.error ? (
          <p role="alert" className="text-danger text-sm">
            {errorMessage(people.error)}
          </p>
        ) : members?.length === 0 ? (
          <p className="text-sm">
            Your team has no members yet.{" "}
            <Link
              href={journey ? "/access" : "/team"}
              onClick={onClose}
              className="text-brand-ink underline underline-offset-4"
            >
              Invite somebody
            </Link>
          </p>
        ) : (
          <fieldset className="flex flex-col gap-2.5 text-sm">
            <legend className="sr-only">Access</legend>
            <Choice
              type="radio"
              label="Everybody in the team"
              checked={!chosen}
              onChange={() => setChosen(null)}
            />
            <Choice
              type="radio"
              label="Only admins and the people I choose"
              checked={chosen !== null}
              onChange={() => setChosen(box.access ?? [])}
            />
            {chosen && (
              <div className="ml-6.5 flex flex-col gap-2.5">
                {members?.map((m) => (
                  <Choice
                    key={m.userId}
                    type="checkbox"
                    label={m.name || m.email}
                    checked={chosen.includes(m.userId)}
                    onChange={() => toggle(m.userId)}
                  />
                ))}
                <p className="text-ink-muted">
                  The others no longer see this box. Phones and computers they paired are
                  disconnected within a few minutes.
                </p>
              </div>
            )}
          </fieldset>
        )
      }
      confirmLabel="Save"
      disabled={!members?.length}
      onConfirm={async () => {
        await client.boxes.setAccess({ id: box.id, members: chosen })
        toast.success("Access saved.")
        await queryClient.invalidateQueries()
      }}
    />
  )
}

function Choice({ label, ...input }: { label: string } & React.ComponentProps<"input">) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5">
      <input className="size-4 accent-brand" {...input} />
      <span className="wrap-anywhere">{label}</span>
    </label>
  )
}
