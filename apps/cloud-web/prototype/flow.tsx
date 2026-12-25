import { READY_TEMPLATES, REPEATS } from "@workspace/cloud-contract/ready-templates"
import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { HermesOrb } from "@workspace/ui/composites/stage/hermes-orb"
import { Check, CreditCard, LoaderCircle, Lock, Mail, Package, Power, Server } from "lucide-react"
import { type FormEvent, type ReactNode, useEffect, useState } from "react"
import {
  addDays,
  cn,
  Field,
  FlowBar,
  LinkButton,
  locationLabel,
  outside,
  PLACES,
  PRICE,
  ShimmerButton,
  SignalPill,
  shortDate,
  TextButton,
  TopBar,
  useNow,
} from "./kit"
import {
  BUILD_MS,
  currentBox,
  DOMAIN,
  go,
  type Location,
  progressOf,
  store,
  useProto,
} from "./state"

/* ---------- 1. sign up ---------- */

const STEPS = [
  {
    title: "Create your account",
    body: "Your Agentbox account with Google, GitHub or your email. That is the only account you make with us.",
  },
  {
    title: "Configure your box",
    body: "Pick a name and a location, then start your 7 day trial. Card on Stripe, nothing charged today.",
  },
  {
    title: "We build it, Ace sets it up with you",
    body: "A private server in Germany or Finland with your assistant Ace, coding agents and Chrome. Usually about 2 minutes.",
  },
]

const GOOGLE = (
  <svg viewBox="0 0 24 24" className="size-[18px]" aria-hidden>
    <path
      fill="#4285F4"
      d="M23.5 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.58v3h3.86c2.26-2.09 3.57-5.17 3.57-8.82z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.27 14.29A7.2 7.2 0 0 1 4.89 12c0-.8.14-1.57.38-2.29V6.62H1.29a12 12 0 0 0 0 10.76l3.98-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z"
    />
  </svg>
)
const GITHUB = (
  <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
    <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
  </svg>
)

function ProviderButton({
  icon,
  children,
  busy,
  ...props
}: React.ComponentProps<"button"> & { icon: ReactNode; busy?: boolean }) {
  return (
    <button
      type="button"
      className="flex h-12 w-full cursor-pointer items-center justify-center gap-2.5 rounded-full border border-hairline-strong bg-surface-raised font-medium text-[15px] transition-colors hover:bg-surface-sunken disabled:opacity-50"
      {...props}
    >
      {busy ? <LoaderCircle className="size-[18px] animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  )
}

export function SignUp() {
  const [mode, setMode] = useState<"up" | "in" | "email" | "code">("up")
  const [busy, setBusy] = useState("")
  const [email, setEmail] = useState("you@example.com")
  const returning = mode === "in"
  const done = (via: string) => {
    setBusy(via)
    setTimeout(() => {
      const { boxes } = store.get()
      store.set((s) => ({
        user: { ...s.user, via, email: via === "Email" ? email : s.user.email },
      }))
      if (boxes.length > 0) go("saas", { page: "boxes" })
      else go("configure")
    }, 1100)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (mode === "email") setMode("code")
    else done("Email")
  }
  return (
    <div className="relative grid min-h-dvh lg:grid-cols-[minmax(0,680fr)_minmax(0,760fr)]">
      <div className="flex flex-col">
        <TopBar crumb="Cloud" />
        <main className="flex flex-1 items-center px-5 pt-6 pb-16 sm:px-12 lg:px-14">
          <div className="mx-auto flex w-full max-w-[380px] flex-col gap-[18px]">
            {mode === "up" || mode === "in" ? (
              <div className="proto-rise flex flex-col gap-[18px]" key={mode}>
                <div>
                  <h1 className="font-[680] text-4xl tracking-display">
                    {returning ? "Welcome back" : "Create your account"}
                  </h1>
                  <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
                    {returning ? "Sign in to get to your boxes." : "Sign up, then name your box."}
                  </p>
                </div>
                <div className="flex flex-col gap-2.5">
                  <ProviderButton
                    icon={GOOGLE}
                    busy={busy === "Google"}
                    disabled={!!busy}
                    onClick={() => done("Google")}
                  >
                    Continue with Google
                  </ProviderButton>
                  <ProviderButton
                    icon={GITHUB}
                    busy={busy === "GitHub"}
                    disabled={!!busy}
                    onClick={() => done("GitHub")}
                  >
                    Continue with GitHub
                  </ProviderButton>
                  <ProviderButton
                    icon={<Mail className="size-[18px]" aria-hidden />}
                    disabled={!!busy}
                    onClick={() => setMode("email")}
                  >
                    Continue with email
                  </ProviderButton>
                </div>
                <p className="text-[12.5px] text-ink-faint leading-relaxed">
                  By continuing you agree to the{" "}
                  <LinkButton
                    onClick={() => outside("Terms", "The terms of Agentbox Cloud open here.")}
                  >
                    terms
                  </LinkButton>{" "}
                  and the{" "}
                  <LinkButton
                    onClick={() => outside("Privacy policy", "The privacy policy opens here.")}
                  >
                    privacy policy
                  </LinkButton>
                  .
                </p>
                <p className="text-[13.5px] text-ink-muted">
                  {returning ? "New here? " : "Already have an account? "}
                  <LinkButton onClick={() => setMode(returning ? "up" : "in")}>
                    {returning ? "Create an account" : "Sign in"}
                  </LinkButton>
                </p>
              </div>
            ) : (
              <form onSubmit={submit} className="proto-rise flex flex-col gap-[18px]" key={mode}>
                <div>
                  <h1 className="font-[680] text-4xl tracking-display">
                    {mode === "email" ? "Your email" : "Check your inbox"}
                  </h1>
                  <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
                    {mode === "email"
                      ? "We send you a code, no password needed."
                      : `We sent a code to ${email}. In the prototype it is filled in already.`}
                  </p>
                </div>
                {mode === "email" ? (
                  <Field
                    label="Email address"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                ) : (
                  <Field label="Code" inputMode="numeric" defaultValue="482 193" />
                )}
                <ShimmerButton size="lg" type="submit" arrow loading={!!busy}>
                  {mode === "email" ? "Send code" : "Continue"}
                </ShimmerButton>
                <TextButton
                  className="self-start"
                  onClick={() => setMode(mode === "email" ? "up" : "email")}
                >
                  Go back
                </TextButton>
              </form>
            )}
          </div>
        </main>
      </div>
      <aside
        aria-label="What happens next"
        className="relative hidden overflow-hidden border-hairline border-l lg:flex lg:items-center lg:justify-center"
      >
        <div
          aria-hidden
          className="stage-dots absolute inset-0 [mask-image:radial-gradient(ellipse_at_50%_50%,#000_20%,transparent_70%)]"
        />
        <div
          aria-hidden
          className="absolute top-[120px] left-[120px] size-[620px] rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.28),transparent)]"
        />
        <div className="relative w-[540px] max-w-[calc(100%-4rem)]">
          <BeamCard beam>
            <div className="flex flex-col gap-[22px] p-2">
              <div className="flex items-center justify-between">
                <h2 className="text-ink-faint text-xs uppercase tracking-[.08em]">
                  What happens next
                </h2>
                <SignalPill tone="brand">3 steps</SignalPill>
              </div>
              <ol className="flex flex-col gap-[22px]">
                {STEPS.map((s, i) => (
                  <li key={s.title} className="relative flex gap-4">
                    <span
                      className={cn(
                        "inline-flex size-8 shrink-0 items-center justify-center rounded-full border font-mono font-semibold text-[13px]",
                        i === 0
                          ? "border-transparent bg-brand-solid text-on-brand shadow-[0_0_0_5px_rgba(124,122,255,.16)]"
                          : "border-hairline-strong bg-surface-sunken text-ink-muted",
                      )}
                    >
                      {i + 1}
                    </span>
                    {i < STEPS.length - 1 && (
                      <span
                        aria-hidden
                        className="absolute top-9 -bottom-[22px] left-[15.5px] w-px bg-[linear-gradient(var(--hairline-strong),transparent)]"
                      />
                    )}
                    <div>
                      <h3 className="font-semibold text-[15px]">{s.title}</h3>
                      <p className="mt-0.5 text-[13.5px] text-ink-muted leading-normal">{s.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </BeamCard>
          <ul className="mt-[22px] flex flex-wrap justify-center gap-[18px] text-[12.5px] text-ink-faint">
            <li className="flex items-center gap-1.5">
              <Lock aria-hidden className="size-3.5" />
              Secrets never leave your box
            </li>
            <li className="flex items-center gap-1.5">
              <Server aria-hidden className="size-3.5" />
              EU hosting on Hetzner
            </li>
            <li className="flex items-center gap-1.5">
              <CreditCard aria-hidden className="size-3.5" />
              Billing by Stripe
            </li>
          </ul>
        </div>
      </aside>
    </div>
  )
}

/* ---------- 2. configure ---------- */

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/
const TEMPLATES = [
  {
    id: "empty",
    name: "Not sure yet",
    description: "Ace asks what you work on.",
    routines: [] as { name: string; repeat: keyof typeof REPEATS; time: string }[],
  },
  ...READY_TEMPLATES,
]

export function Configure() {
  const { draft, boxes } = useProto()
  const trial = boxes.length === 0
  const { name, location } = draft
  const set = (patch: Partial<typeof draft>) =>
    store.set((s) => ({ draft: { ...s.draft, ...patch } }))
  const [touched, setTouched] = useState(false)
  const [checking, setChecking] = useState(true)
  const [choosing, setChoosing] = useState(false)
  useEffect(() => {
    setChecking(true)
    const t = setTimeout(() => setChecking(false), 700)
    return () => clearTimeout(t)
  }, [name])
  const valid = SLUG.test(name)
  const taken = boxes.some((b) => b.name === name) || name === "agentbox"
  const error = !touched
    ? null
    : !name
      ? "Enter a name for your box."
      : !valid
        ? "Use 3 to 32 characters: a to z, 0 to 9 and dashes, not at the start or end."
        : taken && !checking
          ? "This name is not available."
          : null
  const chosen = TEMPLATES.find((t) => t.id === draft.template)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (valid && !taken) go("checkout")
  }
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <div
        aria-hidden
        className="pointer-events-none absolute top-[60px] -right-[100px] h-[600px] w-[700px] rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.18),transparent)]"
      />
      <FlowBar crumb="New box" step={2} />
      <main className="proto-rise relative mx-auto grid max-w-[1140px] grid-cols-[minmax(0,1fr)] gap-y-6 px-5 pt-8 pb-20 sm:px-8 lg:grid-cols-[minmax(0,640px)_410px] lg:grid-rows-[auto_1fr] lg:justify-between lg:gap-x-12 lg:pt-[80px] xl:px-0">
        <div className="lg:col-start-1">
          <h1 className="font-[680] text-[32px] leading-tight tracking-display sm:text-4xl">
            Configure your box
          </h1>
          <p className="mt-2 text-[15.5px] text-ink-muted">
            Name and location are fixed once the box is built.
          </p>
        </div>
        <form
          id="new-box"
          noValidate
          onSubmit={submit}
          className="flex min-w-0 flex-col gap-6 lg:col-start-1"
        >
          <Field
            label="Name"
            hint="Keep it or pick your own"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="none"
            placeholder="my-box"
            value={name}
            maxLength={32}
            onChange={(e) => {
              set({ name: e.target.value.toLowerCase() })
              setTouched(true)
            }}
            error={error}
            inputClassName="h-[50px] gap-0.5"
            autoSize
            suffix={
              <>
                <span
                  aria-hidden
                  className="hidden shrink-0 font-mono text-ink-faint text-sm sm:inline"
                >
                  .{DOMAIN}
                </span>
                <span aria-live="polite" className="ml-auto shrink-0">
                  {valid &&
                    (checking ? (
                      <SignalPill tone="muted">Checking</SignalPill>
                    ) : taken ? (
                      <SignalPill tone="caution">Not available</SignalPill>
                    ) : (
                      <SignalPill tone="live">Available</SignalPill>
                    ))}
                </span>
              </>
            }
          />
          <fieldset className="min-w-0">
            <legend className="mb-2.5 font-medium text-[13.5px]">What is it for?</legend>
            <div className="-mx-1 flex gap-2 overflow-x-auto p-1 sm:flex-wrap">
              {TEMPLATES.map((t) => (
                <label
                  key={t.id}
                  className="flex min-h-11 max-w-64 shrink-0 cursor-pointer items-center rounded-full border border-hairline-strong px-3.5 text-[13.5px] text-ink-muted transition-colors hover:text-ink has-checked:border-brand has-checked:bg-brand-soft has-checked:text-ink sm:min-h-9"
                >
                  <input
                    type="radio"
                    name="template"
                    checked={t.id === draft.template}
                    onChange={() => set({ template: t.id })}
                    className="sr-only"
                  />
                  <span className="truncate">{t.name}</span>
                </label>
              ))}
            </div>
            <p aria-live="polite" className="mt-1.5 text-[13px] text-ink-muted">
              {chosen?.description}
            </p>
            {!!chosen?.routines.length && (
              <p className="mt-1 text-[13px] text-ink-muted">
                Runs on its own after the setup:{" "}
                {chosen.routines
                  .map((r) => `${r.name} (${REPEATS[r.repeat]} at ${r.time})`)
                  .join(", ")}
              </p>
            )}
          </fieldset>
          {choosing ? (
            <fieldset>
              <legend className="mb-2.5 font-medium text-[13.5px]">Location</legend>
              <div className="grid grid-cols-2 gap-2.5">
                {PLACES.map((p) => (
                  <label
                    key={p.id}
                    className={cn(
                      "relative flex cursor-pointer flex-col gap-1 rounded-[14px] border border-hairline-strong bg-surface-raised p-3.5 transition-colors",
                      location === p.id &&
                        "border-brand bg-brand-soft shadow-[0_0_0_4px_rgba(124,122,255,.1)]",
                    )}
                  >
                    <input
                      type="radio"
                      name="location"
                      checked={location === p.id}
                      onChange={() => set({ location: p.id as Location })}
                      className="sr-only"
                    />
                    <b className="font-[550] text-sm">{p.name}</b>
                    <small className="text-[12.5px] text-ink-muted">{p.note}</small>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="flex items-center justify-between gap-3 text-[13.5px]">
              <span>
                <span className="font-medium">Location</span>
                <span className="ml-3 text-ink-muted">{locationLabel(location)}</span>
              </span>
              <TextButton className="text-brand-ink" onClick={() => setChoosing(true)}>
                Change
              </TextButton>
            </p>
          )}
        </form>
        <aside className="flex min-w-0 flex-col gap-3.5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <BeamCard beam>
            <div className="flex flex-col gap-4 sm:gap-5">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="shrink-0 font-semibold text-[15px]">
                  {trial ? "Your trial" : "Your subscription"}
                </h2>
                <p className="min-w-0 truncate text-[13px] text-ink-faint">
                  {name || "your box"} · {locationLabel(location)}
                </p>
              </div>
              <p className="flex items-baseline gap-2 sm:mt-1">
                <span className="font-[680] text-[40px] leading-none tracking-[-0.04em] sm:text-[52px]">
                  {trial ? "€0" : `€${PRICE}`}
                </span>
                <span className="text-ink-muted text-sm">
                  {trial ? "today" : "today, then monthly"}
                </span>
              </p>
              <ol className="flex flex-col sm:mt-2">
                <TimelineItem
                  active
                  title="Today"
                  note="We build your box, full access"
                  amount={trial ? "€0" : `€${PRICE}`}
                />
                {trial && (
                  <TimelineItem title={shortDate(addDays(5))} note="We email you a reminder" />
                )}
                <TimelineItem
                  last
                  title={shortDate(addDays(trial ? 7 : 30))}
                  note={trial ? "Trial ends, monthly billing starts" : "Next monthly charge"}
                  amount={`€${PRICE}`}
                />
              </ol>
              <p className="text-[13px] text-ink-muted">
                4 vCPU, 8 GB memory, 80 GB disk. You also need a Claude account. Claude bills its
                plan separately.
              </p>
              <ShimmerButton
                type="button"
                onClick={submit as never}
                size="lg"
                arrow
                className="w-full"
              >
                Continue to secure checkout
              </ShimmerButton>
              <p className="flex items-center justify-center gap-1.5 text-center text-ink-faint text-xs">
                <CreditCard aria-hidden className="size-3.5 shrink-0" />
                Payments by Stripe · cancel any time in two clicks
              </p>
            </div>
          </BeamCard>
        </aside>
      </main>
    </div>
  )
}

function TimelineItem({
  title,
  note,
  amount,
  active,
  last,
}: {
  title: string
  note: string
  amount?: string
  active?: boolean
  last?: boolean
}) {
  return (
    <li className={cn("relative flex gap-3.5", !last && "pb-3 sm:pb-[18px]")}>
      {!last && (
        <span
          aria-hidden
          className="absolute top-3 bottom-0 left-[4.5px] w-px bg-hairline-strong"
        />
      )}
      <span
        aria-hidden
        className={cn(
          "relative z-[1] mt-[5px] size-2.5 shrink-0 rounded-full bg-hairline-strong",
          active && "bg-live shadow-[0_0_0_4px_rgba(52,211,153,.18)]",
        )}
      />
      <p className="text-[13.5px] leading-[1.45]">
        {title}
        <small className="block text-[12.5px] text-ink-faint">{note}</small>
      </p>
      {amount && <span className="ml-auto text-[13.5px] tabular-nums">{amount}</span>}
    </li>
  )
}

/* ---------- 3. the payment page (Stripe's, simulated) ---------- */

export function Checkout() {
  const { draft, boxes, user } = useProto()
  const trial = boxes.length === 0
  const [busy, setBusy] = useState(false)
  const pay = () => {
    setBusy(true)
    setTimeout(() => {
      const id = `box-${Date.now()}`
      const now = Date.now()
      store.set((s) => ({
        stage: "building",
        // The app always shows the first box: that is the one with content.
        box: s.box ?? id,
        building: id,
        boxes: [
          ...s.boxes,
          {
            id,
            name: s.draft.name,
            location: s.draft.location,
            buildAt: now,
            createdAt: now,
            trial,
          },
        ],
        invoices: trial
          ? s.invoices
          : [
              {
                id: `AB-${1000 + s.invoices.length + 1}`,
                box: s.draft.name,
                at: now,
                cents: PRICE * 100,
              },
              ...s.invoices,
            ],
        draft: { ...s.draft, name: store.newName() },
      }))
    }, 1400)
  }
  const row = "flex justify-between gap-4 text-[14px]"
  const input =
    "flex h-11 items-center justify-between rounded-md border border-[#e0e0e6] bg-white px-3 text-[15px] text-[#30313d]"
  return (
    <div className="proto-fade grid min-h-dvh bg-white text-[#30313d] md:grid-cols-2">
      <div className="bg-[#f6f6fb] px-6 py-10 md:px-10 md:py-16">
        <div className="mx-auto max-w-[380px] md:mr-0">
          <button
            type="button"
            className="flex cursor-pointer items-center gap-2 text-[#6a6b7b] text-[14px]"
            onClick={() => go("configure")}
          >
            <span aria-hidden>←</span> Agentbox{" "}
            <span className="rounded bg-[#ffde92] px-1.5 py-0.5 font-semibold text-[#5b3d00] text-[10.5px]">
              SIMULATED
            </span>
          </button>
          <p className="mt-8 text-[#6a6b7b]">
            {trial ? "Try Agentbox box" : "Subscribe to Agentbox box"}
          </p>
          <p className="mt-1 font-semibold text-[34px] tracking-tight">
            {trial ? "7 days free" : `€${PRICE}.00`}
          </p>
          <p className="text-[#6a6b7b] text-[14px]">
            {trial ? `Then €${PRICE}.00 per month from ${shortDate(addDays(7))}` : "per month"}
          </p>
          <div className="mt-8 flex flex-col gap-3">
            <p className={row}>
              <span>
                {draft.name} · {locationLabel(draft.location)}
              </span>
              <span>€{PRICE}.00</span>
            </p>
            <hr className="border-[#e0e0e6]" />
            <p className={row}>
              <span>Total due today</span>
              <b>{trial ? "€0.00" : `€${PRICE}.00`}</b>
            </p>
          </div>
        </div>
      </div>
      <div className="px-6 py-10 md:px-10 md:py-16">
        <div className="mx-auto flex max-w-[380px] flex-col gap-4 md:ml-0">
          <h1 className="font-semibold text-[20px]">Payment details</h1>
          <p className="rounded-md bg-[#fff8e6] px-3 py-2 text-[#5b3d00] text-[13px]">
            This page stands in for Stripe. Nothing can be typed here and nothing is charged.
          </p>
          <div className="flex flex-col gap-1.5 text-[#6a6b7b] text-[13px]">
            Email<span className={input}>{user.email}</span>
          </div>
          <div className="flex flex-col gap-1.5 text-[#6a6b7b] text-[13px]">
            Card
            <span className={input}>
              4242 4242 4242 4242 <small className="text-[#6a6b7b]">Test card</small>
            </span>
            <span className="grid grid-cols-2 gap-1.5">
              <span className={input}>12 / 34</span>
              <span className={input}>123</span>
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={pay}
            className="mt-2 flex h-12 cursor-pointer items-center justify-center gap-2 rounded-md bg-[#615fff] font-medium text-white disabled:opacity-80"
          >
            {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
            {busy ? "Processing" : trial ? "Start trial" : "Subscribe"}
          </button>
          <p className="text-center text-[#6a6b7b] text-[12.5px]">
            You can cancel any time before {shortDate(addDays(trial ? 7 : 30))}.
          </p>
        </div>
      </div>
    </div>
  )
}

/* ---------- 4. building ---------- */

type Status = "pending" | "running" | "done"
/** When each step ends, as a share of the build. */
const ENDS = { server: 0.14, boot: 0.28, install: 0.82, claim: 0.93, ready: 1 }
type StepId = keyof typeof ENDS
const ORDER = Object.keys(ENDS) as StepId[]
export function stepsAt(p: number) {
  return Object.fromEntries(
    ORDER.map((id, i) => {
      const from = i ? ENDS[ORDER[i - 1]!] : 0
      return [id, p >= ENDS[id] ? "done" : p >= from ? "running" : "pending"]
    }),
  ) as Record<StepId, Status>
}
const STEP_TEXT: Record<StepId, { running: string; done: string; hint?: string }> = {
  server: {
    running: "Getting your own private computer",
    done: "Your private computer is reserved",
    hint: "It runs in a data center, so yours can stay off.",
  },
  boot: {
    running: "Switching it on",
    done: "It is switched on",
    hint: "The first start takes a moment.",
  },
  install: {
    running: "Setting up your assistant and tools",
    done: "Your assistant and tools are set up",
  },
  claim: { running: "Connecting it to your account", done: "Connected to your account" },
  ready: { running: "Ready for you", done: "Ready for you" },
}
const INSTALLING = [
  "Ace, your assistant",
  "your coding agents",
  "your own Chrome browser",
  "your board and chats",
]
const NODE_TITLES = {
  server: { pending: "Create server", running: "Creating server", done: "Server created" },
  boot: { pending: "Start system", running: "Starting system", done: "System started" },
  install: { pending: "Install", running: "Installing", done: "Installed" },
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`

export function Building() {
  const s = useProto()
  const now = useNow()
  const box = s.boxes.find((b) => b.id === s.building) ?? currentBox(s)
  if (!box) return null
  const main = box.id === s.box
  const p = progressOf(box, now)
  const ready = p >= 1
  const st = stepsAt(p)
  const elapsed = (now - box.buildAt) / 1000
  const left = Math.ceil(((1 - p) * BUILD_MS) / 1000)
  const installing =
    INSTALLING[Math.min(3, Math.floor(((p - ENDS.boot) / (ENDS.install - ENDS.boot)) * 4))]
  const installStatus: Status =
    st.install === "done" && st.claim === "done"
      ? "done"
      : st.install === "pending"
        ? "pending"
        : "running"
  const statuses: Status[] = ["done", st.server, st.boot, installStatus, st.ready]
  return (
    <div className="relative min-h-dvh overflow-x-clip">
      <FlowBar crumb={`${box.name} · ${ready ? "ready" : "building"}`} step={3} />
      <div
        aria-hidden
        className="stage-dots pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_60%_50%_at_50%_35%,#000_20%,transparent_70%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute top-[60px] left-1/2 h-[400px] w-[500px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(124,122,255,.3),transparent)]"
      />
      <main className="proto-rise relative mx-auto flex max-w-[964px] flex-col items-center gap-10 px-5 pt-12 pb-20 sm:gap-12 sm:px-8">
        <div className="flex flex-col items-center gap-2.5 text-center">
          <h1 className="font-[680] text-[28px] leading-tight tracking-display sm:text-4xl">
            {ready ? "Ready: " : "Building "}
            {box.name}
          </h1>
          <p className="text-[15.5px] text-ink-muted">
            {ready
              ? "Your box is up. Ace is waiting for you."
              : `Your private server is coming up in ${locationLabel(box.location)}.`}
          </p>
          {main ? (
            <>
              <ShimmerButton
                size="lg"
                arrow
                className="mt-3"
                onClick={() => go(box.setup ? "app" : "intro")}
              >
                {box.setup ? "Open" : ready ? "Meet Ace" : "Meet Ace while we build"}
              </ShimmerButton>
              {!ready && (
                <p className="text-[12.5px] text-ink-faint">
                  A short introduction. The build goes on behind it.
                </p>
              )}
            </>
          ) : (
            <ShimmerButton
              size="lg"
              arrow
              className="mt-3"
              onClick={() => go("saas", { page: "boxes" })}
            >
              Go to your boxes
            </ShimmerButton>
          )}
        </div>

        <div className="relative w-full">
          <Connectors statuses={statuses} />
          <ol
            aria-label="Build progress"
            className="relative grid w-full grid-cols-5 gap-x-1 sm:gap-x-0"
          >
            <Node
              status="done"
              title={box.trial ? "Trial started" : "Payment confirmed"}
              note={box.trial ? "€0 today" : `€${PRICE} / month`}
              icon={<CreditCard className="size-6" />}
            />
            <Node
              status={st.server}
              title={NODE_TITLES.server[st.server]}
              note="4 vCPU · 8 GB"
              icon={<Server className="size-6" />}
            />
            <Node
              status={st.boot}
              title={NODE_TITLES.boot[st.boot]}
              note="Ubuntu 24.04"
              icon={<Power className="size-6" />}
            />
            <Node
              status={installStatus}
              title={NODE_TITLES.install[installStatus]}
              note="Ace, coding agents, Chrome"
              icon={<Package className="size-6" />}
            />
            <Node
              status={st.ready}
              title="Ready for you"
              note="linked to your account"
              icon={<HermesOrb state={ready ? "thinking" : "idle"} />}
            />
          </ol>
        </div>

        <section
          className={cn("grid w-full gap-5", !ready && "md:grid-cols-[minmax(0,1fr)_300px]")}
        >
          <div className="rounded-2xl border border-hairline bg-surface-raised p-[18px] sm:p-6">
            <h2 className="font-[650] text-[17px] tracking-[-0.01em]">
              {ready ? "All done" : "What is happening"}
            </h2>
            <ul aria-live="polite" className="mt-4 flex flex-col gap-3.5 text-[15px] leading-snug">
              {ORDER.map((id) => {
                const status = st[id]
                return (
                  <li key={id} className="flex gap-3">
                    <StepIcon status={status} />
                    <div
                      className={cn("transition-colors", status === "pending" && "text-ink-faint")}
                    >
                      {STEP_TEXT[id][status === "done" ? "done" : "running"]}
                      {status === "running" && id !== "ready" && (
                        <p className="mt-1 text-[13.5px] text-ink-muted">
                          {id === "install" ? `Right now: ${installing}.` : STEP_TEXT[id].hint}
                        </p>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
          {!ready && (
            <div className="flex flex-col gap-3.5">
              <div className="rounded-2xl border border-hairline bg-surface-raised p-[18px]">
                <p className="font-[650] text-[22px] leading-tight tracking-[-0.02em]">
                  {left > 50
                    ? "About 1 minute left"
                    : left > 12
                      ? "Less than a minute left"
                      : "Almost done"}
                </p>
                <p className="mt-1.5 mb-3 text-[13px] text-ink-muted tabular-nums">
                  {clock(elapsed)} so far. Usually about 2 minutes.
                </p>
                <div
                  role="progressbar"
                  aria-label="Build progress"
                  aria-valuenow={Math.round(p * 100)}
                  className="h-1.5 overflow-hidden rounded-full bg-hairline"
                >
                  <i
                    className="block h-full rounded-full bg-[linear-gradient(90deg,var(--brand),#c4c3ff)] shadow-[0_0_16px_var(--brand-glow)] transition-[width] duration-700"
                    style={{ width: `${Math.max(3, p * 100)}%` }}
                  />
                </div>
              </div>
              <div className="rounded-2xl border border-hairline-strong border-dashed p-4 text-[13px] text-ink-muted leading-[1.55]">
                <b className="mb-1 block font-semibold text-ink">While you wait</b>
                Have your Claude account ready. Signing in with it is the first step.
              </div>
            </div>
          )}
        </section>
        <div className="flex flex-col items-center gap-3 text-center text-[13px] text-ink-muted">
          {!ready && (
            <p>You can close this tab, the build goes on and we email you when it is ready.</p>
          )}
          <LinkButton onClick={() => go("saas", { page: "boxes" })}>Go to your boxes</LinkButton>
        </div>
      </main>
    </div>
  )
}

function Connectors({ statuses }: { statuses: Status[] }) {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 hidden h-16 w-full sm:block"
    >
      <defs>
        {/* User space: a straight line has no box of its own to fill. */}
        <linearGradient id="beam" gradientUnits="userSpaceOnUse" x1="0" x2="100%">
          <stop offset="0" stopColor="#a3a1ff" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
      </defs>
      {statuses.slice(1).map((to, i) => {
        const line = { x1: `${14 + 20 * i}%`, x2: `${26 + 20 * i}%`, y1: "32", y2: "32" }
        const reached = to !== "pending"
        return (
          <g key={line.x1}>
            <line
              {...line}
              stroke={reached ? "rgba(52,211,153,.45)" : "var(--hairline-strong)"}
              strokeDasharray={reached ? undefined : "3 5"}
            />
            {to === "running" && (
              <line {...line} stroke="url(#beam)" strokeWidth="2" className="stage-flow" />
            )}
          </g>
        )
      })}
    </svg>
  )
}

function Node({
  status,
  title,
  note,
  icon,
}: {
  status: Status
  title: string
  note: string
  icon: ReactNode
}) {
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col items-center gap-2 text-center sm:gap-2.5",
        status === "pending" && "text-ink-muted",
      )}
    >
      <span
        className={cn(
          "flex size-12 items-center justify-center rounded-[14px] border border-hairline-strong bg-surface-raised text-ink-muted shadow-[0_14px_40px_-14px_rgba(0,0,0,.8)] transition-all duration-500 sm:size-16 sm:rounded-[18px] [&_svg]:size-5 sm:[&_svg]:size-6",
          status === "pending" && "opacity-50",
          status === "done" && "border-[rgba(52,211,153,.35)] text-live",
          status === "running" &&
            "border-brand text-brand-ink shadow-[0_0_0_6px_rgba(124,122,255,.12),0_0_50px_-6px_var(--brand-glow)]",
        )}
      >
        {icon}
      </span>
      <span className="font-[550] text-[11.5px] leading-tight sm:text-[13.5px]">{title}</span>
      <span className="-mt-1.5 hidden text-ink-faint text-xs sm:block">{note}</span>
    </li>
  )
}

function StepIcon({ status }: { status: Status }) {
  if (status === "done")
    return <Check aria-hidden className="proto-pop mt-0.5 size-4 shrink-0 text-live" />
  if (status === "running")
    return (
      <LoaderCircle aria-hidden className="mt-0.5 size-4 shrink-0 animate-spin text-brand-ink" />
    )
  return (
    <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
      <i className="size-1.5 rounded-full bg-ink-faint" />
    </span>
  )
}
