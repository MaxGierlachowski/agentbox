import type { Viewport } from "next"
import { BoxBrowser } from "./box-browser"

export const metadata = { title: "Browser" }

/** The page zooms into the box's screen itself (touch-stage.tsx); the phone must not zoom the page around it. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
}

/** Caddy asks for the login before it serves this page, so it has no gate of its own. */
export default function BrowserPage() {
  return <BoxBrowser />
}
