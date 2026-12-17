"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { Me } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { KeyRound, Monitor } from "lucide-react"
import { useRouter } from "next/navigation"
import { type FormEvent, type ReactNode, useState } from "react"
import { Field, Notice } from "@/components/field"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TypedConfirm } from "@/components/typed-confirm"
import { api } from "@/lib/api"
import { forgetBanner } from "@/lib/banner"
import { errorMessage } from "@/lib/errors"
import { dateTime, deviceName, longDate } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { passkeyError, registerPasskey } from "@/lib/passkey"

export function AccountView() {
  return (
    <PanelShell
      crumb="Account"
      title="Account"
      description="Your profile, passkeys and signed in browsers."
    >
      {(me) => <Account me={me} />}
    </PanelShell>
  )
}

function Account({ me }: { me: Me }) {
  return (
    <div className="flex flex-col gap-[18px]">
      <Profile me={me} />
      <Passkeys />
      <Sessions />
      <DangerZone me={me} />
    </div>
  )
}

function Profile({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(me.user.name)
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => client.account.update({ name: name.trim() }),
    onSuccess: () => {
      toast.success("Name saved.")
      return queryClient.invalidateQueries({ queryKey: orpc.me.key() })
    },
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError("Enter your name.")
    setError(null)
    save.mutate()
  }
  return (
    <Section
      title="Profile"
      description={`Signed in as ${me.user.email}. Your name appears in the panel and in our emails.`}
    >
      <form noValidate onSubmit={submit} className="flex flex-col gap-4 sm:flex-row sm:items-end">
        <Field
          className="flex-1"
          label="Name"
          autoComplete="name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          error={error ?? (save.error ? errorMessage(save.error) : null)}
        />
        <ShimmerButton
          type="submit"
          tone="ghost"
          loading={save.isPending}
          disabled={name.trim() === me.user.name}
          className="sm:mb-1"
        >
          Save
        </ShimmerButton>
      </form>
    </Section>
  )
}

function Passkeys() {
  const queryClient = useQueryClient()
  const passkeys = useQuery(orpc.account.passkeys.queryOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.account.passkeys.key() })
  const only = passkeys.data?.length === 1
  const add = useMutation({
    mutationFn: () => registerPasskey({}),
    onSuccess: () => {
      toast.success("Passkey added.")
      return refresh()
    },
  })
  const remove = useMutation({
    mutationFn: (id: string) => client.account.removePasskey({ id }),
    onSuccess: () => {
      toast.success("Passkey removed.")
      return refresh()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <Section
      title="Passkeys"
      description="Add a passkey on every device you sign in from, so you never get locked out."
      action={
        <ShimmerButton tone="ghost" loading={add.isPending} onClick={() => add.mutate()}>
          Add a passkey
        </ShimmerButton>
      }
    >
      {add.error && (
        <Notice tone="danger" role="alert" className="mb-4">
          {passkeyError(add.error)}
        </Notice>
      )}
      <List loading={passkeys.isPending} error={passkeys.error}>
        {passkeys.data?.map((p) => (
          <Row
            key={p.id}
            icon={<KeyRound aria-hidden className="size-4" />}
            title={p.label || "Passkey"}
            meta={`Added ${longDate(p.createdAt)}${p.lastUsedAt ? ` · last used ${dateTime(p.lastUsedAt)}` : ""}`}
            action={
              only ? (
                <span className="text-[12.5px] text-ink-faint">
                  Your only passkey. Add another to remove it.
                </span>
              ) : (
                <ShimmerButton
                  tone="ghost"
                  className="h-8 px-3 text-[13px]"
                  aria-label={`Remove passkey ${p.label}`}
                  loading={remove.isPending && remove.variables === p.id}
                  onClick={() => remove.mutate(p.id)}
                >
                  Remove
                </ShimmerButton>
              )
            }
          />
        ))}
      </List>
    </Section>
  )
}

function Sessions() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const sessions = useQuery(orpc.account.sessions.queryOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.account.sessions.key() })
  const revoke = useMutation({
    mutationFn: (id: string) => client.account.revokeSession({ id }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })
  const others = useMutation({
    mutationFn: () => client.account.revokeOtherSessions(),
    onSuccess: () => {
      toast.success("Signed out on all other devices.")
      return refresh()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      forgetBanner()
      queryClient.clear()
      router.replace("/login")
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const hasOthers = (sessions.data?.length ?? 0) > 1
  return (
    <Section
      title="Sessions"
      description="Browsers that are signed in to your account."
      action={
        <div className="flex flex-wrap gap-2.5">
          {hasOthers && (
            <ShimmerButton tone="ghost" loading={others.isPending} onClick={() => others.mutate()}>
              Sign out everywhere else
            </ShimmerButton>
          )}
          <ShimmerButton tone="ghost" loading={logout.isPending} onClick={() => logout.mutate()}>
            Sign out
          </ShimmerButton>
        </div>
      }
    >
      <List loading={sessions.isPending} error={sessions.error}>
        {sessions.data?.map((s) => (
          <Row
            key={s.id}
            icon={<Monitor aria-hidden className="size-4" />}
            title={
              <span className="flex items-center gap-2">
                {deviceName(s.userAgent)}
                {s.current && <SignalPill tone="live">This browser</SignalPill>}
              </span>
            }
            meta={`Signed in ${longDate(s.createdAt)} · last active ${dateTime(s.lastSeenAt)}`}
            action={
              !s.current && (
                <ShimmerButton
                  tone="ghost"
                  className="h-8 px-3 text-[13px]"
                  aria-label={`Sign out ${deviceName(s.userAgent)}`}
                  loading={revoke.isPending && revoke.variables === s.id}
                  onClick={() => revoke.mutate(s.id)}
                >
                  Sign out
                </ShimmerButton>
              )
            }
          />
        ))}
      </List>
    </Section>
  )
}

function DangerZone({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  return (
    <Section
      title="Delete account"
      description="Cancels your subscription, deletes your boxes with everything on them and removes your personal data. This cannot be undone."
      action={
        <ShimmerButton
          tone="ghost"
          className="border-danger text-danger"
          onClick={() => setOpen(true)}
        >
          Delete account
        </ShimmerButton>
      }
    >
      <TypedConfirm
        open={open}
        onOpenChange={setOpen}
        title="Delete your account?"
        description="Your subscription is canceled right away, your boxes are destroyed and your personal data is deleted."
        expected={me.user.email}
        fieldLabel="Type your email address to confirm"
        confirmLabel="Delete account"
        onConfirm={async (typed) => {
          await client.account.delete({ confirmEmail: typed })
          forgetBanner()
          queryClient.clear()
          router.replace("/signup")
        }}
      />
    </Section>
  )
}

function List({
  loading,
  error,
  children,
}: {
  loading: boolean
  error: unknown
  children: ReactNode
}) {
  if (loading) return <p className="text-ink-muted text-sm">Loading…</p>
  if (error)
    return (
      <Notice tone="danger" role="alert">
        {errorMessage(error)}
      </Notice>
    )
  return <ul className="divide-y divide-hairline rounded-2xl border border-hairline">{children}</ul>
}

function Row({
  icon,
  title,
  meta,
  action,
}: {
  icon: ReactNode
  title: ReactNode
  meta: string
  action?: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-3.5 px-4 py-3">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-hairline-strong bg-surface-sunken text-ink-muted">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-sm">{title}</p>
        <p className="text-ink-faint text-xs">{meta}</p>
      </div>
      {action}
    </li>
  )
}
