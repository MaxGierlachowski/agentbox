import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CatalogItem } from "@workspace/contract"
import type { CatalogService } from "../catalog/service"
import { FlowRegistry } from "../flows/flows"
import type { CliService } from "../git/clis"
import type { Kv } from "../kv"
import { ProgramFiles, splitPackage } from "./files"
import { checkEnv, ProgramService, packageIn, signInArgs } from "./service"

const ID = "cli.demo"
// Signed in is whoever has the file "token"; the sign in asks for it.
// With DEMO_TOKEN it signs in without asking, as a personal access token does.
const DEMO = `#!/bin/bash
case "$1" in
  login) [ -f "$HOME/token" ] && { echo "Already authenticated"; exit 1; }
    if [ -n "$DEMO_TOKEN" ]; then t=$DEMO_TOKEN; else read -rp "Paste your token: " t; fi
    [ "$t" = right ] && echo "$t" > "$HOME/token" && echo "logins" >> "$HOME/count" ;;
  whoami) [ -f "$HOME/token" ] && [ ! -f "$HOME/expired" ] && echo "Signed in as mara@example.com" ;;
  logout) rm -f "$HOME/token" "$HOME/expired" ;;
  odd) printf 'Pick a colour then Enter> '; read -r c; [ "$c" = green ] && echo "$c" > "$HOME/token" ;;
  env) echo "mode=$DEMO_MODE token=$DEMO_TOKEN" ;;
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

let vault: Map<string, string>

function service(program = item()) {
  const kv = new Map<string, unknown>()
  vault = new Map<string, string>()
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
    secrets: {
      set: async (ref: string, value: string) => void vault.set(ref, value),
      delete: async (ref: string) => vault.delete(ref),
      has: (ref: string) => vault.has(ref),
      reveal: (ref: string) => vault.get(ref) ?? "",
    },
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
  expect(() => signInArgs("login --personal-access-token pst_1", "demo")).toThrow("Leave out")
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

const own = () => item({ source: ["web"], tier: "T3" })
const wrapper = () => readFileSync(join(home, ".local/bin/demo"), "utf8")

test("an own program signs in with a secret that only the box hands over", async () => {
  const { programs } = service(own())
  const shown = await programs.configure({
    ...{ id: ID, check: "whoami", env: { DEMO_MODE: "fs" } },
    secrets: { DEMO_TOKEN: "right" },
  })
  expect(shown.setup).toEqual({
    ...{ command: "login", check: "whoami", signOut: "logout", env: { DEMO_MODE: "fs" } },
    ...{ secrets: ["DEMO_TOKEN"], renew: false },
  })
  expect(JSON.stringify(shown)).not.toContain("right")
  // Ace and the agents get the environment through the command, never the secret.
  expect(wrapper()).toContain("export DEMO_MODE='fs'")
  expect(wrapper()).not.toContain("right")
  const out = Bun.spawnSync([join(home, ".local/bin/demo"), "env"]).stdout.toString()
  expect(out.trim()).toBe("mode=fs token=")
  const flow = await programs.signIn(ID)
  expect((await flows.settle(flow.flowId, 5000)).state).toBe("done")
  expect(programs.isSignedIn(ID)).toBe(true)
  // Removing the program takes the secret with it.
  await programs.forget(ID)
  expect(vault.size).toBe(0)
})

test("a session that ran out is renewed by the box, only where the owner wants it", async () => {
  const { programs } = service(own())
  const logins = () => readFileSync(join(home, "count"), "utf8").trim().split("\n").length
  await programs.configure({ id: ID, check: "whoami", secrets: { DEMO_TOKEN: "right" } })
  await flows.settle((await programs.signIn(ID)).flowId, 5000)
  programs.start(200)
  rmSync(join(home, "token"))
  await Bun.sleep(800)
  // Without `renew` the box does not look again by itself, let alone sign in.
  expect(logins()).toBe(1)
  await programs.configure({ id: ID, renew: true })
  await flows.settle((await programs.signIn(ID)).flowId, 5000)
  rmSync(join(home, "token"))
  await Bun.sleep(1500)
  programs.stop()
  expect(programs.isSignedIn(ID)).toBe(true)
  expect(existsSync(join(home, "token"))).toBe(true)
  expect(logins()).toBe(3)
})

test("a renewal ends what is left of the old session first, where the owner says how", async () => {
  const { programs } = service(own())
  // Like pass-cli: the expired session is still there, and `login` refuses while it is.
  await programs.configure({ id: ID, check: "whoami", signOut: "", renew: false })
  await programs.configure({ id: ID, secrets: { DEMO_TOKEN: "right" }, renew: true })
  const expired = async () => {
    await flows.settle((await programs.signIn(ID)).flowId, 5000)
    expect(programs.isSignedIn(ID)).toBe(true)
    writeFileSync(join(home, "expired"), "")
    programs.start(100)
    await Bun.sleep(1200)
    programs.stop()
  }
  await expired()
  expect(programs.isSignedIn(ID)).toBe(false)
  rmSync(join(home, "token"))
  rmSync(join(home, "expired"))
  const shown = await programs.configure({ id: ID, signOut: "demo logout" })
  expect(shown.setup?.signOut).toBe("logout")
  expect(shown.signIn?.canSignOut).toBe(true)
  await expired()
  expect(programs.isSignedIn(ID)).toBe(true)
  expect(existsSync(join(home, "expired"))).toBe(false)
})

test("renewing needs a check and a secret", async () => {
  const { programs } = service(own())
  await expect(programs.configure({ id: ID, check: "", renew: true })).rejects.toThrow(
    "Renewing needs",
  )
})

test("the environment of a program holds no key and changes nothing of the box", () => {
  expect(checkEnv({ PROTON_PASS_KEY_PROVIDER: "fs" })).toEqual({ PROTON_PASS_KEY_PROVIDER: "fs" })
  expect(() => checkEnv({ PATH: "/tmp" })).toThrow("cannot be set")
  expect(() => checkEnv({ LD_PRELOAD: "/tmp/x.so" })).toThrow("cannot be set")
  expect(() => checkEnv({ PROTON_PASS_PERSONAL_ACCESS_TOKEN: "x" })).toThrow("sounds secret")
  expect(() => checkEnv({ MODE: "a\nb" })).toThrow("one line")
  expect(() => checkEnv({ MODE: "pst_8f2Kq9xZ0aL3mN7vB1cD4eF6gH5jR2tY" })).toThrow(
    "looks like a key",
  )
  expect(() => checkEnv({ "a b": "x" })).toThrow("no name")
})

test("the box's own programs cannot be set up", async () => {
  const { programs } = service()
  await expect(programs.configure({ id: ID, env: { MODE: "x" } })).rejects.toThrow("itself")
})

test("questions the rules cannot read are answered on the screen", async () => {
  const { programs } = service(own())
  const flow = await programs.signIn(ID, "demo odd")
  await Bun.sleep(800)
  const screen = programs.screen(flow.flowId)
  expect(screen.lines.join("\n")).toContain("Pick a colour then Enter>")
  expect(screen.cursor.col).toBeGreaterThan(10)
  const typed = await programs.type(flow.flowId, { text: "green", secret: true, keys: ["enter"] })
  expect(typed.lines.join("\n")).not.toContain("green")
  expect((await flows.settle(flow.flowId, 5000)).state).toBe("done")
  expect(programs.screen(flow.flowId).state).toBe("done")
  expect(() => programs.screen("other")).toThrow("Unknown")
})
