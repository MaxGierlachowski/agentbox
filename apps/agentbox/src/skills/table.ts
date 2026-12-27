import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import type { CatalogItem, RunSummary, SkillTable } from "@workspace/contract"
import type { Directory } from "../catalog/directory"
import type { CatalogService } from "../catalog/service"
import { writeFileAtomic } from "../fs"
import type { Kv } from "../kv"
import { skillFolder, type ToolkitService } from "../toolkit/service"
import { detectRepo, type RepoFacts } from "./detect"
import { choiceFile, type RepoChoice } from "./repo-links"

const REPOS = "skills.repos"
const ACE = "ace"

/** Which skill Ace has and which the coding agents have in each repository. */
export class SkillTableService {
  constructor(
    private readonly d: {
      kv: Kv
      home: string
      catalog: CatalogService
      directory: Directory
      toolkit: ToolkitService
      repos: () => { path: string; fullName: string }[]
      /** Repositories that are being copied to the box. */
      arriving: () => { path: string; fullName: string }[]
    },
  ) {}

  private repos() {
    return this.d.kv.get<Record<string, string[]>>(REPOS) ?? {}
  }

  get saved() {
    return Object.keys(this.repos()).length > 0
  }

  get(): SkillTable {
    const saved = this.repos()
    const installed = this.d.toolkit.skills()
    const arriving = this.d.arriving()
    const isArriving = (path: string) => arriving.some((r) => r.path === path)
    const facts = this.d
      .repos()
      .filter((r) => !isArriving(r.path))
      .map((r) => ({ ...r, facts: detectRepo(r.path) as RepoFacts | null }))
    const all = [...facts, ...arriving.map((r) => ({ ...r, facts: null }))]
    const wanted = new Set([
      ...installed.map((i) => i.id),
      ...all.flatMap((r) => [...(r.facts?.suggested ?? []), ...(saved[r.path] ?? [])]),
    ])
    const skills = [...wanted].flatMap((id) => this.d.catalog.item(id) ?? [])
    const everywhere = installed.filter((i) => this.isEverywhere(i)).map((i) => i.id)
    const has = installed.filter((i) => this.d.toolkit.allows(i.id, ACE)).map((i) => i.id)
    return {
      skills: skills.map((item) => this.d.directory.found(item)),
      targets: [
        {
          ...{ id: ACE, name: "Ace", kind: null, tech: [], reading: false },
          suggested: has,
          selected: has,
          saved: this.d.kv.get<boolean>("skills.ace") === true,
        },
        ...all.map(({ path, fullName, facts }) => ({
          id: path,
          name: fullName,
          kind: facts?.kind ?? null,
          tech: facts?.tech ?? [],
          reading: facts === null,
          suggested: (facts?.suggested ?? []).filter((id) => this.d.catalog.item(id)),
          selected: saved[path] ?? everywhere,
          saved: path in saved,
        })),
      ],
    }
  }

  private isEverywhere(item: CatalogItem) {
    return this.d.toolkit.agentSkills().includes(skillFolder(item))
  }

  async save(
    choice: Record<string, string[]>,
    actor: string,
    accept: Record<string, string> = {},
  ): Promise<{ run: RunSummary | null }> {
    const { [ACE]: ace, ...repos } = choice
    const places = new Set([...this.d.repos(), ...this.d.arriving()].map((r) => r.path))
    const lost = Object.keys(repos).find((path) => !places.has(path))
    if (lost) throw new Error(`There is no project at ${lost}.`)
    const wanted = [...new Set(Object.values(choice).flat())]
    const unknown = wanted.find((id) => this.d.catalog.item(id)?.kind !== "skill")
    if (unknown) throw new Error(`Unknown skill ${unknown}`)

    const before = new Set(this.d.toolkit.skills().map((i) => i.id))
    const missing = wanted.filter((id) => !this.d.toolkit.installed().has(id))
    // First, because it can say no: then nothing has changed.
    const run = missing.length ? await this.d.toolkit.apply(missing, [], actor, { accept }) : null
    // What is there no longer has no use for a choice either.
    const kept = Object.entries({ ...this.repos(), ...repos }).filter(([path]) => places.has(path))
    this.d.kv.set(REPOS, Object.fromEntries(kept))
    if (ace) this.d.kv.set("skills.ace", true)
    const forAce = new Set(ace)
    // A new skill that only a repository asked for is not Ace's.
    const decided = ace ? [...new Set([...before, ...wanted])] : missing
    this.d.toolkit.chooseFor(ACE, Object.fromEntries(decided.map((id) => [id, forAce.has(id)])))
    await this.d.toolkit.share()
    return { run }
  }

  /** Writes what the start of a coding agent reads (`linkRepoSkills`). */
  async publish() {
    if (!this.saved) return
    const folders = (ids: string[]) =>
      ids.flatMap((id) => {
        const item = this.d.catalog.item(id)
        const isOn = item && this.d.toolkit.installed().has(id)
        return isOn && this.d.toolkit.allows(id, "agents") ? [skillFolder(item)] : []
      })
    const choice: RepoChoice = {
      everywhere: this.d.toolkit.agentSkills(),
      repos: Object.fromEntries(
        Object.entries(this.repos()).map(([path, ids]) => [path, folders(ids)]),
      ),
    }
    const file = choiceFile(this.d.home)
    await mkdir(dirname(file), { recursive: true })
    await writeFileAtomic(file, `${JSON.stringify(choice, null, 2)}\n`, 0o600)
  }
}
