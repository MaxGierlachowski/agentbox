"use client"

import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import dynamic from "next/dynamic"
import { NuqsAdapter } from "nuqs/adapters/next/app"
import { type ReactNode, useState } from "react"

/** Toasts are never part of the first paint: load them after hydration. */
const Toaster = dynamic(() => import("@workspace/ui/components/sonner").then((m) => m.Toaster), {
  ssr: false,
})

/** Client errors (4xx) are answers, not glitches: never retry them. */
const isClientError = (error: unknown) => error instanceof ORPCError && error.status < 500

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 10_000,
            retry: (count, error) => !isClientError(error) && count < 2,
          },
        },
      }),
  )
  return (
    <QueryClientProvider client={queryClient}>
      <NuqsAdapter>
        {children}
        <Toaster theme="dark" closeButton position="top-center" />
      </NuqsAdapter>
    </QueryClientProvider>
  )
}
