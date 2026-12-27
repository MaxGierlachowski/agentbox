import type { CatalogItem } from "@workspace/contract"

const base = {
  tier: "T3",
  licence: "unknown",
  roles: [],
  auth: { type: "none" },
  env: [],
  targets: ["hermes", "paseo"],
  requires: [],
  tags: [],
} as const

/** Made up entries of the public directories. */
export const COMMUNITY = [
  {
    ...base,
    id: "mcp.r-io-github-example-weather",
    kind: "mcp",
    name: "Weather",
    summary: "Forecasts for any place, without an account.",
    source: ["mcp-registry"],
    install: { mcp: { transport: "http", url: "https://weather.example.org/mcp" } },
    pinned_version: "1.4.0",
    homepage: "https://github.com/example/weather",
  },
  {
    ...base,
    id: "mcp.r-io-github-example-figma-tools",
    kind: "mcp",
    name: "Figma tools",
    summary: "Reads Figma files with your personal token.",
    source: ["mcp-registry"],
    install: {
      mcp: { transport: "stdio", command: "npx", args: ["-y", "example-figma-tools@0.4.2"] },
    },
    env: [{ name: "FIGMA_API_KEY", secret: true, required: true, description: "Your Figma token" }],
    pinned_version: "0.4.2",
  },
  {
    ...base,
    id: "skill.s-example-skills-release-notes",
    kind: "skill",
    name: "release-notes",
    summary: "Writes release notes from merged pull requests.",
    source: ["skills-sh"],
    install: {
      skill: {
        source: "git",
        repo: "https://github.com/example/skills",
        sha: "0123456789abcdef0123456789abcdef01234567",
        path: "skills/release-notes",
      },
    },
    pinned_version: "0123456789abcdef0123456789abcdef01234567",
  },
] as unknown as CatalogItem[]

export const INSTALLS: Record<string, number> = { "skill.s-example-skills-release-notes": 41200 }
