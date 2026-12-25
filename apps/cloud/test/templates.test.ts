import { describe, expect, test } from "bun:test"
import {
  type Box,
  MAX_TEMPLATES,
  READY_TEMPLATES,
  type Template,
  TemplateInput,
} from "@workspace/cloud-contract"
import { boxes } from "@workspace/cloud-db"
import { buildCloudInit } from "../src/provider/cloud-init"
import { customerWithBox, setup } from "./helpers"

const monthly = {
  name: "Monthly close",
  description: "Our numbers",
  roles: ["data"],
  instructions: 'Use "our" chart of accounts.\n]] {{x}} äöü',
  assistants: [{ name: "Checker", purpose: "Checks sums." }],
  routines: [
    {
      name: "Cash overview",
      prompt: "Summarize the week.",
      repeat: "weekly" as const,
      time: "08:00",
      timezone: "Europe/Vienna",
    },
  ],
  firstTask: "Ask me for the bank export.",
}
const order = { name: "alice-box", location: "fsn1", size: "standard" }

test("ready made templates are valid and have unique ids", () => {
  for (const t of READY_TEMPLATES) expect(TemplateInput.safeParse(t).error).toBeUndefined()
  expect(new Set(READY_TEMPLATES.map((t) => t.id)).size).toBe(READY_TEMPLATES.length)
})

describe("own templates", () => {
  test("belong to the team: members use them, admins change them, others see nothing", async () => {
    const { t, b: alice } = await customerWithBox()
    const saved = await alice.rpc<Template>("templates/save", monthly)
    await alice.rpc("team/invite", { email: "bob@example.com", role: "member" })
    const bob = await t.signUp("bob@example.com")
    expect(await bob.rpc<Template[]>("templates/list")).toEqual([])
    expect(await bob.rpcStatus("templates/save", { ...monthly, id: saved.id })).toBe(404)
    expect(
      await bob.rpcStatus("boxes/create", { ...order, name: "bob-box", templateId: saved.id }),
    ).toBe(404)
    const me = await bob.rpc<{ invites: { id: string }[] }>("me")
    await bob.rpc("team/accept", { id: me.invites[0]?.id })
    expect(await bob.rpc<Template[]>("templates/list")).toEqual([saved])
    expect(await bob.rpcStatus("templates/save", monthly)).toBe(403)
    expect(await bob.rpcStatus("templates/delete", { id: saved.id })).toBe(403)

    await alice.rpc("templates/save", { ...monthly, id: saved.id, name: "Yearly close" })
    expect((await alice.rpc<Template[]>("templates/list")).map((x) => x.name)).toEqual([
      "Yearly close",
    ])
    await alice.rpc("templates/delete", { id: saved.id })
    expect(await alice.rpc<Template[]>("templates/list")).toEqual([])
  })

  test("are limited", async () => {
    const t = await setup()
    const alice = await t.signUp("alice@example.com")
    for (let i = 0; i < MAX_TEMPLATES; i++) await alice.rpc("templates/save", monthly)
    expect(await alice.rpcStatus("templates/save", monthly)).toBe(412)
    expect(await alice.rpcStatus("templates/save", { ...monthly, roles: [] })).toBe(400)
  })
})

test("a box keeps the template it was ordered with", async () => {
  const t = await setup()
  const alice = await t.signUp("alice@example.com")
  const saved = await alice.rpc<Template>("templates/save", monthly)
  const box = await alice.rpc<Box>("boxes/create", { ...order, templateId: saved.id })
  expect(box.template).toEqual({ id: saved.id, name: "Monthly close" })
  await alice.rpc("templates/delete", { id: saved.id })
  const [row] = await t.db.select().from(boxes)
  expect(JSON.parse(row?.template ?? "")).toEqual(saved)
  // Going back to the order form can also take it off again.
  expect((await alice.rpc<Box>("boxes/create", order)).template).toBeNull()
})

test("cloud-init carries it as base64url, whatever it contains", () => {
  const yaml = buildCloudInit({
    boxId: "box_1",
    name: "studio",
    appUrl: "https://app.test.example",
    claimToken: "a.b.c",
    claimPublicKey: "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg",
    callbackToken: "tok",
    edgeEndpointId: "",
    edgePublicKey: "",
    planForAce: false,
    template: monthly as TemplateInput,
  })
  const doc = Bun.YAML.parse(yaml) as { write_files: { path: string; content: string }[] }
  const toml = Bun.TOML.parse(
    doc.write_files.find((f) => f.path.endsWith("cloud.toml"))?.content ?? "",
  ) as { cloud: { template: string } }
  expect(JSON.parse(Buffer.from(toml.cloud.template, "base64url").toString())).toEqual({
    name: "Monthly close",
    roles: ["data"],
    instructions: monthly.instructions,
    assistants: monthly.assistants,
    routines: monthly.routines,
    first_task: monthly.firstTask,
  })
})
