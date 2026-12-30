"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type {
  Me,
  MemberRole,
  TeamAction,
  TeamActivity,
  TeamPeople,
} from "@workspace/cloud-contract"
import { toast } from "@workspace/ui/components/sonner"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import { Mail, UserRound } from "lucide-react"
import { useRouter } from "next/navigation"
import { type FormEvent, useEffect, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Field, Notice } from "@/components/field"
import { List, Row } from "@/components/list"
import { PanelShell } from "@/components/panel-shell"
import { Section } from "@/components/section"
import { TextButton } from "@/components/text-button"
import { isDeleting, useBoxes } from "@/lib/boxes"
import { errorMessage } from "@/lib/errors"
import { dateTime, longDate } from "@/lib/format"
import { type Text, t } from "@/lib/i18n"
import { client, orpc } from "@/lib/orpc"
import { canManage } from "@/lib/session"
import { useJourney } from "@/lib/use-config"

type Member = TeamPeople["members"][number]

const ROLES: Record<MemberRole, Text> = {
  member: "Member: opens, starts and stops boxes",
  admin: "Admin: also orders boxes, pays and invites",
}

export function TeamView() {
  const router = useRouter()
  const journey = useJourney()
  // The new panel shows the team under Access.
  useEffect(() => {
    if (journey) router.replace("/access")
  }, [journey, router])
  return (
    <PanelShell
      crumb={t("Team")}
      title={t("Team")}
      description={t(
        "Work on the same boxes with your colleagues. People are free, you pay per box.",
      )}
    >
      {(me) => (
        // Another team starts with fresh forms.
        <div key={me.team.id} className="flex flex-col gap-[18px]">
          {canManage(me) && <Invite />}
          <People me={me} />
          {canManage(me) && <Name me={me} />}
          {canManage(me) && <Activity />}
        </div>
      )}
    </PanelShell>
  )
}

const usePeopleRefresh = () => {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: orpc.team.key() })
}

function RoleSelect({
  value,
  label,
  disabled,
  onChange,
  className = "",
}: {
  value: MemberRole
  label: string
  disabled?: boolean
  onChange: (role: MemberRole) => void
  className?: string
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as MemberRole)}
      className={`cursor-pointer rounded-xl border border-hairline-strong bg-surface-sunken px-3 text-ink ${className}`}
    >
      <option value="member">{t("Member")}</option>
      <option value="admin">{t("Admin")}</option>
    </select>
  )
}

export function Invite() {
  const journey = useJourney()
  const refresh = usePeopleRefresh()
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<MemberRole>("member")
  const [error, setError] = useState<string | null>(null)
  const boxes = useBoxes().data?.filter((b) => !isDeleting(b))
  const rightsInBox = Boolean(boxes?.length) && boxes?.every((b) => b.membersInBox)
  /** Invited without an email from us: the admin has to tell them. */
  const [tell, setTell] = useState<string | null>(null)
  const invite = useMutation({
    mutationFn: (to: string) => client.team.invite({ email: to, role }),
    onSuccess: ({ emailed }, to) => {
      setEmail("")
      setTell(emailed ? null : to)
      if (emailed) toast.success(t("We emailed {to}.", { to }))
      return refresh()
    },
    onError: (err) => setError(errorMessage(err)),
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const to = email.trim().toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(to)) return setError(t("Enter a valid email address."))
    setError(null)
    invite.mutate(to)
  }
  async function copy() {
    const text = t("Join my team on Agentbox: {origin}/team (use {tell} to sign in)", {
      origin: window.location.origin,
      tell: tell ?? "",
    })
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t("Copied."))
    } catch {
      toast.error(t("Copying did not work. Send them the address of this page."))
    }
  }
  return (
    <Section
      title={t("Invite somebody")}
      description={
        rightsInBox
          ? t(
              "What each person may do, you set in the box. Whoever may give Ace tasks can reach almost everything on it. For things not everybody should see, use a separate box.",
            )
          : journey
            ? t(
                "Whoever uses a box sees its files, its browser and every account connected on it. For things not everybody should see, use a separate box.",
              )
            : t(
                "Everybody in the team works on a box with full access: its files, its browser and every account connected on it. For things not everybody should see, use a separate box and choose who can use it.",
              )
      }
    >
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <Field
            className="flex-1"
            label={t("Email address")}
            type="email"
            autoComplete="off"
            placeholder={journey ? "sam@example.com" : "colleague@company.com"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={error}
          />
          <RoleSelect
            label={t("Role")}
            value={role}
            onChange={setRole}
            className="h-12 text-[15px] sm:mt-[29px]"
          />
          <ShimmerButton
            type="submit"
            size={journey ? "lg" : "md"}
            loading={invite.isPending}
            className="h-12 sm:mt-[29px]"
          >
            {journey ? t("Send invitation") : t("Invite")}
          </ShimmerButton>
        </div>
        {!journey && <p className="text-[13px] text-ink-muted">{t(ROLES[role])}.</p>}
      </form>
      {tell && (
        <Notice
          role="status"
          tone="caution"
          className="mt-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <span className="wrap-anywhere">
            {t(
              "{email} is invited, but we could not send the email. Send them the link yourself, they join after signing in with that address.",
              { email: tell },
            )}
          </span>
          <ShimmerButton tone="ghost" onClick={copy}>
            {t("Copy invitation")}
          </ShimmerButton>
        </Notice>
      )}
    </Section>
  )
}

export function People({ me, description }: { me: Me; description?: string }) {
  const journey = useJourney()
  const refresh = usePeopleRefresh()
  const people = useQuery(orpc.team.people.queryOptions())
  const [removing, setRemoving] = useState<Member | null>(null)
  const onError = (err: Error) => toast.error(errorMessage(err))
  const setRole = useMutation({
    mutationFn: (input: { userId: string; role: MemberRole }) => client.team.setRole(input),
    onSuccess: refresh,
    onError,
  })
  const revoke = useMutation({
    mutationFn: (id: string) => client.team.revokeInvite({ id }),
    onSuccess: refresh,
    onError,
  })
  const manage = canManage(me)
  return (
    <Section
      title={t("People")}
      description={description ?? t("Who works in {team}.", { team: me.team.name })}
    >
      <List loading={people.isPending} error={people.error}>
        {people.data?.members.map((m) => (
          <Row
            key={m.userId}
            icon={<UserRound aria-hidden className="size-4" />}
            title={
              <span className="flex items-center gap-2">
                <span className="wrap-anywhere">{m.name || m.email}</span>
                {m.you && <SignalPill tone="live">{t("You")}</SignalPill>}
              </span>
            }
            meta={
              journey && m.role === "owner" ? t("{email} · Owner", { email: m.email }) : m.email
            }
            action={
              <span className="flex items-center gap-4 text-[13px] text-ink-muted">
                {m.role === "owner" ? (
                  !journey && t("Owner")
                ) : manage && !m.you ? (
                  <RoleSelect
                    label={t("Role of {email}", { email: m.email })}
                    value={m.role}
                    disabled={setRole.isPending}
                    onChange={(role) => setRole.mutate({ userId: m.userId, role })}
                    className="h-9"
                  />
                ) : m.role === "admin" ? (
                  t("Admin")
                ) : (
                  t("Member")
                )}
                {m.role !== "owner" && (manage || m.you) && (
                  <TextButton
                    danger
                    aria-label={m.you ? t("Leave team") : t("Remove {email}", { email: m.email })}
                    onClick={() => setRemoving(m)}
                  >
                    {m.you ? t("Leave") : t("Remove")}
                  </TextButton>
                )}
              </span>
            }
          />
        ))}
        {people.data?.invites.map((i) => (
          <Row
            key={i.id}
            icon={<Mail aria-hidden className="size-4" />}
            title={<span className="wrap-anywhere">{i.email}</span>}
            meta={t(
              i.role === "admin"
                ? "Invited as admin · valid until {date}"
                : "Invited as member · valid until {date}",
              { date: longDate(i.expiresAt) },
            )}
            action={
              <TextButton
                danger
                disabled={revoke.isPending}
                aria-label={t("Revoke the invitation of {email}", { email: i.email })}
                onClick={() => revoke.mutate(i.id)}
              >
                {t("Revoke")}
              </TextButton>
            }
          />
        ))}
      </List>
      {removing && <Remove member={removing} me={me} onClose={() => setRemoving(null)} />}
    </Section>
  )
}

function Remove({ member, me, onClose }: { member: Member; me: Me; onClose: () => void }) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const refresh = usePeopleRefresh()
  const { you, email, userId } = member
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={you ? t("Leave {team}?", { team: me.team.name }) : t("Remove {email}?", { email })}
      description={
        you
          ? t("You can no longer open the boxes of this team. An admin can invite you again.")
          : t(
              "They can no longer open your boxes, within a minute. Phones and computers they paired are disconnected within a few minutes.",
            )
      }
      confirmLabel={you ? t("Leave team") : t("Remove")}
      danger
      onConfirm={async () => {
        await client.team.remove({ userId })
        if (!you) return refresh()
        await queryClient.resetQueries()
        router.push("/boxes")
      }}
    />
  )
}

const DID: Record<TeamAction, (a: TeamActivity) => string> = {
  "box.created": (a) => t("configured the box {target}", a),
  "box.opened": (a) => t("opened {target}", a),
  "box.started": (a) => t("started {target}", a),
  "box.stopped": (a) => t("stopped {target}", a),
  "box.restarted": (a) => t("restarted {target}", a),
  "box.restored": (a) => t("restored a backup of {target}", a),
  "box.deleted": (a) => t("deleted {target}", a),
  "box.access": (a) =>
    a.detail === "all"
      ? t("opened {target} to everybody", a)
      : t("limited who can use {target}", a),
  "team.invited": (a) => t(a.detail === "admin" ? "invited a new admin" : "invited a new member"),
  "team.joined": () => t("joined the team"),
  "team.role": (a) =>
    t(a.detail === "admin" ? "made {target} an admin" : "made {target} a member", a),
  "team.removed": (a) => (a.by === a.target ? t("left the team") : t("removed {target}", a)),
}

export function Activity() {
  const activity = useQuery(orpc.team.activity.queryOptions())
  const [all, setAll] = useState(false)
  const entries = activity.data ?? []
  return (
    <Section title={t("Activity")} description={t("Who did what with your boxes and your team.")}>
      {activity.isSuccess && entries.length === 0 ? (
        <p className="text-ink-muted text-sm">{t("Nothing yet.")}</p>
      ) : (
        <List loading={activity.isPending} error={activity.error}>
          {entries.slice(0, all ? undefined : 8).map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5 text-sm"
            >
              <span className="wrap-anywhere text-ink-muted">
                <span className="font-medium text-ink">{a.by}</span> {DID[a.action](a)}
              </span>
              <time dateTime={a.at} className="text-ink-faint text-xs">
                {dateTime(a.at)}
              </time>
            </li>
          ))}
        </List>
      )}
      {!all && entries.length > 8 && (
        <TextButton onClick={() => setAll(true)}>{t("Show more")}</TextButton>
      )}
    </Section>
  )
}

export function Name({ me }: { me: Me }) {
  const journey = useJourney()
  const queryClient = useQueryClient()
  const [name, setName] = useState(me.team.name)
  const save = useMutation({
    mutationFn: () => client.team.rename({ name: name.trim() }),
    onSuccess: () => {
      toast.success(t("Name saved."))
      return queryClient.invalidateQueries({ queryKey: orpc.me.key() })
    },
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    save.mutate()
  }
  return (
    <Section title={t("Team name")} description={t("Your colleagues see it in the invitation.")}>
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
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          error={save.error ? t("Use letters, numbers and spaces, up to 40 characters.") : null}
        />
        <ShimmerButton
          type="submit"
          tone={journey ? "light" : "ghost"}
          size={journey ? "lg" : "md"}
          loading={save.isPending}
          disabled={!name.trim() || name.trim() === me.team.name}
          className={journey ? undefined : "sm:mb-1"}
        >
          {t("Save")}
        </ShimmerButton>
      </form>
    </Section>
  )
}
