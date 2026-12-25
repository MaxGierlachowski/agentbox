import { expect, test } from "bun:test"
import type { OnboardingState, RoleId } from "@workspace/contract"
import { defaultPlan } from "./plan"

const steps = (roles: RoleId[], patch: Partial<OnboardingState> = {}) =>
  defaultPlan({ roles, completed: [], skipped: [], language: "English", ...patch }).map(
    (s) => s.step,
  )

test("developers are asked for their code, everybody else for their services", () => {
  expect(steps(["developer"])).toEqual(["repos", "soul"])
  expect(steps(["founder-ops"])).toEqual(["accounts", "soul"])
  expect(steps(["developer", "manager"])).toEqual(["repos", "accounts", "soul"])
})

test("what is done or skipped is not asked again", () => {
  expect(steps(["developer"], { completed: ["repos"], skipped: ["soul"] })).toEqual([])
})

test("speaks the owner's language", () => {
  const [first] = defaultPlan({
    roles: ["developer"],
    completed: [],
    skipped: [],
    language: "German",
  })
  expect(first?.say).toStartWith("Wo liegt dein Code?")
})
