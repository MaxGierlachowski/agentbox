import { z } from "zod"

const HEX_KEY = /^[0-9a-f]{64}$/i
/** compose.yml hands over variables that are not set as empty ones. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => value || undefined, schema)

const Env = z.object({
  PORT: optional(z.coerce.number().default(8793)),
  BOX_ID: z.string("is missing").trim().regex(HEX_KEY, "is not the ID of a box"),
  /** Opens the two ways to sign in on the box and nothing else. */
  BOX_KEY: z.string("is missing").trim().regex(HEX_KEY, "is not a key from the settings of a box"),
  /** Only when the box uses a relay of its own. */
  RELAY_URL: optional(z.url("is not an address like https://relay.example.com").optional()),
  RELAY_TOKEN: optional(z.string().trim().optional()),
  /** Where `/` leads to. */
  WEB_APP_URL: optional(
    z.url("is not an address").default("https://maxgierlachowski.github.io/agentbox-ui/app"),
  ),
})
export type Config = z.infer<typeof Env>

/** Throws with one line per setting, without its value: one of them is a key. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.safeParse(env)
  if (parsed.success) return parsed.data
  throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("\n"))
}
