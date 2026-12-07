import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CADDYFILE, COMPONENTS, HELPERS, SCRIPTS, UNITS, UNITS_NOT_ENABLED } from "../index"

test("every service unit belongs to agentbox.target and runs as a dedicated user", () => {
  for (const [name, text] of Object.entries(UNITS)) {
    if (name === "agentbox.target" || name.endsWith(".path")) continue
    if (UNITS_NOT_ENABLED.includes(name) || name.endsWith(".timer")) continue
    expect(text, name).toContain("PartOf=agentbox.target")
    expect(text, name).toContain("WantedBy=agentbox.target")
    if (name !== "agentbox-firewall.service")
      expect(text, name).toMatch(/^User=agentbox(-edge|-agent)?$/m)
  }
})

test("the nightly backup runs as root from a timer with a random delay (#17)", () => {
  const timer = UNITS["agentbox-backup.timer"] ?? ""
  expect(timer).toMatch(/^OnCalendar=\*-\*-\* \d\d:00:00$/m)
  expect(timer).toMatch(/^RandomizedDelaySec=\S+$/m)
  expect(timer).toContain("Persistent=true")
  expect(timer).toContain("WantedBy=timers.target")
  const service = UNITS["agentbox-backup.service"] ?? ""
  expect(service).toContain("ExecStart=/usr/local/bin/agentbox backup --now")
  expect(service).not.toMatch(/^User=/m)
  expect(UNITS_NOT_ENABLED).toContain("agentbox-backup.service")
})

test("the update runs as root outside agentbox.target and is not enabled by default", () => {
  const unit = UNITS["agentbox-update.service"] as string
  expect(unit).not.toContain("PartOf=")
  expect(unit).toContain("ExecStart=/usr/local/bin/agentbox update\n")
  expect(unit).not.toMatch(/^User=/m)
  expect(UNITS["agentbox-update.timer"]).toContain("WantedBy=timers.target")
  expect(UNITS_NOT_ENABLED).toEqual(
    expect.arrayContaining(["agentbox-update.service", "agentbox-update.timer"]),
  )
})

test("agents run as agentbox-agent; only the config server is agentbox (ADR 0019)", () => {
  const user = (unit: string) => UNITS[unit]?.match(/^User=(.+)$/m)?.[1]
  for (const unit of ["hermes", "hermes-ui", "paseo", "chrome", "kasmvnc"])
    expect(user(`agentbox-${unit}.service`), unit).toBe("agentbox-agent")
  expect(user("agentbox-config.service")).toBe("agentbox")
  expect(UNITS["agentbox-config.service"]).toContain("WorkingDirectory=/var/lib/agentbox\n")
  expect(UNITS["agentbox-config.service"]).toContain("Environment=HOME=/var/lib/agentbox\n")
  expect(SCRIPTS.base).toContain(
    "useradd --system --user-group --no-create-home --home-dir /home/agentbox",
  )
  expect(SCRIPTS.base).not.toMatch(/usermod -aG agentbox agentbox-agent/)
})

test("Hermes UI gets its own edge secret, not agentbox's", () => {
  const hermes = CADDYFILE.match(/handle_path \/hermes\/\* \{([\s\S]*?)\n\t\}/)?.[1] ?? ""
  expect(hermes).toContain("request_header X-Agentbox-Proxy-Secret {env.AGENTBOX_HERMES_UI_SECRET}")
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
  expect(CADDYFILE).toContain("copy_headers X-Agentbox-User")
  expect(CADDYFILE).toContain("protocols h1 h2")
  // The edge identity counts only on the iroh listener (ADR 0016): every other site drops it.
  const sites = CADDYFILE.split(/^(?=https?:\/\/:)/m).slice(1)
  expect(sites).toHaveLength(3)
  for (const site of sites)
    expect(site.includes("request_header -X-Agentbox-Edge-Identity"), site.split("\n")[0]).toBe(
      !site.startsWith("http://:8081"),
    )
})

test("install scripts are strict bash; helpers exist", () => {
  for (const [name, text] of Object.entries(SCRIPTS)) {
    expect(text.startsWith("#!/usr/bin/env bash"), name).toBe(true)
    expect(text, name).toContain("set -euo pipefail")
  }
  expect(Object.keys(HELPERS).sort()).toEqual(["chrome-cdp-close.py", "firewall.sh", "open-url"])
})

test("every long-running service has a memory ceiling sized for 8 GB (ADR 0022)", () => {
  const pct = (unit: string, key: string) =>
    Number(UNITS[unit]?.match(new RegExp(`^${key}=(\\d+)%$`, "m"))?.[1])
  let max = 0
  for (const name of Object.keys(UNITS)) {
    if (!name.endsWith(".service") || UNITS[name]?.includes("Type=oneshot")) continue
    expect(pct(name, "MemoryHigh"), name).toBeLessThan(pct(name, "MemoryMax"))
    max = Math.max(max, pct(name, "MemoryMax"))
  }
  // Paseo carries the coding agents; no single unit may take the whole box.
  expect(max).toBe(50)
  expect(pct("agentbox-paseo.service", "MemoryMax")).toBe(50)
})

test("the bake scrub removes per-box identity and keeps the install stamps", () => {
  for (const path of [
    "/etc/agentbox",
    "/var/lib/agentbox/state",
    "/var/lib/agentbox/secrets",
    "/var/lib/agentbox/iroh",
    "/home/agentbox/.config/agentbox",
    "/home/agentbox/.vnc/self.key",
    "truncate -s 0 /etc/machine-id",
    "cloud-init clean",
    "rm -f /etc/ssh/ssh_host_*",
    "journalctl --vacuum-time",
    "/var/lib/apt/lists/*",
    ".bash_history",
  ])
    expect(SCRIPTS.scrub, path).toContain(path)
  expect(SCRIPTS.scrub).not.toContain("up-state.json")
  // The machine-id file stays (empty means "first boot" to systemd); deleting it would not.
  expect(SCRIPTS.scrub).not.toMatch(/rm [^\n]*\/etc\/machine-id/)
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
  // `present`: -C succeeds until the rule was deleted once (state in a marker file per rule).
  function run(stubs: { check: number; insert?: number; present?: boolean } | null, mode = "") {
    const dir = mkdtempSync(join(tmpdir(), "fw-"))
    const log = join(dir, "log")
    for (const ipt of stubs ? ["iptables", "ip6tables"] : []) {
      const check = stubs?.present
        ? `m=${dir}/gone-$(echo "$*" | sed 's/ -C / /' | md5sum | cut -c1-8); [ -e $m ] && exit 1; exit 0`
        : `exit ${stubs?.check}`
      const del = `m=${dir}/gone-$(echo "$*" | sed 's/ -D / /' | md5sum | cut -c1-8); touch $m; exit 0`
      const exits = `*" -C "*) ${check};; *" -I "*) exit ${stubs?.insert ?? 0};; *" -D "*) ${del};;`
      const stub = `#!${bash}\necho "${ipt} $*" >> ${log}\ncase " $* " in ${exits} esac\n`
      writeFileSync(join(dir, ipt), stub, { mode: 0o755 })
    }
    writeFileSync(join(dir, "firewall.sh"), HELPERS["firewall.sh"] ?? "")
    const args = [bash, join(dir, "firewall.sh"), ...(mode ? [mode] : [])]
    const p = Bun.spawnSync(args, { env: { PATH: `${dir}:/usr/bin:/bin` } })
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
    expect(calls).toContain(
      "iptables -w -I OUTPUT -d 169.254.169.254 -m owner --uid-owner agentbox-agent -j REJECT",
    )
    expect(calls.some((c) => c.includes(" -A "))).toBe(false)
  })

  test("remove deletes every rule it finds, once, and inserts nothing", () => {
    const { code, calls } = run({ check: 0, present: true }, "remove")
    expect(code).toBe(0)
    const deleted = calls.filter((c) => c.includes(" -D "))
    expect(deleted).toContain(
      "iptables -w -D OUTPUT -d 169.254.169.254 -m owner --uid-owner agentbox-agent -j REJECT",
    )
    expect(deleted).toContain(
      "iptables -w -D OUTPUT -o lo -p tcp --dport 8081 -m owner ! --uid-owner agentbox-edge -j REJECT",
    )
    expect(new Set(deleted).size).toBe(deleted.length)
    expect(calls.some((c) => c.includes(" -I "))).toBe(false)
    expect(run(null, "remove").code).toBe(0)
  })

  test("the iroh gateway does not start without it", () => {
    expect(UNITS["agentbox-iroh.service"]).toContain("Requires=agentbox-firewall.service")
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
