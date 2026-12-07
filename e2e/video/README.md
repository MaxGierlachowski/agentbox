# Setup video

Records the whole setup as a video, from the public one-liner on a clean Ubuntu 24.04 box to the
first task in Hermes UI and the device pairing QR. Everything shown is real: a fresh systemd
container installs agentbox with the published installer, and Playwright drives the real config
UI. Logins are only started (the Claude sign-in link and the GitHub device code appear), never
completed, so no account or secret is involved.

```sh
e2e/video/record.sh                       # → e2e/video/out/agentbox-setup.mp4, -short.mp4, stills/
e2e/video/record.sh <install-url> <dir>   # another release or output directory
```

Needs Docker, asciinema 3, agg, ffmpeg, bun and Playwright's Chromium (`bunx playwright install chromium` in `e2e/`).

| File | Does |
|---|---|
| `Dockerfile` | the clean "VM": Ubuntu 24.04 with systemd, sudo, an `ubuntu` user |
| `demo-install.sh` | runs in the box: types the one-liner, runs it for real |
| `record-terminal.sh` | starts the box, records the install with asciinema, time-lapses the waits (×8, marked) |
| `timelapse.ts` | speeds up quiet stretches of an asciicast and records where |
| `record-browser.ts` | Playwright with `recordVideo` (1440×900, visible cursor, click ripples): claim → onboarding → install → Hermes UI → Devices; writes chapter, time-lapse and highlight marks |
| `cards.ts` | German chapter cards, captions and the time-lapse badge as PNGs (HTML → screenshot) |
| `stitch.ts` | ffmpeg: full cut with chapter cards, 60–90 s highlight cut with captions, stills |
| `cursor.ts` | the visible cursor and click ripples (a touch dot on phones), shared by both recorders |

## Journey video

The way a hosted customer would go: account on the website, a new box, Connect AI, setup in the
chat with Hermes, then phone and Mac. The website and cloud panel are a concept
(`journey/concept.html`), the box UI is the real static export against the mock server, the Mac
terminal is reenacted (`journey/terminal.html`) and Hermes UI runs in its demo mode. The video says
so in its intro card and in a badge on every scene.

```sh
bun run --cwd apps/web build              # the static UI next to the mock server
HERMES_UI=<hermes-ui checkout with app/dist-web built> bun e2e/video/journey/record.ts
bun e2e/video/journey/stitch.ts           # → e2e/video/out/journey/agentbox-journey.mp4
```

## Hosted video

About a minute of the hosted signup: sign in by mail link, start the trial, create a box, open it.
The panel and control plane are real (the `dev` role with fake Stripe and fake servers); the
inbox and the page behind the edge are stand-ins, marked by a badge.

```sh
bun run --cwd apps/cloud-web build
bun e2e/video/hosted/record.ts            # → e2e/video/out/hosted/agentbox-hosted.mp4
```
