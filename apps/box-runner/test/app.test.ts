import { beforeEach, describe, expect, test } from "bun:test"
import { HetznerProvider } from "../../cloud/src/provider/hetzner"
import { NoCapacityError } from "../../cloud/src/provider/types"
import { createApp } from "../src/app"
import { loadConfig } from "../src/config"

const token = "runner-token-with-at-least-32-characters"
const cfg = loadConfig({
  PUBLIC_URL: "https://runner.test",
  RUNNER_TOKEN: token,
  PROXMOX_URL: "https://pve.test:8006",
  PROXMOX_TOKEN: "agentbox@pve!runner=secret",
  SSH_PUBLIC_KEY: "ssh-ed25519 AAAA max@laptop",
  MAX_BOXES: "1",
})

interface FakeVm {
  pool: string
  status: string
  template?: boolean
  config: Record<string, string>
}

/** Just enough Proxmox: VM 100 is somebody else's, 9001 is taken outside the pool. */
let vms: Map<number, FakeVm>
let failStart = false
let clonedFrom = 0
/** Destroyed between the list and the read. */
let vanished: number | null = null
let brokenConfig = false

const proxmox = async (url: string, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(url)
  const path = pathname.replace("/api2/json", "")
  const params = Object.fromEntries((init?.body as URLSearchParams | undefined) ?? [])
  const ok = (data: unknown) => Response.json({ data })
  if (path === "/cluster/resources")
    return ok(
      [...vms].map(([vmid, { pool, template }]) => ({ vmid, pool, template: template ? 1 : 0 })),
    )
  if (path === "/cluster/nextid") {
    const id = Number(searchParams.get("vmid"))
    return vms.has(id) ? new Response("", { status: 400 }) : ok(String(id))
  }
  if (path.includes("UPID%3Ashutdown")) return ok({ status: "running" })
  if (path.includes("/tasks/")) return ok({ status: "stopped", exitstatus: "OK" })
  const [, id = "", action = ""] = path.match(/^\/nodes\/proxmox\/qemu\/(\d+)\/?(.*)$/) ?? []
  const vm = vms.get(Number(id)) as FakeVm
  if (Number(id) === vanished)
    return new Response("", {
      status: 500,
      statusText: `Configuration file 'nodes/proxmox/qemu-server/${id}.conf' does not exist`,
    })
  if (brokenConfig && action === "config") return new Response("", { status: 500 })
  if (action === "clone") clonedFrom = Number(id)
  if (action === "clone")
    vms.set(Number(params.newid), {
      pool: params.pool as string,
      status: "stopped",
      config: { description: params.description as string },
    })
  if (action === "config" && init?.method === "GET") return ok(vm.config)
  if (action === "config") Object.assign(vm.config, params)
  if (action === "status/current") return ok({ status: vm.status })
  if (action === "status/start") {
    if (failStart) return new Response("", { status: 500 })
    vm.status = "running"
  }
  if (action === "status/stop" || action === "status/shutdown") vm.status = "stopped"
  if (action === "status/shutdown") return ok("UPID:shutdown")
  if (init?.method === "DELETE") vms.delete(Number(id))
  return ok("UPID:task")
}

let app: ReturnType<typeof createApp>
let provider: HetznerProvider

beforeEach(() => {
  failStart = false
  vanished = null
  brokenConfig = false
  vms = new Map([
    [100, { pool: "", status: "running", config: {} }],
    [9000, { pool: cfg.PROXMOX_POOL, status: "stopped", template: true, config: {} }],
    [9001, { pool: "", status: "running", config: {} }],
  ])
  app = createApp(cfg, proxmox)
  // The control plane's real client, so both sides of the API stay in step.
  provider = new HetznerProvider(
    token,
    async (url, init) => app.request(String(url), init),
    "https://runner.test/v1",
  )
})

const input = {
  boxId: "box_x",
  name: "demo",
  location: "nbg1",
  size: "standard",
  userData: "#cloud-config\n",
} as const

const seedUrl = (vm: FakeVm | undefined) =>
  atob(vm?.config.smbios1?.split("serial=")[1] ?? "").replace("ds=nocloud;s=", "")

describe("box runner behind the control plane's Hetzner client", () => {
  test("creates, finds, stops, starts and destroys a box", async () => {
    const server = await provider.create(input)
    expect(server).toMatchObject({ id: "9002", status: "running" })
    expect(vms.get(9002)?.config).toMatchObject({ cores: "4", memory: "6144" })

    expect(await provider.listByLabel({ "agentbox-box-id": "box_x" })).toHaveLength(1)
    expect(await provider.listByLabel({ "agentbox-box-id": "other" })).toHaveLength(0)

    await provider.stop(server.id)
    expect((await provider.get(server.id))?.status).toBe("off")
    await provider.start(server.id)
    expect((await provider.get(server.id))?.status).toBe("running")
    await provider.powerOff(server.id)
    expect((await provider.get(server.id))?.status).toBe("off")

    await provider.destroy(server.id)
    expect(await provider.get(server.id)).toBeNull()
  })

  test("clones a prepared image, but only a template of the pool", async () => {
    vms.set(9100, { pool: cfg.PROXMOX_POOL, status: "stopped", template: true, config: {} })
    const withImage = (image: string) =>
      new HetznerProvider(
        token,
        async (url, init) => app.request(String(url), init),
        "https://runner.test/v1",
        undefined,
        image,
      )
    expect(withImage("100").create(input)).rejects.toThrow("invalid_input")
    const server = await withImage("9100").create(input)
    expect(clonedFrom).toBe(9100)
    await provider.destroy(server.id)
    await withImage("ubuntu-24.04").create(input)
    expect(clonedFrom).toBe(9000)
  })

  test("serves the seed the VM points to", async () => {
    await provider.create(input)
    const url = seedUrl(vms.get(9002))
    expect(await (await app.request(`${url}user-data`)).text()).toBe(input.userData)
    expect(await (await app.request(`${url}meta-data`)).text()).toStartWith("instance-id: ")
    expect(await (await app.request(`${url}vendor-data`)).text()).toContain("ssh-ed25519 AAAA")
    expect((await app.request("/seed/guess/user-data")).status).toBe(404)
  })

  test("never touches VMs that are not boxes", async () => {
    for (const id of ["100", "9000", "9001"]) {
      expect(await provider.get(id)).toBeNull()
      await provider.destroy(id)
    }
    expect([...vms.keys()]).toEqual([100, 9000, 9001])
  })

  test("refuses more boxes than MAX_BOXES", async () => {
    await provider.create(input)
    const second = provider.create({ ...input, boxId: "box_y" })
    expect(second).rejects.toBeInstanceOf(NoCapacityError)
  })

  test("says whether there is room, before a box is sold", async () => {
    expect(await provider.freePlaces("standard", "fsn1")).toBe(1)
    const server = await provider.create(input)
    expect(await provider.freePlaces("standard", "fsn1")).toBe(0)
    const headers = { authorization: `Bearer ${token}` }
    const answer = await app.request("/v1/capacity", { headers })
    expect(await answer.json()).toEqual({ free: 0, available: false })
    await provider.destroy(server.id)
    expect(await provider.freePlaces("standard", "fsn1")).toBe(1)
  })

  test("a VM that disappears during a request fails nobody else", async () => {
    vms.set(9005, { pool: cfg.PROXMOX_POOL, status: "running", config: {} })
    vanished = 9005
    const server = await provider.create({ ...input, boxId: "box_y" }).catch(() => null)
    expect(await provider.get(server?.id ?? "")).toMatchObject({ status: "running" })
    expect(await provider.listByLabel({})).toHaveLength(1)
    expect(await provider.get("9005")).toBeNull()
    // Anything else must not look like a box that is gone.
    brokenConfig = true
    expect(provider.get(server?.id ?? "")).rejects.toThrow("500")
  })

  test("parallel creates do not get past MAX_BOXES", async () => {
    const results = await Promise.allSettled([
      provider.create(input),
      provider.create({ ...input, boxId: "box_y" }),
    ])
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"])
    expect(vms.size).toBe(4)
  })

  test("removes a half-built VM when the start fails", async () => {
    failStart = true
    expect(provider.create(input)).rejects.toThrow("500")
    await Bun.sleep(20)
    expect(vms.has(9002)).toBe(false)
  })

  test("needs the token", async () => {
    expect((await app.request("/v1/servers")).status).toBe(401)
  })
})
