// Central URLs and navigation, so pages never hard-code them.
export const APP_URL = "https://app.agentbox.mxgi.io"
export const SIGNUP_URL = `${APP_URL}/signup`
export const LOGIN_URL = `${APP_URL}/login`
/** The real app with made-up data, built by scripts/demo.ts. It starts in a task that waits for an approval. */
export const DEMO_URL = "/app/demo/?thread=demo-site&paseo=on"
export const GITHUB_URL = "https://github.com/MaxGierlachowski/agentbox"
export const DOCS_URL = "https://maxgierlachowski.github.io/agentbox/docs/"
export const INSTALL_COMMAND =
  "curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh"

export type NavKey = "none" | "usecases" | "compare" | "pricing" | "selfhost"

export const NAV: { key: NavKey; label: string; href: string }[] = [
  { key: "none", label: "Product", href: "/#product" },
  { key: "usecases", label: "Use cases", href: "/use-cases/" },
  { key: "compare", label: "Compare", href: "/compare/" },
  { key: "pricing", label: "Pricing", href: "/pricing/" },
  { key: "selfhost", label: "Self host", href: "/self-host/" },
]
