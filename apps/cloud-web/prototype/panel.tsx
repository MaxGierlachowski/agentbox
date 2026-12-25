import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { Check, Download, KeyRound, Laptop, Mail, Tablet, User, X } from "lucide-react"
import { type FormEvent, type ReactNode, useState } from "react"
import { stepsAt } from "./flow"
import {
  AgentboxMark,
  addDays,
  Confirm,
  cn,
  Dialog,
  Field,
  LinkButton,
  List,
  locationLabel,
  longDate,
  openBox,
  outside,
  PRICE,
  Row,
  Section,
  ShimmerButton,
  SignalPill,
  shortDate,
  TextButton,
  TopBar,
  toast,
  useNow,
} from "./kit"
import {
  type Box,
  currentBox,
  DOMAIN,
  go,
  isReady,
  type Page,
  type Person,
  page,
  progressOf,
  store,
  useProto,
} from "./state"

const TABS: { id: Page; label: string }[] = [
  { id: "boxes", label: "Boxes" },
  { id: "access", label: "Access" },
  { id: "billing", label: "Billing" },
  { id: "account", label: "Account" },
]
const euros = (cents: number) => `€${(cents / 100).toFixed(2)}`
const TRIAL_DAYS = 7
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const me = (s: { user: { name: string; email: string } }) => s.user.name || "You"

function since(from: number, now: number) {
  const m = Math.floor((now - from) / 60_000)
  if (m < 1) return "less than a minute"
  if (m < 60) return plural(m, "minute")
  return plural(Math.floor(m / 60), "hour")
}
const patchBox = (id: string, patch: Partial<Box>) =>
  store.set((s) => ({ boxes: s.boxes.map((b) => (b.id === id ? { ...b, ...patch } : b)) }))
const trialOf = (boxes: Box[]) => boxes.find((b) => b.trial)

export function Panel() {
  const s = useProto()
  const box = currentBox(s)
  const now = useNow(1000)
  const trial = trialOf(s.boxes)
  const signOut = () => {
    toast("You are signed out.")
    go("signup")
  }
  return (
    <div className="flex min-h-dvh flex-col">
      {trial && (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-hairline border-b bg-[linear-gradient(90deg,var(--brand-soft),transparent)] px-4 py-2.5 text-[13.5px] text-ink-muted sm:px-7">
          <SignalPill tone="brand">Trial</SignalPill>
          <span className="min-w-0 flex-1">
            <b className="font-[550] text-ink">{TRIAL_DAYS} days left</b> in your trial.{" "}
            {s.canceled[trial.id]
              ? `It ends on ${shortDate(addDays(TRIAL_DAYS, trial.createdAt))} and you will not be charged.`
              : `Your card is charged €${PRICE} on ${shortDate(addDays(TRIAL_DAYS, trial.createdAt))} unless you cancel.`}
          </span>
          {s.page !== "billing" && (
            <LinkButton className="no-underline hover:underline" onClick={() => page("billing")}>
              Manage billing
            </LinkButton>
          )}
        </div>
      )}
      <TopBar
        crumb={TABS.find((t) => t.id === s.page)?.label ?? ""}
        onHome={() => page("boxes")}
        actions={
          <>
            <button
              type="button"
              className="hidden cursor-pointer rounded hover:text-ink sm:inline"
              onClick={() => outside("Support", "A mail to the Agentbox support opens here.")}
            >
              Support
            </button>
            <button
              type="button"
              className="hidden cursor-pointer rounded hover:text-ink sm:inline"
              onClick={signOut}
            >
              Sign out
            </button>
            {box && isReady(box, now) && (
              <ShimmerButton tone="light" arrow className="max-w-56" onClick={() => openBox()}>
                <span className="block max-w-36 truncate">Open {box.name}</span>
              </ShimmerButton>
            )}
          </>
        }
      />
      <nav
        aria-label="Panel"
        className="flex gap-6 overflow-x-auto border-hairline border-b px-4 text-sm sm:px-7"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={t.id === s.page ? "page" : undefined}
            onClick={() => page(t.id)}
            className={cn(
              "cursor-pointer py-3.5 text-ink-muted transition-colors hover:text-ink",
              t.id === s.page && "text-ink shadow-[inset_0_-2px_0_var(--ink)]",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <main
        key={s.page}
        className="proto-rise mx-auto w-full max-w-[1140px] flex-1 px-4 pt-10 pb-20 sm:px-8 xl:px-0"
      >
        {s.page === "boxes" && <Boxes />}
        {s.page === "access" && <Access />}
        {s.page === "billing" && <Billing />}
        {s.page === "account" && <Account signOut={signOut} />}
      </main>
    </div>
  )
}

function Head({
  title,
  description,
  action,
}: {
  title: string
  description: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="mb-[26px] flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-[680] text-4xl leading-none tracking-display">{title}</h1>
        <p className="mt-2.5 max-w-2xl text-[15px] text-ink-muted">{description}</p>
      </div>
      {action}
    </div>
  )
}

/** On every page: what is set up in the box and not here, with the way there. */
function InTheBox({ text, links }: { text: string; links: [label: string, section: string][] }) {
  const s = useProto()
  const box = currentBox(s)
  const now = useNow(1000)
  if (!box) return null
  const ready = isReady(box, now)
  return (
    <aside className="flex flex-col gap-3 rounded-2xl border border-[rgba(124,122,255,.25)] bg-brand-soft p-4 sm:flex-row sm:items-center sm:p-5">
      <HermesOrb className="mt-0.5 sm:mt-0" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">Looking for the settings of Ace?</p>
        <p className="mt-0.5 text-ink-muted">{text}</p>
        {ready ? (
          <p className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {links.map(([label, section]) => (
              <LinkButton key={section} onClick={() => openBox(section)}>
                {label}
              </LinkButton>
            ))}
          </p>
        ) : (
          <p className="mt-2 text-[13px] text-ink-faint">
            {box.stopped
              ? `Start ${box.name} to open them.`
              : `You can open them once ${box.name} is ready.`}
          </p>
        )}
      </div>
      {ready && (
        <ShimmerButton tone="ghost" arrow onClick={() => openBox("overview")}>
          Open the box settings
        </ShimmerButton>
      )}
    </aside>
  )
}

/* ---------- boxes ---------- */

function Boxes() {
  const s = useProto()
  const now = useNow(1000)
  return (
    <>
      <Head
        title="Your boxes"
        description="Every box is its own private server with its own Ace."
        action={
          s.boxes.length > 0 &&
          s.boxes.length < 3 && (
            <ShimmerButton onClick={() => go("configure")}>New box</ShimmerButton>
          )
        }
      />
      <div className="flex flex-col gap-[18px]">
        {s.boxes.length === 0 && (
          <BeamCard beam className="flex flex-col items-center gap-3 py-14 text-center">
            <AgentboxMark className="size-12 rounded-[14px]" />
            <h2 className="font-[650] text-xl tracking-[-0.02em]">No box yet</h2>
            <p className="max-w-sm text-ink-muted text-sm">
              Pick a name and a location. Your private server is ready about 2 minutes later.
            </p>
            <ShimmerButton size="lg" arrow className="mt-2" onClick={() => go("configure")}>
              Configure your box
            </ShimmerButton>
          </BeamCard>
        )}
        {s.boxes.map((b) => (
          <BoxCard key={b.id} box={b} now={now} />
        ))}
        <InTheBox
          text="Here you manage your boxes themselves. What Ace knows, your Claude account, GitHub, apps, skills and routines live inside the box."
          links={[
            ["AI account", "ai"],
            ["Code and projects", "code"],
            ["Apps and services", "apps"],
            ["How Ace works", "bot"],
          ]}
        />
      </div>
    </>
  )
}

function Kv({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className="text-ink-faint text-xs">{label}</dt>
      <dd className="text-sm tabular-nums">{children}</dd>
    </div>
  )
}

type Ask = "restart" | "stop" | "delete" | "backups" | "access"

function BoxCard({ box, now }: { box: Box; now: number }) {
  const s = useProto()
  const [ask, setAsk] = useState<Ask | null>(null)
  const close = () => setAsk(null)
  const p = progressOf(box, now)
  const ready = p >= 1 && !box.stopped
  const main = box.id === s.box
  const building = p < 1 && !box.restartAt
  const pill = box.stopped ? (
    <SignalPill tone="muted">Stopped</SignalPill>
  ) : building ? (
    <SignalPill tone="brand">Building</SignalPill>
  ) : p < 1 ? (
    <SignalPill tone="caution">Restarting</SignalPill>
  ) : box.setup ? (
    <SignalPill tone="live">Running</SignalPill>
  ) : (
    <SignalPill tone="brand">Ready for setup</SignalPill>
  )
  const open = (settings?: string) => {
    if (main) return openBox(settings)
    outside(
      `${box.name} would open now`,
      `The prototype has content for one box, ${currentBox(s)?.name}. A second box starts the same way: Ace introduces himself and sets it up with you.`,
    )
  }
  const step = Object.entries(stepsAt(p)).find(([, v]) => v === "running")?.[0]
  const buildText = {
    server: "Reserving your private computer",
    boot: "Switching it on",
    install: "Setting up your assistant and tools",
    claim: "Connecting it to your account",
    ready: "Almost done",
  }[step ?? "ready"]
  const upFrom = box.restartAt ? box.restartAt : box.buildAt + 75_000
  return (
    <BeamCard beam={ready && !box.setup} className="p-6 sm:p-7">
      <article aria-label={box.name} className="flex flex-col gap-[22px]">
        <header className="flex items-center gap-3.5">
          <AgentboxMark className="hidden size-12 shrink-0 rounded-[14px] sm:inline-flex [&_svg]:size-[22px]" />
          <div className="min-w-0 flex-1">
            <h2 className="font-[650] text-xl tracking-[-0.02em]">{box.name}</h2>
            <p className="truncate font-mono text-[13px] text-ink-muted">
              {box.name}.{DOMAIN}
            </p>
          </div>
          {pill}
        </header>
        <dl className="grid grid-cols-2 gap-4 border-hairline border-y py-4 sm:grid-cols-3">
          <Kv label="Location">{locationLabel(box.location)}</Kv>
          <Kv label="Size">4 vCPU · 8 GB</Kv>
          <Kv label="Version">{building ? "–" : "agentbox 1.0.0"}</Kv>
          <Kv label="Up for">{ready ? since(upFrom, now) : "–"}</Kv>
          <Kv label="Created">{longDate(box.createdAt)}</Kv>
          <Kv label="Plan">
            <LinkButton onClick={() => page("billing")}>
              {box.trial ? `Trial, then €${PRICE}/month` : `€${PRICE}/month`}
            </LinkButton>
          </Kv>
        </dl>
        {building && (
          <div>
            <p role="status" className="text-ink-muted text-sm">
              {buildText} · {Math.round(p * 100)} %
            </p>
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-hairline">
              <i
                className="block h-full rounded-full bg-[linear-gradient(90deg,var(--brand),#c4c3ff)] transition-[width] duration-700"
                style={{ width: `${Math.max(3, p * 100)}%` }}
              />
            </div>
          </div>
        )}
        {ready && !box.setup && (
          <div className="flex flex-col gap-[9px]">
            <p className="flex items-center gap-2.5 font-semibold text-sm">
              <HermesOrb state="thinking" />
              Ace is ready to set up your box with you
            </p>
            {["Box linked to your account", "Connect your AI", "Tell Ace what you work on"].map(
              (c, i) => (
                <p
                  key={c}
                  className={cn(
                    "flex items-center gap-2.5 text-[13.5px]",
                    i > 0 && "text-ink-muted",
                  )}
                >
                  {i === 0 ? (
                    <span className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-live text-stage">
                      <Check className="size-2.5" strokeWidth={3.5} />
                    </span>
                  ) : (
                    <span className="size-[18px] shrink-0 rounded-full border-[1.5px] border-hairline-strong" />
                  )}
                  {c}
                </p>
              ),
            )}
          </div>
        )}
        <div className="flex flex-col gap-4 sm:flex-row-reverse sm:items-center sm:justify-between">
          {box.stopped ? (
            <ShimmerButton
              size="lg"
              onClick={() => {
                patchBox(box.id, { stopped: false, restartAt: Date.now() })
                toast(`${box.name} is starting.`)
              }}
            >
              Start box
            </ShimmerButton>
          ) : building ? (
            <ShimmerButton tone="ghost" arrow onClick={() => go("building", { building: box.id })}>
              View progress
            </ShimmerButton>
          ) : (
            <ShimmerButton
              size="lg"
              arrow
              tone={box.setup ? "light" : "brand"}
              loading={!ready}
              disabled={!ready}
              onClick={() => open()}
            >
              {!ready ? "Restarting" : box.setup ? "Open" : "Finish setup"}
            </ShimmerButton>
          )}
          <div className="flex flex-wrap gap-x-6 sm:mr-auto">
            {ready && box.setup && (
              <TextButton onClick={() => open("overview")}>Box settings</TextButton>
            )}
            {ready && <TextButton onClick={() => setAsk("restart")}>Restart box</TextButton>}
            {ready && <TextButton onClick={() => setAsk("stop")}>Stop box</TextButton>}
            {!building && <TextButton onClick={() => setAsk("backups")}>Backups</TextButton>}
            <TextButton onClick={() => setAsk("access")}>
              {box.access ? "Limited access" : "Access"}
            </TextButton>
            <TextButton danger onClick={() => setAsk("delete")}>
              Delete box
            </TextButton>
          </div>
        </div>
      </article>
      {ask === "restart" && (
        <Confirm
          title={`Restart ${box.name}?`}
          description="Whatever Ace and the agents are doing right now stops. Your files stay. The box is back in a few minutes."
          confirmLabel="Restart box"
          onClose={close}
          onConfirm={() => patchBox(box.id, { restartAt: Date.now() })}
        />
      )}
      {ask === "stop" && (
        <Confirm
          title={`Stop ${box.name}?`}
          description="Running agents and routines stop and the box cannot be opened. Your files stay, and so does the subscription. You can start it again any time."
          confirmLabel="Stop box"
          onClose={close}
          onConfirm={() => patchBox(box.id, { stopped: true })}
        />
      )}
      {ask === "delete" && (
        <Confirm
          title={`Delete ${box.name}?`}
          description={`The server and its disk are destroyed. Ace's memory, accounts and files on this box cannot be recovered. ${box.trial ? "Your trial ends now and you are not charged." : "The subscription of this box ends now. The rest of the month is not refunded."}`}
          alternative={
            !s.canceled[box.id] && (
              <p className="text-ink-muted text-sm">
                Want to use the rest of the time?{" "}
                <LinkButton
                  onClick={() => {
                    close()
                    page("billing")
                  }}
                >
                  Cancel the subscription instead
                </LinkButton>
                .
              </p>
            )
          }
          typed={box.name}
          label="Type the box name to confirm"
          confirmLabel="Delete box"
          onClose={close}
          onConfirm={() => {
            toast(`${box.name} is being deleted.`)
            store.set((x) => {
              const boxes = x.boxes.filter((b) => b.id !== box.id)
              return main
                ? {
                    boxes,
                    box: boxes[0]?.id ?? null,
                    open: {},
                    data: {},
                    first: null,
                    chatAt: 0,
                    role: null,
                  }
                : { boxes }
            })
          }}
        />
      )}
      {ask === "backups" && <Backups box={box} onClose={close} />}
      {ask === "access" && <BoxAccess box={box} onClose={close} />}
    </BeamCard>
  )
}

function Backups({ box, onClose }: { box: Box; onClose: () => void }) {
  const [picked, setPicked] = useState<number | null>(null)
  const [sure, setSure] = useState(false)
  const at = box.createdAt + 3 * 60_000
  if (sure)
    return (
      <Confirm
        title={`Go back to the backup of ${longDate(at)}?`}
        description="Everything that changed on the box since then is lost."
        typed={box.name}
        label="Type the box name to confirm"
        confirmLabel="Restore"
        onClose={onClose}
        onConfirm={() => {
          patchBox(box.id, { restartAt: Date.now() })
          toast("The backup is being restored.")
        }}
      />
    )
  return (
    <Dialog
      title={`Backups of ${box.name}`}
      description="We save the whole box once a day and keep the last seven days. They are deleted together with the box."
      onClose={onClose}
    >
      <label className="flex cursor-pointer items-center gap-2.5 text-sm">
        <input
          type="radio"
          checked={picked === at}
          onChange={() => setPicked(at)}
          className="size-4 accent-[#7c7aff]"
        />
        {longDate(at)}, right after the setup
      </label>
      <div className="flex justify-end gap-2">
        <ShimmerButton tone="ghost" onClick={onClose}>
          Close
        </ShimmerButton>
        <ShimmerButton tone="light" disabled={!picked} onClick={() => setSure(true)}>
          Restore
        </ShimmerButton>
      </div>
    </Dialog>
  )
}

function BoxAccess({ box, onClose }: { box: Box; onClose: () => void }) {
  const { people } = useProto()
  const [limited, setLimited] = useState(!!box.access)
  const [ids, setIds] = useState<string[]>(box.access ?? [])
  const choice = "flex min-h-9 cursor-pointer items-center gap-2.5 text-sm"
  return (
    <Dialog
      title={`Who can use ${box.name}?`}
      description="Whoever uses a box sees its files, its browser and every account connected on it. Admins can use every box."
      onClose={onClose}
    >
      <div>
        <label className={choice}>
          <input
            type="radio"
            checked={!limited}
            onChange={() => setLimited(false)}
            className="size-4 accent-[#7c7aff]"
          />
          Everybody in the team
        </label>
        <label className={choice}>
          <input
            type="radio"
            checked={limited}
            onChange={() => setLimited(true)}
            className="size-4 accent-[#7c7aff]"
          />
          Only admins and the people I choose
        </label>
        {limited && (
          <div className="mt-1 ml-6.5 border-hairline border-l pl-4">
            {people.length === 0 && (
              <p className="text-ink-muted text-sm">
                Nobody else is in your team yet.{" "}
                <LinkButton
                  onClick={() => {
                    onClose()
                    page("access")
                  }}
                >
                  Invite somebody
                </LinkButton>
              </p>
            )}
            {people.map((m) => (
              <label key={m.id} className={choice}>
                <input
                  type="checkbox"
                  checked={m.role === "admin" || ids.includes(m.id)}
                  disabled={m.role === "admin"}
                  onChange={() =>
                    setIds(ids.includes(m.id) ? ids.filter((x) => x !== m.id) : [...ids, m.id])
                  }
                  className="size-4 accent-[#7c7aff]"
                />
                {m.name}
                {m.role === "admin" && <span className="text-ink-faint">admin</span>}
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <ShimmerButton tone="ghost" onClick={onClose}>
          Go back
        </ShimmerButton>
        <ShimmerButton
          tone="light"
          onClick={() => {
            patchBox(box.id, { access: limited ? ids : undefined })
            toast("Saved.")
            onClose()
          }}
        >
          Save
        </ShimmerButton>
      </div>
    </Dialog>
  )
}

/* ---------- access ---------- */

function RoleSelect({
  value,
  onChange,
  label,
}: {
  value: Person["role"]
  onChange: (r: Person["role"]) => void
  label: string
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as Person["role"])}
      className="h-11 cursor-pointer rounded-xl border border-hairline-strong bg-surface-sunken px-3 text-[15px] text-ink"
    >
      <option value="member">Member</option>
      <option value="admin">Admin</option>
    </select>
  )
}

function Access() {
  const s = useProto()
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<Person["role"]>("member")
  const [remove, setRemove] = useState<Person | null>(null)
  const [boxFor, setBoxFor] = useState<Box | null>(null)
  const invite = (e: FormEvent) => {
    e.preventDefault()
    if (!email.includes("@")) return toast("Enter an email address.")
    store.set((x) => ({ invites: [...x.invites, { email, role }] }))
    toast(`Invitation sent to ${email}. In the prototype no mail goes out.`)
    setEmail("")
  }
  const accept = (mail: string) =>
    store.set((x) => {
      const i = x.invites.find((v) => v.email === mail)
      const name = (mail.split("@")[0] ?? mail)
        .replace(/[._-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
      return {
        invites: x.invites.filter((v) => v.email !== mail),
        people: [...x.people, { id: mail, name, email: mail, role: i?.role ?? "member" }],
      }
    })
  return (
    <>
      <Head
        title="Access"
        description="Who works with you, and on which box. People are free, you pay per box."
      />
      <div className="flex flex-col gap-[18px]">
        <Section
          title="People"
          description="Members use boxes. Admins also manage boxes, access and billing."
        >
          <List>
            <Row
              icon={<User className="size-4" />}
              title={
                <>
                  {me(s)}{" "}
                  <SignalPill tone="live" className="ml-1.5">
                    You
                  </SignalPill>
                </>
              }
              meta={`${s.user.email} · Owner`}
            />
            {s.people.map((m) => (
              <Row
                key={m.id}
                icon={<User className="size-4" />}
                title={m.name}
                meta={m.email}
                action={
                  <>
                    <RoleSelect
                      label={`Role of ${m.email}`}
                      value={m.role}
                      onChange={(r) =>
                        store.set((x) => ({
                          people: x.people.map((q) => (q.id === m.id ? { ...q, role: r } : q)),
                        }))
                      }
                    />
                    <TextButton aria-label={`Remove ${m.email}`} onClick={() => setRemove(m)}>
                      <X className="size-4" />
                    </TextButton>
                  </>
                }
              />
            ))}
            {s.invites.map((i) => (
              <Row
                key={i.email}
                icon={<Mail className="size-4" />}
                title={i.email}
                meta={`Invited as ${i.role}`}
                action={
                  <>
                    <TextButton className="text-brand-ink" onClick={() => accept(i.email)}>
                      Accept as this person
                    </TextButton>
                    <TextButton
                      onClick={() => {
                        store.set((x) => ({
                          invites: x.invites.filter((v) => v.email !== i.email),
                        }))
                        toast("Invitation withdrawn.")
                      }}
                    >
                      Withdraw
                    </TextButton>
                  </>
                }
              />
            ))}
          </List>
        </Section>
        <Section
          title="Invite somebody"
          description="Whoever uses a box sees its files, its browser and every account connected on it. For things not everybody should see, use a separate box."
        >
          <form onSubmit={invite} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field
              className="flex-1"
              label="Email address"
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              placeholder="sam@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <RoleSelect label="Role" value={role} onChange={setRole} />
            <ShimmerButton type="submit" size="lg">
              Send invitation
            </ShimmerButton>
          </form>
        </Section>
        <Section
          title="Access to boxes"
          description="Everybody in the team can use a box until you limit it."
        >
          {s.boxes.length === 0 ? (
            <p className="text-ink-muted text-sm">
              No box yet.{" "}
              <LinkButton onClick={() => go("configure")}>Configure your box</LinkButton>
            </p>
          ) : (
            <List>
              {s.boxes.map((b) => (
                <Row
                  key={b.id}
                  icon={<AgentboxMark className="size-9 rounded-xl" />}
                  title={b.name}
                  meta={
                    b.access
                      ? `You, admins and ${plural(b.access.length, "other person").replace("persons", "people")}`
                      : "Everybody in the team"
                  }
                  action={
                    <TextButton className="text-brand-ink" onClick={() => setBoxFor(b)}>
                      Change
                    </TextButton>
                  }
                />
              ))}
            </List>
          )}
        </Section>
        <InTheBox
          text="Access here decides which people get into a box. Which phones and computers are paired, and what Ace may do on his own, you set in the box."
          links={[
            ["Phone and devices", "devices"],
            ["What Ace may do", "bot"],
          ]}
        />
      </div>
      {remove && (
        <Confirm
          title={`Remove ${remove.name}?`}
          description={`${remove.email} can no longer open any of your boxes. Their work on the boxes stays.`}
          confirmLabel="Remove"
          onClose={() => setRemove(null)}
          onConfirm={() =>
            store.set((x) => ({
              people: x.people.filter((q) => q.id !== remove.id),
              boxes: x.boxes.map((b) =>
                b.access ? { ...b, access: b.access.filter((i) => i !== remove.id) } : b,
              ),
            }))
          }
        />
      )}
      {boxFor && <BoxAccess box={boxFor} onClose={() => setBoxFor(null)} />}
    </>
  )
}

/* ---------- billing ---------- */

function Billing() {
  const s = useProto()
  const now = useNow(5000)
  const [cancel, setCancel] = useState<Box | null>(null)
  const [invoice, setInvoice] = useState<(typeof s.invoices)[number] | null>(null)
  const trial = trialOf(s.boxes)
  const paid = s.invoices.reduce((sum, i) => sum + i.cents, 0)
  const active = s.boxes.filter((b) => !s.canceled[b.id])
  const stat = (label: string, value: string, note: string) => (
    <div className="rounded-3xl border border-hairline bg-surface-raised p-5">
      <p className="text-ink-faint text-xs">{label}</p>
      <p className="mt-1.5 font-[650] text-2xl tabular-nums tracking-[-0.02em]">{value}</p>
      <p className="mt-0.5 text-[13px] text-ink-muted">{note}</p>
    </div>
  )
  return (
    <>
      <Head
        title="Billing"
        description={`€${PRICE} per box and month. The first box starts with a ${TRIAL_DAYS} day trial. Stripe handles cards and invoices.`}
      />
      <div className="flex flex-col gap-[18px]">
        <div className="grid gap-[18px] sm:grid-cols-3">
          {stat(
            "Paid so far",
            euros(paid),
            s.invoices.length ? plural(s.invoices.length, "invoice") : "Nothing charged yet",
          )}
          {stat(
            "Next payment",
            active.length ? euros(active.length * PRICE * 100) : "€0.00",
            !active.length
              ? "Nothing planned"
              : trial && !s.canceled[trial.id]
                ? shortDate(addDays(TRIAL_DAYS, trial.createdAt))
                : shortDate(addDays(30)),
          )}
          {stat(
            "Boxes",
            String(s.boxes.length),
            s.boxes.length
              ? `Oldest since ${longDate(Math.min(...s.boxes.map((b) => b.createdAt)))}`
              : "None yet",
          )}
        </div>
        <Section
          title="Subscriptions"
          description={
            s.boxes.length
              ? "Every box has its own subscription. Deleting a box ends it right away."
              : "No active subscription. Your trial starts at the checkout of your first box."
          }
          action={
            s.boxes.length < 3 && (
              <ShimmerButton tone="ghost" onClick={() => go("configure")}>
                {s.boxes.length ? "Add another box" : "Configure your box"}
              </ShimmerButton>
            )
          }
        >
          {s.boxes.length > 0 && (
            <List>
              {s.boxes.map((b) => {
                const end = shortDate(addDays(b.trial ? TRIAL_DAYS : 30, b.createdAt))
                const ending = s.canceled[b.id]
                return (
                  <li key={b.id} className="flex flex-col gap-1.5 px-4 py-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="min-w-0 truncate font-medium text-sm">{b.name}</h3>
                      <SignalPill tone={ending ? "caution" : b.trial ? "brand" : "live"}>
                        {ending ? "Ends soon" : b.trial ? "Trial" : "Active"}
                      </SignalPill>
                    </div>
                    <p className="text-[13.5px] text-ink-muted">
                      {ending
                        ? `Ends on ${end}. Then the box is powered off and deleted 14 days later.`
                        : b.trial
                          ? `Free until ${end}, then €${PRICE} per month.`
                          : `€${PRICE} per month, next payment on ${end}.`}{" "}
                      Running for {since(b.buildAt, now)}.
                    </p>
                    <p className="text-[13.5px] text-ink-muted">
                      Paid with Visa ending in 4242, valid until 12/2034.
                    </p>
                    {ending ? (
                      <TextButton
                        className="self-start text-brand-ink underline"
                        onClick={() => {
                          store.set((x) => ({ canceled: { ...x.canceled, [b.id]: false } }))
                          toast("Your subscription goes on.")
                        }}
                      >
                        Keep subscription
                      </TextButton>
                    ) : (
                      <TextButton className="self-start underline" onClick={() => setCancel(b)}>
                        Cancel subscription
                      </TextButton>
                    )}
                  </li>
                )
              })}
            </List>
          )}
        </Section>
        <Section
          title="Invoices"
          description={
            s.invoices.length
              ? "Open an invoice to download it as a PDF."
              : "No invoices yet. The first one comes with your first payment."
          }
          action={
            trial &&
            s.invoices.length === 0 && (
              <TextButton
                className="text-brand-ink"
                onClick={() =>
                  store.set((x) => ({
                    invoices: [2, 1, 0]
                      .map((m) => ({
                        id: `AB-${1003 - m}`,
                        box: trial.name,
                        at: Date.now() - m * 30 * 86_400_000,
                        cents: PRICE * 100,
                      }))
                      .reverse(),
                  }))
                }
              >
                Show example invoices
              </TextButton>
            )
          }
        >
          {s.invoices.length > 0 && (
            <List>
              {s.invoices.map((i) => (
                <li
                  key={i.id}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3.5 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{longDate(i.at)}</p>
                    <p className="truncate text-[13px] text-ink-muted">
                      {i.box} · {i.id}
                    </p>
                  </div>
                  <SignalPill tone="live">Paid</SignalPill>
                  <span className="tabular-nums">{euros(i.cents)}</span>
                  <LinkButton className="min-h-9" onClick={() => setInvoice(i)}>
                    Open
                  </LinkButton>
                </li>
              ))}
            </List>
          )}
        </Section>
        <Section
          title="Payment method and billing address"
          description="Change your card, address and tax number at Stripe."
          action={
            <ShimmerButton
              tone="ghost"
              arrow
              onClick={() =>
                outside(
                  "Stripe opens here",
                  "Card, billing address and tax number are changed on Stripe's own page, in the design of Stripe.",
                )
              }
            >
              Manage at Stripe
            </ShimmerButton>
          }
        />
        <InTheBox
          text="This is what your boxes cost. What Ace uses of your Claude plan, and a limit for it, you find in the box."
          links={[
            ["Usage of Ace", "usage"],
            ["AI account", "ai"],
          ]}
        />
      </div>
      {cancel && (
        <Confirm
          title={`Cancel ${cancel.name}?`}
          description={`You can use the box until ${shortDate(addDays(cancel.trial ? TRIAL_DAYS : 30, cancel.createdAt))}. ${cancel.trial ? "You will not be charged." : "Nothing more is charged after that."}`}
          confirmLabel="Cancel subscription"
          onClose={() => setCancel(null)}
          onConfirm={() => store.set((x) => ({ canceled: { ...x.canceled, [cancel.id]: true } }))}
        />
      )}
      {invoice && (
        <Dialog
          title={`Invoice ${invoice.id}`}
          description={`${longDate(invoice.at)} · ${invoice.box}`}
          onClose={() => setInvoice(null)}
        >
          <dl className="rounded-xl border border-hairline text-sm">
            <div className="flex justify-between px-4 py-3">
              <dt className="text-ink-muted">Agentbox box, one month</dt>
              <dd>{euros(invoice.cents)}</dd>
            </div>
            <div className="flex justify-between border-hairline border-t px-4 py-3 font-semibold">
              <dt>Paid</dt>
              <dd>{euros(invoice.cents)}</dd>
            </div>
          </dl>
          <div className="flex justify-end gap-2">
            <ShimmerButton tone="ghost" onClick={() => setInvoice(null)}>
              Close
            </ShimmerButton>
            <ShimmerButton
              tone="light"
              onClick={() => {
                setInvoice(null)
                toast("The PDF downloads here.")
              }}
            >
              <span className="flex items-center gap-2">
                <Download className="size-4" />
                Download PDF
              </span>
            </ShimmerButton>
          </div>
        </Dialog>
      )}
    </>
  )
}

/* ---------- account ---------- */

function Account({ signOut }: { signOut: () => void }) {
  const s = useProto()
  const [name, setName] = useState(s.user.name)
  const [sessions, setSessions] = useState([
    { id: "phone", name: "Safari on iPhone", meta: "Last used 2 hours ago" },
  ])
  const [passkey, setPasskey] = useState(false)
  const [removing, setRemoving] = useState(false)
  return (
    <>
      <Head
        title="Account"
        description="Your profile, how you sign in and where you are signed in."
      />
      <div className="flex flex-col gap-[18px]">
        <Section
          title="Profile"
          description={`Signed in as ${s.user.email}. Your team sees your name.`}
        >
          <form
            className="flex items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              store.set((x) => ({ user: { ...x.user, name } }))
              toast("Saved.")
            }}
          >
            <Field
              className="min-w-0 flex-1 sm:max-w-sm"
              label="Name"
              value={name}
              placeholder="Your name"
              onChange={(e) => setName(e.target.value)}
            />
            <ShimmerButton type="submit" size="lg" tone="light">
              Save
            </ShimmerButton>
          </form>
        </Section>
        <Section title="Sign in" description="How you get into your Agentbox account.">
          <List>
            <Row
              icon={<Check className="size-4 text-live" />}
              title={s.user.via || "Google"}
              meta="Used for this account"
            />
            <Row
              icon={<KeyRound className="size-4" />}
              title="Passkey"
              meta={passkey ? "Added just now" : "Sign in with your face or fingerprint"}
              action={
                <TextButton
                  className="text-brand-ink"
                  onClick={() => {
                    setPasskey(!passkey)
                    toast(passkey ? "Passkey removed." : "Passkey added.")
                  }}
                >
                  {passkey ? "Remove" : "Add"}
                </TextButton>
              }
            />
          </List>
        </Section>
        <Section title="Sessions" description="Browsers that are signed in to your account.">
          <List>
            <Row
              icon={<Tablet className="size-4" />}
              title={
                <>
                  This browser{" "}
                  <SignalPill tone="live" className="ml-1.5">
                    Now
                  </SignalPill>
                </>
              }
              meta="Signed in today"
              action={<TextButton onClick={signOut}>Sign out</TextButton>}
            />
            {sessions.map((x) => (
              <Row
                key={x.id}
                icon={<Laptop className="size-4" />}
                title={x.name}
                meta={x.meta}
                action={
                  <TextButton
                    onClick={() => {
                      setSessions([])
                      toast(`${x.name} is signed out.`)
                    }}
                  >
                    Sign out
                  </TextButton>
                }
              />
            ))}
          </List>
        </Section>
        <InTheBox
          text="This is your account with us. Your Claude account, GitHub and the apps Ace uses are connected in the box, we never see them."
          links={[
            ["AI account", "ai"],
            ["Apps and services", "apps"],
          ]}
        />
        <Section
          title="Delete account"
          description="Ends your subscriptions right away without a refund, deletes your boxes with everything on them and removes your personal data. This cannot be undone."
          action={
            <ShimmerButton tone="ghost" className="text-danger" onClick={() => setRemoving(true)}>
              Delete account
            </ShimmerButton>
          }
        />
      </div>
      {removing && (
        <Confirm
          title="Delete your account?"
          description="Your subscriptions end now. Your boxes and everything on them are destroyed and your personal data is deleted."
          typed={s.user.email}
          label="Type your email address to confirm"
          confirmLabel="Delete account"
          onClose={() => setRemoving(false)}
          onConfirm={() => {
            store.reset()
            toast("Your account is deleted.")
          }}
        />
      )}
    </>
  )
}
