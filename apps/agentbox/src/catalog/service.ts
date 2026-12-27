import {
  type Bundle,
  type CatalogHit,
  type CatalogItem,
  type CatalogTexts,
  type RoleId,
  type Selection,
  type Suggestion,
  translateCatalog,
} from "@workspace/contract"
import type { Kv } from "../kv"
import { log } from "../log"
import data from "./catalog.gen.json" with { type: "json" }
import { searchRegistry } from "./registry"

export interface CatalogData {
  items: CatalogItem[]
  bundles: Bundle[]
  de: CatalogTexts
  /** "catalog/skills/<name>" → relative file path → content */
  skills: Record<string, Record<string, string>>
  /** SOUL template name (without .md) → content */
  soul: Record<string, string>
}

export const CATALOG = data as unknown as CatalogData

const REGISTRY_TTL_MS = 24 * 60 * 60 * 1000
const TIER_WEIGHT = { T0: 4, T1: 3, T2: 2, T3: 0 } as const

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** Text match: name hits weigh most, then id/tags, then summary. Prefix matches count. */
export function textScore(item: Pick<CatalogItem, "id" | "name" | "summary" | "tags">, q: string) {
  const terms = words(q)
  if (terms.length === 0) return 1
  const name = words(item.name)
  const ident = [...words(item.id), ...(item.tags ?? []).flatMap(words)]
  const summary = words(item.summary)
  let score = 0
  for (const t of terms) {
    const hit = (list: string[]) =>
      list.some((w) => w === t) ? 1 : list.some((w) => w.startsWith(t)) ? 0.6 : 0
    const s = hit(name) * 3 + hit(ident) * 2 + hit(summary)
    if (s === 0) return 0
    score += s
  }
  return score
}

const indexed = ({ items, bundles }: Pick<CatalogData, "items" | "bundles">) => ({
  items,
  bundles,
  byId: new Map(items.map((i) => [i.id, i])),
})

export class CatalogService {
  private readonly english
  private readonly german

  constructor(
    private readonly kv: Kv,
    private readonly installed: () => Set<string>,
    readonly data: CatalogData = CATALOG,
    private readonly language: () => string = () => "English",
  ) {
    this.english = indexed(data)
    this.german = indexed(translateCatalog(data, data.de))
  }

  /** The catalog in the owner's language. */
  private get own() {
    return this.language() === "German" ? this.german : this.english
  }

  /** An item as it is installed; one that is not, as it is offered. */
  item(id: string): CatalogItem | null {
    return (
      this.own.byId.get(id) ??
      this.kv.get<CatalogItem>(`catalog.installed.${id}`) ??
      this.kv.get<CatalogItem>(`catalog.registry.${id}`)
    )
  }

  /** An item as it is offered now; the installed one can be older. */
  offered(id: string): CatalogItem | null {
    return this.own.byId.get(id) ?? this.kv.get<CatalogItem>(`catalog.registry.${id}`)
  }

  /** Keeps an entry of a public directory, so that it can be looked at and installed. */
  remember(item: CatalogItem) {
    this.kv.set(`catalog.registry.${item.id}`, item)
  }

  /** From now on this is what the box has: a newer version comes only when the owner takes it. */
  keep(item: CatalogItem) {
    this.kv.set(`catalog.installed.${item.id}`, item)
  }

  kept(id: string) {
    return this.kv.get<CatalogItem>(`catalog.installed.${id}`) !== null
  }

  drop(id: string) {
    this.kv.delete(`catalog.installed.${id}`)
  }

  bundle(id: string) {
    return this.own.bundles.find((b) => b.id === id) ?? null
  }

  hit(item: CatalogItem, reason: string | null = null): CatalogHit {
    return {
      id: item.id,
      kind: item.kind,
      name: item.name,
      summary: item.summary,
      tier: item.tier,
      source: item.source,
      licence: item.licence,
      roles: item.roles,
      needsAuth: item.auth.type !== "none" || item.env.some((e) => e.secret),
      reason,
      installed: this.installed().has(item.id),
      homepage: item.homepage ?? null,
    }
  }

  /** The items of our own catalog that fit, best first. */
  curated(input: { q: string; kind?: "skill" | "mcp" | "cli"; roles?: RoleId[] }) {
    const roles = new Set(input.roles ?? [])
    return this.own.items
      .filter((i) => !input.kind || i.kind === input.kind)
      .map((item) => {
        // English words find an item in every language.
        const english = this.english.byId.get(item.id) ?? item
        const text = Math.max(textScore(item, input.q), textScore(english, input.q))
        const affinity = item.roles.some((r) => roles.has(r)) ? 1.5 : 1
        return { item, score: text * TIER_WEIGHT[item.tier] * affinity }
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
      .map((s) => s.item)
  }

  async search(input: {
    q: string
    kind?: "skill" | "mcp" | "cli"
    roles?: RoleId[]
    limit: number
  }) {
    const items = this.curated(input).slice(0, input.limit)
    const wantsMore = (input.kind ?? "mcp") === "mcp" && items.length < input.limit
    if (wantsMore && input.q.trim().length >= 2) {
      const seen = new Set(items.map((i) => i.name.toLowerCase()))
      const more = await this.registry(input.q).catch((err) => {
        log.debug({ err: (err as Error).message }, "registry search unavailable")
        return []
      })
      items.push(...more.filter((i) => !seen.has(i.name.toLowerCase())))
    }
    return items.slice(0, input.limit).map((item) => this.hit(item))
  }

  /** Live MCP Registry search, cached for a day. */
  async registry(q: string): Promise<CatalogItem[]> {
    const key = `catalog.found.${q.trim().toLowerCase()}`
    const cached = this.kv.get<{ at: number; ids: string[] }>(key)
    if (cached && Date.now() - cached.at < REGISTRY_TTL_MS)
      return cached.ids.flatMap((id) => this.offered(id) ?? [])
    const items = await searchRegistry(q.trim())
    for (const item of items) this.remember(item)
    this.kv.set(key, { at: Date.now(), ids: items.map((i) => i.id) })
    return items
  }

  get(id: string) {
    const item = this.item(id)
    if (!item) throw new Error(`Unknown catalog item ${id}`)
    return {
      ...this.hit(item),
      detail: {
        auth: item.auth,
        env: item.env.map((e) => ({
          name: e.name,
          secret: e.secret,
          required: e.required,
          help_url: e.help_url,
          description: e.description,
        })),
        requires: item.requires,
        notes: item.notes ?? null,
        targets: item.targets,
        pinned_version: item.pinned_version,
      },
    }
  }

  /** Work Ace can do on its own for these roles, with every title it may already run under. */
  workflows(roles: RoleId[]) {
    const crons = ({ bundles }: Pick<CatalogData, "bundles">) =>
      bundles
        .filter((b) => b.roles.some((r) => roles.includes(r)))
        .flatMap((b) => b.suggested_crons)
    const all = [...crons(this.english), ...crons(this.german)]
    return [...new Map(crons(this.own).map((c) => [c.name, c])).values()].map((cron) => ({
      ...cron,
      titles: all.filter((c) => c.name === cron.name).map((c) => c.title),
    }))
  }

  /** `base` plus the bundles of the chosen roles, opt-in items excluded. */
  suggest(input: { roles: RoleId[]; about?: string; refine: boolean }): Suggestion {
    const chosen = this.own.bundles.filter(
      (b) => b.id === "base" || b.roles.some((r) => input.roles.includes(r)),
    )
    const selection: Selection = { skills: [], mcps: [], clis: [] }
    const reasons: Record<string, string> = {}
    for (const b of chosen) {
      const optIn = new Set(b.opt_in)
      for (const [key, ids] of [
        ["skills", b.skills],
        ["mcps", b.mcps],
        ["clis", b.clis],
      ] as const) {
        for (const id of ids) {
          if (optIn.has(id) || selection[key].includes(id)) continue
          selection[key].push(id)
          reasons[id] = b.id === "base" ? "Part of every box" : `${b.name} bundle`
        }
      }
    }
    const roleBundles = chosen.filter((b) => b.id !== "base")
    const lead = roleBundles[0] ?? this.bundle("base")
    const alternatives = [
      ...(lead?.first_task_alternatives ?? []),
      ...roleBundles.slice(1).map((b) => b.first_task),
    ].slice(0, 3)
    const sites = [
      ...new Map(roleBundles.flatMap((b) => b.suggested_sites).map((s) => [s.url, s])).values(),
    ]
    const items = [...selection.skills, ...selection.mcps, ...selection.clis]
      .map((id) => this.item(id))
      .filter((i): i is CatalogItem => Boolean(i))
      .map((i) => this.hit(i, reasons[i.id] ?? null))
    // Opt-in items of the chosen bundles are offered, not preselected.
    const offered = roleBundles
      .flatMap((b) => b.opt_in.map((id) => ({ id, bundle: b.name })))
      .filter((o) => !reasons[o.id])
      .map((o) => {
        const item = this.item(o.id)
        return item ? this.hit(item, `Optional in the ${o.bundle} bundle`) : null
      })
      .filter((h): h is CatalogHit => Boolean(h))
    return {
      selection,
      reasons,
      firstTask: lead?.first_task ?? "",
      firstTaskAlternatives: alternatives,
      suggestedSites: sites.map((s) => s.url),
      items: [
        ...items,
        ...offered.filter((o, i, all) => all.findIndex((x) => x.id === o.id) === i),
      ],
    }
  }

  /** Items plus everything they require (`cli.uv` for uvx servers, …), without duplicates. */
  withRequirements(ids: string[]) {
    const out: string[] = []
    const visit = (id: string) => {
      if (out.includes(id)) return
      const item = this.item(id)
      for (const r of item?.requires ?? []) visit(r)
      out.push(id)
    }
    for (const id of ids) visit(id)
    return out
  }
}
