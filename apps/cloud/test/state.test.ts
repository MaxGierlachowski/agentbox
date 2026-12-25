import { describe, expect, test } from "bun:test"
import {
  BUILD_SECONDS,
  callbackState,
  entitlement,
  FAILED_MESSAGES,
  PAST_DUE_GRACE_MS,
  type PlanInput,
  PROVISION_TIMEOUT_MS,
  planBox,
  progressSteps,
  SETUP_TIMEOUT_MS,
  TRYING_MESSAGES,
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
    readyAt: null,
    error: null,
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
    const old = {
      state: "provisioning",
      providerServerId: "s1",
      stateChangedAt: NOW - PROVISION_TIMEOUT_MS - 1,
    }
    expect(planBox(input(old, { server: { status: "starting" } }))).toEqual({
      state: "failed",
      error: FAILED_MESSAGES.provisionTimeout,
    })
    expect(planBox(input({ state: "ready", providerServerId: "s1" }, { server: null }))).toEqual({
      state: "failed",
      error: FAILED_MESSAGES.vanished,
    })
  })
  test("provisioning without a server or a job queues the build again", () => {
    expect(planBox(input({ state: "provisioning" }))).toEqual({ job: { kind: "create" } })
    expect(planBox(input({ state: "provisioning" }, { entitlement: "suspend" }))).toEqual({
      state: "requested",
    })
  })
  test("a box that worked before never fails after a start, it only says so", () => {
    const box = {
      state: "booting",
      providerServerId: "s1",
      readyAt: NOW - 1,
      stateChangedAt: NOW - SETUP_TIMEOUT_MS - 1,
    }
    const server = { status: "running" } as const
    const error = TRYING_MESSAGES.noAnswer
    expect(planBox(input(box, { server }))).toEqual({ error })
    expect(planBox(input({ ...box, error }, { server }))).toEqual({})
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
    const failed = { state: "failed", providerServerId: "s1" }
    expect(planBox(input(failed))).toEqual({})
    // Without a subscription the server must not keep running.
    expect(planBox(input(failed, { entitlement: "suspend" }))).toEqual({
      job: { kind: "stop", target: "suspended" },
    })
  })
})

describe("callbackState", () => {
  test("first unhealthy callback means converging, healthy means ready", () => {
    expect(callbackState("booting", false)).toBe("converging")
    expect(callbackState("converging", true)).toBe("ready")
    expect(callbackState("ready", false)).toBe("ready")
  })
  test("a box that comes up late recovers from failed", () => {
    expect(callbackState("failed", true)).toBe("ready")
    expect(callbackState("failed", false)).toBe("failed")
  })
})

describe("progressSteps", () => {
  const box = { state: "booting", setupClaimed: false, error: null }
  test("marks finished, running and pending steps", () => {
    const { steps, etaSeconds } = progressSteps(
      box,
      { provisioning: NOW, booting: NOW + 1 },
      "booting",
      NOW + 60_000,
    )
    expect(steps.map((s) => s.status)).toEqual(["done", "running", "pending", "pending", "pending"])
    expect(steps[1]?.at).toBe(new Date(NOW + 1).toISOString())
    expect(etaSeconds).toBe(BUILD_SECONDS - 60)
    const late = NOW + BUILD_SECONDS * 1000
    expect(progressSteps(box, { provisioning: NOW }, "booting", late).etaSeconds).toBeNull()
  })
  test("a failed box marks the step it failed in", () => {
    const { steps, etaSeconds } = progressSteps(
      { ...box, state: "failed" },
      {},
      "provisioning",
      NOW,
    )
    expect(steps[0]?.status).toBe("failed")
    expect(etaSeconds).toBeNull()
  })
  test("no time is promised while we are trying again", () => {
    const { etaSeconds } = progressSteps({ ...box, error: "We keep trying." }, {}, "booting", NOW)
    expect(etaSeconds).toBeNull()
  })
  test("ready is all done", () => {
    const { steps } = progressSteps(
      { ...box, state: "ready", setupClaimed: true },
      {},
      "ready",
      NOW,
    )
    expect(steps.every((s) => s.status === "done")).toBe(true)
  })
})
