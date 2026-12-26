import { expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { GuideService, sseFrames } from "./service"

const frame = (data: unknown, event?: string) =>
  `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`
const delta = (content: string) => frame({ choices: [{ delta: { content } }] })

const DONE = "data: [DONE]\n\n"
const answer =
  (...frames: string[]) =>
  () =>
    new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } })
const refused = () => {
  throw Object.assign(new Error("Unable to connect."), { code: "ConnectionRefused" })
}

/** A fake Hermes API server: each chat request gets the next step; the last one repeats. */
function fakeHermes(
  steps: ((guide: GuideService) => Response)[],
  { kv = new Kv(openDb(":memory:")), language = "English" } = {},
) {
  const requests: { url: string; headers: Headers; messages: string[] }[] = []
  let guide: GuideService
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? "{}"))
    requests.push({
      url,
      headers: new Headers(init.headers),
      messages: body.messages?.map((m: { content: string }) => m.content) ?? [],
    })
    if (url.endsWith("/approval")) return new Response("{}")
    const step = steps.length > 1 ? steps.shift() : steps[0]
    return step?.(guide)
  }) as unknown as typeof fetch
  guide = new GuideService({
    kv,
    apiKey: () => "k".repeat(32),
    language: () => language,
    describe: async () => "FACTS",
    fetch: fetchFn,
    redact: (t) => t.replaceAll("s3cret", "***"),
    restartMs: 100,
    retryMs: 5,
  })
  return { guide, requests }
}

const idle = async (g: GuideService) => {
  while (g.get().busy) await Bun.sleep(1)
}
const kinds = (g: GuideService) => g.get().items.map((i) => i.kind)

test("knows whether Ace is up", async () => {
  const up = fakeHermes([() => new Response("{}")])
  expect(await up.guide.reachable()).toBe(true)
  expect(up.requests[0]?.url).toEndWith("/health")
  expect(await fakeHermes([refused]).guide.reachable()).toBe(false)
  expect(await fakeHermes([() => new Response("", { status: 503 })]).guide.reachable()).toBe(false)
})

test("streams the answer into the transcript; after a tool a new reply starts", async () => {
  const { guide, requests } = fakeHermes([
    answer(
      delta("One "),
      delta("moment."),
      frame({ toolCallId: "t1", label: "web search", status: "running" }, "hermes.tool.progress"),
      delta("Yes."),
      DONE,
    ),
  ])
  guide.send("Can I change that later?")
  await idle(guide)
  expect(kinds(guide)).toEqual(["user", "assistant", "assistant"])
  expect(guide.get().items[1]).toMatchObject({ text: "One moment." })
  expect(requests[0]?.messages).toEqual([
    expect.stringContaining("FACTS"),
    "Can I change that later?",
  ])
  expect(requests[0]?.messages[0]).not.toContain("{{STATE}}")
  expect(requests[0]?.headers.get("X-Hermes-Session-Id")).toStartWith("agentbox-setup-")
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${"k".repeat(32)}`)
})

test("a chat from before the app led through the setup still opens", () => {
  const kv = new Kv(openDb(":memory:"))
  const hello = { id: "1", kind: "assistant", text: "Hi" }
  const panel = { id: "2", kind: "panel", step: "repos", done: false }
  kv.set("guide", { sessionId: "old", items: [hello, panel], plan: [], planned: true })
  expect(fakeHermes([refused], { kv }).guide.get().items).toEqual([hello] as never)
})

test("messages sent while Hermes works are queued and do not split the reply", async () => {
  const { guide, requests } = fakeHermes([
    () =>
      new Response(
        new ReadableStream({
          async start(c) {
            for (const part of [delta("I picked "), delta("the tools."), DONE]) {
              c.enqueue(new TextEncoder().encode(part))
              await Bun.sleep(20)
            }
            c.close()
          },
        }),
      ),
    answer(delta("ok"), DONE),
  ])
  guide.send("hello")
  await Bun.sleep(10)
  guide.send("one more")
  await idle(guide)
  expect(requests).toHaveLength(2)
  expect(kinds(guide)).toEqual(["user", "assistant", "user", "assistant"])
  expect(guide.get().items[1]).toMatchObject({ text: "I picked the tools." })
})

test("a restarting Hermes is waited for, then the same message is sent again", async () => {
  const { guide, requests } = fakeHermes([
    refused,
    () => Response.json({ error: { code: "gateway_draining" } }, { status: 503 }),
    answer(delta("Back."), DONE),
  ])
  guide.send("I build web apps")
  await Bun.sleep(3)
  expect(guide.get()).toMatchObject({ busy: true, restarting: true })
  await idle(guide)
  expect(guide.get().restarting).toBe(false)
  expect(requests.map((r) => r.messages[1])).toEqual(Array(3).fill("I build web apps"))
  expect(kinds(guide)).toEqual(["user", "assistant"])
})

test("an answer cut off by a restart is continued, not repeated", async () => {
  const { guide, requests } = fakeHermes([
    answer(delta("Your toolkit is inst")),
    refused,
    answer(delta("All set."), DONE),
  ])
  guide.send("I build web apps")
  await idle(guide)
  expect(requests.at(-1)?.messages[1]).toStartWith("[A restart cut your answer off.")
  expect(requests.at(-1)?.messages[1]).toEndWith("I build web apps")
  expect(kinds(guide)).toEqual(["user", "assistant", "assistant"])
  expect(guide.get().items.at(-1)).toMatchObject({ text: "All set." })
})

test("survives a real server that dies mid answer and comes back on the same port", async () => {
  const seen: string[] = []
  const serve = (port: number, reply: () => Response) =>
    Bun.serve({
      port,
      hostname: "127.0.0.1",
      async fetch(req) {
        const { messages } = (await req.json()) as { messages: { content: string }[] }
        seen.push(messages[1]?.content ?? "")
        return reply()
      },
    })
  const half = new ReadableStream({
    start: (c) => c.enqueue(new TextEncoder().encode(delta("Half an ans"))),
  })
  const first = serve(0, () => new Response(half))
  const port = first.port as number
  const guide = new GuideService({
    kv: new Kv(openDb(":memory:")),
    apiKey: () => "k",
    language: () => "",
    describe: async () => "",
    baseUrl: `http://127.0.0.1:${port}`,
    retryMs: 10,
  })
  guide.send("I build web apps")
  while (kinds(guide).length < 2) await Bun.sleep(5)
  await first.stop(true)
  await Bun.sleep(60)
  expect(guide.get()).toMatchObject({ busy: true, restarting: true })
  const second = serve(port, answer(delta("All set."), DONE))
  await idle(guide)
  await second.stop(true)
  expect(seen).toEqual(["I build web apps", expect.stringContaining("A restart cut")])
  expect(guide.get().items.at(-1)).toMatchObject({ kind: "assistant", text: "All set." })
})

test("a failed turn can be tried again, also after a restart of agentbox", async () => {
  const kv = new Kv(openDb(":memory:"))
  const { guide } = fakeHermes([refused], { kv })
  guide.send("I build web apps")
  await idle(guide)
  expect(kinds(guide)).toEqual(["user", "error"])
  const next = fakeHermes([answer(delta("Hi."), DONE)], { kv })
  expect(kinds(next.guide)).toEqual(["user", "error"])
  next.guide.retry()
  await idle(next.guide)
  expect(next.requests[0]?.messages[1]).toBe("I build web apps")
  expect(kinds(next.guide)).toEqual(["user", "assistant"])
  // Nothing failed any more: another click does nothing.
  next.guide.retry()
  expect(next.requests).toHaveLength(1)
})

test("a new message after a failure takes the lost one along", async () => {
  const { guide, requests } = fakeHermes([
    () => new Response("boom", { status: 500 }),
    answer(delta("ok"), DONE),
  ])
  guide.send("I build web apps")
  await idle(guide)
  guide.send("hello?")
  await idle(guide)
  expect(requests[1]?.messages[1]).toBe("I build web apps\n\nhello?")
  expect(kinds(guide)).toEqual(["user", "user", "assistant"])
})

test("errors of the AI plan are explained, raw provider text is not shown", async () => {
  const failed = (error?: object) =>
    frame({ choices: [{ delta: {}, finish_reason: "error" }], ...(error ? { error } : {}) })
  const { guide } = fakeHermes([
    answer(
      delta("Anthropic rate-limited all attempts, send /retry"),
      failed({ message: "HTTP 429: limit" }),
      DONE,
    ),
    answer(failed(), DONE),
  ])
  guide.send("hi")
  await idle(guide)
  expect(kinds(guide)).toEqual(["user", "error"])
  expect(guide.get().items.at(-1)).toMatchObject({
    text: "Your AI plan has reached its limit. Wait for it to reset, or switch the model.",
  })
  guide.retry()
  await idle(guide)
  expect(guide.get().items.at(-1)).toMatchObject({
    kind: "error",
    text: expect.stringMatching(/^Ace could not answer/),
  })
})

test("keys are refused and secrets are redacted", async () => {
  const { guide, requests } = fakeHermes([answer(delta("your key s3cret"), DONE)])
  for (const key of [
    "sk-ant-api03-abcdefghijklmnop",
    `here: ghp_${"a".repeat(36)}`,
    "postgres://ada:hunter2@db.internal/app",
  ])
    expect(() => guide.send(key)).toThrow("That looks like a key")
  expect(guide.get().items).toEqual([])
  guide.send("I use https://github.com/acme/app and sk-learn")
  await idle(guide)
  expect(requests).toHaveLength(1)
  expect(guide.get().items.at(-1)).toMatchObject({ text: "your key ***" })
})

test("approvals are answered through Hermes' run endpoint and expire with a restart", async () => {
  const kv = new Kv(openDb(":memory:"))
  const { guide, requests } = fakeHermes(
    [
      answer(
        frame(
          { run_id: "chatcmpl-1", command: "rm -rf /tmp/x", choices: ["once", "deny"] },
          "approval.request",
        ),
        DONE,
      ),
    ],
    { kv },
  )
  guide.send("clean up")
  await idle(guide)
  const ask = guide.get().items.find((i) => i.kind === "approval")
  expect(ask).toMatchObject({ command: "rm -rf /tmp/x", answer: null })
  const later = fakeHermes([refused], { kv })
  expect(later.guide.get().items.at(-1)).toMatchObject({ kind: "approval", answer: "expired" })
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

test("while Ace answers he cannot start anything, and errors come in the owner's language", async () => {
  let refused = ""
  const { guide } = fakeHermes(
    [
      (g) => {
        try {
          g.mayAct()
        } catch (err) {
          refused = (err as Error).message
        }
        return answer(delta("Ja, das geht."), DONE)()
      },
      () => new Response("quota exceeded", { status: 429 }),
    ],
    { language: "German" },
  )
  guide.send("Kann ich das später ändern?")
  await idle(guide)
  expect(refused).toContain("app leads")
  guide.mayAct()
  guide.send("Und das?")
  await idle(guide)
  expect(guide.get().items.at(-1)).toMatchObject({
    kind: "error",
    text: expect.stringMatching(/^Dein KI Tarif/),
  })
})
