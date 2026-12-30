# @workspace/cloud-relay

The relay all Cloud boxes and their devices use: it introduces them to each other and carries the
(end to end encrypted) traffic where no direct way is found. Self hosted boxes use the public relays
unless their owner enters an own one.

```
box, device, edge ──► relay (iroh-relay) ──► gate ──► Worker: does this endpoint belong to a box?
```

It is not an open relay. `iroh-relay` asks `gate` for every endpoint that connects, and `gate` asks the
control planes (`GET /api/relay/access?endpoint=<id>`). Boxes report their devices with every callback;
while somebody pairs a new device with some box, unknown endpoints get in, too. If a control plane does
not answer, `gate` lets in who was known within the last 30 days.

If the relay is down, the boxes switch to the public relays by themselves and come back later.

## Setup

`compose.yml` runs behind Dokploy's Traefik (path `apps/cloud-relay/compose.yml`). Environment:

- `RELAY_HOST`: needs an A record to the server and no proxy in front.
- `ACME_CONTACT`: an email address for Let's Encrypt.
- `CONTROL_PLANES`: origins of the Workers, comma separated.

UDP port 7842 of the server must be open: devices learn their public address there, without it fewer
connections become direct. Then set `RELAY_URL` (`https://<RELAY_HOST>`) as a var of the Worker.

The relay's version follows the iroh version of the gateway on the boxes (`packages/providers`).

## Check

```sh
curl -fsS https://<RELAY_HOST>/healthz                       # the relay and its certificate
curl -s "https://<worker>/api/relay/access?endpoint=<id>"    # 200 for a box or its device, else 403
```
