// The hosted path end to end on one machine (cloud-build.md, package 17). The control plane runs
// as three processes (api, worker, edge) on a real Postgres; BOX_PROVIDER=local makes this machine
// the box (agentbox installed, not yet up); billing and mail are the development fakes.
// A customer signs in by mail link, pays through the fake Checkout and creates a box. The worker
// provisions it, the box claims itself with its token and reports, and "Open" goes through the
// edge over iroh into the box, which knows the customer as its owner.
//
// Needs DATABASE_HOST|PORT|USER|PASSWORD (DATABASE_SSLMODE=disable for a local one), the
// installed release in AGENTBOX_RELEASE, and sudo without a password. CI: e2e-hosted.yml.
import { generateKeyPair } from "@workspace/box-cloud"
import { newIrohKey } from "../src/edge/iroh-key"

const API = 9080
const EDGE = 9090
const BOX_DOMAIN = "box.localhost"
const appUrl = `http://127.0.0.1:${API}`
const email = "customer@example.org"

const iroh = newIrohKey()
const env = {
  ...process.env,
  AGENTBOX_ENV: "dev",
  APP_URL: appUrl,
  BOX_DOMAIN,
  BOX_PROVIDER: "local",
  CLAIM_SIGNING_KEY: (await generateKeyPair()).privateKey,
  EDGE_SIGNING_KEY: (await generateKeyPair()).privateKey,
  EDGE_IROH_KEY: iroh.secretKey,
  EDGE_ENDPOINT_ID: iroh.endpointId,
  BOX_CALLBACK_SECRET: crypto.randomUUID(),
  SESSION_SECRET: crypto.randomUUID(),
}

const logs = { api: "", worker: "", edge: "" }
const children: Bun.Subprocess[] = []

function start(role: "api" | "worker" | "edge", port: number) {
  const child = Bun.spawn(["bun", "src/main.ts", role], {
    cwd: `${import.meta.dir}/..`,
    env: { ...env, PORT: String(port) },
    stdout: "pipe",
    stderr: "pipe",
  })
  children.push(child)
  for (const stream of [child.stdout, child.stderr])
    (async () => {
      for await (const chunk of stream) {
        const text = new TextDecoder().decode(chunk)
        logs[role] += text
        process.stdout.write(text.replace(/^(?=.)/gm, `[${role}] `))
      }
    })()
}

async function until<T>(what: string, check: () => Promise<T | undefined>, minutes = 2) {
  const end = Date.now() + minutes * 60_000
  while (Date.now() < end) {
    const v = await check().catch(() => undefined)
    if (v !== undefined) return v
    await Bun.sleep(2_000)
  }
  throw new Error(`timed out: ${what}`)
}

let session = ""

async function rpc<T>(path: string, input?: unknown): Promise<T> {
  const res = await fetch(`${appUrl}/api/rpc/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: session, origin: appUrl },
    body: JSON.stringify({ json: input ?? {} }),
  })
  const body = (await res.json()) as { json: T }
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(body)}`)
  return body.json
}

const get = (url: string, headers: Record<string, string> = {}) =>
  fetch(url, { headers, redirect: "manual" })

const cookieFrom = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith(`${name}=`))

/** A request to the box's host on the edge, the way a browser on <slug>.box.<domain> sends it. */
const edge = (slug: string, path: string, cookie = "") =>
  get(`http://127.0.0.1:${EDGE}${path}`, { host: `${slug}.${BOX_DOMAIN}`, cookie })

function step(text: string) {
  console.log(`\n=== ${text}`)
}

try {
  step("control plane up")
  start("api", API)
  await until("api", async () => ((await fetch(`${appUrl}/healthz`)).ok ? true : undefined))
  start("worker", 9081)
  start("edge", EDGE)
  await until("edge", async () =>
    (await fetch(`http://127.0.0.1:${EDGE}/healthz`)).ok ? true : undefined,
  )

  step("sign in by mail link")
  await rpc("auth/requestLink", { email })
  // The mail links to the panel's confirm page, which redeems the token on "Continue".
  const token = await until("mail", async () => logs.api.match(/confirm\/\?token=([\w-]+)/)?.[1])
  const signedIn = await fetch(`${appUrl}/api/rpc/auth/consumeLink`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appUrl },
    body: JSON.stringify({ json: { token } }),
  })
  session = cookieFrom(signedIn, "agentbox_session") ?? ""
  if (!session) throw new Error(`no session cookie (${signedIn.status})`)
  const me = await rpc<{ email: string }>("auth/me")
  if (me.email !== email) throw new Error(`signed in as ${me.email}`)

  step("fake Checkout with trial")
  const { url } = await rpc<{ url: string }>("billing/checkout", {})
  await get(url)
  const billing = await rpc<{ subscription: string }>("billing/status")
  if (billing.subscription !== "trialing") throw new Error(`subscription ${billing.subscription}`)

  step("create a box; the worker provisions this machine")
  const created = await rpc<{ id: string; slug: string }>("boxes/create", { name: "e2e" })
  const box = await until(
    "box ready",
    async () => {
      const b = await rpc<{ state: string; lastError: string | null }>("boxes/get", {
        id: created.id,
      })
      if (b.state === "failed") throw new Error(`box failed: ${b.lastError}`)
      return b.state === "ready" ? b : undefined
    },
    30,
  )
  console.log(box)

  step("open through the edge")
  const { url: open } = await rpc<{ url: string }>("boxes/open", { id: created.id })
  const hop = await edge(created.slug, new URL(open).pathname)
  const authorize = hop.headers.get("location") ?? ""
  if (!authorize.startsWith(`${appUrl}/api/edge/authorize`))
    throw new Error(`edge did not send to sign-in: ${hop.status} ${authorize}`)
  const code = await get(authorize, { cookie: session })
  const callback = new URL(code.headers.get("location") ?? "")
  if (callback.hostname !== `${created.slug}.${BOX_DOMAIN}`)
    throw new Error(`authorize went to ${callback.href}`)
  const back = await edge(created.slug, `${callback.pathname}${callback.search}`)
  const edgeCookie = cookieFrom(back, "__Host-agentbox_edge")
  if (!edgeCookie) throw new Error(`no edge cookie (${back.status})`)

  const owner = await until("box answers through the edge", async () => {
    const res = await edge(created.slug, "/api/rpc/auth/me", edgeCookie)
    if (!res.ok) return undefined
    return ((await res.json()) as { json: { login: string } }).json.login
  })
  if (owner !== email) throw new Error(`box owner is ${owner}`)
  const page = await edge(created.slug, "/", edgeCookie)
  if (page.status !== 200) throw new Error(`box page ${page.status}`)

  step(`hosted path works: ${email} opened box ${created.slug} through the edge`)
} catch (err) {
  console.error(`\nFAILED: ${err instanceof Error ? err.message : err}`)
  process.exitCode = 1
} finally {
  for (const c of children) c.kill()
}
