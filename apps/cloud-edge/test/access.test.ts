import { afterEach, expect, setSystemTime, test } from "bun:test"
import { ACCESS_CHECK_MS, accessCheck } from "../src/access"

const APP = "https://app.test.example"
const owner = { sub: "usr_1", boxId: "box_1", endpointId: "e" }
const member = { ...owner, member: "usr_2" }

afterEach(() => void setSystemTime())

test("the owner needs no check, a member is asked for once a minute", async () => {
  const calls: string[] = []
  let status = 200
  const mayOpen = accessCheck(APP, async (url) => {
    calls.push(url)
    return new Response(null, { status })
  })
  expect(await mayOpen(owner)).toBe(true)
  expect(calls).toEqual([])
  expect([await mayOpen(member), await mayOpen(member)]).toEqual([true, true])
  expect(calls).toEqual([`${APP}/api/edge/access?box=box_1&user=usr_2`])

  // A new device would stay, so for one the minute does not count.
  status = 403
  expect(await mayOpen(member, true)).toBe(false)
  expect(calls).toHaveLength(2)
  setSystemTime(Date.now() + ACCESS_CHECK_MS)
  expect(await mayOpen(member)).toBe(false)
  expect(calls).toHaveLength(3)
})

test("a refusal is remembered while others ask", async () => {
  let online = true
  const mayOpen = accessCheck(APP, async (url) => {
    if (!online) throw new Error("offline")
    return new Response(null, { status: url.endsWith("usr_2") ? 403 : 200 })
  })
  expect(await mayOpen(member)).toBe(false)
  setSystemTime(Date.now() + 2 * ACCESS_CHECK_MS)
  expect(await mayOpen({ ...owner, member: "usr_3" })).toBe(true)
  online = false
  expect(await mayOpen(member)).toBe(false)
})

test("an outage of the control plane keeps the last answer", async () => {
  const answers = [403, 500, 200]
  const mayOpen = accessCheck(APP, async () => {
    const status = answers.shift()
    if (!status) throw new Error("offline")
    return new Response(null, { status })
  })
  const now = Date.now()
  for (const [i, allowed] of [false, false, true, true].entries()) {
    setSystemTime(now + i * ACCESS_CHECK_MS)
    expect(await mayOpen(member)).toBe(allowed)
  }
})
