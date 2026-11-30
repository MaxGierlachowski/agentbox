#!/usr/bin/env python3
"""Waits (up to 10 minutes) until Hermes has created state.db with its schema (first start)."""
import sqlite3, sys, time

path = sys.argv[1] if len(sys.argv) > 1 else "/home/agentbox/.hermes/state.db"
for _ in range(120):
    try:
        c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        if c.execute("SELECT count(*) FROM sqlite_master WHERE name IN ('sessions', 'messages')").fetchone()[0] == 2:
            print("state.db ready")
            sys.exit(0)
    except sqlite3.Error:
        pass
    time.sleep(5)
sys.exit("state.db did not appear")
