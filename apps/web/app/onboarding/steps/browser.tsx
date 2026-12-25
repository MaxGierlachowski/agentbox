"use client"

import { useIsMobile } from "@workspace/ui/hooks/use-mobile"
import { BrowserFrame } from "@/components/browser-frame"
import { SiteChecklist } from "@/components/site-checklist"
import { useWizard } from "../context"
import { StepLayout } from "../step-layout"

export function BrowserStep() {
  const w = useWizard()
  const phone = useIsMobile()
  return (
    <StepLayout
      title="Browser logins"
      description="This is the box's own Chrome. Sign in once here and your agents can use those sites too. Logins stay on the box."
      continueLabel="Done"
    >
      <div className={w.embedded ? "grid gap-4" : "grid gap-4 xl:grid-cols-[1fr_16rem]"}>
        <BrowserFrame className="md:h-[55svh] md:min-h-80 xl:h-[62svh]" />
        {!phone ? (
          <aside className="space-y-3 rounded-xl border bg-card p-4" aria-labelledby="sites-title">
            <h2 id="sites-title" className="font-medium text-sm">
              Suggested sign-ins
            </h2>
            <SiteChecklist sites={w.state.suggestedSites} />
          </aside>
        ) : null}
      </div>
    </StepLayout>
  )
}
