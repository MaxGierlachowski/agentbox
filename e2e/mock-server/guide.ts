import type {
  Bundle,
  GuideItem,
  GuideState,
  OnboardingStep,
  PlannedStep,
} from "@workspace/contract"
import { bundleIds, catalogIn } from "./catalog"
import type { MockState } from "./state"

/** A scripted assistant for the setup chat: one sentence → background install → a question → two screens. */
const id = () => crypto.randomUUID()
const view = (st: MockState): GuideState => ({ ...st.guide })
const say = (text: string): GuideItem => ({ id: id(), kind: "assistant", text })
const screen = (step: OnboardingStep): GuideItem => ({ id: id(), kind: "panel", step, done: false })

/** Ace "thinks" for a moment (the UI polls while busy), then answers. */
function answer(st: MockState, ...items: GuideItem[]) {
  st.guide.busy = true
  setTimeout(() => {
    st.guide.items.push(...items)
    st.guide.busy = false
    st.guide.restarting = false
  }, 600)
}

/** Two kinds of work with their question and the screens that follow. */
const WORK = {
  developer: {
    installing:
      "I'm installing your **developer** tools now: the GitHub command line, code review skills and a few connectors.",
    ask: "What do you build with?",
    options: ["React and Next.js", "Python", "Mobile apps", "Something else"],
    steps: [
      {
        step: "repos",
        say: "Where is your code? Sign in, and I set up the keys and bring your projects to this box.",
      },
      { step: "soul", say: "Last question: how do you want me to work? Tap what fits." },
    ],
  },
  "founder-ops": {
    installing:
      "I'm installing tools for spreadsheets, documents and reports now, so I can help with the numbers.",
    ask: "What costs you the most time?",
    options: ["Invoices", "Monthly reports", "Budget planning", "Mails and meetings"],
    steps: [
      {
        step: "accounts",
        say: "Which services do you use every day? Connect them once, and I can read, look up and prepare things for you.",
      },
      { step: "soul", say: "Last question: how do you want me to work? Tap what fits." },
    ],
  },
} satisfies Record<string, { steps: PlannedStep[]; [key: string]: unknown }>

function toolkitFor(base?: Bundle, bundle?: Bundle) {
  const ids = [base, bundle].flatMap((b) =>
    b ? bundleIds(b).filter((i) => !b.opt_in.includes(i)) : [],
  )
  const pick = (kind: string) => [...new Set(ids.filter((i) => i.startsWith(`${kind}.`)))]
  return { skills: pick("skill"), mcps: pick("mcp"), clis: pick("cli") }
}

export function guidePlan(st: MockState, steps: PlannedStep[]) {
  st.plan = [...steps]
  st.guide.left = steps.length
  nextPlanned(st)
}

function nextPlanned(st: MockState) {
  const next = st.plan.shift()
  if (next) st.guide.items.push(say(next.say), screen(next.step))
}

/** The greeting is a fixed text, so it is there at once. */
export function guideStart(st: MockState) {
  if (!st.guide.items.length) {
    const first = st.owner?.name.split(" ")[0] ?? "there"
    st.guide.items.push(
      say(
        st.onboarding.language === "German"
          ? `Hi ${first}, ich bin Ace! Ich bin dein Assistent auf dieser Box. Woran arbeitest du? Ein Satz reicht. Danach stelle ich dir ein paar kurze Fragen und richte alles passend für dich ein.`
          : `Hi ${first}, I'm Ace! I'm your assistant on this box. What do you work on? One sentence is enough. Then I ask you a few short questions and set everything up for you.`,
      ),
    )
  }
  return view(st)
}

/** `install` starts the background install of the saved selection, like `toolkit.apply`. */
export function guideSend(
  st: MockState,
  {
    text,
    note = false,
    answerOnly = false,
  }: { text: string; note?: boolean; answerOnly?: boolean },
  install: () => string,
) {
  if (!note && /sk-[\w-]{16,}/.test(text))
    throw new Error(
      "That looks like a key. Enter it in the AI or Apps and services form, never in the chat.",
    )
  st.guide.items = st.guide.items.filter((i) => i.kind !== "error")
  st.guide.items.push({ id: id(), kind: note ? "note" : "user", text })
  const o = st.onboarding
  const question = st.guide.items.find((i) => i.kind === "question" && !i.answer) as
    | Extract<GuideItem, { kind: "question" }>
    | undefined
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
  } else if (answerOnly) {
    answer(
      st,
      say(
        o.language === "German"
          ? "Gute Frage! Das kannst du später jederzeit in den Einstellungen ändern."
          : "Good question! You can change that in the settings at any time.",
      ),
    )
  } else if (!note && !o.completed.includes("role")) {
    const role = /financ|finanz/i.test(text) ? "founder-ops" : "developer"
    const { installing, ask, options } = WORK[role]
    const { base, bundles } = catalogIn(o.language)
    const bundle = bundles.find((b) => b.id === role)
    st.onboarding = {
      ...o,
      roles: [role],
      about: text,
      selection: toolkitFor(base, bundle),
      firstTask: bundle?.first_task ?? "",
      firstTaskAlternatives: [...(bundle?.first_task_alternatives ?? [])],
      suggestedSites: (bundle?.suggested_sites ?? []).map((site) => site.url),
      completed: [...new Set([...o.completed, "role" as const])],
      step: "apply",
    }
    st.onboarding.applyRunId = install()
    answer(
      st,
      { id: id(), kind: "tool", label: "Choosing your tools", status: "done" },
      { id: id(), kind: "tool", label: "Starting the install", status: "done" },
      say(installing),
      { id: id(), kind: "question", text: ask, options, multi: true, answer: null },
    )
  } else if (question) {
    question.answer = text
    st.guide.busy = true
    setTimeout(() => {
      guidePlan(st, WORK[o.roles[0] === "founder-ops" ? "founder-ops" : "developer"].steps)
      st.guide.busy = false
    }, 600)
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
  if (panel.done) return view(st)
  panel.done = true
  if (st.guide.left) {
    st.guide.items.push({ id: id(), kind: "note", text })
    st.guide.left--
    nextPlanned(st)
    return view(st)
  }
  return guideSend(st, { text, note: true }, install)
}

export function guideView(st: MockState) {
  return view(st)
}

export function guideApprove(st: MockState, itemId: string, choice: string) {
  const item = st.guide.items.find((i) => i.id === itemId)
  if (item?.kind === "approval") item.answer = choice
  return view(st)
}
