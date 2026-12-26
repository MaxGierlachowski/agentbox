"use client"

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
      const { finishedAt } = await client.onboarding.get()
      go(newAddress(window.location, finishedAt !== null))
    }
    leave().catch(() => router.replace("/repair/"))
  }, [router])
  return <FullPageSpinner />
}
