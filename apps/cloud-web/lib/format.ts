import type { Box, Location } from "@workspace/cloud-contract"
import { language, locale, type Text, t } from "./i18n"
import { LOCATIONS, SIZES, TRIAL_DAYS } from "./plans"

const DAY_MS = 86_400_000

/** "Thu, Dec 24" */
export const shortDate = (d: Date | string) =>
  new Date(d).toLocaleDateString(locale(), { weekday: "short", month: "short", day: "numeric" })

/** "Dec 24, 2026" */
export const longDate = (d: Date | string) =>
  new Date(d).toLocaleDateString(locale(), { month: "short", day: "numeric", year: "numeric" })

export const dateTime = (d: Date | string) =>
  new Date(d).toLocaleString(locale(), {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })

export const addDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS)

/** The same day next month, like Stripe: Jan 31 is followed by Feb 28. */
export function nextMonth(today = new Date(), months = 1) {
  const next = new Date(today)
  next.setMonth(next.getMonth() + months)
  if (next.getDate() !== today.getDate()) next.setDate(0)
  return next
}

/** Trial timeline from today: reminder on day 5, first charge on day 7 (cloud-saas.md §5.4). */
export function trialDates(today = new Date()) {
  return {
    today,
    reminder: addDays(today, TRIAL_DAYS - 2),
    trialEnd: addDays(today, TRIAL_DAYS),
  }
}

/** Whole days left until `iso`, at least 0. */
export const daysUntil = (iso: string, now = Date.now()) =>
  Math.max(0, Math.ceil((new Date(iso).getTime() - now) / DAY_MS))

const GERMAN = {
  minute: ["Minute", "Minuten"],
  hour: ["Stunde", "Stunden"],
  day: ["Tag", "Tage"],
  invoice: ["Rechnung", "Rechnungen"],
  "chosen member": ["ausgewähltes Mitglied", "ausgewählte Mitglieder"],
} as const

/** "1 day", "2 days" */
export function plural(n: number, word: keyof typeof GERMAN) {
  const [one, many] = language() === "de" ? GERMAN[word] : [word, `${word}s`]
  return `${n} ${n === 1 ? one : many}`
}

const COUNTRIES: Record<string, Text> = { DE: "Germany", FI: "Finland" }

export function locationLabel(l: Location) {
  const { country } = LOCATIONS[l]
  if (!country) return t("Private server")
  const name = COUNTRIES[country]
  return name ? t(name) : country
}

/** "€29", in German "29 €". */
export const eur = (n: number) => (language() === "de" ? `${n}\u00a0€` : `€${n}`)

/** "€29", or "€14.50" when it is not a whole number. */
export const price = (cents: number) => (cents % 100 === 0 ? eur(cents / 100) : euros(cents))

/** What a box costs per month from the next charge on. */
export const monthlyPrice = ({ size, subscription }: Pick<Box, "size" | "subscription">) =>
  price(subscription.nextChargeCents ?? SIZES[size].priceEur * 100)

/** "€29.00" from cents. */
export const euros = (cents: number) =>
  (cents / 100).toLocaleString(locale(), { style: "currency", currency: "EUR" })

export const sizeLabel = (s: keyof typeof SIZES) => `${SIZES[s].vcpu} vCPU · ${SIZES[s].ramGb} GB`

/** "2 minutes", "3 hours", "5 days" since `iso`. */
export function since(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return t("less than a minute")
  const m = Math.round(s / 60)
  if (m < 60) return plural(m, "minute")
  const h = Math.round(m / 60)
  if (h < 48) return plural(h, "hour")
  return plural(Math.round(h / 24), "day")
}

/** "1:12" */
export function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

/** Short browser name from a user agent, for the sessions list. */
export function deviceName(ua: string) {
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser"
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Mac OS X/.test(ua) && !/Mobile/.test(ua)
      ? "macOS"
      : /iPhone|iPad/.test(ua)
        ? "iOS"
        : /Android/.test(ua)
          ? "Android"
          : /Linux/.test(ua)
            ? "Linux"
            : ""
  return os ? t("{browser} on {os}", { browser, os }) : browser
}
