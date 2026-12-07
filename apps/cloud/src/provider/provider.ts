// Where box VMs come from (ADR 0015). One interface, Hetzner in production, a fake in tests.

export const BOX_ROLE_LABEL = "agentbox-role"
export const BOX_ID_LABEL = "agentbox-box-id"
export const IMAGE_ROLE = "image"
export const RELEASE_LABEL = "agentbox-release"

export type ServerStatus =
  | "initializing"
  | "starting"
  | "running"
  | "stopping"
  | "off"
  | "deleting"
  | "migrating"
  | "rebuilding"
  | "unknown"

export interface Server {
  id: string
  name: string
  status: ServerStatus
  labels: Record<string, string>
  ipv4: string | null
  createdAt: Date
}

export interface CreateServer {
  name: string
  /** Candidates in order of preference; the first one available in the location wins. */
  serverTypes: string[]
  location: string
  /** Snapshot id or image name. */
  image: string
  labels: Record<string, string>
  userData: string
}

/** Averages over a window: Hetzner's cpu metric (100 per vCPU) and outbound bytes per second. */
export interface Usage {
  cpu: number
  egressBytesPerSecond: number
}

export interface BoxProvider {
  create(input: CreateServer): Promise<Server>
  /** Null when the server does not exist (any more). */
  get(id: string): Promise<Server | null>
  /** Every server carrying all of these labels. */
  list(labels: Record<string, string>): Promise<Server[]>
  powerOn(id: string): Promise<void>
  /** Graceful shutdown. */
  powerOff(id: string): Promise<void>
  /** Idempotent: deleting a server that is gone is fine. */
  delete(id: string): Promise<void>
  /** Newest available snapshot carrying all of these labels. */
  findImage(labels: Record<string, string>): Promise<string | null>
  /** Average usage over the last `seconds`; null without data points yet. */
  usage(id: string, seconds: number): Promise<Usage | null>
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 0,
  ) {
    super(message)
    this.name = "ProviderError"
  }
}
