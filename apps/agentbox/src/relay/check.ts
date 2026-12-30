import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Relay, RelayCheck } from "@workspace/contract"
import { childEnv } from "../exec"
import { relayEnv } from "./env"

const GATEWAY = "/usr/local/bin/iroh-gateway"
const TRIAL_MS = 15_000

/** Whether a relay answers at all. */
export async function answers(url: string) {
  try {
    const res = await fetch(`${url}/ping`, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    })
    return res.ok
  } catch {
    return false
  }
}

/** Whether the gateway behind this admin port is connected to its relay; null: no answer. */
export async function isConnected(port = 8090): Promise<boolean | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, {
      signal: AbortSignal.timeout(2000),
    })
    const { home_relays = [] } = (await res.json()) as { home_relays?: { connected?: boolean }[] }
    return home_relays.some((relay) => relay.connected)
  } catch {
    return null
  }
}

function freePort() {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  listener.stop()
  return listener.port
}

/** Tries a relay with a second gateway that has a key of its own and lets nobody in. */
export async function checkRelay(relay: Relay): Promise<RelayCheck> {
  if (!(await answers(relay.url))) return "unreachable"
  const dir = await mkdtemp(join(tmpdir(), "agentbox-relay-"))
  const port = freePort()
  const gateway = Bun.spawn([GATEWAY], {
    env: childEnv({
      ...relayEnv(relay),
      BACKEND_URL: "http://127.0.0.1:9",
      IROH_KEY_FILE: join(dir, "key"),
      IROH_ALLOW_PATHS: "/__closed__",
      IROH_ADMIN_ADDR: `127.0.0.1:${port}`,
    }),
    stdout: "ignore",
    stderr: "ignore",
  })
  try {
    const until = Date.now() + TRIAL_MS
    while (Date.now() < until && gateway.exitCode === null) {
      if (await isConnected(port)) return "ok"
      await Bun.sleep(300)
    }
    return "refused"
  } finally {
    gateway.kill()
    await gateway.exited
    await rm(dir, { recursive: true, force: true })
  }
}
