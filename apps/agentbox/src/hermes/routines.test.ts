import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb } from "@workspace/infra/db"
import { CatalogService } from "../catalog/service"
import { Kv } from "../kv"
import {
  createRoutines,
  listWorkflows,
  type Routine,
  readRoutines,
  runningRoutines,
  schedule,
  startRoutine,
  stopRoutine,
} from "./routines"

test("a routine becomes a schedule", () => {
  expect(schedule({ repeat: "daily", time: "08:05" })).toBe("5 8 * * *")
  expect(schedule({ repeat: "weekdays", time: "00:00" })).toBe("0 0 * * 1-5")
  expect(schedule({ repeat: "weekly", time: "17:30" })).toBe("30 17 * * 1")
  expect(schedule({ repeat: "weekly", day: 0, time: "18:00" })).toBe("0 18 * * 0")
  expect(schedule({ repeat: "weekly", days: [3, 1, 3], time: "08:30" })).toBe("30 8 * * 1,3")
  expect(schedule({ repeat: "weekly", day: 5, days: [], time: "08:30" })).toBe("30 8 * * 5")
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
    // Templates only know Monday.
    { ...job, schedule: { kind: "cron", expr: "0 16 * * 5" } },
    { ...job, schedule: { kind: "cron", expr: "0 16 * * 1,3" } },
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

test("offers the workflows of a role and knows which run already", async () => {
  const home = await mkdtemp(join(tmpdir(), "routines-"))
  const job = { name: "Morning brief", prompt: "x", enabled: true, schedule: { expr: "0 7 * * *" } }
  await Bun.write(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [job] }))
  const catalog = new CatalogService(new Kv(openDb(":memory:")), () => new Set())
  const names = (list: { name: string }[]) => list.map((w) => w.name)

  const finance = await listWorkflows(home, catalog.workflows(["founder-ops"]))
  expect(names(finance)).toEqual([
    "Morning brief",
    "Competitor news",
    "Weekly review",
    "Open invoices",
  ])
  expect(finance.map((w) => w.active)).toEqual([true, false, false, false])
  // A running one shows its own time, not the suggested one.
  expect(finance[0]).toMatchObject({ repeat: "daily", time: "07:00" })
  expect(finance[0]?.days).toEqual([])
  expect(finance[2]).toMatchObject({ repeat: "weekly", day: 5, days: [5], time: "16:00" })

  // One that was started in English still counts for a German owner.
  const german = new CatalogService(
    new Kv(openDb(":memory:")),
    () => new Set(),
    catalog.data,
    () => "German",
  )
  const finanzen = await listWorkflows(home, german.workflows(["founder-ops"]))
  expect(finanzen.map((w) => [w.name, w.active])).toEqual([
    ["Morning brief", true],
    ["Neues vom Wettbewerb", false],
    ["Wochenrückblick", false],
    ["Offene Rechnungen", false],
  ])

  const developer = await listWorkflows(home, catalog.workflows(["developer"]))
  expect(names(developer)).toEqual(["Pull requests to review", "Errors in the evening"])
  // Every bundled one has a schedule and a length the setup can show and start.
  const all = catalog.workflows([
    "developer",
    "devops",
    "data",
    "support",
    "designer-marketer",
    "finance",
    "personal",
    "manager",
  ])
  expect(await listWorkflows(home, all)).toHaveLength(all.length)
})

test("a changed routine replaces the old one, and jobs made by hand stay", async () => {
  const home = await mkdtemp(join(tmpdir(), "routines-"))
  const job = { name: "Report", enabled: true, schedule: { expr: "0 7 * * *" } }
  const jobs = [
    { ...job, id: "own", prompt: 'Routine "Report": Send the numbers.' },
    { ...job, id: "by-hand", prompt: "Send the numbers." },
  ]
  await Bun.write(join(home, "cron", "jobs.json"), JSON.stringify({ jobs }))
  expect(await runningRoutines(home)).toEqual(["Report"])
  const calls: string[] = []
  const hermes = {
    home,
    runOk: async (args: string[]) => {
      calls.push(args.slice(1, 3).join(" "))
      return { code: 0, stdout: "", stderr: "" }
    },
  }
  await startRoutine(hermes, {
    name: "Report",
    prompt: "Send the numbers.",
    repeat: "daily",
    time: "09:00",
    timezone: "UTC",
  })
  expect(calls).toEqual(["create --name=Report", "remove own"])
  await stopRoutine(hermes, "Report")
  expect(calls.slice(2)).toEqual(["remove own"])
})

test("a routine on several weekdays is read back with all of them", async () => {
  const home = await mkdtemp(join(tmpdir(), "routines-"))
  const job = {
    name: "Weekly review",
    prompt: "x",
    enabled: true,
    schedule: { expr: "30 8 * * 1,3" },
  }
  await Bun.write(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: [job] }))
  const catalog = new CatalogService(new Kv(openDb(":memory:")), () => new Set())
  const list = await listWorkflows(home, catalog.workflows(["founder-ops"]))
  expect(list.find((w) => w.active)).toMatchObject({
    repeat: "weekly",
    days: [1, 3],
    time: "08:30",
  })
})
