import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { RepoKind } from "@workspace/contract"

export interface RepoFacts {
  kind: RepoKind
  tech: string[]
  /** Skill ids that fit. */
  suggested: string[]
}

const SKIP = new Set(["node_modules", "vendor", "dist", "build", "target", "venv"])
const MAX_FOLDERS = 200

/** Names in package.json → what people call it. */
const PACKAGES: [string, string][] = [
  ["next", "Next.js"],
  ["nuxt", "Nuxt"],
  ["astro", "Astro"],
  ["@sveltejs/kit", "SvelteKit"],
  ["@angular/core", "Angular"],
  ["expo", "Expo"],
  ["react-native", "React Native"],
  ["electron", "Electron"],
  ["vue", "Vue"],
  ["svelte", "Svelte"],
  ["react", "React"],
  ["@nestjs/core", "NestJS"],
  ["express", "Express"],
  ["fastify", "Fastify"],
  ["hono", "Hono"],
  ["tailwindcss", "Tailwind CSS"],
  ["@playwright/test", "Playwright"],
  ["playwright", "Playwright"],
  ["cypress", "Cypress"],
  ["vitest", "Vitest"],
  ["jest", "Jest"],
  ["graphql", "GraphQL"],
  ["drizzle-orm", "Drizzle"],
  ["prisma", "Prisma"],
  ["@anthropic-ai/sdk", "Claude API"],
]
const PYTHON: [string, string][] = [
  ["django", "Django"],
  ["fastapi", "FastAPI"],
  ["flask", "Flask"],
  ["pytest", "pytest"],
  ["pandas", "pandas"],
  ["torch", "PyTorch"],
  ["anthropic", "Claude API"],
]
const FILES: [RegExp, string][] = [
  [/^go\.mod$/, "Go"],
  [/^Cargo\.toml$/, "Rust"],
  [/^(pyproject\.toml|requirements\.txt|setup\.py)$/, "Python"],
  [/^composer\.json$/, "PHP"],
  [/^Gemfile$/, "Ruby"],
  [/^(pom\.xml|build\.gradle(\.kts)?)$/, "Java"],
  [/^Package\.swift$|\.xcodeproj$/, "Swift"],
  [/\.(csproj|sln)$/, ".NET"],
  [/^pubspec\.yaml$/, "Flutter"],
  [/\.tf$/, "Terraform"],
  [/^Chart\.yaml$/, "Helm"],
  [/^(docker-)?compose\.ya?ml$|^Dockerfile$/, "Docker"],
  [/\.ipynb$/, "Jupyter"],
]

const APP = ["Expo", "React Native", "Flutter", "Swift", "Electron"]
const WEB = ["Next.js", "Nuxt", "Astro", "SvelteKit", "Angular", "Vue", "Svelte", "React"]
const API = ["NestJS", "Express", "Fastify", "Hono", "Django", "FastAPI", "Flask"]
const TESTS = ["Playwright", "Cypress", "Vitest", "Jest", "pytest"]
const CODE = ["Go", "Rust", "Python", "PHP", "Ruby", "Java", "Swift", ".NET", "Node.js"]

/** Files of the repository down to its packages, without what tools put there. */
function* filesOf(root: string): Generator<{ name: string; path: string }> {
  const queue = [{ dir: root, depth: 0 }]
  for (let i = 0; i < Math.min(queue.length, MAX_FOLDERS); i++) {
    const { dir, depth } = queue[i] as (typeof queue)[number]
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      yield { name: e.name, path }
      if (e.isDirectory() && depth < 2 && !SKIP.has(e.name) && !e.name.startsWith("."))
        queue.push({ dir: path, depth: depth + 1 })
    }
  }
}

function read(path: string) {
  try {
    return readFileSync(path, "utf8").slice(0, 200_000)
  } catch {
    return ""
  }
}

function packagesIn(path: string) {
  try {
    const { dependencies, devDependencies } = JSON.parse(read(path))
    return new Set(Object.keys({ ...dependencies, ...devDependencies }))
  } catch {
    return new Set<string>()
  }
}

/** Looks at the files only: no AI, nothing leaves the box, nothing of the repository runs. */
export function detectRepo(root: string): RepoFacts {
  const found = new Set<string>()
  let hasDocs = false
  if (existsSync(root))
    for (const { name, path } of filesOf(root)) {
      for (const [pattern, tech] of FILES) if (pattern.test(name)) found.add(tech)
      hasDocs ||= /\.mdx?$/.test(name) && !/^(readme|license|changelog)/i.test(name)
      if (name === "package.json") {
        found.add("Node.js")
        const packages = packagesIn(path)
        for (const [id, tech] of PACKAGES) if (packages.has(id)) found.add(tech)
      }
      if (name === "pyproject.toml" || name === "requirements.txt") {
        const text = read(path).toLowerCase()
        for (const [id, tech] of PYTHON)
          if (new RegExp(`(^|["'\\s])${id}([\\s"'=<>~\\[;]|$)`, "m").test(text)) found.add(tech)
      }
    }
  const has = (list: string[]) => list.some((t) => found.has(t))
  const kind: RepoKind = has(APP)
    ? "app"
    : has(WEB)
      ? "web"
      : has(API)
        ? "api"
        : has(["Jupyter", "pandas", "PyTorch"])
          ? "data"
          : has(CODE)
            ? "library"
            : has(["Terraform", "Helm", "Docker"])
              ? "infra"
              : hasDocs
                ? "docs"
                : "other"
  // A framework says more than what it is built on.
  const implied: [string, string[]][] = [
    ["React", ["Next.js", "Expo", "React Native"]],
    ["React Native", ["Expo"]],
    ["Node.js", [...WEB, ...API, "Expo", "React Native", "Electron"]],
    ["Vue", ["Nuxt"]],
    ["Svelte", ["SvelteKit"]],
    ["Python", ["Django", "FastAPI", "Flask"]],
  ]
  for (const [base, by] of implied)
    if (by.some((t) => t !== base && found.has(t))) found.delete(base)
  const order = [...APP, ...WEB, ...API, ...CODE, ...TESTS]
  const rank = (t: string) => (order.includes(t) ? order.indexOf(t) : order.length)
  const tech = [...found].sort((a, b) => rank(a) - rank(b))

  const isCode = has([...APP, ...WEB, ...API, ...CODE])
  const fits: [string, boolean][] = [
    ["skill.frontend-design", kind === "web" || kind === "app"],
    ["skill.webapp-testing", kind === "web"],
    ["skill.test-driven-development", isCode && has(TESTS)],
    ["skill.systematic-debugging", isCode],
    ["skill.requesting-code-review", isCode],
    ["skill.rest-graphql-debug", kind === "api" || found.has("GraphQL")],
    ["skill.docker-management", found.has("Docker") && (kind === "api" || kind === "infra")],
    ["skill.claude-api", found.has("Claude API")],
  ]
  return {
    kind,
    tech: tech.slice(0, 6),
    suggested: fits.flatMap(([id, fit]) => (fit ? [id] : [])),
  }
}
