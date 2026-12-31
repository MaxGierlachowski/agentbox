import { implement, ORPCError, withEventMeta } from "@orpc/server"
import type {
  AgentConnections,
  CatalogHit,
  CatalogItem,
  CliStatus,
  Connection,
  Found,
  LoginFlow,
  ProfileDraft,
  Program,
  RunEvent,
  RunSummary,
  Selection,
  Workflow,
} from "@workspace/contract"
import {
  allows,
  contract,
  FIRST_SETUP_AREAS,
  MISSING_RIGHT,
  MISSING_RIGHT_STATUS,
  MISSING_RIGHT_TEXT,
  PROCEDURE_ACCESS,
  type Procedure,
  SIGN_IN_REFUSALS,
  stepsOf,
} from "@workspace/contract"
import { boxesOf } from "./boxes"
import { bundleIds, catalogIn } from "./catalog"
import { COMMUNITY, INSTALLS } from "./community"
import { guideApprove, guideRetry, guideSend, guideView } from "./guide"
import { type MockPerson, membersOf, OWNER_ID, ownerOf } from "./members"
import { boxConnection, checkDoor, enter, makeKey } from "./sign-in"
import { DEFAULT_MODELS, type MockState, type RunEntry } from "./state"

export interface MockContext {
  session: string | null
}

const os = implement(contract).$context<MockContext>()

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const now = () => new Date().toISOString()
const rid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`

const kindKey = { skill: "skills", mcp: "mcps", cli: "clis" } as const

function toSelection(ids: string[]): Selection {
  const sel: Selection = { skills: [], mcps: [], clis: [] }
  for (const id of ids) {
    const kind = id.split(".")[0] as keyof typeof kindKey
    if (kindKey[kind] && !sel[kindKey[kind]].includes(id)) sel[kindKey[kind]].push(id)
  }
  return sel
}

const SSH_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHkx3m0YcN7v1Q8pZb2rT9uWqL4sD6fG0hJ2kL8mN4pQ agentbox@agentbox-demo"

/** Like the server: work that has no use for code repositories. */
const NO_CODE = ["manager", "founder-ops", "support", "designer-marketer", "finance", "personal"]

const selectionIds = (s: Selection) => [...s.skills, ...s.mcps, ...s.clis]

const CONNECTIONS = [
  { name: "Gmail", state: "connected" as const },
  { name: "Notion", state: "connected" as const },
  { name: "Slack", state: "needs-login" as const },
]

const connections = (s: MockState): AgentConnections => ({
  enabled: !s.connectionsOff,
  accounts: s.ai.accounts.map(({ slug }) => ({
    slug,
    connections: s.connectionsOff ? [] : CONNECTIONS,
  })),
  trusted: s.trustedConnections,
})

export function createRouter(getState: () => MockState) {
  const s = () => getState()
  const catalog = () => {
    const own = catalogIn(s().onboarding.language)
    const added = [...COMMUNITY, ...s().ownItems].map((i) => [i.id, i] as const)
    return { ...own, byId: new Map([...own.byId, ...added]) }
  }

  const missingRight = () =>
    new ORPCError(MISSING_RIGHT, { status: MISSING_RIGHT_STATUS, message: MISSING_RIGHT_TEXT })
  const authed = os.middleware(({ context, next, path }) => {
    const id = s().sessions.get(context.session ?? "")
    const who = s().team.people.find((p) => p.id === id)
    if (!who) throw new ORPCError("UNAUTHORIZED", { message: "Sign in first" })
    if (path[0] === "boxes" && !s().boxes) throw new ORPCError("NOT_FOUND")
    if (!allows(membersOf(s(), who).me(), PROCEDURE_ACCESS[path.join("/") as Procedure]))
      throw missingRight()
    return next({ context: { who } })
  })
  const a = os.use(authed)
  /** The writing calls belong to no project, so nobody with chosen projects sees them. */
  const allProjects = (context: { who: MockPerson }) => {
    if (context.who.projects !== null) throw missingRight()
  }
  const members = (context: { who: MockPerson; session: string | null }) =>
    membersOf(s(), context.who, context.session)
  const boxes = (context: { who: MockPerson }) => boxesOf(s(), context.who)
  const devicesOf = (person: string) =>
    s().devices.filter((d) => (d.person?.id ?? OWNER_ID) === person)

  const hit = (id: string, reason: string | null = null): CatalogHit | null => {
    const item = catalog().byId.get(id)
    if (!item) return null
    const installed = selectionIds(s().installed).includes(id)
    return {
      id: item.id,
      kind: item.kind,
      name: item.name,
      summary: item.summary,
      tier: item.tier,
      source: item.source,
      licence: item.licence,
      roles: item.roles,
      needsAuth: item.auth.type !== "none",
      reason,
      installed,
      homepage: item.homepage ?? null,
    }
  }

  /** Hosts with "down" or "refused" in their name behave like it. */
  const tryRelay = (url: string) =>
    url.includes("down") ? "unreachable" : url.includes("refused") ? "refused" : "ok"

  const isCommunity = (item: CatalogItem) => !item.source.includes("curated")
  const acceptOf = (item: CatalogItem) => (isCommunity(item) ? `accept-${item.id}` : null)
  const found = (id: string): Found => {
    const item = catalog().byId.get(id)
    if (!item) throw new ORPCError("NOT_FOUND", { message: `Unknown item ${id}` })
    return {
      ...(hit(id) as CatalogHit),
      trust: item.source.includes("own") ? "own" : isCommunity(item) ? "community" : "verified",
      publisher: isCommunity(item) ? "example" : "Agentbox",
      installs: INSTALLS[id] ?? null,
      blocked: null,
    }
  }
  const runs = ({ install }: CatalogItem) => {
    if ("skill" in install) return install.skill.repo ?? install.skill.path
    if (!("mcp" in install)) return ""
    const { mcp } = install
    return mcp.transport === "http" ? mcp.url : [mcp.command, ...mcp.args].join(" ")
  }
  const everybody = () => [
    { id: "ace" as const, name: "Ace" },
    ...s()
      .profiles.filter((p) => !p.isDefault)
      .map((p) => ({ id: `profile:${p.slug}` as const, name: p.name })),
    { id: "agents" as const, name: "Coding agents" },
  ]
  const connection = (id: string): Connection => {
    const { name, summary, trust, publisher } = found(id)
    const item = catalog().byId.get(id) as CatalogItem
    const signIn = item.auth.type === "oauth"
    const waitsForKey = s().issues.get(id) === "waiting"
    return {
      ...{ id, name, summary, trust, publisher, signIn },
      state: waitsForKey ? "key" : signIn && !s().oauth.has(id) ? "login" : "connected",
      message: null,
      checkedAt: now(),
      targets: s().targets.get(id) ?? everybody().map((t) => t.id),
      tools: ["search", "read", "create"],
      runs: runs(item),
      version: item.pinned_version,
    }
  }
  const localRepos = () =>
    [...s().cloned].map((url) => {
      const m = /^git@([^:]+):(.+)\.git$/.exec(url)
      return {
        host: m?.[1] ?? "",
        fullName: m?.[2] ?? url,
        path: `/home/agentbox/work/${m?.[1]}/${m?.[2]}`,
      }
    })

  // ---- runs --------------------------------------------------------------------------------

  function startRun(
    kind: RunSummary["kind"],
    title: string,
    steps: { provider: string; lines: string[]; fails?: boolean }[],
    onDone?: () => void,
    onStep?: (provider: string) => void,
  ): RunSummary {
    const summary: RunSummary = {
      id: rid("run"),
      kind,
      title,
      status: "running",
      startedAt: now(),
      finishedAt: null,
      actor: "owner",
    }
    const entry: RunEntry = { summary, events: [], cancelled: false }
    s().runs.set(summary.id, entry)
    type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
    const push = (e: DistributiveOmit<RunEvent, "runId" | "seq" | "at">) =>
      entry.events.push({
        ...e,
        runId: summary.id,
        seq: entry.events.length,
        at: now(),
      } as RunEvent)
    void (async () => {
      push({ type: "run.started", kind })
      for (const step of steps) {
        if (entry.cancelled) break
        const started = Date.now()
        push({ type: "provider.started", provider: step.provider })
        for (const line of step.lines) {
          await sleep(s().runLineDelayMs)
          if (entry.cancelled) break
          push({
            type: "provider.log",
            provider: step.provider,
            stream: "stdout",
            data: `${line}\r\n`,
          })
        }
        push({
          type: "provider.finished",
          provider: step.provider,
          outcome: entry.cancelled ? "cancelled" : step.fails ? "failed" : "ok",
          durationMs: Date.now() - started,
        })
        if (!entry.cancelled) onStep?.(step.provider)
        if (!entry.cancelled && !step.fails) {
          push({
            type: "check.result",
            provider: step.provider,
            id: `${step.provider}.ready`,
            status: "ok",
            message: "ready",
          })
        }
      }
      const failed = steps.some((step) => step.fails)
      const status = entry.cancelled ? "cancelled" : failed ? "failed" : "succeeded"
      if (!entry.cancelled) onDone?.()
      summary.status = status
      summary.finishedAt = now()
      push({ type: "run.finished", status })
    })()
    return summary
  }

  // ---- flows -------------------------------------------------------------------------------

  function advanceFlow(flowId: string): LoginFlow {
    const entry = s().flows.get(flowId)
    if (!entry) throw new ORPCError("NOT_FOUND", { message: "Unknown flow" })
    const f = entry.flow
    if (f.state !== "waiting" && f.state !== "starting") return f
    if ((entry.kind === "claude" || entry.kind === "hermes") && !entry.pasted) return f
    entry.pollsLeft -= 1
    if (entry.pollsLeft > 0) return f
    if (entry.kind === "oauth") {
      s().oauth.add(entry.item ?? "")
      Object.assign(f, { state: "done", user: ownerOf(s())?.email ?? "you", message: null })
      return f
    }
    if (entry.kind === "program") {
      s().signedInPrograms.add(entry.item ?? "")
      Object.assign(f, { state: "done", user: "you@example.com", message: null })
      return f
    }
    if (entry.kind === "hermes") {
      s().hermesClaude = true
      s().ai.hermes = {
        source: "claude-account",
        provider: "anthropic",
        model: entry.model ?? DEFAULT_MODELS.anthropic ?? null,
        ready: false,
        message: null,
      }
      Object.assign(f, { state: "done", user: ownerOf(s())?.email ?? "you", message: "Signed in" })
      return f
    }
    if (entry.kind === "claude") {
      const acct = s().ai.accounts.find((x) => x.slug === entry.slug)
      const email = `${entry.slug}@example.org`
      const { source, ready } = s().ai.hermes
      if (
        s().ai.planForAce === "shared" &&
        (source === "none" || (source === "claude-account" && !ready))
      ) {
        // Signing in again repairs a login that stopped working.
        if (source !== "none") s().probeError = null
        s().ai.hermes = {
          source: "claude-account",
          provider: "anthropic",
          model: DEFAULT_MODELS.anthropic ?? null,
          ready: false,
          message: null,
        }
      }
      if (acct) Object.assign(acct, { status: "ready", email, message: null })
      Object.assign(f, { state: "done", user: email, message: "Signed in" })
    } else {
      const cli = s().clis[entry.kind]
      const user = entry.kind === "gh" ? "ada-example" : "ada.example"
      Object.assign(cli, { authed: true, user, host: entry.host ?? cli.host })
      Object.assign(f, { state: "done", user, message: null })
      // Like the server: the box's key goes to the account by itself.
      s().ssh.publicKey ??= SSH_KEY
      s().ssh.registered[entry.kind === "gh" ? "github.com" : "gitlab.com"] = true
      if (entry.kind === "gh")
        s().git ??= { name: "Ada Example", email: "7+ada-example@users.noreply.github.com" }
    }
    return f
  }

  // ---- soul --------------------------------------------------------------------------------

  function soulGenerated() {
    const st = s()
    const accounts = st.ai.accounts.filter((x) => x.status === "ready").map((x) => x.label)
    const authed = Object.values(st.clis)
      .filter((c) => c.authed)
      .map((c) => `${c.id} (@${c.user})`)
    return [
      "<!-- agentbox:generated -->",
      "# This box",
      "- Coding work goes to Paseo agents via the `paseo` MCP (paseo_create_agent with cwd in ~/work/...).",
      "  Their events come back into this session automatically; don't poll in a loop.",
      `- Claude accounts: ${accounts.join(", ") || "none yet"}.`,
      `- Repos: ${[...st.cloned].join(", ") || "none yet"} under /home/agentbox/work/<host>/<owner>/<repo>.`,
      "- Browser: one shared, logged-in Chrome. Attach via CDP http://127.0.0.1:9333 (browser-harness).",
      "  If /var/lib/agentbox/state/browser.lock exists, the human is using it: wait.",
      `- CLIs authenticated: ${authed.join(", ") || "none"}. Git identity: ${st.git ? `${st.git.name} <${st.git.email}>` : "not set"}.`,
      `- MCP servers: ${st.onboarding.selection.mcps.map((m) => m.replace("mcp.", "")).join(", ") || "paseo"}.`,
      "<!-- /agentbox:generated -->",
    ].join("\n")
  }

  function soulUserDefault() {
    const st = s()
    const name = ownerOf(st)?.name ?? "you"
    return [
      "# Who you are",
      `You are Ace, ${name}'s assistant on their personal Agentbox (agentbox-demo).`,
      `You work for ${name} only. Language: ${st.onboarding.language || "English"}. Timezone: ${st.onboarding.timezone || "UTC"}.`,
      "",
      "# How you work",
      "- Be direct. Lead with the outcome. Short answers for short questions.",
      "- Do the work with tools; never invent output. If blocked, say so and propose the next step.",
      "- Ask before anything irreversible or outward-facing (sending mail, posting, merging, deleting, paying).",
      "- Secrets: never print, log or paste credentials.",
      "",
      `# About ${name}`,
      st.onboarding.about || "(Tell Ace about your work here.)",
      `Roles: ${st.onboarding.roles.join(", ") || "not set"}`,
    ].join("\n")
  }

  function soul() {
    const st = s()
    if (!st.soulUser) st.soulUser = soulUserDefault()
    const generated = soulGenerated()
    return { markdown: `${st.soulUser}\n\n${generated}\n`, generated }
  }

  const stripGenerated = (md: string) =>
    md.replace(/<!-- agentbox:generated -->[\s\S]*?<!-- \/agentbox:generated -->\n?/g, "").trimEnd()

  // ---- profiles ----------------------------------------------------------------------------

  function drafts(): ProfileDraft[] {
    const roles = s().onboarding.roles
    const out: ProfileDraft[] = []
    if (roles.includes("developer") || roles.length === 0) {
      out.push({
        slug: "reviewer",
        name: "Reviewer",
        role: "developer",
        purpose: "Reviews open pull requests and flags risky changes before you merge.",
        skills: [],
        mcps: [],
        crons: [],
        soul: "",
      })
    }
    out.push({
      slug: "inbox",
      name: "Inbox assistant",
      role: "manager",
      purpose: "Triages your inbox every morning and drafts replies. Never sends.",
      skills: [],
      mcps: [],
      crons: [],
      soul: "",
    })
    if (roles.includes("devops")) {
      out.push({
        slug: "ops",
        name: "Ops",
        role: "ops",
        purpose: "Watches alerts and proposes a rollback before a fix.",
        skills: [],
        mcps: [],
        crons: [],
        soul: "",
      })
    }
    return out.slice(0, 3)
  }

  const runningInstall = () => {
    const i = s().install
    if (!i || s().runs.get(i.runId)?.summary.status !== "running") return null
    const current = catalog().byId.get(i.ids[i.done] ?? "")?.name ?? null
    return { id: i.runId, done: i.done, total: i.ids.length, current }
  }
  const pendingFlow = (kind: "gh" | "glab") =>
    [...s().flows.values()].find((e) => e.kind === kind && e.flow.state === "waiting")?.flow ?? null
  const openFlow = (id: string) =>
    [...s().flows.values()].find(
      (e) => (e.item === id || `cli.${e.kind}` === id) && e.flow.state === "waiting",
    )?.flow ?? null
  /** The suggestions of the owner's bundles; one that runs keeps its own time. */
  function workflows(): Workflow[] {
    const crons: Workflow[] = catalog()
      .bundles.filter((b) => b.roles.some((r) => s().onboarding.roles.includes(r)))
      .flatMap((b) => b.suggested_crons)
      .map(({ title, prompt, schedule }) => {
        const [minute = "0", hour = "8", , , day] = schedule.split(" ")
        return {
          name: title,
          prompt,
          repeat:
            day === "*"
              ? ("daily" as const)
              : day === "1-5"
                ? ("weekdays" as const)
                : ("weekly" as const),
          ...(/^[02-6]$/.test(day ?? "") && { day: Number(day) }),
          time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
          active: false,
        }
      })
    return crons
      .map((w) => s().routines.get(w.name) ?? w)
      .map((w) => ({ ...w, days: w.repeat === "weekly" ? (w.days ?? [w.day ?? 1]) : [] }))
  }

  const cliFor = (id: "gh" | "glab"): CliStatus => s().clis[id]

  return os.router({
    system: {
      info: a.system.info.handler(() => ({
        version: "0.1.0-mock",
        hostname: "agentbox-demo",
        platform: "linux",
        arch: "x64",
        startedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
        listen: "lan" as const,
        lanUrl: "https://192.168.1.50:8443",
        certFingerprint:
          "3F:A1:7C:22:9B:41:0D:E8:55:AA:13:6F:90:C4:2B:7E:11:D3:88:5C:0F:4A:B9:62:EE:07:31:C8:9D:46:2A:9C",
        pwaUrl: "https://maxgierlachowski.github.io/agentbox-ui",
      })),
      doctor: a.system.doctor.handler(() => ({
        checks: [
          { id: "services", level: "ok" as const, message: "9/9 services healthy" },
          {
            id: "cdp-exposure",
            level: "ok" as const,
            message: "Chrome CDP listens on 127.0.0.1 only",
          },
          {
            id: "disk",
            level: "warn" as const,
            message: "Disk 81% full on /home (12 GB free)",
          },
          {
            id: "service.hermes",
            level: s().ai.hermes.ready ? ("ok" as const) : ("fail" as const),
            message: s().ai.hermes.ready ? "Ace answers" : "Ace has no model yet",
          },
        ],
      })),
      update: a.system.update.handler(() => ({
        current: "0.1.0-mock",
        latest: "0.1.0",
        available: true,
        running: false,
        stage: null,
        busy: false,
        failed: false,
        auto: false,
      })),
      updateAuto: a.system.updateAuto.handler(() => ({ ok: true })),
      cloud: a.system.cloud.handler(() =>
        s().cloudOwner
          ? {
              dashboard: "https://app.example.com/from-box?box=box_1&to=boxes",
              access: "https://app.example.com/from-box?box=box_1&to=access",
              billing: "https://app.example.com/from-box?box=box_1&to=billing",
              account: "https://app.example.com/from-box?box=box_1&to=account",
              newBox: "https://app.example.com/from-box?box=box_1&to=new",
            }
          : null,
      ),
      updateStart: a.system.updateStart.handler(() => ({ ok: true })),
      services: a.system.services.handler(() =>
        [
          ["hermes", "Ace"],
          ["hermes-ui", "Agentbox app"],
          ["paseo", "Coding agents"],
          ["caddy", "Caddy"],
          ["iroh", "iroh gateway"],
          ["browser", "Chrome + KasmVNC"],
        ].map(([id, label]) => ({
          id: id as string,
          unit: `agentbox-${id}.service`,
          label: label as string,
          active: true,
          healthy: id !== "iroh" || s().devices.length > 0 || s().pairing !== null,
          message:
            id === "iroh" && s().devices.length === 0 && !s().pairing
              ? "closed (no devices)"
              : "ok",
        })),
      ),
    },
    auth: {
      me: a.auth.me.handler(({ context }) => {
        const { id, name, email, username, hasPassword } = members(context).me()
        return {
          login: email ?? username ?? id,
          name,
          via: "session" as const,
          person: id,
          hasPassword,
        }
      }),
      changePassword: a.auth.changePassword.handler(({ input, context }) => {
        members(context).setPassword(input.next, input.current)
        return { ok: true }
      }),
    },
    admin: {
      issueOtp: a.admin.issueOtp.handler(() => ({
        otp: "mock-otp-code",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      })),
    },
    onboarding: {
      get: a.onboarding.get.handler(() => s().onboarding),
      save: a.onboarding.save.handler(({ input }) => {
        const st = s()
        const before = st.onboarding
        st.onboarding = { ...before, ...input }
        st.onboarding.later = [...new Set([...before.later, ...(input.later ?? [])])]
        // Like the server: progress only grows.
        st.onboarding.completed = [...new Set([...before.completed, ...(input.completed ?? [])])]
        if (input.about !== undefined || input.roles) st.soulUser = ""
        return st.onboarding
      }),
      overview: a.onboarding.overview.handler(({ input }) => {
        const st = s()
        const { completed, dismissed, later, name, roles } = st.onboarding
        const worksWithCode = !roles.length || roles.some((r) => !NO_CODE.includes(r))
        const routines = [...st.routines.keys()]
        const { gh, glab } = st.clis
        const code = [
          ...(gh.authed ? [`GitHub @${gh.user}`] : []),
          ...(glab.authed ? [`GitLab @${glab.user}`] : []),
          ...(st.ssh.registered["bitbucket.org"] ? ["Bitbucket"] : []),
          ...[...st.cloned].map((url) => url.replace(/^.*:|\.git$/g, "")),
        ]
        const nameOf = (id: string) => catalog().byId.get(id)?.name ?? id
        const services = [...st.oauth].map(nameOf)
        const tools = selectionIds(st.installed).map(nameOf)
        const agents = st.profiles.filter((p) => !p.isDefault).map((p) => p.name)
        const devices = st.devices.map((d) => d.name)
        const { ready, model } = st.ai.hermes
        const areas = [
          { id: "ai" as const, done: ready, names: model ? [model] : [] },
          {
            id: "you" as const,
            done: completed.includes("role"),
            names: name ? [name] : [],
          },
          { id: "repos" as const, done: code.length > 0, names: code },
          { id: "accounts" as const, done: services.length > 0, names: services },
          {
            id: "toolkit" as const,
            done: st.installed.skills.length > 0 || completed.includes("toolkit"),
            names: tools,
          },
          { id: "soul" as const, done: completed.includes("soul"), names: [] },
          { id: "routines" as const, done: routines.length > 0, names: routines },
          { id: "agents" as const, done: agents.length > 0, names: agents },
          { id: "browser" as const, done: completed.includes("browser"), names: [] },
          { id: "devices" as const, done: devices.length > 0, names: devices },
        ]
        const known = areas.filter((x) => input?.all || FIRST_SETUP_AREAS.includes(x.id))
        return known.map((x) => ({
          ...x,
          later: !x.done && later.includes(x.id),
          card:
            !x.done &&
            x.id !== "agents" &&
            (x.id !== "repos" || worksWithCode) &&
            !dismissed.includes(x.id),
        }))
      }),
      dismiss: a.onboarding.dismiss.handler(({ input }) => {
        s().onboarding.dismissed.push(input.id)
        return { ok: true }
      }),
      ideas: a.onboarding.ideas.handler(() => ({ ideas: [] })),
      complete: a.onboarding.complete.handler(() => {
        const st = s()
        st.onboarding.finishedAt = now()
        st.onboarding.applyRunId = null
        if (!st.onboarding.introSeen) return { redirect: "/hermes/onboarding" }
        const task = st.onboarding.firstTask
        return { redirect: task ? `/hermes/?compose=${encodeURIComponent(task)}` : "/hermes/" }
      }),
    },
    guide: {
      get: a.guide.get.handler(() => guideView(s())),
      start: a.guide.start.handler(() => guideView(s())),
      send: a.guide.send.handler(({ input }) => {
        try {
          return guideSend(s(), input.text)
        } catch (err) {
          throw new ORPCError("BAD_REQUEST", { message: (err as Error).message })
        }
      }),
      approve: a.guide.approve.handler(({ input }) => guideApprove(s(), input.id, input.choice)),
      retry: a.guide.retry.handler(() => guideRetry(s())),
    },
    ai: {
      status: a.ai.status.handler(() => s().ai),
      connected: a.ai.connected.handler(() => {
        const connected = s().ai.hermes.source !== "none"
        return { connected, ready: connected }
      }),
      accountLoginStart: a.ai.accountLoginStart.handler(({ input }) => {
        const st = s()
        let slug =
          input.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "account"
        while (st.ai.accounts.some((x) => x.slug === slug)) slug = `${slug}-2`
        st.ai.accounts.push({
          slug,
          label: input.label,
          status: "pending",
          email: null,
          message: "Waiting for the code from the Claude page",
          isDefault: st.ai.accounts.length === 0,
        })
        const flow: LoginFlow = {
          flowId: rid("flow"),
          url: `https://claude.ai/oauth/authorize?code=true&client_id=mock&state=${slug}`,
          code: null,
          needsPaste: true,
          state: "waiting",
          message: null,
          user: null,
        }
        st.flows.set(flow.flowId, { flow, kind: "claude", pollsLeft: 2, pasted: false, slug })
        return flow
      }),
      hermesLoginStart: a.ai.hermesLoginStart.handler(({ input }) => {
        const flow: LoginFlow = {
          flowId: rid("flow"),
          url: "https://claude.ai/oauth/authorize?code=true&client_id=mock-hermes",
          code: null,
          needsPaste: true,
          state: "waiting",
          message: null,
          user: null,
        }
        s().flows.set(flow.flowId, {
          flow,
          kind: "hermes",
          pollsLeft: 2,
          pasted: false,
          model: input.model,
        })
        return flow
      }),
      accountLoginFinish: a.ai.accountLoginFinish.handler(({ input }) => {
        const entry = s().flows.get(input.flowId)
        if (!entry) throw new ORPCError("NOT_FOUND", { message: "Unknown flow" })
        if (input.code.trim() === "wrong-code") {
          Object.assign(entry.flow, {
            state: "error",
            message: "That code didn't work. Codes work once and expire quickly.",
          })
          return entry.flow
        }
        entry.pasted = true
        Object.assign(entry.flow, { state: "starting", message: "Checking the code…" })
        return entry.flow
      }),
      accountRemove: a.ai.accountRemove.handler(({ input }) => {
        const st = s()
        st.ai.accounts = st.ai.accounts.filter((x) => x.slug !== input.slug)
        if (st.ai.accounts.length && !st.ai.accounts.some((x) => x.isDefault)) {
          const first = st.ai.accounts[0]
          if (first) first.isDefault = true
        }
        return { ok: true }
      }),
      accountSetDefault: a.ai.accountSetDefault.handler(({ input }) => {
        for (const x of s().ai.accounts) x.isDefault = x.slug === input.slug
        return { ok: true }
      }),
      connections: a.ai.connections.handler(() => connections(s())),
      setConnections: a.ai.setConnections.handler(({ input }) => {
        s().connectionsOff = !input.enabled
        return connections(s())
      }),
      setConnectionTrust: a.ai.setConnectionTrust.handler(({ input }) => {
        const others = s().trustedConnections.filter((name) => name !== input.name)
        s().trustedConnections = input.trusted ? [...others, input.name] : others
        return connections(s())
      }),
      setApiKey: a.ai.setApiKey.handler(async ({ input }) => {
        await sleep(400)
        if (input.key.includes("invalid"))
          throw new ORPCError("BAD_REQUEST", {
            message: "The provider rejected this key. Check that you copied all of it.",
          })
        s().apiKeyValues.set(input.provider, input.key)
        const k = s().ai.apiKeys.find((x) => x.provider === input.provider)
        if (k) Object.assign(k, { set: true, last4: input.key.slice(-4) })
        const ai = s().ai
        s().probeError = input.key.includes("nocredit")
          ? "This account has no credit left. Add credit with your AI provider, then try again."
          : null
        if (input.use || ai.hermes.source === "none")
          ai.hermes = {
            source: "api-key",
            provider: input.provider,
            model: DEFAULT_MODELS[input.provider] ?? null,
            ready: false,
            message: null,
          }
        return ai
      }),
      removeApiKey: a.ai.removeApiKey.handler(({ input }) => {
        s().apiKeyValues.delete(input.provider)
        const k = s().ai.apiKeys.find((x) => x.provider === input.provider)
        if (k) Object.assign(k, { set: false, last4: null })
        const { hermes } = s().ai
        if (hermes.source === "api-key" && hermes.provider === input.provider)
          Object.assign(hermes, { source: "none", provider: null, model: null, ready: false })
        return { ok: true }
      }),
      setHermesModel: a.ai.setHermesModel.handler(({ input }) => {
        const st = s()
        if (input.source === "claude-account") {
          if (!st.hermesClaude)
            throw new ORPCError("BAD_REQUEST", {
              message: "Sign Ace in with your Claude plan first.",
            })
        } else if (!st.ai.apiKeys.find((k) => k.provider === input.provider)?.set) {
          throw new ORPCError("BAD_REQUEST", {
            message: `Add an API key for ${input.provider} first.`,
          })
        }
        st.ai.hermes = {
          source: input.source,
          provider: input.provider,
          model: input.model,
          ready: false,
          message: null,
        }
        return st.ai
      }),
      probe: a.ai.probe.handler(async () => {
        await sleep(1200)
        const { ai, probeError } = s()
        ai.hermes.ready = ai.hermes.source !== "none" && !probeError
        ai.hermes.message = probeError
        return { ok: ai.hermes.ready, reply: probeError ? null : "READY", message: probeError }
      }),
    },
    flows: {
      get: a.flows.get.handler(({ input }) => advanceFlow(input.flowId)),
      cancel: a.flows.cancel.handler(({ input }) => {
        const entry = s().flows.get(input.flowId)
        if (entry) Object.assign(entry.flow, { state: "cancelled", message: "Cancelled" })
        if (entry?.kind === "claude") {
          s().ai.accounts = s().ai.accounts.filter((x) => x.slug !== entry.slug)
        }
        return { ok: true }
      }),
    },
    catalog: {
      search: a.catalog.search.handler(async ({ input }) => {
        await sleep(120)
        const q = input.q.trim().toLowerCase()
        return catalog()
          .items.filter((i) => !input.kind || i.kind === input.kind)
          .filter(
            (i) =>
              !q ||
              i.name.toLowerCase().includes(q) ||
              i.summary.toLowerCase().includes(q) ||
              i.id.includes(q) ||
              i.tags.some((t) => t.includes(q)),
          )
          .map((i) => ({
            score:
              ({ T0: 4, T1: 3, T2: 2, T3: 1 } as const)[i.tier] *
              (input.roles?.some((r) => i.roles.includes(r)) ? 1.5 : 1) *
              (i.name.toLowerCase().startsWith(q) ? 2 : 1),
            i,
          }))
          .sort((x, y) => y.score - x.score)
          .slice(0, input.limit)
          .map(({ i }) => hit(i.id) as CatalogHit)
      }),
      get: a.catalog.get.handler(({ input }) => {
        const h = hit(input.id)
        if (!h) throw new ORPCError("NOT_FOUND", { message: `Unknown item ${input.id}` })
        return { ...h, detail: catalog().byId.get(input.id) }
      }),
      find: a.catalog.find.handler(async ({ input }) => {
        await sleep(150)
        const q = input.q.trim().toLowerCase()
        const hits = [...catalog().byId.values()]
          .filter((i) => i.kind === input.kind && (q || !isCommunity(i)))
          .filter((i) => `${i.name} ${i.summary}`.toLowerCase().includes(q))
          .sort((x, y) => Number(isCommunity(x)) - Number(isCommunity(y)))
        return { hits: hits.slice(0, 30).map((i) => found(i.id)), offline: q === "offline" }
      }),
      fitting: a.catalog.fitting.handler(() => {
        const { roles } = s().onboarding
        const isDeveloper = !roles.length || roles.includes("developer")
        const names = isDeveloper
          ? ["sentry", "postgres", "figma", "linear"]
          : ["gmail", "google-calendar", "notion"]
        const [repo] = [...s().cloned].map((url) => url.replace(/^.*:|\.git$/g, ""))
        return names
          .map((name) => found(`mcp.${name}`))
          .filter((app) => !app.installed)
          .map((app) => ({ ...app, repo: (app.id === "mcp.sentry" && repo) || null }))
      }),
      look: a.catalog.look.handler(async ({ input }) => {
        await sleep(300)
        const item = catalog().byId.get(input.id)
        const hit = found(input.id)
        if (!item) throw new ORPCError("NOT_FOUND", { message: `Unknown item ${input.id}` })
        const isSkill = item.kind === "skill"
        return {
          ...hit,
          accept: acceptOf(item),
          version: item.pinned_version,
          installedVersion: hit.installed ? item.pinned_version : null,
          targets: s().targets.get(input.id) ?? everybody().map((t) => t.id),
          runs: runs(item),
          keys: item.env.map((e) => ({
            name: e.name,
            about: e.description ?? null,
            secret: e.secret,
            required: e.required,
            helpUrl: e.help_url ?? null,
          })),
          signIn: item.auth.type === "oauth",
          viaCloud: false,
          agentsOnly: input.id === "mcp.figma",
          text: isSkill ? `# ${item.name}\n\n${item.summary}` : null,
          files: isSkill ? ["SKILL.md"] : [],
        }
      }),
      repoSkills: a.catalog.repoSkills.handler(() =>
        COMMUNITY.filter((i) => i.kind === "skill").map((i) => found(i.id)),
      ),
      suggest: a.catalog.suggest.handler(async ({ input }) => {
        await sleep(input.refine ? 900 : 200)
        const { base } = catalog()
        const reasons: Record<string, string> = {}
        const selected = new Set<string>()
        const bundles = [
          ...(base ? [base] : []),
          ...catalog().bundles.filter(
            (b) => b.id !== "base" && b.roles.some((r) => input.roles.includes(r)),
          ),
        ]
        for (const b of bundles) {
          for (const id of bundleIds(b)) {
            const optional = b.opt_in.includes(id)
            if (!optional) {
              selected.add(id)
              reasons[id] = b.id === "base" ? "Part of every box" : `In the ${b.name} bundle`
            } else if (!selected.has(id)) {
              reasons[id] ??= `Optional in the ${b.name} bundle`
            }
          }
        }
        if (
          input.refine &&
          input.about?.toLowerCase().includes("sentry") &&
          catalog().byId.has("mcp.sentry")
        ) {
          selected.add("mcp.sentry")
          reasons["mcp.sentry"] = "You mentioned Sentry"
        }
        const primary = bundles.find((b) => b.id !== "base") ?? base
        const sites = [...new Set(bundles.flatMap((b) => b.suggested_sites.map((x) => x.url)))]
        return {
          selection: toSelection([...selected]),
          reasons,
          firstTask: primary?.first_task ?? "Tell me what you can do on this box.",
          firstTaskAlternatives: primary ? [...primary.first_task_alternatives] : [],
          suggestedSites: sites,
          items: Object.keys(reasons)
            .map((id) => hit(id, reasons[id]))
            .filter((x): x is CatalogHit => !!x),
        }
      }),
    },
    writes: {
      list: a.writes.list.handler(({ context }) => {
        allProjects(context)
        return []
      }),
      answer: a.writes.answer.handler(({ context }) => {
        allProjects(context)
        return { ok: true }
      }),
    },
    skills: {
      table: a.skills.table.handler(() => {
        const suggestions = ["skill.frontend-design", "skill.webapp-testing"]
        const coding = [...suggestions, "skill.systematic-debugging"]
        const ids = [...new Set([...s().installed.skills, ...coding])]
        const kinds = [
          { kind: "web" as const, tech: ["Next.js", "Playwright"], suggested: suggestions },
          {
            kind: "api" as const,
            tech: ["Go", "Docker"],
            suggested: ["skill.systematic-debugging"],
          },
        ]
        const target = (id: string, name: string, about: (typeof kinds)[number] | null) => {
          const suggested = about?.suggested ?? ids.filter((skill) => !coding.includes(skill))
          const chosen = s().skillChoice.get(id)
          return {
            ...{ id, name, suggested, kind: about?.kind ?? null, tech: about?.tech ?? [] },
            reading: false,
            selected: chosen ?? s().installed.skills,
            saved: chosen !== undefined,
          }
        }
        return {
          skills: ids.filter((id) => catalog().byId.has(id)).map(found),
          targets: [
            target("ace", "Ace", null),
            ...localRepos().map((r, i) => target(r.path, r.fullName, kinds[i % 2] ?? null)),
          ],
        }
      }),
      saveTable: a.skills.saveTable.handler(({ input: { targets } }) => {
        for (const [id, skills] of Object.entries(targets)) s().skillChoice.set(id, skills)
        const wanted = Object.values(targets).flat()
        s().installed.skills = [...new Set([...s().installed.skills, ...wanted])]
        return { run: null }
      }),
    },
    toolkit: {
      connections: a.toolkit.connections.handler(() => {
        const waiting = [...s().issues].filter(([, state]) => state === "waiting").map(([id]) => id)
        return [...s().installed.mcps, ...waiting.filter((id) => id.startsWith("mcp."))]
          .filter((id) => id !== "mcp.paseo")
          .map(connection)
      }),
      check: a.toolkit.check.handler(async ({ input }) => {
        await sleep(400)
        return connection(input.id)
      }),
      signOut: a.toolkit.signOut.handler(({ input }) => ({ ok: s().oauth.delete(input.id) })),
      targets: a.toolkit.targets.handler(everybody),
      setTargets: a.toolkit.setTargets.handler(({ input }) => {
        s().targets.set(input.id, input.targets)
        return { ok: true }
      }),
      addServer: a.toolkit.addServer.handler(({ input }) => {
        const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
        const id = `mcp.own-${slug}`
        const item = { ...COMMUNITY[0], id, name: input.name, source: ["own"] } as CatalogItem
        s().ownItems.push({ ...item, install: { mcp: input.server } })
        if (input.targets) s().targets.set(id, input.targets)
        const lines = [`added ${input.name}`]
        const run = startRun("apply", `Add ${input.name}`, [{ provider: id, lines }], () => {
          s().installed.mcps.push(id)
        })
        return { id, run }
      }),
      get: a.toolkit.get.handler(() => ({
        selection: s().onboarding.selection,
        installed: s().installed,
        connected: [...s().oauth],
        issues: [...s().issues].map(([id, state]) => {
          const name = catalog().byId.get(id)?.name ?? id
          const message = state === "waiting" ? "needs a key" : "could not be installed"
          return { id, name, state, message: `${name} ${message}.` }
        }),
        run: runningInstall(),
      })),
      apply: a.toolkit.apply.handler(({ input }) => {
        for (const id of input.add ?? []) {
          const item = catalog().byId.get(id)
          const accept = item && acceptOf(item)
          if (accept && input.accept?.[id] !== accept)
            throw new ORPCError("BAD_REQUEST", { message: `Look at ${item.name} and confirm it.` })
        }
        for (const [id, targets] of Object.entries(input.targets ?? {}))
          s().targets.set(id, targets)
        const active = runningInstall() && s().install
        const wanted = input.add ?? selectionIds(s().onboarding.selection)
        const add = wanted.filter((id) => !selectionIds(s().installed).includes(id))
        // Like the real server: what the running install covers returns that run.
        if (active && add.every((id) => active.ids.includes(id))) {
          active.remove.push(...input.remove)
          return s().runs.get(active.runId)?.summary as RunSummary
        }
        for (const id of add) s().issues.delete(id)
        for (const [id, values] of Object.entries(input.env ?? {})) {
          s().envSet.set(id, Object.keys(values))
        }
        const steps = [
          ...add.map((id) => ({
            provider: id,
            fails: s().failItems.includes(id),
            lines: id.startsWith("cli.")
              ? [`apt-get install -y ${id.slice(4)}`, "Unpacking…", "Setting up…", "done"]
              : id.startsWith("mcp.")
                ? [
                    `hermes mcp add ${id.slice(4)}`,
                    ...(input.env?.[id]
                      ? [`env: ${Object.keys(input.env[id] ?? {}).join(", ")} (stored encrypted)`]
                      : []),
                    "registered with Hermes",
                    "connected",
                  ]
                : [
                    `fetch ${id.slice(6)} @ pinned sha`,
                    `copied to ~/.hermes/skills/${id.slice(6)}`,
                  ],
          })),
          ...input.remove.map((id) => ({ provider: id, lines: [`removing ${id}`, "removed"] })),
        ]
        if (steps.length === 0) steps.push({ provider: "assistant", lines: ["nothing to change"] })
        if (add.length > 0 && !add.every((x) => x.startsWith("cli."))) {
          steps.push({
            provider: "assistant",
            lines: ["writing config.yaml", "graceful restart", "healthy"],
          })
        }
        const title = `Install ${add.length} · remove ${input.remove.length}`
        const markInstalled = (id: string) => {
          const st = s()
          if (!add.includes(id)) return
          if (st.install) st.install.done += 1
          if (st.failItems.includes(id)) return void st.issues.set(id, "failed")
          const needsKey = catalog()
            .byId.get(id)
            ?.env.some((v) => v.required !== false)
          if (needsKey && !st.envSet.has(id)) return void st.issues.set(id, "waiting")
          st.installed = toSelection([...new Set([...selectionIds(st.installed), id])])
          if (id === "cli.gh" || id === "cli.glab") {
            const cli = cliFor(id.slice(4) as "gh" | "glab")
            cli.installed = true
            cli.version = id === "cli.gh" ? "2.105.0" : "1.131.0"
          }
        }
        const finish = () => {
          const st = s()
          st.installed = toSelection(
            selectionIds(st.installed).filter((id) => !st.install?.remove.includes(id)),
          )
        }
        const run = startRun("apply", title, steps, finish, markInstalled)
        s().install = { runId: run.id, ids: add, done: 0, remove: [...input.remove] }
        return run
      }),
      connect: a.toolkit.connect.handler(({ input }) => {
        const item = catalog().byId.get(input.id)
        if (!item) throw new ORPCError("NOT_FOUND", { message: `Unknown item ${input.id}` })
        if (item.auth.type !== "oauth")
          throw new ORPCError("BAD_REQUEST", { message: `${item.name} does not use OAuth` })
        const flow: LoginFlow = {
          flowId: rid("flow"),
          url: `https://auth.example.org/authorize?client=${encodeURIComponent(item.id)}`,
          code: null,
          needsPaste: false,
          state: "waiting",
          message: "Finish signing in in the box browser",
          user: null,
        }
        s().flows.set(flow.flowId, {
          flow,
          kind: "oauth",
          pollsLeft: 3,
          pasted: true,
          item: item.id,
        })
        return flow
      }),
    },
    soul: {
      get: a.soul.get.handler(() => soul()),
      save: a.soul.save.handler(({ input }) => {
        s().soulUser = stripGenerated(input.markdown)
        return soul()
      }),
      regenerate: a.soul.regenerate.handler(async () => {
        await sleep(150)
        s().soulUser = soulUserDefault()
        return soul()
      }),
      rules: a.soul.rules.handler(() => ({ rules: s().rules })),
      saveRules: a.soul.saveRules.handler(({ input }) => {
        s().rules = input.rules
        s().onboarding.completed = [...new Set([...s().onboarding.completed, "soul" as const])]
        return input
      }),
      templateUrl: a.soul.templateUrl.handler(() =>
        s().cloudOwner ? "https://app.example.com/templates#draft=e30" : null,
      ),
    },
    clis: {
      status: a.clis.status.handler(() =>
        (["gh", "glab"] as const).map((id) => ({ ...s().clis[id], flow: pendingFlow(id) })),
      ),
      authStart: a.clis.authStart.handler(({ input }) => {
        const cli = cliFor(input.cli)
        if (!cli.installed)
          throw new ORPCError("CONFLICT", { message: `${input.cli} is still being installed` })
        const open = pendingFlow(input.cli)
        if (open) return open
        const flow: LoginFlow = {
          flowId: rid("flow"),
          url:
            input.cli === "gh"
              ? "https://github.com/login/device"
              : `https://${input.host ?? "gitlab.com"}/oauth/device`,
          code: input.cli === "gh" ? "7C2F-9B41" : "QX7K-M2PD",
          needsPaste: false,
          state: "waiting",
          message: null,
          user: null,
        }
        s().flows.set(flow.flowId, {
          flow,
          kind: input.cli,
          pollsLeft: 3,
          pasted: true,
          host: input.host,
        })
        return flow
      }),
      setToken: a.clis.setToken.handler(({ input }) => {
        const cli = cliFor(input.cli)
        Object.assign(cli, { authed: true, user: "token-user", host: input.host })
        return cli
      }),
      signOut: a.clis.signOut.handler(({ input }) => {
        Object.assign(cliFor(input.cli), { authed: false, user: null })
        s().ssh.registered[input.cli === "gh" ? "github.com" : "gitlab.com"] = false
        return { ok: true }
      }),
    },
    programs: {
      list: a.programs.list.handler(() =>
        s().installed.clis.flatMap((id): Program[] => {
          const item = catalog().byId.get(id)
          if (!item) return []
          const git = id === "cli.gh" ? s().clis.gh : id === "cli.glab" ? s().clis.glab : null
          const isIn = git ? git.authed : s().signedInPrograms.has(id)
          return [
            {
              ...{ id, name: item.name, summary: item.summary, trust: "verified" },
              ...{ version: item.pinned_version, newVersion: null, setup: null },
              source: "cli" in item.install && "npm" in item.install.cli ? "npm" : "host",
              command:
                "cli" in item.install && "bin" in item.install.cli ? item.install.cli.bin : null,
              flow: openFlow(id),
              signIn:
                git || item.sign_in
                  ? {
                      ...{ state: isIn ? "in" : "out", account: isIn ? "you@example.com" : null },
                      ...{ startsHere: !!git, canSignOut: !git, command: null },
                    }
                  : null,
            },
          ]
        }),
      ),
      look: a.programs.look.handler(() => {
        throw new ORPCError("BAD_REQUEST", {
          message: "There is no program with this name at npm.",
        })
      }),
      configure: a.programs.configure.handler(() => {
        throw new ORPCError("BAD_REQUEST", { message: "Agentbox sets this program up itself." })
      }),
      screen: a.programs.screen.handler(({ input }) => ({
        ...{ flowId: input.flowId, state: "waiting" as const, lines: ["Continue? "] },
        cursor: { row: 0, col: 10 },
      })),
      type: a.programs.type.handler(({ input }) => ({
        ...{ flowId: input.flowId, state: "starting" as const, lines: ["Continue? ", ""] },
        cursor: { row: 1, col: 0 },
      })),
      signIn: a.programs.signIn.handler(({ input }) => {
        const flow: LoginFlow = {
          ...{ flowId: rid("flow"), url: "https://example.com/activate", code: "ABCD-1234" },
          ...{ needsPaste: false, question: null, inBox: false },
          ...{ state: "waiting", message: null, user: null },
        }
        s().flows.set(flow.flowId, {
          flow,
          kind: "program",
          item: input.id,
          pollsLeft: 3,
          pasted: true,
        })
        return flow
      }),
      answer: a.programs.answer.handler(({ input }) => advanceFlow(input.flowId)),
      signOut: a.programs.signOut.handler(({ input }) => ({
        ok: s().signedInPrograms.delete(input.id),
      })),
    },
    git: {
      identity: a.git.identity.handler(() => s().git),
      setIdentity: a.git.setIdentity.handler(({ input }) => {
        s().git = input
        return input
      }),
    },
    ssh: {
      status: a.ssh.status.handler(() => s().ssh as never),
      generate: a.ssh.generate.handler(async () => {
        await sleep(300)
        s().ssh.publicKey = SSH_KEY
        s().ssh.fingerprint = "SHA256:q2Vf8mB1xZ0yK7rT3uW9pL5sD4fG6hJ8kN2mA1cE7bQ"
        return s().ssh as never
      }),
      replace: a.ssh.replace.handler(async ({ input }) => {
        await sleep(300)
        const { ssh, clis } = s()
        if (!ssh.fingerprint)
          throw new ORPCError("BAD_REQUEST", { message: "Generate a key first" })
        const automatic = [
          ...(ssh.registered["github.com"] && clis.gh.authed ? (["github.com"] as const) : []),
          ...(ssh.registered["gitlab.com"] && clis.glab.authed ? (["gitlab.com"] as const) : []),
        ]
        const manual = ssh.registered["bitbucket.org"] ? (["bitbucket.org"] as const) : []
        const done = input.confirm === ssh.fingerprint
        if (done) {
          const id = crypto.randomUUID().replaceAll("-", "")
          ssh.publicKey = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${id} agentbox@agentbox-demo`
          ssh.fingerprint = `SHA256:${id}`
          ssh.registered["bitbucket.org"] = false
        }
        return {
          done,
          confirm: done ? null : ssh.fingerprint,
          automatic,
          manual: [...manual],
          leftover: [...manual],
          ssh: ssh as never,
        }
      }),
      register: a.ssh.register.handler(async ({ input }) => {
        await sleep(300)
        const cli = input.host === "github.com" ? s().clis.gh : s().clis.glab
        if (!cli.authed)
          throw new ORPCError("CONFLICT", {
            message: `Sign in with ${cli.id} first (step "Apps and services")`,
          })
        s().ssh.registered[input.host] = true
        return s().ssh as never
      }),
      check: a.ssh.check.handler(async ({ input }) => {
        await sleep(300)
        s().ssh.registered[input.host] = true
        return { ...s().ssh, reachable: true } as never
      }),
    },
    repos: {
      list: a.repos.list.handler(async ({ input }) => {
        await sleep(200)
        const cli = input.host === "github.com" ? s().clis.gh : s().clis.glab
        if (!cli.authed) return []
        const owner = cli.user ?? "me"
        const names: [string, string | null, number, boolean][] = [
          ["agentbox", "Declarative agent workspaces on a single VM", 1, false],
          ["agentbox-ui", "Board, inbox and chat for Hermes Agent", 2, false],
          ["dotfiles", "My shell and editor setup", 5, true],
          ["paseo-mcp", "MCP server for Paseo", 9, false],
          ["blog", "Personal site", 30, false],
          ["advent-of-code", null, 300, false],
        ]
        return names.map(([name, description, days, priv]) => {
          const fullName = `${owner}/${name}`
          const sshUrl = `git@${input.host}:${fullName}.git`
          return {
            host: input.host,
            fullName,
            sshUrl,
            description,
            pushedAt: new Date(Date.now() - days * 86400_000).toISOString(),
            private: priv,
            cloned: s().cloned.has(sshUrl),
          }
        })
      }),
      local: a.repos.local.handler(localRepos),
      clone: a.repos.clone.handler(({ input }) =>
        startRun(
          "apply",
          `Clone ${input.repos.length} repo${input.repos.length === 1 ? "" : "s"}`,
          input.repos.map((url) => ({
            provider: url.replace(/^git@[^:]+:/, "").replace(/\.git$/, ""),
            lines: [
              `git clone ${url}`,
              "Receiving objects: 100% (2048/2048), done.",
              "Resolving deltas: 100% (1024/1024), done.",
            ],
          })),
          () => {
            for (const url of input.repos) s().cloned.add(url)
          },
        ),
      ),
      // The dotfiles have work that is only on the box, every other project is pushed.
      remove: a.repos.remove.handler(async ({ input }) => {
        await sleep(300)
        const url = [...s().cloned].find(
          (u) =>
            input.path ===
            `/home/agentbox/work/${u.replace(/^git@|\.git$/g, "").replace(":", "/")}`,
        )
        if (!url) throw new ORPCError("BAD_REQUEST", { message: "No such project here." })
        const own = input.path.endsWith("/dotfiles")
        const confirm = `state-of-${input.path}`
        const done = input.confirm === confirm
        if (done) s().cloned.delete(url)
        return {
          done,
          confirm: done ? null : confirm,
          changedFiles: own ? 3 : 0,
          unpushedCommits: own ? 2 : 0,
          stashes: own ? 1 : 0,
          ignored: own ? [".env"] : [],
          worktrees: [],
          agents: own ? ["Tidy the shell setup"] : [],
        }
      }),
    },
    profiles: {
      list: a.profiles.list.handler(() => s().profiles),
      draft: a.profiles.draft.handler(async () => {
        await sleep(700)
        return {
          profiles: drafts(),
          source: s().ai.hermes.ready ? ("ai" as const) : ("template" as const),
        }
      }),
      create: a.profiles.create.handler(({ input }) => {
        if (s().profiles.some((p) => p.slug === input.slug))
          throw new ORPCError("CONFLICT", { message: `An agent called "${input.slug}" exists` })
        const p = {
          slug: input.slug,
          name: input.name,
          role: input.role,
          purpose: input.purpose,
          isDefault: false,
        }
        s().profiles.push(p)
        return p
      }),
      remove: a.profiles.remove.handler(({ input }) => {
        s().profiles = s().profiles.filter((p) => p.slug !== input.slug || p.isDefault)
        return { ok: true }
      }),
    },
    browser: {
      status: a.browser.status.handler(() => ({
        running: true,
        cdp: true,
        locked: s().browserLocked,
        path: "/browser/",
      })),
      setLock: a.browser.setLock.handler(({ input }) => {
        s().browserLocked = input.locked
        return { running: true, cdp: true, locked: input.locked, path: "/browser/" }
      }),
      open: a.browser.open.handler(() => ({ ok: true })),
    },
    workflows: {
      list: a.workflows.list.handler(() => workflows()),
      start: a.workflows.start.handler(({ input }) => {
        s().routines.set(input.name, { ...input, active: true })
        return { ok: true }
      }),
      stop: a.workflows.stop.handler(({ input }) => {
        s().routines.delete(input.name)
        return { ok: true }
      }),
    },
    relay: {
      get: a.relay.get.handler(() => ({
        relay: s().relay,
        source: s().relay ? ("own" as const) : ("public" as const),
      })),
      settings: a.relay.settings.handler(() => ({
        managed: false,
        url: s().relay?.url ?? null,
        hasToken: s().relay?.token !== undefined,
        state: "connected" as const,
      })),
      check: a.relay.check.handler(({ input }) => ({ result: tryRelay(input.url) })),
      save: a.relay.save.handler(({ input }) => {
        const result = input.relay ? tryRelay(input.relay.url) : "ok"
        if (result === "ok") s().relay = input.relay
        return { result }
      }),
    },
    devices: {
      list: a.devices.list.handler(({ input, context }) => {
        const of = input?.person ?? context.who.id
        // Only who manages the team sees the devices of others.
        return of === context.who.id ? devicesOf(of) : members(context).devicesOf(of)
      }),
      pairStart: a.devices.pairStart.handler(({ context }) => {
        const { endpointId } = boxConnection(s())
        const code = Array.from(
          { length: 8 },
          () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 31)],
        ).join("")
        const pwa = "https://maxgierlachowski.github.io/agentbox-ui"
        s().pairing = {
          endpointId,
          code,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          pwaLink: `${pwa}/#iroh=${endpointId}&pair=${code}&base=/hermes`,
          connectCommand: `agentbox connect ${endpointId} --code ${code}`,
          person: { id: context.who.id, name: context.who.name },
        }
        return s().pairing as never
      }),
      rename: a.devices.rename.handler(({ input, context }) => {
        const device = devicesOf(context.who.id).find((d) => d.id === input.id)
        if (device) device.name = input.name
        return { ok: Boolean(device) }
      }),
      revoke: a.devices.revoke.handler(({ input, context }) => {
        const device = s().devices.find((d) => d.id === input.id)
        const of = device?.person?.id ?? OWNER_ID
        // Throws for somebody they may not manage.
        if (of !== context.who.id) members(context).devicesOf(of)
        s().devices = s().devices.filter((d) => d !== device)
        return { ok: true }
      }),
      add: a.devices.add.handler(({ input, context }) => {
        const answer = enter(s(), context.who, input)
        if ("box" in answer) return answer
        const status = SIGN_IN_REFUSALS[answer.reason]
        throw new ORPCError(answer.reason, { status, message: answer.error })
      }),
      confirm: a.devices.confirm.handler(({ context }) => {
        const id = s().sessionDevices.get(context.session ?? "")
        const device = s().devices.find((d) => d.id === id)
        if (!device) throw new ORPCError("BAD_REQUEST", { message: "This is no paired device." })
        const { id: person, name } = context.who
        Object.assign(device, { confirmed: true, person: { id: person, name } })
        return { ok: true }
      }),
    },
    signin: {
      door: a.signin.door.handler(() => s().signIn.door),
      saveDoor: a.signin.saveDoor.handler(({ input }) =>
        Object.assign(s().signIn.door, { domain: input.domain }),
      ),
      checkDoor: a.signin.checkDoor.handler(() => checkDoor(s())),
      makeKey: a.signin.makeKey.handler(() => makeKey(s())),
      removeKey: a.signin.removeKey.handler(() => Object.assign(s().signIn.door, { key: null })),
    },
    boxes: {
      list: a.boxes.list.handler(({ context }) => boxes(context).list()),
      invite: a.boxes.invite.handler(({ context }) => boxes(context).invite()),
      inviteRevoke: a.boxes.inviteRevoke.handler(({ input, context }) => {
        boxes(context).revoke(input.id)
        return { ok: true }
      }),
      inviteRestore: a.boxes.inviteRestore.handler(({ input, context }) =>
        boxes(context).restore(input.id),
      ),
      look: a.boxes.look.handler(({ input, context }) => boxes(context).look(input.link)),
      accept: a.boxes.accept.handler(({ input, context }) => boxes(context).accept(input)),
      confirm: a.boxes.confirm.handler(({ input, context }) => boxes(context).confirm(input.id)),
      reject: a.boxes.reject.handler(({ input, context }) => {
        boxes(context).reject(input.id)
        return { ok: true }
      }),
      update: a.boxes.update.handler(({ input, context }) => boxes(context).update(input)),
      end: a.boxes.end.handler(({ input, context }) => boxes(context).end(input.id)),
    },
    members: {
      me: a.members.me.handler(({ context }) => members(context).me()),
      updateMe: a.members.updateMe.handler(({ input, context }) => {
        members(context).updateMe(input)
        return members(context).me()
      }),
      setPassword: a.members.setPassword.handler(({ input, context }) => {
        members(context).setPassword(input.next, input.current, input.signOutDevices)
        return members(context).me()
      }),
      directory: a.members.directory.handler(({ context }) => members(context).directory()),
      list: a.members.list.handler(({ context }) => members(context).list()),
      sync: a.members.sync.handler(({ context }) => members(context).list()),
      update: a.members.update.handler(({ input, context }) => members(context).update(input)),
      suspend: a.members.suspend.handler(({ input, context }) =>
        members(context).suspend(input.id, input.suspended),
      ),
      remove: a.members.remove.handler(({ input, context }) => {
        members(context).remove(input.id)
        return { ok: true }
      }),
      resetLink: a.members.resetLink.handler(({ input, context }) =>
        members(context).resetLink(input.id),
      ),
      transfer: a.members.transfer.handler(({ input, context }) => {
        members(context).transfer(input.id)
        return { ok: true }
      }),
      invites: a.members.invites.handler(({ context }) => members(context).invites()),
      invite: a.members.invite.handler(({ input, context }) => members(context).invite(input)),
      inviteSend: a.members.inviteSend.handler(({ input, context }) => {
        members(context).inviteSend(input.id, input.link)
        return { ok: true }
      }),
      inviteRenew: a.members.inviteRenew.handler(({ input, context }) =>
        members(context).inviteRenew(input.id),
      ),
      inviteRevoke: a.members.inviteRevoke.handler(({ input, context }) => {
        members(context).inviteRevoke(input.id)
        return { ok: true }
      }),
      roles: a.members.roles.handler(({ context }) => members(context).roles()),
      saveRole: a.members.saveRole.handler(({ input, context }) =>
        members(context).saveRole(input),
      ),
      removeRole: a.members.removeRole.handler(({ input, context }) => {
        members(context).removeRole(input.id, input.instead)
        return { ok: true }
      }),
      team: a.members.team.handler(({ context }) => members(context).team()),
      saveTeam: a.members.saveTeam.handler(({ input, context }) =>
        members(context).saveTeam(input.name),
      ),
      activity: a.members.activity.handler(({ input, context }) =>
        members(context).activity(input),
      ),
      mail: a.members.mail.handler(({ context }) => members(context).mail()),
      saveMail: a.members.saveMail.handler(({ input, context }) =>
        members(context).saveMail(input.server),
      ),
      testMail: a.members.testMail.handler(({ context }) => {
        members(context).testMail()
        return { ok: true }
      }),
    },
    runs: {
      list: a.runs.list.handler(({ input }) =>
        [...s().runs.values()]
          .map((r) => r.summary)
          .reverse()
          .slice(0, input.limit),
      ),
      get: a.runs.get.handler(({ input }) => {
        const r = s().runs.get(input.id)
        if (!r) throw new ORPCError("NOT_FOUND", { message: "Unknown run" })
        return { ...r.summary, steps: stepsOf(r.events) }
      }),
      cancel: a.runs.cancel.handler(({ input }) => {
        const r = s().runs.get(input.id)
        if (r && r.summary.status === "running") r.cancelled = true
        return { ok: true }
      }),
      events: a.runs.events.handler(async function* ({ input, lastEventId, signal }) {
        const r = s().runs.get(input.id)
        if (!r) throw new ORPCError("NOT_FOUND", { message: "Unknown run" })
        let next = lastEventId === undefined ? 0 : Number(lastEventId) + 1
        while (!signal?.aborted) {
          while (next < r.events.length) {
            const event = r.events[next] as RunEvent
            next++
            yield withEventMeta(event, { id: String(event.seq) })
            if (event.type === "run.finished") return
          }
          await sleep(80)
        }
      }),
    },
  })
}
