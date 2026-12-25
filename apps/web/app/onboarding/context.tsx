"use client"

import type { OnboardingPatch, OnboardingState, OnboardingStep } from "@workspace/contract"
import { createContext, useContext } from "react"

/** What is picked on the last screen; kept while another form is open. */
export interface LastAnswers {
  repos: string[]
  /** Null until changed: the rules Ace already has. */
  rules: string[] | null
  task: string
}

export interface WizardApi {
  state: OnboardingState
  step: OnboardingStep
  /** Onboarding was finished before: a form opened from Settings. */
  rerun: boolean
  save: (patch: OnboardingPatch) => Promise<OnboardingState>
  /** Marks the current step done (optionally saving more) and moves on. */
  advance: (patch?: OnboardingPatch) => Promise<void>
  skip: () => Promise<void>
  /** Opens another form; finishing it comes back to the screen it was opened from. */
  goto: (step: OnboardingStep) => void
  /** Leaves the current form without marking it done. */
  back: () => void
  /** Finishes onboarding and opens Agentbox (full page load), with a task to start with if given. */
  openHermes: (task?: string) => Promise<void>
  answers: LastAnswers
  setAnswers: (patch: Partial<LastAnswers>) => void
  busy: boolean
  /** Rendered as a screen inside the setup chat: inline buttons, no page header. */
  embedded?: boolean
}

export const WizardContext = createContext<WizardApi | null>(null)

export function useWizard(): WizardApi {
  const ctx = useContext(WizardContext)
  if (!ctx) throw new Error("useWizard outside <Wizard>")
  return ctx
}
