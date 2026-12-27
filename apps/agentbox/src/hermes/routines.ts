import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SuggestedCron, Workflow } from "@workspace/contract"
import { z } from "zod"
import { log } from "../log"
import type { Hermes } from "./hermes"

/** Day part of the cron schedule. */
const DAYS = { daily: "* * *", weekdays: "* * 1-5", weekly: "* * 1", monthly: "1 * *" } as const

/** A routine of the box's template (packages/cloud-contract/src/ready-templates.ts). */
export const Routine = z.object({
  name: z.string().min(1).max(40),
  prompt: z.string().min(1).max(500),
  repeat: z.enum(["daily", "weekdays", "weekly", "monthly"]),
  /** Weekday of a weekly one, 0 is Sunday. Left out: Monday, the only day templates know. */
  day: z.number().int().min(0).max(6).optional(),
  /** All weekdays of a weekly one; counts before `day`. */
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().regex(/^[\w+-]+(\/[\w+-]+)*$/),
})
export type Routine = z.infer<typeof Routine>

const REPEATS = Object.keys(DAYS) as (keyof typeof DAYS)[]
const intro = (name: string) => `Routine "${name}": `

const weekdays = ({ day = 1, days }: Pick<Routine, "day" | "days">) =>
  days?.length ? [...new Set(days)].sort() : [day]

export function schedule(routine: Pick<Routine, "repeat" | "time" | "day" | "days">) {
  const { repeat, time } = routine
  const [hour, minute] = time.split(":").map(Number)
  return `${minute} ${hour} ${repeat === "weekly" ? `* * ${weekdays(routine)}` : DAYS[repeat]}`
}

/** Their results land in the inbox of the app. One that fails does not stop the others. */
export async function createRoutines(hermes: Pick<Hermes, "runOk">, routines: Routine[]) {
  for (const r of routines)
    await createRoutine(hermes, r).catch((err) =>
      log.warn({ name: r.name, err: (err as Error).message.slice(0, 200) }, "routine failed"),
    )
}

export function createRoutine(hermes: Pick<Hermes, "runOk">, r: Routine) {
  // `=` and the leading words keep text that starts with a dash from being read as an option.
  const options = [`--name=${r.name}`, "--deliver=local", `--timezone=${r.timezone}`]
  const prompt = intro(r.name) + r.prompt
  return hermes.runOk(["cron", "create", ...options, schedule(r), prompt], { timeoutMs: 60_000 })
}

type Cron = Pick<Hermes, "home" | "runOk">

/** The routine takes the place of one with the same name, e.g. when its time changed. */
export async function startRoutine(hermes: Cron, r: Routine) {
  const old = await ownJobs(hermes.home)
  await createRoutine(hermes, r)
  await removeJobs(
    hermes,
    old.filter((j) => j.name === r.name),
  )
}

export async function stopRoutine(hermes: Cron, name: string) {
  await removeJobs(
    hermes,
    (await ownJobs(hermes.home)).filter((j) => j.name === name),
  )
}

async function removeJobs(hermes: Cron, jobs: { id: string }[]) {
  for (const { id } of jobs) await hermes.runOk(["cron", "remove", id], { timeoutMs: 60_000 })
}

/** Names of the running routines agentbox created. */
export async function runningRoutines(home: string) {
  return (await ownJobs(home)).filter((j) => j.enabled).map((j) => j.name)
}

/** Only what agentbox created: a job the owner made by hand may have the same name. */
const ownJobs = async (home: string) =>
  (await readJobs(home)).filter((j) => j.prompt.startsWith(intro(j.name)))

const Job = z.object({
  id: z.string().default(""),
  name: z.string(),
  prompt: z.string(),
  enabled: z.boolean(),
  schedule: z.object({ expr: z.string() }),
  timezone: z.string().nullish(),
})

/**
 * Ace's active routines a template can hold: up to three, on a schedule a template knows. One without
 * a timezone of its own runs in the box's.
 */
export async function readRoutines(home: string, timezone: string): Promise<Routine[]> {
  const jobs = await readJobs(home)
  return jobs
    .flatMap((job) => toRoutine(timezone, job) ?? [])
    .filter((r) => r.day === undefined && !r.days)
    .slice(0, 3)
}

async function readJobs(home: string) {
  const file = await readFile(join(home, "cron", "jobs.json"), "utf8").catch(() => '{"jobs":[]}')
  const { jobs } = JSON.parse(file) as { jobs: unknown[] }
  return jobs.flatMap((entry) => Job.safeParse(entry).data ?? [])
}

/** Ready made routines for the owner's work, and which of them run already. */
export async function listWorkflows(
  home: string,
  crons: (SuggestedCron & { titles: string[] })[],
  /** Names of those of these connectors that do not answer yet. */
  missing: (needs: string[]) => string[] = () => [],
): Promise<Workflow[]> {
  const running = new Map(
    (await readJobs(home)).filter((j) => j.enabled).map((job) => [job.name, job]),
  )
  return crons.flatMap(({ title, titles, prompt, schedule, needs = [] }) => {
    const job = titles.map((t) => running.get(t)).find(Boolean)
    const offered = { id: "", name: title, prompt, schedule: { expr: schedule }, enabled: true }
    const routine = toRoutine("UTC", job) ?? toRoutine("UTC", offered)
    if (!routine) return []
    const { timezone: _, ...workflow } = routine
    const days = workflow.repeat === "weekly" ? weekdays(workflow) : []
    return [{ ...workflow, days, active: Boolean(job), missing: missing(needs) }]
  })
}

function toRoutine(timezone: string, job?: z.infer<typeof Job>) {
  const [, minute, hour, days] = job?.schedule.expr.match(/^(\d+) (\d+) (.+)$/) ?? []
  if (!job?.enabled || !minute || !hour) return
  const day = days?.match(/^\* \* ([02-6])$/)?.[1]
  const several = days?.match(/^\* \* ([0-6](?:,[0-6])+)$/)?.[1]
  return Routine.safeParse({
    name: job.name,
    prompt: job.prompt.replace(intro(job.name), ""),
    repeat: day || several ? "weekly" : REPEATS.find((repeat) => DAYS[repeat] === days),
    ...(day && { day: Number(day) }),
    ...(several && { days: several.split(",").map(Number) }),
    time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
    timezone: job.timezone || timezone,
  }).data
}
