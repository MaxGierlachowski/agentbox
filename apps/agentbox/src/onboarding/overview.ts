import type { SetupArea } from "@workspace/contract"
import type { Services } from "../services"

const HOST_NAME = { gh: "GitHub", glab: "GitLab" } as const

/** What is set up so far, in the order every surface lists it; the names are data, not sentences. */
export async function setupOverview(s: Services): Promise<SetupArea[]> {
  const { completed } = s.onboarding.get()
  const [ai, clis, ssh] = await Promise.all([s.ai.status(), s.clis.status(), s.git.sshStatus()])
  const { installed, connected } = s.toolkit.get()
  const nameOf = (id: string) => s.catalog.item(id)?.name ?? id
  const signedIn = clis.filter((c) => c.authed).map((c) => `${HOST_NAME[c.id]} @${c.user}`)
  if (ssh.registered["bitbucket.org"]) signedIn.push("Bitbucket")
  const code = [...signedIn, ...s.git.listLocal().map((r) => r.fullName)]
  const services = connected.map(nameOf)
  const tools = [...installed.skills, ...installed.clis, ...installed.mcps].map(nameOf)
  const agents = s.profiles
    .list()
    .filter((p) => !p.isDefault)
    .map((p) => p.name)
  const devices = s.devices.list().map((d) => d.name)
  const areas: Omit<SetupArea, "card">[] = [
    { id: "ai", done: ai.hermes.ready, names: ai.hermes.model ? [ai.hermes.model] : [] },
    { id: "repos", done: code.length > 0, names: code },
    { id: "accounts", done: services.length > 0, names: services },
    { id: "toolkit", done: tools.length > 0, names: tools },
    { id: "soul", done: completed.includes("soul"), names: [] },
    { id: "agents", done: agents.length > 0, names: agents },
    { id: "browser", done: completed.includes("browser"), names: [] },
    { id: "devices", done: devices.length > 0, names: devices },
  ]
  return areas.map((a) => ({ ...a, card: !a.done && s.onboarding.offers(a.id) }))
}
