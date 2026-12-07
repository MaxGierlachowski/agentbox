import type { OnboardingStep } from "@workspace/contract"
import type { ComponentType } from "react"
import { AccountsStep } from "./steps/accounts"
import { AgentsStep } from "./steps/agents"
import { AiStep } from "./steps/ai"
import { ApplyStep } from "./steps/apply"
import { BrowserStep } from "./steps/browser"
import { ReposStep } from "./steps/repos"
import { RoleStep } from "./steps/role"
import { SoulStep } from "./steps/soul"
import { ToolkitStep } from "./steps/toolkit"

/** One screen per onboarding step: shown by the wizard, or inside the setup chat. */
export const screens: Record<OnboardingStep, ComponentType> = {
  ai: AiStep,
  role: RoleStep,
  toolkit: ToolkitStep,
  soul: SoulStep,
  accounts: AccountsStep,
  repos: ReposStep,
  agents: AgentsStep,
  browser: BrowserStep,
  apply: ApplyStep,
}
