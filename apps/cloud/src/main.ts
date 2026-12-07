// One binary, one role per process: `cloud api|worker|edge` (the container command), plus `dev`
// (api and worker together on PGlite with the fake provider) and `keys` (fresh key material).
import { hostname } from "node:os"
import { parseArgs } from "node:util"
import { createDb } from "@workspace/cloud-db"
import { createApi } from "./api/app"
import { consoleMailer, sesMailer } from "./auth/mail"
import { bake } from "./bake"
import { FakeBilling } from "./billing/fake"
import { stripeBilling } from "./billing/stripe"
import { loadConfig, missingFor, ROLES, type Role } from "./config"
import { type Deps, deriveKeys, fillDevSecrets } from "./deps"
import { simulateBoxes } from "./dev"
import { createEdge } from "./edge/edge"
import { irohEndpointId } from "./edge/iroh-key"
import { irohTransport } from "./edge/transport"
import { checkIroh, keysText } from "./keys"
import { createLog, errorMessage } from "./log"
import { resolvePanelRoot } from "./panel"
import { FakeProvider } from "./provider/fake"
import { HetznerProvider } from "./provider/hetzner"
import { LocalProvider } from "./provider/local"
import { randomIds, systemClock } from "./runtime"
import { workerLoop } from "./worker"

if (process.argv[2] === "keys") {
  // `keys --check` only proves the binary's iroh addon loads (safe in CI logs: prints no key).
  if (process.argv[3] !== "--check") process.stdout.write(await keysText())
  process.stdout.write(await checkIroh())
  process.exit(0)
}

if (process.argv[2] === "bake") {
  // `bake --version X [--location fsn1] [--server-types cx33,cpx32]`: prints the snapshot id.
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: {
      version: { type: "string" },
      location: { type: "string", default: "fsn1" },
      "server-types": { type: "string", default: "cx33,cpx32" },
    },
  })
  const token = process.env.HCLOUD_TOKEN
  if (!values.version || !token) {
    console.error("usage: HCLOUD_TOKEN=… cloud bake --version <x.y.z> [--location fsn1]")
    process.exit(2)
  }
  const image = await bake(new HetznerProvider({ token }), {
    version: values.version,
    location: values.location,
    serverTypes: values["server-types"].split(","),
    installUrl: `https://github.com/MaxGierlachowski/agentbox/releases/download/v${values.version}/install.sh`,
  })
  console.log(image)
  process.exit(0)
}

const role = process.argv[2] as Role
if (!ROLES.includes(role)) {
  console.error(`usage: cloud <${ROLES.join("|")}|keys [--check]|bake --version <x.y.z>>`)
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
if (config.provider === "local" && !config.dev) {
  log.error("config.invalid", { error: "BOX_PROVIDER=local runs only in development" })
  process.exit(1)
}
if (config.dev) await fillDevSecrets(config, randomIds.secret)
const missing = missingFor(role, config)
if (missing.length) {
  log.error("config.missing", { missing })
  process.exit(1)
}

const stop = new AbortController()
const tasks: Promise<unknown>[] = []
let close = async () => {}
let server: { port?: number; stop(): Promise<void> }

if (role === "edge") {
  const database = await createDb(config.database ?? {})
  const secretKey = config.secrets.edgeIrohKey ?? ""
  const endpointId = irohEndpointId(secretKey)
  // Boxes trust EDGE_ENDPOINT_ID (cloud.toml); a key that does not match it reaches no box.
  if (config.edgeEndpointId && config.edgeEndpointId !== endpointId)
    log.error("edge.endpoint_mismatch", {
      endpoint_id: endpointId,
      expected: config.edgeEndpointId,
    })
  const transport = irohTransport({ secretKey, log })
  close = async () => {
    await transport.close()
    await database.close()
  }
  const edge = createEdge({
    config,
    db: database.db,
    clock: systemClock,
    log,
    signingKey: config.secrets.edgeSigningKey ?? "",
    transport,
  })
  server = Bun.serve({ port: config.port, fetch: edge.fetch, websocket: edge.websocket })
  log.info("edge.identity", { endpoint_id: endpointId })
} else {
  const database = await createDb(config.database ?? {})
  close = database.close
  const provider =
    config.provider === "hetzner"
      ? new HetznerProvider({
          token: config.hcloud.token ?? "",
          firewallId: config.hcloud.firewallId,
        })
      : config.provider === "local"
        ? new LocalProvider(systemClock, "local-box.log")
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
  if (role === "dev" && config.provider === "fake" && provider instanceof FakeProvider)
    simulateBoxes(d, provider, stop.signal)
  // The worker has no ingress; it answers /healthz for the container health check only.
  server = Bun.serve({
    port: config.port,
    fetch: role === "worker" ? healthOnly : createApi(d, { panelRoot: resolvePanelRoot() }).fetch,
  })
}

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
