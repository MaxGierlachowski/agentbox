import { statSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import { exec } from "../exec"

export const CDP_URL = "http://127.0.0.1:9333"

/** How often the box looks for a tab. */
const TAB_MS = 5000

/** A lock nobody renews (closed tab, lost connection) ends after this time. */
const LOCK_MS = 15 * 60_000

/**
 * The box's one shared Chrome (KasmVNC display :1, CDP on loopback). Agents attach to it; humans
 * see it through /browser/. The lock file asks agents to pause while a human is logging in.
 */
export class BrowserService {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly lockPath: string,
    private readonly lockMs = LOCK_MS,
  ) {
    this.expireLock()
  }

  /** Agents look at the file itself, so an old one is deleted, not just ignored. */
  private expireLock() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const since = statSync(this.lockPath, { throwIfNoEntry: false })?.mtimeMs
    if (since === undefined) return
    const left = Math.max(0, since + this.lockMs - Date.now())
    this.timer = setTimeout(() => void this.setLock(false).catch(() => undefined), left)
    this.timer.unref()
  }

  /** Agents need a tab to work in, and somebody may close the last one. */
  async keepTab(cdp = CDP_URL) {
    const signal = AbortSignal.timeout(2000)
    const tabs = (await (await fetch(`${cdp}/json/list`, { signal })).json()) as { type: string }[]
    if (tabs.some((t) => t.type === "page")) return
    await fetch(`${cdp}/json/new?about:blank`, { method: "PUT", signal })
  }

  watchTabs() {
    // An error means that Chrome is starting or not there.
    setInterval(() => void this.keepTab().catch(() => undefined), TAB_MS).unref()
  }

  private async cdp() {
    try {
      const res = await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(2000) })
      return res.ok
    } catch {
      return false
    }
  }

  async status() {
    const unit = await exec(["systemctl", "is-active", "agentbox-chrome.service"], {
      timeoutMs: 5000,
    })
    return {
      running: unit.stdout.trim() === "active",
      cdp: await this.cdp(),
      locked: statSync(this.lockPath, { throwIfNoEntry: false }) !== undefined,
      // KasmVNC client settings: websocket under our prefix, connect at once. The config UI
      // scales the 1600x900 desktop to its panel.
      path: "/browser/?path=browser/websockify&autoconnect=1",
    }
  }

  /** Taking control again renews it. */
  async setLock(locked: boolean) {
    if (locked) await writeFile(this.lockPath, `${new Date().toISOString()}\n`, { mode: 0o644 })
    else await rm(this.lockPath, { force: true })
    this.expireLock()
    return this.status()
  }

  /** Opens a tab in the box's Chrome, e.g. an OAuth URL whose callback hits localhost. */
  async open(url: string) {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) URLs")
    const res = await fetch(`${CDP_URL}/json/new?${encodeURI(url)}`, { method: "PUT" })
    return { ok: res.ok, message: res.ok ? null : "The box browser did not open the page" }
  }
}
