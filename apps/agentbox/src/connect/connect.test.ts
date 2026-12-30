import { expect, test } from "bun:test"
import { join } from "./join"
import { parseLink } from "./link"

const BOX = "a".repeat(64)
const KEY = "e".repeat(64)

test("reads pairing links and invitations, also with a relay that needs a token", () => {
  expect(parseLink(`https://app.example.org/#iroh=${BOX}&base=/hermes&pair=ABCD2345`)).toEqual({
    endpointId: BOX,
    code: "ABCD2345",
  })
  expect(
    parseLink(`#iroh=${BOX}&invite=abc&key=${KEY}&relay=https%3A%2F%2Frelay.example.org&rt=t`),
  ).toEqual({
    endpointId: BOX,
    relay: { url: "https://relay.example.org", token: "t" },
    invite: { code: "abc", key: KEY },
  })
  for (const bad of ["", BOX, "#iroh=12", `#iroh=${BOX}&invite=abc&key=12`])
    expect(parseLink(bad)).toBeNull()
})

test("joins with the person's own login; a taken one is asked for again", async () => {
  const sent: { path: string; body: Record<string, unknown> }[] = []
  const post = async (path: string, body: unknown) => {
    sent.push({ path, body: body as Record<string, unknown> })
    if (path.endsWith("look"))
      return Response.json({ kind: "invite", team: "Werkstatt", name: "Ben", email: null })
    return sent.length === 2
      ? Response.json({ error: "taken" }, { status: 409 })
      : Response.json({ ok: true, person: { id: "p", name: "Ben" }, server: null })
  }
  const logins = ["ada", "Ben"]
  const joined = await join({ code: "c", key: KEY }, post, "d".repeat(64), "laptop", {
    name: async (name) => name,
    login: async () => logins.shift() as string,
    password: async () => "a long password",
  })
  expect(joined.person.name).toBe("Ben")
  expect(sent.at(-1)).toEqual({
    path: "/hermes/api/join/redeem",
    body: {
      code: "c",
      name: "Ben",
      login: "ben",
      password: "a long password",
      device: { irohId: "d".repeat(64), name: "laptop", kind: "laptop" },
    },
  })
})

test("a used invitation ends with what the box says", async () => {
  const post = async () => Response.json({ error: "already used", reason: "used" }, { status: 410 })
  await expect(join({ code: "c", key: KEY }, post, BOX)).rejects.toThrow("already used")
})
