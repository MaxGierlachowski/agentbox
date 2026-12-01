import { expect, test } from "bun:test"
import { SOUL_GENERATED_END, SOUL_GENERATED_START } from "@workspace/contract"
import { CATALOG } from "../catalog/service"
import { compose, generatedBlock, refreshGenerated, render } from "./service"

const values = {
  "agent.name": "Hermes",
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

test("regenerate takes over Hermes' stock SOUL and keeps it as a backup", async () => {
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
  const { markdown } = await soul.regenerate(false)
  expect(markdown.startsWith(SOUL_MARKER)).toBe(true)
  expect(markdown).toContain("Ada")
  expect(await readFile(join(dir, "SOUL.md.hermes-default"), "utf8")).toContain("Nous Research")
  // A second regenerate keeps user edits outside the generated block.
  await soul.save(markdown.replace("# Who you are", "# Who you are\nMy note."))
  expect((await soul.regenerate(false)).markdown).toContain("My note.")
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

test("ensure: a foreign SOUL is never touched (completed or skipped SOUL step)", async () => {
  const { readFile, readdir } = await import("node:fs/promises")
  const mine = "# Persona\nYou are my assistant. Answer in German.\n"
  for (const skipped of [false, true]) {
    const { dir, file, soul } = await soulBox(mine)
    const r = await soul.ensure({ skipped })
    expect(r.written).toBe(false)
    expect(await readFile(file, "utf8")).toBe(mine)
    expect((await readdir(dir)).sort()).toEqual(["SOUL.md"])
    // The editor shows the user's text, not a composed one.
    expect((await soul.get()).markdown).toBe(mine)
  }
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

test("ensure: empty or missing SOUL is written, except when the SOUL step was skipped", async () => {
  const { readFile } = await import("node:fs/promises")
  const { existsSync } = await import("node:fs")
  const { SOUL_MARKER } = await import("./service")
  for (const initial of [null, "", "\n  \n"]) {
    const a = await soulBox(initial)
    expect((await a.soul.ensure()).written).toBe(true)
    expect((await readFile(a.file, "utf8")).startsWith(SOUL_MARKER)).toBe(true)
    const b = await soulBox(initial)
    expect((await b.soul.ensure({ skipped: true })).written).toBe(false)
    if (initial === null) expect(existsSync(b.file)).toBe(false)
    else expect(await readFile(b.file, "utf8")).toBe(initial)
  }
})

test("ensure refreshes only the generated block of our own SOUL", async () => {
  const { readFile } = await import("node:fs/promises")
  const { file, soul } = await soulBox(null)
  const { markdown } = await soul.regenerate(false)
  await soul.save(markdown.replace("# Who you are", "# Who you are\nMy note."))
  expect((await soul.ensure()).written).toBe(true)
  expect(await readFile(file, "utf8")).toContain("My note.")
})

test("explicit reset replaces a foreign SOUL but keeps it as SOUL.md.before-agentbox", async () => {
  const { readFile } = await import("node:fs/promises")
  const { SOUL_MARKER } = await import("./service")
  const mine = "My very own persona.\n"
  const { file, soul } = await soulBox(mine)
  const { markdown } = await soul.regenerate(false)
  expect(markdown.startsWith(SOUL_MARKER)).toBe(true)
  expect(await readFile(`${file}.before-agentbox`, "utf8")).toBe(mine)
})
