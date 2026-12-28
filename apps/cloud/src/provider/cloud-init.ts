import type { TemplateInput } from "@workspace/cloud-contract"
import { base64url } from "jose"

/** Installer for boxes until release snapshots exist (docs/HANDOFF.md). */
export const INSTALL_URL = "https://maxgierlachowski.github.io/agentbox/install.sh"

/** The box's service user and uid (packages/providers install scripts, AGENTBOX_UID default). */
const SVC_USER = "agentbox"
const SVC_UID = 10001

export interface CloudInitInput {
  boxId: string
  /** Box name, also its host name: the box shows it in its own console. */
  name: string
  appUrl: string
  /** Signed claim token (JWT). */
  claimToken: string
  /** Control plane Ed25519 public key, base64url (JWK `x`), pinned on the box. */
  claimPublicKey: string
  callbackToken: string
  /** The edge's iroh endpoint id and public key; empty until the edge exists. */
  edgeEndpointId: string
  edgePublicKey: string
  planForAce: boolean
  template: TemplateInput | null
  installUrl?: string
}

const SAFE = /^[A-Za-z0-9._~:/@+=-]*$/

/** Every value lands in TOML and YAML: allow only token/URL characters, never quotes or newlines. */
function safe(name: string, value: string): string {
  if (!SAFE.test(value)) throw new Error(`cloud-init: ${name} contains unsupported characters`)
  return value
}

const indent = (text: string, spaces: number) =>
  text
    .split("\n")
    .map((line) => (line ? " ".repeat(spaces) + line : line))
    .join("\n")

/** Free text cannot break out of TOML or YAML as base64url. Keys: docs/cloud-box.md. */
const encodeTemplate = ({ description: _, firstTask, ...rest }: TemplateInput) =>
  base64url.encode(JSON.stringify({ ...rest, first_task: firstTask }))

/**
 * User data for a new box (cloud.md §6.1): writes `/etc/agentbox/cloud.toml` and
 * `/run/agentbox/claim.jwt`, installs agentbox and runs `agentbox up --claim-token`.
 * Nothing secret besides the single-use claim token and the per-box callback token.
 */
export function buildCloudInit(input: CloudInitInput): string {
  const boxId = safe("boxId", input.boxId)
  const name = safe("name", input.name)
  const appUrl = safe("appUrl", input.appUrl)
  const claim = safe("claimToken", input.claimToken)
  const publicKey = safe("claimPublicKey", input.claimPublicKey)
  const callbackToken = safe("callbackToken", input.callbackToken)
  const edgeId = safe("edgeEndpointId", input.edgeEndpointId)
  const edgeKey = safe("edgePublicKey", input.edgePublicKey)
  const installUrl = safe("installUrl", input.installUrl ?? INSTALL_URL)

  const toml = [
    "[cloud]",
    "enabled = true",
    `box_id = "${boxId}"`,
    `control_plane = "${appUrl}"`,
    `public_key = "${publicKey}"`,
    // Only new boxes get this: on older ones automatic updates stay as they are.
    "auto_update = true",
    // Only when on: releases before rc.9 do not need to know the key.
    ...(input.planForAce ? ["plan_for_ace = true"] : []),
    // Releases before rc.10 ignore it.
    ...(input.template ? [`template = "${encodeTemplate(input.template)}"`] : []),
    "",
    "[edge]",
    `public_key = "${edgeKey}"`,
    `endpoint_id = "${edgeId}"`,
    "",
    "[callback]",
    `url = "${appUrl}/api/box/callback"`,
    `token = "${callbackToken}"`,
    "",
  ].join("\n")

  // Best effort: `agentbox up` prints "  … <step>" when a step starts, the panel shows the latest one.
  const progress = [
    "#!/bin/sh",
    `url="${appUrl}/api/box/callback"`,
    'last=""',
    'while [ -e "$0" ]; do',
    "  step=$(tr '\\r' '\\n' </var/log/cloud-init-output.log |",
    "    sed -n 's/^  … \\([A-Za-z0-9 .,()+-]*\\).*/\\1/p' | tail -n 1 | cut -c1-80)",
    // Before `agentbox up` runs, the installer still downloads.
    '  [ -n "$step" ] || step="Downloading Agentbox"',
    '  if [ "$step" != "$last" ]; then',
    `    printf '{"box_id":"${boxId}","step":"%s"}' "$step" |`,
    '      curl -fsS -m 10 -H @/run/agentbox/progress.header -d @- "$url" && last=$step',
    "  fi",
    "  sleep 3",
    "done",
    "",
  ].join("\n")
  const header = `Authorization: Bearer ${callbackToken}\nContent-Type: application/json\n`

  const up = ["agentbox", "up", "--claim-token", "/run/agentbox/claim.jwt"]
  if (edgeId) up.push("--trusted-device", edgeId)

  return [
    "#cloud-config",
    `hostname: "${name}"`,
    "manage_etc_hosts: true",
    // write_files runs before cloud-init's users module: create the service user (same uid and
    // flags as the install scripts, which then find it) so cloud.toml can belong to its group.
    "bootcmd:",
    `  - [sh, -c, "id ${SVC_USER} >/dev/null 2>&1 || useradd --uid ${SVC_UID} --create-home --shell /bin/bash ${SVC_USER}"]`,
    "write_files:",
    "  - path: /etc/agentbox/cloud.toml",
    // Same owner and mode `agentbox up` enforces: the service reads the callback settings.
    `    owner: root:${SVC_USER}`,
    '    permissions: "0640"',
    "    content: |",
    indent(toml, 6),
    "  - path: /run/agentbox/claim.jwt",
    "    owner: root:root",
    '    permissions: "0600"',
    `    content: "${claim}"`,
    "  - path: /run/agentbox/progress.sh",
    '    permissions: "0700"',
    "    content: |",
    indent(progress, 6),
    "  - path: /run/agentbox/progress.header",
    '    permissions: "0600"',
    "    content: |",
    indent(header, 6),
    "runcmd:",
    '  - [sh, -c, "nohup sh /run/agentbox/progress.sh >/dev/null 2>&1 &"]',
    `  - [sh, -c, "curl -fsSL --retry 5 --retry-all-errors -o /run/agentbox/install.sh ${installUrl} && sh /run/agentbox/install.sh"]`,
    `  - [${up.join(", ")}]`,
    '  - [sh, -c, "rm -f /run/agentbox/claim.jwt /run/agentbox/install.sh /run/agentbox/progress.* /var/lib/cloud/instance/user-data.txt*"]',
    "",
  ].join("\n")
}
