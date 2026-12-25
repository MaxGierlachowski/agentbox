import { exec } from "../exec"
import { systemctl } from "./system"

/** Longest wait for Ace to finish its work before the restart cuts it off. */
const WAIT_MS = 10 * 60_000

const io = {
  mainPid: async (unit: string) => {
    const r = await exec(["systemctl", "show", "--property=MainPID", "--value", unit])
    return Number(r.stdout.trim()) || 0
  },
  signal: (pid: number) => process.kill(pid, "SIGUSR1"),
  restart: async (unit: string) => {
    const r = await systemctl("restart", unit)
    if (r.code !== 0) throw new Error(`restart ${unit} failed: ${r.stderr.trim()}`)
  },
}

/**
 * Restarts Hermes at the first moment nothing runs in it. On SIGUSR1 it keeps serving until every
 * chat, API run, cron job and background task is done, then exits with 75 (Hermes
 * gateway/restart_when_idle.py), and `Restart=always` in the unit starts it again. After `waitMs`
 * the unit is restarted anyway.
 */
export async function restartWhenIdle(
  unit: string,
  options: Partial<typeof io> & { waitMs?: number; pollMs?: number } = {},
) {
  const { mainPid, signal, restart, waitMs = WAIT_MS, pollMs = 1000 } = { ...io, ...options }
  const old = await mainPid(unit)
  if (!old) return restart(unit)
  try {
    signal(old)
  } catch {
    return restart(unit) // gone since we asked
  }
  const until = Date.now() + waitMs
  while (Date.now() < until) {
    await Bun.sleep(pollMs)
    const pid = await mainPid(unit)
    if (pid && pid !== old) return
  }
  await restart(unit)
}
