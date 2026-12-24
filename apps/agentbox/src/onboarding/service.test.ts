import { expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { localeOf, OnboardingService } from "./service"

const service = () => new OnboardingService(new Kv(openDb(":memory:")))

test("timezone and language stay empty until the owner picks them", () => {
  const state = service().get()
  expect(state.timezone).toBe("")
  expect(state.language).toBe("")
  expect(state.applyRunId).toBeNull()
  expect(localeOf(state).language).toBe("English")
  expect(localeOf(state).timezone).not.toBe("")
})

test("values sent by the client win over the box defaults", () => {
  const s = service()
  s.save({ timezone: "Europe/Berlin", language: "German" })
  expect(localeOf(s.get())).toEqual({ timezone: "Europe/Berlin", language: "German" })
})

test("the hand-off run id survives a reload", () => {
  const s = service()
  s.save({ applyRunId: "run_123" })
  expect(s.get().applyRunId).toBe("run_123")
  s.complete()
  expect(s.get().applyRunId).toBeNull()
})

test("saving one finished step never drops the others", () => {
  const s = service()
  s.save({ completed: ["ai"], skipped: ["browser"] })
  const next = s.save({ roles: ["developer"], completed: ["role"] })
  expect(next.completed).toEqual(["ai", "role"])
  expect(next.skipped).toEqual(["browser"])
  expect(next.step).toBe("apply")
  // Finishing a step that was skipped takes it off the skipped list.
  expect(s.save({ completed: ["browser"] }).skipped).toEqual([])
})

test("a box midway through the older setup lands on one of the three screens", () => {
  const kv = new Kv(openDb(":memory:"))
  const at = (state: object) => {
    kv.set("onboarding", state)
    return new OnboardingService(kv).get().step
  }
  expect(at({ step: "repos", completed: ["ai", "role", "toolkit"], mode: "steps" })).toBe("apply")
  expect(at({ step: "toolkit", completed: ["ai"], skipped: [] })).toBe("role")
})
