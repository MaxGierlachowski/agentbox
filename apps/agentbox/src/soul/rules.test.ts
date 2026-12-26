import { expect, test } from "bun:test"
import { rulesIn, withRules } from "./rules"

const SOUL = "# Who you are\nYou are Ace.\n- Be direct.\n"

test("rules are a list of their own and leave the other text alone", () => {
  expect(rulesIn(SOUL)).toEqual([])
  expect(withRules(SOUL, [])).toBe(SOUL)
  const first = withRules(SOUL, ["Ask first", "Keep it short"])
  expect(first).toStartWith(SOUL.trimEnd())
  expect(rulesIn(first)).toEqual(["Ask first", "Keep it short"])
  const more = `${first}Written by hand.\n\n# Your purpose\n- Help Ada.\n`
  const next = withRules(more, ["Only this"])
  expect(rulesIn(next)).toEqual(["Only this"])
  expect(next).toContain("Written by hand.\n\n# Your purpose\n- Help Ada.\n")
  expect(next).not.toContain("Ask first")
  expect(rulesIn(withRules(next, []))).toEqual([])
})
