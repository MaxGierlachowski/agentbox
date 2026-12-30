import { expect, test } from "bun:test"
import { networkOf } from "./address"

test("an IPv6 network counts as one address, an IPv4 address as itself", () => {
  const same = ["2001:db8:1:2::1", "2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2:3::"]
  expect(new Set(same.map(networkOf))).toEqual(new Set(["2001:db8:1:2"]))
  expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0")
  expect(networkOf("1::2:3:4:5:6:7")).toBe("1:0:2:3")
  expect(networkOf("203.0.113.7")).toBe("203.0.113.7")
  expect(networkOf("::ffff:203.0.113.7")).toBe("203.0.113.7")
  expect(networkOf("unknown")).toBe("unknown")
})
