/** localStorage key: the last panel page showed a billing banner (see app/layout.tsx). */
export const BANNER_KEY = "ab_banner"

/** Runs before the first paint; only sets an attribute, so CSP allows it by hash. */
export const BANNER_SCRIPT = `try{localStorage.getItem("${BANNER_KEY}")&&(document.documentElement.dataset.banner="1")}catch(e){}`

/** Signing out: the next person on this browser may have no banner. */
export function forgetBanner() {
  try {
    localStorage.removeItem(BANNER_KEY)
  } catch {}
  delete document.documentElement.dataset.banner
}
