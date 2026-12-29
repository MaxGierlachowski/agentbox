import type { Location } from "@workspace/cloud-contract"
import { HetznerProvider } from "./hetzner"

/** Our own Proxmox host behind apps/box-runner, which speaks the part of Hetzner's API we use. */
export class ProxmoxProvider extends HetznerProvider {
  override readonly kind = "proxmox"
  override readonly locations: Location[] = ["private"]
  override readonly hasBackups = false

  override async freePlaces() {
    const res = await this.call<{ free?: number; available: boolean }>("GET", "/capacity")
    // A runner from before `free` only says whether there is room.
    return res?.free ?? (res?.available ? 1 : 0)
  }
}
