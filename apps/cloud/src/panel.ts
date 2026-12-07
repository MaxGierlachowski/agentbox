// The panel (apps/cloud-web, a Next.js static export), served by the api role at APP_URL/.
import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import { join, normalize } from "node:path"

/**
 * Where the export lives: embedded in the compiled binary (`scripts/compile.ts`, under the virtual
 * $bunfs root), or apps/cloud-web/out from source (`bun run --cwd apps/cloud-web build`).
 * Null when neither exists; the api then serves only /api and /healthz.
 */
export function resolvePanelRoot(): string | null {
  const candidates = [
    process.env.CLOUD_PANEL_ROOT,
    join(import.meta.dir, "panel"),
    join(import.meta.dir, "../../cloud-web/out"),
  ].filter((c): c is string => Boolean(c))
  return candidates.find((c) => existsSync(join(c, "index.html"))) ?? null
}

/** `trailingSlash: true`: every route is `<route>/index.html`; unknown paths get 404.html. */
export function createPanelHandler(root: string) {
  const resolveFile = async (pathname: string) => {
    const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "")
    for (const candidate of [clean, join(clean, "index.html"), `${clean}.html`]) {
      const full = join(root, candidate)
      if (!full.startsWith(root)) continue
      if ((await stat(full).catch(() => null))?.isFile()) return full
    }
    return null
  }

  return async (pathname: string): Promise<Response> => {
    const file = await resolveFile(pathname)
    if (!file)
      return new Response(Bun.file(join(root, "404.html")), {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
      })
    const headers = new Headers({
      // Hashed build assets never change; HTML must always be revalidated.
      "cache-control": pathname.startsWith("/_next/static/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    })
    // RSC payloads for client navigation.
    if (file.endsWith(".txt")) headers.set("content-type", "text/x-component")
    return new Response(Bun.file(file), { headers })
  }
}
