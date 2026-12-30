# Your own relay

Your devices reach your box from anywhere without an open port. A relay introduces them to each other and
carries the traffic where no direct way is found. It only passes on encrypted data. By default a box uses the
public relays, and that is fine for most people. A relay of your own is worth it when you want to depend on
nobody else, or when the public ones are slow where you are.

## What you need

- A server with a public address and Docker. The smallest one is enough.
- A name that points to it, for example `relay.example.com` (an A record, no proxy such as Cloudflare in front).
- Open ports: TCP 80 and 443, UDP 7842. The UDP port helps devices to find a direct way.

## Set it up

Put these two files into a folder on the server. Replace the name and the email address, and make up an access
key, for example with `openssl rand -hex 24`. Without the key anybody could use your relay.

`relay.toml`

```toml
http_bind_addr = "0.0.0.0:80"
enable_quic_addr_discovery = true

[tls]
https_bind_addr = "0.0.0.0:443"
quic_bind_addr = "0.0.0.0:7842"
hostname = "relay.example.com"
contact = "you@example.com"
cert_mode = "LetsEncrypt"
cert_dir = "/certs"

[access]
shared_token = ["PUT-YOUR-ACCESS-KEY-HERE"]
```

`compose.yml`

```yaml
services:
  relay:
    image: n0computer/iroh-relay:v1.5.0
    restart: unless-stopped
    command: ["--config-path", "/relay.toml"]
    ports: ["80:80", "443:443", "7842:7842/udp"]
    volumes: ["./relay.toml:/relay.toml:ro", "certs:/certs"]
volumes:
  certs:
```

Start it with `docker compose up -d`. After a minute `https://relay.example.com/ping` answers without a
certificate warning.

## Tell your box

In the app under Settings, "Signing in from anywhere" (without a team: Connection): enter the address and the access key. The box tries the relay first and
only saves one that works. "Use the public one" brings you back at any time.

Or right at the installation:

```sh
curl -fsSL <release>/install.sh | sudo AGENTBOX_UP=1 AGENTBOX_RELAY_URL=https://relay.example.com \
  AGENTBOX_RELAY_TOKEN=... sh
```

The device you save it with gets the access key by itself. Pair your other devices once more afterwards: a relay
with a key does not let them in before they know it. Back to the public relays nothing has to be paired again.

## When it is down

After about two and a half minutes without your relay the box uses the public ones, and it goes back once
yours answers again. The settings show it.
