import { hostname } from "node:os"
import type { BoxUpdate, Check, ServiceStatus, SystemInfo } from "@workspace/contract"
import pkg from "../../package.json" with { type: "json" }
import type { Config } from "../config"
import { exec } from "../exec"
import { hostApply } from "../host/helper"
import { fetchNewestRelease, isNewer, UPDATE_UNIT, updateStage } from "./update"

interface UnitSpec {
  id: string
  unit: string
  label: string
  /** Loopback health URL; ok when it answers 2xx (or any status if `anyStatus`). */
  health?: string
  anyStatus?: boolean
}

export const UNITS: UnitSpec[] = [
  {
    id: "config",
    unit: "agentbox-config.service",
    label: "agentbox",
    health: "http://127.0.0.1:7777/healthz",
  },
  {
    id: "caddy",
    unit: "agentbox-caddy.service",
    label: "Edge proxy (Caddy)",
    health: "http://127.0.0.1:8080/healthz",
  },
  {
    id: "iroh",
    unit: "agentbox-iroh.service",
    label: "iroh gateway",
    health: "http://127.0.0.1:8090/healthz",
    anyStatus: true,
  },
  { id: "hermes", unit: "agentbox-hermes.service", label: "Ace" },
  {
    id: "hermes-ui",
    unit: "agentbox-hermes-ui.service",
    label: "Agentbox app",
    health: "http://127.0.0.1:8787/api/health",
  },
  {
    id: "paseo",
    unit: "agentbox-paseo.service",
    label: "Coding agents",
    health: "http://127.0.0.1:6767/api/health",
  },
  {
    id: "kasmvnc",
    unit: "agentbox-kasmvnc.service",
    label: "Browser stream (KasmVNC)",
    health: "http://127.0.0.1:6901/",
    anyStatus: true,
  },
  {
    id: "chrome",
    unit: "agentbox-chrome.service",
    label: "Chrome",
    health: "http://127.0.0.1:9333/json/version",
  },
]

async function probe(url: string, anyStatus = false) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) })
    return anyStatus || res.ok
      ? { ok: true, status: res.status }
      : { ok: false, status: res.status }
  } catch (err) {
    return { ok: false, status: 0, error: (err as Error).message }
  }
}

export class SystemService {
  constructor(
    private readonly config: Config,
    private readonly startedAt: Date,
  ) {}

  /** GitHub allows 60 anonymous requests an hour: ask at most every 10 minutes. */
  private newest: { at: number; version: string } | null = null

  async update(): Promise<Omit<BoxUpdate, "auto" | "busy">> {
    if (!this.newest || Date.now() - this.newest.at > 10 * 60_000) {
      const version = await fetchNewestRelease()
      if (version) this.newest = { at: Date.now(), version }
    }
    const latest = this.newest?.version ?? null
    const state = (
      await exec(["systemctl", "is-active", UPDATE_UNIT], { timeoutMs: 5000 })
    ).stdout.trim()
    const running = state === "active" || state === "activating"
    return {
      current: pkg.version,
      latest,
      available: latest !== null && isNewer(latest, pkg.version),
      running,
      stage: running ? await updateStage() : null,
      failed: state === "failed",
    }
  }

  /** Only the release `update` offered, so the owner gets exactly the version they saw. */
  async startUpdate(version: string) {
    const state = await this.update()
    if (state.running) throw new Error("An update is already running")
    if (!state.available || version !== state.latest)
      throw new Error(`${version} is not the newest release`)
    await hostApply({ action: "update", version })
    return { ok: true }
  }

  info(): SystemInfo {
    return {
      version: pkg.version,
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      startedAt: this.startedAt.toISOString(),
      listen: this.config.listen,
      lanUrl: this.config.lanUrl,
      certFingerprint: this.config.certFingerprint,
      pwaUrl: this.config.pwaUrl,
    }
  }

  async services(): Promise<ServiceStatus[]> {
    return Promise.all(
      UNITS.map(async (u) => {
        const r = await exec(["systemctl", "is-active", u.unit], { timeoutMs: 5000 })
        const active = r.stdout.trim() === "active"
        const h = u.health ? await probe(u.health, u.anyStatus) : { ok: active, status: 0 }
        return {
          id: u.id,
          unit: u.unit,
          label: u.label,
          active,
          healthy: active && h.ok,
          message: !active
            ? r.stdout.trim() || "inactive"
            : h.ok
              ? "healthy"
              : `health check failed (${h.status})`,
        }
      }),
    )
  }

  async doctor(): Promise<{ checks: Check[] }> {
    const checks: Check[] = []
    for (const s of await this.services())
      checks.push({
        id: `service.${s.id}`,
        level: s.healthy ? "ok" : s.active ? "warn" : "fail",
        message: `${s.label}: ${s.message}`,
      })
    // TCP: only sshd and Caddy's LAN listener may face the network. UDP on all interfaces is
    // expected from iroh-gateway (QUIC, authenticated, allow-listed) and Xvnc (:6901, dropped by
    // agentbox-firewall); `ss` can't attribute sockets of other users here, so UDP isn't checked.
    const ss = await exec(["ss", "-tlnH"], { timeoutMs: 5000 })
    const exposed = ss.stdout
      .split("\n")
      .map((l) => l.trim().split(/\s+/)[3])
      .filter((addr): addr is string => Boolean(addr))
      // systemd-resolved shows up as 127.0.0.53%lo:53: drop the zone suffix first.
      .map((addr) => addr.replace(/%[^:\]]+/, ""))
      .filter((addr) => !/^(127\.0\.0\.\d+|\[::1\]|\[::ffff:127\.0\.0\.1\]):/.test(addr))
      .filter((addr) => !(this.config.listen === "lan" && addr.endsWith(":8443")))
      .filter((addr) => !addr.endsWith(":22"))
    checks.push({
      id: "network.exposure",
      level: exposed.length ? "fail" : "ok",
      message: exposed.length
        ? `Unexpected TCP listeners: ${exposed.join(", ")}`
        : `Only ${this.config.listen === "lan" ? ":8443 and " : ""}sshd face the network (TCP)`,
    })
    checks.push({
      id: "runtime",
      level: "ok",
      message: `agentbox ${pkg.version}, Bun ${Bun.version} on ${process.platform}/${process.arch}`,
    })
    return { checks }
  }
}
