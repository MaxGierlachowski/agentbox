import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import type { RoleId } from "@workspace/contract"

/** Apps that help with each kind of work, the most useful ones first. */
const FOR_ROLE: Record<RoleId, string[]> = {
  developer: ["sentry", "postgres", "figma", "linear"],
  devops: ["sentry", "grafana-cloud", "cloudflare", "slack"],
  data: ["postgres", "posthog", "mixpanel", "google-drive"],
  "designer-marketer": ["figma", "canva", "google-drive", "notion"],
  manager: ["gmail", "google-calendar", "slack", "notion"],
  "founder-ops": ["gmail", "google-calendar", "notion", "stripe"],
  support: ["gmail", "intercom", "slack", "atlassian"],
  finance: ["gmail", "google-calendar", "google-drive", "stripe"],
  personal: ["gmail", "google-calendar", "notion", "todoist"],
  custom: ["gmail", "google-calendar", "notion", "google-drive"],
}

/** How a repository shows that it uses an app: in the files that list what it is built with. */
const TRACES: [name: string, trace: RegExp][] = [
  ["sentry", /@sentry\/|sentry-(sdk|ruby|rails|go)|sentry\/sentry/],
  ["supabase", /supabase/],
  ["postgres", /"pg"|"postgres"|psycopg|asyncpg|jackc\/pgx|image:\s*["']?postgres/],
  ["figma", /@figma\//],
  ["stripe", /"stripe"|@stripe\/|stripe-go|stripe\/stripe-php|^\s*["']?stripe\b/m],
  ["posthog", /posthog/],
  ["mixpanel", /mixpanel/],
  ["cloudflare", /"wrangler"|@cloudflare\//],
  ["vercel", /"@vercel\//],
]
const LISTS =
  /^(package\.json|requirements\.txt|pyproject\.toml|Gemfile|go\.mod|composer\.json|(docker-)?compose\.ya?ml)$/
const SKIPPED = /^(\.|node_modules$|vendor$|dist$|build$)/
/** A monorepo keeps its apps two folders down (`apps/web`). */
const DEPTH = 2
const FROM_REPOS = 3
const SHOWN = 5

async function listsIn(dir: string, depth = 0): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries.map((e) => {
      const path = join(dir, e.name)
      if (e.isFile()) return LISTS.test(e.name) ? [path] : []
      return e.isDirectory() && depth < DEPTH && !SKIPPED.test(e.name)
        ? listsIn(path, depth + 1)
        : []
    }),
  )
  return found.flat()
}

/** The apps a repository uses already. */
export async function appsOf(repo: string) {
  const files = await listsIn(repo)
  const texts = await Promise.all(files.map((file) => readFile(file, "utf8").catch(() => "")))
  return TRACES.filter(([, trace]) => texts.some((text) => trace.test(text))).map(([name]) => name)
}

/**
 * Up to five apps for the owner: first what their code uses already, the most used one on top, then
 * what helps with their work. `left` says whether an app can still be offered.
 */
export async function fittingApps(
  roles: RoleId[],
  repos: { path: string; fullName: string }[],
  left: (id: string) => boolean,
) {
  const users = new Map<string, string[]>()
  for (const { path, fullName } of repos)
    for (const app of await appsOf(path)) users.set(app, [...(users.get(app) ?? []), fullName])
  const id = (app: string) => `mcp.${app}`
  const used = [...users]
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([app, [repo = null]]) => ({ id: id(app), repo }))
    .filter((app) => left(app.id))
    .slice(0, FROM_REPOS)
  // One of each kind of work in turn, so that a second role is not left out.
  const lists = (roles.length ? roles : ["custom" as const]).map((role) => FOR_ROLE[role])
  const helpful = [0, 1, 2, 3].flatMap((i) => lists.flatMap((list) => list[i] ?? []))
  const more = [...new Set(helpful)]
    .map((app) => ({ id: id(app), repo: null }))
    .filter((app) => left(app.id) && !used.some((u) => u.id === app.id))
  return [...used, ...more].slice(0, SHOWN)
}
