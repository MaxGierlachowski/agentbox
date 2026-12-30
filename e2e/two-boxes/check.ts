// Does the stand itself work? Both boxes, their people and their rights, Ace over the AI service, and a box that
// is off. Run it after `up`; it is also the shortest example of a test with these boxes. About a minute.
import { deepStrictEqual as equal, match } from "node:assert"
import { BOX_IDS, type Session, TEAMS } from "./box"
import { boxOf, ownerOf, turnOff, turnOn } from "./stand"
import { step, until } from "./steps"

const newCard = (session: Session, text: string) =>
  session.fetch("/hermes/api/sessions", { method: "POST", body: JSON.stringify({ text }) })

/** Starts a card and waits for the last thing Ace says in it. */
async function ask(session: Session, text: string) {
  const card = (await (await newCard(session, text)).json()).session.id
  return until(`an answer to "${text}"`, async () => {
    const chat = await (await session.fetch(`/hermes/api/sessions/${card}`)).json()
    const last = chat.messages.at(-1)
    return last?.role === "assistant" && !chat.session.running && (last.text as string)
  })
}

for (const id of BOX_IDS) {
  const { name, people } = TEAMS[id]
  const owner = await ownerOf(id)
  await step(`${name}: everyone is who they should be`, async () => {
    const members = await owner.call<{ name: string; role: string }[]>("members/list")
    equal(members.map((m) => [m.name, m.role]).sort(), people.map((p) => [p.name, p.role]).sort())
  })
  await step(`${name}: Ace answers what he is told`, async () => {
    match(await ask(owner, `SAY hello from ${id}`), new RegExp(`hello from ${id}`))
  })
  await step(`${name}: who only looks starts nothing`, async () => {
    const viewer = await boxOf(id).signIn(people[3].login)
    equal((await newCard(viewer, "SAY no")).status, 409)
  })
}
await step("CFO box off: not reachable, the other goes on", async () => {
  await turnOff("cfo")
  const anna = await ownerOf("cfo").then(
    () => "in",
    () => "out",
  )
  equal(anna, "out")
  match(await ask(await ownerOf("dev"), "SAY still here"), /still here/)
})
await step("CFO box on again, with its people", async () => {
  await turnOn("cfo")
  await ownerOf("cfo")
})
