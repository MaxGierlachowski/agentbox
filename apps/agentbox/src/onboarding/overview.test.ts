import { expect, test } from "bun:test"
import { RPCHandler } from "@orpc/server/fetch"
import { SetupAreaId } from "@workspace/contract"
import { createRouter } from "../server/router"
import type { Services } from "../services"

let connected: string[] = []
const services = {
  onboarding: {
    get: () => ({ completed: [], later: ["you"], name: "Ada" }),
    offers: () => true,
  },
  ai: { status: async () => ({ hermes: { ready: false, model: null } }) },
  clis: { status: async () => [] },
  git: { sshStatus: async () => ({ registered: {} }), listLocal: () => [] },
  workflows: { running: async () => [] },
  toolkit: {
    get: () => ({ installed: { skills: [], mcps: [], clis: [] }, connected: [] }),
    connections: () => connected.map((id) => ({ id, state: "connected" })),
  },
  catalog: {
    item: (id: string) => ({
      ...{ id, name: id, source: ["curated"] },
      auth: { type: { "mcp.keyed": "api_key", "mcp.github": "derived" }[id] ?? "none" },
    }),
  },
  profiles: { list: () => [] },
  devices: { list: () => [] },
  gate: { procedure: async () => null },
} as unknown as Services

/** The answer an app gets that asks for the setup with this query. */
async function setup(query = "") {
  const { response } = await new RPCHandler(createRouter(services)).handle(
    new Request(`http://box/api/rpc/onboarding/overview${query}`),
    { prefix: "/api/rpc", context: { identity: { login: "ada" }, via: "lan" } as never },
  )
  if (response?.status !== 200) throw new Error(`answered ${response?.status}`)
  return ((await response.json()) as { json: { id: string; card: boolean; names: string[] }[] })
    .json
}

test("an app that does not say it knows every part gets only those of the first version", async () => {
  // SetupCards.tsx of agentbox-ui before PR 208 has a card for these and breaks on any other.
  const cards = ["ai", "repos", "accounts", "toolkit", "soul", "browser", "devices"]
  for (const query of ["", '?data={"json":{}}', '?data={"json":{"all":false}}']) {
    const areas = await setup(query)
    expect(areas.map((a) => a.id)).toEqual(cards)
    expect(areas.every((a) => a.card)).toBe(true)
  }
})

test("an app that asks for all parts gets every one", async () => {
  const areas = await setup(`?data=${encodeURIComponent('{"json":{"all":true}}')}`)
  expect(areas.map((a) => a.id)).toEqual(SetupAreaId.options)
})

test("a connector with a key counts as a connected app, one that needs no access does not", async () => {
  connected = ["mcp.github", "mcp.open"]
  const accounts = async () => (await setup()).find((a) => a.id === "accounts")
  // GitHub comes with the sign in for the code: the card for apps still waits then.
  expect(await accounts()).toMatchObject({ done: false, card: true, names: [] })
  connected.push("mcp.keyed")
  expect(await accounts()).toMatchObject({ done: true, card: false, names: ["mcp.keyed"] })
  connected = []
})
