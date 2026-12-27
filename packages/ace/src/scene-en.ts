// @ts-nocheck Copy of agentbox-ui shared/ace. Do not edit, run `bun scripts/sync-ace.ts`.
// The introduction's words in English, for pages without the app's translations (Agentbox Cloud). The same as
// sceneText('Ace', t) in English: app/test/onboarding-scene.test.ts compares them.
import type { SceneText } from './scene'

export const SCENE_EN: SceneText = {
  "skip": "Skip",
  "lines": {
    "welcome": [
      "Your",
      "assistant.",
      "Thinks ahead."
    ],
    "how": [
      "You say",
      "what you need."
    ],
    "ace": [
      "This is ",
      "Ace."
    ],
    "labels": [
      "Organised",
      "from the start."
    ],
    "notifications": [
      "Only when it",
      "really matters."
    ],
    "ready": [
      "All",
      "set."
    ]
  },
  "sub": {
    "welcome": "Agentbox gets things done for you and checks in when it needs you.",
    "how": "Every task is a card on your board. Its column shows how far it is.",
    "labels": "Labels sort your cards. Travel, household, family.",
    "notifications": "Done, a question or an approval. Otherwise it stays quiet.",
    "ready": "What should your assistant start with?"
  },
  "cta": {
    "welcome": "Let's go",
    "how": "Continue",
    "ace": "Turn on Ace",
    "labels": "Continue",
    "notifications": "Continue",
    "ready": "Start task"
  },
  "cards": [
    [
      "Travel",
      "Train tickets Hamburg",
      "Friday, 2 people",
      "Done"
    ],
    [
      "Family",
      "Gift for Mum",
      "Something to read, up to €40",
      "Doing"
    ],
    [
      "Household",
      "Table for Saturday",
      "7:30 pm, four people",
      "Waiting"
    ]
  ],
  "columns": [
    [
      "New",
      "Not started yet."
    ],
    [
      "Doing",
      "Your assistant is working on it."
    ],
    [
      "Waiting",
      "It needs an answer from you."
    ],
    [
      "Done",
      "The result is in the card."
    ]
  ],
  "labels": [
    "Travel",
    "Household",
    "Work",
    "Family",
    "Health",
    "Friends"
  ],
  "notes": [
    [
      "AGENTBOX",
      "now",
      "Table for Saturday",
      "Booked for 7:30 pm, four people."
    ],
    [
      "ACE · QUESTION",
      "2 min ago",
      "Found three hotels",
      "Should I compare them for you?"
    ],
    [
      "AGENTBOX",
      "10 min ago",
      "Done: weekly review",
      "Five points for your week."
    ]
  ],
  "trip": "Weekend in Lisbon",
  "ace": {
    "who": "ACE",
    "listening": "listening",
    "speaking": "speaking …",
    "caps": [
      "Hi, I'm Ace. I keep an eye on everything for you.",
      "How much should I decide on my own?",
      "I split big tasks up. You hear from me when it's all done."
    ],
    "levels": [
      "Cautious",
      "Normal",
      "Full"
    ],
    "descs": [
      "Asks before every action.",
      "Handles small things itself, asks about important ones.",
      "Acts on its own and tells you afterwards."
    ],
    "helpers": [
      "Hotels",
      "Flight",
      "Table"
    ],
    "done": "Done, all on your board",
    "without": "Continue without Ace"
  }
}
