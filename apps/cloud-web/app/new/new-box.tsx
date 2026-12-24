"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import type { Billing, Box, BoxSize, Location } from "@workspace/cloud-contract"
import { BeamCard } from "@workspace/ui/composites/stage/beam-card"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { cn } from "@workspace/ui/lib/utils"
import { CreditCard, Sparkles } from "lucide-react"
import { useRouter } from "next/navigation"
import { useQueryState } from "nuqs"
import { useEffect, useRef, useState } from "react"
import { Field, Notice } from "@/components/field"
import { PageError, PageLoading } from "@/components/loading"
import { isPaid } from "@/lib/boxes"
import { BOX_DOMAIN } from "@/lib/constants"
import { errorMessage, isUnauthorized } from "@/lib/errors"
import { eur, nextMonth, shortDate, trialDates } from "@/lib/format"
import { client, orpc } from "@/lib/orpc"
import { BOX_SLUG, LOCATIONS, SIZES } from "@/lib/plans"
import { useMe } from "@/lib/session"
import { useConfig } from "@/lib/use-config"

const LOCATION_NOTES: Record<Location, string> = {
  fsn1: "Saxony, central Europe",
  nbg1: "Bavaria, central Europe",
  hel1: "Northern Europe",
}

/** Debounced value, 300 ms (cloud-saas.md §5.3). */
function useDebounced<T>(value: T, ms = 300) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return debounced
}

const FORM_ID = "new-box"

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

  const failed = [me, saved].find((q) => q.isError && !isUnauthorized(q.error))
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
  if (done || me.isPending || (boxId && saved.isPending) || !me.data)
    return (
      <div className="lg:col-start-1">
        <PageLoading label="Loading your box" />
      </div>
    )
  return (
    <Configure
      // Remount with the saved box once it is loaded, so its values become the initial state.
      key={saved.data?.id ?? "new"}
      initial={saved.data ?? null}
      billing={me.data.billing}
      onSaved={(id) => setBoxId(id)}
    />
  )
}

function Configure({
  initial,
  billing,
  onSaved,
}: {
  initial: Box | null
  billing: Billing
  onSaved: (id: string) => void
}) {
  const { configured: billingConfigured, trialAvailable: trial } = billing
  const [name, setName] = useState(initial?.name ?? "")
  const [location, setLocation] = useState<Location>(initial?.location ?? "fsn1")
  const [size, setSize] = useState<BoxSize>(initial?.size ?? "standard")
  const [touched, setTouched] = useState(false)
  const savedNotice = useRef<HTMLDivElement>(null)
  // Saving remounts this form with the saved box (see NewBox), which drops focus from the
  // button that was pressed: put it on the confirmation instead.
  useEffect(() => {
    if (initial && document.activeElement === document.body) savedNotice.current?.focus()
  }, [initial])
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
      ? "Enter a name for your box."
      : !valid
        ? "Use 3 to 32 characters: a to z, 0 to 9 and dashes, not at the start or end."
        : !checking && !available && check.data
          ? (check.data.reason ?? "This name is taken.")
          : !checking && !ownName && check.isError
            ? "We could not check this name. Check your connection and try again."
            : null

  const save = async () => {
    if (initial && ownName && location === initial.location && size === initial.size) return initial
    const box = await client.boxes.create({ name: slug, location, size })
    onSaved(box.id)
    return box
  }
  const checkout = useMutation({
    mutationFn: async () => {
      const box = await save()
      const { url } = await client.billing.checkout({ boxId: box.id })
      window.location.assign(url)
      return url
    },
  })
  const saveOnly = useMutation({ mutationFn: save })
  const busy = checkout.isPending || saveOnly.isPending || checkout.isSuccess
  const ready = valid && available && !checking
  const error = checkout.error ?? saveOnly.error
  const price = eur(SIZES[size].priceEur)
  const city = LOCATIONS[location].city

  function validate() {
    setTouched(true)
    if (!ready) document.querySelector<HTMLInputElement>('input[name="box-name"]')?.focus()
    return ready
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (validate() && billingConfigured) checkout.mutate()
  }

  return (
    <>
      {/* The heading is static in page.tsx (first paint); the aside sits in the page grid. */}
      <form
        id={FORM_ID}
        noValidate
        onSubmit={submit}
        aria-labelledby="new-box-title"
        className="flex min-w-0 flex-col gap-[30px] lg:col-start-1"
      >
        {initial && !checkout.isPending && (
          <Notice role="status" tabIndex={-1} ref={savedNotice} className="outline-none">
            Your box is saved. Nothing was charged, continue to checkout when you are ready.
          </Notice>
        )}

        <Field
          label="Name"
          hint="Your address for the browser"
          name="box-name"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="studio"
          value={name}
          maxLength={32}
          onChange={(e) => {
            setName(e.target.value.toLowerCase())
            setTouched(true)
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
                    <SignalPill tone="muted">Checking</SignalPill>
                  ) : available ? (
                    <SignalPill tone="live">Available</SignalPill>
                  ) : check.data ? (
                    <SignalPill tone="caution">Taken</SignalPill>
                  ) : check.isError ? (
                    <button
                      type="button"
                      onClick={() => check.refetch()}
                      className="cursor-pointer rounded text-[12.5px] text-brand-ink underline underline-offset-4"
                    >
                      Check again
                    </button>
                  ) : null)}
              </span>
            </>
          }
        />
        {!checking && check.data?.suggestion && !available && (
          <p className="-mt-5 text-[13px] text-ink-muted">
            How about{" "}
            <button
              type="button"
              className="cursor-pointer rounded font-mono text-brand-ink underline underline-offset-4"
              onClick={() => setName(check.data?.suggestion ?? "")}
            >
              {check.data.suggestion}
            </button>
            ?
          </p>
        )}

        <fieldset>
          <legend className="mb-2.5 flex w-full justify-between font-medium text-[13.5px]">
            Location
            <span className="font-normal text-[12.5px] text-ink-faint">
              Pick the one closest to you
            </span>
          </legend>
          <div className="grid gap-2.5 sm:grid-cols-3">
            {(Object.keys(LOCATIONS) as Location[]).map((l) => (
              <Option
                key={l}
                name="location"
                checked={location === l}
                onChange={() => setLocation(l)}
              >
                <span className="font-mono font-semibold text-[10.5px] text-ink-faint tracking-[.06em]">
                  {LOCATIONS[l].country}
                </span>
                <b className="font-[550] text-sm">{LOCATIONS[l].city}</b>
                <small className="text-[12.5px] text-ink-muted">{LOCATION_NOTES[l]}</small>
              </Option>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2.5 font-medium text-[13.5px]">Size</legend>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {(Object.keys(SIZES) as BoxSize[]).map((s) => {
              const spec = SIZES[s]
              return (
                <Option
                  key={s}
                  name="size"
                  checked={size === s}
                  disabled={!spec.available}
                  onChange={() => setSize(s)}
                >
                  <span className="flex justify-between">
                    <b className="font-[550] text-sm capitalize">{s}</b>
                    {spec.available ? (
                      <b className="font-[550] text-sm">
                        {eur(spec.priceEur)}
                        <small className="font-normal text-[12.5px] text-ink-muted"> / month</small>
                      </b>
                    ) : (
                      <b className="font-[550] text-sm">Soon</b>
                    )}
                  </span>
                  <small className="text-[12.5px] text-ink-muted">
                    {s === "standard"
                      ? "Room for Hermes, 3 parallel coding agents and the shared Chrome."
                      : "One agent at a time. For trying things out."}
                  </small>
                  <span className="mt-2 flex gap-4 font-mono text-[12.5px] text-ink-muted">
                    <span>{spec.vcpu} vCPU</span>
                    <span>{spec.ramGb} GB</span>
                    <span>{spec.diskGb} GB</span>
                  </span>
                </Option>
              )
            })}
          </div>
        </fieldset>
      </form>

      <aside className="mt-2.5 flex min-w-0 flex-col gap-3.5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0">
        <BeamCard beam>
          <div className="flex flex-col gap-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="shrink-0 font-semibold text-[15px]">
                {trial ? "Your trial" : "Your subscription"}
              </h2>
              <p className="min-w-0 truncate text-[13px] text-ink-faint">
                {slug || "your box"} · {city}
              </p>
            </div>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="font-[680] text-[52px] leading-none tracking-[-0.04em]">
                {trial ? "€0" : price}
              </span>
              <span className="text-ink-muted text-sm">
                {trial ? "today" : "today, then monthly"}
              </span>
            </p>
            {billing.trialRefused && (
              <Notice tone="caution" role="status">
                Your card already had a free trial, so this one did not start and nothing was
                charged. You can still subscribe for {price} per month.
              </Notice>
            )}
            <PriceTimeline trial={trial} price={price} />
            {!billingConfigured && (
              <Notice tone="caution" role="status">
                Billing is not set up on this server yet, so checkout is not possible. Save your box
                now and continue later.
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
              Continue to secure checkout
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
                {saveOnly.isSuccess ? "Saved" : "Save box for later"}
              </ShimmerButton>
            )}
            <p className="flex items-center justify-center gap-1.5 text-center text-ink-faint text-xs">
              <CreditCard aria-hidden className="size-3.5 shrink-0" />
              Payments by Stripe · cancel any time in two clicks
            </p>
          </div>
        </BeamCard>
        <div className="flex gap-2.5 rounded-xl border border-hairline bg-surface-sunken px-3.5 py-3 text-[12.5px] text-ink-muted leading-normal">
          <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-[#d97757]" />
          AI is not included. You connect your own Claude subscription or API key on the box, so
          your usage stays between you and Anthropic.
        </div>
      </aside>
    </>
  )
}

/** A card-like radio button (location and size). Native radios keep arrow key navigation. */
function Option({
  name,
  checked,
  disabled,
  onChange,
  children,
}: {
  name: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
  children: React.ReactNode
}) {
  return (
    <label
      className={cn(
        "relative flex cursor-pointer flex-col gap-1 rounded-[14px] border border-hairline-strong bg-surface-raised p-3.5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand has-[:focus-visible]:outline-offset-2",
        checked && "border-brand bg-brand-soft shadow-[0_0_0_4px_rgba(124,122,255,.1)]",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="sr-only"
      />
      {children}
    </label>
  )
}

function PriceTimeline({ trial, price }: { trial: boolean; price: string }) {
  const emails = useConfig()?.emailConfigured
  const dates = trialDates()
  return (
    <ol className="mt-2 flex flex-col">
      <TimelineItem
        active
        title="Today"
        note="We build your box, full access"
        amount={trial ? "€0" : price}
      />
      {trial && emails && (
        <TimelineItem title={shortDate(dates.reminder)} note="We email you a reminder" />
      )}
      <TimelineItem
        last
        title={shortDate(trial ? dates.trialEnd : nextMonth())}
        note={trial ? "Trial ends, monthly billing starts" : "Next monthly charge"}
        amount={price}
      />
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
    <li className={cn("relative flex gap-3.5", !last && "pb-[18px]")}>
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
