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

export function schedule({ repeat, time }: Pick<Routine, "repeat" | "time">) {
  const [hour, minute] = time.split(":").map(Number)
  return `${minute} ${hour} ${DAYS[repeat]}`
}

/** Their results land in the inbox of the app. One that fails does not stop the others. */
export async function createRoutines(hermes: Pick<Hermes, "runOk">, routines: Routine[]) {
  for (const r of routines) {
    // `=` and the leading words keep text that starts with a dash from being read as an option.
    const options = [`--name=${r.name}`, "--deliver=local", `--timezone=${r.timezone}`]
    const prompt = `Routine "${r.name}": ${r.prompt}`
    await hermes
      .runOk(["cron", "create", ...options, schedule(r), prompt], { timeoutMs: 60_000 })
      .catch((err) =>
        log.warn({ name: r.name, err: (err as Error).message.slice(0, 200) }, "routine failed"),
      )
  }
}
