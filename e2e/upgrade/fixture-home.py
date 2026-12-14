#!/usr/bin/env python3
"""Turns a box's Hermes home into a large, "foreign" one, like a Hermes setup a user brought along:
own SOUL.md, several profiles with their own SOUL and cron jobs, many cron jobs in the root, a big
state.db (chats plus thousands of cron/webhook runs, newer than the chats) and Agentbox UI data
(board.json, inbox.json, automations.json, media/). Everything is generic sample content.

Run as the service user while Hermes and Agentbox UI are stopped:
  sudo -u agentbox python3 fixture-home.py --home /home/agentbox/.hermes \
      --ui-data /var/lib/agentbox/hermes-ui --chats 400 --runs 200000 --pad-kb 2

Prints a JSON manifest (checksums, counts) to stdout; check.py compares a box against it.
"""
import argparse, hashlib, json, os, random, sqlite3, string, time, uuid

p = argparse.ArgumentParser()
p.add_argument("--home", required=True)
p.add_argument("--ui-data", required=True)
p.add_argument("--chats", type=int, default=400)
p.add_argument("--runs", type=int, default=200000, help="cron + webhook sessions, all newer than the chats")
p.add_argument("--pad-kb", type=float, default=2.0, help="size of each run's reply (KB), to grow state.db")
p.add_argument("--profiles", type=int, default=6)
p.add_argument("--jobs", type=int, default=40)
a = p.parse_args()

rnd = random.Random(42)
now = time.time()
sha = lambda b: hashlib.sha256(b).hexdigest()
manifest = {"files": {}, "jobs": {}, "profiles": [], "chats": a.chats, "runs": a.runs}


def write(path, text, mode=0o644, track=True):
    """track: the file must stay byte-identical (Agentbox UI rewrites its own data files, those are
    checked by content instead)."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(path, mode)
    if track:
        manifest["files"][path] = sha(text.encode())


# 1. SOUL: clearly the user's own (not Hermes' stock text, no agentbox marker).
write(f"{a.home}/SOUL.md", "# Persona\n\nYou are my long-time assistant. Answer in German, keep it short,\n"
      "and always end with the next concrete step.\n\n## Projects\n- sample-shop (web)\n- sample-api (backend)\n")

# 2. Cron jobs (root and per profile), all paused so they never run during the test.
def jobs(n, prefix):
    out = []
    for i in range(n):
        jid = uuid.UUID(int=rnd.getrandbits(128)).hex[:12]
        out.append({"id": jid, "name": f"{prefix} job {i}", "prompt": f"Check the {prefix} queue #{i} and report changes.",
                    "schedule": "every 60m", "enabled": False, "paused": True, "deliver": "local",
                    "created_at": "2026-11-01T08:00:00+00:00"})
        manifest["jobs"][jid] = out[-1]["prompt"]
    return out

# Hermes normalises jobs.json itself on start, so jobs are checked by id and prompt (check.py).
write(f"{a.home}/cron/jobs.json", json.dumps({"jobs": jobs(a.jobs, "root"), "updated_at": "2026-11-28T08:00:00+00:00"}, indent=2), 0o600, track=False)
for i in range(a.profiles):
    name = ["research", "writer", "ops", "reviewer", "planner", "support", "data", "infra"][i % 8] + (str(i) if i >= 8 else "")
    manifest["profiles"].append(name)
    base = f"{a.home}/profiles/{name}"
    write(f"{base}/SOUL.md", f"# {name}\nYou are the {name} specialist. Own words, written by the user.\n")
    write(f"{base}/config.yaml", f"model:\n  default: sample-model\nagent:\n  name: {name}\n", 0o600)
    write(f"{base}/cron/jobs.json", json.dumps({"jobs": jobs(5, name)}, indent=2), 0o600, track=False)

# 3. state.db: insert into Hermes' own schema (the box already created it).
db = sqlite3.connect(f"{a.home}/state.db")
db.execute("PRAGMA journal_mode=WAL")
db.execute("PRAGMA synchronous=OFF")
cols = {r[1] for r in db.execute("PRAGMA table_info(sessions)")}
assert {"id", "source", "started_at", "title"} <= cols, "not a Hermes state.db"
add_s = "INSERT INTO sessions (id, source, title, started_at, ended_at, last_activity_at, message_count) VALUES (?,?,?,?,?,?,?)"
add_m = "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)"
words = "".join(rnd.choice(string.ascii_lowercase + "     ") for _ in range(4096))
pad = (words * (int(a.pad_kb * 1024) // len(words) + 1))[: int(a.pad_kb * 1024)]
chat_ids = []
db.execute("BEGIN")
for i in range(a.chats):  # chats: 30 to 5 days ago
    at = now - 30 * 86400 + i * (25 * 86400 / max(a.chats, 1))
    sid = f"chat_{i:05d}"
    chat_ids.append(sid)
    db.execute(add_s, (sid, rnd.choice(["cli", "telegram", "desktop"]), f"Sample chat {i}", at, None, at + 300, 2))
    db.execute(add_m, (sid, "user", f"Sample question {i}: summarise the open tickets of sample-shop.", at))
    db.execute(add_m, (sid, "assistant", f"Sample answer {i}.", at + 300))
for i in range(a.runs):  # runs: the last 4 days, all newer than every chat
    at = now - 4 * 86400 + i * (4 * 86400 / max(a.runs, 1))
    src = "cron" if i % 4 else "webhook"
    sid = f"{src}_{i:07d}"
    db.execute(add_s, (sid, src, f"{src} run {i}", at, at + 20, at + 20, 2))
    db.execute(add_m, (sid, "user", "scheduled task", at))
    db.execute(add_m, (sid, "assistant", pad, at + 20))
    if i % 20000 == 0:
        db.execute("COMMIT"); db.execute("BEGIN")
db.execute("COMMIT")
db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
manifest["chat_ids"] = chat_ids
manifest["moved"] = {chat_ids[-1]: "doing", chat_ids[0]: "done"}
manifest["state_db_bytes"] = os.path.getsize(f"{a.home}/state.db")
db.close()

# 4. Agentbox UI data: a hand-moved card, a draft, inbox history, automation state, a media file.
ui = a.ui_data
# A hand-moved card keeps its column until the chat gets new messages (msgId = its last message id).
last_msg = lambda sid: sqlite3.connect(f"{a.home}/state.db").execute("SELECT max(id) FROM messages WHERE session_id = ?", (sid,)).fetchone()[0]
board = {"overrides": {chat_ids[-1]: {"column": "doing", "msgId": last_msg(chat_ids[-1])}, chat_ids[0]: {"column": "done", "msgId": last_msg(chat_ids[0])}},
         "created": {}, "drafts": {"draft:fixture": {"id": "draft:fixture", "title": "Fixture draft", "text": "Kept across the upgrade",
                                                     "test": False, "createdAt": now, "images": [], "audio": None}}}
write(f"{ui}/board.json", json.dumps(board), 0o600, track=False)
inbox = {"items": [{"id": "fixture-1", "kind": "notify", "group": "Backups", "level": "info", "title": "Fixture inbox entry",
                    "text": "From before the upgrade", "status": "ok", "at": now - 3600, "read": False, "source": "notify"}]}
write(f"{ui}/inbox.json", json.dumps(inbox), 0o600, track=False)
write(f"{ui}/automations.json", json.dumps({"cron": now - 60, "webhook": now - 60, "started": now - 86400, "recent": {}}), 0o600, track=False)
os.makedirs(f"{ui}/media/draft_fixture", exist_ok=True)
png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")
with open(f"{ui}/media/draft_fixture/pixel.png", "wb") as f:
    f.write(png)
manifest["files"][f"{ui}/media/draft_fixture/pixel.png"] = sha(png)

print(json.dumps(manifest))
