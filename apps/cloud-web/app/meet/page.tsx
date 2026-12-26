import type { Metadata } from "next"
import { Suspense } from "react"
import { PageLoading } from "@/components/loading"
import { MeetPage } from "./meet"

export const metadata: Metadata = { title: "Meet Ace" }

export default function Page() {
  return (
    <main className="flex min-h-dvh flex-col">
      <Suspense fallback={<PageLoading />}>
        <MeetPage />
      </Suspense>
    </main>
  )
}
