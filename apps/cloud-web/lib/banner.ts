/** localStorage key: the last panel page showed a billing banner (see app/layout.tsx). */
export const BANNER_KEY = "ab_banner"

/**
 * Runs before the first paint; only sets attributes, so CSP allows it by hash. `data-translate`
 * hides the English page of the static HTML from Germans (app/globals.css, lib/i18n.tsx).
 */
export const FIRST_PAINT_SCRIPT = `/^de\\b/i.test(navigator.languages[0]||navigator.language)&&(document.documentElement.dataset.translate="1");try{localStorage.getItem("${BANNER_KEY}")&&(document.documentElement.dataset.banner="1")}catch(e){}`

/** Signing out: the next person on this browser may have no banner. */
export function forgetBanner() {
  try {
    localStorage.removeItem(BANNER_KEY)
  } catch {}
  delete document.documentElement.dataset.banner
}
