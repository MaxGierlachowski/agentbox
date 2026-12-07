"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { Box } from "@workspace/cloud-contract"
import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { ConfirmDialog } from "@workspace/ui/composites/confirm-dialog"
import { ProgressSteps } from "@workspace/ui/composites/progress-steps"
import { StatusBadge } from "@workspace/ui/composites/status-badge"
import { ExternalLinkIcon, PlayIcon, SparklesIcon, SquareIcon, Trash2Icon } from "lucide-react"
import { useState } from "react"
import {
  canDelete,
  canOpen,
  canStart,
  canStop,
  phaseOf,
  placeOf,
  SETUP_STEPS,
  setupStep,
  specOf,
} from "../lib/boxes"
import { errorMessage, go, orpc } from "../lib/orpc"

export function BoxCard({ box }: { box: Box }) {
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const phase = phaseOf(box)
  const step = setupStep(box)

  const refresh = {
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.boxes.key() }),
    onError: (err: unknown) => toast.error(errorMessage(err)),
  }
  const open = useMutation(
    orpc.boxes.open.mutationOptions({ onSuccess: ({ url }) => go(url), onError: refresh.onError }),
  )
  const stop = useMutation(orpc.boxes.stop.mutationOptions(refresh))
  const start = useMutation(orpc.boxes.start.mutationOptions(refresh))
  const remove = useMutation(orpc.boxes.delete.mutationOptions(refresh))
  const busy = open.isPending || stop.isPending || start.isPending || remove.isPending

  return (
    <Card data-testid="box-card" data-state={box.state}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {box.name}
          <StatusBadge status={phase.status} label={phase.label} />
        </CardTitle>
        <CardDescription>
          {placeOf(box.location)} · {specOf(box.size)}
        </CardDescription>
        <CardAction className="flex flex-wrap justify-end gap-2">
          {canOpen(box) ? (
            <Button disabled={busy} onClick={() => open.mutate({ id: box.id })}>
              {open.isPending ? <Spinner /> : <ExternalLinkIcon />}
              Open box
            </Button>
          ) : null}
          {canStop(box) ? (
            <Button variant="outline" disabled={busy} onClick={() => stop.mutate({ id: box.id })}>
              <SquareIcon />
              Stop
            </Button>
          ) : null}
          {canStart(box) ? (
            <Button variant="outline" disabled={busy} onClick={() => start.mutate({ id: box.id })}>
              <PlayIcon />
              Start
            </Button>
          ) : null}
          {canDelete(box) ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Delete ${box.name}`}
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2Icon />
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      {step !== undefined || box.state === "failed" || (canOpen(box) && !box.onboardingComplete) ? (
        <CardContent>
          {step !== undefined ? (
            <div className="space-y-3">
              <ProgressSteps steps={SETUP_STEPS} current={step} />
              <p className="text-muted-foreground text-xs">
                A new box takes about two minutes. You can leave this page.
              </p>
            </div>
          ) : box.state === "failed" ? (
            <Alert variant="destructive">
              <AlertDescription>
                {box.lastError ?? "Setting up the box failed."} Delete it and create a new one; if
                it happens again, contact support.
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex items-start gap-2 rounded-lg bg-muted p-3 text-sm">
              <SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <p>
                <b>Finish setup:</b> open the box to connect your AI account, pick a role and give
                it a first task.
              </p>
            </div>
          )}
        </CardContent>
      ) : null}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${box.name}?`}
        description="This deletes the server with everything on it: files, logins and agent history. It cannot be undone."
        confirmLabel="Delete box"
        onConfirm={() => remove.mutate({ id: box.id })}
      />
    </Card>
  )
}
