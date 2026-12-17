import type { Metadata } from "next"
import { Suspense } from "react"
import { FlowBar } from "@/components/flow-bar"
import { NewBox } from "./new-box"

export const metadata: Metadata = { title: "Configure your box" }

export default function NewBoxPage() {
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <div
        aria-hidden
        className="pointer-events-none absolute top-[60px] -right-[100px] h-[600px] w-[700px] rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.18),transparent)]"
      />
      <FlowBar crumb="New box" step={2} />
      <main>
        <Suspense>
          <NewBox />
        </Suspense>
      </main>
    </div>
  )
}
