# @workspace/signin

For self-hosters whose box cannot be reached from outside but who have another server: it answers the two ways to
sign in at their domain and passes them on to the box over iroh (ADR 0026). How to set it up:
[docs/sign-in-service.md](../../docs/sign-in-service.md).

```
app ──HTTPS──► proxy ──► signin ══ iroh, with BOX_KEY ══► box
```

- `BOX_KEY` comes from `signin/makeKey`. The box opens `SERVICE_KEY_PATHS` for it and nothing else.
- Only the body of a request goes on, no header. `/` leads to the web app with this server filled in, the rest is 404.
- 30 wrong passwords per address in 15 minutes, the last `X-Forwarded-For` counts. The box has its own limits.
- It stores nothing and never logs a request. A 401 or 403 never gets out: the apps would sign the device out.

The image has the version of `package.json`, and `compose.yml` names the same one. Raise both with a change: the next
release tag publishes it (`.github/workflows/signin.yml`), a version that is out stays as it is.

```sh
bun run --cwd apps/signin test
docker build -f apps/signin/Dockerfile .   # from the repo root
```
