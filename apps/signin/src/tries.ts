const LIMIT = 30
const WINDOW_MS = 15 * 60_000

/** Everybody has a whole IPv6 network (/64), so only that part counts. The same as in packages/cloud-contract. */
function networkOf(ip: string) {
  if (!ip.includes(":")) return ip
  // An IPv4 address written as an IPv6 one, ::ffff:203.0.113.7
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1)
  const [start = [], end = []] = ip.split("::").map((part) => part.split(":"))
  const zeros = Array(Math.max(0, 8 - start.length - end.length)).fill("0")
  return [...start, ...zeros, ...end].slice(0, 4).join(":")
}

/** Counts wrong passwords per address. The box counts them per person and in total on top of that. */
export function wrongTries(now = Date.now) {
  const seen = new Map<string, { until: number; count: number }>()
  return {
    /** Counts before the password is checked, so that many at once get no more tries. Seconds to wait, or 0. */
    start(address: string) {
      const time = now()
      for (const [key, { until }] of seen) if (until <= time) seen.delete(key)
      const network = networkOf(address)
      const entry = seen.get(network) ?? { until: time + WINDOW_MS, count: 0 }
      if (entry.count >= LIMIT) return Math.ceil((entry.until - time) / 1000)
      entry.count++
      seen.set(network, entry)
      return 0
    },
    giveBack(address: string) {
      const entry = seen.get(networkOf(address))
      if (entry) entry.count--
    },
  }
}
