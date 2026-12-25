import { expect, test } from "bun:test"
import { isNewer, updateFor } from "../src/boxes/release"
import type { Ctx } from "../src/ctx"

const ctxWith = (answer: () => Response) => {
  const calls: string[] = []
  const http = async (url: string | URL | Request) => {
    calls.push(String(url))
    return answer()
  }
  const clock = { now: 0 }
  return { ctx: { http, now: () => clock.now } as unknown as Ctx, calls, clock }
}
const installer = (version: string) =>
  new Response(`#!/bin/sh\nAGENTBOX_VERSION="\${AGENTBOX_VERSION:-${version}}"\n`)

test("release candidates count, and the final release comes after them", () => {
  expect(isNewer("0.1.0-rc.10", "0.1.0-rc.9")).toBe(true)
  expect(isNewer("0.1.0", "0.1.0-rc.10")).toBe(true)
  expect(isNewer("0.1.0-rc.9", "0.1.0-rc.10")).toBe(false)
  expect(isNewer("0.1.0", "0.1.0")).toBe(false)
  expect(isNewer("0.2.0", "dev")).toBe(false)
})

test("an older box can update to the release of the public installer, asked once an hour", async () => {
  const { ctx, calls, clock } = ctxWith(() => installer("0.1.0-rc.11"))
  expect(await updateFor(ctx, "0.1.0-rc.10")).toBe("0.1.0-rc.11")
  expect(await updateFor(ctx, "0.1.0-rc.11")).toBeNull()
  expect(calls).toHaveLength(1)
  clock.now += 61 * 60_000
  await updateFor(ctx, "0.1.0-rc.10")
  expect(calls).toHaveLength(2)
})

test("no update while the installer does not answer or the box has no release", async () => {
  const { ctx } = ctxWith(() => new Response("", { status: 503 }))
  expect(await updateFor(ctx, "0.1.0-rc.10")).toBeNull()
  expect(await updateFor(ctx, null)).toBeNull()
})
