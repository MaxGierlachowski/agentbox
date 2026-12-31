// After new.mjs and mail.sh: invitations by mail, through the owner's mail server and through their mail program.
import { readdirSync, readFileSync } from "node:fs"
import {
  APP,
  BOX,
  check,
  done,
  lan,
  log,
  onBoard,
  Session,
  settings,
  sh,
  sleep,
  step,
} from "./lib.mjs"

const owner = await Session.signIn(process.env.LOGIN ?? "max@example.test")
const page = async (name) => {
  const max = await lan(name)
  await max
    .context()
    .addCookies(
      owner.cookie
        .split("; ")
        .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })),
    )
  await max.goto(`${BOX}/hermes/`)
  await onBoard(max)
  await settings(max, "members")
  return max
}
const mails = () => {
  try {
    return readdirSync("/root/mail")
      .sort()
      .map((f) => readFileSync(`/root/mail/${f}`, "utf8"))
  } catch {
    return []
  }
}
/** Text of the mail, decoded. */
const decoded = (mail) =>
  sh(
    `python3 -c 'import email,email.policy,sys;m=email.message_from_string(sys.stdin.read(),policy=email.policy.default);print(m["to"],"|",m["from"],"|",m["subject"]);print(m.get_content())' <<'MAIL'\n${mail}\nMAIL`,
  )
const max = await page("max")

const invite = async (name, mail) => {
  await max.id("invite-open").click()
  await max.id("invite-name").fill(name)
  await max.id("invite-email").fill(mail)
  await max.id("role-choice-viewer").click()
  await max.id("invite-create").click()
  await max.id("invite-mail").waitFor()
}
await step("K6 without a mail server: opens the own mail program", async () => {
  await owner.call("members/saveMail", { server: null })
  await max.evaluate(() => {
    window.opened = []
    window.open = (u) => {
      window.opened.push(u)
      return null
    }
  })
  await invite("Mia", "mia@example.test")
  check(
    (await max.id("invite-mail").innerText()).includes("In meinem Mailprogramm öffnen"),
    "label",
  )
  await max.shot("30-mail-program")
  const seen = []
  max.on("request", (r) => r.url().startsWith("mailto:") && seen.push(r.url()))
  await max.id("invite-mail").click()
  await sleep(1000)
  const url = [...(await max.evaluate(() => window.opened)), ...seen][0]
  check(
    url?.startsWith("mailto:mia%40example.test?subject=") && decodeURIComponent(url).includes(APP),
    url ?? "nothing opened",
  )
  await max.keyboard.press("Escape")
  return decodeURIComponent(url).replace(/#\S+/, "#...").replace(/\s+/g, " ")
})
await step("K6 setting up the mail server and the test mail", async () => {
  await max.id("mail-open").click()
  await max.id("mail-from").fill("box@example.test")
  await max.id("mail-host").fill("smtp.people.test")
  await max.getByText("Port 465").click()
  await max.id("mail-user").fill("box")
  await max.id("mail-password").fill("wrong")
  await max.id("mail-save").click()
  await max.id("mail-test-to").fill("max@example.test")
  await max.id("mail-test").click()
  await sleep(2500)
  await max.shot("31-mail-wrong")
  log(
    "    wrong password:",
    (await max.locator('[role="alert"], [role="status"]').allInnerTexts())
      .join(" / ")
      .slice(0, 200),
  )
  await max.id("mail-open").click()
  await max.id("mail-password").fill("hunter2 secret")
  await max.id("mail-save").click()
  const before = mails().length
  await max.id("mail-test").click()
  for (let i = 0; i < 20 && mails().length === before; i++) await sleep(500)
  check(mails().length === before + 1, "no mail")
  await max.shot("32-mail-test")
  return decoded(mails().at(-1)).replace(/\s+/g, " ")
})
await step("K6 the invitation arrives by mail and its link works", async () => {
  await max.reload()
  await max.getByTestId("settings-section-members").waitFor()
  await invite("Nia", "nia@example.test")
  check((await max.id("invite-mail").innerText()).includes("Per Mail senden"), "label")
  const before = mails().length
  await max.id("invite-mail").click()
  for (let i = 0; i < 20 && mails().length === before; i++) await sleep(500)
  const text = decoded(mails().at(-1))
  const link = text.match(/https:\S+/)[0]
  check(text.startsWith("nia@example.test") && link.startsWith(APP), text)
  const code = new URLSearchParams(link.split("#")[1]).get("invite")
  const look = await owner.fetch("/api/join/look", { code })
  check(look.ok, `${look.status}`)
  return text.replace(/#\S+/, "#...").replace(/\s+/g, " ")
})
await step("K6 the password is never shown again, nor written down in the open", async () => {
  const mail = await owner.call("members/mail")
  await max.keyboard.press("Escape")
  await max.id("mail-open").click()
  const shown = await max.id("mail-password").inputValue()
  await max.shot("33-mail-saved")
  check(
    shown === "" && !JSON.stringify(mail).includes("hunter2") && mail.passwordSet,
    JSON.stringify(mail),
  )
  const found = sh(
    "grep -rl 'hunter2 secret' /var/lib/agentbox /etc/agentbox 2>/dev/null; journalctl -u agentbox-config --since -30min | grep -c 'hunter2' || true",
  )
  check(found === "0", found)
  return JSON.stringify(mail)
})
for (const { id } of await owner.call("members/invites"))
  await owner.call("members/inviteRevoke", { id })
await done()
