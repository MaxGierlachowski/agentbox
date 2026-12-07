import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { openDb } from "@workspace/infra/db"
import { SecretStore } from "@workspace/infra/secrets"
import pkg from "../../package.json" with { type: "json" }
import { agentFs, runAgentsAs } from "../agent"
import { AiService } from "../ai/service"
import { Auth, randomToken } from "../auth/auth"
import { BrowserService } from "../browser/service"
import { CATALOG, CatalogService } from "../catalog/service"
import { CALLBACK_TOKEN_REF, cloudClaim } from "../cloud/claim"
import { Reporter } from "../cloud/reporter"
import { type Config, paths } from "../config"
import { DeviceService } from "../devices/service"
import { FlowRegistry } from "../flows/flows"
import { writeFileAtomic } from "../fs"
import { CliService } from "../git/clis"
import { GitService } from "../git/git"
import { GuideService } from "../guide/service"
import { HermesFiles } from "../hermes/config"
import { Hermes } from "../hermes/hermes"
import { boxWiring, wireProfile } from "../hermes/profiles"
import { hostApply } from "../host/helper"
import { Kv } from "../kv"
import { log } from "../log"
import { localeOf, OnboardingService } from "../onboarding/service"
import { PaseoConfig } from "../paseo/accounts"
import { ProfileService } from "../profiles/service"
import { RunService } from "../runs/service"
import type { Services } from "../services"
import { boxHostname, SoulService, type SoulValues } from "../soul/service"
import { SystemService } from "../system/service"
import { ToolkitService } from "../toolkit/service"
import { createApp } from "./app"
import { createRouter } from "./router"

/** How long finished runs and expired sessions, OTPs and login links are kept. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export async function startServer(config: Config, webRoot: string | null) {
  const p = paths(config)
  // Everything in the agents' home is done as the agent user (ADR 0018).
  runAgentsAs(config.agentUser)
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

  // Agents get their own token, limited to AGENT_PROCEDURES; it lives in their home.
  let agentToken: string | null = randomToken()
  await agentFs.write(p.agentToken, agentToken, 0o600).catch((err) => {
    log.warn({ err: (err as Error).message.slice(0, 200) }, "could not write the agent token")
    agentToken = null
  })

  const auth = new Auth(db, config, cliToken, agentToken)
  // Housekeeping: runs this process can't finish anymore, then old history and expired credentials.
  const interrupted = runs.failInterrupted()
  if (interrupted) log.warn({ interrupted }, "marked runs interrupted by a restart as failed")
  const before = new Date(Date.now() - RETENTION_MS)
  runs.prune(before)
  auth.prune(before)
  const flows = new FlowRegistry()
  const hermes = new Hermes(p.hermesHome)
  const paseo = new PaseoConfig(p.paseoHome, p.claudeAccounts)
  const devices = new DeviceService(db, config)
  await devices
    .sync()
    .catch((err) => log.warn({ err: (err as Error).message }, "could not render iroh access"))
  const clis = new CliService({ flows, runs, home: config.home })

  const onboarding = new OnboardingService(kv)
  const files = new HermesFiles(p.hermesHome)
  const git = new GitService({ home: config.home, work: p.work, runs, clis, kv })
  // Late-bound so the catalog can ask the toolkit what is installed.
  let toolkit: ToolkitService | null = null
  const installed = () => toolkit?.installed() ?? new Set<string>()
  const catalog = new CatalogService(kv, installed)

  const soulValues = async (): Promise<SoulValues> => {
    const owner = auth.owner()
    const state = onboarding.get()
    const locale = localeOf(state)
    const accounts = paseo.accounts()
    const cliStatus = await clis.status().catch(() => [])
    const identity = await git.identity().catch(() => null)
    const mcps = [...installed()]
      .filter((i) => i.startsWith("mcp."))
      .map((i) => catalog.item(i)?.name ?? i)
    return {
      "agent.name": "Hermes",
      "user.name": owner?.name ?? "the owner",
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
      "browser.sites": state.suggestedSites.map((u) => new URL(u).hostname).join(", "),
      "clis.authed": cliStatus
        .filter((c) => c.authed)
        .map((c) => `${c.id} (${c.user})`)
        .join(", "),
      "git.name": identity?.name ?? "",
      "git.email": identity?.email ?? "",
      "mcps.list": ["Paseo", ...mcps].join(", "),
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
  })
  const profiles = new ProfileService({
    hermes,
    kv,
    catalog,
    soul,
    context: () => {
      const state = onboarding.get()
      return {
        roles: state.roles,
        about: state.about,
        installed: [...installed()],
        repos: git.listLocal().map((r) => r.fullName),
      }
    },
    wire: async (slug) => {
      const wiring = boxWiring()
      if (!wiring || !hermes.installed()) return
      const run = (args: string[]) => hermes.run(args, { timeoutMs: 120_000 })
      if (await wireProfile(hermes.home, slug, wiring, run))
        await hostApply({ action: "restart", unit: "hermes" })
    },
  })
  toolkit = new ToolkitService({
    catalog,
    hermes,
    files,
    runs,
    kv,
    secrets,
    flows,
    home: config.home,
    hermesSrc: "/opt/agentbox/vendor/hermes-agent/current",
    cacheDir: join(config.dataDir, "cache"),
    selection: () => onboarding.get().selection,
    afterChange: () => soul.refreshAll(profiles.slugs()),
  })

  const services: Services = {
    auth,
    secrets,
    runs,
    flows,
    devices,
    clis,
    onboarding,
    guide: new GuideService({
      kv,
      apiKey: () => files.env("API_SERVER_KEY"),
      redact: (text) => runs.redactText(text),
    }),
    catalog,
    toolkit,
    soul,
    git,
    profiles,
    system: new SystemService(config, new Date()),
    ai: new AiService({
      flows,
      paseo,
      hermes,
      files,
      secrets,
      runs,
      kv,
      restartHermes: () => hostApply({ action: "restart", unit: "hermes" }),
    }),
    browser: new BrowserService(p.browserLock),
    cloudClaim: (input) => cloudClaim({ cloud: config.cloud, auth, devices, secrets, kv }, input),
  }

  // Hosted box: state reports to the control plane (no daemon of its own).
  const cloud = config.cloud
  const reporter = cloud
    ? new Reporter({
        url: cloud.callback.url,
        token: () => (secrets.has(CALLBACK_TOKEN_REF) ? secrets.reveal(CALLBACK_TOKEN_REF) : null),
        report: async () => ({
          box_id: cloud.cloud.box_id,
          version: pkg.version,
          healthy: (await services.system.services()).every((s) => s.healthy),
          onboarding_complete: onboarding.get().finishedAt !== null,
          endpoint_id: (await devices.endpointId()) ?? "",
        }),
      })
    : null

  const proxySecret = () => {
    try {
      return existsSync(p.proxySecret) ? readFileSync(p.proxySecret, "utf8").trim() || null : null
    } catch {
      return null
    }
  }
  const router = createRouter(services)
  const app = createApp({ config, auth, router, devices, proxySecret, webRoot })

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: config.port,
    idleTimeout: 0, // long-lived SSE streams
    // The server is the env so rate limiting can read the socket address (hono/bun getConnInfo).
    fetch: (req, server) => app.fetch(req, { server }),
  })
  log.info({ url: server.url.href }, "agentbox API ready")
  reporter?.start()

  const stop = async () => {
    flows.stop()
    devices.stop()
    reporter?.stop()
    server.stop()
    secrets.seal()
  }
  return { stop, url: server.url.href, services }
}

export const cliTokenPath = (config: Config) => join(config.runtimeDir, "cli.token")
