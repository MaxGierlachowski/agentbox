import type { LoginFlow } from "@workspace/contract"
import { Terminal } from "@xterm/headless"

type Question = NonNullable<LoginFlow["question"]>

const DOWN = "\u001b[B"
const UP = "\u001b[A"
/** What menus put in front of the chosen line, and in front of the others. */
const POINTER = /^\s*[❯›▸▶►→●◉>]\s+(?=\S)/
const OTHER = /^\s*[○◯◌]\s+(?=\S)/
/** promptui marks where a long list goes on. */
const SCROLLS = /^\s*[↓↑]\s+(?=\S)/
/** The frames clack and others draw. */
const FRAME = /^\s*[│┃|◆◇└┌├]\s?/
const MARKS = /^[\s?◆◇■▲✔✓*]+|[\s:?›>_]+$/g
const YES_NO = /[([]\s*y(?:es)?\s*\/\s*n(?:o)?\s*[)\]]/i

/** The service sends its answer to this machine, so the page has to be opened on it. */
export const isLoopback = (url: string) => /localhost|127\.0\.0\.1|callback_port=/i.test(url)

const SIGN_IN = /log-?in|auth|oauth|device|activate|sso|verify|connect/i
const READING = /\/(docs|privacy|terms|legal|blog|guides?|support|changelog)\b|^https:\/\/docs\./i

/** The page to sign in on, among all the addresses a program prints. */
export function signInPage(text: string) {
  const found = [...text.matchAll(/https:\/\/[^\s"'<>`│]+/g)]
    .map(([url]) => url.replace(/[.,;:)\]]+$/, ""))
    .filter((url) => SIGN_IN.test(url) && !READING.test(url))
  return found.findLast((url) => url.includes("?")) ?? found.at(-1) ?? null
}

/** The code of a device sign in: part of the address, or printed for the owner to type in. */
export function signInCode(text: string, url: string | null) {
  const inUrl = url && new URL(url).searchParams.get("user_code")
  return inUrl || (text.match(/\bcode\b[^\n]{0,30}:?\s+([A-Z0-9]{4}-?[A-Z0-9]{4})\b/i)?.[1] ?? null)
}

const clean = (line: string) => line.replace(FRAME, "").replace(MARKS, "").trim()

/**
 * What a program shows in its terminal, read the way a person would: is there a page to open, and
 * does it ask something? So the owner never sees the terminal itself.
 */
export class Screen {
  /** Wide, so that no address is broken into lines. */
  static readonly COLS = 1000
  static readonly ROWS = 60
  private readonly term = new Terminal({
    cols: Screen.COLS,
    rows: Screen.ROWS,
    allowProposedApi: true,
  })

  /** `reply`: answers of the terminal itself, e.g. where the cursor is. */
  constructor(reply: (data: string) => void) {
    this.term.onData(reply)
  }

  write(data: Uint8Array) {
    return new Promise<void>((done) => this.term.write(data, done))
  }

  private lines() {
    const b = this.term.buffer.active
    return Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? "")
  }

  get text() {
    return this.lines().join("\n").trim()
  }

  /** What a person would see on it now: the last rows, and where the cursor stands among them. */
  view(rows = 30) {
    const b = this.term.buffer.active
    const lines = this.lines()
    const cursor = b.baseY + b.cursorY
    const last = Math.max(
      cursor,
      lines.findLastIndex((l) => l.trim()),
    )
    const first = Math.max(0, last - rows + 1)
    return {
      lines: lines.slice(first, last + 1).map((l) => l.trimEnd().slice(0, 300)),
      cursor: { row: cursor - first, col: b.cursorX },
    }
  }

  /** "Press Enter to open the browser": names the line, so that it is answered once. */
  get waitsForEnter() {
    const lines = this.lines().map((l) => l.trim())
    const at = lines.findLastIndex((l) => /press (the )?(enter|return|any key)/i.test(l))
    const isLast = lines.slice(at + 1).every((l) => !clean(l))
    return at >= 0 && isLast ? `${at}` : null
  }

  get question(): Question | null {
    return this.menu()?.question ?? this.prompt()
  }

  /** Lines that belong together, one of them pointed at. */
  private menu() {
    const lines = this.lines().map((l) => l.replace(/^\s*[│┃]/, ""))
    const at = lines.findLastIndex((l) => POINTER.test(l))
    if (at < 0) return null
    const isOption = (l = "") =>
      !!clean(l) && (OTHER.test(l) || SCROLLS.test(l) || /^\s{2,}\S/.test(l)) && !/^\s*[(↑]/.test(l)
    let first = at
    while (isOption(lines[first - 1])) first--
    let last = at
    while (isOption(lines[last + 1])) last++
    if (first === last) return null
    // Anything but hints below it means the menu was answered long ago.
    if (lines.slice(last + 1).some((l) => clean(l) && !/[↑↓⏎]|enter|arrow|reveal|└/i.test(l)))
      return null
    const options = lines
      .slice(first, last + 1)
      .map((l) => l.replace(POINTER, "").replace(OTHER, "").replace(SCROLLS, "").trim())
    const above =
      lines.slice(0, first).findLast((l) => clean(l) && !/use the arrow keys/i.test(l)) ?? ""
    const more = SCROLLS.test(lines[last] ?? "") || /reveal more/i.test(lines[last + 1] ?? "")
    const text = clean(above.replace(/\s*\([^)]*(arrow|enter)[^)]*\)/i, ""))
    const id = `${first}:${text}:${options.join("|")}`
    return { selected: at - first, question: { id, text, options, more, secret: false } }
  }

  /** The line the cursor stands behind, when it ends like a question. */
  private prompt(): Question | null {
    const b = this.term.buffer.active
    const lines = this.lines()
    const at = b.baseY + b.cursorY
    const line = lines[at] ?? ""
    if (lines.slice(at + 1).some((l) => clean(l))) return null
    const isYesNo = YES_NO.test(line)
    // clack asks in one line and takes the answer in the next.
    const isEmptyField = /^\s*[│┃]\s*_?$/.test(line) && at > 0
    const asked = isEmptyField ? (lines[at - 1] ?? "") : line
    if (!isYesNo && !isEmptyField && !/[:?›>]\s*$/.test(line)) return null
    const text = clean(asked.replace(YES_NO, ""))
    if (!text) return null
    return {
      id: `${at}:${text}`,
      text,
      options: isYesNo ? ["Yes", "No"] : [],
      more: false,
      secret: /token|password|passphrase|secret|\bkey\b/i.test(text),
    }
  }

  /** The keys that choose an option; `more` only moves on to the ones that do not fit. */
  keysFor(option: number, more = false) {
    const menu = this.menu()
    if (!menu) return option === 0 ? "y\r" : "n\r"
    const steps = option - menu.selected
    return (steps < 0 ? UP : DOWN).repeat(Math.abs(steps)) + (more ? "" : "\r")
  }

  dispose() {
    this.term.dispose()
  }
}
