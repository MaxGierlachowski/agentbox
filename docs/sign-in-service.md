# Sign in from anywhere when your box has no way in

In the apps you sign in with mail address, password and a server. For a box of your own the server is a domain that
leads to the box. If your proxy or tunnel reaches the box, you do not need this page: enter the domain in the settings
under Team, "Signing in from anywhere", and follow the short guide there.

If nothing from outside reaches the box, but you have another server with a public address, run this small service
there. It passes signing in on to your box and nothing else. Once a device is signed in it no longer needs the service.

## What you need

- A server with a public address and Docker. The smallest one is enough, it can be the one of your own relay.
- A domain that points to it, for example `box.example.com`.
- Ports 80 and 443, or a proxy that already uses them (see below).

## Set it up

1. In the app open the settings, Team, "Signing in from anywhere". Under "Key for the sign in service" press "Create".
   You see the key only once.
2. On the server make a folder and get the compose file:

   ```sh
   mkdir agentbox-signin && cd agentbox-signin
   curl -fsSLO https://raw.githubusercontent.com/MaxGierlachowski/agentbox/main/apps/signin/compose.yml
   ```

3. Put a file `.env` next to it:

   ```sh
   DOMAIN=box.example.com
   # "ID of the box" and "Key" from the app
   BOX_ID=
   BOX_KEY=
   # Only if your box uses its own relay: its address and access key
   RELAY_URL=
   RELAY_TOKEN=
   ```

4. Start it and look whether it found your box:

   ```sh
   chmod 600 .env
   docker compose up -d
   docker compose logs signin      # connected to the box "Home"
   ```

5. Enter the same domain in the app under "Your domain" and press "Save and check". Invitations then name it, too.

Now sign in on a new device: tap the server below the form, enter `box.example.com`, then your mail address and
password.

## With a proxy you already have

Remove the service `caddy` and the `volumes` at the end from `compose.yml`, and give `signin` a port only this server
reaches:

```yaml
    ports: ["127.0.0.1:8793:8793"]
```

Then send the domain there. The proxy needs a valid certificate, has to pass on the `Host` header and add the address
of the visitor to `X-Forwarded-For`.

Caddy does both by itself:

```
box.example.com {
	reverse_proxy 127.0.0.1:8793
}
```

nginx, in the `server` block of the domain:

```nginx
location / {
	proxy_pass http://127.0.0.1:8793;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

## When it does not work

| You see | What to do |
|---|---|
| `The settings are not complete` in the log | The lines below it name the setting in `.env` |
| `The box does not answer` in the log, or "Your box is not reachable" in the app | Is the box running? With a relay of its own, are `RELAY_URL` and `RELAY_TOKEN` right? Otherwise create a new key: only the latest one works |
| The app says something else answers there | The domain leads to another service on the server |
| "Too many tries" | 30 wrong passwords from one address in 15 minutes, 10 for one person or 60 in total in an hour. Devices that are signed in go on |

After a change in `.env` run `docker compose up -d` again.

## Who sees what

The password passes through your server while you sign in. The service neither stores nor logs it, but whoever
controls the server could read it, or let in a device. With the key alone nobody gets in: it opens only the two ways
to sign in. If the server is lost, press "Remove" next to the key in the app.
