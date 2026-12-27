import { expect, test } from "bun:test"
import { openDb, schema } from "@workspace/infra/db"
import { eq } from "drizzle-orm"
import { RunService } from "./service"

test("stream resumes from a sequence number and ends on run.finished", async () => {
  const runs = new RunService(openDb(":memory:"))
  const run = runs.create("apply", "test")
  runs.append(run.id, { type: "provider.started", provider: "image" })

  const collected: number[] = []
  const reader = (async () => {
    for await (const e of runs.stream(run.id, 1)) collected.push(e.seq)
  })()
  await Bun.sleep(10)
  runs.append(run.id, { type: "provider.log", provider: "image", stream: "stdout", data: "hi" })
  runs.append(run.id, { type: "run.finished", status: "succeeded" })
  await reader

  expect(collected).toEqual([1, 2, 3])
  expect(runs.get(run.id).status).toBe("succeeded")
})

test("secret values are redacted from logs", async () => {
  const runs = new RunService(openDb(":memory:"))
  runs.setRedactions(["sk-ant-secret"])
  const run = runs.create("apply", "test")
  runs.append(run.id, {
    type: "provider.log",
    provider: "x",
    stream: "stdout",
    data: `key=sk-ant-secret b64=${Buffer.from("sk-ant-secret").toString("base64")}`,
  })
  runs.append(run.id, { type: "run.finished", status: "succeeded" })
  const logs: string[] = []
  for await (const e of runs.stream(run.id, 0)) if (e.type === "provider.log") logs.push(e.data)
  expect(logs).toEqual(["key=*** b64=***"])
})

async function logsOf(runs: RunService, id: string) {
  const logs: string[] = []
  for await (const e of runs.stream(id, 0)) if (e.type === "provider.log") logs.push(e.data)
  return logs
}

test("a job error outside a step is logged (redacted); a step error is logged once", async () => {
  const runs = new RunService(openDb(":memory:"))
  runs.setRedactions(["hunter2-secret"])
  const outside = runs.start("t", "test", async () => {
    throw new Error("could not store hunter2-secret")
  })
  expect(await runs.wait(outside.id)).toBe("failed")
  expect(await logsOf(runs, outside.id)).toEqual(["could not store ***\n"])

  const inside = runs.start("t", "test", async (ctx) => {
    await ctx.step("x", async () => {
      throw new Error("boom")
    })
  })
  expect(await runs.wait(inside.id)).toBe("failed")
  expect(await logsOf(runs, inside.id)).toEqual(["boom\n"])
})

test("startup fails interrupted runs and prunes old finished ones", async () => {
  const db = openDb(":memory:")
  const before = new RunService(db)
  const stuck = before.create("apply", "test")
  before.append(stuck.id, { type: "provider.started", provider: "x" })
  const old = before.create("apply", "test")
  before.append(old.id, { type: "run.finished", status: "succeeded" })
  db.update(schema.runs)
    .set({ startedAt: "2020-01-01T00:00:00.000Z" })
    .where(eq(schema.runs.id, old.id))
    .run()

  const after = new RunService(db) // a restarted server
  expect(after.failInterrupted()).toBe(1)
  expect(after.get(stuck.id).status).toBe("failed")
  expect(await logsOf(after, stuck.id)).toEqual(["Interrupted by a restart of agentbox\n"])

  expect(after.prune(new Date("2021-01-01"))).toBe(1)
  expect(after.list(10).map((r) => r.id)).toEqual([stuck.id])
  expect(
    db.select().from(schema.runEvents).where(eq(schema.runEvents.runId, old.id)).all(),
  ).toEqual([])
})

test("multi-line secrets are redacted when logged line by line; extras survive a refresh", async () => {
  const key = [
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
    "QyNTUxOQAAACDx3r0zZ2y5d3y0bWVfa2V5X2Jvb2tzAAAA",
    "-----END OPENSSH PRIVATE KEY-----",
  ].join("\n")
  const runs = new RunService(openDb(":memory:"))
  runs.addRedaction("pty-token-1234")
  runs.setRedactions([key])
  const run = runs.create("apply", "test")
  const log = (data: string) =>
    runs.append(run.id, { type: "provider.log", provider: "x", stream: "stdout", data })
  for (const line of key.split("\n")) log(`${line}\n`)
  log("token pty-token-1234")
  runs.append(run.id, {
    type: "check.result",
    provider: "x",
    id: "c",
    status: "fail",
    message: `bad key ${key}`,
  })
  runs.append(run.id, { type: "run.finished", status: "failed" })
  expect(await logsOf(runs, run.id)).toEqual([
    "-----BEGIN OPENSSH PRIVATE KEY-----\n",
    "***\n",
    "***\n",
    "-----END OPENSSH PRIVATE KEY-----\n",
    "token ***",
  ])
  for await (const e of runs.stream(run.id, 0))
    if (e.type === "check.result") expect(e.message).toBe("bad key ***")
})

test("a run tells how far each of its steps is", async () => {
  const runs = new RunService(openDb(":memory:"))
  const second = Promise.withResolvers<void>()
  const run = runs.start("t", "test", async (ctx) => {
    await ctx.step("a/one", async () => {})
    await ctx.step("a/two", () => second.promise).catch(() => {})
  })
  await Bun.sleep(5)
  expect(runs.steps(run.id)).toEqual([
    { name: "a/one", state: "done" },
    { name: "a/two", state: "running" },
  ])
  second.reject(new Error("no access"))
  await runs.wait(run.id)
  expect(runs.steps(run.id)[1]).toEqual({ name: "a/two", state: "failed" })
})

test("a run says what it did as data, so that every surface can translate it", () => {
  const runs = new RunService(openDb(":memory:"))
  const of = (title: string) => runs.get(runs.create("apply", "test", title).id)
  expect(of("Install 1 tool")).toMatchObject({ action: "install", count: 1 })
  expect(of("Clone 6 repositories")).toMatchObject({ action: "clone", count: 6 })
  expect(of("Something else")).toMatchObject({ action: null, count: null })
})
