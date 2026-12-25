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
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().regex(/^[\w+-]+(\/[\w+-]+)*$/),
})
export type Routine = z.infer<typeof Routine>

const REPEATS = Object.keys(DAYS) as (keyof typeof DAYS)[]
const intro = (name: string) => `Routine "${name}": `

export function schedule({ repeat, time }: Pick<Routine, "repeat" | "time">) {
  const [hour, minute] = time.split(":").map(Number)
  return `${minute} ${hour} ${DAYS[repeat]}`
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

const Job = z.object({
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
  return jobs.flatMap((job) => toRoutine(timezone, job) ?? []).slice(0, 3)
}

async function readJobs(home: string) {
  const file = await readFile(join(home, "cron", "jobs.json"), "utf8").catch(() => '{"jobs":[]}')
  const { jobs } = JSON.parse(file) as { jobs: unknown[] }
  return jobs.flatMap((entry) => Job.safeParse(entry).data ?? [])
}

/** Ready made routines for the owner's work, and which of them run already. */
export async function listWorkflows(home: string, crons: SuggestedCron[]): Promise<Workflow[]> {
  const running = new Set((await readJobs(home)).filter((j) => j.enabled).map((j) => j.name))
  return crons.flatMap(({ title, prompt, schedule }) => {
    const routine = toRoutine("UTC", {
      name: title,
      prompt,
      schedule: { expr: schedule },
      enabled: true,
    })
    if (!routine) return []
    const { timezone: _, ...workflow } = routine
    return [{ ...workflow, active: running.has(title) }]
  })
}

function toRoutine(timezone: string, job?: z.infer<typeof Job>) {
  const [, minute, hour, days] = job?.schedule.expr.match(/^(\d+) (\d+) (.+)$/) ?? []
  if (!job?.enabled || !minute || !hour) return
  return Routine.safeParse({
    name: job.name,
    prompt: job.prompt.replace(intro(job.name), ""),
    repeat: REPEATS.find((repeat) => DAYS[repeat] === days),
    time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
    timezone: job.timezone || timezone,
  }).data
}
