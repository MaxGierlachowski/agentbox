import { expect, test } from "bun:test"
import { type BakeProvider, bake } from "./bake"
import type { Server } from "./provider/provider"

function fakeHetzner(opts: { offAfter: number; failCreate?: boolean }) {
  let polls = 0
  const calls: string[] = []
  const server: Server = {
    id: "9",
    name: "bake",
    status: "running",
    labels: {},
    ipv4: null,
    createdAt: new Date(0),
  }
  const p: BakeProvider = {
    async create(input) {
      calls.push(`create ${input.labels["agentbox-release"]}`)
      expect(input.userData).toContain("agentbox up --bake && poweroff")
      return server
    },
    async get() {
      polls++
      return { ...server, status: polls > opts.offAfter ? "off" : "running" }
    },
    async delete(id) {
      calls.push(`delete ${id}`)
    },
    async snapshot(id, _d, labels) {
      calls.push(`snapshot ${id} ${labels["agentbox-role"]}/${labels["agentbox-release"]}`)
      return "777"
    },
    async imageStatus() {
      return "available"
    },
  }
  return { p, calls }
}

const opts = {
  version: "0.1.0",
  location: "fsn1",
  serverTypes: ["cx33"],
  installUrl: "https://example.org/install.sh",
  sleep: async () => {},
}

test("a finished bake becomes a labelled snapshot and the server is deleted", async () => {
  const { p, calls } = fakeHetzner({ offAfter: 3 })
  expect(await bake(p, opts)).toBe("777")
  expect(calls).toEqual(["create 0.1.0", "snapshot 9 image/0.1.0", "delete 9"])
})

test("a bake that never powers off times out and still deletes the server", async () => {
  const { p, calls } = fakeHetzner({ offAfter: Number.POSITIVE_INFINITY })
  await expect(bake(p, { ...opts, timeoutMs: -1 })).rejects.toThrow("did not finish")
  expect(calls).toEqual(["create 0.1.0", "delete 9"])
})
