"use client"

import { useQuery } from "@tanstack/react-query"
import { ApiKeysCard, ClaudeAccountsCard, HermesModelCard } from "@/components/ai-settings"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

export function AiStep() {
  const w = useWizard()
  const ai = useQuery(orpc.ai.status.queryOptions())
  const ready = ai.data?.hermes.ready === true
  // Guided setup: Hermes needs a model to lead the chat that follows.
  const guided = w.state.mode === "guide" && !w.embedded
  return (
    <StepLayout
      title="Connect your AI"
      description={
        guided
          ? "Sign in with your Claude subscription or add an API key, and pick a model for Hermes. Then Hermes walks you through the rest of the setup in a chat."
          : "Sign in with your Claude subscription, add API keys, or both. Hermes needs one working model; everything else is optional."
      }
      hint={
        ready
          ? "Hermes has a model."
          : guided
            ? "Pick a model for Hermes below to continue."
            : "Pick a model for Hermes below, or come back to it later."
      }
      continueLabel={guided ? "Continue with Hermes" : undefined}
      continueDisabled={guided && !ready}
    >
      <div className="grid gap-4 xl:grid-cols-2">
        <ClaudeAccountsCard />
        <ApiKeysCard />
      </div>
      <HermesModelCard />
    </StepLayout>
  )
}
