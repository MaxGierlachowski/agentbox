"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box, TeamPeople } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import Link from "next/link"
import { useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { useJourney } from "@/lib/use-config"

/** Who of the team can use a box: everybody, or only the chosen members. Admins always can. */
export function AccessDialog({ box, onClose }: { box: Box; onClose: () => void }) {
  const queryClient = useQueryClient()
  const journey = useJourney()
  const people = useQuery(orpc.team.people.queryOptions())
  const members = people.data?.members.filter((m) => m.role === "member")
  const others = people.data && people.data.members.length + people.data.invites.length > 1
  const [chosen, setChosen] = useState(box.access)
  const toggle = (id: string) =>
    setChosen((ids) => (ids?.includes(id) ? ids.filter((i) => i !== id) : [...(ids ?? []), id]))
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("Who can use {name}?", { name: box.name })}
      description={t(
        "Whoever uses a box sees its files, its browser and every account connected on it. Admins can use every box.",
      )}
      alternative={
        people.error ? (
          <p role="alert" className="text-danger text-sm">
            {errorMessage(people.error)}
          </p>
        ) : members?.length === 0 ? (
          <div className="flex flex-col gap-2.5 text-sm">
            <Invited people={people.data} />
            <p>
              {others
                ? t(
                    "There is nobody to choose yet: admins can use every box, and others show up here once they join.",
                  )
                : t("Your team has no members yet.")}{" "}
              <Link
                href={journey ? "/access" : "/team"}
                onClick={onClose}
                className="text-brand-ink underline underline-offset-4"
              >
                {others ? t("See your team") : t("Invite somebody")}
              </Link>
            </p>
          </div>
        ) : (
          <fieldset className="flex flex-col gap-2.5 text-sm">
            <legend className="sr-only">{t("Access")}</legend>
            <Choice
              type="radio"
              label={t("Everybody in the team")}
              checked={!chosen}
              onChange={() => setChosen(null)}
            />
            <Choice
              type="radio"
              label={t("Only admins and the people I choose")}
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
                  {t(
                    "The others no longer see this box. Phones and computers they paired are disconnected within a few minutes.",
                  )}
                </p>
              </div>
            )}
            <Invited people={people.data} />
          </fieldset>
        )
      }
      confirmLabel={t("Save")}
      disabled={!members?.length}
      onConfirm={async () => {
        await client.boxes.setAccess({ id: box.id, members: chosen })
        toast.success(t("Access saved."))
        await queryClient.invalidateQueries()
      }}
    />
  )
}

/** Invited people cannot be chosen before they join, so say that the invitation is on its way. */
function Invited({ people }: { people?: TeamPeople }) {
  if (!people?.invites.length) return null
  return (
    <div className="rounded-xl border border-hairline px-3.5 py-2.5">
      <p className="text-ink-muted">{t("Invited, not joined yet")}</p>
      <ul>
        {people.invites.map((i) => (
          <li key={i.id} className="wrap-anywhere">
            {i.email} · {i.role === "admin" ? t("Admin") : t("Member")}
          </li>
        ))}
      </ul>
    </div>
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
