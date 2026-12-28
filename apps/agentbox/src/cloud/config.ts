import { existsSync, readFileSync } from "node:fs"
import { RoleId } from "@workspace/contract"
import { z } from "zod"
import { Routine } from "../hermes/routines"

/** What the box was ordered for: a start for the setup, everything can be changed later. */
export interface BoxTemplate {
  name: string
  roles: RoleId[]
  /** How Ace works on this box; becomes a section of its instructions. */
  instructions: string
  /** Extra assistants to create next to Ace. */
  assistants: { name: string; purpose: string }[]
  /** What Ace does on its own once the setup is done. */
  routines: Routine[]
  firstTask: string
}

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
  /** Automatic updates are on until the owner turns them off. */
  autoUpdate: boolean
  template: BoxTemplate | null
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
    auto_update: z.boolean().default(false),
    /** JSON as base64url. */
    template: z.string().default(""),
  }),
  edge: z
    .object({ public_key: z.string().default(""), endpoint_id: z.string().default("") })
    .default({ public_key: "", endpoint_id: "" }),
  callback: z.object({ url: Url, token: z.string().min(16).max(512) }).optional(),
})

const Template = z.object({
  name: z.string().min(1).max(40),
  // Skips roles a newer control plane may know.
  roles: z
    .array(z.string())
    .transform((ids) => ids.filter((id): id is RoleId => RoleId.safeParse(id).success)),
  instructions: z.string().max(2000),
  assistants: z
    .array(z.object({ name: z.string().min(1).max(40), purpose: z.string().max(300) }))
    .max(3)
    .default([]),
  // Skips a schedule a newer control plane may know.
  routines: z
    .array(z.unknown())
    .default([])
    .transform((all) => all.flatMap((r) => Routine.safeParse(r).data ?? [])),
  first_task: z.string().max(500),
})

/** Null for an empty or unreadable one: the setup then asks as usual. */
function readTemplate(encoded: string): BoxTemplate | null {
  if (!encoded) return null
  try {
    const json = Buffer.from(encoded, "base64url").toString("utf8")
    const { first_task, ...rest } = Template.parse(JSON.parse(json))
    return { ...rest, firstTask: first_task }
  } catch {
    return null
  }
}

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
    autoUpdate: cloud.auto_update,
    template: readTemplate(cloud.template),
  }
}

/** Cloud mode is on only with `[cloud] enabled = true`. */
export const cloudMode = (cloud: CloudConfig | null): cloud is CloudConfig =>
  cloud?.enabled === true
