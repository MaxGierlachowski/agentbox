import type { Metadata } from "next"
import { Suspense } from "react"
import { TopBar } from "@/components/brand-link"
import { PageLoading } from "@/components/loading"
import { ConnectDevice } from "./connect-device"

export const metadata: Metadata = { title: "Sign in to the app" }

export default function ConnectPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar crumb="Cloud" className="h-[72px] pl-5 sm:pl-12" />
      <main className="flex flex-1 items-center justify-center px-5 pt-6 pb-16">
        <div className="w-full max-w-[420px]">
          <Suspense fallback={<PageLoading />}>
            <ConnectDevice />
          </Suspense>
        </div>
      </main>
    </div>
  )
}
