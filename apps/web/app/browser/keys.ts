/**
 * Typing from a phone into the box's Chrome. An on-screen keyboard reports words, suggestions and corrections rather
 * than keys, so the page keeps a field of its own and sends what changed in it, as keys: a password then never passes
 * the box's clipboard. KasmVNC turns each key into a keysym, and the box produces capital letters, umlauts and @ by
 * itself, whatever the layout.
 */
export type Key = "Backspace" | "Enter" | "Tab" | string

/**
 * What the field starts with, so a Backspace in an empty field still changes it. A zero width space: keyboards treat the
 * field as empty, it shows nothing and nobody can type it.
 */
export const EMPTY = "\u200b"

const NAMED: Record<string, Key> = { "\n": "Enter", "\t": "Tab" }

/**
 * The keys that turn what the field said into what it says now: Backspace for what went, then what came. The caret may
 * stand anywhere, so what both end with stays out.
 */
export function keysFor(before: string, after: string): Key[] {
  const was = Array.from(before)
  const is = Array.from(after)
  let head = 0
  while (head < was.length && head < is.length && was[head] === is[head]) head++
  let tail = 0
  while (
    tail < was.length - head &&
    tail < is.length - head &&
    was[was.length - 1 - tail] === is[is.length - 1 - tail]
  )
    tail++
  const erased: Key[] = Array(was.length - head - tail).fill("Backspace")
  return [...erased, ...is.slice(head, is.length - tail).map((char) => NAMED[char] ?? char)]
}

/** Text pasted or filled in at once: line breaks become Enter, the rest is typed as it is. */
export const keysOf = (text: string) => keysFor("", text.replace(/\r\n?/g, "\n"))

const CODES: Record<string, number> = { Backspace: 8, Tab: 9, Enter: 13 }

/**
 * The events KasmVNC listens for on its canvas. A character has no code, which makes KasmVNC send its keysym as one
 * stroke; the named keys go down and up.
 */
export function keyEvents(key: Key): [string, KeyboardEventInit][] {
  const code = CODES[key]
  if (!code) return [["keydown", { key }]]
  const init = { key, code: key, keyCode: code }
  return [
    ["keydown", init],
    ["keyup", init],
  ]
}

/** The window of the stream in its frame, with its own event classes. */
export type Stream = Window & typeof globalThis

/** The canvas of the stream, which takes the pointer and the keys. */
export const screenOf = (stream: Stream) =>
  stream.document.querySelector<HTMLCanvasElement>("#noVNC_container canvas")

export function sendKeys(stream: Stream, keys: Key[]) {
  const canvas = screenOf(stream)
  if (!canvas) return
  for (const key of keys)
    for (const [type, init] of keyEvents(key))
      canvas.dispatchEvent(
        new stream.KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }),
      )
}

/**
 * A click of the left button where a finger tapped, in the stream's own coordinates. The frame itself never gets the
 * touches: KasmVNC would turn a swipe into a drag with the button held and a pinch into zooming the page for everyone.
 */
export function sendClick(stream: Stream, x: number, y: number) {
  const canvas = screenOf(stream)
  if (!canvas) return
  const at = { clientX: x, clientY: y, bubbles: true, cancelable: true, view: stream }
  canvas.dispatchEvent(new stream.MouseEvent("mousemove", at))
  canvas.dispatchEvent(new stream.MouseEvent("mousedown", { ...at, button: 0, buttons: 1 }))
  canvas.dispatchEvent(new stream.MouseEvent("mouseup", { ...at, button: 0, buttons: 0 }))
}

/** Scrolls the page on the box by pixels of its screen. */
export function sendScroll(stream: Stream, x: number, y: number, deltaX: number, deltaY: number) {
  const canvas = screenOf(stream)
  if (!canvas || (!deltaX && !deltaY)) return
  canvas.dispatchEvent(
    new stream.WheelEvent("wheel", {
      clientX: x,
      clientY: y,
      deltaX,
      deltaY,
      deltaMode: 0,
      bubbles: true,
      cancelable: true,
    }),
  )
}
