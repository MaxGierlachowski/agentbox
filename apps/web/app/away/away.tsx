"use client"

import { useQuery } from "@tanstack/react-query"
import { BeamCard } from "@workspace/ui/composites/onboarding/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { AceSphere } from "@workspace/ui/composites/stage/ace-sphere"
import { ArrowRightIcon } from "lucide-react"
import Link from "next/link"
import { QueryError } from "@/components/query-error"
import { SetupStage } from "@/components/setup-stage"
import { t } from "@/lib/i18n"
import { orpc } from "@/lib/orpc"
import { DomainField } from "./domain-field"
import { RelayField } from "./relay-field"

/** After the claim, before Ace: optional, how to sign in outside the own network. */
export function Away() {
  const door = useQuery(orpc.signin.door.queryOptions())
  return (
    <SetupStage>
      <BeamCard className="space-y-5 p-6 sm:p-8">
        <div className="space-y-2 text-center">
          <AceSphere size={30} className="mx-auto" />
          <h1 className="text-balance font-[680] text-[28px] text-ob-ink leading-tight tracking-tight">
            {t("Sign in from anywhere")}
          </h1>
          <p className="text-balance text-ob-ink-muted text-sm leading-relaxed">
            {t(
              "Phones and computers always connect with a QR code. With a domain of your own, a name and a password are enough, too.",
            )}
          </p>
        </div>
        {door.data ? <DomainField door={door.data} /> : null}
        <RelayField />
        {door.isError ? <QueryError query={door} title={t("Could not load the settings")} /> : null}
        <div className="space-y-3">
          <ShimmerButton asChild size="lg" className="w-full">
            <Link href="/">
              {t("Go on to Ace")}
              <ArrowRightIcon />
            </Link>
          </ShimmerButton>
          <p className="text-center text-ob-ink-muted text-xs">
            {t("You can change this later in the settings under Team.")}
          </p>
        </div>
      </BeamCard>
    </SetupStage>
  )
}
