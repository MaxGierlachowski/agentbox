"use client"

import { useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { Spinner } from "@workspace/ui/components/spinner"
import { CopyField } from "@workspace/ui/composites/copy-field"
import { type Status, StatusBadge } from "@workspace/ui/composites/status-badge"
import { LogOutIcon, RefreshCwIcon } from "lucide-react"
import type { ReactNode } from "react"
import { Brand } from "@/components/brand"
import { QueryError } from "@/components/query-error"
import { api, appAnswers, go } from "@/lib/api"
import { orpc } from "@/lib/orpc"
import { serviceName } from "@/lib/services"

/** What is left of the console: help for the time agentbox-ui itself does not start. */
export function Repair() {
  const signOut = async () => {
    await api.logout().catch(() => {})
    go("/login/")
  }
  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-8 sm:py-12">
      <div className="flex items-center justify-between">
        <Brand />
        <Button variant="ghost" size="sm" onClick={signOut}>
          <LogOutIcon />
          Sign out
        </Button>
      </div>
      <AppState />
      <Services />
      <Checks />
      <Card>
        <CardHeader>
          <CardTitle>Download your work</CardTitle>
          <CardDescription>
            Your files, all chats, and what your assistants know, in one file. Connected accounts
            and keys stay on this box.
          </CardDescription>
          <CardAction>
            <Button asChild variant="outline">
              <a href="/api/download" download>
                Download
              </a>
            </Button>
          </CardAction>
        </CardHeader>
      </Card>
    </main>
  )
}

function AppState() {
  const app = useQuery({ queryKey: ["app"], queryFn: appAnswers, refetchInterval: 5000 })
  const cloud = useQuery(orpc.system.cloud.queryOptions())
  if (app.data === undefined) return <Skeleton className="h-28" />
  if (app.data) {
    return (
      <section className="space-y-3">
        <h1 className="font-semibold text-2xl tracking-tight">Agentbox is running</h1>
        <p className="text-muted-foreground">Your chats and all settings are in Agentbox.</p>
        <Button asChild size="lg">
          <a href="/hermes/">Open Agentbox</a>
        </Button>
      </section>
    )
  }
  return (
    <section className="space-y-3">
      <h1 className="font-semibold text-2xl tracking-tight">Agentbox does not start right now</h1>
      <p className="text-muted-foreground">
        After a restart or an update this takes a minute, and this page notices by itself. Your work
        is safe on the box.
      </p>
      {cloud.data ? (
        <>
          <p>Still not back? Restart the box from your Agentbox account.</p>
          <Button asChild variant="outline">
            <a href={cloud.data.dashboard}>Open your Agentbox account</a>
          </Button>
        </>
      ) : cloud.isPending ? null : (
        <>
          <p>
            Still not back? Run this on the box. It repairs the installation and keeps your work.
          </p>
          <CopyField value="sudo agentbox up" />
        </>
      )}
    </section>
  )
}

function Services() {
  const services = useQuery({ ...orpc.system.services.queryOptions(), refetchInterval: 10_000 })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Parts of the box</CardTitle>
      </CardHeader>
      <CardContent>
        {services.data ? (
          <ul className="divide-y">
            {services.data.map((s) => (
              <Row
                key={s.id}
                status={!s.active ? "fail" : s.healthy ? "ok" : "warn"}
                label={!s.active ? "Stopped" : s.healthy ? "Running" : "Has a problem"}
              >
                <p className="font-medium">{serviceName(s).name}</p>
                <p className="text-muted-foreground text-xs">{serviceName(s).description}</p>
              </Row>
            ))}
          </ul>
        ) : services.isError ? (
          <QueryError query={services} title="Could not check the parts of the box" />
        ) : (
          <Skeleton className="h-40" />
        )}
      </CardContent>
    </Card>
  )
}

function Checks() {
  const doctor = useQuery(orpc.system.doctor.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Checks</CardTitle>
        <CardDescription>For whoever helps you with the box</CardDescription>
        <CardAction>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void doctor.refetch()}
            disabled={doctor.isFetching}
          >
            {doctor.isFetching ? <Spinner /> : <RefreshCwIcon />}
            Run again
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {doctor.data ? (
          <ul className="divide-y">
            {doctor.data.checks
              .filter((c) => !c.id.startsWith("service."))
              .map((c) => (
                <Row key={c.id} status={c.level}>
                  {c.message}
                </Row>
              ))}
          </ul>
        ) : doctor.isError ? (
          <QueryError query={doctor} title="Could not run the checks" />
        ) : (
          <Skeleton className="h-32" />
        )}
      </CardContent>
    </Card>
  )
}

function Row({ status, label, children }: { status: Status; label?: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2.5 text-sm">
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {/* The badge's own colours are too light on white for small text. */}
      <StatusBadge status={status} label={label} className={READABLE[status]} />
    </li>
  )
}

const READABLE: Partial<Record<Status, string>> = {
  ok: "text-emerald-700 dark:text-emerald-400",
  warn: "text-amber-700 dark:text-amber-400",
  fail: "text-red-700 dark:text-red-400",
}
