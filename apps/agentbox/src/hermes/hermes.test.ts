import { expect, test } from "bun:test"
import { readyReply } from "../ai/service"
import { chatArgs, parseCredentials } from "./hermes"

// agentbox #34: box-internal prompts run without the user's persona, memory, skills and tool loop.
test("isolated one-shot chat: no rules, one turn, quiet, hidden from the board", () => {
  const args = chatArgs("Reply with READY")
  expect(args.slice(0, 1)).toEqual(["chat"])
  for (const flag of ["--ignore-rules", "-Q"]) expect(args).toContain(flag)
  expect(args.slice(args.indexOf("--max-turns"), args.indexOf("--max-turns") + 2)).toEqual([
    "--max-turns",
    "1",
  ])
  expect(args.slice(args.indexOf("--source"), args.indexOf("--source") + 2)).toEqual([
    "--source",
    "tool",
  ])
  // The prompt is the value of -q, last, never parsed as a flag.
  expect(args.slice(-2)).toEqual(["-q", "Reply with READY"])
  expect(chatArgs("x", "coder").slice(0, 3)).toEqual(["-p", "coder", "chat"])
})

test("READY check works in any language and case", () => {
  expect(readyReply("READY-a1b2c3d4", "a1b2c3d4")).toBe(true)
  expect(readyReply("Klar: ready-A1B2C3D4 ✅", "a1b2c3d4")).toBe(true)
  expect(readyReply("Bereit! READY-a1b2c3d4\nsession_id: 2026", "a1b2c3d4")).toBe(true)
  expect(readyReply("ready", "a1b2c3d4")).toBe(true)
  expect(readyReply("Bereit.", "a1b2c3d4")).toBe(false)
  expect(readyReply("already done", "a1b2c3d4")).toBe(false)
})

test("parseCredentials reads `hermes auth list` (v0.23.4 output)", () => {
  const out = `anthropic (2 credentials):
  #1  api-key-1            api_key id=b918df priority=0 manual ←
  #2  me@example.org       oauth   id=b185b7 priority=1 hermes_pkce rate-limited (3m left)
`
  expect(parseCredentials(out)).toEqual([
    { id: "b918df", type: "api_key" },
    { id: "b185b7", type: "oauth" },
  ])
  expect(parseCredentials("")).toEqual([])
})
