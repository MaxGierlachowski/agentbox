// The AI service of both boxes: speaks like OpenAI, costs nothing and does what it is told. Each box has its own
// address, /<box>/v1, so the log shows who asked. Start: bun ai.ts (port 9988).
//
// In a message:  SAY <text>              answers with that text
//                CALL <tool> <json>      calls the tool, then answers with what it gave back
//                WAIT <seconds>          before anything else
// Without one:   the first rule whose `when` (a regular expression) is found in the whole request, else "pong".
//
//   PUT    /rules      [{ "box"?, "when", "say"? , "call"?: { "tool", "input" } }]
//   GET    /requests   everything that was asked, `?box=cfo&find=<text>` only what contains it
//   DELETE /requests

interface Message {
  role: string
  content?: unknown
}
interface Ask {
  model: string
  stream?: boolean
  messages: Message[]
  tools?: { function: { name: string; description?: string } }[]
}
interface Rule {
  box?: string
  when: string
  say?: string
  call?: { tool: string; input: object }
}
type Act = { say: string } | { call: { tool: string; input: string } }

let rules: Rule[] = []
let requests: { at: string; box: string; body: Ask }[] = []

const textOf = (message?: Message) =>
  typeof message?.content === "string"
    ? message.content
    : ((message?.content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("\n")

/** A tool as Hermes offers it: with a prefix when it comes from a server, and most only through `tool_call`. */
function useTool(body: Ask, wanted: string, input: string): Act {
  const fits = (name: string) => name === wanted || name.endsWith(`__${wanted}`)
  const tools = (body.tools ?? []).map((t) => t.function)
  const direct = tools.find((t) => fits(t.name))
  if (direct) return { call: { tool: direct.name, input } }
  const listed = tools.find((t) => t.name === "tool_search")?.description?.match(/^- (\w+)/gm)
  const name = listed?.map((line) => line.slice(2)).find(fits)
  if (!name) return { say: `There is no tool ${wanted}` }
  const calls = [{ name, arguments: JSON.parse(input) }]
  return { call: { tool: "tool_call", input: JSON.stringify({ calls }) } }
}

function decide(box: string, body: Ask): Act {
  const last = body.messages.at(-1)
  if (last?.role === "tool") return { say: textOf(last) }
  const asked = textOf(body.messages.findLast((m) => m.role === "user"))
  // Connecting an AI asks for a word made up for that moment.
  const ready = asked.match(/READY-\w+/)?.[0]
  if (ready) return { say: ready }
  const order = asked.match(/^CALL (\S+) (\{.*\})\s*$/m)
  if (order) return useTool(body, order[1] as string, order[2] as string)
  const said = asked.match(/^SAY (.+)$/m)?.[1]
  if (said) return { say: said }
  const whole = JSON.stringify(body)
  const rule = rules.find((r) => (!r.box || r.box === box) && new RegExp(r.when, "i").test(whole))
  if (rule?.call) return useTool(body, rule.call.tool, JSON.stringify(rule.call.input))
  return { say: rule?.say ?? "pong" }
}

function answer(body: Ask, act: Act) {
  const head = { id: "fake", created: 0, model: body.model }
  const finish_reason = "call" in act ? "tool_calls" : "stop"
  const message =
    "call" in act
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              ...{ index: 0, id: `call_${crypto.randomUUID().slice(0, 8)}`, type: "function" },
              function: { name: act.call.tool, arguments: act.call.input },
            },
          ],
        }
      : { role: "assistant", content: act.say }
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  if (!body.stream)
    return Response.json({
      ...{ ...head, object: "chat.completion", usage },
      choices: [{ index: 0, message, finish_reason }],
    })
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ ...head, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  return new Response(`${chunk(message, null)}${chunk({}, finish_reason)}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  })
}

export const server = Bun.serve({
  port: Number(process.env.PORT ?? 9988),
  idleTimeout: 255,
  async fetch(req) {
    const { pathname, searchParams } = new URL(req.url)
    if (pathname === "/rules") {
      if (req.method === "PUT") rules = (await req.json()) as Rule[]
      return Response.json(rules)
    }
    if (pathname === "/requests") {
      if (req.method === "DELETE") requests = []
      const [box, find] = [searchParams.get("box"), searchParams.get("find") ?? ""]
      const found = requests.filter(
        (r) => (!box || r.box === box) && JSON.stringify(r.body).includes(find),
      )
      return Response.json(found)
    }
    const [, box = "", ...rest] = pathname.split("/")
    const path = rest.join("/")
    if (path === "v1/models")
      return Response.json({
        object: "list",
        data: [{ id: "fake", object: "model", context_length: 200_000 }],
      })
    if (path !== "v1/chat/completions") return new Response("not found", { status: 404 })
    const body = (await req.json()) as Ask
    requests.push({ at: new Date().toISOString(), box, body })
    const wait = textOf(body.messages.at(-1)).match(/^WAIT (\d+)/m)?.[1]
    if (wait) await Bun.sleep(Number(wait) * 1000)
    return answer(body, decide(box, body))
  },
})
