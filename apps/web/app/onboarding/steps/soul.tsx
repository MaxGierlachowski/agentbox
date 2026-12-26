"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@workspace/ui/components/alert-dialog"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { SoulEditor } from "@workspace/ui/composites/soul-editor"
import { RotateCcwIcon } from "lucide-react"
import { useState } from "react"
import { Choice, toggle } from "@/components/choice"
import { ACE_RULES, rulesIn, withRules } from "@/lib/ace-rules"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

export function SoulStep() {
  const w = useWizard()
  const queryClient = useQueryClient()
  const soul = useQuery(orpc.soul.get.queryOptions())
  const [draft, setDraft] = useState<string | null>(null)
  const markdown = draft ?? soul.data?.markdown ?? ""
  const rules = rulesIn(markdown)
  const dirty = draft !== null && draft !== soul.data?.markdown

  const save = useMutation(
    orpc.soul.save.mutationOptions({
      onSuccess: (s) => queryClient.setQueryData(orpc.soul.get.queryKey(), s),
    }),
  )
  const regenerate = useMutation(
    orpc.soul.regenerate.mutationOptions({
      onSuccess: (s) => {
        queryClient.setQueryData(orpc.soul.get.queryKey(), s)
        setDraft(null)
        toast.success("Instructions reset")
      },
      onError: (e) =>
        toast.error("Could not reset the instructions", { description: errorMessage(e) }),
    }),
  )

  async function onContinue() {
    try {
      if (dirty) await save.mutateAsync({ markdown })
    } catch (err) {
      toast.error("Could not save the instructions", { description: errorMessage(err) })
      return
    }
    await w.advance()
  }

  return (
    <StepLayout
      title="How Ace works"
      description={
        w.embedded
          ? "Tap what fits. You can change it in your own words at any time."
          : "The instructions Ace follows in every chat. Tap what fits or change them in your own words. The part about you and this box is kept up to date for you."
      }
      onContinue={onContinue}
      continueLabel={w.embedded ? undefined : "Save"}
      pending={save.isPending}
      hint={dirty && !w.embedded ? "You have unsaved changes." : undefined}
      actions={
        w.embedded ? null : (
          <ResetButton pending={regenerate.isPending} onConfirm={() => regenerate.mutate({})} />
        )
      }
    >
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">Ways of working</legend>
        {ACE_RULES.map(({ label, line }) => (
          <Choice
            key={line}
            on={rules.includes(line)}
            disabled={!soul.data}
            onClick={() => setDraft(withRules(markdown, toggle(rules, line)))}
          >
            {label}
          </Choice>
        ))}
      </fieldset>
      {w.embedded ? null : soul.data ? (
        <SoulEditor
          value={markdown}
          generated={soul.data.generated}
          onChange={setDraft}
          disabled={regenerate.isPending}
        />
      ) : (
        <Skeleton className="h-96" />
      )}
    </StepLayout>
  )
}

function ResetButton({ pending, onConfirm }: { pending: boolean; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={pending}>
          {pending ? <Spinner /> : <RotateCcwIcon />}
          Reset
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset the instructions?</AlertDialogTitle>
          <AlertDialogDescription>
            They are written again from your answers. Your changes are removed; a copy of the old
            text stays on the box.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep my text</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
