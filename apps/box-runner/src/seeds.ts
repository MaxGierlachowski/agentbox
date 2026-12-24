const TTL_MS = 30 * 60_000

/**
 * cloud-init seeds, in memory only: they hold the claim and callback token of a box. The random
 * path is the secret; a box fetches its seed within seconds of its first boot.
 */
export class Seeds {
  private readonly seeds = new Map<string, { userData: string; expiresAt: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  add(userData: string) {
    for (const [id, seed] of this.seeds) if (seed.expiresAt < this.now()) this.seeds.delete(id)
    const id = crypto.randomUUID().replaceAll("-", "")
    this.seeds.set(id, { userData, expiresAt: this.now() + TTL_MS })
    return id
  }

  get(id: string) {
    const seed = this.seeds.get(id)
    return seed && seed.expiresAt >= this.now() ? seed.userData : null
  }
}

/**
 * Runs once next to the control plane's user data. The seed is gone after the first boot, so
 * cloud-init must not look for it again on the next one.
 */
export const vendorData = (sshKey?: string) =>
  [
    "#!/bin/sh",
    "touch /etc/cloud/cloud-init.disabled",
    ...(sshKey ? [`echo '${sshKey}' >> /home/ubuntu/.ssh/authorized_keys`] : []),
    "apt-get update -q && apt-get install -yq qemu-guest-agent && systemctl start qemu-guest-agent",
    "",
  ].join("\n")
