import { Fragment, type ReactNode, useSyncExternalStore } from "react"
import { de } from "./de"

export type Language = "en" | "de"
/** An English text of the panel. It is the key of its translation in `de.ts`. */
export type Text = keyof typeof de
type Values = Record<string, unknown>

/*
 * One language per page view: that of the browser. The static HTML is English, so `Providers` sets
 * the language after hydration and renders the page anew. Texts must therefore be translated while
 * rendering, never when a module loads.
 */
let current: Language = "en"
let onChange = () => {}
export const language = () => current
export function setLanguage(to: Language) {
  current = to
  onChange()
}
const subscribe = (notify: () => void) => {
  onChange = notify
  return () => {}
}
export const useLanguage = () => useSyncExternalStore(subscribe, language, () => "en" as const)
export const browserLanguage = (): Language =>
  /^de\b/i.test(navigator.languages[0] ?? navigator.language) ? "de" : "en"

/** For dates and numbers. */
export const locale = () => (current === "de" ? "de-DE" : "en-US")

const translated = (text: Text) => (current === "de" ? de[text] : text)

/**
 * The text in the language of the page, with `{name}` filled in from `values`. A German date ends
 * with a period of its own ("3. Jan."), which also ends the sentence.
 */
export const t = (text: Text, values: Values = {}) =>
  translated(text)
    .replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""))
    .replace(/\.\.(?=\s|$)/g, ".")

/** Like `t`, for texts with links or other elements in them. */
export const tx = (text: Text, parts: Record<string, ReactNode>): ReactNode[] =>
  translated(text)
    .split(/\{(\w+)\}/)
    .map((part, i) => (i % 2 ? <Fragment key={part}>{parts[part]}</Fragment> : part))

/** A text of the control plane, which speaks English only. Unknown ones stay as they are. */
export const serverText = (text: string) => (Object.hasOwn(de, text) ? t(text as Text) : text)
