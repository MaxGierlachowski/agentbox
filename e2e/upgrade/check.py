#!/usr/bin/env python3
"""Checks a box after `agentbox up` against the manifest fixture-home.py printed: nothing of the
user's Hermes home was overwritten and Hermes UI kept using its data. Runs on the box as root:

  python3 check.py snapshot /tmp/before.json            right before the upgrade
  python3 check.py /tmp/manifest.json [/tmp/before.json] after it

The snapshot holds the checksum of every SOUL, profile, cron and Hermes UI file at that moment
(Hermes itself may rewrite jobs.json before; agentbox must not change anything afterwards).

Exits non-zero on the first failure.
"""
import hashlib, json, os, sqlite3, sys, urllib.request

HOME = "/home/agentbox/.hermes"
UI = "/var/lib/agentbox/hermes-ui"


def tracked():
    """SOUL.md files, profiles/**, cron/jobs.json files, Hermes UI media: path → sha256."""
    out = {}
    for root, dirs, files in os.walk(HOME):
        dirs[:] = [d for d in dirs if d not in ("tools", "installs", "cache", "logs", "skills", "plugins", "sessions", "state")]
        for f in files:
            pth = os.path.join(root, f)
            if f == "SOUL.md" or "/profiles/" in pth and f in ("config.yaml", "SOUL.md") or (f == "jobs.json" and root.endswith("/cron")):
                out[pth] = hashlib.sha256(open(pth, "rb").read()).hexdigest()
    for root, _, files in os.walk(f"{UI}/media"):
        for f in files:
            pth = os.path.join(root, f)
            out[pth] = hashlib.sha256(open(pth, "rb").read()).hexdigest()
    board = json.load(open(f"{UI}/board.json"))
    out["board.overrides"] = hashlib.sha256(json.dumps(board.get("overrides", {}), sort_keys=True).encode()).hexdigest()
    return out


if sys.argv[1] == "snapshot":
    json.dump(tracked(), open(sys.argv[2], "w"))
    print(f"snapshot of {len(tracked())} files")
    sys.exit(0)

m = json.load(open(sys.argv[1]))
fails = []
ok = lambda msg: print(f"  ✔ {msg}")
def fail(msg):
    print(f"  ✖ {msg}")
    fails.append(msg)

# 1. Files that must be byte-identical: SOUL.md, profile SOULs and configs, media.
for path, digest in m["files"].items():
    if not os.path.exists(path):
        fail(f"missing: {path}")
    elif hashlib.sha256(open(path, "rb").read()).hexdigest() != digest:
        fail(f"changed: {path}")
if not fails:
    ok(f"{len(m['files'])} fixture files unchanged since they were written (SOUL.md, profile SOULs and configs, media)")
if len(sys.argv) > 2:
    before, now_ = json.load(open(sys.argv[2])), tracked()
    diff = sorted(k for k in before if before[k] != now_.get(k))
    fail(f"changed by the upgrade: {diff}") if diff else ok(f"{len(before)} files byte-identical to the snapshot before the upgrade (SOUL, profiles, cron, board overrides, media)")
for extra in ("SOUL.md.hermes-default", "SOUL.md.before-agentbox"):
    if os.path.exists(f"{HOME}/{extra}"):
        fail(f"{extra} exists: the root SOUL was taken over")

# 2. Cron jobs: every job still there with its prompt (Hermes may normalise the file itself).
jobs = {}
for root, _, files in os.walk(HOME):
    if "jobs.json" in files and root.endswith("/cron"):
        for j in json.load(open(os.path.join(root, "jobs.json"))).get("jobs", []):
            jobs[j.get("id")] = j.get("prompt")
missing = [k for k, v in m["jobs"].items() if jobs.get(k) != v]
fail(f"{len(missing)} cron jobs lost or changed") if missing else ok(f"{len(m['jobs'])} cron jobs kept")

# 3. state.db: still large, every chat and run still there.
db = sqlite3.connect(f"file:{HOME}/state.db?mode=ro", uri=True)
chats = db.execute("SELECT count(*) FROM sessions WHERE id LIKE 'chat\\_%' ESCAPE '\\'").fetchone()[0]
runs = db.execute("SELECT count(*) FROM sessions WHERE source IN ('cron','webhook') AND (id LIKE 'cron\\_%' ESCAPE '\\' OR id LIKE 'webhook\\_%' ESCAPE '\\')").fetchone()[0]
size = os.path.getsize(f"{HOME}/state.db")
if chats == m["chats"] and runs == m["runs"] and size >= m["state_db_bytes"] * 0.9:
    ok(f"state.db kept: {chats} chats, {runs} runs, {size / 1e9:.2f} GB")
else:
    fail(f"state.db: {chats}/{m['chats']} chats, {runs}/{m['runs']} runs, {size} bytes")

# 4. Hermes UI: same data dir, the board and inbox from before, served through the box's Caddy setup.
env = dict(l.strip().split("=", 1) for l in open("/etc/agentbox/env/hermes-ui.env") if "=" in l)
headers = {"X-Agentbox-User": "e2e", "X-Agentbox-Proxy-Secret": env["HERMES_UI_PROXY_SECRET"]}
def api(path, timeout=60, **kw):
    req = urllib.request.Request(f"http://127.0.0.1:8787{path}", headers={**headers, **kw.get("headers", {})}, data=kw.get("data"), method=kw.get("method", "GET"))
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, json.loads(r.read() or b"{}")
try:
    st, page = api("/hermes/api/sessions?limit=200")
    ids = [c["id"] for c in page["sessions"]]
    chat_cards = [i for i in ids if i.startswith("chat_")]
    if st == 200 and len(chat_cards) >= 190 and not any(i.startswith(("cron_", "webhook_")) for i in ids):
        ok(f"/hermes/api/sessions: {len(chat_cards)} chat cards on the first page, no cron/webhook runs (#31, hermes-ui #32)")
    else:
        fail(f"/hermes/api/sessions: {st}, {len(chat_cards)} chat cards of {len(ids)}")
    by_id = {c["id"]: c for c in page["sessions"]}
    moved = {k: by_id.get(k, {}).get("column") for k in m["moved"]}
    # Done cards are paged at their position; the newest moved card must be on page 1.
    newest = m["chat_ids"][-1]
    ok("hand-moved card kept its column") if moved.get(newest) == m["moved"][newest] else fail(f"moved card: {moved}")
    if any(c["id"] == "draft:fixture" for c in page["sessions"]):
        ok("board draft from before the upgrade is there")
    else:
        fail("board draft missing")
    st, inbox = api("/hermes/api/inbox")
    ok("inbox history kept") if "Fixture inbox entry" in json.dumps(inbox) else fail("inbox entry missing")
except Exception as e:  # noqa: BLE001
    fail(f"Hermes UI API: {e}")

# 5. Scripts on the box: notify with the token from $HERMES_HOME/.env, on loopback.
henv = dict(l.strip().split("=", 1) for l in open(f"{HOME}/.env") if "=" in l and not l.startswith("#"))
tok = henv.get("HERMES_UI_NOTIFY_TOKEN", "").strip('"')
try:
    req = urllib.request.Request(henv.get("HERMES_UI_NOTIFY_URL", "http://127.0.0.1:8787/api/notify").strip('"'),
                                 data=json.dumps({"title": "Upgrade check", "text": "notify from a box script"}).encode(),
                                 headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=20) as r:
        ok("notify from a script on the box (token from $HERMES_HOME/.env)") if r.status == 201 else fail(f"notify {r.status}")
except Exception as e:  # noqa: BLE001
    fail(f"notify: {e}")

# 6. Ownership moved to the agent user (ADR 0018): its home and Hermes UI data, nothing left behind.
import pwd
agent = pwd.getpwnam("agentbox-agent").pw_uid
stray = [p for top in ("/home/agentbox", UI) for root, dirs, files in os.walk(top)
         for p in [root, *(os.path.join(root, f) for f in files)] if os.lstat(p).st_uid != agent]
fail(f"{len(stray)} paths not owned by agentbox-agent, e.g. {stray[:3]}") if stray else ok("agent home and Hermes UI data owned by agentbox-agent")
ok("agentbox's home moved to /var/lib/agentbox") if pwd.getpwnam("agentbox").pw_dir == "/var/lib/agentbox" else fail("agentbox home not moved")

print("\nUPGRADE CHECK " + ("FAILED" if fails else "PASSED"))
sys.exit(1 if fails else 0)
