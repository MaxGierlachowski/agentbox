import { z } from "zod"

const Env = z.object({
  PORT: z.coerce.number().default(8791),
  /** Origin of the panel (the Worker's APP_URL): issuer of the tickets, and where to sign in. */
  APP_URL: z.url(),
  /** The Worker's BOX_DOMAIN. Boxes are `<name>.<BOX_DOMAIN>`, the domain itself is the edge. */
  BOX_DOMAIN: z.string().regex(/^[a-z0-9.-]+$/),
  /** Public half of the Worker's CLAIM_SIGNING_KEY (JWK `x`). */
  CONTROL_PLANE_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  /** Every key of the edge is derived from this (`openssl rand -hex 32`). It opens every box. */
  EDGE_SECRET: z.string().min(43),
})

export type Config = z.infer<typeof Env>

export const loadConfig = (env: Record<string, string | undefined>) => {
  const cfg = Env.parse(env)
  return { ...cfg, APP_URL: new URL(cfg.APP_URL).origin }
}
