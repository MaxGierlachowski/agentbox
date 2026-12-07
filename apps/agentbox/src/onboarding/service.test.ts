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
