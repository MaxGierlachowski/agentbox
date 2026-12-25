import { expect, test } from "bun:test"
import { createRoutines, type Routine, schedule } from "./routines"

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
