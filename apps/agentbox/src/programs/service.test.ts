import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CatalogItem } from "@workspace/contract"
import type { CatalogService } from "../catalog/service"
import { FlowRegistry } from "../flows/flows"
import type { CliService } from "../git/clis"
import type { Kv } from "../kv"
import { ProgramFiles, splitPackage } from "./files"
import { ProgramService, packageIn, signInArgs } from "./service"

const ID = "cli.demo"
// Signed in is whoever has the file "token"; the sign in asks for it.
const DEMO = `#!/bin/bash
case "$1" in
  login) read -rp "Paste your token: " t; [ "$t" = right ] && echo "$t" > "$HOME/token" ;;
  whoami) [ -f "$HOME/token" ] && echo "Signed in as mara@example.com" ;;
  logout) rm "$HOME/token" ;;
esac`

const item = (over: Partial<CatalogItem> = {}) =>
  ({
    ...{ id: ID, kind: "cli", name: "Demo", summary: "A demo.", source: ["curated"], tier: "T1" },
    ...{ pinned_version: "1.2.0", install: { cli: { npm: "@acme/demo@1.2.0", bin: "demo" } } },
    sign_in: { start: ["login"], check: ["whoami"], signOut: ["logout"] },
    ...over,
  }) as CatalogItem

let home: string
const flows = new FlowRegistry()

function service(program = item()) {
  const kv = new Map<string, unknown>()
  const changes: string[][] = []
  const programs: ProgramService = new ProgramService({
    catalog: { item: () => program, remember: () => undefined } as unknown as CatalogService,
    installed: () => new Set([program.id, "skill.other"]),
    files: new ProgramFiles(home),
    flows,
    clis: { status: async () => [] } as unknown as CliService,
    kv: {
      get: (k: string) => kv.get(k),
      set: (k: string, v: unknown) => kv.set(k, v),
    } as unknown as Kv,
    home,
    openInBox: async () => undefined,
    afterChange: async () => void changes.push(programs.signedIn()),
  })
  return { programs, changes }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "programs-"))
  const pkg = join(home, ".local/share/agentbox/programs", ID, "node_modules")
  mkdirSync(join(pkg, "@acme/demo"), { recursive: true })
  mkdirSync(join(pkg, ".bin"))
  mkdirSync(join(home, ".local/bin"), { recursive: true })
  writeFileSync(join(pkg, "@acme/demo/package.json"), `{"version":"1.1.0"}`)
  writeFileSync(join(pkg, ".bin/demo"), DEMO, { mode: 0o755 })
  symlinkSync(
    `../share/agentbox/programs/${ID}/node_modules/.bin/demo`,
    join(home, ".local/bin/demo"),
  )
})
afterEach(() => {
  flows.stop()
  rmSync(home, { recursive: true, force: true })
})

test("signs in with a question, tells the assistants and signs out", async () => {
  const { programs, changes } = service()
  const flow = await programs.signIn(ID)
  expect(flow.question).toMatchObject({ text: "Paste your token", secret: true })
  expect(await programs.signIn(ID)).toMatchObject({ flowId: flow.flowId })
  flows.answer(flow.flowId, { question: flow.question?.id ?? "", text: "right" })
  expect(await flows.settle(flow.flowId, 5000)).toMatchObject({
    ...{ state: "done", user: "mara@example.com" },
  })
  expect(changes.at(-1)).toEqual(["demo (mara@example.com)"])
  expect(await programs.list()).toMatchObject([
    { version: "1.1.0", newVersion: "1.2.0", signIn: { state: "in", command: null } },
  ])
  await programs.signOut(ID)
  expect(programs.isSignedIn(ID)).toBe(false)
  expect(changes.at(-1)).toEqual([])
})

test("a refused answer is no sign in", async () => {
  const { programs } = service()
  const flow = await programs.signIn(ID)
  flows.answer(flow.flowId, { question: flow.question?.id ?? "", text: "wrong" })
  expect((await flows.settle(flow.flowId, 5000)).state).toBe("error")
  expect(programs.isSignedIn(ID)).toBe(false)
})

test("only the owner's own programs take another command", async () => {
  const own = service(item({ source: ["npm"], tier: "T3" }))
  await own.programs.signIn(ID, "demo login --plain")
  expect((await own.programs.list())[0]?.signIn?.command).toBe("demo login --plain")
  const checked = service()
  await checked.programs.signIn(ID, "demo logout")
  expect((await checked.programs.list())[0]?.signIn?.command).toBeNull()
})

test("reads names and commands the way people paste them", () => {
  expect(packageIn("npm install -g @infisical/cli@latest")).toBe("@infisical/cli")
  expect(packageIn("https://www.npmjs.com/package/netlify-cli")).toBe("netlify-cli")
  expect(packageIn("sudo npm i -g fly")).toBe("fly")
  expect(packageIn("curl x | bash")).toBe("curl")
  expect(packageIn("../../etc")).toBeNull()
  expect(signInArgs("demo auth login", "demo")).toEqual(["auth", "login"])
  expect(signInArgs("login", "demo")).toEqual(["login"])
  expect(() => signInArgs("demo", "demo")).toThrow("Enter how")
  expect(() => signInArgs("demo login --token=abc", "demo")).toThrow("Leave out the key")
  expect(splitPackage("@acme/demo@1.2.0")).toEqual({ name: "@acme/demo", version: "1.2.0" })
})

test("removes only its own link", async () => {
  const files = new ProgramFiles(home)
  const cli = { npm: "@acme/demo@1.2.0", bin: "demo" }
  await expect(files.install("cli.other", cli, () => undefined)).rejects.toThrow("already a demo")
  // This very version is there already: nothing is fetched.
  await files.install(ID, { ...cli, npm: "@acme/demo@1.1.0" }, () => undefined)
  await files.remove("cli.other", cli)
  expect(existsSync(files.link("demo"))).toBe(true)
  await files.remove(ID, cli)
  expect(existsSync(files.link("demo"))).toBe(false)
  expect(files.version(ID, cli)).toBeNull()
})
