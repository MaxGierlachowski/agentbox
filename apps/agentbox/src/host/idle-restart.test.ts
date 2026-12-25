import { expect, test } from "bun:test"
import { UNITS } from "@workspace/providers"
import { restartWhenIdle } from "./idle-restart"

const run = async (pids: number[], waitMs = 1000) => {
  const calls: string[] = []
  await restartWhenIdle("ace", {
    mainPid: async () => (pids.length > 1 ? (pids.shift() as number) : (pids[0] as number)),
    signal: (pid) => {
      calls.push(`signal ${pid}`)
      return true
    },
    restart: async () => void calls.push("restart"),
    waitMs,
    pollMs: 1,
  })
  return calls
}

test("asks Hermes to restart and waits for its new process", async () => {
  expect(await run([7, 7, 7, 0, 9])).toEqual(["signal 7"])
})

test("work that never ends is cut off after the wait", async () => {
  expect(await run([7], 20)).toEqual(["signal 7", "restart"])
})

test("a stopped Hermes is started right away", async () => {
  expect(await run([0])).toEqual(["restart"])
})

test("the unit starts Hermes again after it exits on its own", () => {
  const unit = UNITS["agentbox-hermes.service"]
  expect(unit).toMatch(/^Restart=always$/m)
  expect(unit).not.toContain("RestartPreventExitStatus")
})
