#!/usr/bin/env python3
"""Persistent SQLite + FTS5 JSON-lines worker for TunLink Centralized Shared Memory.

Uses Python standard library only (sqlite3, json, unicodedata, re, uuid, datetime).
Keeps a single WAL-mode connection open on SSD so queries stay sub-millisecond
without spawning a process per call.
"""

import datetime
import json
import os
import re
import sqlite3
import sys
import unicodedata
import uuid

VALID_CONFIDENCE = {"verified", "inferred", "draft"}


def utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def fold_vi(text: str) -> str:
    """Fold Vietnamese diacritics (including đ/Đ -> d) for accent-insensitive FTS5 matching."""
    raw = str(text or "")
    if not raw:
        return ""
    raw = raw.replace("đ", "d").replace("Đ", "D")
    nfd = unicodedata.normalize("NFD", raw)
    stripped = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return stripped.lower()


def build_content_fold(namespace: str, key: str, title: str, content: str, tags_list) -> str:
    tags_text = " ".join(str(t) for t in (tags_list or []))
    combined = f"{title} {content} {tags_text} {key} {namespace}"
    return fold_vi(combined)


def extract_fts_tokens(query: str):
    folded = fold_vi(query)
    # Extract alphanumeric word tokens >= 1 char (preserve underscores inside identifiers)
    tokens = re.findall(r"[a-z0-9_]+", folded)
    # Deduplicate while preserving order, cap at 16 terms
    seen = set()
    out = []
    for tok in tokens:
        if tok and tok not in seen:
            seen.add(tok)
            out.append(tok)
        if len(out) >= 16:
            break
    return out


def quote_fts_token(tok: str) -> str:
    escaped = str(tok).replace('"', '""')
    return f'"{escaped}"'


def row_to_dict(row, score=None):
    if row is None:
        return None
    tags_raw = row["tags"] or "[]"
    try:
        tags = json.loads(tags_raw)
        if not isinstance(tags, list):
            tags = []
    except Exception:
        tags = []
    out = {
        "id": row["id"],
        "namespace": row["namespace"],
        "key": row["key"],
        "title": row["title"],
        "content": row["content"],
        "tags": tags,
        "source_node": row["source_node"] or "",
        "source_agent": row["source_agent"] or "",
        "confidence": row["confidence"] or "verified",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if score is not None:
        out["score"] = score
    return out


def init_db(db_path: str) -> sqlite3.Connection:
    parent = os.path.dirname(os.path.abspath(db_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=5.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA foreign_keys=ON;")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS memories (
            id TEXT PRIMARY KEY,
            namespace TEXT NOT NULL,
            key TEXT NOT NULL,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            content_fold TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT '[]',
            source_node TEXT NOT NULL DEFAULT '',
            source_agent TEXT NOT NULL DEFAULT '',
            confidence TEXT NOT NULL DEFAULT 'verified'
                CHECK(confidence IN ('verified', 'inferred', 'draft')),
            embedding BLOB NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_ns_key ON memories(namespace, key);"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_memories_namespace ON memories(namespace);"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_memories_confidence ON memories(confidence);"
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
            namespace,
            key,
            title,
            content,
            tags,
            content_fold,
            content='memories',
            content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 2'
        );
        """
    )
    conn.execute(
        """
        CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts(rowid, namespace, key, title, content, tags, content_fold)
            VALUES (new.rowid, new.namespace, new.key, new.title, new.content, new.tags, new.content_fold);
        END;
        """
    )
    conn.execute(
        """
        CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts, rowid, namespace, key, title, content, tags, content_fold)
            VALUES ('delete', old.rowid, old.namespace, old.key, old.title, old.content, old.tags, old.content_fold);
        END;
        """
    )
    conn.execute(
        """
        CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts, rowid, namespace, key, title, content, tags, content_fold)
            VALUES ('delete', old.rowid, old.namespace, old.key, old.title, old.content, old.tags, old.content_fold);
            INSERT INTO memories_fts(rowid, namespace, key, title, content, tags, content_fold)
            VALUES (new.rowid, new.namespace, new.key, new.title, new.content, new.tags, new.content_fold);
        END;
        """
    )
    return conn


def normalize_tags(raw_tags):
    if isinstance(raw_tags, list):
        items = raw_tags
    elif isinstance(raw_tags, str):
        try:
            parsed = json.loads(raw_tags)
            items = parsed if isinstance(parsed, list) else [t.strip() for t in raw_tags.split(",")]
        except Exception:
            items = [t.strip() for t in raw_tags.split(",")]
    else:
        items = []
    out = []
    seen = set()
    for t in items:
        s = str(t or "").strip()[:48]
        if s and s.lower() not in seen:
            seen.add(s.lower())
            out.append(s)
        if len(out) >= 24:
            break
    return out


def op_upsert(conn: sqlite3.Connection, params: dict):
    namespace = str(params.get("namespace") or "").strip()
    key = str(params.get("key") or "").strip()
    title = str(params.get("title") or key).strip()
    content = str(params.get("content") or "").strip()
    if not namespace or not key or not content:
        raise ValueError("namespace, key, and content are required.")

    tags_list = normalize_tags(params.get("tags"))
    tags_json = json.dumps(tags_list, ensure_ascii=False)
    source_node = str(params.get("source_node") or "").strip()
    source_agent = str(params.get("source_agent") or "").strip()
    confidence = str(params.get("confidence") or "verified").strip().lower()
    if confidence not in VALID_CONFIDENCE:
        confidence = "verified"

    content_fold = build_content_fold(namespace, key, title, content, tags_list)
    now = utc_now_iso()

    existing = conn.execute(
        "SELECT id, created_at FROM memories WHERE namespace = ? AND key = ?",
        (namespace, key),
    ).fetchone()
    created = existing is None
    rec_id = str(params.get("id") or "").strip() if created else existing["id"]
    if not rec_id:
        rec_id = str(uuid.uuid4())
    created_at = str(params.get("created_at") or now) if created else existing["created_at"]
    updated_at = now

    conn.execute("BEGIN IMMEDIATE;")
    try:
        conn.execute(
            """
            INSERT INTO memories (
                id, namespace, key, title, content, content_fold, tags,
                source_node, source_agent, confidence, embedding, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
            ON CONFLICT(namespace, key) DO UPDATE SET
                title = excluded.title,
                content = excluded.content,
                content_fold = excluded.content_fold,
                tags = excluded.tags,
                source_node = excluded.source_node,
                source_agent = excluded.source_agent,
                confidence = excluded.confidence,
                updated_at = excluded.updated_at;
            """,
            (
                rec_id,
                namespace,
                key,
                title,
                content,
                content_fold,
                tags_json,
                source_node,
                source_agent,
                confidence,
                created_at,
                updated_at,
            ),
        )
        conn.execute("COMMIT;")
    except Exception:
        conn.execute("ROLLBACK;")
        raise

    row = conn.execute(
        "SELECT * FROM memories WHERE namespace = ? AND key = ?",
        (namespace, key),
    ).fetchone()
    return {"record": row_to_dict(row), "created": created}


def op_get(conn: sqlite3.Connection, params: dict):
    rec_id = str(params.get("id") or "").strip()
    namespace = str(params.get("namespace") or "").strip()
    key = str(params.get("key") or "").strip()
    row = None
    if rec_id:
        row = conn.execute("SELECT * FROM memories WHERE id = ?", (rec_id,)).fetchone()
    elif namespace and key:
        row = conn.execute(
            "SELECT * FROM memories WHERE namespace = ? AND key = ?",
            (namespace, key),
        ).fetchone()
    else:
        raise ValueError("Either id or (namespace + key) is required.")
    return {"record": row_to_dict(row)}


def build_filter_clause(params: dict, table_alias: str = "m"):
    clauses = []
    args = []

    namespaces = params.get("namespaces") or []
    if isinstance(namespaces, str):
        namespaces = [n.strip() for n in namespaces.split(",") if n.strip()]
    if namespaces:
        ns_clauses = []
        for ns in namespaces:
            ns_clean = str(ns or "").strip()
            if not ns_clean:
                continue
            if ns_clean.endswith("/*") or ns_clean.endswith("/"):
                prefix = ns_clean[:-1] if ns_clean.endswith("/*") else ns_clean
                ns_clauses.append(f"{table_alias}.namespace LIKE ?")
                args.append(prefix + "%")
            else:
                ns_clauses.append(f"{table_alias}.namespace = ?")
                args.append(ns_clean)
        if ns_clauses:
            clauses.append("(" + " OR ".join(ns_clauses) + ")")

    # ACL restriction for non-admin callers: allow shared/*, project/*, optional pending/*, and own agent namespace
    if params.get("enforce_acl"):
        acl_parts = [
            f"{table_alias}.namespace LIKE 'shared/%'",
            f"{table_alias}.namespace LIKE 'project/%'",
        ]
        own_agent_ns = str(params.get("own_agent_ns") or "").strip()
        if own_agent_ns:
            acl_parts.append(f"{table_alias}.namespace = ?")
            args.append(own_agent_ns)
        if params.get("allow_pending_read"):
            acl_parts.append(f"{table_alias}.namespace LIKE 'pending/%'")
        clauses.append("(" + " OR ".join(acl_parts) + ")")

    confidence = str(params.get("confidence") or "").strip().lower()
    if confidence and confidence != "all":
        if confidence in VALID_CONFIDENCE:
            clauses.append(f"{table_alias}.confidence = ?")
            args.append(confidence)
    elif not params.get("include_drafts"):
        clauses.append(f"{table_alias}.confidence != 'draft'")

    tags = params.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",") if t.strip()]
    for t in tags:
        clean_t = str(t or "").strip()
        if clean_t:
            # Match quoted tag inside JSON array string
            clauses.append(f"lower({table_alias}.tags) LIKE ?")
            args.append(f'%"{clean_t.lower()}"%')

    where_sql = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    return where_sql, args


def op_search(conn: sqlite3.Connection, params: dict):
    query = str(params.get("query") or "").strip()
    limit = max(1, min(100, int(params.get("limit") or 5)))
    offset = max(0, int(params.get("offset") or 0))
    where_sql, filter_args = build_filter_clause(params, table_alias="m")

    if not query:
        sql = (
            f"SELECT m.* FROM memories m{where_sql} "
            "ORDER BY m.updated_at DESC LIMIT ? OFFSET ?"
        )
        rows = conn.execute(sql, [*filter_args, limit, offset]).fetchall()
        items = [row_to_dict(r, score=1.0) for r in rows]
        return {"items": items, "query": "", "mode": "list", "total": len(items)}

    tokens = extract_fts_tokens(query)
    if not tokens:
        return {"items": [], "query": query, "mode": "fts5", "total": 0}

    def run_match(fts_expr: str):
        extra = " AND " if where_sql else " WHERE "
        sql = (
            "SELECT m.*, bm25(memories_fts, 1.0, 2.0, 5.0, 2.0, 1.5, 1.5) AS rank "
            "FROM memories_fts "
            "JOIN memories m ON m.rowid = memories_fts.rowid"
            f"{where_sql}{extra}memories_fts MATCH ? "
            "ORDER BY rank ASC, m.updated_at DESC "
            "LIMIT ? OFFSET ?"
        )
        return conn.execute(sql, [*filter_args, fts_expr, limit, offset]).fetchall()

    # Exact AND match first; fall back to OR if multi-term AND yields 0 hits
    and_expr = " AND ".join(quote_fts_token(t) for t in tokens)
    rows = run_match(and_expr)
    mode = "fts5-and"
    if not rows and len(tokens) > 1:
        or_expr = " OR ".join(quote_fts_token(t) for t in tokens)
        rows = run_match(or_expr)
        mode = "fts5-or"

    items = []
    for r in rows:
        raw_rank = r["rank"]
        score = round(-float(raw_rank), 4) if raw_rank is not None else 0.0
        if score <= 0:
            score = round(1.0 / (1.0 + abs(float(raw_rank or 0.0))), 4)
        items.append(row_to_dict(r, score=score))

    return {"items": items, "query": query, "mode": mode, "total": len(items)}


def op_delete(conn: sqlite3.Connection, params: dict):
    rec_id = str(params.get("id") or "").strip()
    namespace = str(params.get("namespace") or "").strip()
    key = str(params.get("key") or "").strip()

    row = None
    if rec_id:
        row = conn.execute("SELECT * FROM memories WHERE id = ?", (rec_id,)).fetchone()
    elif namespace and key:
        row = conn.execute(
            "SELECT * FROM memories WHERE namespace = ? AND key = ?",
            (namespace, key),
        ).fetchone()
    else:
        raise ValueError("Either id or (namespace + key) is required.")

    if row is None:
        return {"deleted": False, "record": None}

    conn.execute("BEGIN IMMEDIATE;")
    try:
        conn.execute("DELETE FROM memories WHERE id = ?", (row["id"],))
        conn.execute("COMMIT;")
    except Exception:
        conn.execute("ROLLBACK;")
        raise
    return {"deleted": True, "record": row_to_dict(row)}


def op_list_namespaces(conn: sqlite3.Connection, params: dict):
    clauses = []
    args = []
    if params.get("enforce_acl"):
        acl_parts = ["namespace LIKE 'shared/%'", "namespace LIKE 'project/%'"]
        own_agent_ns = str(params.get("own_agent_ns") or "").strip()
        if own_agent_ns:
            acl_parts.append("namespace = ?")
            args.append(own_agent_ns)
        if params.get("allow_pending_read"):
            acl_parts.append("namespace LIKE 'pending/%'")
        clauses.append("(" + " OR ".join(acl_parts) + ")")
    where_sql = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    sql = (
        "SELECT namespace, COUNT(*) AS total, "
        "SUM(CASE WHEN confidence = 'verified' THEN 1 ELSE 0 END) AS verified, "
        "SUM(CASE WHEN confidence = 'inferred' THEN 1 ELSE 0 END) AS inferred, "
        "SUM(CASE WHEN confidence = 'draft' THEN 1 ELSE 0 END) AS draft, "
        "MAX(updated_at) AS latest_updated_at "
        f"FROM memories{where_sql} GROUP BY namespace ORDER BY namespace ASC"
    )
    rows = conn.execute(sql, args).fetchall()
    return {
        "namespaces": [
            {
                "namespace": r["namespace"],
                "total": int(r["total"] or 0),
                "verified": int(r["verified"] or 0),
                "inferred": int(r["inferred"] or 0),
                "draft": int(r["draft"] or 0),
                "latest_updated_at": r["latest_updated_at"],
            }
            for r in rows
        ]
    }


def op_approve(conn: sqlite3.Connection, params: dict):
    rec_id = str(params.get("id") or "").strip()
    if not rec_id:
        raise ValueError("id is required.")
    row = conn.execute("SELECT * FROM memories WHERE id = ?", (rec_id,)).fetchone()
    if row is None:
        return {"approved": False, "record": None}

    cur_ns = row["namespace"]
    target_ns = str(params.get("target_namespace") or "").strip()
    if not target_ns:
        if cur_ns.startswith("pending/"):
            target_ns = cur_ns[len("pending/"):].strip() or "shared/general"
        else:
            target_ns = cur_ns

    tags_list = normalize_tags(row["tags"])
    content_fold = build_content_fold(target_ns, row["key"], row["title"], row["content"], tags_list)
    now = utc_now_iso()

    conn.execute("BEGIN IMMEDIATE;")
    try:
        conflict = None
        if target_ns != cur_ns:
            conflict = conn.execute(
                "SELECT id FROM memories WHERE namespace = ? AND key = ? AND id != ?",
                (target_ns, row["key"], rec_id),
            ).fetchone()
        if conflict is not None:
            conn.execute(
                """
                UPDATE memories SET
                    title = ?, content = ?, content_fold = ?, tags = ?,
                    source_node = ?, source_agent = ?, confidence = 'verified', updated_at = ?
                WHERE id = ?
                """,
                (
                    row["title"],
                    row["content"],
                    content_fold,
                    row["tags"],
                    row["source_node"],
                    row["source_agent"],
                    now,
                    conflict["id"],
                ),
            )
            conn.execute("DELETE FROM memories WHERE id = ?", (rec_id,))
            final_id = conflict["id"]
        else:
            conn.execute(
                """
                UPDATE memories SET
                    namespace = ?, content_fold = ?, confidence = 'verified', updated_at = ?
                WHERE id = ?
                """,
                (target_ns, content_fold, now, rec_id),
            )
            final_id = rec_id
        conn.execute("COMMIT;")
    except Exception:
        conn.execute("ROLLBACK;")
        raise

    updated = conn.execute("SELECT * FROM memories WHERE id = ?", (final_id,)).fetchone()
    return {"approved": True, "record": row_to_dict(updated), "previous_namespace": cur_ns}


def op_export_jsonl(conn: sqlite3.Connection, _params: dict):
    rows = conn.execute(
        "SELECT * FROM memories ORDER BY namespace ASC, key ASC"
    ).fetchall()
    lines = [json.dumps(row_to_dict(r), ensure_ascii=False) for r in rows]
    return {"count": len(lines), "jsonl": "\n".join(lines)}


def op_backup_sqlite(conn: sqlite3.Connection, params: dict):
    dest_path = str(params.get("dest_path") or "").strip()
    if not dest_path:
        raise ValueError("dest_path is required.")
    parent = os.path.dirname(os.path.abspath(dest_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    dst = sqlite3.connect(dest_path, timeout=5.0)
    try:
        conn.backup(dst)
    finally:
        dst.close()
    return {"ok": True, "dest_path": os.path.abspath(dest_path)}


def op_stats(conn: sqlite3.Connection, _params: dict):
    row = conn.execute(
        """
        SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN confidence = 'verified' THEN 1 ELSE 0 END) AS verified,
            SUM(CASE WHEN confidence = 'inferred' THEN 1 ELSE 0 END) AS inferred,
            SUM(CASE WHEN confidence = 'draft' THEN 1 ELSE 0 END) AS draft,
            COUNT(DISTINCT namespace) AS namespaces
        FROM memories
        """
    ).fetchone()
    fts_row = conn.execute("SELECT COUNT(*) AS cnt FROM memories_fts").fetchone()
    return {
        "total": int(row["total"] or 0),
        "verified": int(row["verified"] or 0),
        "inferred": int(row["inferred"] or 0),
        "draft": int(row["draft"] or 0),
        "namespaces": int(row["namespaces"] or 0),
        "fts_count": int(fts_row["cnt"] or 0),
    }


OPS = {
    "ping": lambda _conn, _params: {"pong": True, "sqlite_version": sqlite3.sqlite_version},
    "upsert": op_upsert,
    "get": op_get,
    "search": op_search,
    "delete": op_delete,
    "list_namespaces": op_list_namespaces,
    "approve": op_approve,
    "export_jsonl": op_export_jsonl,
    "backup_sqlite": op_backup_sqlite,
    "stats": op_stats,
}


def main():
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: mcp-memory-sqlite-worker.py <db_path>\n")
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
                msg = json.loads(raw)
                req_id = msg.get("id")
                op = str(msg.get("op") or "").strip()
                params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
                fn = OPS.get(op)
                if fn is None:
                    resp = {"id": req_id, "ok": False, "error": f"Unknown op: {op}"}
                else:
                    result = fn(conn, params)
                    resp = {"id": req_id, "ok": True, "result": result}
            except Exception as exc:
                resp = {"id": req_id, "ok": False, "error": str(exc)}
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    finally:
        try:
            conn.close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
