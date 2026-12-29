/**
 * Plain plan constants without zod, so the panel can import them without pulling zod into every
 * page: `@workspace/cloud-contract/constants`. `domain.ts` builds its schemas from these.
 */

/** Where boxes can run. `fake` only simulates servers. */
export const BACKEND_IDS = ["fake", "hetzner", "proxmox"] as const
export type BackendId = (typeof BACKEND_IDS)[number]

export const BACKEND_NAMES: Record<BackendId, string> = {
  fake: "Simulation",
  hetzner: "Hetzner",
  proxmox: "Proxmox",
}

export const LOCATION_IDS = ["fsn1", "nbg1", "hel1", "private"] as const
export type Location = (typeof LOCATION_IDS)[number]

export const LOCATIONS: Record<Location, { city: string; country: string | null }> = {
  fsn1: { city: "Falkenstein", country: "DE" },
  nbg1: { city: "Nuremberg", country: "DE" },
  hel1: { city: "Helsinki", country: "FI" },
  /** Our own host, which has no locations to choose from. */
  private: { city: "Private server", country: null },
}

export const SIZE_IDS = ["standard", "lite"] as const
export type BoxSize = (typeof SIZE_IDS)[number]

export const SIZES: Record<
  BoxSize,
  { vcpu: number; ramGb: number; diskGb: number; priceEur: number; available: boolean }
> = {
  standard: { vcpu: 4, ramGb: 8, diskGb: 80, priceEur: 29, available: true },
  lite: { vcpu: 2, ramGb: 4, diskGb: 40, priceEur: 15, available: false },
}

export const TRIAL_DAYS = 7
export const MAX_BOXES = 3
export const MAX_TRIAL_BOXES = 1
/** People besides the owner, open invitations included. */
export const MAX_TEAM_MEMBERS = 10
/** Own templates of a team. */
export const MAX_TEMPLATES = 30

/** Box names become `<slug>.box.<domain>`: lowercase, 3 to 32 chars, no leading or trailing dash. */
export const BOX_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/

/** Header with the id of the team a panel page shows; orders for another one are refused. */
export const TEAM_HEADER = "x-agentbox-team"
