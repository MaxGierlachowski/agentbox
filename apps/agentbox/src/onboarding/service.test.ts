import { expect, test } from "bun:test"
import type { RoleId } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { CatalogService } from "../catalog/service"
import { Kv } from "../kv"
import { localeOf, OnboardingService } from "./service"

const catalog = new CatalogService(new Kv(openDb(":memory:")), () => new Set())
const suggest = (roles: RoleId[]) => catalog.suggest({ roles, refine: false })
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

test("a template answers the question about the work, once", () => {
  const template = {
    name: "Finance",
    roles: ["data" as const],
    instructions: "Never pay.",
    assistants: [],
    routines: [],
    firstTask: "Sort my bookings.",
  }
  const s = new OnboardingService(new Kv(openDb(":memory:")), template)
  expect(s.get().template).toBe("Finance")
  expect(s.applyTemplate(suggest)).toBe(true)
  const state = s.get()
  expect(state).toMatchObject({
    roles: ["data"],
    firstTask: "Sort my bookings.",
    completed: ["role"],
  })
  expect(state.selection.mcps).toContain("mcp.duckdb")
  // What the owner changes afterwards stays.
  s.save({ firstTask: "Mine" })
  expect(s.applyTemplate(suggest)).toBe(false)
  expect(s.get().firstTask).toBe("Mine")
  expect(service().applyTemplate(suggest)).toBe(false)
})

test("ideas for a new chat follow the chosen work", () => {
  const s = service()
  const everybody = s.ideas(suggest)
  expect(everybody).toHaveLength(3)
  s.save({ roles: ["founder-ops"] })
  const founder = s.ideas(suggest)
  expect(founder).toHaveLength(3)
  expect(founder[0]).toContain("competitors")
  expect(founder).not.toEqual(everybody)
})

test("a skipped setup still opens with the introduction, once", () => {
  const s = service()
  s.save({ firstTask: "Sort my mails" })
  expect(s.complete().redirect).toBe("/hermes/onboarding")
  const seen = service()
  seen.save({ introSeen: true, firstTask: "Sort my mails" })
  expect(seen.complete().redirect).toBe("/hermes/?compose=Sort%20my%20mails")
})

test("open parts wait as cards that fit the work until they are put away", () => {
  const s = service()
  expect(s.offers("repos")).toBe(true)
  expect(s.offers("agents")).toBe(false)
  s.save({ roles: ["founder-ops"] })
  expect(s.offers("repos")).toBe(false)
  expect(s.offers("browser")).toBe(true)
  s.dismiss("browser")
  s.save({ about: "Numbers" })
  expect(s.offers("browser")).toBe(false)
})

test("parts left for later are remembered for every device, one by one", () => {
  const s = service()
  s.save({ later: ["repos"], name: "Ada" })
  expect(s.save({ later: ["routines"] }).later).toEqual(["repos", "routines"])
  expect(s.get().name).toBe("Ada")
  // Finance and private life have no use for repositories, but for everything else.
  s.save({ roles: ["finance", "personal"] })
  expect(s.offers("repos")).toBe(false)
  expect(s.offers("you") && s.offers("routines")).toBe(true)
})
