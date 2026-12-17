import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"

export function PageLoading({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex min-h-[50dvh] flex-1 items-center justify-center gap-3">
      <HermesOrb state="thinking" />
      <span className="text-ink-muted text-sm">{label}…</span>
    </div>
  )
}

export function PageError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex min-h-[50dvh] flex-1 flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <p className="max-w-md text-ink-muted">{message}</p>
      <ShimmerButton tone="ghost" onClick={onRetry}>
        Try again
      </ShimmerButton>
    </div>
  )
}
