// The cloud side of a hosted box: /etc/agentbox/cloud.toml, the first-boot cloud-init and the
// box's status report (cloud.md §6).
import { z } from "zod"

export const CLOUD_TOML = "/etc/agentbox/cloud.toml"
export const CLAIM_TOKEN_FILE = "/run/agentbox/claim.jwt"
export const CALLBACK_TOKEN_FILE = "/run/agentbox/callback.token"
/** Seconds between two reports when nothing changed. */
export const REPORT_INTERVAL = 300

export const CloudConfig = z.object({
  cloud: z.object({
    enabled: z.boolean(),
    box_id: z.string().min(1),
    /** Control plane keys that sign claim tokens (two during a rotation). */
    claim_public_keys: z.array(z.string()).min(1),
  }),
  edge: z.object({
    /** The edge's iroh endpoint id: the only device that may send edge identities. */
    endpoint_id: z.string().min(1),
    public_keys: z.array(z.string()).min(1),
  }),
  callback: z.object({ url: z.url() }),
})
export type CloudConfig = z.infer<typeof CloudConfig>

export const parseCloudToml = (text: string) => CloudConfig.parse(Bun.TOML.parse(text))

const q = (s: string) => JSON.stringify(s)
const list = (a: string[]) => `[${a.map(q).join(", ")}]`

export function renderCloudToml(c: CloudConfig) {
  return [
    "[cloud]",
    `enabled = ${c.cloud.enabled}`,
    `box_id = ${q(c.cloud.box_id)}`,
    `claim_public_keys = ${list(c.cloud.claim_public_keys)}`,
    "",
    "[edge]",
    `endpoint_id = ${q(c.edge.endpoint_id)}`,
    `public_keys = ${list(c.edge.public_keys)}`,
    "",
    "[callback]",
    `url = ${q(c.callback.url)}`,
    "",
  ].join("\n")
}

/** What a box reports to `callback.url` (bearer: the per-box callback token). */
export const BoxReport = z.object({
  box_id: z.string(),
  version: z.string(),
  healthy: z.boolean(),
  onboarding_complete: z.boolean(),
  endpoint_id: z.string(),
})
export type BoxReport = z.infer<typeof BoxReport>

export interface UserData {
  config: CloudConfig
  claimToken: string
  callbackToken: string
  /** Baked image: agentbox is installed. Otherwise the install script runs first. */
  installUrl?: string
}

const indent = (text: string) =>
  text
    .split("\n")
    .map((l) => `      ${l}`)
    .join("\n")

/** `#cloud-config` user data for a new box. The tokens are deleted by `agentbox up`. */
export function renderUserData(u: UserData) {
  const file = (path: string, content: string, perm: string) =>
    `  - path: ${path}\n    permissions: "${perm}"\n    content: |\n${indent(content)}`
  const up = `agentbox up --claim-token ${CLAIM_TOKEN_FILE} --trusted-device ${u.config.edge.endpoint_id}`
  const run = u.installUrl ? `curl -fsSL ${q(u.installUrl)} | AGENTBOX_UP=0 sh && ${up}` : up
  return [
    "#cloud-config",
    "write_files:",
    file(CLOUD_TOML, renderCloudToml(u.config), "0644"),
    file(CLAIM_TOKEN_FILE, u.claimToken, "0600"),
    file(CALLBACK_TOKEN_FILE, u.callbackToken, "0600"),
    "runcmd:",
    `  - [sh, -c, ${q(run)}]`,
    "",
  ].join("\n")
}
