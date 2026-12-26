"use client"

import { useMutation } from "@tanstack/react-query"
import { toast } from "@workspace/ui/components/sonner"
import { useState } from "react"
import { GitIdentityCard, useGitIdentity } from "@/components/connect-cards"
import { AdvancedSsh, CodePicker } from "@/components/ssh-and-repos"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

export function ReposStep() {
  const w = useWizard()
  const identity = useGitIdentity()
  const [picked, setPicked] = useState<string[]>([])
  const clone = useMutation(orpc.repos.clone.mutationOptions())

  async function onContinue() {
    try {
      if (!w.embedded && identity.canSave) await identity.save()
      if (picked.length)
        w.setAnswers({ cloneRunId: (await clone.mutateAsync({ repos: picked })).id })
    } catch (err) {
      toast.error("Could not bring your projects", { description: errorMessage(err) })
      return
    }
    await w.advance()
  }

  return (
    <StepLayout
      title="Code and projects"
      description="Every repository you pick becomes a project in Agentbox: its own board, where Ace and your agents know the code. They are copied in the background."
      continueLabel={
        picked.length
          ? `Bring ${picked.length} project${picked.length === 1 ? "" : "s"}`
          : undefined
      }
      onContinue={onContinue}
      pending={clone.isPending || identity.saving}
    >
      <CodePicker picked={picked} onPick={setPicked} />
      {!w.embedded ? (
        <>
          <GitIdentityCard identity={identity} />
          <AdvancedSsh />
        </>
      ) : null}
    </StepLayout>
  )
}
