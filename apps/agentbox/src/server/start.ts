import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { allows, PROCEDURE_ACCESS, type WriteRequest } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { SecretStore } from "@workspace/infra/secrets"
import pkg from "../../package.json" with { type: "json" }
import { AiService } from "../ai/service"
import { Auth, randomToken } from "../auth/auth"
import { BrowserService } from "../browser/service"
import { Directory } from "../catalog/directory"
import { CATALOG, CatalogService } from "../catalog/service"
import { SkillRepos } from "../catalog/skill-repos"
import { CloudCallback } from "../cloud/callback"
import { cloudMode } from "../cloud/config"
import { CloudGoogle } from "../cloud/google"
import { cloudLinks } from "../cloud/links"
import { readPurpose, templateLink } from "../cloud/template-link"
import { type Config, paths } from "../config"
import { DeviceService } from "../devices/service"
import { FlowRegistry } from "../flows/flows"
import { writeFileAtomic } from "../fs"
import { CliService } from "../git/clis"
import { GitService } from "../git/git"
import { GuideService } from "../guide/service"
import { describeState } from "../guide/state"
import { HermesFiles } from "../hermes/config"
import { Hermes } from "../hermes/hermes"
import {
  boxWiring,
  giveConnectors,
  namedProfiles,
  profileHome,
  setTimezone,
  shareModel,
  wireProfile,
} from "../hermes/profiles"
import { HermesRestart } from "../hermes/restart"
import {
  createRoutines,
  listWorkflows,
  readRoutines,
  runningRoutines,
  startRoutine,
  stopRoutine,
} from "../hermes/routines"
import { hostApply } from "../host/helper"
import { Kv } from "../kv"
import { log } from "../log"
import { Connectors } from "../mcp/connectors"
import { McpLogins } from "../mcp/logins"
import { WriteGate } from "../mcp/writes"
import { ActivityLog, SYSTEM } from "../members/activity"
import { Gate } from "../members/gate"
import { TeamMail } from "../members/mail"
import { MembersService } from "../members/service"
import { UiServer } from "../members/ui-server"
import { localeOf, OnboardingService } from "../onboarding/service"
import { PaseoConfig } from "../paseo/accounts"
import { AgentLogins } from "../paseo/agent-logins"
import { listWorkingAgents } from "../paseo/agents"
import { AgentHomes } from "../paseo/homes"
import { dialIroh } from "../peers/line"
import { PeerService } from "../peers/service"
import { ProfileService } from "../profiles/service"
import { ProgramFiles } from "../programs/files"
import { ProgramService } from "../programs/service"
import { answers, checkRelay, isConnected } from "../relay/check"
import { RelayService } from "../relay/service"
import { RunService } from "../runs/service"
import type { Services } from "../services"
import { Door } from "../signin/door"
import { SignIn } from "../signin/service"
import { skillStore } from "../skills/repo-links"
import { SkillTableService } from "../skills/table"
import { boxHostname, SoulService, type SoulValues } from "../soul/service"
import { AutoUpdate, boxIsBusy } from "../system/auto-update"
import { downloadStream } from "../system/download"
import { restore } from "../system/restore"
import { SystemService } from "../system/service"
import { ToolkitService } from "../toolkit/service"
import { createApp } from "./app"
import { createRouter } from "./router"

/** How long finished runs and expired sessions, OTPs and login links are kept. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export async function startServer(config: Config, webRoot: string | null) {
  const p = paths(config)
  await mkdir(dirname(p.db), { recursive: true, mode: 0o750 })
  await mkdir(config.runtimeDir, { recursive: true, mode: 0o750 })

  const db = openDb(p.db)
  const kv = new Kv(db)
  const secrets = new SecretStore(p.secrets)
  await secrets.openUnattended()
  const runs = new RunService(db)
  runs.setRedactions(secrets.values())
  secrets.onChange(() => runs.setRedactions(secrets.values()))

  // The CLI authenticates against the local listener with this token (0640, agentbox group).
  const cliToken = randomToken()
  await writeFileAtomic(p.cliToken, cliToken, 0o640)

  const proxySecret = () => {
    try {
      return existsSync(p.proxySecret) ? readFileSync(p.proxySecret, "utf8").trim() || null : null
    } catch {
      return null
    }
  }
  const auth = new Auth(db, config, cliToken)
  // Housekeeping: runs this process can't finish anymore, then old history and expired credentials.
  const interrupted = runs.failInterrupted()
  if (interrupted) log.warn({ interrupted }, "marked runs interrupted by a restart as failed")
  const before = new Date(Date.now() - RETENTION_MS)
  runs.prune(before)
  auth.prune(before)
  const flows = new FlowRegistry()
  const hermes = new Hermes(p.hermesHome)
  const restart = new HermesRestart(kv)
  const paseo = new PaseoConfig(p.paseoHome, p.claudeAccounts)
  const relay = new RelayService({
    ...{ kv, secrets, isConnected, answers },
    managed: cloudMode(config.cloud),
    initial: config.iroh.relayUrl,
    check: checkRelay,
    apply: async (next) => {
      if (config.mode === "production") await hostApply({ action: "relay", relay: next })
    },
  })
  let callback: CloudCallback | null = null
  const devices = new DeviceService(
    db,
    config,
    auth.people,
    () => relay.connection(),
    () => void callback?.syncNow(),
  )
  await devices
    .trustEdge()
    .catch((err) => log.warn({ err: (err as Error).message }, "could not render iroh access"))
  const clis = new CliService({
    flows,
    runs,
    home: config.home,
    // A sign-in also names the commits, finishes the connectors that wait for it and adds the SSH key.
    onSignedIn: async (cli, host) => {
      if (cli === "gh" && host === "github.com") {
        await git.adoptGithubIdentity()
        await suggestName()
      }
      await toolkit?.signedIn(cli)
      if (host === "github.com" || host === "gitlab.com") {
        await git.sshGenerate()
        await git.sshRegister(host)
      }
    },
  })

  const onboarding = new OnboardingService(kv, config.cloud?.template)
  auth.people.ownerName = () => onboarding.get().name ?? ""
  const files = new HermesFiles(p.hermesHome)
  const git = new GitService({
    home: config.home,
    work: p.work,
    runs,
    clis,
    kv,
    onCloned: (name, dir, shared) =>
      (shared
        ? hermes.addToProject(shared.name, dir, shared.main)
        : hermes.addProject(name, dir)
      ).catch((err) =>
        log.warn({ name, err: (err as Error).message.slice(0, 200) }, "project not created"),
      ),
    agents: () => listWorkingAgents(config.home),
    onRemoved: (dir) =>
      hermes
        .removeProject(dir)
        .catch((err) =>
          log.warn({ dir, err: (err as Error).message.slice(0, 200) }, "project not archived"),
        ),
  })
  // Late-bound so the catalog can ask the toolkit what is installed.
  let toolkit: ToolkitService | null = null
  const installed = () => toolkit?.installed() ?? new Set<string>()
  const catalog = new CatalogService(
    kv,
    installed,
    CATALOG,
    () => localeOf(onboarding.get()).language,
  )

  /** The name at GitHub fills the question about the name, until the owner answers it. */
  const suggestName = async () => {
    if (onboarding.get().name || auth.owner()?.name) return
    const id = await git.identity().catch(() => null)
    // Without a name at GitHub the identity carries the login, and nobody is called that.
    if (id?.name && !id.email?.includes(`+${id.name}@`)) onboarding.save({ name: id.name })
  }

  /** The connectors a profile really has, by name. */
  const connectorNames = (home: string) =>
    Object.entries(new HermesFiles(home).mcpServers())
      .filter(([, server]) => server.enabled !== false)
      .map(([id]) => {
        const item = catalog.item(`mcp.${id}`)
        const name = item?.name ?? id
        const waits = item?.auth.type === "oauth" && toolkit?.signedInto(item.id) !== true
        return waits ? `${name} (not signed in yet)` : name
      })

  const soulValues = async (profile: string | null): Promise<SoulValues> => {
    const owner = auth.owner()
    const state = onboarding.get()
    const locale = localeOf(state)
    const accounts = paseo.accounts()
    const cliStatus = await clis.status().catch(() => [])
    const identity = await git.identity().catch(() => null)
    return {
      "agent.name": "Ace",
      "user.name": state.name || owner?.name || "the owner",
      "user.language": locale.language,
      "user.timezone": locale.timezone,
      "user.about": state.about,
      "user.roles": state.roles.join(", "),
      "box.hostname": boxHostname(),
      "paseo.accounts": accounts.map((a) => a.label).join(", "),
      "paseo.default":
        accounts.find((a) => a.id === kv.get<string>("ai.defaultAccount"))?.label ?? "",
      "repos.list": git
        .listLocal()
        .map((r) => r.fullName)
        .join(", "),
      "browser.sites": state.suggestedSites.map(siteHost).join(", "),
      "clis.authed": cliStatus
        .filter((c) => c.authed)
        .map((c) => `${c.id} (${c.user})`)
        .concat(programs.signedIn())
        .join(", "),
      "git.name": identity?.name ?? "",
      "git.email": identity?.email ?? "",
      "mcps.list": connectorNames(profile ? profileHome(p.hermesHome, profile) : p.hermesHome).join(
        ", ",
      ),
      "delivery.home": kv.get<string>("delivery.home") ?? "none yet (connect Slack to get one)",
      "delivery.targets": "local files, this chat",
    }
  }
  // The default profile is the orchestrator; the user's roles shape the other profiles.
  const soul = new SoulService({
    hermesHome: p.hermesHome,
    templates: CATALOG.soul,
    values: soulValues,
    role: () => "orchestrator",
    purpose: config.cloud?.template?.instructions,
  })
  const applyTimezone = async () => {
    const { timezone, finishedAt } = onboarding.get()
    if (!timezone || !hermes.installed()) return
    const changed = await setTimezone(hermes.home, timezone).catch((err) => {
      log.warn({ err: (err as Error).message.slice(0, 200) }, "could not set the timezone")
      return false
    })
    if (changed) restart.needed()
    // The setup restarts Ace for the AI account anyway; what is still due then comes at its end.
    if (finishedAt) void restart.whenIdle()
  }
  const shareAceModel = async (gone?: string) => {
    if (!hermes.installed()) return
    await shareModel(hermes.home, gone).catch((err) =>
      log.warn({ err: (err as Error).message.slice(0, 200) }, "could not share the model"),
    )
  }
  const wire = async (slug: string) => {
    const wiring = boxWiring()
    if (!wiring || !hermes.installed()) return
    const run = (args: string[]) => hermes.run(args, { timeoutMs: 120_000 })
    if (await wireProfile(hermes.home, slug, wiring, run)) restart.needed()
  }
  const profiles = new ProfileService({
    hermes,
    kv,
    soul,
    context: () => {
      const state = onboarding.get()
      return {
        roles: state.roles,
        about: state.about,
        repos: git.listLocal().map((r) => r.fullName),
      }
    },
    wire: async (slug) => {
      await applyTimezone()
      await shareAceModel()
      await giveConnectors(hermes.home, slug)
      await wire(slug)
      // Its own way into the connections of the box, and what the owner allows it.
      await toolkit?.share()
    },
  })
  const guide = new GuideService({
    kv,
    apiKey: () => files.env("API_SERVER_KEY"),
    language: () => localeOf(onboarding.get()).language,
    describe: async () => {
      const state = onboarding.get()
      const have = installed()
      const signedIn = (await clis.status().catch(() => [])).filter((c) => c.authed)
      const waits = (id: string) => {
        const item = catalog.item(id)
        if (!item) return false
        if (item.auth.type === "none") return !have.has(id) && item.env.some((e) => e.required)
        if (item.kind === "cli")
          return !signedIn.some((c) => `cli.${c.id}` === id) && !programs.isSignedIn(id)
        if (item.auth.type === "derived")
          return !signedIn.some((c) => `cli.${c.id}` === item.auth.from)
        if (item.auth.type === "oauth") return !toolkit?.signedInto(id)
        return !have.has(id)
      }
      const { skills, mcps, clis: tools } = state.selection
      return describeState({
        owner: state.name || auth.owner()?.name || "the owner",
        onboarding: state,
        installed: have,
        run: runs.list(50).find((r) => r.id === state.applyRunId) ?? null,
        needsSignIn: [...skills, ...mcps, ...tools]
          .filter(waits)
          .map((id) => ({ id, name: catalog.item(id)?.name ?? id })),
        signedIn: signedIn.map((c) => `${c.id === "gh" ? "GitHub" : "GitLab"} as ${c.user}`),
        repos: git.listLocal().map((r) => r.fullName),
        template: config.cloud?.template?.name ?? null,
      })
    },
    redact: (text) => runs.redactText(text),
  })
  const redact = (value: string) => runs.addRedaction(value)
  const google = new CloudGoogle({
    ...{ kv, boxId: config.cloud?.boxId ?? "" },
    callback: cloudMode(config.cloud) ? config.cloud.callback : null,
  })
  const isGerman = () => localeOf(onboarding.get()).language === "German"
  const uiServer = new UiServer({
    proxySecret,
    notifyToken: () => files.env("AGENTBOX_UI_NOTIFY_TOKEN"),
    notifyUrl: () => files.env("AGENTBOX_UI_NOTIFY_URL"),
  })
  /** The question waits in the app; a notification brings those there who may answer it. */
  const tellAboutWrite = ({ name }: WriteRequest) => {
    const title = isGerman() ? `${name} wartet auf deine Bestätigung` : `${name} waits for your yes`
    const text = isGerman()
      ? "Ein Agent möchte dort etwas ändern oder anlegen. Öffne Agentbox, um es dir anzusehen."
      : "An agent wants to change or create something there. Open Agentbox to look at it."
    const { people } = auth
    const may = people
      .present()
      .filter((row) => !row.suspendedAt)
      .map((row) => people.person(row))
      .filter((who) => allows(who, PROCEDURE_ACCESS["writes/answer"]) && who.projects === null)
    return uiServer.notify({ title, text, group: name, people: may.map((who) => who.id) })
  }
  const writes = new WriteGate({ notify: (request) => void tellAboutWrite(request) })
  const logins = new McpLogins({
    ...{ secrets, flows, redact, google },
    onSignedIn: (name) => void toolkit?.signedInAt(name).catch(() => undefined),
  })
  const agentLogins: AgentLogins = new AgentLogins({
    ...{ flows, home: config.home },
    homes: () => agentHomes.used(),
    onSignedIn: (name) => toolkit?.signedInAt(name),
  })
  const connectors = new Connectors({
    agentState: (name) => agentLogins.state(name),
    ...{ kv, secrets, logins, redact, google, writes, home: config.home, port: config.port },
  })
  await connectors.init()
  const browser = new BrowserService(p.browserLock)
  const skillRepos = new SkillRepos(join(config.dataDir, "cache"))
  const programFiles = new ProgramFiles(config.home)
  const programs = new ProgramService({
    ...{ catalog, installed, flows, clis, kv, secrets, home: config.home, files: programFiles },
    openInBox: (url) => browser.open(url),
    afterChange: () => soul.refreshAll(profiles.slugs()),
  })
  programs.start()
  toolkit = new ToolkitService({
    programs: {
      install: (id, cli, onLine, signal) =>
        programFiles.install(id, cli, onLine, signal, programs.envOf(id)),
      remove: async (id, cli) => {
        await programFiles.remove(id, cli)
        await programs.forget(id)
      },
    },
    catalog,
    connectors,
    logins,
    agentLogins,
    repos: skillRepos,
    assistants: () => profiles.list().filter((a) => !a.isDefault),
    openInBox: (url) => browser.open(url),
    localOrigin: `http://127.0.0.1:${config.port}`,
    files,
    runs,
    kv,
    secrets,
    flows,
    home: config.home,
    hermesSrc: "/opt/agentbox/vendor/hermes-agent/current",
    selection: () => onboarding.get().selection,
    afterChange: async () => {
      await skillTable.publish()
      await agentHomes.sync()
      await soul.refreshAll(profiles.slugs())
    },
    restart,
  })
  const agentHomes = new AgentHomes({
    home: config.home,
    paseo,
    kv,
    servers: () => toolkit?.agentServers() ?? {},
    skills: () => ({
      store: skillStore(config.home),
      names: [
        ...(toolkit?.boxSkills() ?? []),
        ...(skillTable.saved ? [] : (toolkit?.agentSkills() ?? [])),
      ],
    }),
    startHook: () => (skillTable.saved ? "/usr/local/bin/agentbox repo-skills" : null),
    trustFile: paths(config).trustedConnections,
    policy: config.mode === "production" ? () => hostApply({ action: "claude-rules" }) : undefined,
  })
  const directory = new Directory({
    ...{ catalog, kv, repos: skillRepos, toolkit },
    work: () => ({ roles: onboarding.get().roles, repos: git.listLocal() }),
  })
  const skillTable = new SkillTableService({
    ...{ kv, home: config.home, catalog, directory, toolkit },
    repos: () => git.listLocal(),
    arriving: () => [...git.arriving.values()],
  })

  const system = new SystemService(config, new Date())
  const autoUpdate = new AutoUpdate({
    kv,
    onByDefault: cloudMode(config.cloud) && config.cloud.autoUpdate,
    system: {
      update: () => system.update(),
      startUpdate: async (version) => {
        const started = await system.startUpdate(version)
        activity.record(SYSTEM, "system/updateStart", version)
        return started
      },
    },
    timezone: () => localeOf(onboarding.get()).timezone,
    // Somebody at the box's browser counts as work, too.
    busy: async () => existsSync(p.browserLock) || (await boxIsBusy(config)),
    restartOutdated: () => hostApply({ action: "restart-outdated" }),
  })
  const activity = new ActivityLog(db, auth.people)
  const teamMail = new TeamMail({ kv, secrets })
  const links = cloudMode(config.cloud) ? cloudLinks(config.cloud) : null
  const members = new MembersService({
    ...{ db, kv, auth, devices, activity, isGerman, mail: teamMail, lanUrl: config.lanUrl },
    cloud: links && {
      name: boxHostname(),
      access: links.access,
      sync: async () => (await callback?.syncNow()) ?? false,
    },
    live: {
      people: (changed) => uiServer.changed(changed),
      browser: async () => void (await hostApply({ action: "reload", unit: "caddy" })),
    },
    tell: (person, notice) => void uiServer.notify({ ...notice, people: [person] }),
  })
  const gate = new Gate(auth.people, () => uiServer.asking())
  const door = new Door({
    ...{ file: p.door, lanUrl: config.lanUrl, isHosted: cloudMode(config.cloud) },
    hostedAt: () => kv.get<string>("cloud.host"),
    apply: (domain) => hostApply({ action: "door", domain }),
  })
  const signIn = new SignIn({
    ...{ auth, devices, members, activity },
    announce: (person, device) => void uiServer.signedIn(person, device),
  })
  const peers = new PeerService({
    ...{ db, secrets, people: auth.people, devices, activity, isGerman, isConnected },
    ...{ dial: dialIroh, appUrl: config.pwaUrl },
    boxName: () => members.team().name,
    ui: (news) => uiServer.boxes(news),
    tell: (person, notice) => void uiServer.notify({ ...notice, people: [person] }),
  })
  const services: Services = {
    ...{ gate, members, peers, teamMail, activity, door, signIn },
    auth,
    secrets,
    runs,
    flows,
    devices,
    relay,
    clis,
    programs,
    onboarding,
    guide,
    catalog,
    toolkit,
    soul,
    applyTimezone,
    workflows: {
      list: () =>
        listWorkflows(
          hermes.home,
          catalog.workflows(onboarding.get().roles),
          toolkit?.missing ?? (() => []),
        ),
      start: async (workflow) => {
        const { timezone } = localeOf(onboarding.get())
        await startRoutine(hermes, { ...workflow, timezone })
      },
      running: () => runningRoutines(hermes.home),
      stop: (name) => stopRoutine(hermes, name),
    },
    startRoutines: () => createRoutines(hermes, config.cloud?.template?.routines ?? []),
    cloudLinks: links,
    templateUrl: async () => {
      if (!config.cloud || !cloudMode(config.cloud)) return null
      const { roles, firstTask: chosen, firstTaskAlternatives } = onboarding.get()
      // Without a chosen task, the best idea for this work.
      const firstTask = chosen || (firstTaskAlternatives[0] ?? "")
      const instructions = readPurpose((await soul.get()).markdown).slice(0, 2000)
      const assistants = profiles
        .list()
        .filter((p) => !p.isDefault)
        .slice(0, 3)
        .map(({ name, purpose }) => ({ name, purpose }))
      const routines = await readRoutines(hermes.home, localeOf(onboarding.get()).timezone)
      const draft = { roles, instructions, assistants, routines, firstTask }
      return templateLink(config.cloud.controlPlane, draft)
    },
    git,
    profiles,
    system,
    autoUpdate,
    agentHomes,
    ai: new AiService({
      flows,
      paseo,
      hermes,
      secrets,
      runs,
      kv,
      planForAce: !cloudMode(config.cloud)
        ? "settings"
        : config.cloud.planForAce
          ? "shared"
          : "never",
      accountAdded: () => agentHomes.sync(),
      shareLogin: async (dir, wait) => {
        await files.setEnv({ CLAUDE_CONFIG_DIR: dir ?? "" })
        await shareAceModel()
        if (!wait) return restart.now()
        restart.needed()
        void restart.whenIdle()
      },
      shareModel: shareAceModel,
    }),
    browser,
    directory,
    skillTable,
    writes,
  }

  const router = createRouter(services, config)
  const archive = {
    download: (signal: AbortSignal) => downloadStream(config, profiles.list(), signal),
    restore: (stream: ReadableStream, signal: AbortSignal) =>
      restore(config, stream, signal, {
        addAssistants: (list) => profiles.restore(list),
        reload: async () => {
          await soul.refreshAll(profiles.slugs())
          await restart.now()
          await hostApply({ action: "restart", unit: "hermes-ui" })
        },
      }),
  }
  const app = createApp({
    ...{ config, auth, router, devices, gate, activity, members, peers, signIn, door, archive },
    ...{ proxySecret, webRoot },
    tools: { connectors, logins, toolkit },
  })

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: config.port,
    // Large enough for a download that is brought back; every other route sets its own limit.
    maxRequestBodySize: 50 * 1024 ** 3,
    idleTimeout: 0, // long-lived SSE streams
    // The server is the env so rate limiting can read the socket address (hono/bun getConnInfo).
    fetch: (req, server) => app.fetch(req, { server }),
  })
  log.info({ url: server.url.href }, "agentbox API ready")

  // Hosted boxes report their state to the control plane (ADR 0016).
  const cloud = config.cloud
  callback =
    cloudMode(cloud) && cloud.callback
      ? new CloudCallback({
          boxId: cloud.boxId,
          version: pkg.version,
          url: cloud.callback.url,
          token: cloud.callback.token,
          report: async () => ({
            healthy: (await services.system.services()).every((s) => s.healthy),
            onboarding_complete: onboarding.get().finishedAt !== null,
            ai_connected: kv.get<boolean>("ai.hermesReady") === true,
            endpoint_id: (await devices.endpointId()) ?? "",
            edge_trusted: devices.trustsEdge(),
            members: members.cloudIds(),
            // The control plane takes 500 at most.
            devices: devices.access.devices.slice(0, 500),
            pairing_until: devices.access.pairingUntil?.toISOString() ?? null,
          }),
          onGone: (ids) => members.removeCloud(ids),
          onHost: (host) => (host ? kv.set("cloud.host", host) : kv.delete("cloud.host")),
          onPeople: (people, asOf) => members.syncCloud(people, asOf),
          onGoogle: (offered) => google.setOffered(offered),
          onRelay: (next) => relay.setManaged(next),
        })
      : null
  callback?.start()
  void relay.start()
  if (config.boxes) peers.start()
  void uiServer.start(() => members.news())
  autoUpdate.start()
  services.browser.watchTabs()
  // Also brings accounts from before an update up to date.
  const installedTools = toolkit
  void installedTools
    .adoptOldSignIns()
    .then(() => installedTools.adoptOldSkills())
    .then(() => installedTools.refreshOwnSkills(pkg.version))
    .finally(() => installedTools.share())
    .then((updated) => (updated ? soul.refreshAll(profiles.slugs()) : undefined))
    .catch((err) =>
      log.warn({ err: (err as Error).message }, "could not refresh the box skills and facts"),
    )
  // Repairs what older versions left behind, then a restart that was due when this process last stopped.
  const repairProfiles = async () => {
    if (!hermes.installed()) return
    await shareAceModel()
    await profiles.describe()
    for (const slug of namedProfiles(hermes.home)) await wire(slug)
    await soul.refreshAll(profiles.slugs())
  }
  void repairProfiles()
    .catch((err) =>
      log.warn({ err: (err as Error).message.slice(0, 200) }, "could not repair the assistants"),
    )
    .then(applyTimezone)
    .then(() => restart.whenIdle())

  const stop = async () => {
    callback?.stop()
    relay.stop()
    peers.stop()
    autoUpdate.stop()
    uiServer.stop()
    flows.stop()
    programs.stop()
    devices.stop()
    server.stop()
    secrets.seal()
  }
  return { stop, url: server.url.href, services }
}

/** Host name of a suggested site; the assistant may have saved a bare "github.com". */
const siteHost = (site: string) =>
  URL.parse(site.includes("://") ? site : `https://${site}`)?.hostname ?? site

export const cliTokenPath = (config: Config) => join(config.runtimeDir, "cli.token")
