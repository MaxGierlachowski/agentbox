import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import type { Metadata } from "next"
import Link from "next/link"
import { TopBar } from "@/components/brand-link"
import { T } from "@/components/translated"

export const metadata: Metadata = { title: "Page not found" }

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar crumb="Cloud" />
      <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-24 text-center">
        <p className="font-mono text-brand-ink text-sm">404</p>
        <h1 className="font-[680] text-4xl tracking-display">
          <T text="This page does not exist" />
        </h1>
        <p className="max-w-md text-ink-muted">
          <T text="The link may be old or mistyped. Your boxes are safe and one click away." />
        </p>
        <ShimmerButton asChild>
          <Link href="/">
            <T text="Go to your boxes" />
          </Link>
        </ShimmerButton>
      </main>
    </div>
  )
}
