import { Hono } from "hono"
import { bearerAuth } from "hono/bearer-auth"
import { HTTPException } from "hono/http-exception"
import { z } from "zod"
import type { Config } from "./config"
import { type Fetch, Proxmox, type Vm } from "./proxmox"
import { Seeds, vendorData } from "./seeds"

/** Hetzner server types the control plane asks for, scaled to a home server. */
const SIZES: Record<string, { cores: number; memoryMb: number }> = {
  cx33: { cores: 4, memoryMb: 6144 },
  cx23: { cores: 2, memoryMb: 4096 },
}

const CreateServer = z.object({
  name: z.string().regex(/^[a-z0-9-]{1,63}$/),
  server_type: z.string().refine((type) => type in SIZES, "unknown server type"),
  user_data: z.string().max(32 * 1024),
  labels: z.record(z.string(), z.string()),
})

const toServer = (vm: Vm) => ({ id: vm.id, status: vm.status, labels: vm.labels })

/** The part of the Hetzner Cloud API that apps/cloud uses, backed by Proxmox. */
export function createApp(cfg: Config, http: Fetch) {
  const app = new Hono()
  const proxmox = new Proxmox(cfg, http)
  const seeds = new Seeds()

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    console.error(err.message)
    return c.json({ error: { code: "server_error" } }, 500)
  })
  const notFound = { error: { code: "not_found" } }

  app.get("/healthz", (c) => c.text("ok"))

  app.get("/seed/:id/:file", (c) => {
    const userData = seeds.get(c.req.param("id"))
    if (!userData) return c.notFound()
    switch (c.req.param("file")) {
      case "user-data":
        return c.text(userData)
      case "meta-data":
        return c.text(`instance-id: ${c.req.param("id")}\n`)
      case "vendor-data":
        return c.text(vendorData(cfg.SSH_PUBLIC_KEY))
      default:
        return c.notFound()
    }
  })

  app.use("/v1/*", bearerAuth({ token: cfg.RUNNER_TOKEN }))

  app.get("/v1/servers", async (c) => {
    const selector = c.req.query("label_selector")
    const wanted = selector ? selector.split(",").map((pair) => pair.split("=")) : []
    const vms = await proxmox.list()
    const matching = vms.filter((vm) =>
      wanted.every(([key = "", value]) => vm.labels[key] === value),
    )
    return c.json({ servers: matching.map(toServer), meta: { pagination: { next_page: null } } })
  })

  app.post("/v1/servers", async (c) => {
    const input = CreateServer.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: { code: "invalid_input" } }, 422)
    if ((await proxmox.list()).length >= cfg.MAX_BOXES)
      return c.json({ error: { code: "resource_limit_exceeded" } }, 403)
    const { name, server_type, user_data, labels } = input.data
    const size = SIZES[server_type] as (typeof SIZES)[string]
    const seedUrl = `${cfg.PUBLIC_URL.replace(/\/$/, "")}/seed/${seeds.add(user_data)}/`
    const vm = await proxmox.create({ name, labels, seedUrl, ...size })
    return c.json({ server: toServer(vm) }, 201)
  })

  app.get("/v1/servers/:id", async (c) => {
    const vm = await proxmox.get(Number(c.req.param("id")))
    return vm ? c.json({ server: toServer(vm) }) : c.json(notFound, 404)
  })

  app.post("/v1/servers/:id/actions/:action", async (c) => {
    const vm = await proxmox.get(Number(c.req.param("id")))
    const action = c.req.param("action")
    if (!vm || !["poweron", "shutdown"].includes(action)) return c.json(notFound, 404)
    if (action === "poweron" && vm.status === "off") await proxmox.start(vm.id)
    if (action === "shutdown" && vm.status === "running") await proxmox.shutdown(vm.id)
    return c.json({ action: { status: "success" } }, 201)
  })

  app.delete("/v1/servers/:id", async (c) => {
    const vm = await proxmox.get(Number(c.req.param("id")))
    if (!vm) return c.json(notFound, 404)
    await proxmox.destroy(vm.id)
    return c.json({ action: { status: "success" } })
  })

  return app
}
