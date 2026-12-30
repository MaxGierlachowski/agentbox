import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RPCHandler } from "@orpc/server/fetch"
import { BOX_ROUTES, BOXES_ON, contract } from "@workspace/contract"
import { loadConfig } from "../config"
import type { Services } from "../services"
import { createRouter } from "./router"

const names = Object.keys(contract.boxes)
const services = {
  gate: { procedure: async () => null },
  peers: { list: () => [] },
} as unknown as Services

async function status(name: string, boxes: boolean) {
  const reads = name === "list"
  const { response } = await new RPCHandler(createRouter(services, { boxes })).handle(
    new Request(`http://box${BOX_ROUTES[`boxes/${name}`]}`, {
      method: reads ? "GET" : "POST",
      ...(!reads && { body: '{"json":{"id":"x","link":"x"}}' }),
      headers: { "content-type": "application/json" },
    }),
    { prefix: "/api/rpc", context: { identity: { login: "ada", who: null }, via: "lan" } as never },
  )
  return response?.status
}

test("switched off, connecting boxes is not there for anybody", async () => {
  for (const name of names) expect(await status(name, false), name).toBe(404)
  expect(await status("list", true)).toBe(200)
})

test("one box turns it on in its config.toml", () => {
  const etcDir = mkdtempSync(join(tmpdir(), "agentbox-boxes-"))
  const boxes = () => loadConfig("production", { etcDir }).boxes
  process.env.AGENTBOX_ETC_DIR = etcDir
  try {
    expect(boxes()).toBe(BOXES_ON)
    writeFileSync(join(etcDir, "config.toml"), "[features]\nboxes = true\n")
    expect(boxes()).toBe(true)
  } finally {
    delete process.env.AGENTBOX_ETC_DIR
    rmSync(etcDir, { recursive: true })
  }
})
