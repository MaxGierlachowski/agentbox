import { z } from "zod"
import { createGate } from "./gate"

const env = z
  .object({
    PORT: z.coerce.number().default(8792),
    /** Origins of the control planes, comma separated: production and staging share the relay. */
    CONTROL_PLANES: z
      .string()
      .transform((list) => list.split(",").map((url) => new URL(url.trim()).origin)),
    KNOWN_FILE: z.string().default("/data/known.json"),
  })
  .parse(process.env)

const gate = createGate({ controlPlanes: env.CONTROL_PLANES, file: env.KNOWN_FILE })
Bun.serve({ port: env.PORT, fetch: gate.fetch })
console.log(`relay gate on :${env.PORT} for ${env.CONTROL_PLANES.join(", ")}`)
