# 0024 – Programs and their sign in without a terminal

- Status: accepted
- Date: 2026-12-28

## Context

Projects need command line programs of other services, such as Infisical for secrets or Vercel for
deployments. The box could install eight, and sign the owner in to two (`gh`, `glab`) whose output it
knew by heart. Every other login needs a terminal, which the app does not have and most owners do not
want.

## Decision

- Programs come from npm at an exact version. Each lives in a folder of its own in the home of the
  box's user, without root. `~/.local/bin` is last on the path, so none can replace a program of the box.
- The box runs the login in a terminal of its own (`flows/screen.ts`, `@xterm/headless`) and reads the
  screen: the page to open, the code, and the question the program asks right now. The app shows these as
  a tab, a code, buttons or a field. "Press Enter" is answered by the box. This works for any program, so
  a new one needs a catalog entry and no code.
- Some services send the browser back to `localhost`. Their page opens in the box's browser, because only
  there `localhost` is the box.
- The box never reads or stores the token. Each program keeps it where it always does, so Ace and the
  coding agents, the same Linux user, have it at once. The box only asks "am I signed in?".
- The owner can add any program from npm. It counts as community: the owner looks at name, version and
  publisher and confirms exactly that version. Ace is refused, and cannot answer a login's question.

## Consequences

- A sign in counts for the whole box, not for one project. Which project of the service a repository
  uses is set in the repository (`infisical init`, `vercel link`).
- The screen is read by rules. A program with an unusual menu can be misread; the owner's own programs are
  not tested by us. The tests keep samples of what programs really print.
- Programs that exist only as a binary or in another package manager need an install plan of the host, as
  before. Superseded in part by ADR 0030: the owner can add them from a download, a GitHub release, PyPI or
  the vendor's install script.
