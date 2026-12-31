import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProgramFiles } from "./files"

const TOOL = '#!/bin/sh\necho "tool 1.4.0 mode=$TOOL_MODE"\n'
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex")

let home: string
let system: string
const work = mkdtempSync(join(tmpdir(), "programs-src-"))
// An archive with the program in a folder, as releases are packed.
mkdirSync(join(work, "tool-1.4.0/bin"), { recursive: true })
writeFileSync(join(work, "tool-1.4.0/bin/tool"), TOOL, { mode: 0o755 })
writeFileSync(join(work, "tool-1.4.0/README"), "read me")
Bun.spawnSync(["tar", "-czf", join(work, "tool.tar.gz"), "-C", work, "tool-1.4.0"])
const archive = new Uint8Array(readFileSync(join(work, "tool.tar.gz")))
// A vendor's script: installs into ~/.local/bin, falls back to sudo like many do.
const SCRIPT = `#!/bin/bash
set -e
mkdir -p "$HOME/.local/bin"
printf '%s' '${TOOL.replaceAll("\n", "\\n")}' | sed 's/\\\\n/\\n/g' > "$HOME/.local/bin/tool"
chmod +x "$HOME/.local/bin/tool"
echo "home=$HOME" > "$HOME/where"
if [ -n "$ROOT" ]; then sudo true; fi
`
const files: Record<string, string | Uint8Array> = {
  "/tool": TOOL,
  "/tool.tar.gz": archive,
  "/page": "<html>not a program</html>",
  "/install.sh": SCRIPT,
  "/root.sh": `ROOT=1\n${SCRIPT}`,
}
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => {
    const body = files[new URL(req.url).pathname]
    return body ? new Response(body) : new Response("no", { status: 404 })
  },
})
const at = (path: string) => `http://127.0.0.1:${server.port}${path}`
const lines: string[] = []
const onLine = (l: string) => void lines.push(l)

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "programs-home-"))
  system = join(home, "system-bin")
  mkdirSync(system)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
afterAll(() => {
  server.stop(true)
  rmSync(work, { recursive: true, force: true })
})

const run = (args: string[] = []) =>
  Bun.spawnSync([join(home, ".local/bin/tool"), ...args])
    .stdout.toString()
    .trim()

test("a program from an address, exactly the confirmed file, with its environment", async () => {
  const programs = new ProgramFiles(home, [system])
  const cli = { url: at("/tool"), sha256: sha(TOOL), bin: "tool" }
  await programs.install("cli.d-tool", cli, onLine, undefined, { TOOL_MODE: "fs" })
  expect(run()).toBe("tool 1.4.0 mode=fs")
  await programs.relink("cli.d-tool", cli, { TOOL_MODE: "it's" })
  expect(run()).toBe("tool 1.4.0 mode=it's")
  // Installing it again fetches nothing.
  files["/tool"] = "#!/bin/sh\necho changed\n"
  await programs.install("cli.d-tool", cli, onLine)
  expect(run()).toBe("tool 1.4.0 mode=")
  await programs.remove("cli.d-tool", cli)
  expect(existsSync(join(home, ".local/bin/tool"))).toBe(false)
  // The file at the address is another one now.
  await expect(programs.install("cli.d-tool", cli, onLine)).rejects.toThrow("changed since")
  files["/tool"] = TOOL
})

test("a program out of an archive", async () => {
  const programs = new ProgramFiles(home, [system])
  const cli = { url: at("/tool.tar.gz"), sha256: sha(archive), bin: "tool" }
  await programs.install("cli.d-tool", cli, onLine)
  expect(run()).toBe("tool 1.4.0 mode=")
  const wrong = { ...cli, bin: "other" }
  await expect(programs.install("cli.d-other", wrong, onLine)).rejects.toThrow(
    "no program called other",
  )
  const page = { url: at("/page"), sha256: sha(files["/page"] as string), bin: "page" }
  await expect(programs.install("cli.d-page", page, onLine)).rejects.toThrow("neither")
})

test("an install script runs in a home of its own and gets no root", async () => {
  const programs = new ProgramFiles(home, [system])
  const cli = {
    script: at("/install.sh"),
    sha256: sha(SCRIPT),
    bin: "tool",
    shell: "bash" as const,
  }
  await programs.install("cli.s-tool", cli, onLine)
  expect(run()).toBe("tool 1.4.0 mode=")
  // The real home stays as it was.
  expect(existsSync(join(home, "where"))).toBe(false)
  expect(programs.version("cli.s-tool", cli)).toBe("1.4.0")
  const root = { ...cli, script: at("/root.sh"), sha256: sha(files["/root.sh"] as string) }
  await expect(programs.install("cli.s-root", { ...root, bin: "tool2" }, onLine)).rejects.toThrow()
  expect(lines.join("\n")).toContain("agentbox: no root here")
  const changed = { ...cli, sha256: sha("other") }
  await expect(programs.install("cli.s-x", { ...changed, bin: "x" }, onLine)).rejects.toThrow(
    "script changed",
  )
})

test("never takes the name of a program of the box or of another one", async () => {
  writeFileSync(join(system, "tool"), "")
  const programs = new ProgramFiles(home, [system])
  const cli = { url: at("/tool"), sha256: sha(TOOL), bin: "tool" }
  await expect(programs.install("cli.d-tool", cli, onLine)).rejects.toThrow(
    "has a program called tool",
  )
  const free = new ProgramFiles(home, [])
  await free.install("cli.d-tool", cli, onLine)
  await expect(free.install("cli.d-tool2", cli, onLine)).rejects.toThrow("already a tool")
  // Removing another program leaves this one's command alone.
  await free.remove("cli.d-tool2", cli)
  expect(run()).toBe("tool 1.4.0 mode=")
})

test("a command in ~/.local/bin that is not ours is never written over", async () => {
  mkdirSync(join(home, ".local/bin"), { recursive: true })
  writeFileSync(join(home, ".local/bin/tool"), "#!/bin/sh\necho mine\n", { mode: 0o755 })
  const programs = new ProgramFiles(home, [system])
  const cli = { url: at("/tool"), sha256: sha(TOOL), bin: "tool" }
  await expect(programs.install("cli.d-tool", cli, onLine)).rejects.toThrow("already a tool")
  expect(run()).toBe("mine")
})
