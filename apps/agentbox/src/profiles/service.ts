import { existsSync } from "node:fs"
import {
  type Check,
  type Profile,
  type ProfileDraft,
  ProfileDraft as ProfileDraftSchema,
  SoulRole,
} from "@workspace/contract"
import { z } from "zod"
import type { BoxTemplate } from "../cloud/config"
import type { Hermes } from "../hermes/hermes"
import {
  assistants,
  describeProfile,
  descriptionOf,
  modelOf,
  profileHome,
  sameModel,
} from "../hermes/profiles"
import type { Kv } from "../kv"
import { log } from "../log"
import type { SoulService } from "../soul/service"

const META = "profiles.meta"
const ACE = {
  name: "Ace",
  purpose: "Your main assistant: plans, hands coding to agents and reports.",
}
const RESERVED = new Set(["default", "ace", "hermes", "root", "admin", "agentbox", "default-ace"])

type Meta = Record<string, { name: string; role: string; purpose: string }>

/** Role template per onboarding role, for drafts without AI. */
const ROLE_PROFILE: Record<
  string,
  { slug: string; name: string; role: z.infer<typeof SoulRole>; purpose: string }
> = {
  developer: {
    slug: "reviewer",
    name: "Reviewer",
    role: "developer",
    purpose: "Reviews pull requests and diffs, runs the tests, and hands fixes to coding agents.",
  },
  manager: {
    slug: "inbox",
    name: "Inbox assistant",
    role: "manager",
    purpose:
      "Triages mail and messages, drafts replies (never sends), and keeps a list of follow-ups.",
  },
  "founder-ops": {
    slug: "ops-brief",
    name: "Ops",
    role: "manager",
    purpose: "Prepares the morning brief: calendar, inbox highlights, open decisions.",
  },
  devops: {
    slug: "ops",
    name: "Ops",
    role: "ops",
    purpose:
      "Triages alerts by impact, checks recent deploys first, proposes a rollback before a fix.",
  },
  finance: {
    slug: "bookkeeping",
    name: "Bookkeeping",
    role: "manager",
    purpose: "Checks invoices for sums, tax and due dates and prepares the monthly numbers.",
  },
  personal: {
    slug: "household",
    name: "Household",
    role: "manager",
    purpose: "Plans trips, meals and errands and keeps an eye on letters and dates.",
  },
  data: {
    slug: "analyst",
    name: "Analyst",
    role: "data",
    purpose: "Answers data questions with read-only queries and shows the query with every answer.",
  },
  support: {
    slug: "support",
    name: "Support",
    role: "support",
    purpose:
      "Clusters incoming tickets, drafts answers from the docs, flags bugs for the developers.",
  },
  "designer-marketer": {
    slug: "designer",
    name: "Designer",
    role: "designer",
    purpose: "Drafts copy and design variants and checks them against the brand notes.",
  },
}

const toSlug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "")
    .slice(0, 64)

const EMPTY = { skills: [], mcps: [], crons: [], soul: "" }

const Saved = ProfileDraftSchema.pick({ slug: true, name: true, role: true, purpose: true })

const LlmDrafts = z.object({
  profiles: z
    .array(
      z.object({
        slug: z.string(),
        name: z.string(),
        role: SoulRole,
        purpose: z.string(),
      }),
    )
    .min(1)
    .max(3),
})

/** Extracts the first JSON object from a model reply (tolerates prose and code fences). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1]
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)
  return JSON.parse(candidate)
}

export class ProfileService {
  constructor(
    private readonly d: {
      hermes: Hermes
      kv: Kv
      soul: SoulService
      /** Onboarding facts: roles, about, repos. */
      context: () => { roles: string[]; about: string; repos: string[] }
      /** Gives a new profile the box's wiring (paseo MCP server, bridge); `agentbox up` repairs it. */
      wire?: (slug: string) => Promise<void>
    },
  ) {}

  private meta(): Meta {
    return this.d.kv.get<Meta>(META) ?? {}
  }

  list(): Profile[] {
    const { home } = this.d.hermes
    const meta = this.meta()
    const ace = modelOf(home)
    const thinksWith = (dir: string) => {
      const own = modelOf(dir)
      return {
        model: own?.model ?? null,
        provider: own?.provider ?? null,
        followsAce: !own || sameModel(own, ace),
      }
    }
    return [
      {
        slug: "default",
        ...ACE,
        role: "orchestrator",
        isDefault: true,
        ...thinksWith(home),
      },
      ...assistants(home).map((slug) => {
        const dir = profileHome(home, slug)
        const { name, purpose } = descriptionOf(dir)
        return {
          slug,
          name: name ?? meta[slug]?.name ?? slug,
          role: meta[slug]?.role ?? "custom",
          purpose: purpose || meta[slug]?.purpose || "",
          isDefault: false,
          ...thinksWith(dir),
        }
      }),
    ]
  }

  /** Readable names for assistants from before they were written to their files. */
  async describe() {
    const { home } = this.d.hermes
    const repair = async (dir: string, { name, purpose }: typeof ACE) => {
      if (existsSync(dir) && !descriptionOf(dir).name) await describeProfile(dir, name, purpose)
    }
    await repair(home, ACE)
    for (const [slug, meta] of Object.entries(this.meta()))
      await repair(profileHome(home, slug), meta)
  }

  /** Can every assistant answer? Only once Ace can: before that the setup is not done. */
  checks(): Check[] {
    if (!modelOf(this.d.hermes.home)) return []
    return this.list()
      .filter((p) => !p.isDefault)
      .map(({ slug, name, model }) => ({
        id: `assistant.${slug}`,
        level: model ? "ok" : "fail",
        message: model ? `${name}: ready` : `${name}: has no model and cannot answer`,
      }))
  }

  private template(): ProfileDraft[] {
    const { roles } = this.d.context()
    const picks = [...new Set(roles)]
      .map((r) => ROLE_PROFILE[r])
      .filter((p): p is NonNullable<typeof p> => Boolean(p))
    const unique = [
      ...new Map(
        (picks.length
          ? picks
          : [ROLE_PROFILE.developer as NonNullable<(typeof ROLE_PROFILE)[string]>]
        ).map((p) => [p.slug, p]),
      ).values(),
    ]
    const taken = new Set(this.slugs())
    return unique
      .filter((p) => !taken.has(p.slug))
      .slice(0, 3)
      .map((p) => ({ ...p, ...EMPTY }))
  }

  async draft(): Promise<{ profiles: ProfileDraft[]; source: "ai" | "template" }> {
    const ctx = this.d.context()
    const taken = new Set(this.slugs())
    const prompt = [
      "You design specialist assistant profiles for a personal agentbox.",
      `User roles: ${ctx.roles.join(", ") || "unknown"}. About the user: ${ctx.about || "n/a"}.`,
      `Repos: ${ctx.repos.join(", ") || "none yet"}.`,
      `Assistants that exist already (do not repeat them): ${[...taken].join(", ") || "none"}.`,
      `Allowed roles: ${SoulRole.options.join(", ")}.`,
      "Propose 1 to 3 profiles that complement the main orchestrator. Keep every purpose under 200 characters.",
      "Reply in English with one line of compact JSON only, no prose, no code fence:",
      '{"profiles":[{"slug":"lowercase-dashes","name":"Short name","role":"<allowed role>","purpose":"one or two sentences"}]}',
    ].join("\n")
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const reply = await this.d.hermes.chat(prompt, { timeoutMs: 120_000 })
        const parsed = LlmDrafts.parse(extractJson(reply))
        const drafts: ProfileDraft[] = []
        for (const p of parsed.profiles) {
          const slug = toSlug(p.slug)
          if (!slug || RESERVED.has(slug) || taken.has(slug)) continue
          taken.add(slug)
          drafts.push(
            ProfileDraftSchema.parse({
              slug,
              name: p.name.slice(0, 60),
              role: p.role,
              purpose: p.purpose.slice(0, 600),
              // Written on create from the name and purpose, unless the owner writes their own.
              ...EMPTY,
            }),
          )
        }
        if (drafts.length) return { profiles: drafts, source: "ai" }
      } catch (err) {
        log.warn(
          { attempt, err: (err as Error).message.slice(0, 200) },
          "profile draft from AI failed",
        )
      }
    }
    return { profiles: this.template(), source: "template" }
  }

  async create(d: ProfileDraft): Promise<Profile> {
    if (RESERVED.has(d.slug)) throw new Error(`"${d.slug}" is reserved`)
    const dir = profileHome(this.d.hermes.home, d.slug)
    if (existsSync(dir)) throw new Error(`An assistant called "${d.slug}" already exists`)
    await this.d.hermes.runOk(
      ["profile", "create", d.slug, "--no-alias", "--description", d.purpose.slice(0, 200)],
      { timeoutMs: 120_000 },
    )
    await this.d
      .wire?.(d.slug)
      .catch((err) =>
        log.warn(
          { slug: d.slug, err: (err as Error).message.slice(0, 200) },
          "profile wiring failed",
        ),
      )
    const soul = d.soul.trim()
      ? d.soul
      : await this.d.soul.composeProfile(d.role, d.name, d.purpose, d.slug)
    await this.d.soul.save(soul, d.slug)
    this.d.kv.set(META, {
      ...this.meta(),
      [d.slug]: { name: d.name, role: d.role, purpose: d.purpose },
    })
    await describeProfile(dir, d.name, d.purpose)
    return this.list().find((p) => p.slug === d.slug) as Profile
  }

  /** The assistants of the box's template. One that fails or exists does not stop the others. */
  async createFrom({ roles, assistants }: Pick<BoxTemplate, "roles" | "assistants">) {
    const role = ROLE_PROFILE[roles[0] ?? ""]?.role ?? "manager"
    for (const { name, purpose } of assistants) {
      await this.create({ ...EMPTY, slug: toSlug(name), name, role, purpose }).catch((err) =>
        log.warn({ name, err: (err as Error).message.slice(0, 200) }, "template assistant failed"),
      )
    }
  }

  /** The assistants of a restored download; the ones that are here already stay. Names the ones that failed. */
  async restore(list: unknown) {
    const taken = this.slugs()
    const failed: string[] = []
    for (const p of z.array(Saved).parse(list)) {
      if (p.slug === "default" || taken.includes(p.slug)) continue
      await this.create({ ...EMPTY, ...p }).catch((err) => {
        log.warn(
          { slug: p.slug, err: (err as Error).message.slice(0, 200) },
          "assistant not restored",
        )
        failed.push(p.name)
      })
    }
    return failed
  }

  async remove(slug: string) {
    if (slug === "default") return { ok: false, message: "Your main assistant stays" }
    const r = await this.d.hermes.run(["profile", "delete", slug, "--yes"], { timeoutMs: 60_000 })
    const meta = this.meta()
    delete meta[slug]
    this.d.kv.set(META, meta)
    return { ok: r.code === 0, message: r.code === 0 ? null : r.stderr.trim().slice(0, 300) }
  }

  slugs() {
    return this.list()
      .filter((p) => !p.isDefault)
      .map((p) => p.slug)
  }
}
