import { GeistSans } from "geist/font/sans"
import localFont from "next/font/local"

export { GeistSans }

/**
 * Geist Mono is only used for small labels (domains, specs), so it is not preloaded: the
 * preload would compete with the sans face that renders the largest text.
 */
export const GeistMono = localFont({
  src: "../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
})
