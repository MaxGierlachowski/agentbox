import type { ServiceStatus } from "@workspace/contract"
import { type Text, t } from "./i18n"

/** Plain names for the box's services; the systemd unit names stay out of the UI. */
const FRIENDLY: Record<string, { name: Text; description: Text }> = {
  config: { name: "The box itself", description: "This page and the settings of the box" },
  caddy: { name: "Web access", description: "Serves the box over HTTPS on your network" },
  iroh: { name: "Remote access", description: "Encrypted link for your paired devices" },
  hermes: { name: "Ace", description: "Your AI assistant" },
  "hermes-ui": { name: "Agentbox", description: "The chat app" },
  paseo: { name: "Coding agents", description: "Runs Claude Code tasks for Ace" },
  kasmvnc: { name: "Browser view", description: "Streams the box's browser to your screen" },
  chrome: { name: "Browser", description: "The box's Chrome, shared with your agents" },
  browser: { name: "Browser", description: "The box's Chrome and its live view" },
}

export function serviceName(s: Pick<ServiceStatus, "id" | "label">) {
  const known = FRIENDLY[s.id]
  return known
    ? { name: t(known.name), description: t(known.description) }
    : { name: s.label, description: "" }
}
