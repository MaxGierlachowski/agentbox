"use client"

import { useQuery } from "@tanstack/react-query"
import { ApiKeysCard, ClaudeAccountsCard, HermesModelCard } from "@/components/ai-settings"
import { orpc } from "@/lib/orpc"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

/** All AI settings as a step: opened from Settings, or in the step by step setup. */
export function AiStep() {
  const w = useWizard()
  const ready = useQuery(orpc.ai.status.queryOptions()).data?.hermes.ready === true
  // Guided setup: the assistant needs a model to lead the chat that follows.
  const required = w.state.mode === "guide" && !w.embedded && !w.rerun
  return (
    <StepLayout
      title="Connect your AI"
      description="Add one API key. It runs Ace, and with an Anthropic or OpenRouter key your coding agents too."
      hint={
        ready
          ? "Ace is ready."
          : required
            ? "Add an API key to continue."
            : "Add an API key, or come back to it later."
      }
      continueDisabled={required && !ready}
    >
      <div className="grid gap-4 xl:grid-cols-2">
        <ApiKeysCard />
        <ClaudeAccountsCard />
      </div>
      <HermesModelCard plan={w.rerun} />
    </StepLayout>
  )
}
