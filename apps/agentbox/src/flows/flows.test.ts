import { expect, test } from "bun:test"
import { FlowRegistry } from "./flows"
import { explainClaude, hermesClaudeParser } from "./parsers"

const URL = "https://claude.ai/oauth/authorize?state=1"
/** Prints the URL, waits for a code, repeats it like the real CLIs do, and exits. */
const login = (exit: number) => [
  "bash",
  "-c",
  `echo '${URL}'; read -r code; sleep 0.3; echo "code was $code"; exit ${exit}`,
]
const waiting = (flows: FlowRegistry, id: string) =>
  flows.settleUntil(id, (f) => f.state === "waiting", 5000)

test("a wrong code ends in a sentence for the user, without the code", async () => {
  const flows = new FlowRegistry()
  const { flowId } = flows.start(login(1), hermesClaudeParser)
  expect(await waiting(flows, flowId)).toMatchObject({ url: URL, needsPaste: true })
  flows.write(flowId, "secret-code\r")
  await Bun.sleep(100)
  expect(flows.get(flowId).state).toBe("starting") // checking, not asking again
  const done = await flows.settle(flowId, 5000)
  expect(done.state).toBe("error")
  expect(done.message).toContain("That code didn't work")
  expect(done.message).not.toContain("secret-code")
  expect(() => flows.write(flowId, "again\r")).toThrow("Get a new link")
})

test("a flow is done only after onDone finished", async () => {
  const flows = new FlowRegistry()
  let saved = false
  const { flowId } = flows.start(login(0), hermesClaudeParser, {
    onDone: async () => {
      await Bun.sleep(300)
      saved = true
    },
  })
  await waiting(flows, flowId)
  flows.write(flowId, "good-code\r")
  expect((await flows.settle(flowId, 5000)).state).toBe("done")
  expect(saved).toBe(true)
})

test("explainClaude tells a network problem from a wrong code", () => {
  expect(explainClaude("Token exchange failed: timed out", true)).toContain("could not reach")
  expect(explainClaude("", false)).toContain("stopped before it finished")
})
