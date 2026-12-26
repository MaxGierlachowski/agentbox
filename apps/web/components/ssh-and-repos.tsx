"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { RemoteRepo, SshStatus } from "@workspace/contract"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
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
import { CopyField } from "@workspace/ui/composites/copy-field"
import { formatDistanceToNow } from "date-fns"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  LockIcon,
  SearchIcon,
} from "lucide-react"
import { useState } from "react"
import { Choice, toggle } from "@/components/choice"
import { CliLoginCard } from "@/components/connect-cards"
import { errorMessage } from "@/lib/errors"
import { client, orpc } from "@/lib/orpc"

const PROVIDERS = [
  { host: "github.com", cli: "gh", name: "GitHub" },
  { host: "gitlab.com", cli: "glab", name: "GitLab" },
  { host: "bitbucket.org", cli: null, name: "Bitbucket" },
] as const
type Host = (typeof PROVIDERS)[number]["host"]

/**
 * Where the owner's code is: sign in once, the box adds its SSH key there by itself, then the
 * projects to bring are picked. `picked` holds clone addresses.
 */
export function CodePicker({
  picked,
  onPick,
}: {
  picked: string[]
  onPick: (picked: string[]) => void
}) {
  const clis = useQuery(orpc.clis.status.queryOptions())
  const ssh = useQuery(orpc.ssh.status.queryOptions())
  const [choice, setChoice] = useState<Host | null>(null)
  const userOf = (cli: string | null) => clis.data?.find((c) => c.id === cli && c.authed)?.user
  const connected = (p: (typeof PROVIDERS)[number]) =>
    p.cli ? Boolean(userOf(p.cli)) : ssh.data?.registered[p.host]
  if (!clis.data || !ssh.data) return <Skeleton className="h-48" />

  const provider =
    PROVIDERS.find((p) => p.host === choice) ?? PROVIDERS.find(connected) ?? PROVIDERS[0]
  return (
    <div className="space-y-4">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">
          <h2>Where is your code?</h2>
        </legend>
        {PROVIDERS.map((p) => (
          <Button
            key={p.host}
            variant="outline"
            aria-pressed={p === provider}
            className="h-10 flex-1 rounded-xl aria-pressed:border-primary aria-pressed:bg-primary/10"
            onClick={() => setChoice(p.host)}
          >
            {connected(p) ? (
              <CircleCheckIcon className="text-emerald-600 dark:text-emerald-400" aria-hidden />
            ) : null}
            {p.name}
          </Button>
        ))}
      </fieldset>
      {!provider.cli ? (
        <Bitbucket ssh={ssh.data} picked={picked} onPick={onPick} />
      ) : connected(provider) ? (
        <>
          <KeyLine
            host={provider.host}
            text={`Signed in to ${provider.name} as @${userOf(provider.cli)}.`}
            added={ssh.data.registered[provider.host]}
          />
          <RepoPicker key={provider.host} host={provider.host} picked={picked} onPick={onPick} />
        </>
      ) : (
        <CliLoginCard key={provider.cli} cli={provider.cli} />
      )}
    </div>
  )
}

/** The box adds its key right after the sign-in; the button is for when that did not work. */
function KeyLine({
  host,
  text,
  added,
}: {
  host: "github.com" | "gitlab.com"
  text: string
  added: boolean
}) {
  const queryClient = useQueryClient()
  const add = useMutation({
    mutationFn: async () => {
      await client.ssh.generate()
      return client.ssh.register({ host })
    },
    onSuccess: (d) => queryClient.setQueryData(orpc.ssh.status.queryKey(), d),
    onError: (e) => toast.error("Could not add the key", { description: errorMessage(e) }),
  })
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-sm">
      <CircleCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />
      {text}
      {added ? (
        " Your box added its SSH key there."
      ) : (
        <Button
          variant="link"
          size="sm"
          className="h-6 p-0"
          disabled={add.isPending}
          onClick={() => add.mutate()}
        >
          {add.isPending ? <Spinner /> : null}
          Add an SSH key too
        </Button>
      )}
    </p>
  )
}

/** Bitbucket has no sign-in for command lines: the owner adds the box's key there once. */
function Bitbucket({
  ssh,
  picked,
  onPick,
}: {
  ssh: SshStatus
  picked: string[]
  onPick: (picked: string[]) => void
}) {
  const queryClient = useQueryClient()
  const update = {
    onSuccess: (d: SshStatus) => queryClient.setQueryData(orpc.ssh.status.queryKey(), d),
  }
  const generate = useMutation(orpc.ssh.generate.mutationOptions(update))
  const check = useMutation(orpc.ssh.check.mutationOptions(update))
  const [address, setAddress] = useState("")
  const mine = picked.filter((url) => url.includes("bitbucket.org"))
  const valid = /bitbucket\.org[:/][\w.-]+\/[\w.-]+/.test(address)

  if (ssh.registered["bitbucket.org"])
    return (
      <div className="space-y-3">
        <p className="flex items-center gap-2 text-muted-foreground text-sm">
          <CircleCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />
          Bitbucket is connected.
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!valid) return
            // The page copies a whole command: git clone git@bitbucket.org:team/app.git
            const url = address.trim().replace(/^git clone\s+/, "")
            onPick([...new Set([...picked, url])])
            setAddress("")
          }}
        >
          <Input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            aria-label="Repository address"
            placeholder="git@bitbucket.org:team/app.git"
          />
          <Button type="submit" variant="outline" disabled={!valid}>
            Add
          </Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {mine.map((url) => (
            <Choice key={url} on onClick={() => onPick(toggle(picked, url))}>
              {url.replace(/^.*bitbucket\.org[:/]/, "").replace(/\.git$/, "")}
            </Choice>
          ))}
        </div>
      </div>
    )

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect Bitbucket</CardTitle>
        <CardDescription>
          Your box has its own key. Add it to your Bitbucket account once, then your agents can work
          with your repositories.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {ssh.publicKey ? (
          <>
            <CopyField value={ssh.publicKey} />
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <a
                  href="https://bitbucket.org/account/settings/ssh-keys/"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    void navigator.clipboard?.writeText(ssh.publicKey ?? "").catch(() => {})
                  }
                >
                  Copy key and open Bitbucket
                  <ExternalLinkIcon />
                </a>
              </Button>
              <Button
                variant="outline"
                disabled={check.isPending}
                onClick={() => check.mutate({ host: "bitbucket.org" })}
              >
                {check.isPending ? <Spinner /> : null}
                Check connection
              </Button>
            </div>
          </>
        ) : (
          <Button onClick={() => generate.mutate({})} disabled={generate.isPending}>
            {generate.isPending ? <Spinner /> : null}
            Create the key
          </Button>
        )}
        {generate.isError || check.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(check.error ?? generate.error)}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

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

/** The repositories of one account, the latest first. */
function RepoPicker({
  host,
  picked,
  onPick,
}: {
  host: "github.com" | "gitlab.com"
  picked: string[]
  onPick: (picked: string[]) => void
}) {
  const repos = useQuery(orpc.repos.list.queryOptions({ input: { host } }))
  const [filter, setFilter] = useState("")
  const sorted = [...(repos.data ?? [])]
    .filter((r) => r.fullName.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""))

  if (repos.isPending) return <Skeleton className="h-40" />
  if (repos.isError)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm" role="alert">
        Could not load your repositories.
        <Button size="sm" variant="outline" onClick={() => void repos.refetch()}>
          Try again
        </Button>
      </div>
    )
  return (
    <div className="space-y-3">
      <div className="relative">
        <SearchIcon
          className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Which projects should come to your box?"
          aria-label="Filter repositories"
          className="pl-8"
        />
      </div>
      <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border" aria-label="Repositories">
        {sorted.map((r) => (
          <RepoRow
            key={r.sshUrl}
            repo={r}
            checked={picked.includes(r.sshUrl)}
            onToggle={() => onPick(toggle(picked, r.sshUrl))}
          />
        ))}
        {!sorted.length ? (
          <li className="p-6 text-center text-muted-foreground text-sm">No repositories found.</li>
        ) : null}
      </ul>
    </div>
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
                On your box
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
