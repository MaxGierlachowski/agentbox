# 0025 – People and rights on a box

- Status: accepted
- Date: 2026-12-30

## Context

A box knew one owner. Everybody with a paired device or access through Agentbox Cloud could do everything the
owner can, and nothing showed who had done it. A self-hosted box had no way to let somebody else in at all.

## Decision

- **The team belongs to the box**, in the open-source part. It needs neither an Agentbox account nor a mail
  server. A box started from Agentbox Cloud mirrors the people with access; the direction is always Cloud to box.
- **One role per person.** Four fixed ones (owner, admin, member, viewer), own ones, or rights changed for one
  person. 20 rights in five groups, plus the projects somebody sees. `packages/contract/src/rights.ts` holds
  them and the rules of the checks; agentbox-ui has a copy, compared in its CI.
- **"Own" is not a right of its own.** Without `cards.all`, `cards.own` and `approvals.answer` count for the cards
  a person created or is in charge of.
- **What is not listed is refused.** `access.ts` names what each procedure asks for; one without an entry does not
  compile. agentbox-ui has the same table for its routes.
- **A missing right answers 409** with `code: "missing_right"`. A 401 or 403 makes the apps, also the released
  ones, sign the device out.
- **One header carries the person** from agentbox to agentbox-ui (`X-Agentbox-Actor`). Caddy deletes what came
  from outside first. The app only hides what somebody may not do; the servers refuse it.
- **Everybody has an account on the box**: a mail address or a username, and a password. The first one is the
  owner: who claimed the box, or the Cloud account that ordered it. A device paired with a code is signed in as
  the person who showed the code.
- **Links to join** carry a code and a one-time iroh key behind the `#`, so no web server sees them. The gateway
  lets that key in and nobody else, and it reaches only the routes to join and to sign in.
- **Signing in from anywhere** works with a personal link of the same kind plus the password. An address and a
  password alone are not enough outside the box's network: nobody but us could say which box is meant, and a
  self-hosted box has no account with us.

## Consequences

- Only a viewer is really held back. Whoever may give Ace tasks can reach nearly everything on the box through
  him, because agents run as the same Linux user (#9). The app says so where such a right is turned on. A second
  box is the answer where people must be kept apart.
- Going back to a release before this is not possible once there are several people: it takes every paired
  device for the owner's.
- A new procedure or route always needs a decision about who may use it.
