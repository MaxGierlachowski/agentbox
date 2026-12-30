# 0029 – Paseo's relay, only when the owner turns it on

- Status: on hold (2026-12-30). The relay is locked off again, see below
- Date: 2026-12-30
- Amends: 0009 (remote access is iroh only)

## On hold

The check of the members' rights tried it on a box: without the lock every coding agent turns the relay on with
`paseo daemon config set daemon.relay.enabled true` and prints a pairing link. Whoever has it is past all
accounts and rights. So the unit sets `PASEO_RELAY_ENABLED=false` again and `install-paseo.sh` writes `false`.
Agents run as the same user as Paseo: the lock keeps the switch from being used, it does not keep an agent from
starting a program of its own.

To take this up again: a way to turn it on that only the owner has, for example a unit drop-in written by root
through `agentbox host apply`. While locked, an agent can still save `true` in `config.json`: write `false` once in
the release that takes the lock away.

## Context

The owner wants to use the Paseo mobile app with the coding agents of their box. The app reaches a
daemon through Paseo's relay, which 0008 and 0009 kept off: remote access to the box is iroh only, through
the one gateway and device list of agentbox. The unit forced the relay off with
`PASEO_RELAY_ENABLED=false`, and `install-paseo.sh` wrote `daemon.relay.enabled false` each time it
ran. With the variable set, Paseo 0.19.1 refuses every change of the setting ("Relay is controlled by a
daemon launch override"), so not even the owner could turn it on.

What Paseo 0.19.1 does (`@getpaseo/server`, checked in the vendored package):

- Without a value in `config.json`, the relay is **on** (`config.js`, `enabledFallback`).
- With it on, the daemon dials out to `relay.paseo.sh:443` (TLS). It opens no port on the box.
- Traffic through the relay is end-to-end encrypted with the daemon's key pair
  (`$PASEO_HOME/daemon-keypair.json`, `@getpaseo/relay/e2ee`); the relay only forwards ciphertext.
- The pairing link (`https://app.paseo.sh/#offer=…`) holds the server id, the daemon's public key and the
  relay endpoint. It has no expiry and no secret per device, and the daemon keeps no list of paired
  devices to revoke one by one. The box sets no daemon password, so whoever has the link can use the
  daemon like the owner: agents, terminals, files, as the box's user.
- The daemon reads a change of `relay.enabled` through its config API at once, without a restart.

## Decision

- Paseo's relay is the one exception to "remote access is iroh only". It is off on every box until the
  owner turns it on in Agentbox UI (Settings → Paseo), which writes `relay.enabled` through the daemon's
  config API. Nothing else turns it on: not agentbox, not Ace, not a template.
- The unit no longer sets `PASEO_RELAY_ENABLED`. Listening on 127.0.0.1:6767 and the web UI off stay as
  they are.
- `install-paseo.sh` writes `daemon.relay.enabled false` only when `config.json` has no value, before the
  daemon can start with it; `agentbox up` checks again right before it (re)starts the daemon. A value of
  the owner, on or off, is kept through restarts, `agentbox up` and updates. A `config.json` that can't be
  read stops the install without writing anything.

## Consequences

- With the relay on, the box keeps an outbound connection to relay.paseo.sh, a service we don't run. Its
  operator sees when and how much the box talks, not what.
- Devices paired over the relay are not in agentbox's device list and are not removed by its revoke. Agentbox
  has no switch for one of them: turning the relay off cuts off all of them. Agentbox UI has to say
  so next to the switch, and treat the pairing link like a password: show it only to the owner, never log
  it.
- 0009 stays the rule for everything else: Agentbox UI, Agentbox Setup and the browser stream are reached
  only through the iroh gateway.
- A later Paseo version may change the default or the pairing (expiry, per-device revoke); check this
  ADR when Paseo is upgraded.
