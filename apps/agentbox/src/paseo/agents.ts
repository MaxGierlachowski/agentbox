import { execOk } from "../exec"

/** The fields of `paseo ls --json` (0.19.1) that tell who works where. */
interface Listed {
  id: string
  name: string
  status: string
  /** The home folder is written as `~`. */
  cwd: string
  backgroundWork?: { count?: number; runningCount?: number } | null
}

export interface WorkingAgent {
  id: string
  name: string
  cwd: string
}

/** Coding agents that work right now, in a turn or in the background. */
export const workingAgents = (list: Listed[], home: string): WorkingAgent[] =>
  list
    .filter((a) => {
      const background = a.backgroundWork?.runningCount ?? a.backgroundWork?.count ?? 0
      return a.status === "running" || background > 0
    })
    .map(({ id, name, cwd }) => ({ id, name, cwd: cwd.replace(/^~(?=\/|$)/, home) }))

export async function listWorkingAgents(home: string) {
  const { stdout } = await execOk(["paseo", "ls", "--all", "--global", "--json"], {
    env: { HOME: home },
    timeoutMs: 30_000,
  })
  return workingAgents(JSON.parse(stdout) as Listed[], home)
}
