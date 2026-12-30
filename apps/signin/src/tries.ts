const LIMIT = 30
const WINDOW_MS = 15 * 60_000

/** Counts wrong passwords per address. The box counts them per person and in total on top of that. */
export function wrongTries(now = Date.now) {
  const seen = new Map<string, { until: number; count: number }>()
  return {
    /** Counts before the password is checked, so that many at once get no more tries. Seconds to wait, or 0. */
    start(address: string) {
      const time = now()
      for (const [key, { until }] of seen) if (until <= time) seen.delete(key)
      const entry = seen.get(address) ?? { until: time + WINDOW_MS, count: 0 }
      if (entry.count >= LIMIT) return Math.ceil((entry.until - time) / 1000)
      entry.count++
      seen.set(address, entry)
      return 0
    },
    giveBack(address: string) {
      const entry = seen.get(address)
      if (entry) entry.count--
    },
  }
}
