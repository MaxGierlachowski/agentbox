/** Languages offered in the wizard; the browser's language is added when it is not listed. */
export const LANGUAGES = [
  "English",
  "German",
  "French",
  "Spanish",
  "Italian",
  "Dutch",
  "Polish",
  "Portuguese",
  "Japanese",
  "Chinese",
]

/** English name of a BCP 47 tag's base language ("de-AT" → "German"), or null. */
export function languageName(tag: string | undefined): string | null {
  const base = tag?.split(/[-_]/)[0]?.toLowerCase()
  if (!base) return null
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(base)
    return name && name.toLowerCase() !== base ? name : null
  } catch {
    return null
  }
}

/** The browser's preferred language as an English name, falling back to English. */
export function browserLanguage(): string {
  if (typeof navigator === "undefined") return "English"
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const name = languageName(tag)
    if (name) return name
  }
  return "English"
}

export function browserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}
