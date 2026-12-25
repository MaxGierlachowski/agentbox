import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb } from "@workspace/infra/db"
import { CATALOG } from "../catalog/service"
import type { Hermes } from "../hermes/hermes"
import { Kv } from "../kv"
import { SoulService, type SoulValues } from "../soul/service"
import { extractJson, ProfileService } from "./service"

test("extractJson reads fenced or embedded JSON", () => {
  expect(extractJson('Sure!\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
  expect(extractJson('Here: {"profiles":[]} done')).toEqual({ profiles: [] })
})

async function box(reply: string) {
  const home = await mkdtemp(join(tmpdir(), "profiles-"))
  const soul = new SoulService({
    hermesHome: home,
    templates: CATALOG.soul,
    values: async () => ({ "user.name": "Ada" }) as SoulValues,
    role: () => "orchestrator",
  })
  const hermes = {
    home,
    chat: async () => reply,
    runOk: async ([, , slug]: string[]) =>
      void (await mkdir(join(home, "profiles", slug as string), { recursive: true })),
  } as unknown as Hermes
  const profiles = new ProfileService({
    hermes,
    kv: new Kv(openDb(":memory:")),
    soul,
    context: () => ({ roles: ["developer"], about: "", repos: [] }),
  })
  const text = (slug: string) => readFile(join(home, "profiles", slug, "SOUL.md"), "utf8")
  return { profiles, text }
}

test("an edited name and purpose reach the instructions", async () => {
  const { profiles, text } = await box(
    '{"profiles":[{"slug":"reviewer","name":"Reviewer","role":"developer","purpose":"Old purpose"}]}',
  )
  const draft = (await profiles.draft()).profiles[0]
  if (!draft) throw new Error("no draft")
  await profiles.create({ ...draft, name: "Bob", purpose: "New purpose" })
  expect(await text("reviewer")).toContain("You are Bob, Ada's assistant")
  expect(await text("reviewer")).toContain("New purpose")
  expect(await text("reviewer")).not.toContain("Old purpose")
})

test("creating an assistant that exists is refused and keeps its instructions", async () => {
  const { profiles, text } = await box("no json")
  const draft = (await profiles.draft()).profiles[0]
  if (!draft) throw new Error("no draft")
  await profiles.create(draft)
  const before = await text(draft.slug)
  expect(profiles.create({ ...draft, soul: "other" })).rejects.toThrow("already exists")
  expect(await text(draft.slug)).toBe(before)
  // It is not suggested again either.
  expect((await profiles.draft()).profiles).toEqual([])
})

test("a template brings its assistants; one that exists stays as it is", async () => {
  const { profiles } = await box("")
  await profiles.createFrom({
    roles: ["data"],
    assistants: [
      { name: "Prüfer 1", purpose: "Checks sums." },
      { name: "Prüfer 1", purpose: "Again." },
      { name: "Reports", purpose: "Writes the report." },
    ],
  })
  expect(profiles.list()).toMatchObject([
    { slug: "default" },
    { slug: "prufer-1", purpose: "Checks sums.", role: "data" },
    { slug: "reports" },
  ])
})
