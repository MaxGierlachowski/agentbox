import { afterEach, expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { inviteMail, TeamMail } from "./mail"

let stop = () => {}
afterEach(() => stop())

function mail() {
  const kept = new Map<string, string>()
  const secrets = {
    has: (ref: string) => kept.has(ref),
    reveal: (ref: string) => kept.get(ref) ?? "",
    set: async (ref: string, value: string) => void kept.set(ref, value),
    delete: async (ref: string) => kept.delete(ref),
  }
  const db = openDb(":memory:")
  return { kept, db, mail: new TeamMail({ kv: new Kv(db), secrets: secrets as never }) }
}
const server = { host: "mail.example.com", port: 587 as const, user: "u", from: "box@example.com" }

test("the password goes in only, and not to another server", async () => {
  const { mail: m, kept } = mail()
  const saved = await m.save({ ...server, password: "hunter2" })
  expect(saved).toEqual({ ...server, passwordSet: true })
  expect(JSON.stringify(m.state())).not.toContain("hunter2")
  // The same server keeps it, another one needs it again.
  expect(await m.save({ ...server, from: "other@example.com" })).toMatchObject({
    passwordSet: true,
  })
  expect(m.save({ ...server, host: "evil.example" })).rejects.toThrow("Enter the password again")
  expect(m.state()?.host).toBe(server.host)
  expect(await m.save(null)).toBeNull()
  expect(kept.size).toBe(0)
})

test("a server without encryption gets neither password nor mail", async () => {
  const heard: string[] = []
  const smtp = Bun.listen({
    ...{ hostname: "127.0.0.1", port: 0 },
    socket: {
      open: (socket) => void socket.write("220 test\r\n"),
      data: (socket, data) => {
        heard.push(data.toString())
        socket.write(data.toString().startsWith("EHLO") ? "250 test\r\n" : "502 no\r\n")
      },
    },
  })
  stop = () => smtp.stop(true)
  const { mail: m, db } = mail()
  await m.save({ ...server, password: "hunter2" })
  new Kv(db).set("team.mail", { ...server, host: "127.0.0.1", port: smtp.port })
  const sent = m.send({ to: "cleo@example.com", subject: "Hi", text: "secret link" })
  await expect(sent).rejects.toThrow("mail server")
  expect(heard.join("")).not.toMatch(/hunter2|AUTH|secret link|cleo/)
})

test("the invitation speaks the owner's language", () => {
  const given = { team: "Lab", name: "Cleo", by: "Ada", link: "https://app/#invite=1" }
  expect(inviteMail(given, true).subject).toBe("Ada lädt dich zu Lab ein")
  expect(inviteMail(given, false).text).toContain(given.link)
})
