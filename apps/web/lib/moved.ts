/** Where the pages of the old console are now in Agentbox (agentbox-ui). */
const settings = (section: string) => `/hermes/settings?section=${section}`

const PAGES: Record<string, string> = {
  "/agents": settings("agents"),
  "/desktop": settings("browser"),
  "/devices": settings("devices"),
  "/onboarding": settings("overview"),
  "/runs": settings("health"),
  "/settings": settings("overview"),
  "/toolkit": settings("skills"),
}

/** `/onboarding/?step=…` was the form for one part of the setup. */
const STEPS: Record<string, string> = {
  accounts: settings("apps"),
  agents: settings("agents"),
  ai: settings("ai"),
  browser: settings("browser"),
  repos: settings("code"),
  role: settings("bot"),
  soul: settings("bot"),
  toolkit: settings("skills"),
}

/** `/settings/#…` */
const SECTIONS: Record<string, string> = {
  account: settings("about"),
  ai: settings("ai"),
  data: settings("data"),
  doctor: settings("health"),
  template: settings("data"),
}

export function newAddress({ pathname, search, hash }: Location, setupDone: boolean) {
  const page = pathname.replace(/\/+$/, "")
  // Pairing was open before the setup was finished; everything else led back to the setup.
  if (!setupDone && page !== "/devices") return "/hermes/setup"
  const step = page === "/onboarding" && STEPS[new URLSearchParams(search).get("step") ?? ""]
  const section = page === "/settings" && SECTIONS[hash.slice(1)]
  return step || section || PAGES[page] || "/hermes/"
}
