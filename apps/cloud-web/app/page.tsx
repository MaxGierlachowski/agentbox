"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"
import { PageError, PageLoading } from "@/components/loading"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { nextPath, useMe } from "@/lib/session"

/** Sends a visitor to the step they left off at, or to /login when signed out. */
export default function Home() {
  const router = useRouter()
  const me = useMe()
  useEffect(() => {
    if (me.data) router.replace(nextPath(me.data))
  }, [me.data, router])

  if (me.isError && !isUnauthorized(me.error))
    return (
      <main className="flex min-h-dvh">
        <PageError message={errorMessage(me.error)} onRetry={() => me.refetch()} />
      </main>
    )
  return (
    <main className="flex min-h-dvh">
      <h1 className="sr-only">Agentbox Cloud</h1>
      <PageLoading />
    </main>
  )
}
