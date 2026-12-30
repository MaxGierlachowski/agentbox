"use client"

import { ORPCError } from "@orpc/client"
import { MISSING_RIGHT } from "@workspace/contract"
import { useRouter } from "next/navigation"
import { useEffect } from "react"
import { appAnswers, go } from "@/lib/api"
import { newAddress } from "@/lib/moved"
import { client } from "@/lib/orpc"
import { FullPageSpinner, Gate } from "./gate"

/** Leads from an address of the old console to its new place, or to the repair page while Agentbox is down. */
export function Forward() {
  return (
    <Gate>
      <Leave />
    </Gate>
  )
}

function Leave() {
  const router = useRouter()
  useEffect(() => {
    async function leave() {
      if (!(await appAnswers())) return router.replace("/repair/")
      const setupDone = await client.onboarding.get().then(
        ({ finishedAt }) => finishedAt !== null,
        // Whoever may not set up the box has nothing to finish either.
        (error) => {
          if (error instanceof ORPCError && error.code === MISSING_RIGHT) return true
          throw error
        },
      )
      go(newAddress(window.location, setupDone))
    }
    leave().catch(() => router.replace("/repair/"))
  }, [router])
  return <FullPageSpinner />
}
