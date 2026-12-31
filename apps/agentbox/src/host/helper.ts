import type { Relay } from "@workspace/contract"
import { execOk } from "../exec"

/**
 * Root actions the service user may trigger, through
 * `/etc/sudoers.d/agentbox`: `agentbox ALL=(root) NOPASSWD: /usr/local/bin/agentbox host apply *`.
 * `host apply` only accepts the fixed action ids below, never free-form commands.
 */
export type HostAction =
  | {
      action: "restart"
      unit: "hermes" | "hermes-ui" | "paseo" | "chrome" | "kasmvnc" | "caddy" | "iroh"
    }
  | { action: "reload"; unit: "caddy" }
  | { action: "restart-idle"; unit: "hermes" }
  | { action: "restart-outdated" }
  | { action: "claude-rules" }
  | { action: "relay"; relay: Relay | null }
  | { action: "door"; domain: string | null }
  | { action: "cli"; ids: string[] }
  | { action: "update"; version: string }

export function hostActionArgs(a: HostAction): string[] {
  switch (a.action) {
    case "restart":
    case "reload":
    case "restart-idle":
      return [a.action, a.unit]
    case "restart-outdated":
    case "claude-rules":
      return [a.action, "all"]
    case "relay":
      return [a.action, "iroh"]
    case "door":
      return [a.action, a.domain ?? "off"]
    case "cli":
      return ["cli", a.ids.join(",")]
    case "update":
      return ["update", a.version]
  }
}

export async function hostApply(a: HostAction, onLine?: (line: string) => void) {
  return execOk(["sudo", "-n", "/usr/local/bin/agentbox", "host", "apply", ...hostActionArgs(a)], {
    timeoutMs: 15 * 60_000,
    stdin: a.action === "relay" ? JSON.stringify(a.relay) : undefined,
    onLine: onLine ? (l) => onLine(l) : undefined,
  })
}
