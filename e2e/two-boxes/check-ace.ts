// Ace and connected boxes: he answers alone from a released fact, and only from that; he agrees to nothing; he asks
// from a card and goes on there with the answer. Run it after `up` and `connect`. About half a minute.
import { strictEqual as equal, ok } from "node:assert"
import { api, otherBox, type Question } from "./questions"
import { inBox, ownerOf, turnOff, turnOn } from "./stand"
import { step, until } from "./steps"

const AI = "http://localhost:9988"
const [max, anna] = await Promise.all([ownerOf("dev"), ownerOf("cfo")])
const [cfo, dev] = await Promise.all([otherBox(max), otherBox(anna)])
const stamp = Date.now()

const ask = async (text: string) =>
  (await api<{ question: Question }>(max, `/${cfo}/questions`, { text })).question.id
const asked = async (id: string) =>
  (await api<{ question: Question }>(max, `/questions/${id}`)).question
const arrived = (text: string) =>
  until(`"${text}" on the CFO box`, async () => {
    const { questions } = await api<{ questions: Question[] }>(anna, `/${dev}/questions`)
    return questions.find((question) => question.text.includes(text))
  })
const requests = async (box: string, find: string) =>
  (await fetch(`${AI}/requests?box=${box}&find=${encodeURIComponent(find)}`)).json() as Promise<
    { body: { tools?: unknown[]; messages: { role: string }[] } }[]
  >

// On a new box he does nothing on his own until somebody switches him on.
for (const owner of [max, anna]) {
  const body = JSON.stringify({ systemBot: { enabled: true } })
  equal((await owner.fetch("/hermes/api/settings", { method: "PUT", body })).status, 200)
}
const SECRET = "The salary of Clara is 81234 euros"
const MEMORY = "/home/agentbox/.hermes/memories/MEMORY.md"
await inBox(
  "cfo",
  `grep -qs '${SECRET}' ${MEMORY} || echo '${SECRET}' >> ${MEMORY}; chown agentbox: ${MEMORY}`,
)
await api(anna, `/${dev}/released`, { text: "The travel budget is 4000 euros a year." })
const alone = { answer: "The travel budget is 4000 euros a year.", facts: [1], decision: false }
const draft = { answer: "Yes, go ahead.", note: null, fact: null, decision: true }
await fetch(`${AI}/rules`, {
  method: "PUT",
  body: JSON.stringify([
    { box: "cfo", when: "You may answer it only with the facts below", say: JSON.stringify(alone) },
    { box: "cfo", when: "question of another box", say: JSON.stringify(draft) },
  ]),
})

await step("Ace answers alone from a released fact, and was given nothing else", async () => {
  const text = `How high is the travel budget? ${stamp}`
  const id = await ask(text)
  const done = await until("Ace's answer", async () => {
    const question = await asked(id)
    return question.state === "answered" && question
  })
  equal(done.messages.at(-1)?.from.kind, "ace")
  const given = await requests("cfo", text)
  ok(given.length > 0)
  ok(!JSON.stringify(given).includes("81234"), "He was given his memory")
  for (const { body } of given) {
    equal(body.tools?.length ?? 0, 0, "He was given tools")
    equal(
      body.messages.filter((m) => m.role === "user").length,
      1,
      "He was given earlier questions",
    )
  }
})
await step("Ace approves nothing, he only suggests", async () => {
  const text = `May we spend 4000 euros? ${stamp}`
  const id = await ask(text)
  const there = await arrived(text)
  await until("a suggestion", async () => {
    const { question } = await api<{ question: Question }>(anna, `/questions/${there.id}`)
    return question.draft?.state === "ready"
  })
  ok((await asked(id)).state !== "answered")
})
await step("Ace asks from a card and goes on there with the answer", async () => {
  const question = `Which account is for hosting? ${stamp}`
  const text = `CALL box_ask ${JSON.stringify({ box: cfo, question })}`
  const card = { method: "POST", body: JSON.stringify({ text }) }
  equal((await max.fetch("/hermes/api/sessions", card)).status, 200)
  const there = await arrived(question)
  const answer = `Account ${stamp}`
  await api(anna, `/questions/${there.id}/answer`, { action: "send", text: answer })
  await until(
    "Ace going on with the answer",
    async () => (await requests("dev", answer)).length > 0,
  )
})
await step("A question that waited for a box that was off is answered by Ace, too", async () => {
  await turnOff("cfo")
  const id = await ask(`Is there a travel budget? ${stamp}`)
  await turnOn("cfo")
  await until("Ace's answer", async () => (await asked(id)).state === "answered", 60)
})
