// The whole way between two connected boxes: a question, its answer, and what happens while the other box is off
// or cut off. Run it after `up` and `connect`. About a minute.
import { strictEqual as equal } from "node:assert"
import type { Session } from "./box"
import { ownerOf, setCut, turnOff, turnOn } from "./stand"
import { step, until } from "./steps"

interface Question {
  id: string
  text: string
  state: string
  delivery?: string
  messages: { type: string; text?: string }[]
}

async function api<T>(session: Session, path: string, body?: object): Promise<T> {
  const init = body && { method: "POST", body: JSON.stringify(body) }
  const res = await session.fetch(`/hermes/api/boxes${path}`, init)
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return res.json()
}

const otherBox = async (session: Session) => {
  const { boxes } = await api<{ boxes: { id: string; state: string }[] }>(session, "")
  return boxes.find((box) => box.state === "active")?.id ?? ""
}

const max = await ownerOf("dev")
const cfo = await otherBox(max)

const ask = async (text: string) =>
  (await api<{ question: Question }>(max, `/${cfo}/questions`, { text })).question.id
const asked = async (id: string) =>
  (await api<{ question: Question }>(max, `/questions/${id}`)).question

/** Anna reads the question on her box and answers it; Max reads the answer on his. */
async function answered(id: string, text: string, answer: string) {
  const anna = await ownerOf("cfo")
  const dev = await otherBox(anna)
  const there = await until(
    `the question "${text}"`,
    async () => {
      const { questions } = await api<{ questions: Question[] }>(anna, `/${dev}/questions`)
      return questions.find((question) => question.text === text)
    },
    60,
  )
  await api(anna, `/questions/${there.id}/answer`, { action: "send", text: answer })
  const back = await until("the answer", async () => {
    const question = await asked(id)
    return question.state === "answered" && question
  })
  equal(back.messages.filter((m) => m.type === "answer").length, 1)
  equal(back.messages.at(-1)?.text, answer)
}

const stamp = Date.now()
await step("A question gets there and its answer comes back", async () => {
  const text = `What is the travel budget? ${stamp}`
  await answered(await ask(text), text, "4,000 euros")
})
// Two VMs: switch one off in Proxmox instead.
if (process.env.TWO_BOXES_CFO) process.exit()
await step("Asked while the other box is off: it gets there once that is on", async () => {
  await turnOff("cfo")
  const text = `And next year? ${stamp}`
  const id = await ask(text)
  await Bun.sleep(3000)
  equal((await asked(id)).delivery, "waiting")
  await turnOn("cfo")
  await answered(id, text, "5,000 euros")
})
await step("Asked while the line is cut: it gets there once that is mended", async () => {
  await setCut("cfo", true)
  const text = `And in two years? ${stamp}`
  const id = await ask(text).finally(async () => {
    await Bun.sleep(3000)
    await setCut("cfo", false)
  })
  await answered(id, text, "6,000 euros")
})
