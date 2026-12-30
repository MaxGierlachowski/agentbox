/** What counts as one address for limits. Everybody has a whole IPv6 network (/64), so only that part counts. */
export function networkOf(ip: string) {
  if (!ip.includes(":")) return ip
  // An IPv4 address written as an IPv6 one, ::ffff:203.0.113.7
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1)
  const [start = [], end = []] = ip.split("::").map((part) => part.split(":"))
  const zeros = Array(Math.max(0, 8 - start.length - end.length)).fill("0")
  return [...start, ...zeros, ...end].slice(0, 4).join(":")
}
