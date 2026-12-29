import type { BackendId, BoxSize, Location } from "@workspace/cloud-contract"

export type ServerStatus =
  | "initializing"
  | "starting"
  | "running"
  | "stopping"
  | "off"
  | "deleting"
  | "unknown"

export interface Server {
  id: string
  status: ServerStatus
  labels: Record<string, string>
  /** Daily backups are on. */
  backups: boolean
}

/** A copy of the whole disk of one server; it goes away with the server. */
export interface ServerBackup {
  id: string
  createdAt: number
}

export interface CreateServerInput {
  boxId: string
  name: string
  location: Location
  size: BoxSize
  userData: string
}

/** There is no room for another server right now. */
export class NoCapacityError extends Error {}

/** The adapter of one backend (registry: backends.ts). Calls are idempotent where the provider allows it; errors throw. */
export interface BoxProvider {
  readonly kind: BackendId
  /** Where it can build servers, the preselected one first. */
  readonly locations: Location[]
  /** How many more servers of this kind fit: asked before a customer pays for one. */
  freePlaces(size: BoxSize, location: Location): Promise<number>
  /** Throws NoCapacityError when there is no room. */
  create(input: CreateServerInput): Promise<Server>
  /** null when the server does not exist (any more). */
  get(id: string): Promise<Server | null>
  start(id: string): Promise<void>
  /** Asks the system to shut down; it may take a while or be ignored. */
  stop(id: string): Promise<void>
  /** Cuts the power. */
  powerOff(id: string): Promise<void>
  destroy(id: string): Promise<void>
  /** False when this provider cannot make backups. */
  readonly hasBackups: boolean
  enableBackups(id: string): Promise<void>
  /** Newest first, only finished ones. */
  listBackups(id: string): Promise<ServerBackup[]>
  /** Overwrites the disk with the backup and boots from it. */
  restore(id: string, backupId: string): Promise<void>
  listByLabel(labels: Record<string, string>): Promise<Server[]>
}

export const ROLE_LABEL = "agentbox-role"
export const BOX_LABEL = "agentbox-box-id"

/** Which control plane a server belongs to, when several share one provider account. */
export const ENV_LABEL = "agentbox-env"

export const boxLabels = (boxId: string) => ({ [ROLE_LABEL]: "box", [BOX_LABEL]: boxId })

/** Hetzner server type per box size: the only place that maps sizes to provider plans. */
export const SERVER_TYPES: Record<BoxSize, string> = {
  standard: "cx33",
  lite: "cx23",
}

/** Without a prepared image (`HCLOUD_IMAGE`, `PROXMOX_IMAGE`): plain Ubuntu, the installer brings the rest. */
export const BASE_IMAGE = "ubuntu-24.04"
