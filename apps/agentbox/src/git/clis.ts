import type { CliStatus, LoginFlow } from "@workspace/contract"
import { exec, which } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import { ghParser, glabParser } from "../flows/parsers"
import { log } from "../log"
import type { RunService } from "../runs/service"

type CliId = "gh" | "glab"

const DEFAULT_HOST: Record<CliId, string> = { gh: "github.com", glab: "gitlab.com" }

/** `workflow`: GitHub refuses pushes that change .github/workflows without it. */
const GITHUB_SCOPES = "admin:public_key,workflow"

const loginKey = (cli: CliId, host: string) => `${cli}@${host}`

export function noreplyIdentity(u: { id: number; login: string; name?: string | null }) {
  return { name: u.name?.trim() || u.login, email: `${u.id}+${u.login}@users.noreply.github.com` }
}

/** gh and glab, authenticated by the service user; tokens stay in the CLIs' own stores. */
export class CliService {
  /** `cli@host` → its latest sign-in. */
  private readonly logins = new Map<string, string>()

  constructor(
    private readonly deps: {
      flows: FlowRegistry
      runs: RunService
      home: string
      /** Runs after a successful sign-in; must not fail it. */
      onSignedIn?: (cli: CliId, host: string) => Promise<void>
    },
  ) {}

  private env() {
    return { HOME: this.deps.home, GH_PROMPT_DISABLED: undefined, NO_COLOR: "1" }
  }

  async version(cli: CliId) {
    if (!(await which(cli))) return null
    const r = await exec([cli, "--version"], { timeoutMs: 10_000 })
    return r.stdout.match(/(\d+\.\d+\.\d+)/)?.[1] ?? null
  }

  async user(cli: CliId, host = DEFAULT_HOST[cli]): Promise<string | null> {
    if (!(await which(cli))) return null
    if (cli === "gh") {
      const r = await exec(["gh", "api", "--hostname", host, "user", "--jq", ".login"], {
        env: this.env(),
        timeoutMs: 20_000,
      })
      return r.code === 0 ? r.stdout.trim() || null : null
    }
    const r = await exec(["glab", "api", "--hostname", host, "user"], {
      env: this.env(),
      timeoutMs: 20_000,
    })
    if (r.code !== 0) return null
    try {
      return (JSON.parse(r.stdout) as { username?: string }).username ?? null
    } catch {
      return null
    }
  }

  /** The commit identity GitHub offers: the profile name and the private no-reply address. */
  async githubIdentity() {
    const r = await exec(["gh", "api", "user"], { env: this.env(), timeoutMs: 20_000 })
    if (r.code !== 0) return null
    return noreplyIdentity(JSON.parse(r.stdout))
  }

  async status(): Promise<CliStatus[]> {
    return Promise.all(
      (["gh", "glab"] as const).map(async (id) => {
        const version = await this.version(id)
        const user = version ? await this.user(id) : null
        return {
          id,
          installed: Boolean(version),
          version,
          authed: Boolean(user),
          user,
          host: DEFAULT_HOST[id],
          flow: this.deps.flows.pending(this.logins.get(loginKey(id, DEFAULT_HOST[id]))),
        }
      }),
    )
  }

  /**
   * Git uses the CLI's own login over HTTPS, so repos work before the SSH key is added. (The logins below say
   * `--git-protocol ssh` only because both CLIs ask a question on the terminal for https.)
   */
  async useForGit(cli: CliId, host = DEFAULT_HOST[cli]) {
    const run = (argv: string[]) => exec(argv, { env: this.env(), timeoutMs: 15_000 })
    await run([cli, "config", "set", "git_protocol", "https", "--host", host])
    if (cli === "gh") await run(["gh", "auth", "setup-git", "--hostname", host])
    else
      await run([
        "git",
        "config",
        "--global",
        "--replace-all",
        `credential.https://${host}.helper`,
        "!glab auth git-credential",
      ])
  }

  private async signedIn(cli: CliId, host: string) {
    await this.useForGit(cli, host)
    await this.deps
      .onSignedIn?.(cli, host)
      .catch((err) => log.warn({ err: (err as Error).message, cli }, "after sign-in"))
  }

  async authStart(cli: CliId, host = DEFAULT_HOST[cli]): Promise<LoginFlow> {
    if (!(await which(cli))) throw new Error(`${cli} is not installed yet`)
    // After a reload the user gets the code they may already have typed in, not a second one.
    const open = this.deps.flows.pending(this.logins.get(loginKey(cli, host)))
    if (open) return open
    const verify = async () => {
      const user = await this.user(cli, host)
      if (!user) throw new Error("The sign in did not finish. Try again.")
      await this.signedIn(cli, host)
      return user
    }
    const argv =
      cli === "gh"
        ? [
            "gh",
            "auth",
            "login",
            "--web",
            "--git-protocol",
            "ssh",
            "--skip-ssh-key",
            "--scopes",
            GITHUB_SCOPES,
            "-h",
            host,
          ]
        : [
            "glab",
            "auth",
            "login",
            "--device",
            "--hostname",
            host,
            "--git-protocol",
            "ssh",
            // Without these glab stops at a TUI question; there is no keyring on a headless box.
            "--container-registry-domains",
            `${host},${host}:443,registry.${host}`,
            "--insecure-storage",
          ]
    const flow = this.deps.flows.start(argv, cli === "gh" ? ghParser(verify) : glabParser(verify), {
      env: this.env(),
    })
    this.logins.set(loginKey(cli, host), flow.flowId)
    return this.deps.flows.settleUntil(
      flow.flowId,
      (f) => Boolean(f.code) || f.state === "error",
      15_000,
    )
  }

  async signOut(cli: CliId, host = DEFAULT_HOST[cli]) {
    const r = await exec([cli, "auth", "logout", "--hostname", host], {
      env: this.env(),
      timeoutMs: 20_000,
    })
    if (r.code !== 0 && (await this.user(cli, host)))
      throw new Error(`Could not sign out of ${host}`)
  }

  /** Personal access token fallback (token on stdin). */
  async setToken(cli: CliId, host: string, token: string): Promise<CliStatus> {
    this.deps.runs.addRedaction(token)
    const argv =
      cli === "gh"
        ? ["gh", "auth", "login", "--with-token", "-h", host, "--git-protocol", "ssh"]
        : ["glab", "auth", "login", "--stdin", "--hostname", host, "--git-protocol", "ssh"]
    const r = await exec(argv, { env: this.env(), stdin: `${token}\n`, timeoutMs: 30_000 })
    if (r.code !== 0) throw new Error(`${host} did not accept this token`)
    const user = await this.user(cli, host)
    if (user) await this.signedIn(cli, host)
    return {
      id: cli,
      installed: true,
      version: await this.version(cli),
      authed: Boolean(user),
      user,
      host,
    }
  }
}
