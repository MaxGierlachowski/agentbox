import type { NextConfig } from "next"
import { PHASE_DEVELOPMENT_SERVER } from "next/constants"

const API = process.env.CLOUD_API ?? "http://127.0.0.1:8788"

// Production: static export in `out/`, served by the agentbox-cloud Worker as static assets
// (apps/cloud). No route handlers, server actions, proxy.ts or dynamic segments.
// Development: `next dev` rewrites /api to the local control plane (`bun run --cwd apps/cloud dev`).
export default function config(phase: string): NextConfig {
  const base: NextConfig = {
    images: { unoptimized: true },
    reactCompiler: true,
    poweredByHeader: false,
    transpilePackages: ["@workspace/ui"],
  }
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    return {
      ...base,
      rewrites: async () => [{ source: "/api/:path*", destination: `${API}/api/:path*` }],
    }
  }
  return { ...base, output: "export" }
}
