# 0028 – Connecting boxes

- Status: accepted, switched off until it is checked (`BOXES_ON`)
- Date: 2026-12-30

## Context

People with a box each want their Aces to ask each other: "Which logo is the current one?" Until now that was a
person who copies a question from one chat into another. A box must not become a way into another one by it.

## Decision

- **Two boxes are connected by a link that works once**, for 7 days, and a person on the inviting box compares six
  digits before anything flows. Only people with the new right `boxes.connect` do that (owner and admin), never Ace.
- **The six digits hold against somebody who swaps the link on its way.** The box that takes a link first sends only a
  hash of its key and says the key after it has the other's. Otherwise whoever sits in between could try keys, a
  million take seconds, until both boxes show the same digits. What came in with the hash cannot be changed later.
- **agentbox carries, agentbox-ui talks.** Keys, connections, delivery and retries are here; questions, answers,
  what Ace may say by himself and everything people see are in agentbox-ui (its ADR 0055). They meet at
  `/api/internal/boxes`.
- **A message of another box is a question, never an order.** It starts no task and changes nothing.
  `readPeerMessage` lets only known fields through, names are one plain line, and only a person decides.
- **One key per connection and direction**, never the gateway's. A key reaches `BOX_KEY_PATHS` and nothing else,
  the one-time key of a link `BOX_INVITE_KEY_PATHS`. `/api/peer/*` checks the key and the state of the connection at
  every request and does not rely on the gateway, which is open for everybody while a device pairs.
- **`/api/peer/*` comes over iroh only and `/api/internal/*` not through Caddy at all.** Caddy answers 404, and
  agentbox asks for the proxy secret *without* `X-Agentbox-Via`, which Caddy always sets.
- **An own small protocol** with the state names of A2A 1.0, no library. Hermes' own entrance for other agents (A2A)
  stays off: it lets others start work.
- **At most 50 connections per box**: the relay of the Cloud knows 500 ids per box, and with more the whole report
  fails, also for the devices.
- **One switch.** Off, every way answers 404, no app shows anything and no key gets in. `[features] boxes = true` in
  `config.toml`, then `agentbox up`, turns it on for one box.

## Checked first (2026-12-30, on a fresh VM)

- A Hermes profile of its own without tools and with an **empty working folder** saw nothing of Ace's memory, rules
  and chats in 11 attempts. In the home folder it got `AGENTS.md`, and `@file:…` in a question brought Ace's memory
  along. So the folder has to be empty and a question never goes in raw.
- The A2A entrance is off: nothing listens on 9900.
- The compiled binary holds three iroh connections with a key each at once: about 33 MB once and 2 MB for each.

## Consequences

- Who runs the other box can read what was sent to it, forever. The dialog says so before connecting.
- A box cannot prove who owns it. "Own boxes and the own team first" is advice, not a check.
- Names, "Ace" and "person" in a message are what the other box says. Ours are set from the sign in.
- Keys and connections are not part of the download of a box: a copy of it must not speak for it.
