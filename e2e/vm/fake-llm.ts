// Stand-in for an OpenAI compatible model. Start: bun fake-llm.ts (port 9988, localhost only).
// A message that contains "slow" is answered after 20 seconds, to test restarts during an answer.
const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

Bun.serve({
  hostname: "127.0.0.1",
  port: 9988,
  idleTimeout: 60,
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path.endsWith("/models"))
      return Response.json({
        object: "list",
        data: [{ id: "fake", object: "model", context_length: 200000 }],
      })
    if (!path.endsWith("/chat/completions")) return new Response("not found", { status: 404 })

    const body = await req.json()
    const last = JSON.stringify(
      body.messages.findLast((m: { role: string }) => m.role === "user") ?? "",
    )
    if (last.includes("slow")) await Bun.sleep(20_000)
    // The box asks for a one-time word when an AI is connected.
    const content = last.match(/READY-\w+/)?.[0] ?? `pong from ${body.model}`
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    if (!body.stream)
      return Response.json({
        id: "fake",
        object: "chat.completion",
        created: 0,
        model: body.model,
        usage,
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      })
    return new Response(
      chunk({ role: "assistant", content }) + chunk({}, "stop") + "data: [DONE]\n\n",
      {
        headers: { "content-type": "text/event-stream" },
      },
    )
  },
})
