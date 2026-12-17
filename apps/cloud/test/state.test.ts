import { describe, expect, test } from "bun:test"
import {
  callbackState,
  entitlement,
  FAILED_MESSAGES,
  PAST_DUE_GRACE_MS,
  type PlanInput,
  PROVISION_TIMEOUT_MS,
  planBox,
  progressSteps,
  SETUP_TIMEOUT_MS,
} from "../src/boxes/state"

const NOW = 1_000_000_000

const input = (
  box: Partial<PlanInput["box"]>,
  rest: Partial<Omit<PlanInput, "box">> = {},
): PlanInput => ({
  box: {
    state: "requested",
    desiredState: "running",
    providerServerId: null,
    stateChangedAt: NOW,
    ...box,
  },
  entitlement: "run",
  server: undefined,
  now: NOW,
  ...rest,
})

describe("entitlement", () => {
  const sub = (status: string, changedAgo = 0) => ({ status, statusChangedAt: NOW - changedAgo })
  test("maps subscription states", () => {
    expect(entitlement(null, NOW)).toBe("none")
    expect(entitlement(sub("incomplete"), NOW)).toBe("none")
    expect(entitlement(sub("trialing"), NOW)).toBe("run")
    expect(entitlement(sub("active"), NOW)).toBe("run")
    expect(entitlement(sub("canceled"), NOW)).toBe("suspend")
    expect(entitlement(sub("unpaid"), NOW)).toBe("suspend")
  })
  test("past_due runs during the 7 day grace period only", () => {
    expect(entitlement(sub("past_due", PAST_DUE_GRACE_MS - 1), NOW)).toBe("run")
    expect(entitlement(sub("past_due", PAST_DUE_GRACE_MS + 1), NOW)).toBe("suspend")
  })
  test("an abuse-flagged trial does not run", () => {
    expect(entitlement(sub("trialing"), NOW, true)).toBe("suspend")
    expect(entitlement(sub("active"), NOW, true)).toBe("run")
  })
})

describe("planBox", () => {
  test("requested waits for a subscription, then provisions", () => {
    expect(planBox(input({}, { entitlement: "none" }))).toEqual({})
    expect(planBox(input({}))).toEqual({ state: "provisioning", job: { kind: "create" } })
  })
  test("requested with a leftover server removes it first (retry)", () => {
    expect(planBox(input({ providerServerId: "s1" }))).toEqual({ job: { kind: "destroy" } })
  })
  test("provisioning moves to booting once the server runs", () => {
    const box = { state: "provisioning", providerServerId: "s1" }
    expect(planBox(input(box, { server: { status: "starting" } }))).toEqual({})
    expect(planBox(input(box, { server: { status: "running" } }))).toEqual({ state: "booting" })
  })
  test("provisioning times out and vanished servers fail", () => {
    const old = { state: "provisioning", stateChangedAt: NOW - PROVISION_TIMEOUT_MS - 1 }
    expect(planBox(input(old))).toEqual({
      state: "failed",
      error: FAILED_MESSAGES.provisionTimeout,
    })
    expect(planBox(input({ state: "ready", providerServerId: "s1" }, { server: null }))).toEqual({
      state: "failed",
      error: FAILED_MESSAGES.vanished,
    })
  })
  test("booting and converging fail after the setup timeout", () => {
    const box = { state: "converging", providerServerId: "s1" }
    expect(planBox(input(box, { server: { status: "running" } }))).toEqual({})
    expect(
      planBox(
        input(
          { ...box, stateChangedAt: NOW - SETUP_TIMEOUT_MS - 1 },
          { server: { status: "running" } },
        ),
      ),
    ).toEqual({ state: "failed", error: FAILED_MESSAGES.setupTimeout })
  })
  test("ready stops when the user wants it stopped, stopped starts again", () => {
    expect(
      planBox(
        input(
          { state: "ready", desiredState: "stopped", providerServerId: "s1" },
          { server: { status: "running" } },
        ),
      ),
    ).toEqual({ job: { kind: "stop", target: "stopped" } })
    expect(planBox(input({ state: "stopped", providerServerId: "s1" }))).toEqual({
      job: { kind: "start" },
    })
    expect(
      planBox(input({ state: "stopped", desiredState: "stopped", providerServerId: "s1" })),
    ).toEqual({})
  })
  test("billing stops boxes (suspended) and resumes them", () => {
    expect(
      planBox(
        input(
          { state: "ready", providerServerId: "s1" },
          { entitlement: "suspend", server: { status: "running" } },
        ),
      ),
    ).toEqual({ job: { kind: "stop", target: "suspended" } })
    expect(
      planBox(input({ state: "stopped", providerServerId: "s1" }, { entitlement: "suspend" })),
    ).toEqual({
      state: "suspended",
    })
    expect(planBox(input({ state: "suspended", providerServerId: "s1" }))).toEqual({
      job: { kind: "start" },
    })
    expect(
      planBox(input({ state: "suspended", providerServerId: "s1" }, { entitlement: "suspend" })),
    ).toEqual({})
  })
  test("deletion destroys the server, then marks the box deleted", () => {
    expect(
      planBox(input({ state: "ready", desiredState: "deleted", providerServerId: "s1" })),
    ).toEqual({
      state: "destroying",
      job: { kind: "destroy" },
    })
    expect(planBox(input({ state: "failed", desiredState: "deleted" }))).toEqual({
      state: "deleted",
    })
    expect(planBox(input({ state: "deleted", desiredState: "deleted" }))).toEqual({})
  })
  test("failed boxes wait for the user", () => {
    expect(planBox(input({ state: "failed", providerServerId: "s1" }))).toEqual({})
  })
})

describe("callbackState", () => {
  test("first unhealthy callback means converging, healthy means ready", () => {
    expect(callbackState("booting", false)).toEqual({ state: "converging", becameReady: false })
    expect(callbackState("converging", true)).toEqual({ state: "ready", becameReady: true })
    expect(callbackState("ready", false)).toEqual({ state: "ready", becameReady: false })
  })
})

describe("progressSteps", () => {
  const box = { state: "booting", setupClaimed: false, readyAt: null, createdAt: NOW }
  test("marks finished, running and pending steps", () => {
    const { steps, etaSeconds } = progressSteps(
      box,
      { provisioning: NOW, booting: NOW + 1 },
      "booting",
    )
    expect(steps.map((s) => s.status)).toEqual(["done", "running", "pending", "pending", "pending"])
    expect(steps[1]?.at).toBe(new Date(NOW + 1).toISOString())
    expect(etaSeconds).toBeGreaterThan(0)
  })
  test("a failed box marks the step it failed in", () => {
    const { steps, etaSeconds } = progressSteps({ ...box, state: "failed" }, {}, "provisioning")
    expect(steps[0]?.status).toBe("failed")
    expect(etaSeconds).toBeNull()
  })
  test("ready is all done", () => {
    const { steps } = progressSteps({ ...box, state: "ready", setupClaimed: true }, {}, "ready")
    expect(steps.every((s) => s.status === "done")).toBe(true)
  })
})
