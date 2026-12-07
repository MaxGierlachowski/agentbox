import { expect, test } from "bun:test"
import { checkIroh, keysText } from "../keys"
import { irohEndpointId } from "./iroh-key"

test("iroh derives the same endpoint id from the key as the edge does", async () => {
  expect(await checkIroh()).toContain("native engine")
  expect(() => irohEndpointId("abc")).toThrow("64 hex")
})

test("`cloud keys` prints a fresh, matching set", async () => {
  const text = await keysText()
  const value = (name: string) => text.match(new RegExp(`^${name}\\s+(\\S+)$`, "m"))?.[1] ?? ""
  expect(irohEndpointId(value("edge-iroh-key"))).toBe(value("edge_endpoint_id"))
  expect(value("claim-signing-key")).not.toBe(value("edge-signing-key"))
  expect(await keysText()).not.toBe(text)
})
