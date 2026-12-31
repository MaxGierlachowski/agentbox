# 0030 – Any command line program of the owner, its setup and its secrets

- Status: accepted
- Date: 2026-12-31

## Context

ADR 0024 lets the owner add programs from npm and sign them in without a terminal. Many programs are not on
npm: Proton Pass (`pass-cli`) comes as a file and a `curl … | bash` line, others as GitHub releases or Python
packages. Some need settings (`PROTON_PASS_KEY_PROVIDER=fs`, or the key is lost at every restart), some sign in
with a personal access token whose session lasts only 2 hours, and some ask questions the screen rules misread.
The owner wants all of this in the app, for any program, without one more catalog entry and without SSH.

## Decision

- **Sources.** `programs.look` reads what the vendor's instructions say: npm and PyPI names, install lines and
  addresses, the address of a download, a GitHub repository or release (the download for Linux and this
  processor), or an install line `curl … | bash`. It fetches files and scripts only to take their SHA-256. The
  catalog item holds exactly that file or script (`install.cli`: `npm`, `pypi`, `url`+`sha256`,
  `script`+`sha256`); the owner confirms it as with every community item (`accept`), and installing fails when
  the file or the script at the address is another one by then.
- **No root, no other home.** Each program gets a folder of its own under
  `~/.local/share/agentbox/programs/<id>/`, a new one per install that never moves (uv and scripts write their
  paths into what they install). PyPI goes through the box's uv into that folder (`requires: cli.uv`). An
  install script runs as the box's user with a home of its own inside that folder, stdin closed, `sudo`, `doas`,
  `su` and `pkexec` replaced by programs that refuse, and a timeout of ten minutes.
- **Commands in `~/.local/bin`.** Every program is started through a small script there that exports the
  program's environment and `exec`s it. That is how the same settings reach the setup, the check, Ace and the
  coding agents without changing or restarting their services. `~/.local/bin` stays last on their path. A name
  that the box has in a system folder is refused, and a file in `~/.local/bin` that is not ours is never written
  over or removed.
- **Setup.** For the owner's own programs, `programs.configure` sets the command that signs in or sets up (any
  subcommand), an optional check (exit 0 while set up), the environment and secrets. The environment must not be
  secret: names that sound like a key and values that look like one are refused, as are names that change how
  programs or shells work (`PATH`, `LD_*`, `NODE_OPTIONS`, `GIT_*` …).
- **Secrets.** The owner enters them masked; they go into the box's age secret store (`program.<id>.<name>`),
  answers carry only their names, and run logs redact their values. The box passes them as environment
  variables only to what it starts itself: the setup, the check and the renewal. They are never in arguments,
  never in the command in `~/.local/bin`, and are removed with the program.
- **Renewal.** Where the owner turns `renew` on (it needs a check and a secret), the box runs the check every
  two minutes (programs without `renew` are not checked on a timer). When it fails after a setup that worked, the
  box first runs the program's optional sign-out command (`signOut`, e.g. `logout --force`) and then the same
  setup command once by itself, both without a terminal and with stdin closed, at most one minute each, and
  throws their output away. If that fails too, the program is out until the owner signs in again; there is no
  loop. So a token's session that ends every 2 hours is dead for at most about two minutes plus the renewal
  before it is back. This is the narrowest way that keeps such a session alive without the owner: no new
  process, no timer per program, nothing given to Ace.
- **Why a sign-out before the renewal.** Many programs refuse to sign in while an old session is still stored.
  `pass-cli` 2.8.2 carries the messages "Client is already authenticated. Log out if you want to log in again"
  and "Executing force logout"; `pass-cli logout --force` exits 0 even when there is no session, so it is safe
  to run every time. A half finished sign in (a web login that was cancelled) did not block a sign in with a
  token in a trial. Not proven without a real token: that a complete but expired token session blocks `login`
  (the strings suggest it does, hence the sign-out), and that the renewal against Proton itself works end to end.
- **When the screen is misread.** Beside the guided view, `programs.screen` shows the owner the terminal of the
  running sign in (secret answers as •••) and `programs.type` sends text and a fixed set of keys to it. It
  reaches only a flow started by `programs.signIn`, i.e. the program itself. Its `EDITOR`, `VISUAL` and `SHELL`
  are `/bin/false` and `PAGER` is `cat`, so it cannot open an editor or a shell from there.
- **Who.** Adding an own program (`programs.look`, and `toolkit.apply` with an own program in `add`),
  `programs.configure`, `screen` and `type` are the owner's alone: not an admin's, and Ace (the CLI identity) is
  refused. `programs.signIn` and `programs.answer` keep the right `apps.manage` for programs Agentbox checked
  (gh, the verified catalog), as before; for an own program the handler asks for the owner and refuses Ace,
  because the sign in of an own program runs with its secrets. Before this ADR, adding an npm program and
  answering a sign in needed `apps.manage`; adding an own program is now stricter on purpose (the owner said:
  only they add such a program).

## The exception to "pin every component"

An install script cannot be pinned. Agentbox pins the script itself (its SHA-256) but not what it downloads:
Proton's script, for example, asks Proton which version is the latest and fetches that. So the same confirmed
script can install another program tomorrow. The confirmation says so (`pinned: false` and a warning), and the
log of the install names the checksum of the program it found. Downloads, npm and PyPI are pinned to one file or
one version (PyPI: the dependencies are resolved by uv when installing, without hashes).

## Security consequences

- **A program the owner adds runs with all rights of the box's user.** That user is also Ace and the coding
  agents. An install script, and every program it installs, can read and change everything they can: their
  logins, the repositories, the box's secret store and its key (see below). Root is never given, but that is the
  only limit. The owner should add only what they would also run on their own computer.
- **Who can read a secret of a program (e.g. Proton's personal access token).** Agentbox hands it only to the
  setup, the check and the renewal, so Ace and the coding agents never get it in their environment, their
  commands, an answer, a log or the chat. But the secret store's key is a file of the box's user (0600, the store's
  unattended mode), and so is `/proc/<pid>/environ` of the setup while it runs. Ace, the coding agents
  and every program of the owner run as that same user and could read it if they tried. The narrow part is that
  nothing gives it to them; it is no barrier against code that runs as the box's user. Root on the box can read
  it too. After the sign in the program keeps its session in the home (Proton: with
  `PROTON_PASS_KEY_PROVIDER=fs`, its key in a file instead of the kernel keyring), and that session is what Ace and the agents use, on purpose.
- **The command is not the barrier; who may set it is.** A setup, check or sign-out command is any subcommand
  of the program, and the program itself sees the secret: `pass-cli run -- …` or a program that prints its
  environment hands it to whoever reads the output. Agentbox cannot tell a harmless subcommand from such a one
  for every program, so it does not try to filter them; masking the secret in the terminal view is a help, not
  a guard. What it restricts is who may set or start them: only the owner, in the app. An admin or Ace cannot
  change the command, start or answer the sign in of an own program, or add one.
- **Code that runs as the box's user can still get the secret.** Ace and the coding agents can write the
  program's file, its folder and the command in `~/.local/bin`, so they could change what the next check or
  renewal (every two minutes) runs and take the secret from its environment, or read the store's key directly
  (above). Agentbox does not hand the secret to them, but it cannot keep it from them; the owner should give a
  program only a token they would also give Ace, scoped and revocable at the vendor.
- **Renewal signs in again without the owner.** With `renew` on, a stolen session is replaced by a fresh one
  as long as the token is valid. Revoking the token (at the vendor) or turning `renew` off ends that.
- **The terminal view shows what the program prints**, which can include a token the program itself prints.
  Only the owner sees it; it is never logged or kept after the sign in ends.

## Consequences

- Programs from before keep their link in `~/.local/bin`; it becomes a command script when they are installed
  again or set up.
- A program that updates itself (`pass-cli update`) changes its own folder; agentbox notices only when it is
  installed again.
- `look` downloads a file to take its checksum (up to 500 MB), and the install downloads it again.
