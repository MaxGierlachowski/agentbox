import { basename } from "node:path"
import type { CatalogItem, FittingApp, Found, FoundDetail, RoleId } from "@workspace/contract"
import { parseRepoUrl } from "../git/git"
import type { Kv } from "../kv"
import { log } from "../log"
import type { ToolkitService } from "../toolkit/service"
import { fittingApps } from "./fitting"
import type { CatalogService } from "./service"
import { type SkillRepos, shortHash } from "./skill-repos"
import { acceptCode, isCommunity, publisherOfItem, runsOf, trustOf } from "./trust"

const SKILLS_SH = "https://skills.sh/api/search"
const LIMIT = 30

/** Shown first while nothing is searched. The public directories have no list like this for us. */
const POPULAR = [
  ...["github", "notion", "linear", "gmail", "google-calendar", "google-drive", "slack", "sentry"],
  ...["stripe", "atlassian", "figma", "canva"],
].map((name) => `mcp.${name}`)
const POPULAR_SKILLS = [
  ...["frontend-design", "microsoft-office", "pdf", "webapp-testing", "humanizer", "skill-creator"],
  ...["canvas-design", "requesting-code-review", "systematic-debugging", "claude-api"],
].map((name) => `skill.${name}`)
const isPartOfBox = ({ id, install }: CatalogItem) =>
  id === "mcp.paseo" || ("skill" in install && install.skill.source === "agentbox")
const popularity = (item: CatalogItem) => {
  const at = [...POPULAR, ...POPULAR_SKILLS].indexOf(item.id)
  return at < 0 ? Number.POSITIVE_INFINITY : at
}

/** A skill of skills.sh: it becomes an item once somebody looks at it, with the commit of that moment. */
interface Listed {
  id: string
  repo: string
  name: string
  installs: number
}

const address = (item: CatalogItem) =>
  "mcp" in item.install && item.install.mcp.transport === "http"
    ? new URL(item.install.mcp.url).href
    : null

/** The search for people: our catalog first, then the public directories. */
export class Directory {
  constructor(
    private readonly d: {
      catalog: CatalogService
      kv: Kv
      repos: SkillRepos
      toolkit: Pick<ToolkitService, "viaCloud" | "isAgentsOnly" | "readSkill" | "usedBy" | "skills">
      /** What the owner does and which code lies on the box. */
      work: () => { roles: RoleId[]; repos: { path: string; fullName: string }[] }
    },
  ) {}

  found(item: CatalogItem): Found {
    const listed = this.d.kv.get<Listed>(`catalog.listed.${item.id}`)
    return {
      ...this.d.catalog.hit(item),
      trust: trustOf(item),
      publisher: publisherOfItem(item),
      installs: listed?.installs ?? null,
      blocked: item.blocked ?? null,
    }
  }

  async find({ q, kind }: { q: string; kind: "mcp" | "skill" }) {
    const words = q.trim()
    const own = this.d.catalog.curated({ q: words, kind }).filter((i) => !isPartOfBox(i))
    if (!words) {
      own.sort((a, b) => popularity(a) - popularity(b) || 0)
      // What the owner took from elsewhere is only listed here.
      if (kind === "skill") own.push(...this.d.toolkit.skills().filter((i) => !own.includes(i)))
    }
    const verified = own.map((item) => this.found(item))
    // Two letters fit thousands of entries and none of them well.
    if (words.length < 2) return { hits: verified, offline: false }
    try {
      const more = kind === "mcp" ? await this.connectors(words) : await this.skills(words)
      return { hits: [...verified, ...more].slice(0, LIMIT + verified.length), offline: false }
    } catch (err) {
      log.warn({ kind, err: (err as Error).message.slice(0, 200) }, "directory not reachable")
      return { hits: verified, offline: true }
    }
  }

  /** What Ace proposes to connect. */
  async fitting(): Promise<FittingApp[]> {
    const { roles, repos } = this.d.work()
    const isLeft = (id: string) => {
      const item = this.d.catalog.offered(id)
      return item !== null && !item.blocked && !this.d.catalog.hit(item).installed
    }
    const apps = await fittingApps(roles, repos, isLeft)
    return apps.flatMap(({ id, repo }) => {
      const item = this.d.catalog.offered(id)
      return item ? [{ ...this.found(item), repo }] : []
    })
  }

  private async connectors(q: string) {
    // The same service under another name: ours is the one we tried.
    const known = new Set(this.d.catalog.data.items.map(address))
    const items = await this.d.catalog.registry(q)
    return items
      .filter((i) => !address(i) || !known.has(address(i)))
      .slice(0, LIMIT)
      .map((item) => this.found(item))
  }

  private async skills(q: string): Promise<Found[]> {
    const query = new URLSearchParams({ q, limit: String(LIMIT) })
    const res = await fetch(`${SKILLS_SH}?${query}`, { signal: AbortSignal.timeout(6000) })
    if (!res.ok) throw new Error(`skills.sh answered ${res.status}`)
    const { skills = [] } = (await res.json()) as {
      skills?: { id: string; name: string; installs?: number; source: string }[]
    }
    const own = new Set(
      this.d.catalog.data.items.flatMap((i) =>
        "skill" in i.install && i.install.skill.repo
          ? [`${parseRepoUrl(i.install.skill.repo)?.fullName}/${basename(i.install.skill.path)}`]
          : [],
      ),
    )
    return skills
      .filter((s) => /^[\w.-]+\/[\w.-]+$/.test(s.source) && !own.has(`${s.source}/${s.name}`))
      .map((s) => {
        const repo = `https://github.com/${s.source}`
        const listed = { id: skillId(repo, s.name), repo, name: s.name, installs: s.installs ?? 0 }
        this.d.kv.set(`catalog.listed.${listed.id}`, listed)
        return this.found(
          this.d.catalog.item(listed.id) ??
            skillItem({ ...listed, sha: "0".repeat(40), path: s.name, summary: s.name }),
        )
      })
      .map((hit) => (hit.summary === hit.name ? { ...hit, summary: "" } : hit))
  }

  /** The skills of a repository the owner names. */
  async repoSkills(url: string) {
    const target = parseRepoUrl(url)
    if (!target) throw new Error("This is not the address of a repository.")
    // `/tree/main/skills/x` behind the repository is where people copy the address from.
    const [owner, name] = target.fullName.split("/")
    const isGithub = target.host === "github.com"
    const repo = `https://${target.host}/${isGithub ? `${owner}/${name}` : target.fullName}`
    const sha = await this.d.repos.head(repo)
    const skills = await this.d.repos.list(repo, sha)
    return skills.map(({ path, name, description }) => {
      const id = skillId(repo, basename(path))
      const item = skillItem({ id, repo, sha, path, name, summary: description })
      this.d.catalog.remember(item)
      return this.found(item)
    })
  }

  /** What exactly would be installed. Nothing of it runs. */
  async look(id: string): Promise<FoundDetail> {
    const listed = this.d.kv.get<Listed>(`catalog.listed.${id}`)
    // The owner's own connections are offered nowhere, only installed.
    const known = this.d.catalog.offered(id) ?? this.d.catalog.item(id)
    const item = listed ? await this.newest(listed) : known
    if (!item) throw new Error("This entry is gone. Search again.")
    const skill = "skill" in item.install ? item.install.skill : null
    const content = !skill
      ? null
      : skill.source === "git"
        ? await this.d.repos.read(skill.repo ?? "", skill.sha ?? "", skill.path)
        : await this.d.toolkit.readSkill(item)
    const viaCloud = this.d.toolkit.viaCloud(item)
    return {
      ...this.found(item),
      accept: isCommunity(item) ? acceptCode(item) : null,
      version: item.pinned_version,
      installedVersion: this.installedVersion(id),
      targets: this.d.toolkit.usedBy(id),
      runs: runsOf(item),
      keys: (viaCloud ? [] : item.env).map((v) => ({
        name: v.name,
        about: v.description ?? null,
        secret: v.secret,
        required: v.required,
        helpUrl: v.help_url ?? null,
      })),
      signIn: item.auth.type === "oauth",
      viaCloud,
      agentsOnly: this.d.toolkit.isAgentsOnly(id),
      text: content?.text ?? null,
      files: content?.files ?? [],
    }
  }

  private installedVersion(id: string) {
    const item = this.d.catalog.item(id)
    return item && this.d.catalog.hit(item).installed ? item.pinned_version : null
  }

  private async newest({ id, repo, name }: Listed) {
    const sha = await this.d.repos.head(repo)
    const known = this.d.catalog.offered(id)
    if (known?.pinned_version === sha) return known
    const all = await this.d.repos.list(repo, sha)
    const skill = all.find((s) => basename(s.path) === name) ?? all.find((s) => s.name === name)
    if (!skill) throw new Error("This skill is no longer in its repository.")
    const { path, description } = skill
    const item = skillItem({ id, repo, sha, path, name: skill.name, summary: description })
    this.d.catalog.remember(item)
    return item
  }
}

const skillId = (repo: string, name: string) => {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
  return `skill.s-${slug.replace(/^-+|-+$/g, "").slice(0, 40)}-${shortHash(`${repo}/${name}`)}`
}

const skillItem = (s: {
  id: string
  repo: string
  sha: string
  path: string
  name: string
  summary: string
}): CatalogItem => ({
  id: s.id,
  kind: "skill",
  name: s.name,
  summary: (s.summary || s.name).slice(0, 200),
  source: ["git"],
  tier: "T3",
  licence: "unknown",
  roles: [],
  install: {
    skill: { source: "git", repo: s.repo, sha: s.sha, path: s.path, category: "imported" },
  },
  auth: { type: "none" },
  env: [],
  targets: ["hermes", "paseo", "claude"],
  pinned_version: s.sha,
  homepage: s.repo,
  requires: [],
  tags: [],
  publisher: s.repo.replace(/^https:\/\//, ""),
})
