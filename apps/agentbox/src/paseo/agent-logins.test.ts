import { afterAll, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowRegistry } from "../flows/flows"
import { AgentLogins } from "./agent-logins"

const home = mkdtempSync(join(tmpdir(), "agent-logins-"))
afterAll(() => rmSync(home, { recursive: true, force: true }))

// Answers like Claude Code 2.1.358; signed in is who has the file `ok`.
const bin = join(home, "claude")
writeFileSync(
  bin,
  `#!/bin/bash
ok="$CLAUDE_CONFIG_DIR/ok"
case "$2" in
  get) echo "$3:"; if [ -f "$ok" ]; then echo "  Status: \u2714 Connected"; else echo "  Status: ! Needs authentication"; fi ;;
  login) printf 'Visit this URL to authorize:\n  https://design.test/oauth?state=1\n\nWaiting\n'; sleep 0.3; touch "$ok" ;;
  logout) rm -f "$ok" ;;
esac
`,
)
chmodSync(bin, 0o755)

test("signs in one account after the other and is connected once all are", async () => {
  const homes = ["Work", "Private"].map((name) => ({ name, dir: join(home, name) }))
  for (const { dir } of homes) mkdirSync(dir)
  const flows = new FlowRegistry()
  const signedIn: string[] = []
  const logins = new AgentLogins({
    ...{ flows, home, bin },
    homes: () => homes,
    onSignedIn: (name) => void signedIn.push(name),
  })
  const signIn = async () => {
    const flow = await logins.start("design")
    expect(flow).toMatchObject({ url: "https://design.test/oauth?state=1", needsPaste: false })
    expect((await flows.settle(flow.flowId, 5000)).state).toBe("done")
  }
  expect(await logins.state("design")).toMatchObject({ state: "login", message: "Work" })
  await signIn()
  expect(await logins.state("design")).toMatchObject({ state: "login", message: "Private" })
  await signIn()
  expect(await logins.state("design")).toMatchObject({ state: "connected", message: null })
  expect(signedIn).toEqual(["design", "design"])
  await logins.signOut("design")
  expect(homes.some(({ dir }) => existsSync(join(dir, "ok")))).toBe(false)
})
