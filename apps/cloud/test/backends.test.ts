import { describe, expect, test } from "bun:test"
import type { Backend, Box } from "@workspace/cloud-contract"
import { backendAccess, boxes, users } from "@workspace/cloud-db"
import { createTestDb } from "@workspace/cloud-db/testing"
import { eq } from "drizzle-orm"
import { createCtx } from "../src/ctx"
import { type Env, loadConfig } from "../src/env"
import { FakeProvider } from "../src/provider/fake"
import { customerWithBox, stripeEnv } from "./helpers"

const onProxmox = { name: "home-box", backend: "proxmox", location: "private", size: "standard" }

/** A customer with an unpaid box on the default backend, and Proxmox as the second backend. */
async function twoBackends() {
  let proxmox: FakeProvider | undefined
  const w = await customerWithBox("max@example.com", "first-box", {
    env: { BACKENDS: "fake,proxmox" },
    backends: ({ now }) => {
      proxmox ??= Object.assign(new FakeProvider(createTestDb().db, now), {
        kind: "proxmox",
        locations: ["private"],
        hasBackups: false,
      })
      return new Map([["proxmox", proxmox]])
    },
  })
  const grant = async (email = "max@example.com") => {
    const user = await w.t.db.query.users.findFirst({ where: eq(users.email, email) })
    await w.t.db.insert(backendAccess).values({ userId: user?.id ?? "", backend: "proxmox" })
  }
  const servers = async () => ({
    default: (await w.t.provider.listByLabel({})).length,
    proxmox: (await proxmox?.listByLabel({}))?.length,
  })
  return { ...w, proxmox: proxmox as FakeProvider, grant, servers }
}

describe("backends", () => {
  test("without access there is only the default backend", async () => {
    const { b, box } = await twoBackends()
    expect(box).toMatchObject({ backend: "fake", location: "fsn1" })
    expect(await b.rpc<Backend[]>("boxes/backends")).toEqual([
      { id: "fake", locations: ["fsn1", "nbg1", "hel1"] },
    ])
    expect(await b.rpcStatus("boxes/create", onProxmox)).toBe(400)
  })

  test("access counts for one user only", async () => {
    const { t, b, grant } = await twoBackends()
    await grant()
    const ids = async (who: typeof b) =>
      (await who.rpc<Backend[]>("boxes/backends")).map(({ id }) => id)
    expect(await ids(b)).toEqual(["fake", "proxmox"])
    expect(await ids(await t.signUp("other@example.com"))).toEqual(["fake"])
  })

  test("a location of another backend is refused", async () => {
    const { b, grant } = await twoBackends()
    await grant()
    expect(await b.rpcStatus("boxes/create", { ...onProxmox, location: "fsn1" })).toBe(400)
    expect(
      await b.rpcStatus("boxes/create", { ...onProxmox, backend: "fake", location: "private" }),
    ).toBe(400)
    // Known, but not switched on here.
    expect(
      await b.rpcStatus("boxes/create", { ...onProxmox, backend: "hetzner", location: "fsn1" }),
    ).toBe(400)
  })

  test("a box is built, stopped and deleted on its own backend", async () => {
    const { t, b, box, grant, servers, makeReady, getBox } = await twoBackends()
    await grant()
    expect(await b.rpc<Box>("boxes/create", onProxmox)).toMatchObject({
      id: box.id,
      backend: "proxmox",
    })
    // Real boxes report on their own; here the simulation does not play that part.
    await makeReady()
    expect(await servers()).toEqual({ default: 0, proxmox: 1 })
    expect(await getBox()).toMatchObject({ backend: "proxmox", backups: false })

    await b.rpc("boxes/delete", { id: box.id, confirmName: "home-box" })
    await t.advance(60)
    expect(await servers()).toEqual({ default: 0, proxmox: 0 })
  })

  test("losing the access keeps the boxes that exist", async () => {
    const { t, b, box, grant, servers, makeReady } = await twoBackends()
    await grant()
    await b.rpc("boxes/create", onProxmox)
    await makeReady()
    await t.db.delete(backendAccess)
    await t.advance(20 * 60, 60)
    expect(await servers()).toEqual({ default: 0, proxmox: 1 })
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).backend).toBe("proxmox")
  })

  test("an order that moves leaves no server behind", async () => {
    const { t, b, box, grant, proxmox, servers } = await twoBackends()
    await grant()
    await b.rpc("boxes/create", onProxmox)
    const { id } = await proxmox.create({
      boxId: box.id,
      name: "old",
      location: "private",
      size: "standard",
      userData: "",
    })
    await t.db.update(boxes).set({ providerServerId: id }).where(eq(boxes.id, box.id))
    await b.rpc("boxes/create", { name: "first-box", location: "hel1", size: "standard" })
    const row = await t.db.query.boxes.findFirst()
    expect(row).toMatchObject({ backend: "fake", location: "hel1", providerServerId: null })
    await t.advance(11 * 60, 60)
    expect(await servers()).toEqual({ default: 0, proxmox: 0 })
  })

  test("only the chosen backend has to have room", async () => {
    const { t, b, box, grant, proxmox } = await twoBackends()
    await grant()
    t.provider.places = 0
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(412)
    await b.rpc("boxes/create", onProxmox)
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(200)
    proxmox.places = 0
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(412)
  })

  test("a backend that does not answer does not stop the others", async () => {
    const { t, proxmox, servers } = await twoBackends()
    t.provider.listByLabel = async () => {
      throw new Error("down")
    }
    await proxmox.create({
      boxId: "box_ghost",
      name: "ghost",
      location: "private",
      size: "standard",
      userData: "",
    })
    await t.advance(5)
    expect((await proxmox.listByLabel({})).length).toBe(0)
    expect(servers()).rejects.toThrow("down")
  })
})

describe("BACKENDS", () => {
  const env = (over: Partial<Env>) =>
    ({
      DB: createTestDb().d1 as never,
      APP_URL: "https://app.test.example",
      BOX_DOMAIN: "box.test.example",
      ENVIRONMENT: "production",
      BACKENDS: "hetzner,proxmox",
      PROXMOX_API_URL: "https://runner.test/v1",
      ...stripeEnv,
      ...over,
    }) as Env
  const open = (over: Partial<Env>) => [...createCtx(env(over)).backends().keys()]

  test("a backend needs its credentials", () => {
    expect(open({ HCLOUD_TOKEN: "h", PROXMOX_TOKEN: "p" })).toEqual(["hetzner", "proxmox"])
    expect(open({ HCLOUD_TOKEN: "h" })).toEqual(["hetzner"])
    // The default stays Hetzner: Proxmox is not for everybody only because a token is missing.
    const ctx = createCtx(env({ PROXMOX_TOKEN: "p" }))
    expect(ctx.cfg.backends[0]).toBe("hetzner")
    expect(() => ctx.providerOf({ backend: null })).toThrow("backend hetzner is not set up")
  })

  test("the runner's token may still be called HCLOUD_TOKEN, but never next to Hetzner", () => {
    expect(loadConfig(env({ BACKENDS: "proxmox", HCLOUD_TOKEN: "old" })).proxmox?.token).toBe("old")
    expect(loadConfig(env({ HCLOUD_TOKEN: "h" })).proxmox).toBeNull()
  })

  test("a typo is an error", () => {
    expect(() => loadConfig(env({ BACKENDS: "hetzner,proxmocks" }))).toThrow("proxmocks")
  })
})
