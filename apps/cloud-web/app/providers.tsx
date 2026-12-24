"use client"

import { ORPCError } from "@orpc/client"
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import dynamic from "next/dynamic"
import { NuqsAdapter } from "nuqs/adapters/next/app"
import { type ReactNode, useState } from "react"
import { RouteFocus } from "@/components/route-focus"
import { loginHere } from "@/lib/auth"
import { isUnauthorized } from "@/lib/errors"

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
        // A session that expired while the page was open: an action answers 401, so go to the
        // sign in page instead of showing "Unauthorized" next to a button. (Queries do the same
        // through useMe.)
        mutationCache: new MutationCache({
          onError: (error) => {
            if (isUnauthorized(error)) window.location.replace(loginHere())
          },
        }),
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
        <RouteFocus />
        <Toaster theme="dark" closeButton position="top-center" />
      </NuqsAdapter>
    </QueryClientProvider>
  )
}
