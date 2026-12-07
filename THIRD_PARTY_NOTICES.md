# Third party notices

Agentbox itself is MIT licensed (see `LICENSE`). It installs the following software on a box, each
unmodified, from its official source and at the version pinned in
`packages/providers/src/host/components.ts` and `apps/agentbox/src/host/artifacts.json`. Each
remains under its own licence and terms.

| Component | Source | Licence |
|---|---|---|
| Hermes Agent (Nous Research) | github.com/NousResearch/hermes-agent | MIT |
| Paseo (`@getpaseo/cli`) | npm | Apache-2.0 |
| Claude Code (`@anthropic-ai/claude-code`) | npm | Proprietary, Anthropic's terms. Used with the owner's own Claude account or API key |
| Google Chrome | Google's signed apt repository | Proprietary, Google Chrome Terms of Service |
| KasmVNC | github.com/kasmtech/KasmVNC releases | GPL-2.0, run unmodified as a separate service; source at that repository |
| Caddy | github.com/caddyserver/caddy releases | Apache-2.0 |
| iroh-gateway (iroh-bridge) | github.com/irohkit/iroh-bridge releases | MIT |
| Node.js | nodejs.org | MIT, plus the licences of its bundled dependencies |
| GitHub CLI (`gh`) | github.com/cli/cli releases | MIT |
| GitLab CLI (`glab`) | gitlab.com/gitlab-org/cli packages | MIT |
| Hermes UI | github.com/MaxGierlachowski/hermes-ui | MIT |
| hermes-paseo-bridge | github.com/MaxGierlachowski/hermes-paseo-bridge | MIT |
| paseo-mcp | github.com/MaxGierlachowski/paseo-mcp | Apache-2.0 |
| paseo-multi-account | github.com/MaxGierlachowski/paseo-multi-account | Apache-2.0 |

Skills, MCP servers and CLIs the owner picks from the catalog are installed from their own sources
under their own licences; the catalog entry links to each.

The agentbox binary bundles open source npm packages (among them Hono, oRPC, Drizzle ORM, zod,
Next.js and Radix UI); their licences are in each package's `LICENSE` file in `node_modules` of a
source checkout.
