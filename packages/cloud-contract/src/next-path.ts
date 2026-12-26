const SITE = "https://site.invalid"

/**
 * `next` as the browser will read it when it is a page on this site, else null. Used by the Worker
 * and the panel. The resolved path is checked again: "/x/..//host" and "/<tab>/host" name a host.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next?.startsWith("/") || next.length > 512 || /[\\\s\p{Cc}]/u.test(next)) return null
  if (!URL.canParse(next, SITE)) return null
  const { origin, pathname, search, hash } = new URL(next, SITE)
  if (origin !== SITE || pathname.startsWith("//") || pathname.startsWith("/api/")) return null
  return pathname + search + hash
}
