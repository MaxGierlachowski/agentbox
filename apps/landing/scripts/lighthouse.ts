// Lighthouse gate for the landing page: every page, mobile and desktop, must score 100 in
// Performance, Accessibility, Best Practices and SEO.
//
//   bun scripts/lighthouse.ts                 # serve ./dist on a free port and test it
//   bun scripts/lighthouse.ts --dist /tmp/x   # serve another build output
//   bun scripts/lighthouse.ts --url https://agentbox.mxgi.io   # test a live site
//   bun scripts/lighthouse.ts --page / --form mobile             # one page / form factor
//
// Reports land in ./lighthouse (gitignored). Exits 1 when any score is below 100.
// Chrome: CHROME_PATH, else the Playwright Chromium under /opt/pw-browsers or ~/.cache/ms-playwright.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { extname, join, resolve } from "node:path"

const ALL_PAGES = [
  "/",
  "/pricing/",
  "/compare/",
  "/use-cases/",
  "/self-host/",
  "/changelog/",
  "/legal/",
]
const ALL_FORM_FACTORS = ["mobile", "desktop"] as const
const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"] as const

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const PAGES = arg("--page")?.split(",") ?? ALL_PAGES
const onlyForm = arg("--form")
const FORM_FACTORS = ALL_FORM_FACTORS.filter((f) => !onlyForm || f === onlyForm)
const appDir = resolve(import.meta.dir, "..")
const outDir = join(appDir, "lighthouse")

function findChrome(): string {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const roots = ["/opt/pw-browsers", join(process.env.HOME ?? "", ".cache/ms-playwright")]
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const dir of readdirSync(root).sort().reverse()) {
      const bin = join(root, dir, "chrome-linux64/chrome")
      if (dir.startsWith("chromium-") && existsSync(bin)) return bin
    }
  }
  throw new Error("No Chrome found. Set CHROME_PATH.")
}

// --- static server ------------------------------------------------------------------------

type HeaderRule = { pattern: RegExp; headers: [string, string][] }

function parseHeadersFile(file: string): HeaderRule[] {
  if (!existsSync(file)) return []
  const rules: HeaderRule[] = []
  let current: HeaderRule | undefined
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.trimEnd()
    if (!line.trim() || line.trim().startsWith("#")) continue
    if (!/^\s/.test(line)) {
      const glob = line
        .trim()
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
      current = { pattern: new RegExp(`^${glob}$`), headers: [] }
      rules.push(current)
    } else if (current) {
      const idx = line.indexOf(":")
      if (idx > 0) current.headers.push([line.slice(0, idx).trim(), line.slice(idx + 1).trim()])
    }
  }
  return rules
}

const COMPRESSIBLE = new Set([".html", ".css", ".js", ".svg", ".xml", ".txt", ".json", ".sh"])

function serve(dist: string) {
  const rules = parseHeadersFile(join(dist, "_headers"))
  const resolveFile = (pathname: string): string | undefined => {
    const clean = decodeURIComponent(pathname).replace(/\.\.+/g, "")
    const candidate = join(dist, clean)
    if (!candidate.startsWith(dist)) return undefined
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    const index = join(candidate, "index.html")
    if (existsSync(index)) return index
    return undefined
  }
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      // trailingSlash: "always" — /pricing -> /pricing/
      if (!url.pathname.endsWith("/") && !extname(url.pathname)) {
        const dir = join(dist, url.pathname)
        if (existsSync(join(dir, "index.html")))
          return Response.redirect(`${url.pathname}/${url.search}`, 308)
      }
      let file = resolveFile(url.pathname)
      let status = 200
      if (!file) {
        file = join(dist, "404.html")
        status = 404
      }
      const bunFile = Bun.file(file)
      const headers = new Headers({ "Content-Type": bunFile.type })
      for (const rule of rules)
        if (rule.pattern.test(url.pathname)) for (const [k, v] of rule.headers) headers.set(k, v)
      let body = new Uint8Array(await bunFile.arrayBuffer())
      if (
        COMPRESSIBLE.has(extname(file)) &&
        (req.headers.get("accept-encoding") ?? "").includes("gzip")
      ) {
        body = Bun.gzipSync(body)
        headers.set("Content-Encoding", "gzip")
        headers.set("Vary", "Accept-Encoding")
      }
      return new Response(body, { status, headers })
    },
  })
}

// --- lighthouse ---------------------------------------------------------------------------

type Report = {
  categories: Record<string, { score: number | null; auditRefs: { id: string; weight: number }[] }>
  audits: Record<
    string,
    {
      id: string
      title: string
      score: number | null
      scoreDisplayMode: string
      displayValue?: string
    }
  >
}

async function runLighthouse(
  url: string,
  formFactor: (typeof ALL_FORM_FACTORS)[number],
  out: string,
  attempt = 1,
): Promise<Report> {
  const bin = join(appDir, "node_modules/lighthouse/cli/index.js")
  const cmd = [
    "node",
    bin,
    url,
    "--output=json",
    `--output-path=${out}`,
    "--quiet",
    `--only-categories=${CATEGORIES.join(",")}`,
    "--chrome-flags=--headless=new --no-sandbox",
  ]
  if (formFactor === "desktop") cmd.push("--preset=desktop")
  const proc = Bun.spawn(cmd, {
    env: { ...process.env, CHROME_PATH: findChrome() },
    stdout: "pipe",
    stderr: "pipe",
  })
  const code = await proc.exited
  if (code !== 0) {
    const err = await new Response(proc.stderr).text()
    // Trace recording flakes now and then (NO_NAVSTART, NO_FCP): retry.
    if (attempt < 3) return runLighthouse(url, formFactor, out, attempt + 1)
    throw new Error(`lighthouse failed for ${url} (${formFactor}):\n${err.slice(-2000)}`)
  }
  return (await Bun.file(out).json()) as Report
}

function failingAudits(report: Report): string[] {
  const lines: string[] = []
  for (const cat of CATEGORIES) {
    for (const ref of report.categories[cat]?.auditRefs ?? []) {
      const audit = report.audits[ref.id]
      if (!audit || audit.score === null || audit.score >= 1) continue
      if (!["binary", "numeric", "metricSavings"].includes(audit.scoreDisplayMode)) continue
      // Diagnostics without weight (max-potential-fid, mostly-passing insights) are noise here.
      if (ref.weight === 0 && audit.scoreDisplayMode !== "binary" && audit.score >= 0.9) continue
      lines.push(
        `    [${cat}] ${audit.id}: ${audit.title} (score ${audit.score}${audit.displayValue ? `, ${audit.displayValue}` : ""})`,
      )
    }
  }
  return lines
}

async function main() {
  const liveUrl = arg("--url")
  const dist = resolve(arg("--dist") ?? join(appDir, "dist"))
  let server: ReturnType<typeof serve> | undefined
  let base: string
  if (liveUrl) {
    base = liveUrl.replace(/\/$/, "")
  } else {
    if (!existsSync(join(dist, "index.html")))
      throw new Error(`${dist} has no index.html; build first`)
    server = serve(dist)
    base = `http://127.0.0.1:${server.port}`
  }
  mkdirSync(outDir, { recursive: true })
  console.log(`Lighthouse against ${base}${liveUrl ? "" : ` (serving ${dist})`}\n`)

  const rows: string[][] = []
  const failures: string[] = []
  try {
    for (const page of PAGES) {
      for (const ff of FORM_FACTORS) {
        const name = `${page === "/" ? "home" : page.replaceAll("/", "")}-${ff}`
        const report = await runLighthouse(`${base}${page}`, ff, join(outDir, `${name}.json`))
        const scores = CATEGORIES.map((c) => Math.round((report.categories[c]?.score ?? 0) * 100))
        rows.push([page, ff, ...scores.map(String)])
        console.log(
          `${page.padEnd(12)} ${ff.padEnd(8)} ${scores.map((s) => String(s).padStart(4)).join(" ")}`,
        )
        const bad = failingAudits(report)
        if (scores.some((s) => s < 100) || bad.length) {
          if (scores.some((s) => s < 100)) failures.push(`${page} ${ff}`)
          for (const line of bad) console.log(line)
        }
      }
    }
  } finally {
    server?.stop(true)
  }

  console.log(`\n${"page".padEnd(12)} ${"form".padEnd(8)} perf a11y  bp  seo`)
  for (const r of rows)
    console.log(
      `${r[0].padEnd(12)} ${r[1].padEnd(8)} ${r
        .slice(2)
        .map((s) => s.padStart(4))
        .join(" ")}`,
    )
  console.log(`\nReports: ${outDir}`)
  if (failures.length) {
    console.log(`\nBelow 100: ${failures.join(", ")}`)
    process.exit(1)
  }
  console.log("\nAll scores 100.")
}

await main()
