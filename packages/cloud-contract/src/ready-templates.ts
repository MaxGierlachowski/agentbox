/** Without zod, so the panel can import it cheaply: `@workspace/cloud-contract/ready-templates`. */

/** What somebody does with the box. The same ids as the role cards of the box's setup. */
export const TEMPLATE_ROLES = {
  developer: "Developer",
  manager: "Manager",
  "founder-ops": "Founder and operations",
  data: "Data",
  devops: "DevOps",
  support: "Support",
  "designer-marketer": "Design and marketing",
} as const
export type TemplateRole = keyof typeof TEMPLATE_ROLES

export const MAX_ASSISTANTS = 3

/** When a routine runs. The box turns it into a schedule. */
export const REPEATS = {
  daily: "Every day",
  weekdays: "Monday to Friday",
  weekly: "Every Monday",
  monthly: "Every first of the month",
} as const
export type Repeat = keyof typeof REPEATS

export const MAX_ROUTINES = 3

/** A task Ace does on its own, again and again. */
export interface Routine {
  name: string
  prompt: string
  repeat: Repeat
  /** "08:00" in `timezone`. */
  time: string
  /** Like "Europe/Vienna": that of the person who wrote the routine. */
  timezone: string
}

export interface TemplateText {
  name: string
  description: string
  roles: TemplateRole[]
  /** How Ace works on this box, in plain words. */
  instructions: string
  /** Extra assistants next to Ace, each with a job of its own. */
  assistants: { name: string; purpose: string }[]
  routines: Routine[]
  firstTask: string
}

/** Ready made ones. Every first task works on a new box, without any connected account. */
export const READY_TEMPLATES: readonly (TemplateText & { id: string })[] = [
  {
    id: "finance",
    name: "Finance",
    description: "Invoices, bank exports, monthly numbers and forecasts.",
    roles: ["data", "founder-ops"],
    instructions: [
      "This box does finance work: invoices, bank exports, budgets and monthly reports.",
      "- Show where every number comes from: file, row or page. Never estimate silently.",
      "- Check that totals add up before you report them, and name what does not match.",
      "- Keep originals unchanged and work on copies in ~/work/finance.",
      "- Never pay, send, file or book anything without a clear yes.",
      "- You prepare the work. Tax and legal decisions stay with a person.",
    ].join("\n"),
    assistants: [
      {
        name: "Invoice checker",
        purpose:
          "Reads incoming invoices, checks sums, tax and due dates, and lists what is missing or looks wrong.",
      },
    ],
    routines: [],
    firstTask:
      "Create a sample bank export with 40 bookings, sort them into categories and build a monthly overview as a spreadsheet, so I can see how you work with my real files.",
  },
  {
    id: "software",
    name: "Software team",
    description: "Features, reviews and bug fixes with coding agents.",
    roles: ["developer"],
    instructions: [
      "This box builds software. Hand coding work to coding agents and check their result.",
      "- Work on a branch, run the tests and open a pull request. Never push to the main branch.",
      "- Try a change yourself in the browser before you call it done, and send a screenshot.",
      "- Keep changes small and follow the style of the repository.",
    ].join("\n"),
    assistants: [
      {
        name: "Reviewer",
        purpose:
          "Reviews pull requests and diffs, runs the tests, and hands fixes to coding agents.",
      },
    ],
    routines: [],
    firstTask:
      "Build a small to do app with a nice design, test it in the browser and show me a screenshot.",
  },
  {
    id: "marketing",
    name: "Marketing",
    description: "Landing pages, campaigns, posts and competitor watch.",
    roles: ["designer-marketer"],
    instructions: [
      "This box does marketing: pages, campaigns, posts and research.",
      "- Learn our tone from what we published before you write something new.",
      "- Give two or three versions with a clear recommendation.",
      "- Back claims with a source. Never invent customers, quotes or numbers.",
      "- Nothing gets published or sent without a clear yes.",
    ].join("\n"),
    assistants: [
      {
        name: "Editor",
        purpose:
          "Checks every text for tone, claims and mistakes before a person sees it, and suggests a shorter version.",
      },
    ],
    routines: [],
    firstTask:
      "Ask me for our website, then list three things on it that cost us customers and rewrite the first screen.",
  },
  {
    id: "support",
    name: "Customer support",
    description: "Sort tickets, draft answers and keep the help pages current.",
    roles: ["support"],
    instructions: [
      "This box helps with customer support.",
      "- Draft answers, a person sends them.",
      "- Be friendly, short and concrete: say what happens next and when.",
      "- Look up facts in our help pages. If something is not there, say so instead of guessing.",
      "- Collect questions that come up often and suggest a help page for them.",
    ].join("\n"),
    assistants: [
      {
        name: "Bug finder",
        purpose:
          "Groups tickets that describe the same problem and writes a short report for the developers.",
      },
    ],
    routines: [],
    firstTask:
      "Ask me for our help page and three typical customer questions, then draft the answers.",
  },
  {
    id: "office",
    name: "Assistant",
    description: "Inbox, calendar, meeting notes and weekly planning.",
    roles: ["manager", "founder-ops"],
    instructions: [
      "This box is a personal assistant for daily office work.",
      "- Start with what needs a decision today, then the rest.",
      "- Turn notes into tasks with an owner and a date.",
      "- Draft mails and invitations, a person sends them.",
    ].join("\n"),
    assistants: [],
    routines: [],
    firstTask:
      "Ask me five short questions about my week, then plan it with the three things that matter most.",
  },
  {
    id: "research",
    name: "Research",
    description: "Markets, competitors and long reads, with sources.",
    roles: ["data", "manager"],
    instructions: [
      "This box does research.",
      "- Give every claim a link and its date. Prefer the original source.",
      "- Say how sure you are and what you could not find.",
      "- Start with the answer in three sentences, details follow.",
    ].join("\n"),
    assistants: [
      {
        name: "Fact checker",
        purpose:
          "Opens every source of a report and marks claims that the source does not support.",
      },
    ],
    routines: [],
    firstTask:
      "Ask me for a product, then compare its five closest competitors in a table with prices and sources.",
  },
]
