import { afterEach, expect, spyOn, test } from "bun:test"
import { readFileSync } from "node:fs"
import { SERVICE_KEY_PATHS } from "@workspace/contract"
import { version } from "../package.json"
import { loadConfig } from "../src/config"
import { createService, WAYS } from "../src/service"
import { wrongTries } from "../src/tries"

const KEY = "ab".repeat(32)
const cfg = loadConfig({ BOX_ID: "cd".repeat(32), BOX_KEY: KEY })
const REQUEST = { login: "ben", password: "my-secret", device: { irohId: "1".repeat(64) } }
const HERE = "https://box.example.org"

const spies = [spyOn(console, "warn"), spyOn(console, "log"), spyOn(console, "error")]
afterEach(() => spies.forEach((spy) => void spy.mockClear()))

/** A service whose box gives `answer`. */
function setup(answer: () => Response | Promise<Response> = () => Response.json({ ok: true })) {
  const asked: { path: string; init?: RequestInit }[] = []
  const time = { now: 0 }
  const service = createService(
    cfg,
    async (path, init) => {
      asked.push({ path, init })
      return answer()
    },
    wrongTries(() => time.now),
  )
  const signIn = (from = "1.1.1.1", headers: Record<string, string> = {}) =>
    service(
      new Request(`${HERE}/api/signin`, { method: "POST", headers, body: JSON.stringify(REQUEST) }),
      from,
    )
  const get = (path: string, init?: RequestInit) =>
    service(new Request(HERE + path, init), "1.1.1.1")
  return { asked, time, signIn, get }
}
const wrong = () => Response.json({ error: "Wrong.", reason: "password" }, { status: 400 })

test("knows the same ways as the box", () => {
  expect(Object.keys(WAYS)).toEqual([...SERVICE_KEY_PATHS])
})

test("passes on the two ways and nothing of the request but its body", async () => {
  const { asked, signIn, get } = setup()
  const res = await signIn("1.1.1.1", { cookie: "a=b", "x-iroh-remote-id": "2".repeat(64) })
  expect(await res.json()).toEqual({ ok: true })
  expect(res.headers.get("access-control-allow-origin")).toBe("*")
  await get("/.well-known/agentbox?check=abc&other=1")
  const headers = { "content-type": "application/json" }
  expect(asked).toEqual([
    { path: "/api/signin", init: { method: "POST", headers, body: JSON.stringify(REQUEST) } },
    { path: "/.well-known/agentbox?check=abc", init: { method: "GET" } },
  ])
})

test("everything else stays here", async () => {
  const { asked, get } = setup()
  const paths = ["/login/", "/setup/", "/hermes/", "/api/join/look", "/api/rpc/auth/me"]
  for (const path of [...paths, "/api/signin/", "/api//signin", "/healthz", "//api/signin"])
    expect((await get(path)).status).toBe(404)
  expect((await get("/api/signin")).status).toBe(405)
  expect((await get("/api/signin", { method: "OPTIONS" })).status).toBe(204)
  const root = await get("/", { headers: { host: "box.example.org" } })
  expect(root.headers.get("location")).toBe(`${cfg.WEB_APP_URL}/#server=box.example.org`)
  expect(asked).toHaveLength(0)
})

test("refusals of the box arrive as they are, but never a 401 or 403", async () => {
  const headers = { "retry-after": "3600", "set-cookie": "a=b" }
  const refusal = { error: "Too many tries.", reason: "wait" }
  const waiting = await setup(() => Response.json(refusal, { status: 429, headers })).signIn()
  expect([waiting.status, await waiting.json()]).toEqual([429, refusal])
  expect(waiting.headers.get("retry-after")).toBe("3600")
  expect(waiting.headers.get("set-cookie")).toBeNull()
  for (const status of [401, 403, 404, 500])
    expect((await setup(() => Response.json({}, { status })).signIn()).status).toBe(502)
  expect((await setup(() => new Response("<html>")).signIn()).status).toBe(502)
  const gone = setup(() => Promise.reject(new Error("no route")))
  expect((await gone.signIn()).status).toBe(502)
})

test("30 wrong passwords per address, others go on", async () => {
  const { asked, time, signIn } = setup(wrong)
  const all = await Promise.all(Array.from({ length: 35 }, () => signIn()))
  expect(all.filter((res) => res.status === 400)).toHaveLength(30)
  expect(asked).toHaveLength(30)
  const refused = await signIn()
  expect([refused.status, refused.headers.get("retry-after")]).toEqual([429, "900"])
  // Only what the proxy itself added counts.
  expect((await signIn("proxy", { "x-forwarded-for": "9.9.9.9, 1.1.1.1" })).status).toBe(429)
  expect((await signIn("proxy", { "x-forwarded-for": "1.1.1.1, 2.2.2.2" })).status).toBe(400)
  time.now += 15 * 60_000
  expect((await signIn()).status).toBe(400)
  // Whoever has a whole IPv6 network has no more tries than others.
  for (let i = 0; i < 30; i++) await signIn(`2001:db8:1:2::${i}`)
  expect((await signIn("2001:db8:1:2:ffff::")).status).toBe(429)
})

test("signing in, and a box that is away, use up no tries", async () => {
  for (const answer of [() => Response.json({}), () => Promise.reject(new Error("away"))]) {
    const { asked, signIn } = setup(answer)
    for (let i = 0; i < 40; i++) await signIn()
    expect(asked).toHaveLength(40)
  }
})

test("no password and no key gets into the log", async () => {
  await setup(() => Promise.reject(new Error("no route"))).signIn()
  await setup(wrong).signIn()
  expect(() => loadConfig({ BOX_ID: "x", BOX_KEY: `${KEY}0` })).toThrow(
    "BOX_ID is not the ID of a box\nBOX_KEY is not a key from the settings of a box",
  )
  const lines = JSON.stringify(spies.flatMap((spy) => spy.mock.calls))
  expect(lines).toContain("no route")
  expect(lines).not.toContain(REQUEST.password)
})

test("settings: empty ones count as not set", () => {
  const env = { BOX_ID: cfg.BOX_ID, BOX_KEY: KEY, RELAY_URL: "", RELAY_TOKEN: "", PORT: "" }
  expect(loadConfig(env)).toEqual(cfg)
  expect(() => loadConfig({})).toThrow("BOX_ID is missing\nBOX_KEY is missing")
})

test("compose.yml names the version of this package", () => {
  const compose = readFileSync(`${import.meta.dir}/../compose.yml`, "utf8")
  expect(compose).toContain(`/agentbox-signin:${version}\n`)
})
