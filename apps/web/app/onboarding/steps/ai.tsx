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
  const checking = ai.data?.hermes.checking === true
  // Guided setup: Hermes needs a model to lead the chat that follows.
  const guided = w.state.mode === "guide" && !w.embedded
  return (
    <StepLayout
      title="Connect your AI"
      description={
        guided
          ? "Sign in with Claude once, or add an Anthropic API key. That sets up your coding agents and Hermes. Then Hermes walks you through the rest of the setup in a chat."
          : "Sign in with Claude once, or add an Anthropic API key. That sets up your coding agents and Hermes. More accounts and keys are optional."
      }
      hint={
        ready
          ? "Hermes is ready."
          : checking
            ? "Checking that Hermes answers…"
            : guided
              ? "Sign in or add a key to continue."
              : "Sign in or add a key, or come back to it later."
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
