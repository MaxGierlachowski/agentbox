# People on a real box

Checks with several people, each in a browser of their own, against a whole box: a VM with `agentbox up --listen lan`,
not claimed yet. They run as root on that box. Devices outside open the public web app and reach the box only over iroh.

Once, on the box:

```sh
mkdir /root/pw && cd /root/pw && npm init -y && npm i playwright-core
# The web app as GitHub Pages serves it: `npm run pages` output of agentbox-ui, here or in $SITE
```

| Script | What it does |
|---|---|
| `new.mjs` | Claims the box, invites three people, joins on a phone, a computer and in the own network, tries links that no longer work and pairs by QR code. Everything else needs it first |
| `ai.sh` | Gives Ace an AI service that does what it is told (`ai.ts`), so that cards, questions and approvals are predictable |
| `together.mjs` | Who made, wrote and answered what, what Ace refuses for a member, how fast a change of rights counts |
| `push.mjs` | Real push messages to two people in two browsers |
| `gate.ts` | Who gets through the gateway while an invitation is open, and after it. `cd apps/agentbox && bun ../../e2e/vm/people/gate.ts` |
| `mail.sh`, `mail.mjs` | Invitations by mail with a mail server on the box |
| `door.sh` | A domain in front of the box: Caddy, nginx and a tunnel to the local address as the guides say (`door.mjs`), with a name and certificate of this machine. Needs nginx |
| `burst.mjs` | Many invitations in a few seconds, then one more person joins |
| `service.mjs` | The sign-in service on another server |
| `relay.mjs` | The public relay, and one of the owner's |
| `update.mjs` | A box of the release before is updated while people use it. On a box of its own |
| `second.mjs` | A second fresh box whose owner takes a username |

Each prints one line per criterion and leaves pictures and their words in `/root/shots`. Between two runs a snapshot of
the VM brings the fresh box back.
