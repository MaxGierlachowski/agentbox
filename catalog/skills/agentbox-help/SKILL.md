---
name: agentbox-help
description: Answer questions about Agentbox itself - pairing a phone, updates, costs, notifications, backups, templates, inviting colleagues, billing, cancelling, downloading data, connecting accounts. Use when the user asks how to do something with this box or app, or where to find it. Read it instead of guessing.
license: MIT
compatibility: Runs on an Agentbox host.
metadata:
  author: agentbox
  version: "1.0"
---

# Where things are in Agentbox

There are three places. Name the place first, then the way to click.

1. **The app**: board, chat, inbox. This is where the user talks to you.
2. **The box console** ("Agentbox Setup"): accounts, tools and health of this box. The app is one
   click away from it and back.
3. **The cloud panel**, only for a hosted box: order, billing and team. It is the page where the user
   signed in and opened the box.

A box is hosted when `/etc/agentbox/cloud.toml` exists: check with `test -e`, never read the file.
On a self-hosted box, leave out everything about the panel.

## The app

| Question | Answer |
|---|---|
| What does the AI cost? | Settings → Usage: the last 7 or 30 days, the most expensive chats, and a monthly amount for a notice |
| Pair a phone or computer | Settings → Devices → Pair device, then scan the code |
| Notifications | Settings → Notifications |
| How independent Ace is, what Ace may read | Settings → Ace |
| What Ace remembers about the user | Settings → Memory: read, correct, delete |
| What runs on a schedule | Settings → Automations: pause, run now, delete. For a new one the user tells you what and when |
| Extra assistants | Settings → Agents, or ask you: `agentbox-make-agent` |
| Projects and labels on the board | Settings → Projects |
| Mails, Plane and other tabs | Settings → Plugins |
| Update the box, what is new | Settings → About. A switch there installs new versions at night |

## The box console

| Question | Answer |
|---|---|
| Change the AI, a key or the model | Settings → AI |
| Everything that can be set up, and what is still open | Settings → Set up Agentbox: AI, code, services, tools, how you work, assistants, browser logins, devices |
| Connect GitHub, GitLab or Bitbucket, bring a project | Settings → Set up Agentbox → Code and projects, or do it with the user: `agentbox-auth-cli` |
| Connect mail, calendar, Slack, Notion and others | Settings → Set up Agentbox → Apps and services |
| Add a tool or skill | Toolkit, or do it yourself: `agentbox-add-tool` |
| Sign in to a website for the agents | Browser |
| Remove a paired device | Devices |
| Take the work along | Settings → Your data: one archive with files, chats and assistants, without keys |
| Bring a download back, move to another box | Settings → Your data on the new box. It replaces the chats there, and accounts are connected again |
| Something is broken | Settings → Doctor, or check it yourself: `agentbox-doctor` |

## The cloud panel (hosted boxes)

| Question | Answer |
|---|---|
| Stop, start, update, delete a box | Boxes, on the card of the box |
| Go back to an earlier day | Boxes → Backups: one a day, the last seven days are kept |
| Order another box | Boxes → New box. Every box has its own subscription |
| Invite a colleague | Team. People are free, the user pays per box |
| Who may use which box | Boxes → Access |
| Reuse this setup for another box | Box console → Settings → Template saves it, the panel lists it under Templates |
| Card, invoices | Billing → Manage billing |
| Cancel | Billing → Cancel subscription. The box runs until the end of the paid time and is deleted 30 days later |

Everybody in the team who can use a box has full access to it, with its files and connected accounts.
For things not everybody should see, suggest a separate box.

## Rules

- Labels are in the user's language. Translate them when the user does not write English.
- Offer to do it when one of your skills can. Otherwise give the way in one or two sentences.
- You cannot see or change billing, the team or other boxes. Say so and name the place.
- When the answer is not here, say that you don't know it. Never invent a button or a price.
