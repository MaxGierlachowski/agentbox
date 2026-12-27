"use client"

import { ORPCError } from "@orpc/client"
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import dynamic from "next/dynamic"
import { NuqsAdapter } from "nuqs/adapters/next/app"
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useState } from "react"
import { RouteFocus } from "@/components/route-focus"
import { loginHere } from "@/lib/auth"
import { isUnauthorized } from "@/lib/errors"
import { browserLanguage, serverText, setLanguage, useLanguage } from "@/lib/i18n"

/** Toasts are never part of the first paint: load them after hydration. */
const Toaster = dynamic(() => import("@workspace/ui/components/sonner").then((m) => m.Toaster), {
  ssr: false,
})

/** Client errors (4xx) are answers, not glitches: never retry them. */
const isClientError = (error: unknown) => error instanceof ORPCError && error.status < 500

/** The titles of the pages come from the static HTML in English. */
function TitleLanguage() {
  useEffect(() => {
    const translate = () => {
      const [page = "", app] = document.title.split(/(?= · Agentbox Cloud$)/)
      const title = app ? serverText(page) + app : page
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
  const lang = useLanguage()
  useEffect(() => setLanguage(browserLanguage()), [])
  // Also shows the page, which the script in the layout hides until its language is right.
  useLayoutEffect(() => {
    document.documentElement.lang = lang
  }, [lang])
  return (
    <QueryClientProvider client={queryClient}>
      <NuqsAdapter>
        <Fragment key={lang}>{children}</Fragment>
        <TitleLanguage />
        <RouteFocus />
        <Toaster theme="dark" closeButton position="top-center" />
      </NuqsAdapter>
    </QueryClientProvider>
  )
}
