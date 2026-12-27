import { BoxBrowser } from "./box-browser"

export const metadata = { title: "Browser" }

/** Caddy asks for the login before it serves this page, so it has no gate of its own. */
export default function BrowserPage() {
  return <BoxBrowser />
}
