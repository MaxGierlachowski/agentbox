import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CADDYFILE, COMPONENTS, HELPERS, SCRIPTS, UNITS } from "../index"

test("every service unit belongs to agentbox.target and runs as a dedicated user", () => {
  for (const [name, text] of Object.entries(UNITS)) {
    if (name === "agentbox.target" || name.endsWith(".path")) continue
    if (name === "agentbox-iroh-reload.service") continue
    expect(text, name).toContain("PartOf=agentbox.target")
    expect(text, name).toContain("WantedBy=agentbox.target")
    if (name !== "agentbox-firewall.service") expect(text, name).toMatch(/^User=agentbox(-edge)?$/m)
  }
})

test("many changes of the allow list in a row never stop its reload", () => {
  for (const name of ["agentbox-iroh-reload.path", "agentbox-iroh-reload.service"])
    expect(UNITS[name as keyof typeof UNITS], name).toMatch(
      /^\[Unit\][^[]*^StartLimitIntervalSec=0$/m,
    )
})

test("the edge config binds loopback except the LAN block and strips spoofable headers", () => {
  expect(CADDYFILE).toContain("# @LAN_BEGIN@")
  expect(CADDYFILE).toContain("# @LAN_END@")
  const outsideLan = CADDYFILE.replace(/# @LAN_BEGIN@[\s\S]*# @LAN_END@/, "")
  expect(outsideLan.match(/^\s*bind (.+)$/gm)?.map((l) => l.trim())).toEqual([
    "bind 127.0.0.1",
    "bind 127.0.0.1",
  ])
  expect(CADDYFILE).toContain("request_header -X-Agentbox-User")
  expect(CADDYFILE).toContain("copy_headers X-Agentbox-User X-Agentbox-Member X-Agentbox-Actor")
  expect(CADDYFILE).toContain("request_header -X-Agentbox-Member")
  expect(CADDYFILE).toContain("request_header -X-Agentbox-Actor")
  expect(CADDYFILE).toMatch(
    /@internal path \/hermes\/api\/internal\/\* \/api\/internal\/\*\n\s*handle @internal {\n\s*respond "not found" 404/,
  )
  // Other boxes get in over iroh only.
  expect(CADDYFILE).toMatch(/@peer_elsewhere {[^}]*not header X-Agentbox-Via iroh[^}]*}/)
  expect(CADDYFILE).toContain("protocols h1 h2")
  expect(CADDYFILE).toContain("request>headers delete")
  expect(CADDYFILE.match(/import same_origin/g)).toHaveLength(2)
  // Every listener with the apps also has the page for when agentbox-ui is down.
  expect(CADDYFILE.match(/import app_down/g)).toHaveLength(3)
})

test("agentbox's own page shows the browser stream, behind the login", () => {
  expect(CADDYFILE).toMatch(/forward_auth \/hermes\/\* 127.0.0.1:7777 {\s+uri \/api\/auth\/check\n/)
  // The browser needs a right of its own.
  expect(CADDYFILE).toMatch(
    /forward_auth \/browser\/\* 127.0.0.1:7777 {\s+uri \/api\/auth\/check\?for=browser\n/,
  )
  expect(CADDYFILE).toContain("handle_path /browser/stream/* {")
  expect(CADDYFILE).not.toContain("handle_path /browser/* {")
})

test("over the owner's domain only signing in answers, before anything else does", () => {
  const door = CADDYFILE.match(/^\(door\) {\n[\s\S]*?^}/m)?.[0] ?? ""
  expect(door).toContain("@open path / /.well-known/agentbox /api/signin\n")
  expect(door).toContain("request_header -Cookie")
  expect(door).toContain('respond "not found" 404')
  for (const via of ["local", "lan"])
    expect(CADDYFILE).toContain(`import edge ${via}\n\t\timport /etc/agentbox/door*.caddy\n`)
  // Nobody says so themselves.
  expect(CADDYFILE).toContain("request_header -X-Agentbox-Door")
})

test("Chrome on the box shows no windows of its own over a page", () => {
  const json = SCRIPTS.browser.match(/agentbox\.json <<'JSON'\n([\s\S]*?)\nJSON/)?.[1] ?? ""
  expect(JSON.parse(json)).toMatchObject({ TranslateEnabled: false })
})

test("install scripts are strict bash; helpers exist", () => {
  for (const [name, text] of Object.entries(SCRIPTS)) {
    expect(text.startsWith("#!/usr/bin/env bash"), name).toBe(true)
    expect(text, name).toContain("set -euo pipefail")
  }
  expect(Object.keys(HELPERS).sort()).toEqual(["chrome-cdp-close.py", "firewall.sh", "open-url"])
})

test("pinned debs carry sha256 for both architectures", () => {
  for (const c of [COMPONENTS.gh, COMPONENTS.glab]) {
    expect(c.sha256.amd64).toMatch(/^[0-9a-f]{64}$/)
    expect(c.sha256.arm64).toMatch(/^[0-9a-f]{64}$/)
    expect(c.url("amd64")).toContain(c.version)
  }
})

describe("firewall.sh", () => {
  const bash = Bun.which("bash") ?? "/bin/bash"
  // Runs the script against stub iptables/ip6tables that log their argv; `check` is the -C exit code.
  function run(stubs: { check: number; insert?: number } | null) {
    const dir = mkdtempSync(join(tmpdir(), "fw-"))
    const log = join(dir, "log")
    for (const ipt of stubs ? ["iptables", "ip6tables"] : []) {
      const exits = `*" -C "*) exit ${stubs?.check};; *" -I "*) exit ${stubs?.insert ?? 0};;`
      const stub = `#!${bash}\necho "${ipt} $*" >> ${log}\ncase " $* " in ${exits} esac\n`
      writeFileSync(join(dir, ipt), stub, { mode: 0o755 })
    }
    writeFileSync(join(dir, "firewall.sh"), HELPERS["firewall.sh"] ?? "")
    const p = Bun.spawnSync([bash, join(dir, "firewall.sh")], { env: { PATH: dir } })
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []
    rmSync(dir, { recursive: true, force: true })
    return { code: p.exitCode, calls }
  }

  test("inserts the rules at the top of the chain when missing", () => {
    const { code, calls } = run({ check: 1 })
    expect(code).toBe(0)
    expect(calls).toContain(
      "iptables -w -I OUTPUT -o lo -p tcp --dport 8081 -m owner ! --uid-owner agentbox-edge -j REJECT",
    )
    expect(calls).toContain("iptables -w -I INPUT ! -i lo -p udp --dport 6901 -j DROP")
    expect(calls.some((c) => c.includes(" -A "))).toBe(false)
  })

  test("the iroh gateway does not start without it", () => {
    expect(UNITS["agentbox-iroh.service"]).toContain("Requires=agentbox-firewall.service")
  })

  test("the iroh gateway lets a download come back that is bigger than its default of 32 MB", () => {
    expect(UNITS["agentbox-iroh.service"]).toContain(`MAX_BODY_BYTES=${50 * 1024 ** 3}`)
  })

  test("is idempotent", () => {
    const { code, calls } = run({ check: 0 })
    expect(code).toBe(0)
    expect(calls.some((c) => c.includes(" -I "))).toBe(false)
  })

  test("fails closed without iptables or when a rule can't be inserted", () => {
    expect(run(null).code).not.toBe(0)
    expect(run({ check: 1, insert: 4 }).code).not.toBe(0)
  })
})

describe("paseo.sh: the relay", () => {
  const bash = Bun.which("bash") ?? "/bin/bash"
  const block = SCRIPTS.paseo.match(/# @RELAY_BEGIN@\n([\s\S]*?)# @RELAY_END@/)?.[1] ?? ""
  // Runs the relay block; `get` is what `paseo daemon config get` prints (null: it fails).
  function run(get: object | null) {
    const dir = mkdtempSync(join(tmpdir(), "paseo-"))
    const log = join(dir, "log")
    // The box has node; here bun stands in for it.
    writeFileSync(join(dir, "node"), `#!${bash}\nexec "${process.execPath}" "$@"\n`, {
      mode: 0o755,
    })
    const pget = get ? `echo '${JSON.stringify(get)}'` : "echo 'Error: Invalid JSON' >&2; return 1"
    const stubs = [
      "set -euo pipefail",
      "PASEO_HOME=/home/agentbox/.paseo",
      `pget() { echo "get $*" >> ${log}; ${pget}; }`,
      `pcfg() { echo "set $*" >> ${log}; }`,
      `log() { echo "log $*" >> ${log}; }`,
      `die() { echo "die $*" >> ${log}; exit 1; }`,
    ].join("\n")
    writeFileSync(join(dir, "relay.sh"), `${stubs}\n${block}`)
    const p = Bun.spawnSync([bash, join(dir, "relay.sh")], {
      env: { PATH: `${dir}:/usr/bin:/bin` },
    })
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []
    rmSync(dir, { recursive: true, force: true })
    return { code: p.exitCode, sets: calls.filter((c) => c.startsWith("set ")), calls }
  }
  const path = "daemon.relay.enabled"

  test("the daemon may change it: no launch override in the unit", () => {
    expect(block).toContain("pget daemon.relay.enabled")
    expect(UNITS["agentbox-paseo.service"]).not.toContain("PASEO_RELAY_ENABLED")
    expect(UNITS["agentbox-paseo.service"]).toContain("Environment=PASEO_LISTEN=127.0.0.1:6767")
    expect(UNITS["agentbox-paseo.service"]).toContain("Environment=PASEO_WEB_UI_ENABLED=false")
    expect(SCRIPTS.paseo).toContain("pcfg features.webUi.enabled false")
  })

  test("a new box starts with it off", () => {
    const { code, sets } = run({ source: "configured", path, set: false })
    expect(code).toBe(0)
    expect(sets).toEqual(["set daemon.relay.enabled false"])
  })

  test("the owner's choice is kept, off or on", () => {
    for (const value of [false, true]) {
      const { code, sets, calls } = run({ source: "configured", path, set: true, value })
      expect(code).toBe(0)
      expect(sets).toEqual([])
      expect(calls).toContain(`log relay: ${value} (kept)`)
    }
  })

  test("a config that can't be read stops the install and is not overwritten", () => {
    for (const get of [null, { set: true, value: "yes" }]) {
      const { code, sets, calls } = run(get)
      expect(code).not.toBe(0)
      expect(sets).toEqual([])
      expect(calls.at(-1)).toStartWith("die ")
    }
  })
})
