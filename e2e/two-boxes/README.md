# Two boxes on one machine

Two whole boxes, each installed by the real installer in a container of its own, with the agentbox and
the agentbox-ui you are working on. Around them an AI service that does what it is told, and a relay.
For everything one box alone cannot show: connected boxes, members on several boxes, signing in.

```sh
bun e2e/two-boxes/stand.ts up          # about 6 minutes the first time, 2 after a change
bun e2e/two-boxes/check.ts             # does the stand work? 10 seconds
bun e2e/two-boxes/stand.ts connect     # connect the two
bun e2e/two-boxes/check-connected.ts   # a question and its answer, also with a box off or cut off
bun e2e/two-boxes/stand.ts down        # remove everything but the prepared image
```

`up` again builds both repos and updates both boxes; people, cards and connections stay. With
`--skip-build` it takes what was built last. For a clean start: `down`, then `up`.

You need Linux with Docker (in a cloud container start it yourself: `dockerd &`), Bun, Node 24, about
6 GB of memory and 15 GB of disk. agentbox-ui is expected beside this repo, `AGENTBOX_UI=/path` names
another place; run `npm ci` and `npm --prefix app ci` there once.

## What is there

| | Development box (`dev`) | CFO box (`cfo`) |
| --- | --- | --- |
| Open | https://localhost:18443/hermes/ | https://localhost:28443/hermes/ |
| Owner | max@example.com | anna@example.com |
| Admin | lena@example.com | ben@example.com |
| Member | tom | clara |
| Viewer | vera | viktor |

The password of all of them is `correct horse battery staple`. The certificate is the box's own, so a
browser warns. Connected boxes are switched on (`[features] boxes = true` in `/etc/agentbox/config.toml`).

## Switches

```sh
bun e2e/two-boxes/stand.ts off cfo        # switched off like a machine; `on cfo` starts it again
bun e2e/two-boxes/stand.ts cut cfo        # cannot reach the other box or the relay, people still get in;
bun e2e/two-boxes/stand.ts mend cfo       # and back. `on` after `off` mends it, too
docker exec -it two-boxes-dev bash        # root in a box: journalctl, systemctl, agentbox doctor
```

## What the AI says

Write it into the message, one order for each line:

- `SAY <text>`: this is the answer.
- `CALL <tool> <json>`: use this tool first.
- `WAIT <seconds>`: take your time.

For text you do not write yourself (a question from the other box) set rules: the first one whose
`when` is in the request counts. Without an order or a rule it says "pong".

```sh
curl -X PUT localhost:9988/rules -d '[{"box":"cfo","when":"travel budget","say":"4,000 euros"}]'
curl 'localhost:9988/requests?box=cfo&find=salary'    # what Ace was given, also what he must not see
curl -X DELETE localhost:9988/requests
```

## In a test

```ts
import { boxOf, inBox, ownerOf } from "./stand"

const max = await ownerOf("dev")
const vera = await boxOf("dev").signIn("vera")
await max.call("members/list")                      // the oRPC contract
await vera.fetch("/hermes/api/sessions")            // agentbox-ui
await inBox("cfo", "systemctl stop agentbox-iroh")  // root in the box
```

`turnOff`, `turnOn` and `setCut` are the switches, `check.ts` is a complete example. A box lets one
address sign in five times a minute and `signIn` waits for its turn, so sign in once and keep the
session.

## What it does not show

- Both boxes have the clock of this machine. Wrong clocks need two VMs.
- The network is one bridge: no NAT, no bad line. The relay has no certificate, which a box only takes with
  `AGENTBOX_PLAIN_RELAY=1`; the stand sets that.
- Chrome comes from Chrome for Testing, and there is no real account of an AI service.
