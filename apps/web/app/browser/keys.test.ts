import { describe, expect, test } from "bun:test"
import { EMPTY, keyEvents, keysFor, keysOf, type Stream, sendClick, sendKeys } from "./keys"

describe("typing from an on-screen keyboard", () => {
  test("sends what was added, capitals, umlauts, @ and symbols as they are", () => {
    expect(keysFor(EMPTY, `${EMPTY}Jörg@müller.de`)).toEqual([..."Jörg@müller.de"])
    expect(keysFor(`${EMPTY}a`, `${EMPTY}a#€ß!`)).toEqual(["#", "€", "ß", "!"])
  })

  test("a Backspace is sent even when the field looks empty", () => {
    expect(keysFor(EMPTY, "")).toEqual(["Backspace"])
    expect(keysFor(`${EMPTY}abc`, `${EMPTY}ab`)).toEqual(["Backspace"])
  })

  test("a correction replaces only what it changed", () => {
    expect(keysFor(`${EMPTY}I teh`, `${EMPTY}I the `)).toEqual([
      "Backspace",
      "Backspace",
      "h",
      "e",
      " ",
    ])
    // A suggestion of the keyboard for the word being written.
    expect(keysFor(`${EMPTY}hel`, `${EMPTY}hello `)).toEqual(["l", "o", " "])
  })

  test("the caret before the placeholder changes nothing", () => {
    expect(keysFor(EMPTY, `J${EMPTY}`)).toEqual(["J"])
    expect(keysFor(`ab${EMPTY}`, `a${EMPTY}`)).toEqual(["Backspace"])
  })

  test("Enter and Tab become their keys, a character outside the basic plane stays whole", () => {
    expect(keysFor(`${EMPTY}ok`, `${EMPTY}ok\n`)).toEqual(["Enter"])
    expect(keysOf("user\tpa$$\r\n")).toEqual([..."user", "Tab", ..."pa$$", "Enter"])
    expect(keysFor(EMPTY, `${EMPTY}😀`)).toEqual(["😀"])
  })

  test("a character is one keydown without a code, the named keys go down and up", () => {
    expect(keyEvents("ä")).toEqual([["keydown", { key: "ä" }]])
    expect(keyEvents("Enter")).toEqual([
      ["keydown", { key: "Enter", code: "Enter", keyCode: 13 }],
      ["keyup", { key: "Enter", code: "Enter", keyCode: 13 }],
    ])
    expect(keyEvents("Backspace")[0]?.[1]).toMatchObject({ keyCode: 8 })
    expect(keyEvents("Tab")[0]?.[1]).toMatchObject({ keyCode: 9 })
  })
})

/** A stream with a canvas that writes down what it is sent. */
function fakeStream() {
  const seen: string[] = []
  class Recorded {
    constructor(
      readonly type: string,
      readonly init: Record<string, unknown>,
    ) {}
  }
  const canvas = {
    dispatchEvent: (e: Recorded) => {
      const { key, clientX, clientY } = e.init
      seen.push(key ? `${e.type} ${key}` : `${e.type} ${clientX},${clientY}`)
      return true
    },
  }
  const stream = {
    document: { querySelector: () => canvas },
    KeyboardEvent: Recorded,
    MouseEvent: Recorded,
  } as unknown as Stream
  return { stream, seen }
}

describe("sending into the stream", () => {
  test("keys reach KasmVNC's canvas in order", () => {
    const { stream, seen } = fakeStream()
    sendKeys(stream, ["A", "@", "Enter"])
    expect(seen).toEqual(["keydown A", "keydown @", "keydown Enter", "keyup Enter"])
  })

  test("a tap is a move and a click of the left button on the pixel", () => {
    const { stream, seen } = fakeStream()
    sendClick(stream, 812, 455)
    expect(seen).toEqual(["mousemove 812,455", "mousedown 812,455", "mouseup 812,455"])
  })
})
