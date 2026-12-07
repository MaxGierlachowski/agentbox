import { expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { GuideService, sseFrames } from "./service"

const frame = (data: unknown, event?: string) =>
  `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`
const delta = (content: string) => frame({ choices: [{ delta: { content } }] })

/** A fake Hermes API server: answers every chat request with the given SSE frames. */
function fakeHermes(script: (guide: GuideService) => string[]) {
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = []
  let guide: GuideService
  const fetchFn = (async (url: string, init: RequestInit) => {
    requests.push({
      url,
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
    })
    if (url.endsWith("/approval")) return new Response("{}")
    const body = script(guide).join("")
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }) as unknown as typeof fetch
  guide = new GuideService({
    kv: new Kv(openDb(":memory:")),
    apiKey: () => "k".repeat(32),
    fetch: fetchFn,
    redact: (t) => t.replaceAll("s3cret", "***"),
  })
  return { guide, requests }
}

const idle = async (g: GuideService) => {
  while (g.get().busy) await Bun.sleep(1)
}

test("streams the answer, tool lines and an opened screen into the transcript", async () => {
  const { guide, requests } = fakeHermes((g) => [
    delta("Hi! "),
    delta("What do you do?"),
    frame(
      { toolCallId: "t1", label: "agentbox api onboarding.get", status: "running" },
      "hermes.tool.progress",
    ),
    frame({ toolCallId: "t1", status: "completed" }, "hermes.tool.progress"),
    // Hermes opening a screen calls back into the API while the turn runs.
    (g.show("toolkit"), ""),
    delta("Tick what you want."),
    "data: [DONE]\n\n",
  ])
  guide.start()
  await idle(guide)
  const kinds = guide.get().items.map((i) => i.kind)
  expect(kinds).toEqual(["panel", "assistant", "tool", "assistant"])
  expect(guide.get().items[1]).toMatchObject({ text: "Hi! What do you do?" })
  expect(guide.get().items[2]).toMatchObject({ status: "done" })
  // Hidden kickoff, system prompt every turn, one session id.
  const body = requests[0]?.body as { messages: { role: string }[]; stream: boolean }
  expect(body.stream).toBe(true)
  expect(body.messages.map((m) => m.role)).toEqual(["system", "user"])
  expect(requests[0]?.headers.get("X-Hermes-Session-Id")).toStartWith("agentbox-setup-")
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${"k".repeat(32)}`)
  // start() is a no-op once the conversation has begun.
  guide.start()
  expect(requests.length).toBe(1)
})

test("messages sent while Hermes works are queued, screen results go out as notes", async () => {
  const { guide, requests } = fakeHermes(() => [delta("ok")])
  guide.send("hello")
  guide.send("one more")
  await idle(guide)
  expect(requests.length).toBe(2)
  guide.show("accounts")
  const panel = guide.get().items.find((i) => i.kind === "panel")
  guide.close(panel?.id ?? "", "Connected GitHub.")
  await idle(guide)
  const last = requests.at(-1)?.body as { messages: { content: string }[] }
  expect(last.messages[1]?.content).toBe("[Setup screen] Connected GitHub.")
  expect(guide.get().items.find((i) => i.kind === "panel")).toMatchObject({ done: true })
})

test("secrets are redacted and failures show as an error line", async () => {
  const { guide } = fakeHermes(() => [delta("your key s3cret")])
  guide.send("hi")
  await idle(guide)
  expect(guide.get().items.at(-1)).toMatchObject({ text: "your key ***" })

  const broken = new GuideService({
    kv: new Kv(openDb(":memory:")),
    apiKey: () => null,
  })
  broken.send("hi")
  await idle(broken)
  expect(broken.get().items.at(-1)?.kind).toBe("error")
})

test("approvals are answered through Hermes' run endpoint", async () => {
  const { guide, requests } = fakeHermes(() => [
    frame(
      { run_id: "chatcmpl-1", command: "rm -rf /tmp/x", choices: ["once", "deny"] },
      "approval.request",
    ),
  ])
  guide.send("clean up")
  await idle(guide)
  const ask = guide.get().items.find((i) => i.kind === "approval")
  expect(ask).toMatchObject({ command: "rm -rf /tmp/x", answer: null })
  await guide.approve(ask?.id ?? "", "once")
  expect(requests.at(-1)?.url).toEndWith("/v1/runs/chatcmpl-1/approval")
  expect(guide.get().items.find((i) => i.kind === "approval")).toMatchObject({ answer: "once" })
  expect(guide.approve(ask?.id ?? "", "once")).rejects.toThrow()
})

test("frames split across chunks are reassembled", async () => {
  const text = `${frame({ a: 1 }, "x")}: keepalive\n\n${frame("[DONE]")}`
  const chunks = [text.slice(0, 7), text.slice(7, 20), text.slice(20)]
  const body = new ReadableStream({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s))
      c.close()
    },
  })
  const frames = []
  for await (const f of sseFrames(body)) frames.push(f)
  expect(frames).toEqual([
    { event: "x", data: '{"a":1}' },
    { event: "message", data: "[DONE]" },
  ])
})
