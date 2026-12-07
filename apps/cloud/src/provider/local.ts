// BOX_PROVIDER=local, for development on a throwaway VM and the hosted e2e only: the one box is
// this machine, with the release already installed. Creating a server applies its user data
// here as root, the way cloud-init would on a fresh VM (write_files, then runcmd). Power and
// delete only change the bookkeeping, as in the fake.
import { openSync } from "node:fs"
import { dirname } from "node:path"
import type { Clock } from "../runtime"
import { FakeProvider } from "./fake"
import { type CreateServer, ProviderError } from "./provider"

interface CloudConfig {
  write_files: { path: string; permissions: string; content: string }[]
  runcmd: string[][]
}

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** The user data as one shell script; it goes to `sh` on stdin, so no token lands in argv. */
export function userDataScript(userData: string) {
  const c = Bun.YAML.parse(userData) as CloudConfig
  return [
    "set -e",
    "umask 077",
    ...c.write_files.flatMap((f) => [
      `mkdir -p ${q(dirname(f.path))}`,
      `printf %s ${q(f.content)} > ${q(f.path)}`,
      `chmod ${f.permissions} ${q(f.path)}`,
    ]),
    "umask 022",
    ...c.runcmd.map((cmd) => cmd.map(q).join(" ")),
    "",
  ].join("\n")
}

export class LocalProvider extends FakeProvider {
  constructor(
    clock: Clock,
    private readonly logFile: string,
  ) {
    super(clock)
    this.bootMs = 0
    this.powerMs = 0
  }

  override async create(input: CreateServer) {
    if (this.servers.size)
      throw new ProviderError("this machine already runs a box", "resource_unavailable")
    const server = await super.create(input)
    const out = openSync(this.logFile, "a")
    Bun.spawn(["sudo", "-n", "sh", "-s"], {
      stdin: new Blob([userDataScript(input.userData)]),
      stdout: out,
      stderr: out,
    })
    return server
  }

  /** The release on this machine is the image. */
  override async findImage() {
    return "local"
  }
}
