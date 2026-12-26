/**
 * packages/ace/src is a copy of agentbox-ui's shared/ace (Ace's sphere and the introduction), so both
 * products show the same picture and agentbox-ui builds without this repository.
 *
 *   bun scripts/sync-ace.ts           copy agentbox-ui main (or: a commit, a branch)
 *   bun scripts/sync-ace.ts --check   fail when the copy differs from the commit in source.json
 */
import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"

const REPO = "MaxGierlachowski/agentbox-ui"
const FILES = ["sphere.ts", "scene.ts", "scene-text.ts", "scene-en.ts"]
const PACKAGE = join(import.meta.dir, "..", "packages", "ace")
const SRC = join(PACKAGE, "src")
const LOCK = join(PACKAGE, "source.json")

// agentbox-ui type-checks these files with its own, less strict settings.
const HEADER =
  "// @ts-nocheck Copy of agentbox-ui shared/ace. Do not edit, run `bun scripts/sync-ace.ts`.\n"

async function get(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return res
}

async function source(commit: string) {
  const texts = await Promise.all(
    FILES.map(async (name) => {
      const url = `https://raw.githubusercontent.com/${REPO}/${commit}/shared/ace/${name}`
      return [name, HEADER + (await (await get(url)).text())] as const
    }),
  )
  return Object.fromEntries(texts)
}

async function check() {
  const { commit } = await Bun.file(LOCK).json()
  const files = await source(commit)
  const found = (await readdir(SRC)).sort()
  const differs = [...new Set([...FILES, ...found])].filter((name) => !(name in files))
  for (const name of FILES) {
    const file = Bun.file(join(SRC, name))
    if (!(await file.exists()) || (await file.text()) !== files[name]) differs.push(name)
  }
  if (differs.length) {
    console.error(`packages/ace differs from ${REPO}@${commit}: ${differs.join(", ")}`)
    console.error("Change shared/ace in agentbox-ui, then run: bun scripts/sync-ace.ts")
    process.exit(1)
  }
  console.log(`packages/ace is ${REPO}@${commit}`)
}

async function sync(ref: string) {
  const res = await get(`https://api.github.com/repos/${REPO}/commits/${ref}`)
  const { sha } = (await res.json()) as { sha: string }
  const files = await source(sha)
  await rm(SRC, { recursive: true, force: true })
  await mkdir(SRC, { recursive: true })
  for (const name of FILES) await Bun.write(join(SRC, name), files[name] ?? "")
  await Bun.write(LOCK, `${JSON.stringify({ repo: REPO, commit: sha }, null, 2)}\n`)
  console.log(`packages/ace ← ${REPO}@${sha}`)
}

const arg = process.argv[2]
if (arg === "--check") await check()
else await sync(arg ?? "main")
