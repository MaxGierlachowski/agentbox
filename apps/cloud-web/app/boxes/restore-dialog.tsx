"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Box } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { errorMessage } from "@/lib/errors"
import { dateTime } from "@/lib/format"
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
      title={`Backups of ${box.name}`}
      description="We save the whole box once a day and keep the last seven days. They are deleted together with the box."
      alternative={
        <>
          {backups.isPending && <p className="text-ink-muted text-sm">Looking for backups…</p>}
          {backups.error && (
            <p role="alert" className="text-danger text-sm">
              {errorMessage(backups.error)}
            </p>
          )}
          {backups.data?.length === 0 && (
            <p className="text-sm">No backup yet. The first one is made within a day.</p>
          )}
          {backups.data && backups.data.length > 0 && (
            <fieldset className="flex flex-col gap-2.5">
              <legend className="mb-2.5 font-medium text-sm">Go back to</legend>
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
              Files, chats and settings from after that time are lost. The box is back after a few
              minutes.
            </p>
          )}
        </>
      }
      typed={chosen && { expected: box.name, label: "Type the box name to confirm" }}
      confirmLabel={journey ? "Restore" : "Restore this backup"}
      danger={false}
      cancelLabel="Close"
      disabled={!chosen}
      onConfirm={async (confirmName) => {
        if (!chosen) return
        await client.boxes.restore({ id: box.id, backupId: chosen.id, confirmName })
        toast.success(`${box.name} is being restored.`)
        await queryClient.invalidateQueries({ queryKey: orpc.boxes.key() })
      }}
    />
  )
}
