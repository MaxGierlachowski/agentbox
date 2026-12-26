import { expect, test } from "bun:test"
import { workingAgents } from "./agents"

test("agents in a turn or with background work count, finished ones do not", () => {
  const agent = { id: "1", name: "A", status: "idle", cwd: "~/work/github.com/ada/web" }
  const list = [
    agent,
    { ...agent, id: "2", status: "running" },
    { ...agent, id: "3", cwd: "/srv/x", backgroundWork: { count: 2, runningCount: 1 } },
    { ...agent, id: "4", backgroundWork: { count: 1, runningCount: 0 } },
    { ...agent, id: "5", status: "error", backgroundWork: null },
  ]
  expect(workingAgents(list, "/home/agentbox")).toEqual([
    { id: "2", name: "A", cwd: "/home/agentbox/work/github.com/ada/web" },
    { id: "3", name: "A", cwd: "/srv/x" },
  ])
})
