// One binary, one role per process: `cloud api|worker|edge` (the container command), plus `dev`
// (api and worker together on PGlite with the fake provider).
import { hostname } from "node:os"
import { createDb } from "@workspace/cloud-db"
import { createApi } from "./api/app"
import { consoleMailer, sesMailer } from "./auth/mail"
import { FakeBilling } from "./billing/fake"
import { stripeBilling } from "./billing/stripe"
import { loadConfig, missingFor, ROLES, type Role } from "./config"
import { type Deps, deriveKeys, fillDevSecrets } from "./deps"
import { simulateBoxes } from "./dev"
import { createEdge } from "./edge"
import { createLog, errorMessage } from "./log"
import { FakeProvider } from "./provider/fake"
import { HetznerProvider } from "./provider/hetzner"
import { randomIds, systemClock } from "./runtime"
import { workerLoop } from "./worker"

const role = process.argv[2] as Role
if (!ROLES.includes(role)) {
  console.error(`usage: cloud <${ROLES.join("|")}>`)
  process.exit(2)
}

if (role === "dev") {
  process.env.AGENTBOX_ENV ??= "dev"
  process.env.PORT ??= "8787"
  process.env.APP_URL ??= `http://localhost:${process.env.PORT}`
  process.env.PGLITE_DIR ??= ".data/pglite"
}
const config = (() => {
  try {
    return loadConfig()
  } catch (err) {
    createLog({ role }).error("config.invalid", { error: errorMessage(err) })
    process.exit(1)
  }
})()
if (role === "dev" && config.env !== "dev") {
  console.error("the dev role runs only with AGENTBOX_ENV=dev")
  process.exit(2)
}
const log = createLog({ role, env: config.env }, { level: config.logLevel })
if (config.dev) await fillDevSecrets(config, randomIds.secret)
const missing = missingFor(role, config)
if (missing.length) {
  log.error("config.missing", { missing })
  process.exit(1)
}

const stop = new AbortController()
const tasks: Promise<unknown>[] = []
let close = async () => {}
let fetch: (req: Request) => Response | Promise<Response>

if (role === "edge") {
  fetch = createEdge().fetch
} else {
  const database = await createDb(config.database ?? {})
  close = database.close
  const provider =
    config.provider === "hetzner"
      ? new HetznerProvider({
          token: config.hcloud.token ?? "",
          firewallId: config.hcloud.firewallId,
        })
      : Object.assign(new FakeProvider(systemClock), { bootMs: 3_000, powerMs: 2_000 })
  const d: Deps = {
    config,
    db: database.db,
    clock: systemClock,
    ids: randomIds,
    log,
    provider,
    keys: await deriveKeys(config),
    mailer: config.dev || !config.mailFrom ? consoleMailer(log) : sesMailer(config.mailFrom),
    // Outside development missingFor() guarantees the key; dev without one uses the fake.
    billing: config.secrets.stripeSecretKey
      ? stripeBilling(config.secrets.stripeSecretKey)
      : new FakeBilling(systemClock, (id) => `${config.appUrl}/api/dev/checkout?session=${id}`),
    fetch: globalThis.fetch,
  }
  const worker = `${hostname()}-${process.pid}`
  if (role === "worker" || role === "dev") tasks.push(workerLoop(d, worker, stop.signal))
  if (role === "dev" && provider instanceof FakeProvider) simulateBoxes(d, provider, stop.signal)
  // The worker has no ingress; it answers /healthz for the container health check only.
  fetch = role === "worker" ? (req) => healthOnly(req) : createApi(d).fetch
}

const server = Bun.serve({ port: config.port, fetch })
log.info("started", {
  port: server.port,
  provider: role === "edge" ? undefined : config.provider,
  ...(role === "dev" ? { login: `http://localhost:${server.port}/api/dev/login` } : {}),
})

function healthOnly(req: Request) {
  return new URL(req.url).pathname === "/healthz"
    ? new Response("ok")
    : new Response("not found", { status: 404 })
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    log.info("stopping", { signal })
    stop.abort()
    await server.stop()
    await Promise.all(tasks).catch((err) => log.error("stop.error", { error: errorMessage(err) }))
    await close()
    process.exit(0)
  })
}
