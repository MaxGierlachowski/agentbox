/** Installer for boxes until release snapshots exist (docs/HANDOFF.md). */
export const INSTALL_URL = "https://maxgierlachowski.github.io/agentbox/install.sh"

export interface CloudInitInput {
  boxId: string
  appUrl: string
  /** Signed claim token (JWT). */
  claimToken: string
  /** Control plane Ed25519 public key, base64url (JWK `x`), pinned on the box. */
  claimPublicKey: string
  callbackToken: string
  /** The edge's iroh endpoint id and public key; empty until the edge exists. */
  edgeEndpointId: string
  edgePublicKey: string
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

/**
 * User data for a new box (cloud.md §6.1): writes `/etc/agentbox/cloud.toml` and
 * `/run/agentbox/claim.jwt`, installs agentbox and runs `agentbox up --claim-token`.
 * Nothing secret besides the single-use claim token and the per-box callback token.
 */
export function buildCloudInit(input: CloudInitInput): string {
  const boxId = safe("boxId", input.boxId)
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

  const up = ["agentbox", "up", "--claim-token", "/run/agentbox/claim.jwt"]
  if (edgeId) up.push("--trusted-device", edgeId)

  return [
    "#cloud-config",
    "write_files:",
    "  - path: /etc/agentbox/cloud.toml",
    "    owner: root:root",
    '    permissions: "0600"',
    "    content: |",
    indent(toml, 6),
    "  - path: /run/agentbox/claim.jwt",
    "    owner: root:root",
    '    permissions: "0600"',
    `    content: "${claim}"`,
    "runcmd:",
    `  - [sh, -c, "curl -fsSL ${installUrl} | sh"]`,
    `  - [${up.join(", ")}]`,
    '  - [sh, -c, "rm -f /run/agentbox/claim.jwt /var/lib/cloud/instance/user-data.txt*"]',
    "",
  ].join("\n")
}
