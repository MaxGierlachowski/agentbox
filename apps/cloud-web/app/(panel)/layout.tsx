"use client"

import { useQuery } from "@tanstack/react-query"
import { toast } from "@workspace/ui/components/sonner"
import { Brand } from "@workspace/ui/composites/brand"
import { ErrorState } from "@workspace/ui/composites/error-state"
import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { type ReactNode, useEffect } from "react"
import { BillingBanner } from "../../components/billing-banner"
import { FullPageSpinner } from "../../components/full-page-spinner"
import { authErrorMessage, signInPath } from "../../lib/auth"
import { errorMessage, isUnauthorized, orpc } from "../../lib/orpc"

const NAV = [
  { href: "/", label: "Boxes" },
  { href: "/billing/", label: "Billing" },
  { href: "/account/", label: "Account" },
]

/** Signed-in pages. The api checks the session on every call; this only routes to sign-in. */
export default function PanelLayout({ children }: { children: ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const me = useQuery(orpc.auth.me.queryOptions())
  const signedOut = isUnauthorized(me.error)

  // Signed out: to sign-in, back here afterwards. A failed sign-in (`/?auth_error=`) is shown there;
  // with a session still alive it is a toast.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const authError = params.get("auth_error")
    if (signedOut) {
      if (authError) router.replace(`/sign-in/?auth_error=${encodeURIComponent(authError)}`)
      else router.replace(signInPath(`${window.location.pathname}${window.location.search}`))
    } else if (me.isSuccess && authError) {
      toast.error(authErrorMessage(authError))
      router.replace(window.location.pathname)
    }
  }, [signedOut, me.isSuccess, router])

  if (me.isError && !signedOut) {
    return (
      <div className="mx-auto max-w-md p-6 pt-24">
        <ErrorState
          title="The panel is not responding"
          message={errorMessage(me.error)}
          onRetry={() => void me.refetch()}
          retrying={me.isFetching}
        />
      </div>
    )
  }
  if (!me.isSuccess) return <FullPageSpinner />

  const active = (href: string) =>
    href === "/" ? pathname === "/" : pathname.replace(/\/?$/, "/").startsWith(href)

  return (
    <div className="min-h-svh">
      <header className="sticky top-0 z-10 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-4 md:px-6">
          <Link href="/" aria-label="Boxes">
            <Brand subtitle="Hosted" />
          </Link>
          <nav className="flex gap-1 text-sm" aria-label="Main">
            {[...NAV, ...(me.data.admin ? [{ href: "/admin/", label: "Admin" }] : [])].map((n) => (
              <Link
                key={n.href}
                href={n.href}
                aria-current={active(n.href) ? "page" : undefined}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:text-foreground",
                  active(n.href) && "bg-muted text-foreground",
                )}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <span className="ml-auto hidden truncate text-muted-foreground text-sm sm:inline">
            {me.data.email}
          </span>
        </div>
      </header>
      <main className="mx-auto flex max-w-5xl flex-col gap-6 p-4 md:p-6">
        <BillingBanner />
        {children}
      </main>
    </div>
  )
}
