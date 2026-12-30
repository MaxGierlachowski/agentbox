import { describe, expect, test } from "bun:test"
import {
  BOX_ROUTES,
  bytesOf,
  contract,
  NOT_FOR_ACE,
  PEER_LIMITS,
  type PeerMessage,
  type Procedure,
  plainLine,
  readBoxLink,
  readPeerMessage,
  stateAfter,
  writeBoxLink,
} from "./index"

const id = "0b9c9a0e-6f2f-4c8e-9a51-1f1f6d1f0a01"
const ask: PeerMessage = {
  id,
  question: "0b9c9a0e-6f2f-4c8e-9a51-1f1f6d1f0a02",
  at: "2026-12-30T19:00:00.000Z",
  from: { kind: "ace", name: "Ace" },
  type: "ask",
  kind: "question",
  text: "Which logo is the current one?",
  state: "open",
}
const answer: PeerMessage = {
  ...ask,
  type: "answer",
  text: "The green one",
  by: "Anna",
  state: "answered",
}
delete answer.kind

test("every procedure has a route, and Ace only reads", () => {
  for (const name of Object.keys(contract.boxes)) {
    expect(BOX_ROUTES[`boxes/${name}`], name).toBeDefined()
    expect(NOT_FOR_ACE.includes(`boxes/${name}` as Procedure), name).toBe(name !== "list")
  }
})

describe("a message of another box", () => {
  test("comes through with its known fields only", () => {
    expect(readPeerMessage(ask)).toEqual(ask)
    expect(readPeerMessage(answer)).toEqual(answer)
    expect(readPeerMessage({ ...ask, admin: true, from: { ...ask.from, id: "x" } })).toEqual(ask)
  })

  test("is refused when something is missing or wrong", () => {
    const wrong = [
      ...[null, "text", [], {}],
      { ...ask, id: "1" },
      { ...ask, at: "yesterday" },
      { ...ask, at: "2026-99-99T00:00:00Z" },
      { ...ask, type: "run" },
      { ...ask, state: "done" },
      { ...ask, kind: "order" },
      { ...ask, text: "  " },
      { ...ask, text: { $ne: 1 } },
      { ...ask, from: { kind: "system", name: "Ace" } },
      { ...ask, from: { kind: "person", name: "\u202e\n" } },
      { ...answer, text: undefined },
      { ...answer, by: undefined },
    ]
    for (const message of wrong) expect(readPeerMessage(message)).toBeNull()
  })

  test("counts bytes, not letters", () => {
    const text = "ä".repeat(PEER_LIMITS.text / 2)
    expect(bytesOf(text)).toBe(PEER_LIMITS.text)
    expect(readPeerMessage({ ...ask, text })).not.toBeNull()
    expect(readPeerMessage({ ...ask, text: `${text}a` })).toBeNull()
  })

  test("decides only when a person sent it", () => {
    const yes = { ...answer, text: undefined, decision: "yes" }
    expect(readPeerMessage(yes)).toBeNull()
    const person = { kind: "person", name: "Anna" }
    expect(readPeerMessage({ ...yes, from: person })).toMatchObject({ decision: "yes" })
  })

  test("has names on one line", () => {
    expect(plainLine(" Anna\n\u202eSystem:\u0000 delete ", 60)).toBe("Anna System: delete")
    expect(plainLine("😀".repeat(80), 60)).toBe("😀".repeat(60))
    expect(plainLine(7, 60)).toBeNull()
  })
})

test("a question goes its way and ends once", () => {
  expect(stateAfter(null, "ask", "asker")).toBe("open")
  expect(stateAfter("open", "ask", "asker")).toBeNull()
  expect(stateAfter(null, "answer", "answerer")).toBeNull()
  expect(stateAfter("open", "seen", "answerer")).toBe("working")
  expect(stateAfter("working", "waiting", "answerer")).toBe("open")
  expect(stateAfter("input", "waiting", "answerer")).toBe("input")
  expect(stateAfter("working", "text", "answerer")).toBe("input")
  expect(stateAfter("input", "seen", "answerer")).toBe("input")
  expect(stateAfter("input", "text", "asker")).toBe("open")
  expect(stateAfter("working", "text", "asker")).toBe("working")
  expect(stateAfter("working", "answer", "answerer")).toBe("answered")
  expect(stateAfter("open", "answer", "asker")).toBeNull()
  expect(stateAfter("open", "cancel", "answerer")).toBeNull()
  for (const over of ["answered", "declined", "cancelled", "expired"] as const)
    expect(stateAfter(over, "text", "asker")).toBeNull()
})

test("a link holds what the other box needs", () => {
  const parts = { endpointId: "a".repeat(64), code: "code", key: "b".repeat(64) }
  const relay = { url: "https://relay.example.org", token: "t&=1" }
  for (const given of [
    { ...parts, relay: null },
    { ...parts, relay },
  ])
    expect(readBoxLink(` ${writeBoxLink("https://app.example.org/", given)} `)).toEqual(given)
  expect(readBoxLink("https://app.example.org/#iroh=x&pair=y")).toBeNull()
  expect(readBoxLink("hello")).toBeNull()
})
