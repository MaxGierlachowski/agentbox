import { z } from "zod"

/**
 * Curated catalog: skills, MCP servers and CLIs, plus the role bundles that preselect them.
 * Source files live in `catalog/` at the repo root (YAML), validated by
 * `bun scripts/catalog-validate.ts`. See `catalog/README.md` for the format.
 */

/** Role cards on onboarding screen 3. */
export const Role = z.enum([
  "developer",
  "manager",
  "founder-ops",
  "data",
  "devops",
  "support",
  "designer-marketer",
  "finance",
  "personal",
  "custom",
])
export type Role = z.infer<typeof Role>

/** Kinds a search result can have. Curated items are skill | mcp | cli; bundles are separate. */
export const CatalogEntryKind = z.enum(["skill", "mcp", "cli", "bundle"])
export type CatalogEntryKind = z.infer<typeof CatalogEntryKind>

export const CatalogItemKind = z.enum(["skill", "mcp", "cli"])
export type CatalogItemKind = z.infer<typeof CatalogItemKind>

export const CatalogSource = z.enum([
  "curated",
  "mcp-registry",
  "anthropics-skills",
  "hermes",
  "skills-sh",
  "git",
  "npm",
  /** Python packages, installed with the box's uv. */
  "pypi",
  /** A file or an install script of the vendor's own site. */
  "web",
  "own",
])
export type CatalogSource = z.infer<typeof CatalogSource>

/**
 * Trust tier. T0 agentbox-curated and tested, T1 official vendor or upstream, T2 popular
 * community entry with an OSI licence, T3 everything else (hidden unless toggled).
 */
export const CatalogTier = z.enum(["T0", "T1", "T2", "T3"])
export type CatalogTier = z.infer<typeof CatalogTier>

/** Where an item is registered: Hermes, Paseo agents (Claude Code via Paseo), plain Claude Code. */
export const CatalogTarget = z.enum(["hermes", "paseo", "claude"])
export type CatalogTarget = z.infer<typeof CatalogTarget>

/** `skill.<name>`, `mcp.<name>`, `cli.<name>`: lowercase, digits and dashes after the prefix. */
export const CatalogItemId = z
  .string()
  .regex(
    /^(skill|mcp|cli)\.[a-z0-9][a-z0-9-]*$/,
    "Use skill.<name>, mcp.<name> or cli.<name> (lowercase)",
  )
export type CatalogItemId = z.infer<typeof CatalogItemId>

export const CatalogAuthType = z.enum(["none", "api_key", "oauth", "device", "derived"])
export type CatalogAuthType = z.infer<typeof CatalogAuthType>

/**
 * How the item authenticates. `derived` reuses the login of another item (`from`), e.g. the
 * GitHub MCP reads `gh auth token` at render time.
 */
export const CatalogAuth = z
  .object({
    type: CatalogAuthType,
    from: CatalogItemId.optional(),
  })
  .refine((a) => (a.type === "derived") === (a.from !== undefined), {
    message: "`from` is required for derived auth and only allowed there",
    path: ["from"],
  })
export type CatalogAuth = z.infer<typeof CatalogAuth>

/**
 * A value the user supplies on screen 6. Secrets go to the secret store and are rendered into
 * the server's env at apply time; they never appear in specs, logs or API responses.
 */
export const CatalogEnvVar = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Use an environment variable name"),
  secret: z.boolean(),
  required: z.boolean().default(true),
  help_url: z.url().optional(),
  description: z.string().optional(),
})
export type CatalogEnvVar = z.infer<typeof CatalogEnvVar>

/**
 * Values in `args`, `env`, `url`, `headers` and `oauth` may reference `${NAME}` (an entry in
 * the item's `env`) or `${<cli>.token}` (token of an authenticated CLI, e.g. `${gh.token}`).
 */
export const McpStdioInstall = z.object({
  transport: z.literal("stdio"),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
})
export type McpStdioInstall = z.infer<typeof McpStdioInstall>

/** What a hosted box can reach through Agentbox's own app at Google. */
export const GoogleService = z.enum(["gmail", "calendar", "drive"])
export type GoogleService = z.infer<typeof GoogleService>

export const McpHttpInstall = z.object({
  transport: z.literal("http"),
  url: z.string().regex(/^https?:\/\/\S+$/, "Use an http(s) URL"),
  headers: z.record(z.string(), z.string()).optional(),
  /** Pre-registered OAuth client for servers without dynamic client registration. */
  oauth: z
    .object({
      client_id: z.string().optional(),
      client_secret: z.string().optional(),
      scopes: z.array(z.string()).optional(),
    })
    .optional(),
  /** A Google service: hosted boxes need no client of the owner, and every writing call asks first. */
  google: GoogleService.optional(),
  /**
   * The service only lets apps in that it knows. Claude Code is one of them: it signs in itself and
   * talks to the service directly, so only the coding agents have it.
   */
  only: z.literal("claude-code").optional(),
})
export type McpHttpInstall = z.infer<typeof McpHttpInstall>

export const McpInstall = z.discriminatedUnion("transport", [McpStdioInstall, McpHttpInstall])
export type McpInstall = z.infer<typeof McpInstall>

/**
 * `hermes-builtin`: a skill shipped in the pinned Hermes tag (`path` relative to the Hermes
 * repo, e.g. `skills/productivity/pdf`). `git`: a folder of `repo` at commit `sha`.
 * `agentbox`: a skill shipped in this repo (`path` relative to the repo root).
 */
export const SkillInstall = z
  .object({
    source: z.enum(["hermes-builtin", "git", "agentbox"]),
    repo: z.url().optional(),
    sha: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "Use a full commit SHA")
      .optional(),
    path: z.string().min(1),
    category: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .optional(),
  })
  .refine((s) => s.source !== "git" || (s.repo !== undefined && s.sha !== undefined), {
    message: "git skills need repo and sha",
  })
export type SkillInstall = z.infer<typeof SkillInstall>

const Bin = z.string().regex(/^[a-z0-9][\w.-]*$/i, "Use the name of the command")
const Https = z.url({ protocol: /^https$/ })
const Sha256 = z.string().regex(/^[a-f0-9]{64}$/)

/**
 * Programs agentbox installs itself live in a folder of their own in the home of the box's user, without root.
 * `plan`: a host install plan the agentbox host installer implements (`cli.gh`, `cli.glab`, …).
 * `npm`: one exact version from npm; `pypi`: one exact version from PyPI, with the box's uv. `bin` is the
 * command it brings.
 */
export const CliInstall = z.union([
  z
    .object({
      plan: CatalogItemId.refine((id) => id.startsWith("cli."), "CLI plans are cli.<name>"),
    })
    .strict(),
  z
    .object({
      npm: z
        .string()
        .regex(
          /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@\d+\.\d+\.\d+[\w.+-]*$/i,
          "Use <package>@<exact version>",
        ),
      bin: Bin,
    })
    .strict(),
  z
    .object({
      pypi: z.string().regex(/^[a-z0-9][\w.-]*==\d[\w.+!-]*$/i, "Use <package>==<exact version>"),
      bin: Bin,
    })
    .strict(),
  /** A program or an archive with it, exactly the file with this checksum. */
  z
    .object({
      url: Https,
      sha256: Sha256,
      bin: Bin,
      /** Where the program is in the archive, when there is more than one file of its name. */
      path: z
        .string()
        .regex(/^[\w.+-]+(\/[\w.+-]+)*$/)
        .refine((p) => !p.split("/").includes(".."))
        .optional(),
    })
    .strict(),
  /**
   * The vendor's install script, exactly the one with this checksum. What it downloads cannot be pinned: it runs
   * as the box's user, in a home of its own, and is never given root.
   */
  z.object({ script: Https, sha256: Sha256, bin: Bin, shell: z.enum(["bash", "sh"]) }).strict(),
])
export type CliInstall = z.infer<typeof CliInstall>

/**
 * How the owner signs a command line program in. The box runs it in a terminal of its own and shows
 * its page, code and questions in the app. All lists are arguments of the program.
 */
export const CliSignIn = z.object({
  start: z.array(z.string().min(1)).min(1),
  /** It asks something before there is a page to open. */
  asks: z.boolean().optional(),
  /** Ends with 0 only while signed in, never asks anything. Without it the last sign in counts. */
  check: z.array(z.string().min(1)).min(1).optional(),
  /** Has to be in the answer of `check` where its exit code does not tell. */
  expect: z.string().optional(),
  signOut: z.array(z.string().min(1)).min(1).optional(),
})
export type CliSignIn = z.infer<typeof CliSignIn>

export const CatalogInstall = z.union([
  z.object({ mcp: McpInstall }).strict(),
  z.object({ skill: SkillInstall }).strict(),
  z.object({ cli: CliInstall }).strict(),
])
export type CatalogInstall = z.infer<typeof CatalogInstall>

export const CatalogItem = z
  .object({
    id: CatalogItemId,
    kind: CatalogItemKind,
    name: z.string().trim().min(1),
    summary: z.string().trim().min(1).max(200),
    source: z.array(CatalogSource).min(1),
    tier: CatalogTier,
    /** SPDX id, or `Proprietary` for vendor-hosted services. */
    licence: z.string().trim().min(1),
    roles: z.array(Role).default([]),
    install: CatalogInstall,
    auth: CatalogAuth.default({ type: "none" }),
    /** CLIs only; gh and glab have a sign in of their own. */
    sign_in: CliSignIn.optional(),
    env: z.array(CatalogEnvVar).default([]),
    targets: z.array(CatalogTarget).min(1),
    /** Exact version/tag/SHA the install is pinned to; null for hosted or distro packages. */
    pinned_version: z.string().nullable(),
    homepage: z.url().optional(),
    icon: z.string().optional(),
    /** Other catalog items this one needs on the box, e.g. `cli.uv` for `uvx` servers. */
    requires: z.array(CatalogItemId).default([]),
    tags: z.array(z.string()).default([]),
    /** Caveats shown in the UI (account requirements, unverified details, …). */
    notes: z.string().optional(),
    /** Who offers it, where the homepage does not tell. */
    publisher: z.string().optional(),
    /** Why nobody can connect it yet, although the service has a connector. */
    blocked: z.string().optional(),
  })
  .superRefine((item, ctx) => {
    if (!item.id.startsWith(`${item.kind}.`)) {
      ctx.addIssue({ code: "custom", path: ["id"], message: `id must start with ${item.kind}.` })
    }
    if (!(item.kind in item.install)) {
      ctx.addIssue({
        code: "custom",
        path: ["install"],
        message: `install must be { ${item.kind} }`,
      })
    }
    if (item.sign_in && !("cli" in item.install && !("plan" in item.install.cli))) {
      ctx.addIssue({ code: "custom", path: ["sign_in"], message: "only for CLIs the box installs" })
    }
    if ("cli" in item.install && "pypi" in item.install.cli) {
      if (!item.install.cli.pypi.endsWith(`==${item.pinned_version}`))
        ctx.addIssue({
          code: "custom",
          path: ["pinned_version"],
          message: "must match install.cli",
        })
    }
    if ("cli" in item.install && "npm" in item.install.cli) {
      if (!item.install.cli.npm.endsWith(`@${item.pinned_version}`))
        ctx.addIssue({
          code: "custom",
          path: ["pinned_version"],
          message: "must match install.cli",
        })
    }
    if (item.auth.type === "derived" && item.auth.from === item.id) {
      ctx.addIssue({ code: "custom", path: ["auth", "from"], message: "cannot derive from itself" })
    }
  })
export type CatalogItem = z.infer<typeof CatalogItem>

/** A file in `catalog/items/`. */
export const CatalogItemsFile = z.object({ items: z.array(CatalogItem).min(1) })
export type CatalogItemsFile = z.infer<typeof CatalogItemsFile>

/** Role templates in `catalog/soul/role-<id>.md`. */
export const SoulRole = z.enum([
  "orchestrator",
  "developer",
  "manager",
  "ops",
  "support",
  "data",
  "designer",
])
export type SoulRole = z.infer<typeof SoulRole>

/**
 * Every Mustache placeholder the SOUL templates may use. Filled from onboarding state by the
 * profile composer; documented in `catalog/soul/README.md`.
 */
export const SoulPlaceholder = z.enum([
  "agent.name",
  "user.name",
  "user.language",
  "user.timezone",
  "user.about",
  "user.roles",
  "box.hostname",
  "paseo.accounts",
  "paseo.default",
  "repos.list",
  "browser.sites",
  "clis.authed",
  "git.name",
  "git.email",
  "mcps.list",
  "delivery.home",
  "delivery.targets",
])
export type SoulPlaceholder = z.infer<typeof SoulPlaceholder>

/** Marks the blocks the composer rewrites; user edits outside them survive regeneration. */
export const SOUL_GENERATED_START = "<!-- agentbox:generated -->"
export const SOUL_GENERATED_END = "<!-- /agentbox:generated -->"

export const SuggestedSite = z.object({
  name: z.string().trim().min(1),
  url: z.url(),
})
export type SuggestedSite = z.infer<typeof SuggestedSite>

/**
 * A Hermes cron suggestion. Always created disabled. `deliver`: `home` = the profile's home
 * channel (Slack if connected), `origin` = where it was created, `local` = files only.
 */
export const SuggestedCron = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  /** What the owner reads, and the name of the routine once it runs. */
  title: z.string().trim().min(1).max(40),
  schedule: z.string().trim().min(1),
  prompt: z.string().trim().min(1),
  deliver: z.enum(["home", "origin", "local"]),
  skills: z.array(CatalogItemId).default([]),
  /** Connectors it cannot work without. */
  needs: z.array(CatalogItemId).default([]),
  enabled: z.literal(false),
})
export type SuggestedCron = z.infer<typeof SuggestedCron>

export const BundleId = z.string().regex(/^[a-z][a-z0-9-]*$/)
export type BundleId = z.infer<typeof BundleId>

export const Bundle = z.object({
  id: BundleId,
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  /** Roles that select this bundle; empty for `base`, which is always included. */
  roles: z.array(Role),
  skills: z.array(CatalogItemId),
  mcps: z.array(CatalogItemId),
  clis: z.array(CatalogItemId),
  /** Shown in the bundle but not preselected. Each id must also be listed above. */
  opt_in: z.array(CatalogItemId).default([]),
  soul_role: SoulRole,
  first_task: z.string().trim().min(1),
  first_task_alternatives: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]),
  suggested_sites: z.array(SuggestedSite).default([]),
  suggested_crons: z.array(SuggestedCron).default([]),
})
export type Bundle = z.infer<typeof Bundle>

// ── German texts ─────────────────────────────────────────────────────────────────────

const Text = z.string().trim().min(1)

/** `catalog/de.yaml`: what a German owner reads. Whatever is missing stays English. */
export const CatalogTexts = z.object({
  items: z.record(
    CatalogItemId,
    z.object({ name: Text.optional(), summary: Text.max(200), blocked: Text.optional() }),
  ),
  bundles: z.record(
    BundleId,
    z.object({
      /** `first_task`, then `first_task_alternatives`. */
      tasks: z.tuple([Text, Text, Text, Text]),
      routines: z
        .record(z.string(), z.object({ title: Text.max(40), prompt: Text.max(500) }))
        .default({}),
    }),
  ),
})
export type CatalogTexts = z.infer<typeof CatalogTexts>

export function translateCatalog(
  { items, bundles }: { items: CatalogItem[]; bundles: Bundle[] },
  texts: CatalogTexts,
) {
  return {
    items: items.map((item): CatalogItem => ({ ...item, ...texts.items[item.id] })),
    bundles: bundles.map((bundle): Bundle => {
      const text = texts.bundles[bundle.id]
      if (!text) return bundle
      const [first_task, ...first_task_alternatives] = text.tasks
      const suggested_crons = bundle.suggested_crons.map((c) => ({
        ...c,
        ...text.routines[c.name],
      }))
      return { ...bundle, first_task, first_task_alternatives, suggested_crons }
    }),
  }
}
