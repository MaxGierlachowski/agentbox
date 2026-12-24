import { existsSync, readFileSync } from "node:fs"
import { z } from "zod"

/** Hosted box settings from `/etc/agentbox/cloud.toml`, written by cloud-init (ADR 0016). */
export interface CloudConfig {
  enabled: boolean
  boxId: string
  /** Control plane origin; the claim token's `iss` must equal it. */
  controlPlane: string
  /** Control plane Ed25519 public key, base64url (JWK `x`). */
  publicKey: string
  /** The edge's identity key and iroh endpoint id; empty until the edge exists. */
  edge: { publicKey: string; endpointId: string }
  callback: { url: string; token: string } | null
  /** One Claude sign in may run Ace too. Off for customers until Anthropic agrees in writing. */
  planForAce: boolean
}

/** https, or http on loopback for a local control plane in development. */
const Url = z.url().refine((u) => {
  const { protocol, hostname } = new URL(u)
  return protocol === "https:" || ["localhost", "127.0.0.1"].includes(hostname)
}, "must be https")

const File = z.object({
  cloud: z.object({
    enabled: z.boolean().default(false),
    box_id: z.string().min(1).max(128),
    control_plane: Url,
    public_key: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "must be a base64url Ed25519 key"),
    plan_for_ace: z.boolean().default(false),
  }),
  edge: z
    .object({ public_key: z.string().default(""), endpoint_id: z.string().default("") })
    .default({ public_key: "", endpoint_id: "" }),
  callback: z.object({ url: Url, token: z.string().min(16).max(512) }).optional(),
})

/** Null when the file is missing (self-hosted). Throws on a malformed file instead of guessing. */
export function readCloudConfig(file: string): CloudConfig | null {
  if (!existsSync(file)) return null
  const parsed = File.safeParse(Bun.TOML.parse(readFileSync(file, "utf8")))
  if (!parsed.success)
    throw new Error(
      `${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    )
  const { cloud, edge, callback } = parsed.data
  return {
    enabled: cloud.enabled,
    boxId: cloud.box_id,
    controlPlane: cloud.control_plane,
    publicKey: cloud.public_key,
    edge: { publicKey: edge.public_key, endpointId: edge.endpoint_id },
    callback: callback ?? null,
    planForAce: cloud.plan_for_ace,
  }
}

/** Cloud mode is on only with `[cloud] enabled = true`. */
export const cloudMode = (cloud: CloudConfig | null): cloud is CloudConfig =>
  cloud?.enabled === true
