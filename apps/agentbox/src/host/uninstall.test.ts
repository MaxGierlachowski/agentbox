import { expect, test } from "bun:test"
import { UNITS } from "@workspace/providers"
import { DATA_DIRS, uninstallPlan } from "./uninstall"
import { SUDOERS } from "./up"

test("uninstall keeps the data unless --purge", () => {
  const keep = uninstallPlan(false)
  for (const d of DATA_DIRS) expect(keep.files).not.toContain(d)
  // Nothing inside the kept data except Caddy's config/state and the install stamps.
  const inside = keep.files.filter((f) => DATA_DIRS.some((d) => f.startsWith(`${d}/`)))
  expect(inside.sort()).toEqual([
    "/etc/agentbox/Caddyfile",
    "/etc/agentbox/env/caddy.env",
    "/var/lib/agentbox/caddy",
    "/var/lib/agentbox/up-state.json",
  ])
  expect(uninstallPlan(true).files).toEqual(expect.arrayContaining(DATA_DIRS))
})

test("uninstall removes every unit, the sudoers rule, binaries and all three users", () => {
  const plan = uninstallPlan(false)
  expect(plan.units.sort()).toEqual(Object.keys(UNITS).sort())
  for (const u of Object.keys(UNITS)) expect(plan.files).toContain(`/etc/systemd/system/${u}`)
  expect(plan.files).toEqual(
    expect.arrayContaining([
      "/etc/sudoers.d/agentbox",
      "/usr/local/bin/agentbox",
      "/usr/local/lib/agentbox",
      "/opt/agentbox",
    ]),
  )
  expect(plan.users).toEqual(["agentbox-edge", "agentbox-agent", "agentbox"])
  for (const f of plan.files) expect(f).toMatch(/^\/(etc|var|run|opt|usr\/local|home)\/./)
})

test("sudoers: root only for host apply, the agent user for the server, nothing for agents", () => {
  const rules = SUDOERS.split("\n").filter((l) => l && !l.startsWith("#"))
  expect(rules).toEqual([
    "agentbox ALL=(root) NOPASSWD: /usr/local/bin/agentbox host apply *",
    "Defaults>agentbox-agent !pam_session, !log_allowed, umask=0077",
    "agentbox ALL=(agentbox-agent) NOPASSWD: ALL",
  ])
})
