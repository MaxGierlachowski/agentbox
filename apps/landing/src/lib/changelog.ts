// What each version of Agentbox brought, for /changelog/. Written for users: one benefit per headline, only
// what is really released. The app has its own short list (agentbox-ui: app/src/lib/changelog.ts), with the same
// versions and dates. A new version goes on top once it is published. Pictures: scripts/shoot-changelog.ts.

export type Changes = {
  added?: string[]
  /** What can be set now, and where. */
  settings?: string[]
  fixed?: string[]
}
export type Shot = {
  /** src/assets/changelog/<name>.webp */
  name: string
  caption: string
}
export type Release = Changes & {
  version: string
  date: string
  title: string
  intro: string
  shots?: Shot[]
  /** Smaller versions that followed, newest first. */
  patches?: (Changes & { version: string; date: string })[]
}

export const RELEASES: Release[] = [
  {
    version: "0.41.0",
    date: "2027-01-01",
    title: "Room to read",
    intro:
      "Larger type and more air on the phone, tool calls in one card that shows what runs, what failed and what is done, and your box's browser right inside the phone and desktop app.",
    added: [
      "The browser page of your box can be zoomed and moved with fingers, a button opens the on-screen keyboard, and text can be pasted. Emoji do not arrive correctly yet, and there is no right click by touch.",
    ],
  },
  {
    version: "0.40.0",
    date: "2027-01-01",
    title: "Any program you need",
    intro:
      "Add command line programs that are not on npm with the line from their instructions, and sign them in from the app. A program you add runs with the same rights as Ace and your coding agents.",
    settings: [
      "Skills → Programs: set the sign-in command, settings and secrets of your own program.",
    ],
  },
  {
    version: "0.39.0",
    date: "2026-12-31",
    title: "Trust one connection",
    intro:
      "Your coding agents ask before they use a connection of your claude.ai account. For one you trust, you can now switch that off. All the others keep asking.",
    settings: [
      "Skills & MCPs → MCP servers: let the coding agents use one private connection without asking.",
    ],
  },
  {
    version: "0.38.0",
    date: "2026-12-31",
    title: "Two models for Ace, commands behind /",
    intro:
      "Pick one model for your chats with Ace and another for his work in the background. Type / in a chat to find your skills and commands.",
    added: [
      "Type / in a chat to list its skills and commands and run them there.",
      "Turn a Paseo workspace into a card.",
    ],
    settings: ["Ace: one model for chats and another for the background."],
    fixed: ["On a phone, Ace's data sources are no longer cut off on the right."],
  },
  {
    version: "0.37.0",
    date: "2026-12-31",
    title: "Your box can ask another box",
    intro:
      "Somebody on your team knows the answer, and it lies on their Agentbox. Connect the two and ask from your chat. Ace can ask too. On the other side a person decides what goes out.",
    shots: [
      { name: "box-link", caption: "Connect two boxes with a link or a QR code. It works once." },
      { name: "box-code", caption: "Compare six digits, so you know it is the right box." },
      { name: "box-inbox", caption: "Ace suggests an answer. You send, change or decline it." },
      { name: "box-chat", caption: "Ask the other box in the chat, and read its answers there." },
      { name: "box-card", caption: "The card shows whom it is waiting for." },
    ],
    added: [
      "Connect your Agentbox with another one of yours or of your team, and ask each other questions.",
      "Questions from another box arrive in your inbox, with an answer suggested by Ace.",
      "Every answer waits for a person. The other box sees only what was sent, never the suggestion or a private note.",
    ],
    settings: [
      "Connected boxes: connect by link and disconnect at any time. Owners and admins can do this.",
    ],
    fixed: [
      "With several people on a box, a card without a title no longer shows an internal note.",
    ],
  },
  {
    version: "0.36.0",
    date: "2026-12-31",
    title: "One box for the whole team",
    intro:
      "Invite the people you work with and decide what each of them may do. Everyone signs in with email and password, on any device, and every card shows who is in charge.",
    shots: [
      { name: "sign-in", caption: "Sign in with email and password, wherever you are." },
      { name: "invite", caption: "Invite somebody with a link or a QR code. It works once." },
      { name: "members", caption: "See who is on your box, and change or suspend their access." },
      { name: "roles", caption: "Four roles are ready. Create your own if you need more." },
      { name: "card-person", caption: "Every card has somebody in charge, and a history." },
      { name: "person-filter", caption: "Filter the board by person, or see only your own cards." },
      { name: "new-device", caption: "A device you don’t know? One tap signs it out." },
      { name: "limits", caption: "See how much of your subscription is used, and when it resets." },
    ],
    added: [
      "Sign in with email or username and password. QR code and link still work.",
      "Devices you connected before keep working and ask once whose they are.",
      "Invite people to your box. Each has their own account.",
      "Cards, chats and approvals show who created, took over or answered them.",
      "The inbox keeps what needs you apart from what waits for others.",
      "A message tells you when a new device signs in to your account.",
      "Boxes on Agentbox Cloud use our own relay, so the app loads faster on the road.",
      "Dictation writes while you speak. On the iPhone and on Macs with macOS 26 the device itself recognizes your words.",
      "The limits of your AI subscriptions, for five hours and for the week.",
    ],
    settings: [
      "Members: invite, suspend and remove people, and limit them to certain projects.",
      "Roles: owner, admin, member and viewer, plus your own.",
      "Activity: what changed in the team and on the box in the last 180 days.",
      "My profile: name, colour, email, password and your devices.",
      "Notifications: all cards or only yours.",
      "General: the text size in chats, in seven steps and for each device on its own.",
      "Self-hosted boxes: sign in from outside with your own domain, and use your own relay.",
      "Coding agents: control them from the Paseo app on your phone. Off at first, only the owner can switch it on. A paired phone reaches all agents, terminals and files.",
    ],
    fixed: [
      "iPhone: photos and files you attach arrive in the chat.",
      "Mac app: a file you choose is attached, and you are told if something goes wrong.",
      "The model list shows only models of accounts you have connected.",
      "When Ace cannot work on a message, the chat tells you why.",
      "A new card no longer ends up in an older chat with the same title.",
    ],
  },
  {
    version: "0.35.0",
    date: "2026-12-29",
    title: "Update the app, and your box follows",
    intro:
      "Two updates became one. When you update the app, your Agentbox installs its new version too and shows you how far it is.",
    shots: [
      {
        name: "update-offer",
        caption: "Is your box behind the app? One tap brings it up to date.",
      },
      { name: "update-progress", caption: "Watch the progress, or hide it and carry on." },
    ],
    added: [
      "Updating the app updates your Agentbox along with it.",
      "While Ace or your agents are working, the update waits until they are done.",
    ],
  },
  {
    version: "0.34.0",
    date: "2026-12-29",
    title: "Several repositories, one project",
    intro:
      "Website, API and app often belong together. Put them into one project and Ace sees the whole picture. He also picks the fitting project by himself and tells you which one.",
    shots: [
      {
        name: "projects-join",
        caption: "Join projects that belong together, and separate them again.",
      },
      { name: "programs", caption: "Install programs and sign in to them without a terminal." },
      {
        name: "apps-more",
        caption: "Connect Figma, so your coding agents can look at the design.",
      },
    ],
    added: [
      "Several repositories can share one project, also later on.",
      "During the setup Ace shows you the fitting skills for each repository. Long steps go on in the background.",
      "Ace picks the fitting project himself and tells you which one.",
      "“Connect apps” starts with suggestions that fit your work.",
      "Figma can be connected for your coding agents.",
    ],
    settings: [
      "Projects & labels: join projects and separate them again.",
      "Skills: install programs such as Infisical, Vercel or Supabase and sign in without a terminal.",
      "Ace uses the same model everywhere, wherever you change it.",
    ],
    fixed: [
      "iPhone: the message field of a new chat stays visible above the keyboard.",
      "Opening the settings says “Connecting …” instead of “Not connected”.",
      "A new Agentbox no longer reports apps as out of sync.",
    ],
  },
  {
    version: "0.33.0",
    date: "2026-12-27",
    title: "Your apps, one search away",
    intro:
      "Search for the tool you use, sign in, and Ace can work with it. In your first two weeks he also points out apps and skills that would save you work.",
    shots: [
      { name: "apps-search", caption: "Find an app and connect it with a sign in." },
      { name: "suggestion", caption: "Ace suggests what would help, and says why." },
      {
        name: "skills-repo",
        caption: "Choose the skills of your coding agents for each repository.",
      },
      { name: "new-chat", caption: "Pick the project and the assistant at the top of a new chat." },
      { name: "tour", caption: "A short tour shows you around and ends in your first task." },
    ],
    added: [
      "Find apps and skills in one search, and connect them with a sign in.",
      "Gmail, Calendar and Drive connect together if your Agentbox offers it. Before anything changes there, the app asks you.",
      "In the first two weeks Ace suggests apps and skills that save you work.",
      "The tour also shows projects, cards and settings, and ends in your first task.",
      "A new chat shows its project and assistant at the top, and you can change them.",
      "Android: updating the app shows its progress, and one tap installs it.",
    ],
    settings: [
      "Choose the skills of your coding agents for each repository.",
      "Ace: rules with a longer instruction, quiet hours and suggestions.",
      "See the private connections of your claude.ai account and switch them off for coding agents.",
    ],
    fixed: [
      "Usage works with current list prices and names their source and date.",
      "After a reload you stay at the same place in the settings.",
    ],
  },
  {
    version: "0.32.0",
    date: "2026-12-27",
    title: "New models, by name",
    intro:
      "Claude Opus 5.6 and other new models are in every model list, with names you recognise. Older ones are folded away.",
    shots: [
      {
        name: "models",
        caption: "Pick the model for a chat. Older ones wait under “Older models”.",
      },
    ],
    added: [
      "New models are in every model list, with their names.",
      "On your Agentbox the coding agents are switched on from the start.",
    ],
    fixed: [
      "New projects show up at once, without a reload.",
      "Every name in the project menu is readable, with the folder in small type below it.",
      "Ace is switched on after the setup once you confirm how independently he works.",
    ],
  },
  {
    version: "0.31.0",
    date: "2026-12-26",
    title: "Ace sets up your box with you",
    intro:
      "The setup is a conversation now. Ace introduces himself, asks for what he needs and does the rest. Skip a step and it waits on your board as a card.",
    shots: [
      { name: "setup-chat", caption: "Sign in with the Claude plan you already have." },
      { name: "setup-cards", caption: "Open steps wait under New until you have two minutes." },
      { name: "settings", caption: "All settings of the app and your box, sorted into groups." },
    ],
    added: [
      "Ace sets up your Agentbox with you in a chat. Every step can wait.",
      "Open steps are cards in New, each with its own page.",
      "While you wait for Ace, you see his sphere from the introduction.",
    ],
    settings: [
      "The settings are sorted into groups and start with an overview.",
      "Accounts: switch between several Agentboxes.",
      "AI, code, apps, skills, browser, rules, data and devices of your box are now set right in the app.",
    ],
    fixed: [
      "Text and links are easier to read in light and dark.",
      "Signing out leaves nothing of your box in the browser.",
    ],
  },
  {
    version: "0.30.0",
    date: "2026-12-25",
    title: "Room to work on the iPad",
    intro:
      "Board on the left, chat on the right. Drag the edge between them until both fit the way you work.",
    shots: [
      { name: "side-chat", caption: "The chat opens next to the board, as wide as you like." },
    ],
    added: ["On an iPad: drag the edge of the chat next to the board to change its width."],
    fixed: [
      "iPad: skills, connectors and artifacts scroll again, and their cards are as high as their content.",
      "iPad: the windows for adding skills and connectors show their content, and menus open upright too.",
      "iPad: the title of a chat next to the board is readable again. Header, filters and settings fit the screen.",
    ],
  },
  {
    version: "0.29.0",
    date: "2026-12-25",
    title: "See what your assistant remembers",
    intro:
      "Your assistant learns how you work. Now you can read every note, correct it, add your own or delete it.",
    shots: [{ name: "memory", caption: "Every note is yours to edit." }],
    added: ["Today: a tap on an automation opens its settings."],
    settings: ["Memory: what your assistant remembers about you. Read, correct, add, delete."],
    fixed: [
      "When a message cannot be sent, the chat no longer stays on “running”.",
      "In a team, replies to posts of Ace now say who wrote them, too.",
      "“Run now” tells you when an automation does not start.",
    ],
  },
  {
    version: "0.28.0",
    date: "2026-12-25",
    title: "Work that happens on schedule",
    intro:
      "A summary every morning, a check every 15 minutes. See everything Ace does at set times on one page, and add new routines in plain words.",
    shots: [
      { name: "automations", caption: "Pause a routine, run it now or describe a new one." },
      { name: "auto-update", caption: "Let your box install new versions at night." },
    ],
    settings: [
      "Automations: everything Ace does at set times. Pause, run now, delete, add new ones.",
      "About: your box can install new versions by itself at night.",
    ],
    fixed: ["Screen readers now name every button, field and switch, and say whether it is on."],
  },
  {
    version: "0.27.0",
    date: "2026-12-25",
    title: "Ace knows who is writing",
    intro:
      "Share a box with your team, and every message carries a name. Ace knows whom he is talking to.",
    added: [
      "When a team shares a box, Ace knows who is writing and the chat shows the name.",
      "The app starts faster in the browser.",
    ],
  },
  {
    version: "0.26.0",
    date: "2026-12-25",
    title: "A nudge before it gets expensive",
    intro:
      "Set an amount for the month and get a message once it is reached. Your work carries on.",
    shots: [
      { name: "budget", caption: "Set the amount once. It is only a notice, nothing is stopped." },
    ],
    added: [
      "Usage also shows what your assistant cost this month.",
      "An empty board now explains what it is for and starts the first chat.",
    ],
    settings: ["Usage: get a message once an amount you choose is reached. Nothing is stopped."],
    fixed: [
      "Without a connected AI, Agentbox now says why Ace does not answer and leads to the setup.",
      "Settings now also load when you open them by a link or after a reload.",
    ],
  },
  {
    version: "0.25.0",
    date: "2026-12-25",
    title: "Ideas for your next task",
    intro:
      "A new chat starts with suggestions from your own projects. Tap one and the message is written. You can also see what your assistant cost, and what for.",
    shots: [
      { name: "ideas", caption: "Ideas that fit your projects. A tap fills in the message." },
    ],
    added: [
      "Usage: what your assistant cost in the last 7 or 30 days and what for.",
      "A new chat offers ideas to start with that fit your work.",
    ],
    fixed: ["About now shows the right version in the browser and the Mac app."],
  },
  {
    version: "0.24.0",
    date: "2026-12-25",
    title: "Chats in plain words",
    intro: "Every step Ace takes has a name you understand, and the details are one tap away.",
    shots: [
      { name: "plain-steps", caption: "“Run a command” instead of a technical name." },
      { name: "whats-new", caption: "What each version brought, right in the app." },
    ],
    added: [
      "Chats say in plain words what happened.",
      "Every card says clearly where a chat came from: Board, Terminal or Automation.",
      "What’s new in the app: what each version brought.",
    ],
    fixed: [
      "The command, file or search text of a step stays visible after a reload.",
      "After an update no card shows something as running that has already ended.",
      "“Archive all” now fits into narrow columns.",
    ],
  },
  {
    version: "0.23.0",
    date: "2026-12-25",
    title: "One name everywhere: Ace",
    intro:
      "Your assistant is called Ace in every corner of the app. The store apps tell you when there is an update.",
    added: [
      "The assistant is now called Ace everywhere.",
      "The apps from Google Play, TestFlight and the App Store tell you when there is an update.",
    ],
    fixed: ["A chat you start while Ace restarts now waits instead of failing."],
  },
  {
    version: "0.22.0",
    date: "2026-12-24",
    title: "Add a phone with a QR code",
    intro:
      "Show the code on one device and scan it with the other. One list shows every device that can reach your box, and you remove any of them there.",
    shots: [
      {
        name: "devices",
        caption: "All your devices, when they were last here and until when they have access.",
      },
      { name: "pairing", caption: "Each code works once and runs out by itself." },
    ],
    added: [
      "Manage devices in the app: pair with a QR code or link, rename and remove them.",
      "Every paired device can pair new ones, and the other devices are notified.",
      "Devices in use keep their access, unused ones lose it after 90 days.",
    ],
    settings: [
      "Devices: all paired devices, how they are connected and how long their access lasts.",
    ],
  },
  {
    version: "0.21.0",
    date: "2026-12-24",
    title: "Talk to Ace about a single mail",
    intro:
      "Each mail thread has its own chat. Ask what it is about, or have Ace rewrite the draft until it sounds like you.",
    shots: [
      {
        name: "mail-chat",
        caption: "Ace reads the thread and drafts a reply. Tell him what to change.",
      },
    ],
    added: [
      "Mails: each thread has its own chat with Ace, who can also change the draft.",
      "Ace archives finished chats in the Chat tab himself.",
    ],
    settings: [
      "General: open details at the side, as a pop-over or full screen on wide screens.",
      "Ace: whether he may read a data source without asking.",
      "About: share usage data. Optional, only in the store apps.",
    ],
    fixed: ["On phones an early tap on a board column is no longer lost."],
  },
  {
    version: "0.20.0",
    date: "2026-12-23",
    title: "Teach Ace with a swipe",
    intro: "Swipe right when a post helped, left when it did not. Ace learns from both.",
    shots: [{ name: "rate", caption: "Swipe, or tap the thumb. Ace remembers." }],
    added: [
      "Swipe to rate Ace’s posts: right is 👍, left is 👎.",
      "New app icon: the Agentbox box.",
      "The desktop app updates itself.",
      "Scripts can ask you a question through Ace.",
    ],
    settings: ["About: check for updates by hand in the desktop app."],
    fixed: [
      "The History / Today switch in the phone inbox has its full height again.",
      "The phone board keeps its column when the app opens on another tab.",
    ],
  },
  {
    version: "0.19.0",
    date: "2026-12-22",
    title: "Every file and every agent at a glance",
    intro:
      "Artifacts collects the files from all your chats. The agent tree shows who is working on what, down to the smallest background task.",
    shots: [
      { name: "artifacts", caption: "Search every report, picture and page Ace has made for you." },
      {
        name: "agents-tree",
        caption: "Ace at the top, his agents below, each with its own status.",
      },
      { name: "support", caption: "Questions go straight to the developer. A person answers." },
    ],
    added: [
      "New Artifacts tab: all files from your chats, with search, preview and a jump to the chat.",
      "Agents as a tree under Ace, with successors and background tasks.",
      "Ace’s posts archive themselves once you have answered.",
      "Ace can ask your other assistants for missing facts, read-only.",
      "Support chat directly with the developer.",
    ],
    settings: [
      "Ace: the project in which he creates cards and chats.",
      "Ace: limits for asking other assistants.",
      "About: send questions, bugs and wishes to support.",
    ],
    patches: [
      {
        version: "0.19.1",
        date: "2026-12-22",
        added: ["The app is now called Agentbox. Pairing and settings stay."],
      },
    ],
  },
  {
    version: "0.18.0",
    date: "2026-12-22",
    title: "The right model for each assistant",
    intro:
      "Give the assistant for tickets a fast model and the one for code a strong one. The Mac app is notarized by Apple and opens with a double click.",
    shots: [{ name: "agent-models", caption: "Each assistant has its own default model." }],
    added: ["The desktop app is notarized by Apple and opens with a double click."],
    settings: [
      "Agents: a default model per assistant. Create, rename and delete assistants and edit their personality.",
      "Coding agents: providers, default models and your own models.",
    ],
    fixed: ["Ace’s settings show the model actually chosen instead of “Default”."],
  },
  {
    version: "0.17.0",
    date: "2026-12-20",
    title: "Your day on one page",
    intro:
      "Today shows what is running, what waits for you and which routines are still to come. And while Ace works, you can already write the next message.",
    shots: [{ name: "today", caption: "What is running, what needs you, what was reported." }],
    added: [
      "Today in the inbox: what is running, what waits for you and the day’s routines.",
      "Write while Ace works: the message joins the running turn.",
      "Rate Ace’s posts with 👍 and 👎, he learns from it.",
      "Ace, called Mat until now, keeps his memory and rules under the new name.",
      "Ace uses your sign-ins for the connectors you granted.",
    ],
    settings: ["Coding agents: mute those with certain labels."],
    patches: [
      {
        version: "0.17.4",
        date: "2026-12-21",
        added: [
          "Ace moves finished cards to Done even when an optional step is left, and asks about that step.",
        ],
      },
      {
        version: "0.17.3",
        date: "2026-12-21",
        settings: ["About: see the version of your box and update it with one click."],
        fixed: ["Live dictation on the Mac also works with Siri and Dictation switched off."],
      },
      {
        version: "0.17.2",
        date: "2026-12-21",
        fixed: ["Ace no longer pauses after his rename."],
      },
      {
        version: "0.17.1",
        date: "2026-12-20",
        added: ["A hint shows when your box is older than the app."],
        fixed: ["Older posts and conversations carry Ace’s current name."],
      },
    ],
  },
  {
    version: "0.16.0",
    date: "2026-12-20",
    title: "Say it instead of typing it",
    intro:
      "Tap the microphone and your words appear while you speak. Correct what you like, then send.",
    shots: [{ name: "dictation", caption: "Tap the microphone and start talking." }],
    added: ["Live dictation: the microphone writes while you speak. Then edit and send."],
    patches: [
      {
        version: "0.16.2",
        date: "2026-12-20",
        added: [
          "After the introduction a short tour explains the tabs.",
          "Live dictation also works without the device’s speech recognition: Agentbox transcribes instead.",
        ],
        settings: ["About: see the introduction and the tour again."],
      },
      {
        version: "0.16.1",
        date: "2026-12-20",
        fixed: ["No more empty “New session” cards on the board."],
      },
    ],
  },
  {
    version: "0.15.0",
    date: "2026-12-19",
    title: "You decide how much Ace decides",
    intro:
      "Cautious, normal or full: choose in the introduction how independently Ace may work. You can change it at any time.",
    shots: [
      {
        name: "autonomy",
        caption: "On Normal, Ace handles small things and asks about important ones.",
      },
    ],
    added: [
      "New introduction in six animated steps.",
      "Choose how independently Ace may work right in the introduction.",
    ],
  },
  {
    version: "0.14.0",
    date: "2026-12-19",
    title: "A proper welcome",
    intro:
      "The first start explains what Agentbox does for you, on the phone, on the web and on the desktop.",
    shots: [{ name: "welcome", caption: "The first thing you see." }],
    added: ["Introduction on the first start, on the phone, the web and the desktop."],
    patches: [
      {
        version: "0.14.1",
        date: "2026-12-19",
        added: ["A livelier introduction: every step has an animated scene."],
      },
    ],
  },
  {
    version: "0.13.0",
    date: "2026-12-19",
    title: "A board for every project",
    intro:
      "Each project has its own board and its own folder. Coloured labels sort the cards inside it, and a label can hand a card to the right assistant.",
    shots: [
      { name: "projects-board", caption: "Switch between your projects at the top of the board." },
      { name: "labels", caption: "Filter by label, or let it choose who does the work." },
    ],
    added: [
      "Projects: each has its own board and its own folder.",
      "Coloured labels for cards, and the board can be filtered by them.",
      "A label can hand a card to another assistant.",
    ],
    settings: ["Projects & labels: create and rename projects and labels and assign assistants."],
  },
  {
    version: "0.12.0",
    date: "2026-12-18",
    title: "Ace asks only when it matters",
    intro:
      "Ace speaks up when there is something for you to decide, and brings up to three answers along. One tap and he carries on.",
    shots: [
      { name: "ace-asks", caption: "Pick an answer, write your own or say later." },
      { name: "rules", caption: "Tell Ace in one sentence what he should always do." },
    ],
    added: [
      "Ace only posts when you have to decide, with up to three fitting buttons.",
      "He can fix problems on your box, logged and with undo.",
      "Posts that are no longer needed withdraw themselves.",
    ],
    settings: [
      "Data sources: allow or exclude single tools, or “Recommended” in one step.",
      "Built-in ground rules and your own rules are shown separately.",
    ],
    patches: [
      {
        version: "0.12.1",
        date: "2026-12-18",
        added: [
          "Ace’s questions always get through, only proposals count against the daily budget.",
          "Ace passes your instructions to agents word for word.",
          "On your word Ace also manages settings, plugins and skills, all with undo.",
        ],
        settings: [
          "See where learned rules come from and remove them one by one. Show held-back proposals now.",
        ],
      },
    ],
  },
  {
    version: "0.11.0",
    date: "2026-12-17",
    title: "An assistant that keeps watch",
    intro:
      "The version in which Ace arrived, then still called Mat. He watches board, chats and inbox, takes care of things with undo, and asks when he is not sure.",
    added: [
      "The assistant watches board, chats and inbox, acts with undo or asks.",
      "Reply to his posts to talk to him. He learns from your feedback.",
      "Switching tabs is three to four times faster.",
      "On phones one tab holds all plugins.",
    ],
    settings: [
      "On or off, autonomy, daily budget and quiet hours. Off at first.",
      "The coding agents are now a plugin and have to be switched on once.",
    ],
    patches: [
      {
        version: "0.11.2",
        date: "2026-12-18",
        added: [
          "When the assistant cannot run, he names the reason and pauses.",
          "Every data source shows its tools, even while it is off.",
        ],
        fixed: ["The assistant now runs reliably, before that every run failed."],
      },
      {
        version: "0.11.1",
        date: "2026-12-18",
        added: ["The assistant has his own memory and skills, separate from yours."],
        settings: ["Data sources: which connectors he may read. All off at first."],
      },
    ],
  },
  {
    version: "0.10.0",
    date: "2026-12-16",
    title: "Run the board from any chat",
    intro:
      "Ask for a card and it is there. Every chat can search, create, start, move and archive the cards on your board.",
    added: ["Every chat can use the board: search, create, start, move and archive cards."],
    fixed: ["Android: the message field always stays right above the keyboard."],
  },
  {
    version: "0.9.0",
    date: "2026-12-14",
    title: "Your Plane issues, worked on by Ace",
    intro:
      "Connect Plane and its work items become a board in Agentbox. Open one and hand it to Ace. In the same days, tidying up got easier: archive what is done, snooze what can wait.",
    shots: [{ name: "plane", caption: "Your work items from Plane, next to everything else." }],
    added: ["The app gets the name Agentbox UI. Paired devices stay paired."],
    patches: [
      {
        version: "0.9.3",
        date: "2026-12-15",
        added: [
          "Plane plugin: your work items as a board, with comments and “Work on it with Ace”.",
        ],
        settings: ["Plane: address, workspace and token, plus filters by project and assignee."],
        fixed: ["Text in a plugin’s fields is no longer lost when another action finishes."],
      },
      {
        version: "0.9.2",
        date: "2026-12-14",
        added: [
          "Archive cards on the board, one by one or all finished ones at once.",
          "The Archived filter shows them again, and new activity brings them back.",
        ],
      },
      {
        version: "0.9.1",
        date: "2026-12-14",
        added: ["Snooze messages in the Chat tab until a time you choose."],
      },
    ],
  },
  {
    version: "0.8.0",
    date: "2026-12-14",
    title: "Not now? Snooze it",
    intro:
      "Send a card away until tonight, tomorrow or next week. And attach any file to a chat, up to 25 MB each.",
    shots: [
      { name: "snooze", caption: "The card comes back when you have time for it." },
      { name: "attach", caption: "Photos, PDFs, documents: attach what Ace should look at." },
    ],
    added: [
      "Snooze cards on the board, like mails in Gmail.",
      "Archive entries in the Chat tab.",
      "Attach files of any type, up to 25 MB each.",
    ],
  },
  {
    version: "0.7.0",
    date: "2026-12-11",
    title: "Your inbox as a board",
    intro:
      "Every mail thread is a card with proposed actions. Tick what should happen, or tell Ace what he got wrong.",
    shots: [{ name: "mails", caption: "Ace has sorted, warned about a scam and written a draft." }],
    added: ["Mails: proposed actions as a checklist, with feedback and one chat per thread."],
  },
  {
    version: "0.6.0",
    date: "2026-12-11",
    title: "Mail without an extra extension",
    intro:
      "Mails talks directly to Google. Your mailbox stays up to date even while the assistant is away.",
    added: [
      "Mails now connects only directly to Google, without an extra extension.",
      "The mailbox stays up to date even while the assistant is away.",
    ],
  },
  {
    version: "0.5.0",
    date: "2026-12-11",
    title: "New mail within a minute",
    intro:
      "Connect your Google account once, and changes in Gmail show up in Agentbox within a minute.",
    added: ["Mails with its own Gmail connection: changes in the mailbox show within a minute."],
    settings: ["Mails: connect and disconnect a Google account."],
  },
  {
    version: "0.4.0",
    date: "2026-12-04",
    title: "One app for phone, web and Mac",
    intro:
      "The same board on every screen. This version brought the Mac app, a tab for quick questions, a place for skills and connectors, and plugins with their own tabs.",
    shots: [
      { name: "board", caption: "The board on a big screen: new, doing, waiting, done." },
      { name: "library", caption: "The skills and connectors of all your agents in one place." },
    ],
    added: [
      "One app for phone, web and desktop, including the new desktop app for macOS.",
      "Chat tab for quick questions without a card.",
      "Pick a model per chat.",
      "Skills and connectors of the assistant and the agents in one place.",
      "Plugins with their own tabs, Mails being the first.",
      "Routines, webhooks and script messages in the inbox.",
      "When a usage limit is reached, the work goes on by itself afterwards.",
      "A button summarizes a chat with all its open tasks.",
    ],
    settings: [
      "Settings rebuilt, with sections of their own.",
      "Plugins: install them from a ZIP file or an address.",
      "Notifications: choose per device what notifies you.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-11-19",
    title: "Try it before you set it up",
    intro:
      "Demo mode opens the whole app with sample data. It is the same demo you can click through on this site.",
    added: ["Demo mode: try the app without a box."],
    fixed: ["Long words and addresses no longer break the new chat dialog."],
    patches: [
      { version: "0.3.1", date: "2026-11-23", fixed: ["Videos in replies can be played."] },
    ],
  },
  {
    version: "0.2.0",
    date: "2026-11-19",
    title: "Your board, even offline",
    intro:
      "Lost the signal? Board, inbox and chats stay readable. On the phone you swipe from column to column.",
    added: [
      "Swipe between the board’s columns on the phone.",
      "Board, inbox and chats can be read offline.",
    ],
  },
  {
    version: "0.1.0",
    date: "2026-11-18",
    title: "Where it started",
    intro:
      "A native app, an encrypted direct connection to your own box, and an inbox that shows what needs you.",
    shots: [
      { name: "approve", caption: "Ace asks before anything risky. You answer from your phone." },
    ],
    added: [
      "The first version: a native app with an encrypted direct connection to your box.",
      "Inbox across all chats, push in the browser and full-text search.",
    ],
  },
]

/** Every version, the smaller ones included. */
export const VERSION_COUNT = RELEASES.reduce((n, r) => n + 1 + (r.patches?.length ?? 0), 0)

export const formatDate = (date: string) =>
  new Date(date).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  })
