import { afterEach, expect, test } from "bun:test"
import { FlowRegistry } from "./flows"
import { isLoopback, Screen, signInCode, signInPage } from "./screen"

// What the programs printed on a box (2026-12-28), shortened; codes replaced by X.
const show = async (...lines: string[]) => {
  const screen = new Screen(() => {})
  await screen.write(new TextEncoder().encode(lines.join("\r\n")))
  return screen
}

test("a menu becomes a question with options, and an answer becomes keys", async () => {
  const screen = await show(
    "Use the arrow keys to navigate: ↓ ↑ → ← ",
    "? Select your hosting option: ",
    "  ▸ Infisical Cloud (US Region)",
    "    Infisical Cloud (EU Region)",
    "    Self-Hosting or Dedicated Instance",
    "",
  )
  expect(screen.question).toMatchObject({
    text: "Select your hosting option",
    options: [
      "Infisical Cloud (US Region)",
      "Infisical Cloud (EU Region)",
      "Self-Hosting or Dedicated Instance",
    ],
    more: false,
  })
  expect(screen.keysFor(2)).toBe("\u001b[B\u001b[B\r")
})

test("clack and inquirer menus", async () => {
  const clack = await show("│", "◆  Which team?", "│  ○ Mara", "│  ● Shop", "│  ○ Lab", "└")
  expect(clack.question).toMatchObject({
    text: "Which team?".slice(0, -1),
    options: ["Mara", "Shop", "Lab"],
  })
  expect(clack.keysFor(0)).toBe("\u001b[A\r")
  const inquirer = await show(
    "? Which account? (Use arrow keys)",
    "❯ Mara",
    "  Shop",
    "(Move up and down to reveal more choices)",
  )
  expect(inquirer.question).toMatchObject({
    text: "Which account",
    options: ["Mara", "Shop"],
    more: true,
  })
})

test("a prompt becomes a field, a token is hidden, yes or no are options", async () => {
  const paste = await show(
    "To complete your login, open this address in your browser: https://app.infisical.com/login?callback_port=38115 ",
    "",
    "Paste your browser token here: ",
  )
  expect(paste.question).toMatchObject({
    text: "Paste your browser token here",
    options: [],
    secret: true,
  })
  const yesNo = await show("? Enable Gemini in Firebase features? (Y/n) ")
  expect(yesNo.question).toMatchObject({
    text: "Enable Gemini in Firebase features",
    options: ["Yes", "No"],
    secret: false,
  })
  expect(yesNo.keysFor(1)).toBe("n\r")
})

test("nothing is asked while a program waits", async () => {
  const lines = [
    "  Visit https://vercel.com/oauth/device?user_code=XXXX-XXXX",
    "",
    "⠧ Waiting for authentication...",
  ]
  expect((await show(...lines)).question).toBeNull()
  const enter = await show("XXXX-XXXX", "", "Press enter to open the browser (^C to quit)")
  expect(enter.waitsForEnter).not.toBeNull()
})

test("the page to sign in on is told from pages to read", () => {
  const railway =
    "Sign in with one click:\n https://railway.com/activate?user_code=XHVQ-CBBH\nOr go to https://railway.com/activate and enter this code:\n XHVQ-CBBH"
  expect(signInPage(railway)).toBe("https://railway.com/activate?user_code=XHVQ-CBBH")
  expect(signInCode(railway, signInPage(railway))).toBe("XHVQ-CBBH")
  expect(
    signInPage(
      "See https://firebase.google.com/docs/gemini and https://policies.google.com/privacy",
    ),
  ).toBeNull()
  const cloudflare =
    "https://dash.cloudflare.com/oauth2/auth?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Foauth"
  expect(signInPage(`Opening ${cloudflare}`)).toBe(cloudflare)
  expect(isLoopback(cloudflare)).toBe(true)
  expect(isLoopback("https://railway.com/activate")).toBe(false)
})

const flows = new FlowRegistry()
afterEach(() => flows.stop())
const guided = (script: string, verify = async () => "mara") => {
  const opened: string[] = []
  const flow = flows.startGuided(["bash", "-c", script], {
    verify,
    openInBox: async (url) => opened.push(url),
  })
  const until = (done: (f: ReturnType<FlowRegistry["get"]>) => boolean) =>
    flows.settleUntil(flow.flowId, done, 5000)
  return { id: flow.flowId, opened, until }
}

test("a guided sign in goes from question to page to done", async () => {
  const { id, opened, until } = guided(`
    read -rp 'Address: ' a; read -rp 'Press Enter to open the browser' _
    echo; echo "https://$a/login?callback_port=1"; read -rsp 'Paste token: ' t; [ "$t" = secret-token ]`)
  const first = await until((f) => !!f.question)
  expect(first).toMatchObject({ state: "waiting", question: { text: "Address", secret: false } })
  const question = first.question?.id ?? ""
  expect(() => flows.answer(id, { question: "other", text: "x" })).toThrow("is over")
  flows.answer(id, { question, text: "example.com" })
  const second = await until((f) => !!f.question)
  expect(second).toMatchObject({
    ...{ url: "https://example.com/login?callback_port=1", inBox: true },
    question: { text: "Paste token", secret: true },
  })
  expect(opened).toEqual(["https://example.com/login?callback_port=1"])
  flows.answer(id, { question: second.question?.id ?? "", text: "secret-token\n" })
  expect(await until((f) => f.state === "done")).toMatchObject({ state: "done", user: "mara" })
})

test("what the owner typed is not in the error", async () => {
  const { id, until } = guided(`read -rp 'Token: ' t; echo "bad token $t"; exit 1`)
  const { question } = await until((f) => !!f.question)
  flows.answer(id, { question: question?.id ?? "", text: "very-secret" })
  const { state, message } = await until((f) => f.state === "error")
  expect(state).toBe("error")
  expect(message).toContain("bad token")
  expect(message).not.toContain("very-secret")
})

test("a spinner does not hide the page", async () => {
  const { until } = guided(
    `echo https://example.com/activate?user_code=AB; while true; do printf '\\r| wait'; sleep 0.1; done`,
  )
  expect(await until((f) => !!f.url)).toMatchObject({ state: "waiting", inBox: false })
})
