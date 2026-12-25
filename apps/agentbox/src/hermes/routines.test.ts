import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRoutines, type Routine, readRoutines, schedule } from "./routines"

test("a routine becomes a schedule", () => {
  expect(schedule({ repeat: "daily", time: "08:05" })).toBe("5 8 * * *")
  expect(schedule({ repeat: "weekdays", time: "00:00" })).toBe("0 0 * * 1-5")
  expect(schedule({ repeat: "weekly", time: "17:30" })).toBe("30 17 * * 1")
  expect(schedule({ repeat: "monthly", time: "09:00" })).toBe("0 9 1 * *")
})

test("one that fails does not stop the others, and text never becomes an option", async () => {
  const calls: string[][] = []
  const hermes = {
    runOk: async (args: string[]) => {
      calls.push(args)
      if (calls.length === 1) throw new Error("no")
      return { code: 0, stdout: "", stderr: "" }
    },
  }
  const routine: Routine = {
    name: "--paused",
    prompt: "--help",
    repeat: "weekly",
    time: "08:00",
    timezone: "Europe/Vienna",
  }
  await createRoutines(hermes, [routine, routine])
  expect(calls).toHaveLength(2)
  expect(calls[1]).toEqual([
    "cron",
    "create",
    "--name=--paused",
    "--deliver=local",
    "--timezone=Europe/Vienna",
    "0 8 * * 1",
    'Routine "--paused": --help',
  ])
})

test("reads the routines a template can hold", async () => {
  const home = await mkdtemp(join(tmpdir(), "routines-"))
  expect(await readRoutines(home, "Europe/Berlin")).toEqual([])
  const job = {
    name: "Report",
    prompt: 'Routine "Report": Send the numbers.',
    enabled: true,
    schedule: { kind: "cron", expr: "5 8 * * 1-5" },
    timezone: null,
  }
  const jobs = [
    { ...job, enabled: false },
    { ...job, schedule: { kind: "interval", minutes: 30 } },
    { ...job, schedule: { kind: "cron", expr: "*/5 * * * *" } },
    { ...job, prompt: "x".repeat(501) },
    job,
  ]
  await Bun.write(join(home, "cron", "jobs.json"), JSON.stringify({ jobs }))
  expect(await readRoutines(home, "Europe/Berlin")).toEqual([
    {
      name: "Report",
      prompt: "Send the numbers.",
      repeat: "weekdays",
      time: "08:05",
      timezone: "Europe/Berlin",
    },
  ])
})
