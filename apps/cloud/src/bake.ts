// Bakes a box image for one agentbox release (cloud.md §8 B6, C7): a server installs the release
// and runs `agentbox up --bake`, which scrubs every per-box identity and powers the server off; the
// powered-off disk becomes a snapshot labelled with the release, which the worker then finds
// (provision.ts pickImage). Run by .github/workflows/box-image.yml.
import { BOX_ROLE_LABEL, IMAGE_ROLE, RELEASE_LABEL, type Server } from "./provider/provider"

export interface BakeProvider {
  create(input: {
    name: string
    serverTypes: string[]
    location: string
    image: string
    labels: Record<string, string>
    userData: string
  }): Promise<Server>
  get(id: string): Promise<Server | null>
  delete(id: string): Promise<void>
  snapshot(id: string, description: string, labels: Record<string, string>): Promise<string>
  imageStatus(id: string): Promise<string>
}

export interface BakeOptions {
  version: string
  location: string
  serverTypes: string[]
  /** install.sh of that release. */
  installUrl: string
  /** How long the install may take before the bake counts as failed. */
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** Only a successful bake powers the server off; a failure leaves it running until the timeout. */
export const bakeUserData = (o: BakeOptions) => `#cloud-config
runcmd:
  - [sh, -c, ${JSON.stringify(`curl -fsSL ${o.installUrl} | AGENTBOX_VERSION=${o.version} AGENTBOX_UP=0 sh && agentbox up --bake && poweroff`)}]
`

export async function bake(p: BakeProvider, o: BakeOptions) {
  const sleep = o.sleep ?? Bun.sleep
  const deadline = Date.now() + (o.timeoutMs ?? 45 * 60_000)
  const server = await p.create({
    name: `bake-${o.version.replaceAll(".", "-")}`,
    serverTypes: o.serverTypes,
    location: o.location,
    image: "ubuntu-24.04",
    labels: { [BOX_ROLE_LABEL]: "bake", [RELEASE_LABEL]: o.version },
    userData: bakeUserData(o),
  })
  try {
    while ((await p.get(server.id))?.status !== "off") {
      if (Date.now() > deadline) throw new Error("the bake did not finish in time")
      await sleep(15_000)
    }
    const image = await p.snapshot(server.id, `agentbox ${o.version}`, {
      [BOX_ROLE_LABEL]: IMAGE_ROLE,
      [RELEASE_LABEL]: o.version,
    })
    while ((await p.imageStatus(image)) !== "available") {
      if (Date.now() > deadline) throw new Error("the snapshot did not become available in time")
      await sleep(15_000)
    }
    return image
  } finally {
    await p.delete(server.id)
  }
}
