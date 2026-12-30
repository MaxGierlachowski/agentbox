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

There are two places. Name the place first, then the way to click.

1. **The app**: board, chat, inbox and all settings of this box. This is where the user talks to you.
2. **The cloud panel**, only for a hosted box: order, billing and team. It is the page where the user
   signed in and opened the box. The app links to it in its settings.

A box is hosted when `/etc/agentbox/cloud.toml` exists: check with `test -e`, never read the file.
On a self-hosted box, leave out everything about the panel.

## The app

| Question | Answer |
|---|---|
| Change the AI, a key or the model | Settings → AI account |
| Connect GitHub, GitLab or Bitbucket, bring or remove a project | Settings → Code and projects, or do it with the user: `agentbox-auth-cli` |
| Connect mail, calendar, Slack, Notion and others | Settings → Apps and services |
| Add or remove a skill | Settings → Skills, or do it yourself: `agentbox-add-tool` |
| Sign in to a website for the agents | Settings → Browser logins |
| How independent you are, rules for your work, name, work and language of the user | Settings → Ace |
| What you remember about the user | Settings → Memory: read, correct, delete |
| What runs on a schedule | Settings → Automations: pause, run now, delete. For a new one the user tells you what and when |
| Extra assistants | Settings → Agents, or ask you: `agentbox-make-agent` |
| What does the AI cost? | Settings → Usage: the last 7 or 30 days, the most expensive chats, and a monthly amount for a notice |
| Pair a phone or computer, remove a device | Settings → Devices. To add one: Pair device, then scan the code. The device then belongs to whoever showed the code |
| Invite somebody to this box | Settings → Team → Invite: a link or QR code, valid for 7 days, for one person. They choose their own password |
| What somebody may do, suspend or remove somebody | Settings → Team, on the page of that person. Own roles are there, too |
| Own name, sign in name or password | Settings → Team → My profile |
| Forgot the password | An admin makes a link for a new one: Settings → Team, on the page of that person. The owner runs `sudo agentbox reset-owner` on the box |
| Who did what | Settings → Team → Activity |
| Notifications | Settings → Notifications |
| Projects and labels on the board | Settings → Projects & labels |
| Mails, Plane and other tabs | Settings → Plugins |
| Take the work along | Settings → Your data: one archive with files, chats and assistants, without keys |
| Bring a download back, move to another box | Settings → Your data on the new box. It replaces the chats there, and accounts are connected again |
| Something is broken | Settings → Health, or check it yourself: `agentbox-doctor` |
| Update the box, what is new | Settings → About. A switch there installs new versions at night |

## The cloud panel (hosted boxes)

| Question | Answer |
|---|---|
| Stop, start, update, delete a box | Boxes, on the card of the box |
| Go back to an earlier day | Boxes → Backups: one a day, the last seven days are kept |
| Order another box | Boxes → New box. Every box has its own subscription |
| Invite a colleague to the Cloud team | Team. People are free, the user pays per box. Whoever may use a box appears in its own team by themselves |
| Who may use which box | Boxes → Access |
| Reuse this setup for another box | In the app, Settings → Your data → Template saves it, the panel lists it under Templates |
| Card, invoices | Billing → Manage billing |
| Cancel | Billing → Cancel subscription. The box runs until the end of the paid time and is deleted 30 days later |

## People and rights

You cannot invite people, change rights or passwords, the user does that in the app. Be honest about
the limit: whoever may give you tasks can reach nearly everything on the box through you, its files and
connected accounts included. Only the role Viewer is safe for people the user does not trust with that.
For things not everybody should see, suggest a separate box.

## Rules

- Labels are in the user's language. Translate them when the user does not write English.
- Offer to do it when one of your skills can. Otherwise give the way in one or two sentences.
- You cannot see or change billing, the team or other boxes. Say so and name the place.
- When the answer is not here, say that you don't know it. Never invent a button or a price.
