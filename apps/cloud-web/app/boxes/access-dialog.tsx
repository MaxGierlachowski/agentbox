"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box, TeamPeople } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import Link from "next/link"
import { useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useOpenBox } from "@/lib/boxes"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { useJourney } from "@/lib/use-config"

type Audience = "me" | "team" | "some"

const audienceOf = ({ access }: Box): Audience =>
  access === null ? "team" : access.length === 0 ? "me" : "some"

/** Who can use a box: only the admins, the whole team or the chosen members. Admins always can. */
export function AccessDialog({ box, onClose }: { box: Box; onClose: () => void }) {
  const queryClient = useQueryClient()
  const journey = useJourney()
  const people = useQuery(orpc.team.people.queryOptions())
  const members = people.data?.members.filter((m) => m.role === "member")
  const [audience, setAudience] = useState(audienceOf(box))
  const [chosen, setChosen] = useState(box.access ?? [])
  const toggle = (id: string) =>
    setChosen((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]))
  const access = { me: [], team: null, some: chosen }[audience]
  const nobodyChosen = audience === "some" && !members?.some((m) => chosen.includes(m.userId))
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("Who can use {name}?", { name: box.name })}
      description={
        box.membersInBox ? (
          <SetInBox box={box} />
        ) : (
          t(
            "Whoever uses a box sees its files, its browser and every account connected on it. Admins can use every box.",
          )
        )
      }
      alternative={
        people.error ? (
          <p role="alert" className="text-danger text-sm">
            {errorMessage(people.error)}
          </p>
        ) : (
          <fieldset className="flex flex-col gap-2.5 text-sm">
            <legend className="sr-only">{t("Access")}</legend>
            <Choice
              type="radio"
              label={t("Only me and admins")}
              checked={audience === "me"}
              onChange={() => setAudience("me")}
            />
            <Choice
              type="radio"
              label={t("Whole team, also people who join later")}
              checked={audience === "team"}
              onChange={() => setAudience("team")}
            />
            <Choice
              type="radio"
              label={t("Certain people")}
              disabled={!members?.length}
              checked={audience === "some"}
              onChange={() => setAudience("some")}
            />
            {audience === "some" && (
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
              </div>
            )}
            {audience !== "team" && box.access?.length !== 0 && (
              <p className="text-ink-muted">
                {t(
                  "The others no longer see this box. Phones and computers they paired are disconnected within a few minutes.",
                )}
              </p>
            )}
            {members?.length === 0 && (
              <p className="text-ink-muted">
                {t("You can choose people here once they joined your team as members.")}{" "}
                <Link
                  href={journey ? "/access" : "/team"}
                  onClick={onClose}
                  className="text-brand-ink underline underline-offset-4"
                >
                  {t("See your team")}
                </Link>
              </p>
            )}
            <Invited people={people.data} />
          </fieldset>
        )
      }
      confirmLabel={t("Save")}
      disabled={!members || nobodyChosen}
      onConfirm={async () => {
        await client.boxes.setAccess({ id: box.id, members: access })
        toast.success(t("Access saved."))
        await queryClient.invalidateQueries()
      }}
    />
  )
}

/** The box has rights per person: this dialog only decides who gets in. */
function SetInBox({ box }: { box: Box }) {
  const open = useOpenBox(box.id)
  return (
    <>
      {t(
        "What each person may do, you set in the box. Whoever may give Ace tasks can reach almost everything on it. Admins can use every box.",
      )}{" "}
      {box.openable && (
        <button
          type="button"
          disabled={open.isPending || open.isSuccess}
          onClick={() => open.mutate("settings:members")}
          className="cursor-pointer rounded text-brand-ink underline underline-offset-4 disabled:opacity-50"
        >
          {t("Set rights in the box")}
        </button>
      )}
    </>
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
    <label className="flex cursor-pointer items-center gap-2.5 has-disabled:cursor-default has-disabled:text-ink-faint">
      <input className="size-4 accent-brand" {...input} />
      <span className="wrap-anywhere">{label}</span>
    </label>
  )
}
