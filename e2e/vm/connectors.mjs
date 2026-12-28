// Checks search, connectors and skills per repository on a real box, with the real directories and
// services. Run as root on a throwaway box: it claims the box, installs things and makes six repositories.
//   node e2e/vm/connectors.mjs find|skill|apps|own|repos|programs
import { execSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
const B = "https://127.0.0.1:8443",
  H = { origin: B, "content-type": "application/json" }
const sh = (c) => {
  try {
    return execSync(c, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  } catch (e) {
    return `EXIT ${e.status} ${e.stdout}${e.stderr}`.trim()
  }
}
const log = (...x) => console.log(...x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let cookie = existsSync("/root/cookie") ? readFileSync("/root/cookie", "utf8") : ""
if (!cookie) {
  const otp = sh("agentbox otp").match(/#otp=([a-z-]+)/)[1]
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
  log("claim", r.status)
}
const get = async (route, input) => {
  const r = await fetch(
    `${B}/hermes/api/box/${route}${input ? `?data=${encodeURIComponent(JSON.stringify({ json: input }))}` : ""}`,
    { headers: { cookie } },
  )
  return r.ok ? (await r.json()).json : { FAIL: r.status, text: (await r.text()).slice(0, 200) }
}
const post = async (route, input) => {
  const r = await fetch(`${B}/hermes/api/box/${route}`, {
    method: "POST",
    headers: { ...H, cookie },
    body: JSON.stringify(input ? { json: input } : {}),
  })
  return r.ok ? (await r.json()).json : { FAIL: r.status, text: (await r.text()).slice(0, 200) }
}
const done = async (run) => {
  if (!run?.id) return run
  for (;;) {
    const r = await get("runs/get", { id: run.id })
    if (r.status !== "running") return r.status
    await sleep(700)
  }
}
const part = process.argv[2]
const short = (h) =>
  `${h.name}|${h.trust}|${h.publisher}|${h.installs}${h.blocked ? "|blocked" : ""}`
if (part === "find") {
  for (const [q, kind] of [
    ["", "mcp"],
    ["figma", "mcp"],
    ["notion", "mcp"],
    ["weather", "mcp"],
    ["", "skill"],
    ["react", "skill"],
  ]) {
    const t = Date.now()
    const r = await get("catalog/find", { q, kind })
    log(
      `[${kind} "${q}"]`,
      Date.now() - t,
      "ms",
      r.FAIL ? r : [r.offline, r.hits.length, r.hits.slice(0, 5).map(short)],
    )
  }
}
if (part === "skill") {
  const { hits } = await get("catalog/find", { q: "react", kind: "skill" })
  const hit = hits.find((h) => h.trust === "community")
  const look = await get("catalog/look", { id: hit.id })
  log("look", { ...look, text: look.text?.slice(0, 80) })
  log("without yes", await post("toolkit/apply", { add: [hit.id] }))
  log("wrong yes", await post("toolkit/apply", { add: [hit.id], accept: { [hit.id]: "x" } }))
  const mine = JSON.stringify({ add: [hit.id], accept: { [hit.id]: look.accept } })
  log("Ace", sh(`sudo -u agentbox -H agentbox api toolkit.apply --json '${mine}'`))
  log(
    "owner",
    await done(await post("toolkit/apply", { add: [hit.id], accept: { [hit.id]: look.accept } })),
  )
  log(look.files.length, sh("find -L /home/agentbox/.claude/skills -type f | wc -l"))
}
if (part === "apps") {
  const ids = ["mcp.notion", "mcp.linear", "mcp.sentry", "mcp.github", "mcp.gmail", "mcp.figma"]
  await Promise.all(
    ids.map(async (id) => {
      const l = await get("catalog/look", { id })
      const out = [
        id,
        {
          keys: l.keys?.map((k) => k.name),
          signIn: l.signIn,
          viaCloud: l.viaCloud,
          blocked: l.blocked,
        },
      ]
      if (!l.keys?.length && !l.blocked) {
        out.push(await done(await post("toolkit/apply", { add: [id] })))
        const f = await post("toolkit/connect", { id, origin: B })
        let g = f
        for (let i = 0; i < 30 && g.state === "starting"; i++) {
          await sleep(500)
          g = await get("flows/get", { flowId: f.flowId })
        }
        const u = g.url && new URL(g.url)
        out.push(
          g.state ?? g,
          g.message,
          u && [
            u.host,
            u.searchParams.get("redirect_uri"),
            u.searchParams.get("scope"),
            !!u.searchParams.get("code_challenge"),
          ],
        )
        if (f.flowId) await post("flows/cancel", { flowId: f.flowId })
      }
      log(...out)
    }),
  )
  await sleep(4000)
  for (const c of await get("toolkit/connections")) log(c.id, c.state, c.message, c.tools.length)
}
if (part === "own") {
  const http = await post("toolkit/addServer", {
    name: "Wiki",
    server: { transport: "http", url: "https://mcp.deepwiki.com/mcp" },
    secrets: { "X-Test-Key": "SECRET-HTTP-123" },
    accept: true,
  })
  log(http, await done(http.run))
  writeFileSync(
    "/tmp/own.mjs",
    `import readline from 'node:readline'
const send = (m) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }))
readline.createInterface({ input: process.stdin }).on('line', (l) => { const { id, method, params } = JSON.parse(l)
if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'own', version: '1' } } })
if (method === 'tools/list') send({ id, result: { tools: [{ name: process.env.OWN_KEY === 'SECRET-STDIO-123' ? 'key_arrived' : 'no_key', inputSchema: { type: 'object' } }] } }) })`,
  )
  const stdio = await post("toolkit/addServer", {
    name: "Own tool",
    server: { transport: "stdio", command: "node", args: ["/tmp/own.mjs"] },
    secrets: { OWN_KEY: "SECRET-STDIO-123" },
    accept: true,
  })
  log(stdio, await done(stdio.run))
  log(
    "Ace adds",
    sh(
      `sudo -u agentbox -H agentbox api toolkit.addServer --json '{"name":"x","server":{"transport":"stdio","command":"id","args":[]},"secrets":{},"accept":true}'`,
    ),
  )
  for (const id of [http.id, stdio.id]) {
    const c = await post("toolkit/check", { id })
    log(id, c.state, c.message, c.tools)
  }
  log(
    "secret on disk in clear:",
    sh(
      'grep -rlE "SECRET-(HTTP|STDIO)-123" /home/agentbox /var/lib/agentbox /etc 2>/dev/null | head',
    ),
  )
  log("journal:", sh('journalctl --no-pager | grep -cE "SECRET-(HTTP|STDIO)-123"'))
  log("hermes", sh("sudo -u agentbox -H hermes mcp list 2>&1 | tail -20"))
  log(
    "claude homes",
    sh(
      "grep -l mcpServers /home/agentbox/.claude*/*/.claude.json /home/agentbox/.claude*.json 2>/dev/null",
    ),
  )
}
if (part === "repos") {
  const root = "/home/agentbox/work"
  for (let i = 1; i <= 6; i++)
    sh(
      `sudo -u agentbox -H bash -c 'mkdir -p ${root}/repo${i} && cd ${root}/repo${i} && git init -q && echo x > a.txt && git add . && git -c user.name=t -c user.email=t@example.com commit -qm a && git remote add origin git@github.com:test/repo${i}.git'`,
    )
  let t = await get("skills/table")
  log(
    t.targets.map((x) => x.id),
    t.skills.length,
  )
  const { hits } = await get("catalog/find", { q: "", kind: "skill" })
  const ids = hits
    .filter((h) => h.trust === "verified")
    .slice(0, 6)
    .map((h) => h.id)
  log(ids)
  const repos = t.targets.filter((x) => x.id !== "ace").slice(0, 6)
  const want = Object.fromEntries(repos.map((r, i) => [r.id, ids.slice(0, i + 1)]))
  const s = await post("skills/saveTable", { targets: want })
  log("save", s.FAIL ? s : await done(s.run))
  t = await get("skills/table")
  log(
    "kept",
    repos.every(
      (r) =>
        JSON.stringify([...t.targets.find((x) => x.id === r.id).selected].sort()) ===
        JSON.stringify([...want[r.id]].sort()),
    ),
  )
  for (const r of repos) {
    const p = r.id
    log(
      p,
      "hook",
      sh(
        `echo '{"cwd":"${p}","hook_event_name":"SessionStart"}' | sudo -u agentbox -H agentbox repo-skills | head -c 200`,
      ),
      "skills",
      sh(`ls ${p}/.claude/skills`).split("\n"),
      "git",
      JSON.stringify(sh(`sudo -u agentbox git -C ${p} status --porcelain`)),
    )
  }
}
if (part === "programs") {
  const listed = await get("catalog/search", { q: "", kind: "cli", limit: 50 })
  const ids = process.argv[3]?.split(",") ?? listed.map((h) => h.id)
  log("install", await done(await post("toolkit/apply", { add: ids })))
  await get("programs/list")
  await sleep(20_000)
  const flowOf = async (id, input = {}) => {
    let f = await post("programs/signIn", { id, ...input })
    for (let i = 0; i < 40 && f.state === "starting"; i++) {
      await sleep(500)
      f = await get("flows/get", { flowId: f.flowId })
    }
    return f
  }
  const shown = (f) => [
    ...[f.state ?? f, f.url && new URL(f.url).host, f.code && "code", f.inBox && "inBox"],
    ...[f.message, f.question && { ...f.question, id: undefined }],
  ]
  for (const p of (await get("programs/list")).filter((x) => ids.includes(x.id))) {
    log(p.id, p.version, p.signIn?.state ?? "no sign in", p.signIn ? shown(await flowOf(p.id)) : "")
  }
  // The first question of Infisical has its menu; the answer leads to the page.
  const f = await flowOf("cli.infisical")
  if (f.question) {
    const input = { flowId: f.flowId, question: f.question.id, option: 1 }
    log(
      "Ace",
      sh(`sudo -u agentbox -H agentbox api programs.answer --json '${JSON.stringify(input)}'`),
    )
    await post("programs/answer", input)
    await sleep(4000)
    log("EU", ...shown(await get("flows/get", { flowId: f.flowId })))
  }
  const own = await post("programs/look", { text: "npm install -g @doppler/cli" })
  log("look", own)
  const found = own.id ? own : await post("programs/look", { text: "npm i -g surge" })
  log("look", found)
  log("without yes", await post("toolkit/apply", { add: [found.id] }))
  const yes = { add: [found.id], accept: { [found.id]: found.accept } }
  log("Ace", sh(`sudo -u agentbox -H agentbox api toolkit.apply --json '${JSON.stringify(yes)}'`))
  log("owner", await done(await post("toolkit/apply", yes)))
  log(found.command, ...shown(await flowOf(found.id, { command: `${found.command} login` })))
  const which = `sudo -u agentbox -H env PATH="$(tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value agentbox-hermes)/environ | sed -n 's/^PATH=//p')" which ${found.command} infisical`
  log("Ace finds", sh(which))
  log("remove", await done(await post("toolkit/apply", { add: [], remove: [found.id] })), sh(which))
}
