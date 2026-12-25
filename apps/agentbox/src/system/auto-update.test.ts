import { expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { AutoUpdate } from "./auto-update"

test("a new release installs itself once, at night, when nothing works on the box", async () => {
  const started: string[] = []
  const box = { latest: "2.0.0", busy: false, broken: false }
  const auto = new AutoUpdate({
    kv: new Kv(openDb(":memory:")),
    system: {
      update: async () => ({
        current: "1.0.0",
        latest: box.latest,
        available: true,
        running: false,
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
  })
  const night = new Date("2026-12-25T02:30:00Z") // 03:30 in Vienna
  const day = new Date("2026-12-25T12:00:00Z")

  await auto.tick(night)
  expect(started).toEqual([]) // Off until the owner turns it on.

  auto.on = true
  await auto.tick(day)
  box.busy = true
  await auto.tick(night)
  expect(started).toEqual([])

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
