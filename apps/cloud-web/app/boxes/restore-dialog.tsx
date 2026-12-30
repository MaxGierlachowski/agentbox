"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { errorMessage } from "@/lib/errors"
import { dateTime } from "@/lib/format"
import { t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { useJourney } from "@/lib/use-config"

/** Daily backups of a box, to go back to an earlier day. */
export function RestoreDialog({ box, onClose }: { box: Box; onClose: () => void }) {
  const queryClient = useQueryClient()
  const journey = useJourney()
  const backups = useQuery(orpc.boxes.backups.queryOptions({ input: { id: box.id } }))
  const [choice, setChoice] = useState<string | null>(null)
  const chosen = backups.data?.find((b) => b.id === choice)
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("Backups of {name}", { name: box.name })}
      description={t(
        "We save the whole box once a day and keep the last seven days. They are deleted together with the box.",
      )}
      alternative={
        <>
          {backups.isPending && (
            <p className="text-ink-muted text-sm">{t("Looking for backups…")}</p>
          )}
          {backups.error && (
            <p role="alert" className="text-danger text-sm">
              {errorMessage(backups.error)}
            </p>
          )}
          {backups.data?.length === 0 && (
            <p className="text-sm">{t("No backup yet. The first one is made within a day.")}</p>
          )}
          {backups.data && backups.data.length > 0 && (
            <fieldset className="flex flex-col gap-2.5">
              <legend className="mb-2.5 font-medium text-sm">{t("Go back to")}</legend>
              {backups.data.map((b) => (
                <label key={b.id} className="flex cursor-pointer items-center gap-2.5 text-sm">
                  <input
                    type="radio"
                    name="backup"
                    className="size-4 accent-brand"
                    checked={choice === b.id}
                    onChange={() => setChoice(b.id)}
                  />
                  {dateTime(b.createdAt)}
                </label>
              ))}
            </fieldset>
          )}
          {chosen && (
            <p className="text-sm">
              {t(
                "Files, chats and settings from after that time are lost. The box is back after a few minutes.",
              )}{" "}
              {box.membersInBox &&
                t(
                  "People you removed on the box itself since then are back too. Check its team afterwards.",
                )}
            </p>
          )}
        </>
      }
      typed={chosen && { expected: box.name, label: t("Type the box name to confirm") }}
      confirmLabel={journey ? t("Restore") : t("Restore this backup")}
      danger={false}
      cancelLabel={t("Close")}
      disabled={!chosen}
      onConfirm={async (confirmName) => {
        if (!chosen) return
        await client.boxes.restore({ id: box.id, backupId: chosen.id, confirmName })
        toast.success(t("{name} is being restored.", { name: box.name }))
        await queryClient.invalidateQueries({ queryKey: orpc.boxes.key() })
      }}
    />
  )
}
