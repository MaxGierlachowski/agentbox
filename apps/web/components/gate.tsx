"use client"

import { useQuery } from "@tanstack/react-query"
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { CircleAlertIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { type ReactNode, useEffect } from "react"
import { setupStatusQuery } from "@/lib/api"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { orpc } from "@/lib/orpc"

export function FullPageSpinner() {
  return (
    <div className="flex min-h-svh items-center justify-center" role="status">
      <Spinner className="size-6 text-muted-foreground" />
      <span className="sr-only">{t("Loading")}</span>
    </div>
  )
}

/**
 * Client-side navigation gate: unclaimed → /setup/, no session → /login/?next=…. The server
 * enforces auth on every call; this only routes.
 */
export function Gate({ children }: { children: ReactNode }) {
  const router = useRouter()
  const setup = useQuery(setupStatusQuery)
  const me = useQuery({ ...orpc.auth.me.queryOptions(), enabled: setup.data?.claimed === true })
  const unclaimed = setup.data?.claimed === false
  const unauthorized = isUnauthorized(me.error)

  useEffect(() => {
    if (unclaimed) router.replace("/setup/")
    else if (unauthorized) {
      const { pathname, search, hash } = window.location
      router.replace(`/login/?next=${encodeURIComponent(pathname + search + hash)}`)
    }
  }, [unclaimed, unauthorized, router])

  const error = setup.error ?? (unauthorized ? null : me.error)
  if (error) {
    return (
      <main className="flex min-h-svh items-center justify-center p-6">
        <Alert variant="destructive" className="max-w-md">
          <CircleAlertIcon />
          <AlertTitle>{t("agentbox is not responding as expected")}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{errorMessage(error)}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void (setup.error ? setup : me).refetch()}
            >
              {t("Try again")}
            </Button>
          </AlertDescription>
        </Alert>
      </main>
    )
  }
  return me.isSuccess ? children : <FullPageSpinner />
}
