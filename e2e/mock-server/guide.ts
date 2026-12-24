import type { GuideItem, GuideState, OnboardingStep } from "@workspace/contract"
import { BASE, BUNDLES, bundleIds } from "./catalog"
import type { MockState } from "./state"

/** A scripted assistant for the setup chat: one sentence → background install → first task. */
const id = () => crypto.randomUUID()
const view = (st: MockState): GuideState => ({ ...st.guide })

/** Ace "thinks" for a moment (the UI polls while busy), then answers. */
function answer(st: MockState, ...items: GuideItem[]) {
  st.guide.busy = true
  setTimeout(() => {
    st.guide.items.push(...items)
    st.guide.busy = false
    st.guide.restarting = false
  }, 600)
}

const say = (text: string): GuideItem => ({ id: id(), kind: "assistant", text })
const screen = (step: OnboardingStep): GuideItem => ({ id: id(), kind: "panel", step, done: false })

const DEVELOPER = BUNDLES.find((b) => b.id === "developer")

function developerToolkit() {
  const ids = [BASE, DEVELOPER].flatMap((b) =>
    b ? bundleIds(b).filter((i) => !b.opt_in.includes(i)) : [],
  )
  const pick = (kind: string) => [...new Set(ids.filter((i) => i.startsWith(`${kind}.`)))]
  return { skills: pick("skill"), mcps: pick("mcp"), clis: pick("cli") }
}

/** The greeting is a fixed text, so it is there at once. */
export function guideStart(st: MockState) {
  if (!st.guide.items.length) {
    const first = st.owner?.name.split(" ")[0] ?? "there"
    st.guide.items.push(
      say(
        st.onboarding.language === "German"
          ? `Hi ${first}, ich bin Ace! Ich bin dein Assistent auf dieser Box. Woran arbeitest du? Ein Satz reicht, dann richte ich dir die passenden Werkzeuge ein.`
          : `Hi ${first}, I'm Ace! I'm your assistant on this box. What do you work on? One sentence is enough, and I set up the right tools for you.`,
      ),
    )
  }
  return view(st)
}

/** `install` starts the background install of the saved selection, like `toolkit.apply`. */
export function guideSend(st: MockState, text: string, note: boolean, install: () => string) {
  if (!note && /sk-[\w-]{16,}/.test(text))
    throw new Error(
      "That looks like a key. Enter it in the AI or Connect accounts form, never in the chat.",
    )
  st.guide.items = st.guide.items.filter((i) => i.kind !== "error")
  st.guide.items.push({ id: id(), kind: note ? "note" : "user", text })
  const o = st.onboarding
  // Magic words for states that are hard to reach otherwise.
  if (/^fail$/i.test(text)) {
    answer(st, {
      id: id(),
      kind: "error",
      text: "Your AI plan has reached its limit. Wait for it to reset, or switch the model.",
    })
  } else if (/^restart$/i.test(text)) {
    st.guide.restarting = true
    answer(st, say("I'm back. Where were we?"))
  } else if (!note && !o.completed.includes("role")) {
    st.onboarding = {
      ...o,
      roles: ["developer"],
      about: text,
      selection: developerToolkit(),
      firstTask: DEVELOPER?.first_task ?? "",
      firstTaskAlternatives: [...(DEVELOPER?.first_task_alternatives ?? [])],
      suggestedSites: ["https://github.com"],
      completed: [...new Set([...o.completed, "role" as const])],
      step: "apply",
    }
    st.onboarding.applyRunId = install()
    answer(
      st,
      { id: id(), kind: "tool", label: "Choosing your tools", status: "done" },
      { id: id(), kind: "tool", label: "Starting the install", status: "done" },
      say(
        "I'm installing your **developer** tools now: the GitHub command line, code review skills and a few connectors. You can start already.",
      ),
      screen("apply"),
    )
  } else if (/github|sign in/i.test(text) && !note) {
    answer(
      st,
      say(
        "Sign in to GitHub here. Passwords and keys go only into this form, never into the chat.",
      ),
      screen("accounts"),
      {
        id: id(),
        kind: "approval",
        command: 'gh ssh-key add ~/.ssh/id_ed25519.pub --title "agentbox"',
        choices: ["once", "session", "deny"],
        answer: null,
      },
    )
  } else {
    answer(st, say("Okay! I can also help with repos, extra assistants or website logins."))
  }
  return view(st)
}

export function guideRetry(st: MockState) {
  if (st.guide.items.some((i) => i.kind === "error")) {
    st.guide.items = st.guide.items.filter((i) => i.kind !== "error")
    answer(st, say("Here I am again. What do you work on?"))
  }
  return view(st)
}

export function guideClose(st: MockState, panelId: string, text: string, install: () => string) {
  const panel = st.guide.items.find((i) => i.id === panelId)
  if (panel?.kind !== "panel") throw new Error("No such setup screen")
  panel.done = true
  return guideSend(st, text, true, install)
}

export function guideView(st: MockState) {
  return view(st)
}

export function guideApprove(st: MockState, itemId: string, choice: string) {
  const item = st.guide.items.find((i) => i.id === itemId)
  if (item?.kind === "approval") item.answer = choice
  return view(st)
}
