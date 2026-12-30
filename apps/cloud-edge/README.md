# @workspace/cloud-edge

Opens hosted boxes in the browser: `https://<name>.<BOX_DOMAIN>` goes over iroh to the box, which has
no open port (ADR 0016). Its own service because Workers cannot speak iroh (ADR 0018).

```
panel "Open" ──► Worker signs a ticket ──► browser ──HTTPS──► cloud-edge ══ iroh ══► box
```

1. The Worker answers `openUrl` with `/.edge/open?ticket=…`: signed with its claim key, valid 60 s,
   once, for this one host. The edge swaps it for its own cookie (`__Host-`, 12 h).
2. Every request to the box carries `X-Agentbox-Edge-Identity`, signed for 60 s with the box id and
   the user id. The box accepts the edge only with it, and only for its owner.
3. A new box has to know the edge: while provisioning, the Worker asks
   `https://<BOX_DOMAIN>/boxes/<box id>/identity` for the iroh endpoint id and writes it, with its
   `EDGE_PUBLIC_KEY`, into the box's cloud-init. The box reports back that it trusts the edge
   (`edge_trusted`); until then the panel does not offer "Open".

Boxes are sibling subdomains, so a cookie alone never counts: writes and WebSockets need the box's own
`Origin`, reads must not come from another site, and cookies set by a box stay on its host.

## Setup

Environment (`src/config.ts`): `APP_URL`, `BOX_DOMAIN`, `CONTROL_PLANE_PUBLIC_KEY` (the `x` of the
Worker's `CLAIM_SIGNING_KEY`) and `EDGE_SECRET` (`openssl rand -hex 32`). All keys derive from
`EDGE_SECRET`, so there is nothing to store. It can open every box: keep it only in this service.
A new `EDGE_SECRET` locks the edge out of the boxes that exist.

`BOX_DOMAIN` and `*.BOX_DOMAIN` need DNS and a certificate, with a proxy that passes `Host` and
WebSockets on to port 8791. Then set the `EDGE_PUBLIC_KEY` it prints at the start as a var of the
Worker. Boxes built before that, or with an Agentbox release from before the edge, stay closed.

`compose.yml` does all of this behind Dokploy's Traefik: it makes `EDGE_SECRET` itself and gets one
certificate per box with Caddy, so it needs no DNS token. Let's Encrypt allows 50 new certificates a
week per registered domain: use a wildcard certificate once there are more boxes than that.

The apps sign in at the host of a box, without a session (ADR 0026, `src/device.ts`): `POST /.edge/device` takes a
ticket for one device from the Worker and adds it on the box, `GET /.well-known/agentbox` and `POST /api/signin` go
through to the box for people only it knows. A box from before that is answered with 409 `update`.

Run one instance: used tickets are remembered in memory, and two edges with the same keys would fight
over the relay.

```sh
bun run --cwd apps/cloud-edge test
docker build -f apps/cloud-edge/Dockerfile .   # from the repo root
```
