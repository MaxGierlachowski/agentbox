import type { Config } from "./config"

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>
export type Labels = Record<string, string>

export interface Vm {
  id: number
  status: "running" | "off"
  labels: Labels
}

export interface NewVm {
  name: string
  cores: number
  memoryMb: number
  labels: Labels
  seedUrl: string
  /** VM id of the template to clone. */
  template: number
}

const DISK_SIZE = "40G"
const TASK_TIMEOUT_MS = 60_000

/** Labels live in the VM description as JSON. A VM without them is not ours. */
function parseLabels(description: string | undefined): Labels | null {
  try {
    const labels = JSON.parse(description ?? "")
    return labels["agentbox-role"] === "box" ? labels : null
  } catch {
    return null
  }
}

/** The few Proxmox calls a box needs. Only VMs in our pool that carry our labels are touched. */
export class Proxmox {
  private readonly qemu: string

  constructor(
    private readonly cfg: Config,
    private readonly http: Fetch,
  ) {
    this.qemu = `/nodes/${cfg.PROXMOX_NODE}/qemu`
  }

  private async call<T>(method: string, path: string, params?: Record<string, string>): Promise<T> {
    const res = await this.http(`${this.cfg.PROXMOX_URL}/api2/json${path}`, {
      method,
      headers: { authorization: `PVEAPIToken=${this.cfg.PROXMOX_TOKEN}` },
      body: params && new URLSearchParams(params),
    })
    if (!res.ok) throw new Error(`proxmox ${method} ${path}: ${res.status} ${res.statusText}`)
    return ((await res.json()) as { data: T }).data
  }

  /** Runs a call that starts a Proxmox task and waits until the task succeeded. */
  private async task(method: string, path: string, params?: Record<string, string>) {
    const upid = await this.call<string>(method, path, params)
    const url = `/nodes/${this.cfg.PROXMOX_NODE}/tasks/${encodeURIComponent(upid)}/status`
    for (const deadline = Date.now() + TASK_TIMEOUT_MS; Date.now() < deadline; ) {
      const task = await this.call<{ status: string; exitstatus?: string }>("GET", url)
      if (task.status === "stopped") {
        if (task.exitstatus === "OK") return
        throw new Error(`proxmox ${method} ${path}: ${task.exitstatus}`)
      }
      await Bun.sleep(500)
    }
    throw new Error(`proxmox ${method} ${path}: timed out`)
  }

  private async pool() {
    const all = await this.call<{ vmid: number; pool?: string; template?: number }[]>(
      "GET",
      "/cluster/resources?type=vm",
    )
    return all.filter((vm) => vm.pool === this.cfg.PROXMOX_POOL)
  }

  async isTemplate(id: number) {
    return (await this.pool()).some((vm) => vm.vmid === id && vm.template === 1)
  }

  async list(): Promise<Vm[]> {
    const mine = (await this.pool()).filter((vm) => vm.template !== 1)
    const vms = await Promise.all(
      mine.map((vm) =>
        this.read(vm.vmid).catch((err: Error) => {
          // Destroyed since the list was made: must not fail the request for every other box.
          if (err.message.includes("does not exist")) return null
          throw err
        }),
      ),
    )
    return vms.filter((vm) => vm !== null)
  }

  async get(id: number) {
    return (await this.list()).find((vm) => vm.id === id) ?? null
  }

  private async read(id: number): Promise<Vm | null> {
    const config = await this.call<{ description?: string }>("GET", `${this.qemu}/${id}/config`)
    const labels = parseLabels(config.description)
    if (!labels) return null
    const { status } = await this.call<{ status: string }>(
      "GET",
      `${this.qemu}/${id}/status/current`,
    )
    return { id, status: status === "running" ? "running" : "off", labels }
  }

  /** Proxmox answers 400 for an id that is taken, also by VMs this token cannot see. */
  private async freeId() {
    for (let id = this.cfg.FIRST_VM_ID; id < this.cfg.FIRST_VM_ID + 100; id++) {
      const free = await this.call("GET", `/cluster/nextid?vmid=${id}`).catch(() => null)
      if (free) return id
    }
    throw new Error("proxmox: no free VM id")
  }

  async create(input: NewVm): Promise<Vm> {
    const id = await this.freeId()
    await this.task("POST", `${this.qemu}/${input.template}/clone`, {
      newid: String(id),
      name: input.name,
      pool: this.cfg.PROXMOX_POOL,
      description: JSON.stringify(input.labels),
    })
    try {
      await this.call("PUT", `${this.qemu}/${id}/config`, {
        cores: String(input.cores),
        memory: String(input.memoryMb),
        balloon: String(input.memoryMb / 2),
        // Half the default weight: boxes must not starve the other VMs on the host.
        cpuunits: "50",
        // cloud-init's NoCloud source reads its seed URL from the SMBIOS serial number.
        smbios1: `uuid=${crypto.randomUUID()},base64=1,serial=${btoa(`ds=nocloud;s=${input.seedUrl}`)}`,
      })
      await this.task("PUT", `${this.qemu}/${id}/resize`, { disk: "scsi0", size: DISK_SIZE })
      await this.start(id)
    } catch (err) {
      await this.destroy(id).catch(() => console.warn("cleanup of a failed box failed", id))
      throw err
    }
    return { id, status: "running", labels: input.labels }
  }

  start(id: number) {
    return this.task("POST", `${this.qemu}/${id}/status/start`)
  }

  /** Only asks: a guest may take 45 s, longer than a request of the control plane lives. */
  shutdown(id: number) {
    return this.call("POST", `${this.qemu}/${id}/status/shutdown`, {
      timeout: "45",
      forceStop: "1",
    })
  }

  stop(id: number) {
    return this.task("POST", `${this.qemu}/${id}/status/stop`)
  }

  async destroy(id: number) {
    await this.stop(id)
    await this.task("DELETE", `${this.qemu}/${id}?purge=1`)
  }
}
