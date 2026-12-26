# 0017 – Hermes guides the setup in a chat

- Status: accepted
- Date: 2026-12-07
- Changed 2026-12-26: agentbox-ui leads through the steps with its own cards. Ace no longer opens screens,
  asks questions or installs in this chat, he only answers free text; `guide.show/ask/plan/close` are gone.

## Context

Onboarding was a nine step form wizard. Most steps ask things an agent can work out from one
sentence about the user (roles, toolkit, agents), and the `agentbox-onboard` skill could already do
the whole setup in Hermes UI, but nobody found it. Secrets, sign-ins and the install log still need
real UI, so a chat alone is not enough.

## Decision

- The first step stays the "Connect AI" form. Once Hermes has a model, the rest of the setup is a
  chat with Hermes inside the config UI (`mode: "guide"` in the onboarding state, the default).
- Hermes is the brain, unchanged: the config server talks to Hermes' own OpenAI compatible API
  server (`API_SERVER_KEY`, 127.0.0.1:8642, streamed, `X-Hermes-Session-Id` for continuity) with a
  system prompt from `apps/agentbox/src/guide/prompt.md`. Hermes configures the box through
  `agentbox api`, like the skills do.
- For anything that needs the owner's hands, Hermes calls `guide.show {step}` and the existing step
  screen appears inline in the chat. Finishing or skipping it marks the step and sends Hermes a short
  note. Secrets never go through the chat.
- Hermes' approval prompts for risky commands show as Allow or Deny buttons in the chat.
- The form wizard stays one click away ("Step by step"), and is what you get without an AI.

## Consequences

One place for setup logic (the step screens) serves both modes. The config server holds the
streamed turn, so a closed tab does not interrupt Hermes; the transcript lives in the kv store. A
restart of the config server ends a running turn. The guide session runs with Hermes' API server
toolset (terminal included); the separate agent uid (#9) matters for it as much as for every other
Hermes session.
