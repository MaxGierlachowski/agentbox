"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog"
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
import { useRef, useState } from "react"
import { errorMessage } from "@/lib/errors"

async function restore(file: File) {
  const res = await fetch("/api/restore", { method: "POST", body: file })
  const { error, failed = [] } = await res.json().catch(() => ({}))
  if (res.ok) return failed as string[]
  throw new Error(error ?? "Could not bring your work back")
}

/** The owner's work as one archive: out of this box, and into this one from another. */
export function DataCards() {
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Download your work</CardTitle>
          <CardDescription>
            One archive with your files, all chats, and the instructions, memory, skills and
            routines of your assistants. Connected accounts and keys stay on this box. Files that
            could not be read are listed in not-included.txt.
          </CardDescription>
          <CardAction>
            <Button asChild variant="outline">
              <a href="/api/download" download>
                Download
              </a>
            </Button>
          </CardAction>
        </CardHeader>
      </Card>
      <RestoreCard />
    </div>
  )
}

function RestoreCard() {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const queries = useQueryClient()
  const bringBack = useMutation({
    mutationFn: restore,
    onSuccess: (failed) => {
      if (failed.length === 0) toast.success("Your work is back")
      else toast.warning(`Your work is back, but not these assistants: ${failed.join(", ")}`)
      return queries.invalidateQueries()
    },
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Bring your work back</CardTitle>
        <CardDescription>
          Choose a download from this or another Agentbox, for example after moving to a new box.
        </CardDescription>
        <CardAction>
          <Button
            variant="outline"
            disabled={bringBack.isPending}
            onClick={() => input.current?.click()}
          >
            {bringBack.isPending ? <Spinner /> : null}
            {bringBack.isPending ? "Bringing it back" : "Choose file"}
          </Button>
        </CardAction>
        <input
          ref={input}
          type="file"
          accept=".gz,.tgz,application/gzip"
          aria-label="Download to bring back"
          hidden
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            e.target.value = ""
          }}
        />
      </CardHeader>
      {bringBack.isError ? (
        <CardContent>
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(bringBack.error)}
          </p>
        </CardContent>
      ) : null}
      <AlertDialog open={file !== null} onOpenChange={(open) => !open && setFile(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Bring back {file?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The chats on this box are replaced by the ones in the file, and so are files, skills
              and instructions with the same name. Everything else stays. Ace restarts at the end.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => file && bringBack.mutate(file)}>
              Replace and bring back
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
