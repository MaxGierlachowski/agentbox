"use client"

import { type UseMutationResult, useMutation, useQuery } from "@tanstack/react-query"
import type { Backend, BackendId, Billing, Box, Location, Voucher } from "@workspace/cloud-contract"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs"
import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import { CreditCard } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { parseAsString, useQueryState } from "nuqs"
import { useEffect, useRef, useState } from "react"
import { Field, Notice } from "@/components/field"
import { FlowBar } from "@/components/flow-bar"
import { PageError, PageLoading } from "@/components/loading"
import { TextButton } from "@/components/text-button"
import { blockedReason, isPaid, openOrder, useBoxes, useResetOnReturn } from "@/lib/boxes"
import { BOX_DOMAIN } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { eur, locationLabel, price as money, nextMonth, shortDate, trialDates } from "@/lib/format"
import { serverText, type Text, t, tx } from "@/lib/i18n"
import { randomBoxName } from "@/lib/names"
import { client, orpc } from "@/lib/orpc"
import { BACKEND_NAMES, BOX_SLUG, SIZES } from "@/lib/plans"
import { canManage, useMe } from "@/lib/session"
import { readyTemplates, whenRoutine } from "@/lib/templates"
import { useConfig, useJourney } from "@/lib/use-config"
import { VoucherField } from "./voucher-field"

/** One size for now, and one data center per country. */
const SIZE = "standard"
const SPEC = SIZES[SIZE]
const PLACES: { id: Location; note: Text }[] = [
  { id: "fsn1", note: "Central Europe" },
  { id: "hel1", note: "Northern Europe" },
]
const sameCountry = (a: Location, b: Location) => locationLabel(a) === locationLabel(b)

/** Debounced value, 300 ms (cloud-saas.md §5.3). */
function useDebounced<T>(value: T, ms = 300) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return debounced
}

interface Order {
  save: () => Promise<Box>
  voucher?: string
}

const FORM_ID = "new-box"
/** No template: the box asks what it is for. */
const EMPTY = "empty"

export function NewBoxBar() {
  const [boxId] = useQueryState("box")
  return <FlowBar crumb={t("New box")} step={2} boxId={boxId} />
}

export function NewBox() {
  const router = useRouter()
  const me = useMe()
  const [boxId, setBoxId] = useQueryState("box")
  const saved = useQuery({
    ...orpc.boxes.get.queryOptions({ input: { id: boxId ?? "" } }),
    enabled: Boolean(boxId),
  })
  // Paid or built already (Back from Stripe, an old link): there is nothing left to configure.
  const done = saved.data && (saved.data.state !== "requested" || isPaid(saved.data.subscription))
  useEffect(() => {
    if (done) router.replace("/boxes")
  }, [done, router])

  const boxes = useBoxes()
  const backends = useQuery(orpc.boxes.backends.queryOptions())
  // There can be one open order: continue it instead of silently renaming its box.
  const open = boxId ? undefined : openOrder(boxes.data ?? [])
  useEffect(() => {
    if (open) setBoxId(open.id)
  }, [open, setBoxId])

  // Lives here because saving remounts the form, and an error of the checkout must outlast that.
  const checkout = useResetOnReturn(
    useMutation({
      mutationFn: async ({ save, voucher }: Order) => {
        const box = await save()
        const { url } = await client.billing.checkout({ boxId: box.id, voucher })
        window.location.assign(url)
      },
    }),
  )

  const failed = [me, boxes, backends, saved].find(
    (q) => q.isLoadingError && !isUnauthorized(q.error),
  )
  if (failed)
    return (
      <div className="lg:col-start-1">
        <PageError
          message={errorMessage(failed.error)}
          onRetry={() => failed.refetch()}
          boxesLink={failed === saved}
        />
      </div>
    )
  if (done || open || (boxId && saved.isPending) || !boxes.data || !backends.data || !me.data)
    return (
      <div className="lg:col-start-1">
        <PageLoading label={t("Loading your box")} />
      </div>
    )
  const member = !canManage(me.data)
  const reason = member
    ? t("Only admins of {team} can order boxes.", { team: me.data.team.name })
    : backends.data.length === 0
      ? t("We have no servers to offer yet.")
      : boxId
        ? null
        : blockedReason(boxes.data)
  if (reason) return <Blocked reason={reason} />
  return (
    <Configure
      // Remount with the saved box once it is loaded, so its values become the initial state.
      key={saved.data?.id ?? "new"}
      initial={saved.data ?? null}
      backends={backends.data}
      billing={me.data.billing}
      checkout={checkout}
      onSaved={(id) => setBoxId(id)}
    />
  )
}

/** Another box is not possible right now: say so instead of offering a form that fails. */
function Blocked({ reason }: { reason: string }) {
  return (
    <div className="flex flex-col items-start gap-4 lg:col-start-1">
      <Notice role="status" className="w-full">
        {t("You cannot add another box right now.")} {reason}
      </Notice>
      <ShimmerButton asChild>
        <Link href="/boxes">{t("Go to your boxes")}</Link>
      </ShimmerButton>
    </div>
  )
}

function Configure({
  initial,
  backends,
  billing,
  checkout,
  onSaved,
}: {
  initial: Box | null
  backends: Backend[]
  billing: Billing
  checkout: UseMutationResult<void, Error, Order>
  onSaved: (id: string) => void
}) {
  const { configured: billingConfigured, trialAvailable } = billing
  const planForAce = useConfig()?.planForAce
  const journey = useJourney()
  const [typed, setTyped] = useState(initial?.name ?? null)
  const [idea] = useState(randomBoxName)
  const checkIdea = useQuery({
    ...orpc.boxes.checkName.queryOptions({ input: { name: idea } }),
    enabled: typed === null,
    staleTime: 5_000,
  })
  const name = typed ?? checkIdea.data?.suggestion ?? idea
  const [{ backend, location }, setPlace] = useState(() => firstPlace(backends, initial))
  const [touched, setTouched] = useState(false)
  const savedNotice = useRef<HTMLDivElement>(null)
  // Saving remounts this form with the saved box (see NewBox), which drops focus from the
  // button that was pressed: put it on the confirmation instead.
  useEffect(() => {
    if (initial && document.activeElement === document.body) savedNotice.current?.focus()
  }, [initial])
  // Comes with the link from the templates page, or from the saved box.
  const [templateId, setTemplateId] = useQueryState(
    "template",
    parseAsString.withDefault(initial?.template?.id ?? EMPTY),
  )
  const slug = name.trim().toLowerCase()
  const debounced = useDebounced(slug)
  const valid = BOX_SLUG.test(slug)
  const check = useQuery({
    ...orpc.boxes.checkName.queryOptions({ input: { name: debounced } }),
    enabled: valid && debounced === slug && debounced !== initial?.name,
    staleTime: 5_000,
    // One quick retry: the pill should not sit on "Checking" for long when offline.
    retry: 1,
    retryDelay: 500,
  })
  const ownName = initial !== null && slug === initial.name
  const available = ownName || (check.data?.available ?? false)
  const checking = valid && !ownName && (debounced !== slug || check.isFetching)

  const nameError = !touched
    ? null
    : !slug
      ? t("Enter a name for your box.")
      : !valid
        ? t("Use 3 to 32 characters: a to z, 0 to 9 and dashes, not at the start or end.")
        : !checking && !available && check.data
          ? serverText(check.data.reason ?? "This name is not available.")
          : !checking && !ownName && check.isError
            ? t("We could not check this name. Check your connection and try again.")
            : null

  const save = async () => {
    const sameTemplate = templateId === (initial?.template?.id ?? EMPTY)
    const samePlace = backend === initial?.backend && location === initial.location
    if (initial && ownName && samePlace && sameTemplate) return initial
    const box = await client.boxes.create({
      name: slug,
      backend,
      location,
      size: SIZE,
      templateId: templateId === EMPTY ? null : templateId,
    })
    onSaved(box.id)
    return box
  }
  const saveOnly = useMutation({ mutationFn: save })
  const busy = checkout.isPending || saveOnly.isPending || checkout.isSuccess
  // Never waits for a running check: the server checks the name again when it saves.
  const ready = valid && (checking || available)
  const error = checkout.error ?? saveOnly.error
  const price = eur(SPEC.priceEur)

  // In the address, so the code outlasts the remount when the box is saved.
  const [voucherCode, setVoucherCode] = useQueryState("voucher", parseAsString.withDefault(""))
  const [voucherDraft, setVoucherDraft] = useState(voucherCode)
  const voucherCheck = useQuery({
    ...orpc.billing.voucher.queryOptions({ input: { code: voucherCode } }),
    enabled: voucherCode !== "",
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
  const voucher = (voucherCode && voucherCheck.data) || null
  const trial = trialAvailable && !voucher
  const today = trial ? eur(0) : voucher ? money(voucher.todayCents) : price

  function applyVoucher(code: string) {
    setVoucherDraft(code.trim())
    setVoucherCode(code.trim())
    if (checkout.isError) checkout.reset()
  }

  function validate() {
    setTouched(true)
    // Keep the name that is sent: a late suggestion must not replace it.
    setTyped(name)
    if (!ready) document.querySelector<HTMLInputElement>('input[name="box-name"]')?.focus()
    return ready
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!validate() || !billingConfigured) return
    // Also a code that was typed but not applied: Stripe then shows the price with it.
    const code = voucherDraft.trim()
    if (code !== voucherCode) applyVoucher(code)
    checkout.mutate({ save, voucher: code || undefined })
  }

  return (
    <>
      {/* The heading is static in page.tsx (first paint); the aside sits in the page grid. */}
      <form
        id={FORM_ID}
        noValidate
        onSubmit={submit}
        aria-labelledby="new-box-title"
        className="flex min-w-0 flex-col gap-6 lg:col-start-1"
      >
        {initial && !checkout.isPending && (
          <Notice role="status" tabIndex={-1} ref={savedNotice} className="outline-none">
            {t("Your box is saved. Nothing was charged, continue to checkout when you are ready.")}
          </Notice>
        )}

        <Field
          label={t("Name")}
          hint={t("Keep it or pick your own")}
          name="box-name"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="my-box"
          value={name}
          maxLength={32}
          onChange={(e) => {
            setTyped(e.target.value.toLowerCase())
            setTouched(true)
            if (checkout.isError) checkout.reset()
            if (saveOnly.isError) saveOnly.reset()
          }}
          error={nameError}
          inputClassName="h-[50px] gap-0.5"
          autoSize
          suffix={
            <>
              <span
                aria-hidden
                className="hidden shrink-0 font-mono text-ink-faint text-sm sm:inline"
              >
                .{BOX_DOMAIN}
              </span>
              <span aria-live="polite" className="ml-auto shrink-0">
                {slug &&
                  valid &&
                  (checking ? (
                    <SignalPill tone="muted">{t("Checking")}</SignalPill>
                  ) : available ? (
                    <SignalPill tone="live">{t("Available")}</SignalPill>
                  ) : check.data ? (
                    <SignalPill tone="caution">{t("Not available")}</SignalPill>
                  ) : check.isError ? (
                    <button
                      type="button"
                      onClick={() => check.refetch()}
                      className="cursor-pointer rounded text-[12.5px] text-brand-ink underline underline-offset-4"
                    >
                      {t("Check again")}
                    </button>
                  ) : null)}
              </span>
            </>
          }
        />
        {!checking && check.data?.suggestion && !available && (
          <p className="-mt-3.5 text-[13px] text-ink-muted">
            {tx("How about {name}?", {
              name: (
                <button
                  type="button"
                  className="cursor-pointer rounded font-mono text-brand-ink underline underline-offset-4"
                  onClick={() => setTyped(check.data?.suggestion ?? "")}
                >
                  {check.data.suggestion}
                </button>
              ),
            })}
          </p>
        )}

        <TemplateChoice value={templateId} onChange={setTemplateId} />
        <PlaceChoice backends={backends} value={{ backend, location }} onChange={setPlace} />
      </form>

      <aside className="flex min-w-0 flex-col gap-3.5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <BeamCard beam>
          <div className="flex flex-col gap-4 sm:gap-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="shrink-0 font-semibold text-[15px]">
                {trial ? t("Your trial") : t("Your subscription")}
              </h2>
              <p className="min-w-0 truncate text-[13px] text-ink-faint">
                {slug || t("your box")} · {locationLabel(location)}
              </p>
            </div>
            <p className="flex items-baseline gap-2 sm:mt-1">
              <span className="font-[680] text-[40px] leading-none tracking-[-0.04em] sm:text-[52px]">
                {today}
              </span>
              <span className="text-ink-muted text-sm">
                {trial || voucher ? t("today") : t("today, then monthly")}
              </span>
            </p>
            {billing.trialRefused && (
              <Notice tone="caution" role="status">
                {t(
                  "Your card already had a free trial, so this one did not start and nothing was charged. You can still subscribe for {price} per month.",
                  { price },
                )}
              </Notice>
            )}
            <PriceTimeline trial={trial} voucher={voucher} today={today} price={price} />
            {billingConfigured && (
              <VoucherField
                value={voucherDraft}
                onChange={(code) => {
                  setVoucherDraft(code)
                  // The old answer is not about what is typed now.
                  if (voucherCode) setVoucherCode("")
                }}
                onApply={applyVoucher}
                applied={voucher}
                checking={voucherCheck.isFetching}
                error={
                  voucherCode && voucherCheck.isError ? errorMessage(voucherCheck.error) : null
                }
              />
            )}
            {/* Below the button on a phone, so the button is on the first screen. */}
            <p className={cn("text-[13px] text-ink-muted", journey && "max-sm:order-last")}>
              {t("{vcpu} vCPU, {ramGb} GB memory, {diskGb} GB disk.", SPEC)}{" "}
              {planForAce
                ? t(
                    "You also need your own AI access, for example a Claude subscription or an API key.",
                  )
                : t(
                    "You also need your own AI access, an API key from Anthropic, OpenAI or OpenRouter.",
                  )}{" "}
              {t("It is billed separately.")}
            </p>
            {!billingConfigured && (
              <Notice tone="caution" role="status">
                {t(
                  "Billing is not set up on this server yet, so checkout is not possible. Save your box now and continue later.",
                )}
              </Notice>
            )}
            {error && (
              <Notice tone="danger" role="alert">
                {errorMessage(error)}
              </Notice>
            )}
            <ShimmerButton
              type="submit"
              form={FORM_ID}
              size="lg"
              arrow
              className="w-full"
              loading={checkout.isPending || checkout.isSuccess}
              disabled={!billingConfigured || busy}
            >
              {t("Continue to secure checkout")}
            </ShimmerButton>
            {!billingConfigured && (
              <ShimmerButton
                type="button"
                tone="ghost"
                className="w-full"
                loading={saveOnly.isPending}
                disabled={busy}
                onClick={() => {
                  if (validate()) saveOnly.mutate()
                }}
              >
                {saveOnly.isSuccess ? t("Saved") : t("Save box for later")}
              </ShimmerButton>
            )}
            <p className="flex items-center justify-center gap-1.5 text-center text-ink-faint text-xs">
              <CreditCard aria-hidden className="size-3.5 shrink-0" />
              {t("Payments by Stripe · cancel any time in two clicks")}
            </p>
          </div>
        </BeamCard>
      </aside>
    </>
  )
}

/** What the box is set up for: visible at a glance, so nobody has to know templates exist. */
function TemplateChoice({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const own = useQuery(orpc.templates.list.queryOptions())
  const templates = [
    {
      id: EMPTY,
      name: t("Not sure yet"),
      description: t("Ace asks what you work on."),
      routines: [],
    },
    ...(own.data ?? []),
    // A customized one keeps its name: the original beside it would look the same.
    ...readyTemplates().filter(
      (ready) => ready.id === value || !own.data?.some((mine) => mine.name === ready.name),
    ),
  ]
  const chosen = templates.find((template) => template.id === value)
  return (
    <fieldset>
      <legend className="mb-2.5 font-medium text-[13.5px]">{t("What is it for?")}</legend>
      {/* One row to swipe on a phone, so the order button stays on the first screen. */}
      <div className="-mx-1 flex gap-2 overflow-x-auto p-1 sm:flex-wrap">
        {templates.map(({ id, name }) => (
          <label
            key={id}
            className="flex min-h-11 max-w-64 shrink-0 cursor-pointer items-center rounded-full border border-hairline-strong px-3.5 text-[13.5px] text-ink-muted transition-colors hover:text-ink has-checked:border-brand has-checked:bg-brand-soft has-checked:text-ink has-focus-visible:shadow-[0_0_0_4px_rgba(124,122,255,.12)] sm:min-h-9"
          >
            <input
              type="radio"
              name="template"
              checked={id === value}
              onChange={() => onChange(id)}
              className="sr-only"
            />
            <span className="truncate">{name}</span>
          </label>
        ))}
      </div>
      <p aria-live="polite" className="mt-1.5 truncate text-[13px] text-ink-muted">
        {chosen?.description || (chosen || own.isPending ? "" : t("This template was deleted."))}
      </p>
      {chosen && chosen.routines.length > 0 && (
        <p className="mt-1 text-[13px] text-ink-muted">
          {t("Runs on its own after the setup:")}{" "}
          {chosen.routines.map((r) => `${r.name} (${whenRoutine(r)})`).join(", ")}
        </p>
      )}
    </fieldset>
  )
}

interface Place {
  backend: BackendId
  location: Location
}

/** The place of the saved box while it can still be ordered, else the preselected one. */
function firstPlace(backends: Backend[], box: Box | null): Place {
  const own = backends.find((b) => b.id === box?.backend)
  if (box && own?.locations.includes(box.location))
    return { backend: own.id, location: box.location }
  const { id, locations } = own ?? (backends[0] as Backend)
  return { backend: id, location: locations[0] as Location }
}

/** Most people have one backend and only see its locations. */
function PlaceChoice({
  backends,
  value,
  onChange,
}: {
  backends: Backend[]
  value: Place
  onChange: (place: Place) => void
}) {
  const choice = ({ id, locations }: Backend) => (
    <LocationChoice
      locations={locations}
      value={value.location}
      onChange={(location) => onChange({ backend: id, location })}
    />
  )
  if (backends.length === 1) return choice(backends[0] as Backend)
  return (
    <Tabs
      value={value.backend}
      onValueChange={(id) => {
        const next = backends.find((b) => b.id === id)
        if (next) onChange(firstPlace([next], null))
      }}
      className="gap-3.5"
    >
      <TabsList
        aria-label={t("Where it runs")}
        className="w-full group-data-horizontal/tabs:h-11 sm:w-fit sm:group-data-horizontal/tabs:h-10"
      >
        {backends.map(({ id }) => (
          <TabsTrigger key={id} value={id} className="px-5">
            {BACKEND_NAMES[id]}
          </TabsTrigger>
        ))}
      </TabsList>
      {backends.map((backend) => (
        <TabsContent key={backend.id} value={backend.id}>
          {choice(backend)}
        </TabsContent>
      ))}
    </Tabs>
  )
}

function LocationChoice({
  locations,
  value,
  onChange,
}: {
  locations: Location[]
  value: Location
  onChange: (location: Location) => void
}) {
  const [choosing, setChoosing] = useState(false)
  if (!choosing)
    return (
      <p className="flex items-center justify-between gap-3 text-[13.5px]">
        <span>
          <span className="font-medium">{t("Location")}</span>
          <span className="ml-3 text-ink-muted">{locationLabel(value)}</span>
        </span>
        {locations.length > 1 && (
          <TextButton
            className="text-brand-ink"
            aria-label={t("Change location")}
            onClick={() => setChoosing(true)}
          >
            {t("Change")}
          </TextButton>
        )}
      </p>
    )
  return (
    <fieldset>
      <legend className="mb-2.5 font-medium text-[13.5px]">{t("Location")}</legend>
      <div className="grid grid-cols-2 gap-2.5">
        {PLACES.filter(({ id }) => locations.includes(id)).map(({ id, note }) => (
          <Option
            key={id}
            name="location"
            checked={sameCountry(value, id)}
            onChange={() => onChange(id)}
          >
            <b className="font-[550] text-sm">{locationLabel(id)}</b>
            <small className="text-[12.5px] text-ink-muted">{t(note)}</small>
          </Option>
        ))}
      </div>
    </fieldset>
  )
}

/** A card-like radio button. Native radios keep arrow key navigation. */
function Option({
  name,
  checked,
  onChange,
  children,
}: {
  name: string
  checked: boolean
  onChange: () => void
  children: React.ReactNode
}) {
  return (
    <label
      className={cn(
        "relative flex cursor-pointer flex-col gap-1 rounded-[14px] border border-hairline-strong bg-surface-raised p-3.5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand has-[:focus-visible]:outline-offset-2",
        checked && "border-brand bg-brand-soft shadow-[0_0_0_4px_rgba(124,122,255,.1)]",
      )}
    >
      <input type="radio" name={name} checked={checked} onChange={onChange} className="sr-only" />
      {children}
    </label>
  )
}

function PriceTimeline({
  trial,
  voucher,
  today,
  price,
}: {
  trial: boolean
  voucher: Voucher | null
  today: string
  price: string
}) {
  const emails = useConfig()?.emailConfigured
  const dates = trialDates()
  return (
    <ol className="flex flex-col sm:mt-2">
      <TimelineItem
        active
        title={t("Today")}
        note={t("We build your box, full access")}
        amount={today}
      />
      {trial && emails && (
        <TimelineItem title={shortDate(dates.reminder)} note={t("We email you a reminder")} />
      )}
      {voucher?.duration === "forever" ? (
        <TimelineItem last title={t("Every month")} note={t("With your voucher")} amount={today} />
      ) : (
        <TimelineItem
          last
          title={shortDate(
            trial ? dates.trialEnd : nextMonth(new Date(), voucher?.months ?? undefined),
          )}
          note={
            trial
              ? t("Trial ends, monthly billing starts")
              : voucher
                ? t("Your voucher ends, then every month")
                : t("Next monthly charge")
          }
          amount={price}
        />
      )}
    </ol>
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
