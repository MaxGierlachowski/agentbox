import type { GuideItem, GuideState, OnboardingStep } from "@workspace/contract"
import { BASE, BUNDLES, bundleIds } from "./catalog"
import type { MockState } from "./state"

/** A scripted Hermes for the setup chat: role → toolkit → accounts → install. */
const id = () => crypto.randomUUID()
const view = (st: MockState): GuideState => ({ items: st.guide.items, busy: st.guide.busy })

/** Hermes "thinks" for a moment (the UI polls while busy), then answers. */
function answer(st: MockState, ...items: GuideItem[]) {
  st.guide.busy = true
  setTimeout(() => {
    st.guide.items.push(...items)
    st.guide.busy = false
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

export function guideStart(st: MockState) {
  if (!st.guide.items.length && !st.guide.busy)
    answer(
      st,
      {
        id: id(),
        kind: "tool",
        label: "hermes chat --test · first token in 812 ms",
        status: "done",
      },
      say(
        `Hi ${st.owner?.name.split(" ")[0] ?? "there"}! I'm Hermes and I'll set up this box with you. What do you do? Tell me in one sentence, for example "I build web apps".`,
      ),
    )
  return view(st)
}

export function guideSend(st: MockState, text: string, note: boolean) {
  st.guide.items.push({ id: id(), kind: note ? "note" : "user", text })
  const o = st.onboarding
  if (!note && !o.roles.length) {
    st.onboarding = {
      ...o,
      roles: ["developer"],
      about: text,
      selection: developerToolkit(),
      firstTask: DEVELOPER?.first_task ?? "",
      firstTaskAlternatives: [...(DEVELOPER?.first_task_alternatives ?? [])],
      completed: [...new Set([...o.completed, "role" as const])],
    }
    answer(
      st,
      { id: id(), kind: "tool", label: "agentbox api catalog.suggest", status: "done" },
      say(
        "Sounds like **developer** work. I picked a toolkit for that: the GitHub CLI, code review skills and a few connectors. Have a look and untick what you don't need.",
      ),
      screen("toolkit"),
    )
  } else if (note && text === "Done: Your toolkit") {
    answer(
      st,
      { id: id(), kind: "tool", label: "agentbox api toolkit.apply", status: "done" },
      say(
        "Next, sign in to the accounts your tools use. Passwords and keys go only into this screen, never into the chat.",
      ),
      screen("accounts"),
      {
        id: id(),
        kind: "approval",
        command:
          'ssh-keygen -t ed25519 -C "agentbox" -f ~/.ssh/id_ed25519 -N ""\ngh ssh-key add ~/.ssh/id_ed25519.pub --title "agentbox"',
        choices: ["once", "session", "deny"],
        answer: null,
      },
    )
  } else if (note && text.endsWith("Connect accounts")) {
    answer(
      st,
      say("That's everything. Install your toolkit and you're ready to go."),
      screen("apply"),
    )
  } else {
    answer(st, say("Okay! I can also help with repos, extra agents or website logins. What next?"))
  }
  return view(st)
}

export function guideClose(st: MockState, panelId: string, text: string) {
  const panel = st.guide.items.find((i) => i.id === panelId)
  if (panel?.kind !== "panel") throw new Error("No such setup screen")
  panel.done = true
  return guideSend(st, text, true)
}

export function guideView(st: MockState) {
  return view(st)
}

export function guideApprove(st: MockState, itemId: string, choice: string) {
  const item = st.guide.items.find((i) => i.id === itemId)
  if (item?.kind === "approval") item.answer = choice
  return view(st)
}
