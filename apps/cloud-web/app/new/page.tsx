import type { Metadata } from "next"
import { Suspense } from "react"
import { T } from "@/components/translated"
import { NewBox, NewBoxBar } from "./new-box"

export const metadata: Metadata = { title: "Configure your box" }

export default function NewBoxPage() {
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <div
        aria-hidden
        className="pointer-events-none absolute top-[60px] -right-[100px] h-[600px] w-[700px] rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.18),transparent)]"
      />
      <Suspense fallback={<div className="h-[65px]" />}>
        <NewBoxBar />
      </Suspense>
      <main className="relative mx-auto grid max-w-[1140px] grid-cols-[minmax(0,1fr)] gap-y-6 px-5 pt-8 pb-20 sm:px-8 lg:grid-cols-[minmax(0,640px)_410px] lg:grid-rows-[auto_1fr] lg:justify-between lg:gap-x-12 lg:pt-[105px] xl:px-0">
        <div className="lg:col-start-1">
          <h1
            id="new-box-title"
            className="font-[680] text-[32px] leading-tight tracking-display sm:text-4xl"
          >
            <T text="Configure your box" />
          </h1>
          <p className="mt-2 text-[15.5px] text-ink-muted">
            <T text="Name and location are fixed once the box is built." />
          </p>
        </div>
        <Suspense>
          <NewBox />
        </Suspense>
      </main>
    </div>
  )
}
