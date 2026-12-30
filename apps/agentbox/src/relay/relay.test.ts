import { expect, test } from "bun:test"
import type { Relay, RelayCheck } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { relayUrl, renderRelayEnv } from "./env"
import { RelayService } from "./service"

const MINUTE = 60_000

function box({ managed = false, initial = null as string | null } = {}) {
  const tokens = new Map<string, string>()
  const applied: (Relay | null)[] = []
  const state = {
    now: 0,
    connected: true as boolean | null,
    answers: true,
    check: "ok" as RelayCheck,
  }
  const relay = new RelayService({
    ...{ kv: new Kv(openDb(":memory:")), managed, initial },
    secrets: {
      has: (ref) => tokens.has(ref),
      reveal: (ref) => tokens.get(ref) ?? "",
      set: async (ref, value) => void tokens.set(ref, value),
      delete: async (ref) => tokens.delete(ref),
    },
    apply: async (next) => void applied.push(next),
    check: async () => state.check,
    answers: async () => state.answers,
    isConnected: async () => state.connected,
    now: () => state.now,
  })
  const wait = async (minutes: number) => {
    for (let i = 0; i < minutes * 2; i++) {
      state.now += MINUTE / 2
      await relay.tick()
    }
  }
  return { relay, state, applied, wait }
}

test("uses the public relays until an own one is saved, and goes back to them", async () => {
  const { relay, state } = box()
  expect(relay.inUse()).toEqual({ relay: null, source: "public" })

  const own = { url: "relay.example.com/", token: "s3cret" }
  state.check = "refused"
  expect(await relay.save(own)).toBe("refused")
  expect(relay.connection()).toBeNull()

  state.check = "ok"
  expect(await relay.save(own)).toBe("ok")
  const saved = { url: "https://relay.example.com", token: "s3cret" }
  expect(relay.inUse()).toEqual({ relay: saved, source: "own" })
  // The form never shows the token; leaving it out keeps it, only for the same address.
  expect(await relay.settings()).toEqual({
    ...{ managed: false, url: saved.url, hasToken: true, state: "connected" },
  })
  await relay.save({ url: saved.url })
  expect(relay.connection()).toEqual(saved)
  await relay.save({ url: "https://other.example.com" })
  expect(relay.connection()).toEqual({ url: "https://other.example.com" })

  await relay.save(null)
  expect(relay.inUse()).toEqual({ relay: null, source: "public" })
})

test("a saved choice wins over config.toml, also the public relays", async () => {
  const { relay } = box({ initial: "https://relay.example.com" })
  expect(relay.connection()).toEqual({ url: "https://relay.example.com" })
  await relay.save(null)
  expect(relay.connection()).toBeNull()
})

test("leaves a dead relay for the public ones and comes back", async () => {
  const { relay, state, applied, wait } = box({ initial: "https://relay.example.com" })
  const own = { url: "https://relay.example.com" }
  state.connected = false
  state.answers = false
  await wait(2)
  expect(applied).toEqual([])
  await wait(1)
  expect(applied).toEqual([null])
  expect(relay.inUse()).toEqual({ relay: null, source: "public" })
  expect((await relay.settings()).state).toBe("away")

  state.connected = true
  await wait(20)
  expect(applied).toEqual([null])
  state.answers = true
  await wait(5)
  expect(applied).toEqual([null, own])
  expect(relay.connection()).toEqual(own)
})

test("goes back ever more rarely to a relay that answers but does not let the box in", async () => {
  const { state, applied, wait } = box({ initial: "https://relay.example.com" })
  state.connected = false
  await wait(60)
  expect(applied.filter((relay) => relay === null).length).toBeLessThanOrEqual(4)
})

test("a gateway that is down is no reason to change the relay", async () => {
  const { state, applied, wait } = box({ initial: "https://relay.example.com" })
  state.connected = null
  await wait(30)
  expect(applied).toEqual([])
})

test("on a Cloud box the control plane names the relay", async () => {
  const { relay } = box({ managed: true })
  relay.setManaged(undefined)
  expect(relay.connection()).toBeNull()
  relay.setManaged({ url: "https://relay.cloud.example" })
  expect(relay.inUse()).toEqual({ relay: { url: "https://relay.cloud.example" }, source: "cloud" })
  relay.setManaged(undefined)
  expect(relay.connection()).not.toBeNull()
  expect(relay.save(null)).rejects.toThrow()
  expect((await relay.settings()).url).toBeNull()
  relay.setManaged(null)
  expect(relay.connection()).toBeNull()
})

test("takes only an https address and a plain token into the gateway's environment", () => {
  expect(relayUrl(" relay.example.com ")).toBe("https://relay.example.com")
  expect(relayUrl("https://relay.example.com:8443/")).toBe("https://relay.example.com:8443")
  for (const bad of ["", "http://relay.example.com", "https://a.b/path", "https://u:p@a.b", "a b"])
    expect(relayUrl(bad)).toBeNull()
  expect(renderRelayEnv(null)).not.toContain("=")
  expect(renderRelayEnv({ url: "https://a.b", token: "x-1" })).toContain(
    "IROH_RELAY_URL=https://a.b\nIROH_RELAY_TOKEN=x-1\n",
  )
  expect(() => renderRelayEnv({ url: "https://a.b", token: "x\nLD_PRELOAD=/tmp/x" })).toThrow()
  expect(() => renderRelayEnv({ url: "https://a.b\nX=1" })).toThrow()
})
