import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createGate } from "../src/gate"

const BOX = "a".repeat(64)
const GUEST = "b".repeat(64)
const STRANGER = "c".repeat(64)
const DAY = 24 * 60 * 60 * 1000

function setup() {
  const state = { down: false, removed: false, now: Date.now() }
  const http = async (url: string) => {
    const { origin, searchParams } = new URL(url)
    if (origin === "https://staging.example") return new Response(null, { status: 403 })
    if (state.down) throw new Error("down")
    const id = searchParams.get("endpoint")
    if (id === BOX && !state.removed) return Response.json({ known: true })
    if (id === GUEST) return Response.json({ known: false })
    return new Response(null, { status: 403 })
  }
  const file = join(mkdtempSync(join(tmpdir(), "gate-")), "known.json")
  const controlPlanes = ["https://staging.example", "https://app.example"]
  const make = () => createGate({ controlPlanes, file, http, now: () => state.now })
  return { state, make, gate: make() }
}

test("lets in whom one of the control planes knows, and nobody else", async () => {
  const { gate } = setup()
  const ask = async (id: string) =>
    (
      await gate.fetch(
        new Request("http://gate/", { method: "POST", headers: { "x-iroh-endpoint-id": id } }),
      )
    ).text()
  expect(await ask(BOX)).toBe("true")
  expect(await ask(GUEST)).toBe("true")
  expect(await ask(STRANGER)).toBe("false")
  expect(await ask("nonsense")).toBe("false")
})

test("while the control plane is down, only known ones get in, also after a restart", async () => {
  const { gate, make, state } = setup()
  await gate.allows(BOX)
  await gate.allows(GUEST)
  await gate.saved()
  state.down = true
  const restarted = make()
  expect(await restarted.allows(BOX)).toBe(true)
  expect(await restarted.allows(GUEST)).toBe(false)
  expect(await restarted.allows(STRANGER)).toBe(false)
  state.now += 31 * DAY
  expect(await restarted.allows(BOX)).toBe(false)
})

test("a removed device stays out, even when the control plane goes down later", async () => {
  const { gate, state } = setup()
  await gate.allows(BOX)
  state.removed = true
  expect(await gate.allows(BOX)).toBe(false)
  state.down = true
  expect(await gate.allows(BOX)).toBe(false)
})
