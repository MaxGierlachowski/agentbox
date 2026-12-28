// Joining projects on a real box. Run as root on a throwaway box whose Ace talks to fake-llm.ts:
//   node e2e/vm/projects.mjs fill|show|join|chat|split
import { execSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
const B = "https://127.0.0.1:8443",
  H = { origin: B, "content-type": "application/json" }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let cookie = existsSync("/root/cookie") ? readFileSync("/root/cookie", "utf8") : ""
if (!cookie) {
  const otp = execSync("agentbox otp", { encoding: "utf8" }).match(/#otp=([a-z-]+)/)[1]
  const r = await fetch(`${B}/api/setup/claim`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      otp,
      name: "E2E",
      email: "e2e@example.com",
      password: "Test-box-only-1234",
    }),
  })
  cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ")
  writeFileSync("/root/cookie", cookie)
  console.log("claim", r.status)
}
const api = async (method, path, body) => {
  const r = await fetch(`${B}/hermes/api/${path}`, {
    method,
    headers: { ...H, cookie },
    body: body && JSON.stringify(body),
  })
  const t = await r.text()
  let j
  try {
    j = JSON.parse(t)
  } catch {
    j = t.slice(0, 200)
  }
  if (!r.ok) console.log("HTTP", r.status, method, path, t.slice(0, 200))
  return j
}
const post = (p, b) => api("POST", p, b),
  get = (p) => api("GET", p)
const box = async (route, input) => (await post(`box/${route}`, input ? { json: input } : {})).json
const part = process.argv[2]
const projects = async () => (await get("projects")).projects
const show = async () => {
  const places = await get("projects"),
    name = Object.fromEntries(places.projects.map((p) => [p.id, p.name]))
  for (const p of places.projects) console.log("project", p.name, p.folders ?? p.folder)
  for (const l of places.labels) console.log("label", l.name, "in", name[l.project])
  const { sessions } = await get("sessions?limit=200")
  for (const s of sessions) {
    const d = await get(`sessions/${encodeURIComponent(s.id)}`)
    console.log(
      "card",
      s.title,
      "|",
      name[s.project],
      "|",
      places.labels.find((l) => l.id === (s.label?.id ?? s.label))?.name ?? "-",
      "|",
      s.column ?? s.status,
      "|",
      d.messages?.length,
      "messages |",
      s.cwd ?? "",
    )
  }
  return { places, sessions }
}
if (part === "fill") {
  const run = await box("repos/clone", {
    repos: ["https://github.com/octocat/Hello-World", "https://github.com/octocat/Spoon-Knife"],
  })
  for (let i = 0; i < 40; i++) {
    await sleep(1000)
    if ((await projects()).length >= 3) break
  }
  console.log(
    "clone",
    run?.id,
    (await projects()).map((p) => p.name),
  )
  for (const p of (await projects()).filter((p) => p.id !== "default")) {
    const { label } = await post("labels", {
      project: p.id,
      name: `Bug ${p.name}`,
      color: "red",
      profile: null,
    })
    await post("sessions", {
      text: `idea for ${p.name}`,
      title: `Draft ${p.name}`,
      draft: true,
      project: p.id,
      label: label?.id,
    })
    await post("sessions", { text: `say hi from ${p.name}`, project: p.id, label: label?.id })
  }
  await sleep(12000)
}
if (part === "join") {
  const [a, b] = (await projects()).filter((p) => p.id !== "default")
  console.log("join", b.name, "into", a.name)
  await post(`projects/${a.id}/join`, { project: b.id })
}
if (part === "chat") {
  const p = (await projects()).find((p) => p.folders?.length > 1)
  await post("sessions", { text: "which folders does this project have", project: p.id })
  await sleep(9000)
}
if (part === "split") {
  const p = (await projects()).find((p) => p.folders?.length > 1)
  await post(`projects/${p.id}/split`, { folder: p.folders[1] })
}
await show()
