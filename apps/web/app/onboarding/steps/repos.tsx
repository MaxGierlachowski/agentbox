"use client"

import { AdvancedSsh, RepoPicker } from "@/components/ssh-and-repos"
import { StepLayout } from "../step-layout"

export function ReposStep() {
  return (
    <StepLayout
      title="Repositories"
      description="Pick the repositories your agents should work on. They are copied to the box in the background, so you can go on right away."
    >
      <RepoPicker />
      <AdvancedSsh />
    </StepLayout>
  )
}
