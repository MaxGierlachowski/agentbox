// The gateway while an invitation is open: who gets in, and how far. Runs on the box from apps/agentbox of the source
// (`bun ../../e2e/vm/people/gate.ts`, after new.mjs), each caller with an iroh key of its own over the relays.
import { Database } from "bun:sqlite"
import { createIrohFetch } from "../../../apps/agentbox/src/connect/iroh"
import { check, done, log, Session, sleep, step } from "./lib.mjs"

const owner = await Session.signIn(process.env.LOGIN ?? "max@example.test")
const invite = () => owner.call("members/invite", { name: "Gate", role: "viewer", projects: null })
const parse = (link: string) => Object.fromEntries(new URLSearchParams(link.split("#")[1]))

const BOX = "https://box.iroh"
const caller = (endpointId: string, secretKey?: string) =>
  createIrohFetch({
    backends: { [BOX]: endpointId },
    ...(secretKey && { secretKey }),
    connect: false,
  })

/** Status of a path, "closed" when the gateway does not let the caller in. */
async function ask(endpointId: string, secretKey: string | undefined, paths: [string, unknown?][]) {
  const iroh = await caller(endpointId, secretKey)
  const seen: Record<string, string> = {}
  for (const [path, body] of paths) {
    const answer = iroh
      .fetch(
        BOX + path,
        body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            },
      )
      .then(async (r) => `${r.status} ${(await r.text()).replace(/\s+/g, " ").slice(0, 90)}`)
      .catch((e) => `closed (${e.message.slice(0, 60)})`)
    seen[path] = await Promise.race([
      answer,
      sleep(25_000).then(() => "closed (no answer in 25 s)"),
    ])
    if (seen[path].startsWith("closed")) break
  }
  await Promise.race([iroh.close(), sleep(2000)])
  return seen
}
const others: [string, unknown?][] = [
  "/",
  "/hermes/",
  "/hermes/api/sessions",
  "/hermes/api/box/members/me",
  "/hermes/api/box/members/list",
  "/api/auth/me",
  "/api/rpc/members/list",
  "/hermes/api/internal/asking",
  "/browser/",
  "/login/",
  "/setup/",
  "/paseo/",
  "/healthz",
].map((p) => [p])
const look = (code: string): [string, unknown] => ["/hermes/api/join/look", { code }]
const closed = (seen: Record<string, string>) =>
  check(
    Object.values(seen).every((v) => v.startsWith("closed")),
    JSON.stringify(seen),
  )

const open = parse((await invite()).link)
await step("K5 a foreign id is refused while an invitation is open", async () => {
  const seen = await ask(open.iroh, undefined, [look(open.invite), ...others])
  closed(seen)
  return JSON.stringify(seen)
})
await step("K5 R14 the one-time key reaches joining and nothing else", async () => {
  const seen = await ask(open.iroh, open.key, [look(open.invite), ...others])
  log("   ", JSON.stringify(seen))
  check(seen["/hermes/api/join/look"].startsWith("200"), "look")
  for (const [path] of others) check(/^(401|403|404)/.test(seen[path]), `${path}: ${seen[path]}`)
})
await step("R14 redeemed: the one-time key is shut out", async () => {
  const device = await caller(open.iroh)
  const seen = await ask(open.iroh, open.key, [
    [
      "/hermes/api/join/redeem",
      {
        code: open.invite,
        name: "Gate",
        login: "gate",
        password: "correct horse battery staple",
        device: { irohId: device.endpointId, name: "gate", kind: "laptop" },
      },
    ],
  ])
  check(seen["/hermes/api/join/redeem"].startsWith("200"), JSON.stringify(seen))
  await sleep(2000)
  closed(await ask(open.iroh, open.key, [look(open.invite)]))
  const inside = await device.fetch(`${BOX}/hermes/api/box/members/me`).then((r) => r.json())
  await device.close()
  check(JSON.stringify(inside).includes("Gate"), JSON.stringify(inside).slice(0, 200))
  const people = await owner.call("members/list")
  await owner.call("members/remove", {
    id: people.find((p: { name: string }) => p.name === "Gate").id,
  })
})
await step("R14 withdrawn: the one-time key is shut out", async () => {
  const made = await invite()
  const { iroh, invite: code, key } = parse(made.link)
  await owner.call("members/inviteRevoke", { id: made.invite.id })
  await sleep(2000)
  closed(await ask(iroh, key, [look(code)]))
})
await step(
  "R14 run out: the one-time key is shut out without anybody doing something",
  async () => {
    const made = await invite()
    const { iroh, invite: code, key } = parse(made.link)
    const db = new Database("/var/lib/agentbox/state/agentbox.db")
    db.run("pragma busy_timeout = 5000")
    const ends = Date.now() + 12_000
    db.run("update join_links set expires_at = ? where target = ?", [ends, made.invite.id])
    db.run("update invites set expires_at = ? where id = ?", [ends, made.invite.id])
    await invite() // The box reads the new time.
    const before = await ask(iroh, key, [look(code)])
    check(before["/hermes/api/join/look"].startsWith("200"), JSON.stringify(before))
    await sleep(ends - Date.now() + 3000)
    closed(await ask(iroh, key, [look(code)]))
  },
)
for (const { id } of await owner.call("members/invites"))
  await owner.call("members/inviteRevoke", { id })
await done()
