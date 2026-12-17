import type { Metadata } from "next"
import { Suspense } from "react"
import { PageLoading } from "@/components/loading"
import { Provisioning } from "./provisioning"

export const metadata: Metadata = { title: "Your box is being built" }

export default function ProvisioningPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Provisioning />
    </Suspense>
  )
}
