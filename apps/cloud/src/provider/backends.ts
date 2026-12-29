import type { BackendId } from "@workspace/cloud-contract"
import type { Db } from "@workspace/cloud-db"
import type { Config } from "../env"
import type { Fetch } from "../lib/fetch"
import { FakeProvider } from "./fake"
import { HetznerProvider } from "./hetzner"
import { ProxmoxProvider } from "./proxmox"
import type { BoxProvider } from "./types"

export type Backends = Map<BackendId, BoxProvider>

interface Tools {
  cfg: Config
  db: Db
  http: Fetch
  now: () => number
}

/**
 * One adapter per backend; null while its settings are missing. For another cloud: add its id to
 * BACKEND_IDS, implement BoxProvider and register it here.
 */
const ADAPTERS: Record<BackendId, (tools: Tools) => BoxProvider | null> = {
  fake: ({ db, now }) => new FakeProvider(db, now),
  hetzner: ({ cfg, http }) =>
    cfg.hetzner &&
    new HetznerProvider(cfg.hetzner.token, http, undefined, environment(cfg), cfg.hetzner.image),
  proxmox: ({ cfg, http }) =>
    cfg.proxmox &&
    new ProxmoxProvider(
      cfg.proxmox.token,
      http,
      cfg.proxmox.api,
      environment(cfg),
      cfg.proxmox.image,
    ),
}

const environment = (cfg: Config) => new URL(cfg.appUrl).hostname

/** The backends of `BACKENDS` that are set up. */
export function openBackends(tools: Tools): Backends {
  const backends: Backends = new Map()
  for (const id of tools.cfg.backends) {
    const provider = ADAPTERS[id](tools)
    if (provider) backends.set(id, provider)
  }
  return backends
}
