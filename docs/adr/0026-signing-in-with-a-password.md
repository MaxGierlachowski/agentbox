# 0026 – Signing in with an address and a password

- Status: accepted
- Date: 2026-12-30

## Context

The apps opened with a QR code. Whoever had a new phone needed a paired device next to them, and a paired device
said nothing about who used it. People expect a mail address and a password.

## Decision

- **The apps open with address, password and a server.** The server is Agentbox Cloud unless somebody enters their
  own. Both answer the same two routes: `GET /.well-known/agentbox` and `POST /api/signin`.
- **iroh stays the way of the data**, and nobody sees it. The device sends its lasting iroh id along with the
  password. Only when the password is right does the box put this one id into the list of the gateway. No
  pairing window opens, the gateway never lets an unknown id in.
- **Agentbox Cloud** checks the account and answers with the boxes and a ticket for each: five minutes, once, for one
  box and this iroh id only. The app gives it to the edge at the host of the box, which adds the device as that person
  (`devices/add`). Accounts with a second factor or a passkey sign in in the browser and enter a code there.
- **A self-hosted box** answers below a domain of its owner, who leads it to the box with a proxy or tunnel. Below
  it there are the two routes and the way to the web app, the rest is 404. Closed until a domain is entered. Where
  the box itself cannot be reached, a small service on another server passes the two routes on with a key of its own.
- **Every device belongs to a person.** An iroh id is no secret, so it is never taken from somebody else (409
  `other_person`). Only the device itself changes its person, over its own connection. Devices from before stay
  signed in as the owner and are asked once.
- **The two kinds of keys open different doors**: that of an invitation `/api/join/*`, that of the service the two
  routes to sign in.
- The two routes are open for every origin and never use a cookie. No refusal is a 401 or 403.
- This replaces the personal sign-in link that ADR 0025 had. It was never released.

## Consequences

- Whoever runs the sign in sees the password while it is checked and could let devices in: we for the Cloud, for a
  self-hosted box its owner and whoever runs the proxy or tunnel in front of it.
- The box sees only the address of the proxy, so it counts wrong passwords per name entered and for the box, not per address.
- A box without a domain needs a QR code or an invitation outside its own network, because phones refuse its own
  certificate.
- Box and cloud code share nothing, so the shapes exist twice (`signin.ts` in both contracts). A test in e2e
  compares them.
