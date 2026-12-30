import { Fragment, type ReactNode } from "react"
import { de } from "./de"

/** An English text of these pages. It is the key of its translation in `de.ts`. */
export type Text = keyof typeof de
type Values = Record<string, unknown>

/**
 * The language of the browser. `Providers` renders the pages only there, so texts must be translated
 * while rendering, never when a module loads.
 */
export const language = () =>
  /^de\b/i.test(navigator.languages[0] ?? navigator.language) ? "de" : "en"

const translated = (text: Text) => (language() === "de" ? de[text] : text)

/** The text in the language of the page, with `{name}` filled in from `values`. */
export const t = (text: Text, values: Values = {}) =>
  translated(text).replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""))

/** Like `t`, for texts with links or other elements in them. */
export const tx = (text: Text, parts: Record<string, ReactNode>): ReactNode[] =>
  translated(text)
    .split(/\{(\w+)\}/)
    .map((part, i) => (i % 2 ? <Fragment key={part}>{parts[part]}</Fragment> : part))

/** A text of the box, which speaks English only. Unknown ones stay as they are. */
export const serverText = (text: string) => (Object.hasOwn(de, text) ? t(text as Text) : text)
