import { expect, test } from "bun:test"
import { BOX_ROUTES, contract } from "@workspace/contract"
import { CADDYFILE } from "@workspace/providers"

const BASE = "/hermes/api/box/"

test("Caddy lets exactly the routes of the contract through", () => {
  const named = [...CADDYFILE.matchAll(/\/hermes\/api\/box\/([\w/]+)/g)].map((m) => m[1] as string)
  expect(named.sort()).toEqual(Object.keys(BOX_ROUTES).sort())
  // Everything else ends here, after the forward_auth.
  expect(CADDYFILE).toContain(`handle ${BASE}* {\n\t\trespond "not found" 404`)
})

test("nothing for root or for Ace alone is among them", () => {
  const procedures = Object.values(BOX_ROUTES).flatMap((p) => p.split("/api/rpc/")[1] ?? [])
  const closed = Object.entries(contract)
    .flatMap(([group, all]) => Object.keys(all).map((name) => `${group}/${name}`))
    .filter((p) => !procedures.includes(p))
  expect(closed).toEqual(["admin/issueOtp", "guide/show", "guide/ask", "guide/plan"])
})
