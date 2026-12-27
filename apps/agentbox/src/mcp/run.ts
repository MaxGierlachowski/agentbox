import type { McpStdioInstall } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import { childEnv } from "../exec"

const REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** The command of a local connector with the owner's values in place of `${NAME}`. */
export function fillIn(m: McpStdioInstall, values: Record<string, string>) {
  const fill = (s: string) => s.replace(REF, (all, name: string) => values[name] ?? all)
  const env = Object.fromEntries(Object.entries(m.env ?? {}).map(([k, v]) => [k, fill(v)]))
  return { command: fill(m.command), args: m.args.map(fill), env: { ...values, ...env } }
}

/**
 * How Ace and the coding agents start a local connector that needs a key: `agentbox mcp-run` takes
 * the key from the secret store at that moment, so it lies in no config file.
 */
export const wrapped = (m: McpStdioInstall, refs: Record<string, string>) => ({
  command: "/usr/local/bin/agentbox",
  args: ["mcp-run", JSON.stringify({ ...m, refs })],
})

export async function runWrapped(
  spec: string,
  secrets: Pick<SecretStore, "openUnattended" | "has" | "reveal">,
) {
  const { refs, ...server } = JSON.parse(spec) as McpStdioInstall & { refs: Record<string, string> }
  await secrets.openUnattended()
  const values = Object.fromEntries(
    Object.entries(refs).flatMap(([name, ref]) =>
      secrets.has(ref) ? [[name, secrets.reveal(ref)]] : [],
    ),
  )
  const { command, args, env } = fillIn(server, values)
  const child = Bun.spawn([command, ...args], {
    env: childEnv(env),
    stdio: ["inherit", "inherit", "inherit"],
  })
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal))
  return child.exited
}
