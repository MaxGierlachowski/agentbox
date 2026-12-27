"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { Me } from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import { ExternalLink, KeyRound, Monitor, ShieldCheck } from "lucide-react"
import { useRouter } from "next/navigation"
import { type FormEvent, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Field } from "@/components/field"
import { InTheBox } from "@/components/in-the-box"
import { List, Row } from "@/components/list"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import { forgetBanner } from "@/lib/banner"
import { errorMessage } from "@/lib/errors"
import { dateTime, deviceName, longDate } from "@/lib/format"
import { t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { useConfig, useJourney } from "@/lib/use-config"
import { useLogout } from "@/lib/use-logout"

export function AccountView() {
  const journey = useJourney()
  return (
    <PanelShell
      crumb={t("Account")}
      title={t("Account")}
      description={
        journey
          ? t("Your profile, how you sign in and where you are signed in.")
          : t("Your profile, sign in security and signed in browsers.")
      }
    >
      {(me) => <Account me={me} />}
    </PanelShell>
  )
}

function Account({ me }: { me: Me }) {
  const journey = useJourney()
  return (
    <div className="flex flex-col gap-[18px]">
      <Profile me={me} />
      {journey ? <SignIn /> : <Security />}
      <Sessions />
      <InTheBox
        text={t(
          "This is your account with us. Your AI access, GitHub and the apps Ace uses are connected in the box, we never see them.",
        )}
        links={[
          [t("AI account"), "ai"],
          [t("Apps and services"), "apps"],
        ]}
      />
      <DangerZone me={me} />
    </div>
  )
}

function Profile({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const journey = useJourney()
  const [name, setName] = useState(me.user.name)
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => client.account.update({ name: name.trim() }),
    onSuccess: () => {
      toast.success(t("Name saved."))
      return queryClient.invalidateQueries({ queryKey: orpc.me.key() })
    },
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError(t("Enter your name."))
    setError(null)
    save.mutate()
  }
  return (
    <Section
      title={t("Profile")}
      description={`${t("Signed in as {email}.", { email: me.user.email })} ${
        journey ? t("Your team sees your name.") : t("Your name appears in the panel.")
      }`}
    >
      <form
        noValidate
        onSubmit={submit}
        className={cn(
          "flex sm:flex-row sm:items-end",
          journey ? "items-end gap-3" : "flex-col gap-4",
        )}
      >
        <Field
          className={cn("min-w-0 flex-1", journey && "sm:max-w-96")}
          label={t("Name")}
          autoComplete="name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          error={error ?? (save.error ? errorMessage(save.error) : null)}
        />
        <ShimmerButton
          type="submit"
          tone={journey ? "light" : "ghost"}
          size={journey ? "lg" : "md"}
          loading={save.isPending}
          disabled={name.trim() === me.user.name}
          className={journey ? undefined : "sm:mb-1"}
        >
          {t("Save")}
        </ShimmerButton>
      </form>
    </Section>
  )
}

/** Password, passkeys, two-factor and email live in the Agentbox account (Logto Account Center). */
function SignIn() {
  const config = useConfig()
  const url = config?.accountUrl
  return (
    <Section title={t("Sign in")} description={t("How you get into your Agentbox account.")}>
      <List loading={!config} error={null}>
        <Row
          icon={<KeyRound aria-hidden className="size-4" />}
          title={t("Passkey, password and email address")}
          meta={
            url
              ? t("Sign in with your face or fingerprint, or add a second step")
              : t("Being set up. Check back soon.")
          }
          action={
            url && (
              <a
                href={url}
                className="rounded text-[13px] text-brand-ink underline-offset-4 hover:underline"
              >
                {t("Manage")}
              </a>
            )
          }
        />
      </List>
    </Section>
  )
}

/** The same before the new journey. */
function Security() {
  const config = useConfig()
  const url = config?.accountUrl
  return (
    <Section
      title={t("Security")}
      description={t(
        "Password, passkeys and two-factor are managed in your Agentbox account. Change your email address there too.",
      )}
      action={
        url ? (
          <ShimmerButton tone="ghost" asChild>
            <a
              href={url}
              className="outline-none focus-visible:shadow-[0_0_0_3px_var(--stage,#07070a),0_0_0_5px_var(--brand)]"
            >
              <span className="relative">{t("Manage sign in")}</span>
              <ExternalLink aria-hidden className="relative size-4" />
            </a>
          </ShimmerButton>
        ) : undefined
      }
    >
      <div className="flex items-start gap-3.5 rounded-2xl border border-hairline px-4 py-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-hairline-strong bg-surface-sunken text-ink-muted">
          <ShieldCheck aria-hidden className="size-4" />
        </span>
        <p className="text-ink-muted text-sm leading-relaxed">
          {url
            ? t(
                "We recommend a passkey on every device you use and two-factor as a backup, so you never get locked out.",
              )
            : config
              ? t("Account settings are being set up. Check back soon.")
              : t("Loading…")}
        </p>
      </div>
    </Section>
  )
}

function Sessions() {
  const queryClient = useQueryClient()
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
      toast.success(t("Signed out on all other devices."))
      return refresh()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const logout = useLogout()
  const journey = useJourney()
  const hasOthers = (sessions.data?.length ?? 0) > 1
  return (
    <Section
      title={t("Sessions")}
      description={t("Browsers that are signed in to your account.")}
      action={
        hasOthers && (
          <ShimmerButton tone="ghost" loading={others.isPending} onClick={() => others.mutate()}>
            {t("Sign out everywhere else")}
          </ShimmerButton>
        )
      }
    >
      <List loading={sessions.isPending} error={sessions.error}>
        {sessions.data?.map((s) => (
          <Row
            key={s.id}
            icon={<Monitor aria-hidden className="size-4" />}
            title={
              <span className="flex items-center gap-2">
                {journey && s.current ? t("This browser") : deviceName(s.userAgent)}
                {s.current && (
                  <SignalPill tone="live">{journey ? t("Now") : t("This browser")}</SignalPill>
                )}
              </span>
            }
            meta={[
              journey && s.current && deviceName(s.userAgent),
              t("Signed in {date}", { date: longDate(s.createdAt) }),
              t("last active {time}", { time: dateTime(s.lastSeenAt) }),
            ]
              .filter(Boolean)
              .join(" · ")}
            action={
              journey ? (
                <TextButton
                  className="text-brand-ink"
                  aria-label={
                    s.current
                      ? t("Sign out here")
                      : t("Sign out {device}", { device: deviceName(s.userAgent) })
                  }
                  disabled={
                    s.current ? logout.isPending : revoke.isPending && revoke.variables === s.id
                  }
                  onClick={() => (s.current ? logout.mutate() : revoke.mutate(s.id))}
                >
                  {t("Sign out")}
                </TextButton>
              ) : (
                !s.current && (
                  <ShimmerButton
                    tone="ghost"
                    className="h-8 px-3 text-[13px]"
                    aria-label={t("Sign out {device}", { device: deviceName(s.userAgent) })}
                    loading={revoke.isPending && revoke.variables === s.id}
                    onClick={() => revoke.mutate(s.id)}
                  >
                    {t("Sign out")}
                  </ShimmerButton>
                )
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
  const journey = useJourney()
  const [open, setOpen] = useState(false)
  return (
    <Section
      title={t("Delete account")}
      className={cn(journey && "border-danger/40")}
      description={t(
        "Ends your subscriptions right away without a refund, deletes your boxes with everything on them and removes your personal data. This cannot be undone.",
      )}
      action={
        <ShimmerButton
          tone={journey ? "light" : "ghost"}
          className={journey ? "bg-danger text-stage" : "border-danger text-danger"}
          onClick={() => setOpen(true)}
        >
          {t("Delete account")}
        </ShimmerButton>
      }
    >
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("Delete your account?")}
        description={t(
          "Your subscriptions end now, the rest of the month is not refunded. Your boxes and everything on them are destroyed and your personal data is deleted. This cannot be undone.",
        )}
        typed={{ expected: me.user.email, label: t("Type your email address to confirm") }}
        confirmLabel={t("Delete account")}
        onConfirm={async (typed) => {
          await client.account.delete({ confirmEmail: typed })
          forgetBanner()
          queryClient.clear()
          toast.success(t("Your account is deleted."))
          router.replace("/login")
        }}
      />
    </Section>
  )
}
