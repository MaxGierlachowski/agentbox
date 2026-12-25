import { z } from "zod"
import {
  MAX_ASSISTANTS,
  MAX_ROUTINES,
  REPEATS,
  type Repeat,
  TEMPLATE_ROLES,
  type TemplateRole,
} from "./ready-templates"

const ROLE_IDS = Object.keys(TEMPLATE_ROLES) as [TemplateRole, ...TemplateRole[]]
const REPEAT_IDS = Object.keys(REPEATS) as [Repeat, ...Repeat[]]

/** What a team can write itself. The box gets a copy when it is built (docs/cloud-box.md). */
export const TemplateInput = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(40, "Use up to 40 characters."),
  description: z.string().trim().max(120, "Use up to 120 characters."),
  roles: z
    .array(z.enum(ROLE_IDS))
    .min(1, "Pick at least one kind of work.")
    .max(3, "Pick up to 3."),
  /** How Ace works on this box, in plain words. */
  instructions: z.string().trim().max(2000, "Use up to 2000 characters."),
  /** Extra assistants next to Ace, each with a job of its own. */
  assistants: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Name every assistant.").max(40, "Use up to 40 characters."),
        purpose: z
          .string()
          .trim()
          .min(1, "Say what every assistant does.")
          .max(300, "Use up to 300 characters."),
      }),
    )
    .max(MAX_ASSISTANTS, `Add up to ${MAX_ASSISTANTS} assistants.`),
  /** What Ace does on its own once the box is set up. */
  routines: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Name every routine.").max(40, "Use up to 40 characters."),
        prompt: z
          .string()
          .trim()
          .min(1, "Say what Ace does.")
          .max(500, "Use up to 500 characters."),
        repeat: z.enum(REPEAT_IDS),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time."),
        timezone: z
          .string()
          .regex(/^[\w+-]+(\/[\w+-]+)*$/)
          .max(60),
      }),
    )
    .max(MAX_ROUTINES, `Add up to ${MAX_ROUTINES} routines.`)
    .default([]),
  firstTask: z.string().trim().max(500, "Use up to 500 characters."),
})
export type TemplateInput = z.infer<typeof TemplateInput>

export const Template = TemplateInput.extend({ id: z.string() })
export type Template = z.infer<typeof Template>
