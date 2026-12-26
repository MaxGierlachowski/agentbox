import type { GuideItem, GuideState } from "@workspace/contract"
import type { MockState } from "./state"

/** A scripted Ace who answers free text in the setup chat; he starts nothing. */
const id = () => crypto.randomUUID()
const view = (st: MockState): GuideState => ({ ...st.guide })
const say = (text: string): GuideItem => ({ id: id(), kind: "assistant", text })

/** Ace "thinks" for a moment (the UI polls while busy), then answers. */
function answer(st: MockState, ...items: GuideItem[]) {
  st.guide.busy = true
  setTimeout(() => {
    st.guide.items.push(...items)
    st.guide.busy = false
    st.guide.restarting = false
  }, 600)
}

export function guideSend(st: MockState, text: string) {
  if (/sk-[\w-]{16,}/.test(text))
    throw new Error("That looks like a key. Enter it only in the form for it, never in the chat.")
  st.guide.items = st.guide.items.filter((i) => i.kind !== "error")
  st.guide.items.push({ id: id(), kind: "user", text })
  // Magic words for states that are hard to reach otherwise.
  if (/^fail$/i.test(text)) {
    answer(st, {
      id: id(),
      kind: "error",
      text: "Your AI plan has reached its limit. Wait for it to reset, or switch the model.",
    })
  } else if (/^restart$/i.test(text)) {
    st.guide.restarting = true
    answer(st, say("I'm back. What did you want to know?"))
  } else if (/^approve$/i.test(text)) {
    answer(st, {
      id: id(),
      kind: "approval",
      command: "curl https://example.com",
      choices: ["once", "session", "deny"],
      answer: null,
    })
  } else {
    answer(
      st,
      say(
        st.onboarding.language === "German"
          ? "Gute Frage! Das kannst du später jederzeit in den Einstellungen ändern."
          : "Good question! You can change that in the settings at any time.",
      ),
    )
  }
  return view(st)
}

export function guideRetry(st: MockState) {
  if (st.guide.items.some((i) => i.kind === "error")) {
    st.guide.items = st.guide.items.filter((i) => i.kind !== "error")
    answer(st, say("Here I am again."))
  }
  return view(st)
}

export function guideView(st: MockState) {
  return view(st)
}

export function guideApprove(st: MockState, itemId: string, choice: string) {
  const item = st.guide.items.find((i) => i.id === itemId)
  if (item?.kind === "approval") item.answer = choice
  return view(st)
}
