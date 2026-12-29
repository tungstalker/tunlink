#!/usr/bin/env python3
"""Persistent SQLite WAL JSON-lines worker for TunLink Remote Credentials Vault.

Stores ONLY AES-256-GCM encrypted credential blobs (never plaintext passwords).
Uses Python standard library only (sqlite3, json, sys, os, datetime).
"""

import datetime
import json
import os
import sqlite3
import sys


def utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def init_db(db_path: str) -> sqlite3.Connection:
    parent = os.path.dirname(os.path.abspath(db_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=5.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS remote_credentials_vault (
          node_id TEXT PRIMARY KEY,
          node_name TEXT DEFAULT '',
          platform TEXT DEFAULT '',
          session_type TEXT DEFAULT '',
          encrypted_payload TEXT NOT NULL,
          key_version INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL,
          rotated_at TEXT DEFAULT ''
        );
        """
    )
    try:
        os.chmod(db_path, 0o600)
    except OSError:
        pass
    return conn


def handle_op(conn: sqlite3.Connection, op: str, params: dict):
    if op == "ping":
        return {"ok": True, "sqliteVersion": sqlite3.sqlite_version}

    if op == "upsert":
        node_id = str(params.get("node_id") or "").strip()
        encrypted_payload = str(params.get("encrypted_payload") or "").strip()
        if not node_id:
            raise ValueError("Missing node_id")
        if not encrypted_payload.startswith("enc:v1:"):
            raise ValueError("Refusing to store non-encrypted payload in remote credentials vault")
        node_name = str(params.get("node_name") or "").strip()[:120]
        platform = str(params.get("platform") or "").strip()[:32]
        session_type = str(params.get("session_type") or "").strip()[:32]
        key_version = int(params.get("key_version") or 1)
        now = utc_now_iso()
        rotated_at = str(params.get("rotated_at") or "").strip()
        conn.execute(
            """
            INSERT INTO remote_credentials_vault
              (node_id, node_name, platform, session_type, encrypted_payload, key_version, updated_at, rotated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(node_id) DO UPDATE SET
              node_name = CASE WHEN excluded.node_name != '' THEN excluded.node_name ELSE remote_credentials_vault.node_name END,
              platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE remote_credentials_vault.platform END,
              session_type = CASE WHEN excluded.session_type != '' THEN excluded.session_type ELSE remote_credentials_vault.session_type END,
              encrypted_payload = excluded.encrypted_payload,
              key_version = excluded.key_version,
              updated_at = excluded.updated_at,
              rotated_at = CASE WHEN excluded.rotated_at != '' THEN excluded.rotated_at ELSE remote_credentials_vault.rotated_at END;
            """,
            (node_id, node_name, platform, session_type, encrypted_payload, key_version, now, rotated_at),
        )
        return {"ok": True, "node_id": node_id, "updated_at": now, "rotated_at": rotated_at}

    if op == "get":
        node_id = str(params.get("node_id") or "").strip()
        if not node_id:
            return None
        row = conn.execute(
            """
            SELECT node_id, node_name, platform, session_type, encrypted_payload, key_version, updated_at, rotated_at
            FROM remote_credentials_vault
            WHERE node_id = ?
            """,
            (node_id,),
        ).fetchone()
        if row is None:
            return None
        return dict(row)

    if op == "delete":
        node_id = str(params.get("node_id") or "").strip()
        if not node_id:
            return {"ok": True, "deleted": False}
        cur = conn.execute("DELETE FROM remote_credentials_vault WHERE node_id = ?", (node_id,))
        return {"ok": True, "deleted": cur.rowcount > 0}

    if op == "list_meta":
        rows = conn.execute(
            """
            SELECT node_id, node_name, platform, session_type, key_version, updated_at, rotated_at
            FROM remote_credentials_vault
            ORDER BY updated_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]

    raise ValueError(f"Unknown vault op: {op}")


def main():
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: remote-vault-sqlite-worker.py <db_path>\n")
        sys.exit(2)
    db_path = sys.argv[1]
    conn = init_db(db_path)
    try:
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            req_id = None
            try:
                req = json.loads(raw)
                req_id = req.get("id")
                op = str(req.get("op") or "").strip()
                params = req.get("params") or {}
                result = handle_op(conn, op, params)
                sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": result}) + "\n")
                sys.stdout.flush()
            except Exception as exc:
                sys.stdout.write(json.dumps({"id": req_id, "ok": False, "error": str(exc)}) + "\n")
                sys.stdout.flush()
    finally:
        try:
            conn.close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
