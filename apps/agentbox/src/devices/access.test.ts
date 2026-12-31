import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Relay } from "@workspace/contract"
import { openDb, schema } from "@workspace/infra/db"
import { loadConfig, paths } from "../config"
import { People } from "../members/people"
import { DeviceService } from "./service"

test("links name the relay, and whoever may connect is reported", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "agentbox-access-"))
  const config = loadConfig("development", { dataDir, cloud: null })
  const file = paths(config).irohEndpointId
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, "e".repeat(64))
  const db = openDb(":memory:")
  db.insert(schema.users)
    .values({
      ...{ id: "u", name: "Ada", email: "ada@example.com", passwordHash: "" },
      ...{ role: "owner", createdAt: new Date() },
    })
    .run()
  let relay: Relay | null = null
  let reports = 0
  const ada = { id: "u", name: "Ada" }
  const devices = new DeviceService(
    db,
    config,
    new People(db),
    () => relay,
    () => void reports++,
  )
  const plain = await devices.pairStart("phone", ada)
  expect(plain.pwaLink).not.toContain("relay=")
  expect(devices.access.pairingUntil).not.toBeNull()
  expect(reports).toBe(1)

  relay = { url: "https://relay.example.com", token: "k1" }
  const { code, pwaLink, connectCommand } = await devices.pairStart("laptop", ada)
  const link = new URLSearchParams(new URL(pwaLink).hash.slice(1))
  expect([link.get("relay"), link.get("rt")]).toEqual(["https://relay.example.com", "k1"])
  expect(connectCommand).toStartWith("AGENTBOX_RELAY_TOKEN=k1 agentbox connect ")
  expect(connectCommand).toEndWith("--relay https://relay.example.com")

  reports = 0
  await devices.redeem(code, "d".repeat(64))
  expect(devices.access.devices).toEqual(["d".repeat(64)])
  expect(reports).toBe(1)
  await devices.sync()
  expect(reports).toBe(1)

  await devices.makeServiceKey()
  expect(devices.access.devices).toHaveLength(2)
  devices.stop()
})

test("many devices removed at once are all out", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "agentbox-access-"))
  const config = loadConfig("development", { dataDir, cloud: null })
  const db = openDb(":memory:")
  db.insert(schema.users)
    .values({
      ...{ id: "u", name: "Ada", email: "ada@example.com", passwordHash: "" },
      ...{ role: "owner", createdAt: new Date() },
    })
    .run()
  const devices = new DeviceService(db, config, new People(db))
  const keys = Array.from({ length: 30 }, (_, i) => i.toString(16).padStart(64, "0"))
  for (let round = 0; round < 5; round++) {
    const ids = await Promise.all(
      keys.map((irohId) => devices.add("u", { irohId, name: "Phone", kind: "phone" })),
    )
    await Promise.all(ids.map((id) => devices.revoke(id)))
    expect(await readFile(paths(config).irohEnv, "utf8")).toContain("IROH_ALLOW_CLIENTS=\n")
    expect(devices.access.devices).toEqual([])
  }
  devices.stop()
})
