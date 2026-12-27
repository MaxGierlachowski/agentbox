import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { hostname } from "node:os"
import { dirname, join } from "node:path"
import { SOUL_GENERATED_END, SOUL_GENERATED_START, type SoulPlaceholder } from "@workspace/contract"
import { writeFileAtomic } from "@workspace/infra/fs"
import type { CatalogData } from "../catalog/service"
import { isStockOrEmptySoul } from "./hermes-stock"
import { rulesIn, withRules } from "./rules"

export type SoulValues = Record<SoulPlaceholder, string>

/** Replaces `{{name}}` placeholders; unknown names stay visible so tests catch them. */
export function render(template: string, values: Partial<SoulValues>) {
  return template.replace(/\{\{\s*([a-z.]+)\s*\}\}/g, (m, key: string) => {
    const v = values[key as SoulPlaceholder]
    return v === undefined ? m : v.trim() || "none"
  })
}

/** First line of every SOUL agentbox composed; a SOUL without it or our block is not ours. */
export const SOUL_MARKER = "<!-- agentbox:soul -->"

/** base + box facts + role + optional purpose section. */
export function compose(
  templates: CatalogData["soul"],
  role: string,
  values: Partial<SoulValues>,
  purpose?: string,
) {
  const parts = [
    templates["soul-base"],
    templates["box-facts"],
    templates[`role-${role}`] ?? templates["role-orchestrator"],
  ]
  // Its own headings go one level down, so the section ends where the purpose ends.
  if (purpose) parts.push(`# Your purpose\n${purpose.trim().replace(/^# /gm, "## ")}`)
  return `${SOUL_MARKER}\n${parts
    .filter(Boolean)
    .map((p) => render(p as string, values).trim())
    .join("\n\n")}\n`
}

const blockRe = () =>
  new RegExp(`${escapeRe(SOUL_GENERATED_START)}[\\s\\S]*?${escapeRe(SOUL_GENERATED_END)}`, "g")
function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Lines agentbox used to write outside the generated block, where later answers never arrived. */
const OLD_LINES: [RegExp, string][] = [
  [/^You are Hermes, (.*'s assistant on their personal Agentbox)/m, "You are Ace, $1"],
  [/^(You work for .* only\.) Language: .*\. Timezone: .*\.$/m, "$1"],
]

/** Rewrites only the generated blocks; user edits elsewhere survive. */
export function refreshGenerated(markdown: string, freshBlock: string) {
  for (const [old, now] of OLD_LINES) markdown = markdown.replace(old, now)
  // "# About <owner>" with a "Roles:" line moved into the block; text the user changed there stays.
  markdown = markdown.replace(
    /^# About ([^\n]*)\n((?:(?!# |<!--)[^\n]*\n)*?)Roles: [^\n]*\n+(?=# |<!--)/m,
    (_section, name: string, body: string) =>
      body.trim() === "none" || freshBlock.includes(body.trim())
        ? ""
        : `# Notes about ${name}\n${body.trim()}\n\n`,
  )
  if (!blockRe().test(markdown)) return `${markdown.trimEnd()}\n\n${freshBlock.trim()}\n`
  return markdown.replace(blockRe(), () => freshBlock.trim())
}

const isOurs = (text: string) => text.includes(SOUL_MARKER) || text.includes(SOUL_GENERATED_START)

export function generatedBlock(templates: CatalogData["soul"], values: Partial<SoulValues>) {
  const facts = render(templates["box-facts"] ?? "", values)
  return facts.match(blockRe())?.[0] ?? facts.trim()
}

export class SoulService {
  constructor(
    private readonly deps: {
      hermesHome: string
      templates: CatalogData["soul"]
      /** Current box facts (user, accounts, repos, CLIs) and the connectors of this profile. */
      values: (profile: string | null) => Promise<SoulValues>
      /** Role template for the default profile. */
      role: () => string
      /** What the box is for, for a SOUL composed from scratch. */
      purpose?: string
    },
  ) {}

  private last: Promise<unknown> = Promise.resolve()

  /** One change at a time: each reads the file first, and would undo what another wrote meanwhile. */
  private inTurn<T>(change: () => Promise<T>): Promise<T> {
    const run = this.last.then(change)
    this.last = run.catch(() => undefined)
    return run
  }

  private file(profile: string | null = null) {
    return profile
      ? join(this.deps.hermesHome, "profiles", profile, "SOUL.md")
      : join(this.deps.hermesHome, "SOUL.md")
  }

  /** Our SOUL if agentbox wrote one; null for none or Hermes' stock SOUL. */
  private ours(profile: string | null = null) {
    const file = this.file(profile)
    if (!existsSync(file)) return null
    const text = readFileSync(file, "utf8")
    return isOurs(text) ? text : null
  }

  /**
   * The user's own SOUL: one agentbox did not write and that is not Hermes' stock text (e.g. an
   * imported Hermes home). Null otherwise. agentbox never replaces it without an explicit reset.
   */
  private foreign(profile: string | null = null) {
    const file = this.file(profile)
    if (!existsSync(file)) return null
    const text = readFileSync(file, "utf8")
    return isOurs(text) || isStockOrEmptySoul(text) ? null : text
  }

  async get() {
    const values = await this.deps.values(null)
    const generated = generatedBlock(this.deps.templates, values)
    // A foreign SOUL is shown as it is, so saving from the editor keeps the user's text.
    const markdown =
      this.ours() ??
      this.foreign() ??
      compose(this.deps.templates, this.deps.role(), values, this.deps.purpose)
    return { markdown, generated }
  }

  save(markdown: string, profile: string | null = null) {
    return this.inTurn(() => this.write(markdown, profile))
  }

  private async write(markdown: string, profile: string | null = null) {
    const file = this.file(profile)
    await mkdir(dirname(file), { recursive: true })
    await writeFileAtomic(file, markdown.endsWith("\n") ? markdown : `${markdown}\n`, 0o644)
    return this.get()
  }

  async rules() {
    return { rules: rulesIn((await this.get()).markdown) }
  }

  saveRules(rules: string[]) {
    return this.inTurn(async () => {
      await this.write(withRules((await this.get()).markdown, rules))
      return this.rules()
    })
  }

  /**
   * Explicit reset: composes a new SOUL from the templates and the owner's answers. The replaced
   * file stays next to it (never overwriting an earlier backup).
   */
  regenerate() {
    return this.inTurn(async () => {
      await this.backUp()
      return this.write(await this.composed())
    })
  }

  /**
   * At the start and end of the setup: refreshes our SOUL, or takes over a missing, empty or stock
   * SOUL. A foreign SOUL stays exactly as it is.
   */
  ensure() {
    return this.inTurn(() => this.takeOver())
  }

  private async takeOver() {
    if (this.foreign()) return { ...(await this.get()), written: false }
    const current = this.ours()
    if (!current) await this.backUp()
    const markdown = current
      ? refreshGenerated(current, generatedBlock(this.deps.templates, await this.deps.values(null)))
      : await this.composed()
    return { ...(await this.write(markdown)), written: true }
  }

  private async composed() {
    return compose(
      this.deps.templates,
      this.deps.role(),
      await this.deps.values(null),
      this.deps.purpose,
    )
  }

  /** Keeps Hermes' stock text as SOUL.md.hermes-default, everything else as SOUL.md.before-agentbox. */
  private async backUp() {
    const file = this.file()
    if (!existsSync(file)) return
    const text = readFileSync(file, "utf8")
    if (!isStockOrEmptySoul(text)) await writeFileAtomic(this.freeBackup(file), text, 0o644)
    else if (text.trim()) await writeFileAtomic(`${file}.hermes-default`, text, 0o644)
  }

  private freeBackup(file: string) {
    const base = `${file}.before-agentbox`
    if (!existsSync(base)) return base
    for (let i = 2; ; i++) if (!existsSync(`${base}.${i}`)) return `${base}.${i}`
  }

  /** Composes a profile SOUL (agent profiles on onboarding screen 8). */
  async composeProfile(role: string, name: string, purpose: string, profile: string) {
    const values = { ...(await this.deps.values(profile)), "agent.name": name }
    return compose(this.deps.templates, role, values, purpose)
  }

  /** Refreshes box facts in every SOUL on the box after a change (accounts, repos, MCPs). */
  refreshAll(profiles: string[]) {
    return this.inTurn(() => this.refresh([null, ...profiles]))
  }

  private async refresh(profiles: (string | null)[]) {
    for (const p of profiles) {
      const current = this.ours(p)
      if (!current) continue
      const block = generatedBlock(this.deps.templates, await this.deps.values(p))
      await writeFileAtomic(this.file(p), refreshGenerated(current, block), 0o644)
    }
  }
}

export const boxHostname = () => hostname()
