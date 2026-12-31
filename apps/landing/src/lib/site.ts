// Central URLs and navigation, so pages never hard-code them.
export const APP_URL = "https://app.agentbox.mxgi.io"
export const SIGNUP_URL = `${APP_URL}/signup`
export const LOGIN_URL = `${APP_URL}/login`
/** Signs up and opens the order form with a ready made template. */
export const templateSignup = (id: string) =>
  `${SIGNUP_URL}?next=${encodeURIComponent(`/new?template=${id}`)}`
/** The real app with made-up data, built by scripts/demo.ts. It starts in a task that waits for an approval. */
export const DEMO_URL = "/app/demo/?thread=demo-site&paseo=on"
export const GITHUB_URL = "https://github.com/MaxGierlachowski/agentbox"
/** The panel uses the same address (apps/cloud-web/lib/constants.ts). */
export const CONTACT_URL = "mailto:support@mxgi.io"
export const DOCS_URL = "https://maxgierlachowski.github.io/agentbox/docs/"
export const INSTALL_COMMAND =
  "curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh"

export type NavKey = "none" | "usecases" | "compare" | "pricing" | "selfhost" | "changelog"

export const NAV: { key: NavKey; label: string; href: string }[] = [
  { key: "none", label: "Product", href: "/#product" },
  { key: "usecases", label: "Use cases", href: "/use-cases/" },
  { key: "compare", label: "Compare", href: "/compare/" },
  { key: "pricing", label: "Pricing", href: "/pricing/" },
  { key: "selfhost", label: "Self host", href: "/self-host/" },
  { key: "changelog", label: "Changelog", href: "/changelog/" },
]
