import { expect, test } from "bun:test"
import { AGENT_PROCEDURES, contract } from "./contract"

const all = Object.entries(contract).flatMap(([group, procs]) =>
  Object.keys(procs).map((p) => `${group}.${p}`),
)

test("agents may call only existing procedures, none that reach the owner's account", () => {
  for (const p of AGENT_PROCEDURES) expect(all, p).toContain(p)
  const owner = all.filter(
    (p) =>
      /^(admin|devices)\./.test(p) ||
      ["auth.changePassword", "ai.setApiKey", "ai.removeApiKey", "clis.setToken"].includes(p) ||
      ["guide.approve", "guide.send", "guide.start"].includes(p),
  )
  expect(owner.length).toBeGreaterThan(5)
  for (const p of owner) expect(AGENT_PROCEDURES.has(p), p).toBe(false)
})
