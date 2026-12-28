import { FIRST_SETUP_AREAS, type SetupArea } from "@workspace/contract"
import type { Services } from "../services"

const HOST_NAME = { gh: "GitHub", glab: "GitLab" } as const

/** What is set up so far, in the order every surface lists it; the names are data, not sentences. */
export async function setupOverview(s: Services, all = false): Promise<SetupArea[]> {
  const { completed, later, name } = s.onboarding.get()
  const [ai, clis, ssh, routines] = await Promise.all([
    s.ai.status(),
    s.clis.status(),
    s.git.sshStatus(),
    s.workflows.running(),
  ])
  const { installed, connected } = s.toolkit.get()
  const nameOf = (id: string) => s.catalog.item(id)?.name ?? id
  const signedIn = clis.filter((c) => c.authed).map((c) => `${HOST_NAME[c.id]} @${c.user}`)
  if (ssh.registered["bitbucket.org"]) signedIn.push("Bitbucket")
  const code = [...signedIn, ...s.git.listLocal().map((r) => r.fullName)]
  // Also those with a key and the owner's own, once they answered. What needs no access is no account,
  // and GitHub comes with the sign in for the code.
  const answering = s.toolkit
    .connections()
    .filter((c) => c.state === "connected")
    .map((c) => s.catalog.item(c.id))
    .filter(
      (item) =>
        item && (!["none", "derived"].includes(item.auth.type) || item.source.includes("own")),
    )
    .map((item) => item?.id ?? "")
  const services = [...new Set([...connected, ...answering])].map(nameOf)
  const tools = [...installed.skills, ...installed.clis, ...installed.mcps].map(nameOf)
  const agents = s.profiles
    .list()
    .filter((p) => !p.isDefault)
    .map((p) => p.name)
  const devices = s.devices.list().map((d) => d.name)
  const areas: Omit<SetupArea, "card" | "later">[] = [
    { id: "ai", done: ai.hermes.ready, names: ai.hermes.model ? [ai.hermes.model] : [] },
    { id: "you", done: completed.includes("role"), names: name ? [name] : [] },
    { id: "repos", done: code.length > 0, names: code },
    { id: "accounts", done: services.length > 0, names: services },
    {
      id: "toolkit",
      // Every box comes with some tools, and connecting a service adds one: only skills count.
      done: installed.skills.length > 0 || completed.includes("toolkit"),
      names: tools,
    },
    { id: "soul", done: completed.includes("soul"), names: [] },
    { id: "routines", done: routines.length > 0, names: routines },
    { id: "agents", done: agents.length > 0, names: agents },
    { id: "browser", done: completed.includes("browser"), names: [] },
    { id: "devices", done: devices.length > 0, names: devices },
  ]
  return areas
    .filter((a) => all || FIRST_SETUP_AREAS.includes(a.id))
    .map((a) => ({
      ...a,
      later: !a.done && later.includes(a.id),
      card: !a.done && s.onboarding.offers(a.id),
    }))
}
