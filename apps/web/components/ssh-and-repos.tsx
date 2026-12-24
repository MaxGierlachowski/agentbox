"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { RemoteRepo } from "@workspace/contract"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { Checkbox } from "@workspace/ui/components/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import { Input } from "@workspace/ui/components/input"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { toast } from "@workspace/ui/components/sonner"
import { Spinner } from "@workspace/ui/components/spinner"
import { Tabs, TabsList, TabsTrigger } from "@workspace/ui/components/tabs"
import { CopyField } from "@workspace/ui/composites/copy-field"
import { formatDistanceToNow } from "date-fns"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  LockIcon,
  SearchIcon,
} from "lucide-react"
import { useState } from "react"
import { CliLoginCard } from "@/components/connect-cards"
import { RunLogDrawer } from "@/components/run-log"
import { errorMessage } from "@/lib/errors"
import { orpc } from "@/lib/orpc"

type Host = "github.com" | "gitlab.com"
const HOSTS: { host: Host; cli: "gh" | "glab"; name: string }[] = [
  { host: "github.com", cli: "gh", name: "GitHub" },
  { host: "gitlab.com", cli: "glab", name: "GitLab" },
]

/** Cloning uses the GitHub or GitLab sign-in; a key is only for other git servers and habits. */
export function AdvancedSsh() {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 rounded text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        Advanced: SSH key
        <ChevronDownIcon className="size-4 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-3">
        <SshKeyCard />
      </CollapsibleContent>
    </Collapsible>
  )
}

function SshKeyCard() {
  const queryClient = useQueryClient()
  const ssh = useQuery(orpc.ssh.status.queryOptions())
  const clis = useQuery(orpc.clis.status.queryOptions())
  const setData = (d: unknown) => queryClient.setQueryData(orpc.ssh.status.queryKey(), d as never)
  const generate = useMutation(orpc.ssh.generate.mutationOptions({ onSuccess: setData }))
  const register = useMutation(
    orpc.ssh.register.mutationOptions({
      onSuccess: (d, v) => {
        setData(d)
        toast.success(`Key added to ${v.host}`)
      },
      onError: (e) => toast.error("Could not add the key", { description: errorMessage(e) }),
    }),
  )
  const key = ssh.data?.publicKey
  const gitlab = clis.data?.find((c) => c.id === "glab")?.authed

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
          SSH key
        </CardTitle>
        <CardDescription>
          Only needed for git servers other than GitHub and GitLab. The private half never leaves
          the box.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {ssh.isPending ? <Skeleton className="h-10" /> : null}
        {ssh.data && !key ? (
          <Button onClick={() => generate.mutate({})} disabled={generate.isPending}>
            {generate.isPending ? <Spinner /> : null}
            Create SSH key
          </Button>
        ) : null}
        {key ? (
          <>
            <div className="space-y-1.5">
              <CopyField value={key} />
              <p className="font-mono text-muted-foreground text-xs">{ssh.data?.fingerprint}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" asChild>
                <a
                  href="https://github.com/settings/ssh/new"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => void navigator.clipboard?.writeText(key).catch(() => {})}
                >
                  Copy key and open GitHub
                  <ExternalLinkIcon />
                </a>
              </Button>
              {ssh.data?.registered["gitlab.com"] ? (
                <Badge
                  variant="outline"
                  className="h-8 gap-1.5 px-3 text-emerald-700 dark:text-emerald-400"
                >
                  <CircleCheckIcon className="size-3.5" aria-hidden />
                  Added to GitLab
                </Badge>
              ) : gitlab ? (
                <Button
                  variant="outline"
                  disabled={register.isPending}
                  onClick={() => register.mutate({ host: "gitlab.com" })}
                >
                  {register.isPending ? <Spinner /> : null}
                  Add to GitLab
                </Button>
              ) : null}
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  )
}

export function RepoPicker() {
  const clis = useQuery(orpc.clis.status.queryOptions())
  const authedHosts = HOSTS.filter((h) => clis.data?.find((c) => c.id === h.cli)?.authed)
  const [hostChoice, setHost] = useState<Host | null>(null)
  const host = hostChoice ?? authedHosts[0]?.host ?? null
  const repos = useQuery({
    ...orpc.repos.list.queryOptions({ input: { host: host ?? "github.com" } }),
    enabled: !!host,
  })
  const [filter, setFilter] = useState("")
  const [picked, setPicked] = useState<string[]>([])
  const [runId, setRunId] = useState<string | null>(null)
  const [drawer, setDrawer] = useState(false)
  const clone = useMutation(
    orpc.repos.clone.mutationOptions({
      onSuccess: (run) => {
        setRunId(run.id)
        setDrawer(true)
        setPicked([])
      },
      onError: (e) => toast.error("Could not start the clone", { description: errorMessage(e) }),
    }),
  )

  const sorted = [...(repos.data ?? [])]
    .filter((r) => !filter || r.fullName.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""))

  return (
    <Card>
      <CardHeader>
        <CardTitle>Repositories</CardTitle>
        <CardDescription>Your agents find them in the work folder of the box.</CardDescription>
        {picked.length ? (
          <CardAction>
            <Button onClick={() => clone.mutate({ repos: picked })} disabled={clone.isPending}>
              {clone.isPending ? <Spinner /> : <DownloadIcon />}
              Clone {picked.length} repo{picked.length === 1 ? "" : "s"}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-3">
        {clis.data && authedHosts.length === 0 ? (
          <div className="grid items-start gap-4">
            <CliLoginCard cli="gh" />
            <CliLoginCard cli="glab" />
          </div>
        ) : null}
        {authedHosts.length > 1 ? (
          <Tabs value={host ?? undefined} onValueChange={(v) => setHost(v as Host)}>
            <TabsList>
              {authedHosts.map((h) => (
                <TabsTrigger key={h.host} value={h.host}>
                  {h.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : null}
        {host ? (
          <>
            <div className="relative">
              <SearchIcon
                className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter repositories"
                aria-label="Filter repositories"
                className="pl-8"
              />
            </div>
            <ul
              className="divide-y rounded-lg border sm:max-h-96 sm:overflow-y-auto"
              aria-label="Repositories"
            >
              {repos.isPending
                ? [1, 2, 3].map((i) => (
                    <li key={i} className="p-3">
                      <Skeleton className="h-8" />
                    </li>
                  ))
                : null}
              {sorted.map((r) => (
                <RepoRow
                  key={r.sshUrl}
                  repo={r}
                  checked={picked.includes(r.sshUrl)}
                  onToggle={() =>
                    setPicked((p) =>
                      p.includes(r.sshUrl) ? p.filter((x) => x !== r.sshUrl) : [...p, r.sshUrl],
                    )
                  }
                />
              ))}
              {repos.isError ? (
                <li
                  className="flex flex-wrap items-center justify-center gap-3 p-6 text-sm"
                  role="alert"
                >
                  Could not load your repositories.
                  <Button size="sm" variant="outline" onClick={() => void repos.refetch()}>
                    Try again
                  </Button>
                </li>
              ) : null}
              {repos.data && sorted.length === 0 ? (
                <li className="p-6 text-center text-muted-foreground text-sm">
                  No repositories found.
                </li>
              ) : null}
            </ul>
          </>
        ) : null}
      </CardContent>
      <RunLogDrawer
        runId={runId}
        title="Cloning repositories"
        open={drawer}
        onOpenChange={setDrawer}
      />
    </Card>
  )
}

function RepoRow({
  repo,
  checked,
  onToggle,
}: {
  repo: RemoteRepo
  checked: boolean
  onToggle: () => void
}) {
  const id = `repo-${repo.sshUrl}`
  return (
    <li>
      <label
        htmlFor={id}
        className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-muted/40 has-disabled:cursor-default has-disabled:opacity-70"
      >
        <Checkbox
          id={id}
          className="mt-0.5"
          checked={checked || repo.cloned}
          disabled={repo.cloned}
          onCheckedChange={onToggle}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5 font-medium text-sm">
            {repo.fullName}
            {repo.private ? (
              <LockIcon className="size-3 text-muted-foreground" aria-label="Private" />
            ) : null}
            {repo.cloned ? (
              <Badge variant="secondary" className="h-5 px-1.5 font-normal text-[0.7rem]">
                Cloned
              </Badge>
            ) : null}
          </span>
          {repo.description ? (
            <span className="block truncate text-muted-foreground text-xs">{repo.description}</span>
          ) : null}
        </span>
        {repo.pushedAt ? (
          <span className="shrink-0 text-muted-foreground text-xs">
            {formatDistanceToNow(new Date(repo.pushedAt), { addSuffix: true })}
          </span>
        ) : null}
      </label>
    </li>
  )
}
