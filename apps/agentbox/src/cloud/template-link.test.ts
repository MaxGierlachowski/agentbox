import { expect, test } from "bun:test"
import { readPurpose, templateLink } from "./template-link"

test("reads only the purpose section", () => {
  const soul = "# Who\nMax\n\n# Your purpose\nFinance work.\n- Show sources.\n\n# Rules\nBe nice.\n"
  expect(readPurpose(soul)).toBe("Finance work.\n- Show sources.")
  expect(readPurpose("# Your purpose\nLast one\n<!-- end -->")).toBe("Last one")
  expect(readPurpose("# Who\nMax")).toBe("")
})

test("the draft sits in the fragment of the panel's address", () => {
  const draft = {
    roles: ["data" as const],
    instructions: "Prüfe Summen.",
    assistants: [],
    routines: [],
    firstTask: "",
  }
  const url = new URL(templateLink("https://app.example.com", draft))
  expect(url.origin + url.pathname).toBe("https://app.example.com/templates")
  const encoded = url.hash.replace("#draft=", "")
  expect(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))).toEqual(draft)
})
