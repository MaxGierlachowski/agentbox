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
import { KeyValueList } from "@workspace/ui/composites/key-value-list"
import { StatusBadge } from "@workspace/ui/composites/status-badge"
import { formatDistanceToNow } from "date-fns"
import { ArrowUpRightIcon, MessageSquareIcon, MonitorIcon, SmartphoneIcon } from "lucide-react"
import Link from "next/link"
import { QueryError } from "@/components/query-error"
import { RunsTable } from "@/components/runs-table"
import { useSetupAreas } from "@/components/setup-list"
import { setupHref } from "@/lib/onboarding"
import { orpc } from "@/lib/orpc"
import { serviceName } from "@/lib/services"

export default function OverviewPage() {
  const info = useQuery(orpc.system.info.queryOptions())
  const services = useQuery({ ...orpc.system.services.queryOptions(), refetchInterval: 15_000 })
  const runs = useQuery(orpc.runs.list.queryOptions({ input: { limit: 5 } }))
  const me = useQuery(orpc.auth.me.queryOptions())
  // An account without a name carries the first part of its email instead, nothing to greet with.
  const name = me.data?.name
  const firstName = name === me.data?.login.split("@")[0] ? null : name?.split(" ")[0]
  const open = useSetupAreas().data?.filter((a) => !a.done).length
  const healthy = services.data?.filter((s) => s.healthy).length ?? 0

  return (
    <>
      <section className="relative overflow-hidden rounded-2xl border bg-card p-6 sm:p-8">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-[radial-gradient(circle,var(--color-muted),transparent_70%)]"
        />
        <div className="relative space-y-4">
          <div className="space-y-1">
            <div className="h-5 text-muted-foreground text-sm">
              {info.data ? (
                info.data.hostname
              ) : info.isError ? null : (
                <Skeleton className="h-4 w-24" />
              )}
            </div>
            <h1 className="font-semibold text-2xl tracking-tight sm:text-3xl">
              {firstName ? `Hi ${firstName}, your box is ready.` : "Your box is ready."}
            </h1>
            <p className="max-w-xl text-muted-foreground">
              Work with Ace in the chat. Manage your box here.
            </p>
            {open ? (
              <p className="text-sm">
                <Link href={setupHref("apply")} className="underline underline-offset-4">
                  {open} parts of your setup are still open
                </Link>
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" asChild>
              <a href="/hermes/">
                <MessageSquareIcon />
                Chat in Agentbox
                <ArrowUpRightIcon />
              </a>
            </Button>
            <Button size="lg" variant="outline" asChild>
              <Link href="/desktop/">
                <MonitorIcon />
                Browser
              </Link>
            </Button>
            <Button size="lg" variant="outline" asChild>
              <Link href="/devices/?pair=1">
                <SmartphoneIcon />
                Pair a device
              </Link>
            </Button>
          </div>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Services</CardTitle>
            <CardDescription>
              {services.data
                ? `${healthy} of ${services.data.length} healthy`
                : services.isError
                  ? "Status unknown"
                  : "Checking…"}
            </CardDescription>
            <CardAction>
              <Button variant="ghost" size="sm" asChild>
                <Link href="/settings/#doctor">Doctor</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            {services.data ? (
              <ul className="divide-y">
                {services.data.map((s) => (
                  <li key={s.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-sm">{serviceName(s).name}</p>
                      <p className="truncate text-muted-foreground text-xs">
                        {serviceName(s).description}
                      </p>
                    </div>
                    {!s.healthy && (
                      <span className="hidden text-muted-foreground text-xs sm:inline">
                        {s.message}
                      </span>
                    )}
                    <StatusBadge
                      status={!s.active ? "fail" : s.healthy ? "ok" : "warn"}
                      label={!s.active ? "Stopped" : s.healthy ? "Healthy" : "Degraded"}
                    />
                  </li>
                ))}
              </ul>
            ) : services.isError ? (
              <QueryError query={services} title="Could not check the services" />
            ) : (
              <Skeleton className="h-40" />
            )}
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>This box</CardTitle>
          </CardHeader>
          <CardContent>
            {info.data ? (
              <KeyValueList
                items={[
                  { label: "Version", value: info.data.version },
                  { label: "Platform", value: `${info.data.platform}/${info.data.arch}` },
                  { label: "Reachable at", value: info.data.lanUrl ?? window.location.host },
                  {
                    label: "Up since",
                    value: formatDistanceToNow(new Date(info.data.startedAt), { addSuffix: true }),
                  },
                  ...(info.data.certFingerprint
                    ? [
                        {
                          label: "Certificate fingerprint",
                          value: (
                            <span title={info.data.certFingerprint}>
                              {info.data.certFingerprint}
                            </span>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            ) : info.isError ? (
              <QueryError query={info} title="Could not load the box details" />
            ) : (
              <Skeleton className="h-28" />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent runs</CardTitle>
          <CardDescription>Installs, clones and checks</CardDescription>
          <CardAction>
            <Button variant="ghost" size="sm" asChild>
              <Link href="/runs/">All runs</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {runs.data?.length ? (
            <RunsTable runs={runs.data} />
          ) : runs.data ? (
            <p className="py-6 text-center text-muted-foreground text-sm">No runs yet.</p>
          ) : runs.isError ? (
            <QueryError query={runs} title="Could not load recent runs" />
          ) : (
            <Skeleton className="h-24" />
          )}
        </CardContent>
      </Card>
    </>
  )
}
