import { expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Relay } from "@workspace/contract"
import { openDb, schema } from "@workspace/infra/db"
import { loadConfig, paths } from "../config"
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
  const devices = new DeviceService(
    db,
    config,
    () => relay,
    () => void reports++,
  )
  const plain = await devices.pairStart("phone")
  expect(plain.pwaLink).not.toContain("relay=")
  expect(devices.access.pairingUntil).not.toBeNull()
  expect(reports).toBe(1)

  relay = { url: "https://relay.example.com", token: "k1" }
  const { code, pwaLink, connectCommand } = await devices.pairStart("laptop")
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
  devices.stop()
})
