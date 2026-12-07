import type { NextConfig } from "next"
import { PHASE_DEVELOPMENT_SERVER } from "next/constants"

const API = process.env.CLOUD_API ?? "http://127.0.0.1:8787"

// Production: static export embedded into the control plane binary and served by the api role at
// APP_URL/. No Next.js server runs there: no route handlers, server actions, proxy.ts or dynamic
// segments. Development: `next dev` rewrites /api to `bun run --cwd apps/cloud dev`, so the
// browser sees one origin and the session cookie works.
export default function config(phase: string): NextConfig {
  const base: NextConfig = {
    trailingSlash: true,
    images: { unoptimized: true },
    reactCompiler: true,
    transpilePackages: ["@workspace/ui"],
  }
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    return {
      ...base,
      // Otherwise /api/rpc/x would be redirected to /api/rpc/x/ before the rewrite applies.
      skipTrailingSlashRedirect: true,
      rewrites: async () => [{ source: "/api/:path*", destination: `${API}/api/:path*` }],
    }
  }
  return { ...base, output: "export" }
}
