import { expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { AutoUpdate } from "./auto-update"

test("a new release installs itself once, at night, when nothing works on the box", async () => {
  const started: string[] = []
  let restarts = 0
  const box = { latest: "2.0.0", busy: false, broken: false }
  const auto = new AutoUpdate({
    kv: new Kv(openDb(":memory:")),
    onByDefault: false,
    system: {
      update: async () => ({
        current: "1.0.0",
        latest: box.latest,
        available: true,
        running: false,
        stage: null,
        failed: false,
      }),
      startUpdate: async (version) => {
        if (box.broken) throw new Error("systemd is busy")
        started.push(version)
        return { ok: true }
      },
    },
    timezone: () => "Europe/Vienna",
    busy: async () => box.busy,
    restartOutdated: async () => void restarts++,
  })
  const night = new Date("2026-12-25T02:30:00Z") // 03:30 in Vienna
  const day = new Date("2026-12-25T12:00:00Z")

  await auto.tick(night)
  expect(started).toEqual([]) // Off until the owner turns it on.
  expect(restarts).toBe(1) // Services on replaced libraries are always looked after.

  auto.on = true
  await auto.tick(day)
  box.busy = true
  await auto.tick(night)
  expect(started).toEqual([])
  expect(restarts).toBe(1)

  box.busy = false
  await auto.tick(night)
  await auto.tick(night)
  expect(started).toEqual(["2.0.0"])

  box.latest = "2.1.0"
  box.broken = true
  await expect(auto.tick(night)).rejects.toThrow("systemd is busy")
  box.broken = false
  await auto.tick(night)
  expect(started).toEqual(["2.0.0", "2.1.0"])
})

test("a new cloud box updates itself until the owner turns it off", () => {
  const auto = new AutoUpdate({
    kv: new Kv(openDb(":memory:")),
    onByDefault: true,
    system: { update: () => Promise.reject(), startUpdate: () => Promise.reject() },
    timezone: () => "Europe/Vienna",
    busy: async () => false,
    restartOutdated: async () => {},
  })
  expect(auto.on).toBe(true)
  auto.on = false
  expect(auto.on).toBe(false)
})
