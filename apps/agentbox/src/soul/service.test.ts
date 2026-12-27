import { expect, test } from "bun:test"
import { SOUL_GENERATED_END, SOUL_GENERATED_START } from "@workspace/contract"
import { CATALOG } from "../catalog/service"
import { compose, generatedBlock, refreshGenerated, render } from "./service"

const values = {
  "agent.name": "Ace",
  "user.name": "Ada",
  "user.language": "English",
  "user.timezone": "Europe/Berlin",
  "user.about": "",
  "user.roles": "developer",
  "box.hostname": "box",
  "paseo.accounts": "work",
  "paseo.default": "work",
  "repos.list": "acme/api",
  "browser.sites": "github.com",
  "clis.authed": "gh (ada)",
  "git.name": "Ada",
  "git.email": "ada@example.com",
  "mcps.list": "Paseo",
  "delivery.home": "none",
  "delivery.targets": "local",
} as const

test("render fills placeholders and turns empty values into 'none'", () => {
  expect(render("{{user.name}} / {{user.about}}", values)).toBe("Ada / none")
})

test("compose is deterministic and leaves no placeholders", () => {
  const a = compose(CATALOG.soul, "orchestrator", values)
  expect(a).toBe(compose(CATALOG.soul, "orchestrator", values))
  expect(a).not.toMatch(/\{\{/)
  expect(a).toContain(SOUL_GENERATED_START)
  expect(a).toContain("acme/api")
})

test("regeneration rewrites only the generated block", () => {
  const original = compose(CATALOG.soul, "developer", values)
  const edited = original.replace("# Who you are", "# Who you are\nMy own note.")
  const next = refreshGenerated(
    edited,
    generatedBlock(CATALOG.soul, { ...values, "repos.list": "acme/web" }),
  )
  expect(next).toContain("My own note.")
  expect(next).toContain("acme/web")
  expect(next).not.toContain("acme/api")
  expect(next.split(SOUL_GENERATED_END)).toHaveLength(2)
})

test("ensure takes over Hermes' stock SOUL and keeps it as a backup", async () => {
  const { mkdtemp, readFile, writeFile } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { SoulService, SOUL_MARKER } = await import("./service")
  const { HERMES_STOCK_SOULS } = await import("./hermes-stock")
  const dir = await mkdtemp(join(tmpdir(), "soul-"))
  await writeFile(join(dir, "SOUL.md"), HERMES_STOCK_SOULS[0] as string)
  const soul = new SoulService({
    hermesHome: dir,
    templates: CATALOG.soul,
    values: async () => values,
    role: () => "orchestrator",
  })
  const { markdown } = await soul.ensure()
  expect(markdown.startsWith(SOUL_MARKER)).toBe(true)
  expect(markdown).toContain("Ada")
  expect(await readFile(join(dir, "SOUL.md.hermes-default"), "utf8")).toContain("Nous Research")
  // A second ensure keeps user edits outside the generated block.
  await soul.save(markdown.replace("# Who you are", "# Who you are\nMy note."))
  expect((await soul.ensure()).markdown).toContain("My note.")
})

// agentbox #32: a SOUL the user brought must survive onboarding.
async function soulBox(initial: string | null) {
  const { mkdtemp, writeFile } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { SoulService } = await import("./service")
  const dir = await mkdtemp(join(tmpdir(), "soul-"))
  const file = join(dir, "SOUL.md")
  if (initial !== null) await writeFile(file, initial)
  const soul = new SoulService({
    hermesHome: dir,
    templates: CATALOG.soul,
    values: async () => values,
    role: () => "orchestrator",
  })
  return { dir, file, soul }
}

test("ensure: a foreign SOUL is never touched", async () => {
  const { readFile, readdir } = await import("node:fs/promises")
  const mine = "# Persona\nYou are my assistant. Answer in German.\n"
  const { dir, file, soul } = await soulBox(mine)
  expect((await soul.ensure()).written).toBe(false)
  expect(await readFile(file, "utf8")).toBe(mine)
  expect((await readdir(dir)).sort()).toEqual(["SOUL.md"])
  // The editor shows the user's text, not a composed one.
  expect((await soul.get()).markdown).toBe(mine)
})

test("ensure: Hermes' stock SOUL, byte for byte, is taken over (and kept as a backup)", async () => {
  const { readFile } = await import("node:fs/promises")
  const { HERMES_STOCK_SOULS } = await import("./hermes-stock")
  const { SOUL_MARKER } = await import("./service")
  for (const stock of [HERMES_STOCK_SOULS[0] as string, `${HERMES_STOCK_SOULS[0]}\n`]) {
    const { file, soul } = await soulBox(stock)
    expect((await soul.ensure()).written).toBe(true)
    expect((await readFile(file, "utf8")).startsWith(SOUL_MARKER)).toBe(true)
    expect(await readFile(`${file}.hermes-default`, "utf8")).toBe(stock)
  }
  // One character off: the user's.
  const edited = `${HERMES_STOCK_SOULS[0]} Always answer in German.`
  const { file, soul } = await soulBox(edited)
  expect((await soul.ensure()).written).toBe(false)
  expect(await readFile(file, "utf8")).toBe(edited)
})

test("ensure: empty or missing SOUL is written", async () => {
  const { readFile } = await import("node:fs/promises")
  const { SOUL_MARKER } = await import("./service")
  for (const initial of [null, "", "\n  \n"]) {
    const { file, soul } = await soulBox(initial)
    expect((await soul.ensure()).written).toBe(true)
    expect((await readFile(file, "utf8")).startsWith(SOUL_MARKER)).toBe(true)
  }
})

test("ensure refreshes only the generated block of our own SOUL", async () => {
  const { readFile } = await import("node:fs/promises")
  const { file, soul } = await soulBox(null)
  const { markdown } = await soul.ensure()
  await soul.save(markdown.replace("# Who you are", "# Who you are\nMy note."))
  expect((await soul.ensure()).written).toBe(true)
  expect(await readFile(file, "utf8")).toContain("My note.")
})

test("reset replaces the text and keeps it as SOUL.md.before-agentbox", async () => {
  const { readFile } = await import("node:fs/promises")
  const { SOUL_MARKER } = await import("./service")
  const mine = "My very own persona.\n"
  const { file, soul } = await soulBox(mine)
  const { markdown } = await soul.regenerate()
  expect(markdown.startsWith(SOUL_MARKER)).toBe(true)
  expect(await readFile(`${file}.before-agentbox`, "utf8")).toBe(mine)
  // Edits to a text agentbox composed are reset too, and kept.
  await soul.save(markdown.replace("# Who you are", "# Who you are\nMy note."))
  expect((await soul.regenerate()).markdown).not.toContain("My note.")
  expect(await readFile(`${file}.before-agentbox.2`, "utf8")).toContain("My note.")
})

test("the composed text calls the assistant Ace", () => {
  expect(compose(CATALOG.soul, "orchestrator", values)).toContain("You are Ace, Ada's assistant")
})

test("language and work answered later reach a file from an older version", async () => {
  const { readFile } = await import("node:fs/promises")
  const old = `<!-- agentbox:soul -->
# Who you are
You are Hermes, Ada's assistant on their personal Agentbox (box).
You work for Ada only. Language: English. Timezone: UTC.

# How you work
- My own rule.

# About Ada
BODY
Roles: developer

${SOUL_GENERATED_START}
# This box
${SOUL_GENERATED_END}

# Your role: orchestrator
`
  const { file, soul } = await soulBox(old.replace("BODY", "none"))
  await soul.refreshAll([])
  const text = await readFile(file, "utf8")
  expect(text).toContain("You are Ace, Ada's assistant")
  expect(text).toContain("- My own rule.")
  expect(text).toContain("Language: English. Timezone: Europe/Berlin.")
  expect(text).not.toContain("Timezone: UTC")
  expect(text.match(/# About Ada/g)).toHaveLength(1)
  expect(text.match(/# Your role/g)).toHaveLength(1)
  // What the owner wrote there themselves stays.
  const b = await soulBox(old.replace("BODY", "I sail on Fridays."))
  await b.soul.ensure()
  expect(await readFile(b.file, "utf8")).toContain("# Notes about Ada\nI sail on Fridays.")
})

test("the purpose of the box is written once and then belongs to the owner", async () => {
  const { mkdtemp } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { SoulService } = await import("./service")
  const soul = new SoulService({
    hermesHome: await mkdtemp(join(tmpdir(), "soul-")),
    templates: CATALOG.soul,
    values: async () => values,
    role: () => "orchestrator",
    purpose: "# Rules\n- Never pay.",
  })
  const { markdown } = await soul.ensure()
  expect(markdown).toContain("# Your purpose\n## Rules\n- Never pay.")
  await soul.save(markdown.replace("- Never pay.", "- Ask before you pay."))
  expect((await soul.ensure()).markdown).toContain(
    "# Your purpose\n## Rules\n- Ask before you pay.",
  )
})

test("rules saved while the box facts are refreshed stay", async () => {
  const { soul } = await soulBox("")
  await soul.ensure()
  await Promise.all([
    soul.refreshAll([]),
    soul.saveRules(["Ask first.", "Be brief."]),
    soul.ensure(),
    soul.refreshAll([]),
  ])
  expect((await soul.rules()).rules).toEqual(["Ask first.", "Be brief."])
})
