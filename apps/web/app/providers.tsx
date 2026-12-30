"use client"

import { isDefinedError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Toaster } from "@workspace/ui/components/sonner"
import { TooltipProvider } from "@workspace/ui/components/tooltip"
import { NuqsAdapter } from "nuqs/adapters/next/app"
import { type ReactNode, useEffect, useState } from "react"
import { RouteFocus } from "@/components/route-focus"
import { ThemeProvider } from "@/components/theme-provider"
import { language, serverText } from "@/lib/i18n"
import { useMounted } from "@/lib/use-mounted"

const isUnauthorized = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error && error.status === 401

/** The titles of the pages come from the static HTML in English. */
function PageLanguage() {
  useEffect(() => {
    document.documentElement.lang = language()
    const translate = () => {
      const [page = "", app = ""] = document.title.split(/(?= · agentbox$)/)
      const title = serverText(page) + app
      if (title !== document.title) document.title = title
    }
    translate()
    const observer = new MutationObserver(translate)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [])
  return null
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 10_000,
            retry: (count, error) => !isUnauthorized(error) && !isDefinedError(error) && count < 2,
          },
        },
      }),
  )
  // The language is that of the browser, which the static HTML cannot know.
  const mounted = useMounted()
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <NuqsAdapter>
          <TooltipProvider>
            {mounted ? children : null}
            <PageLanguage />
            <RouteFocus />
            <Toaster richColors closeButton position="top-center" />
          </TooltipProvider>
        </NuqsAdapter>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
