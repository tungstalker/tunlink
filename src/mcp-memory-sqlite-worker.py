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
VALID_TIERS = {"HOT", "WARM", "COLD"}
VALID_TRIGGERS = {"always_on", "model_decision", "glob", "manual"}
VALID_PLUGIN_SOURCES = {"tunlink", "antigravity", "external"}
VALID_CANDIDATE_KINDS = {"skill", "rule", "harness", "memory", "device"}
VALID_CANDIDATE_STATUS = {"pending", "approved", "rejected"}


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
    def _safe_json(raw_val, default_val):
        if not raw_val:
            return default_val
        try:
            parsed = json.loads(raw_val)
            return parsed
        except Exception:
            return default_val

    row_keys = set(row.keys())
    tags = _safe_json(row["tags"] if "tags" in row_keys else "[]", [])
    if not isinstance(tags, list):
        tags = []
    conf = row["confidence"] or "verified"
    tier = (row["tier"] if "tier" in row_keys else "WARM") or "WARM"
    conf_score = row["confidence_score"] if "confidence_score" in row_keys and row["confidence_score"] is not None else (1.0 if conf == "verified" else 0.7 if conf == "inferred" else 0.4)
    hit_count = int(row["hit_count"] or 0) if "hit_count" in row_keys else 0
    source_turn_id = (row["source_turn_id"] or "") if "source_turn_id" in row_keys else ""
    archived = bool(row["archived"]) if "archived" in row_keys else False
    out = {
        "id": row["id"],
        "namespace": row["namespace"],
        "key": row["key"],
        "title": row["title"],
        "content": row["content"],
        "tags": tags,
        "source_node": row["source_node"] or "",
        "source_agent": row["source_agent"] or "",
        "confidence": conf,
        "status": conf,
        "tier": tier,
        "confidence_score": round(float(conf_score), 3),
        "hit_count": hit_count,
        "source_turn_id": source_turn_id,
        "archived": archived,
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

    # Idempotent ALTER TABLE migrations for existing databases
    existing_cols = {
        r["name"] for r in conn.execute("PRAGMA table_info(memories)").fetchall()
    }
    alter_stmts = [
        ("tier", "ALTER TABLE memories ADD COLUMN tier TEXT NOT NULL DEFAULT 'WARM'"),
        ("confidence_score", "ALTER TABLE memories ADD COLUMN confidence_score REAL NOT NULL DEFAULT 1.0"),
        ("hit_count", "ALTER TABLE memories ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 0"),
        ("source_turn_id", "ALTER TABLE memories ADD COLUMN source_turn_id TEXT NOT NULL DEFAULT ''"),
        ("archived", "ALTER TABLE memories ADD COLUMN archived INTEGER NOT NULL DEFAULT 0"),
    ]
    for col, stmt in alter_stmts:
        if col not in existing_cols:
            conn.execute(stmt)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_memories_tier ON memories(tier);")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_memories_archived ON memories(archived);")

    # 7 Structured Brain Hub tables
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS brain_skills (
            id TEXT PRIMARY KEY,
            profile_slug TEXT NOT NULL DEFAULT 'default',
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            triggers_json TEXT NOT NULL DEFAULT '[]',
            content_md TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'tunlink',
            enabled INTEGER NOT NULL DEFAULT 1,
            version INTEGER NOT NULL DEFAULT 1,
            usage_count INTEGER NOT NULL DEFAULT 0,
            correction_count INTEGER NOT NULL DEFAULT 0,
            last_used_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(profile_slug, slug)
        );
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_brain_skills_profile ON brain_skills(profile_slug);")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS brain_harness (
            profile_slug TEXT PRIMARY KEY,
            stack_label TEXT NOT NULL DEFAULT '',
            role_split TEXT NOT NULL DEFAULT '',
            verification_gates TEXT NOT NULL DEFAULT '',
            sandbox_failover TEXT NOT NULL DEFAULT '',
            token_budget_policy TEXT NOT NULL DEFAULT '',
            test_command TEXT NOT NULL DEFAULT '',
            build_command TEXT NOT NULL DEFAULT '',
            lint_command TEXT NOT NULL DEFAULT '',
            verify_checklist TEXT NOT NULL DEFAULT '',
            protected_paths_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL
        );
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS brain_rules (
            id TEXT PRIMARY KEY,
            profile_slug TEXT NOT NULL DEFAULT 'default',
            slug TEXT NOT NULL,
            title TEXT NOT NULL,
            trigger TEXT NOT NULL DEFAULT 'always_on',
            description TEXT NOT NULL DEFAULT '',
            globs_json TEXT NOT NULL DEFAULT '[]',
            content_md TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'high',
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(profile_slug, slug)
        );
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_brain_rules_profile ON brain_rules(profile_slug);")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS brain_plugins (
            id TEXT PRIMARY KEY,
            profile_slug TEXT NOT NULL DEFAULT 'default',
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'tunlink',
            transport TEXT NOT NULL DEFAULT 'streamable-http',
            endpoint_or_cmd TEXT NOT NULL DEFAULT '',
            enabled_tools_json TEXT NOT NULL DEFAULT '[]',
            description TEXT NOT NULL DEFAULT '',
            capabilities_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            health_status TEXT NOT NULL DEFAULT 'unknown',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(profile_slug, slug)
        );
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_brain_plugins_profile ON brain_plugins(profile_slug);")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS brain_devices (
            device_id TEXT PRIMARY KEY,
            profile_slug TEXT NOT NULL DEFAULT 'default',
            hostname TEXT NOT NULL DEFAULT '',
            alias TEXT NOT NULL DEFAULT '',
            lan_ip TEXT NOT NULL DEFAULT '',
            mesh_ip TEXT NOT NULL DEFAULT '',
            os TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT '',
            ssh_user TEXT NOT NULL DEFAULT '',
            ports_json TEXT NOT NULL DEFAULT '[]',
            services_json TEXT NOT NULL DEFAULT '[]',
            hardware_notes TEXT NOT NULL DEFAULT '',
            secret_ref TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft',
            last_seen TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_brain_devices_profile ON brain_devices(profile_slug);")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS evolution_candidates (
            id TEXT PRIMARY KEY,
            profile_slug TEXT NOT NULL DEFAULT 'default',
            target_kind TEXT NOT NULL,
            target_slug TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            proposed_json TEXT NOT NULL DEFAULT '{}',
            diff_text TEXT NOT NULL DEFAULT '',
            evidence TEXT NOT NULL DEFAULT '',
            source_turn_id TEXT NOT NULL DEFAULT '',
            correction_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_evo_cand_profile_status ON evolution_candidates(profile_slug, status);")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_identities (
            scope_key TEXT PRIMARY KEY,
            username TEXT NOT NULL DEFAULT '',
            preferred_name TEXT NOT NULL DEFAULT '',
            salutation TEXT NOT NULL DEFAULT '',
            language TEXT NOT NULL DEFAULT 'vi',
            tone_notes TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );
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
    confidence = str(params.get("confidence") or params.get("status") or "verified").strip().lower()
    if confidence not in VALID_CONFIDENCE:
        confidence = "verified"

    tier = str(params.get("tier") or "").strip().upper()
    if tier not in VALID_TIERS:
        tier = "WARM"
    raw_conf_score = params.get("confidence_score")
    if raw_conf_score is None:
        confidence_score = 1.0 if confidence == "verified" else 0.7 if confidence == "inferred" else 0.4
    else:
        try:
            confidence_score = max(0.0, min(1.0, float(raw_conf_score)))
        except Exception:
            confidence_score = 0.8
    source_turn_id = str(params.get("source_turn_id") or "").strip()
    archived = 1 if params.get("archived") else 0

    content_fold = build_content_fold(namespace, key, title, content, tags_list)
    now = utc_now_iso()

    existing = conn.execute(
        "SELECT id, created_at, tier, hit_count, source_turn_id, archived FROM memories WHERE namespace = ? AND key = ?",
        (namespace, key),
    ).fetchone()
    created = existing is None
    rec_id = str(params.get("id") or "").strip() if created else existing["id"]
    if not rec_id:
        rec_id = str(uuid.uuid4())
    created_at = str(params.get("created_at") or now) if created else existing["created_at"]
    updated_at = now
    if not created:
        if not params.get("tier"):
            tier = existing["tier"] or "WARM"
        if "archived" not in params:
            archived = int(existing["archived"] or 0)
        if not source_turn_id:
            source_turn_id = existing["source_turn_id"] or ""

    conn.execute("BEGIN IMMEDIATE;")
    try:
        conn.execute(
            """
            INSERT INTO memories (
                id, namespace, key, title, content, content_fold, tags,
                source_node, source_agent, confidence, tier, confidence_score,
                hit_count, source_turn_id, archived, embedding, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?, ?)
            ON CONFLICT(namespace, key) DO UPDATE SET
                title = excluded.title,
                content = excluded.content,
                content_fold = excluded.content_fold,
                tags = excluded.tags,
                source_node = excluded.source_node,
                source_agent = excluded.source_agent,
                confidence = excluded.confidence,
                tier = excluded.tier,
                confidence_score = excluded.confidence_score,
                source_turn_id = excluded.source_turn_id,
                archived = excluded.archived,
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
                tier,
                confidence_score,
                source_turn_id,
                archived,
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

    tier = str(params.get("tier") or "").strip().upper()
    if tier and tier != "ALL" and tier in VALID_TIERS:
        clauses.append(f"{table_alias}.tier = ?")
        args.append(tier)

    if not params.get("include_archived"):
        clauses.append(f"COALESCE({table_alias}.archived, 0) = 0")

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
    hit_ids = []
    for r in rows:
        raw_rank = r["rank"]
        score = round(-float(raw_rank), 4) if raw_rank is not None else 0.0
        if score <= 0:
            score = round(1.0 / (1.0 + abs(float(raw_rank or 0.0))), 4)
        items.append(row_to_dict(r, score=score))
        hit_ids.append(r["id"])

    if hit_ids and params.get("track_hits"):
        try:
            ph = ",".join("?" for _ in hit_ids)
            conn.execute(f"UPDATE memories SET hit_count = COALESCE(hit_count, 0) + 1 WHERE id IN ({ph})", hit_ids)
        except Exception:
            pass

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


def _jload(val, default):
    if val is None or val == "":
        return default
    if isinstance(val, (list, dict)):
        return val
    try:
        return json.loads(val)
    except Exception:
        return default


def _jdump(val, default):
    if isinstance(val, str):
        try:
            return json.dumps(json.loads(val), ensure_ascii=False)
        except Exception:
            return json.dumps(default, ensure_ascii=False)
    return json.dumps(val if val is not None else default, ensure_ascii=False)


def _skill_row(r):
    if not r:
        return None
    return {
        "id": r["id"],
        "profile_slug": r["profile_slug"],
        "slug": r["slug"],
        "name": r["name"],
        "description": r["description"] or "",
        "triggers": _jload(r["triggers_json"], []),
        "content_md": r["content_md"] or "",
        "source": r["source"] or "tunlink",
        "enabled": bool(r["enabled"]),
        "version": int(r["version"] or 1),
        "usage_count": int(r["usage_count"] or 0),
        "correction_count": int(r["correction_count"] or 0),
        "last_used_at": r["last_used_at"] or "",
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def _harness_row(r, profile_slug):
    if not r:
        return {
            "profile_slug": profile_slug,
            "stack_label": "",
            "role_split": "",
            "verification_gates": "",
            "sandbox_failover": "",
            "token_budget_policy": "",
            "test_command": "",
            "build_command": "",
            "lint_command": "",
            "verify_checklist": "",
            "protected_paths": [],
            "enabled": True,
            "updated_at": "",
        }
    return {
        "profile_slug": r["profile_slug"],
        "stack_label": r["stack_label"] or "",
        "role_split": r["role_split"] or "",
        "verification_gates": r["verification_gates"] or "",
        "sandbox_failover": r["sandbox_failover"] or "",
        "token_budget_policy": r["token_budget_policy"] or "",
        "test_command": r["test_command"] or "",
        "build_command": r["build_command"] or "",
        "lint_command": r["lint_command"] or "",
        "verify_checklist": r["verify_checklist"] or "",
        "protected_paths": _jload(r["protected_paths_json"], []),
        "enabled": bool(r["enabled"]),
        "updated_at": r["updated_at"] or "",
    }


def _rule_row(r):
    if not r:
        return None
    return {
        "id": r["id"],
        "profile_slug": r["profile_slug"],
        "slug": r["slug"],
        "title": r["title"],
        "trigger": r["trigger"] or "always_on",
        "description": r["description"] or "",
        "globs": _jload(r["globs_json"], []),
        "content_md": r["content_md"] or "",
        "priority": r["priority"] or "high",
        "enabled": bool(r["enabled"]),
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def _plugin_row(r):
    if not r:
        return None
    return {
        "id": r["id"],
        "profile_slug": r["profile_slug"],
        "slug": r["slug"],
        "name": r["name"],
        "source": r["source"] or "tunlink",
        "transport": r["transport"] or "streamable-http",
        "endpoint_or_cmd": r["endpoint_or_cmd"] or "",
        "enabled_tools": _jload(r["enabled_tools_json"], []),
        "description": r["description"] or "",
        "capabilities": _jload(r["capabilities_json"], []),
        "enabled": bool(r["enabled"]),
        "health_status": r["health_status"] or "unknown",
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def _device_row(r):
    if not r:
        return None
    return {
        "device_id": r["device_id"],
        "profile_slug": r["profile_slug"],
        "hostname": r["hostname"] or "",
        "alias": r["alias"] or "",
        "lan_ip": r["lan_ip"] or "",
        "mesh_ip": r["mesh_ip"] or "",
        "os": r["os"] or "",
        "role": r["role"] or "",
        "ssh_user": r["ssh_user"] or "",
        "ports": _jload(r["ports_json"], []),
        "services": _jload(r["services_json"], []),
        "hardware_notes": r["hardware_notes"] or "",
        "secret_ref": r["secret_ref"] or "",
        "status": r["status"] or "draft",
        "last_seen": r["last_seen"] or "",
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def _candidate_row(r):
    if not r:
        return None
    return {
        "id": r["id"],
        "profile_slug": r["profile_slug"],
        "target_kind": r["target_kind"],
        "target_slug": r["target_slug"] or "",
        "title": r["title"],
        "proposed": _jload(r["proposed_json"], {}),
        "diff_text": r["diff_text"] or "",
        "evidence": r["evidence"] or "",
        "source_turn_id": r["source_turn_id"] or "",
        "correction_count": int(r["correction_count"] or 0),
        "status": r["status"] or "pending",
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def _identity_row(r):
    if not r:
        return None
    return {
        "scope_key": r["scope_key"],
        "username": r["username"] or "",
        "preferred_name": r["preferred_name"] or "",
        "salutation": r["salutation"] or "",
        "language": r["language"] or "vi",
        "tone_notes": r["tone_notes"] or "",
        "updated_at": r["updated_at"] or "",
    }


def op_brain_list_skills(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    rows = conn.execute("SELECT * FROM brain_skills WHERE profile_slug = ? ORDER BY enabled DESC, name ASC", (prof,)).fetchall()
    return {"items": [_skill_row(r) for r in rows]}


def op_brain_upsert_skill(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    name = str(params.get("name") or slug).strip()
    content_md = str(params.get("content_md") or params.get("content") or "").strip()
    if not slug or not name or not content_md:
        raise ValueError("slug, name, and content_md are required.")
    now = utc_now_iso()
    existing = conn.execute("SELECT * FROM brain_skills WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    rec_id = existing["id"] if existing else (str(params.get("id") or "").strip() or f"sk-{uuid.uuid4().hex[:10]}")
    ver = int(params.get("version") or (existing["version"] if existing else 1))
    enabled = 1 if params.get("enabled", True if not existing else bool(existing["enabled"])) else 0
    triggers = params.get("triggers") if "triggers" in params else (_jload(existing["triggers_json"], []) if existing else [])
    conn.execute(
        """
        INSERT INTO brain_skills (
            id, profile_slug, slug, name, description, triggers_json, content_md,
            source, enabled, version, usage_count, correction_count, last_used_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '', ?, ?)
        ON CONFLICT(profile_slug, slug) DO UPDATE SET
            name=excluded.name,
            description=excluded.description,
            triggers_json=excluded.triggers_json,
            content_md=excluded.content_md,
            source=excluded.source,
            enabled=excluded.enabled,
            version=excluded.version,
            updated_at=excluded.updated_at;
        """,
        (
            rec_id, prof, slug, name,
            str(params.get("description") or (existing["description"] if existing else "")).strip(),
            _jdump(triggers, []),
            content_md,
            str(params.get("source") or (existing["source"] if existing else "tunlink")).strip(),
            enabled, ver,
            existing["created_at"] if existing else now,
            now,
        ),
    )
    row = conn.execute("SELECT * FROM brain_skills WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    return {"item": _skill_row(row), "created": existing is None}


def op_brain_delete_skill(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    cur = conn.execute("DELETE FROM brain_skills WHERE profile_slug = ? AND slug = ?", (prof, slug))
    return {"deleted": cur.rowcount > 0}


def op_brain_bump_skill_metric(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    field = "correction_count" if params.get("metric") == "correction" else "usage_count"
    now = utc_now_iso()
    conn.execute(
        f"UPDATE brain_skills SET {field} = COALESCE({field}, 0) + 1, last_used_at = ? WHERE profile_slug = ? AND slug = ?",
        (now, prof, slug),
    )
    row = conn.execute("SELECT * FROM brain_skills WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    return {"item": _skill_row(row)}


def op_brain_get_harness(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    row = conn.execute("SELECT * FROM brain_harness WHERE profile_slug = ?", (prof,)).fetchone()
    return {"item": _harness_row(row, prof)}


def op_brain_upsert_harness(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    existing = conn.execute("SELECT * FROM brain_harness WHERE profile_slug = ?", (prof,)).fetchone()
    now = utc_now_iso()
    def _val(key):
        return str(params[key]).strip() if key in params and params[key] is not None else (existing[key] if existing else "")
    pp = params.get("protected_paths") if "protected_paths" in params else (_jload(existing["protected_paths_json"], []) if existing else [])
    enabled = 1 if params.get("enabled", True if not existing else bool(existing["enabled"])) else 0
    conn.execute(
        """
        INSERT INTO brain_harness (
            profile_slug, stack_label, role_split, verification_gates, sandbox_failover,
            token_budget_policy, test_command, build_command, lint_command, verify_checklist,
            protected_paths_json, enabled, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_slug) DO UPDATE SET
            stack_label=excluded.stack_label,
            role_split=excluded.role_split,
            verification_gates=excluded.verification_gates,
            sandbox_failover=excluded.sandbox_failover,
            token_budget_policy=excluded.token_budget_policy,
            test_command=excluded.test_command,
            build_command=excluded.build_command,
            lint_command=excluded.lint_command,
            verify_checklist=excluded.verify_checklist,
            protected_paths_json=excluded.protected_paths_json,
            enabled=excluded.enabled,
            updated_at=excluded.updated_at;
        """,
        (
            prof, _val("stack_label"), _val("role_split"), _val("verification_gates"),
            _val("sandbox_failover"), _val("token_budget_policy"), _val("test_command"),
            _val("build_command"), _val("lint_command"), _val("verify_checklist"),
            _jdump(pp, []), enabled, now,
        ),
    )
    row = conn.execute("SELECT * FROM brain_harness WHERE profile_slug = ?", (prof,)).fetchone()
    return {"item": _harness_row(row, prof)}


def op_brain_list_rules(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    rows = conn.execute("SELECT * FROM brain_rules WHERE profile_slug = ? ORDER BY enabled DESC, CASE priority WHEN 'always' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, slug ASC", (prof,)).fetchall()
    return {"items": [_rule_row(r) for r in rows]}


def op_brain_upsert_rule(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    title = str(params.get("title") or slug).strip()
    content_md = str(params.get("content_md") or params.get("content") or "").strip()
    if not slug or not title or not content_md:
        raise ValueError("slug, title, and content_md are required.")
    trigger = str(params.get("trigger") or "always_on").strip().lower()
    if trigger not in VALID_TRIGGERS:
        trigger = "always_on"
    priority = str(params.get("priority") or "high").strip().lower()
    if priority not in ("always", "high", "normal"):
        priority = "high"
    existing = conn.execute("SELECT * FROM brain_rules WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    rec_id = existing["id"] if existing else (str(params.get("id") or "").strip() or f"rl-{uuid.uuid4().hex[:10]}")
    globs = params.get("globs") if "globs" in params else (_jload(existing["globs_json"], []) if existing else [])
    enabled = 1 if params.get("enabled", True if not existing else bool(existing["enabled"])) else 0
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO brain_rules (
            id, profile_slug, slug, title, trigger, description, globs_json,
            content_md, priority, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_slug, slug) DO UPDATE SET
            title=excluded.title,
            trigger=excluded.trigger,
            description=excluded.description,
            globs_json=excluded.globs_json,
            content_md=excluded.content_md,
            priority=excluded.priority,
            enabled=excluded.enabled,
            updated_at=excluded.updated_at;
        """,
        (
            rec_id, prof, slug, title, trigger,
            str(params.get("description") or (existing["description"] if existing else "")).strip(),
            _jdump(globs, []), content_md, priority, enabled,
            existing["created_at"] if existing else now, now,
        ),
    )
    row = conn.execute("SELECT * FROM brain_rules WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    return {"item": _rule_row(row), "created": existing is None}


def op_brain_delete_rule(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    cur = conn.execute("DELETE FROM brain_rules WHERE profile_slug = ? AND slug = ?", (prof, slug))
    return {"deleted": cur.rowcount > 0}


def op_brain_list_plugins(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    rows = conn.execute("SELECT * FROM brain_plugins WHERE profile_slug = ? ORDER BY enabled DESC, name ASC", (prof,)).fetchall()
    return {"items": [_plugin_row(r) for r in rows]}


def op_brain_upsert_plugin(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    name = str(params.get("name") or slug).strip()
    if not slug or not name:
        raise ValueError("slug and name are required.")
    source = str(params.get("source") or "tunlink").strip().lower()
    if source not in VALID_PLUGIN_SOURCES:
        source = "external"
    existing = conn.execute("SELECT * FROM brain_plugins WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    rec_id = existing["id"] if existing else (str(params.get("id") or "").strip() or f"pl-{uuid.uuid4().hex[:10]}")
    tools = params.get("enabled_tools") if "enabled_tools" in params else (_jload(existing["enabled_tools_json"], []) if existing else [])
    caps = params.get("capabilities") if "capabilities" in params else (_jload(existing["capabilities_json"], []) if existing else [])
    enabled = 1 if params.get("enabled", True if not existing else bool(existing["enabled"])) else 0
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO brain_plugins (
            id, profile_slug, slug, name, source, transport, endpoint_or_cmd,
            enabled_tools_json, description, capabilities_json, enabled, health_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_slug, slug) DO UPDATE SET
            name=excluded.name,
            source=excluded.source,
            transport=excluded.transport,
            endpoint_or_cmd=excluded.endpoint_or_cmd,
            enabled_tools_json=excluded.enabled_tools_json,
            description=excluded.description,
            capabilities_json=excluded.capabilities_json,
            enabled=excluded.enabled,
            health_status=excluded.health_status,
            updated_at=excluded.updated_at;
        """,
        (
            rec_id, prof, slug, name, source,
            str(params.get("transport") or (existing["transport"] if existing else "streamable-http")).strip(),
            str(params.get("endpoint_or_cmd") or (existing["endpoint_or_cmd"] if existing else "")).strip(),
            _jdump(tools, []),
            str(params.get("description") or (existing["description"] if existing else "")).strip(),
            _jdump(caps, []),
            enabled,
            str(params.get("health_status") or (existing["health_status"] if existing else "unknown")).strip(),
            existing["created_at"] if existing else now, now,
        ),
    )
    row = conn.execute("SELECT * FROM brain_plugins WHERE profile_slug = ? AND slug = ?", (prof, slug)).fetchone()
    return {"item": _plugin_row(row), "created": existing is None}


def op_brain_delete_plugin(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    slug = str(params.get("slug") or "").strip().lower()
    cur = conn.execute("DELETE FROM brain_plugins WHERE profile_slug = ? AND slug = ?", (prof, slug))
    return {"deleted": cur.rowcount > 0}


def op_brain_list_devices(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    rows = conn.execute("SELECT * FROM brain_devices WHERE profile_slug = ? ORDER BY updated_at DESC", (prof,)).fetchall()
    return {"items": [_device_row(r) for r in rows]}


def op_brain_upsert_device(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    dev_id = str(params.get("device_id") or "").strip().lower()
    hostname = str(params.get("hostname") or "").strip()
    lan_ip = str(params.get("lan_ip") or "").strip()
    mesh_ip = str(params.get("mesh_ip") or "").strip()
    if not (dev_id or hostname or lan_ip or mesh_ip):
        raise ValueError("At least one of device_id, hostname, lan_ip, or mesh_ip is required.")

    existing = None
    if dev_id:
        existing = conn.execute("SELECT * FROM brain_devices WHERE device_id = ?", (dev_id,)).fetchone()
    if not existing and hostname:
        existing = conn.execute("SELECT * FROM brain_devices WHERE profile_slug = ? AND lower(hostname) = lower(?)", (prof, hostname)).fetchone()
    if not existing and mesh_ip:
        existing = conn.execute("SELECT * FROM brain_devices WHERE profile_slug = ? AND mesh_ip = ?", (prof, mesh_ip)).fetchone()
    if not existing and lan_ip:
        existing = conn.execute("SELECT * FROM brain_devices WHERE profile_slug = ? AND lan_ip = ?", (prof, lan_ip)).fetchone()

    final_id = existing["device_id"] if existing else (dev_id or re.sub(r"[^a-z0-9._-]+", "-", (hostname or mesh_ip or lan_ip).lower()).strip("-") or f"dev-{uuid.uuid4().hex[:6]}")
    now = utc_now_iso()
    def _dval(key):
        v = str(params.get(key) or "").strip()
        return v if v else (existing[key] if existing else "")
    ports = params.get("ports") if params.get("ports") else (_jload(existing["ports_json"], []) if existing else [])
    services = params.get("services") if params.get("services") else (_jload(existing["services_json"], []) if existing else [])
    status = str(params.get("status") or (existing["status"] if existing else "draft")).strip().lower()
    if status not in ("verified", "draft", "offline"):
        status = "draft"
    secret_ref = str(params.get("secret_ref") or "").strip() or (existing["secret_ref"] if existing else "")

    conn.execute(
        """
        INSERT INTO brain_devices (
            device_id, profile_slug, hostname, alias, lan_ip, mesh_ip, os, role,
            ssh_user, ports_json, services_json, hardware_notes, secret_ref, status, last_seen, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id) DO UPDATE SET
            hostname=excluded.hostname,
            alias=excluded.alias,
            lan_ip=excluded.lan_ip,
            mesh_ip=excluded.mesh_ip,
            os=excluded.os,
            role=excluded.role,
            ssh_user=excluded.ssh_user,
            ports_json=excluded.ports_json,
            services_json=excluded.services_json,
            hardware_notes=excluded.hardware_notes,
            secret_ref=excluded.secret_ref,
            status=excluded.status,
            last_seen=excluded.last_seen,
            updated_at=excluded.updated_at;
        """,
        (
            final_id, prof,
            _dval("hostname"), _dval("alias"), _dval("lan_ip"), _dval("mesh_ip"),
            _dval("os"), _dval("role"), _dval("ssh_user"),
            _jdump(ports, []), _jdump(services, []), _dval("hardware_notes"),
            secret_ref, status,
            str(params.get("last_seen") or now),
            existing["created_at"] if existing else now, now,
        ),
    )
    row = conn.execute("SELECT * FROM brain_devices WHERE device_id = ?", (final_id,)).fetchone()
    return {"item": _device_row(row), "created": existing is None}


def op_brain_delete_device(conn, params):
    dev_id = str(params.get("device_id") or "").strip().lower()
    cur = conn.execute("DELETE FROM brain_devices WHERE device_id = ?", (dev_id,))
    return {"deleted": cur.rowcount > 0}


def op_brain_list_candidates(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    status = str(params.get("status") or "").strip().lower()
    if status and status in VALID_CANDIDATE_STATUS:
        rows = conn.execute("SELECT * FROM evolution_candidates WHERE profile_slug = ? AND status = ? ORDER BY created_at DESC", (prof, status)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM evolution_candidates WHERE profile_slug = ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC", (prof,)).fetchall()
    return {"items": [_candidate_row(r) for r in rows]}


def op_brain_upsert_candidate(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    target_kind = str(params.get("target_kind") or "rule").strip().lower()
    if target_kind not in VALID_CANDIDATE_KINDS:
        target_kind = "rule"
    title = str(params.get("title") or "").strip()
    if not title:
        raise ValueError("title is required.")
    cand_id = str(params.get("id") or "").strip() or f"evo-{uuid.uuid4().hex[:10]}"
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO evolution_candidates (
            id, profile_slug, target_kind, target_slug, title, proposed_json,
            diff_text, evidence, source_turn_id, correction_count, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            title=excluded.title,
            proposed_json=excluded.proposed_json,
            diff_text=excluded.diff_text,
            evidence=excluded.evidence,
            correction_count=excluded.correction_count,
            updated_at=excluded.updated_at;
        """,
        (
            cand_id, prof, target_kind,
            str(params.get("target_slug") or "").strip().lower(),
            title,
            _jdump(params.get("proposed") or {}, {}),
            str(params.get("diff_text") or "").strip(),
            str(params.get("evidence") or "").strip(),
            str(params.get("source_turn_id") or "").strip(),
            int(params.get("correction_count") or 0),
            now, now,
        ),
    )
    row = conn.execute("SELECT * FROM evolution_candidates WHERE id = ?", (cand_id,)).fetchone()
    return {"item": _candidate_row(row)}


def op_brain_resolve_candidate(conn, params):
    cand_id = str(params.get("id") or "").strip()
    status = str(params.get("status") or "approved").strip().lower()
    if status not in ("approved", "rejected"):
        raise ValueError("status must be approved or rejected.")
    now = utc_now_iso()
    conn.execute("UPDATE evolution_candidates SET status = ?, updated_at = ? WHERE id = ?", (status, now, cand_id))
    row = conn.execute("SELECT * FROM evolution_candidates WHERE id = ?", (cand_id,)).fetchone()
    return {"item": _candidate_row(row)}


def op_brain_get_identity(conn, params):
    scope = str(params.get("scope_key") or "__global__").strip().lower() or "__global__"
    row = conn.execute("SELECT * FROM user_identities WHERE scope_key = ?", (scope,)).fetchone()
    return {"item": _identity_row(row)}


def op_brain_upsert_identity(conn, params):
    scope = str(params.get("scope_key") or "__global__").strip().lower() or "__global__"
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO user_identities (scope_key, username, preferred_name, salutation, language, tone_notes, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_key) DO UPDATE SET
            username=excluded.username,
            preferred_name=excluded.preferred_name,
            salutation=excluded.salutation,
            language=excluded.language,
            tone_notes=excluded.tone_notes,
            updated_at=excluded.updated_at;
        """,
        (
            scope,
            str(params.get("username") or "").strip(),
            str(params.get("preferred_name") or "").strip(),
            str(params.get("salutation") or "").strip(),
            str(params.get("language") or "vi").strip() or "vi",
            str(params.get("tone_notes") or "").strip(),
            now,
        ),
    )
    row = conn.execute("SELECT * FROM user_identities WHERE scope_key = ?", (scope,)).fetchone()
    return {"item": _identity_row(row)}


def op_brain_consolidate(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    decay_days = max(1, int(params.get("decay_days") or 14))
    cutoff = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=decay_days)).isoformat().replace("+00:00", "Z")
    merged = 0
    decayed_hot = 0
    decayed_warm = 0

    conn.execute("BEGIN IMMEDIATE;")
    try:
        # Merge exact duplicate titles within same namespace (keep newest/highest hit_count)
        rows = conn.execute("SELECT id, namespace, title, hit_count, updated_at FROM memories WHERE COALESCE(archived,0)=0 ORDER BY hit_count DESC, updated_at DESC").fetchall()
        seen = {}
        for r in rows:
            sig = (r["namespace"].lower(), fold_vi(r["title"]).strip())
            if sig in seen and sig[1]:
                conn.execute("UPDATE memories SET archived = 1, tier = 'COLD' WHERE id = ?", (r["id"],))
                merged += 1
            else:
                seen[sig] = r["id"]
        # Decay stale unused HOT -> WARM, WARM -> COLD
        c1 = conn.execute("UPDATE memories SET tier = 'WARM' WHERE tier = 'HOT' AND COALESCE(hit_count,0) = 0 AND updated_at < ? AND COALESCE(archived,0)=0", (cutoff,))
        decayed_hot = c1.rowcount
        c2 = conn.execute("UPDATE memories SET tier = 'COLD' WHERE tier = 'WARM' AND confidence = 'draft' AND COALESCE(hit_count,0) = 0 AND updated_at < ? AND COALESCE(archived,0)=0", (cutoff,))
        decayed_warm = c2.rowcount
        conn.execute("COMMIT;")
    except Exception:
        conn.execute("ROLLBACK;")
        raise

    flagged = conn.execute(
        "SELECT slug, name, usage_count, correction_count FROM brain_skills WHERE profile_slug = ? AND correction_count >= 3",
        (prof,),
    ).fetchall()
    return {
        "ok": True,
        "merged_duplicates": merged,
        "decayed_hot_to_warm": decayed_hot,
        "decayed_warm_to_cold": decayed_warm,
        "flagged_skills": [dict(x) for x in flagged],
    }


def op_brain_counts(conn, params):
    prof = str(params.get("profile_slug") or "default").strip().lower()
    mem_row = conn.execute(
        """
        SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN COALESCE(archived,0)=0 THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN tier='HOT' AND COALESCE(archived,0)=0 THEN 1 ELSE 0 END) AS hot,
            SUM(CASE WHEN tier='WARM' AND COALESCE(archived,0)=0 THEN 1 ELSE 0 END) AS warm,
            SUM(CASE WHEN tier='COLD' OR COALESCE(archived,0)=1 THEN 1 ELSE 0 END) AS cold,
            SUM(CASE WHEN confidence='draft' AND COALESCE(archived,0)=0 THEN 1 ELSE 0 END) AS draft
        FROM memories
        """
    ).fetchone()
    sk_cnt = conn.execute("SELECT COUNT(*) AS c FROM brain_skills WHERE profile_slug = ?", (prof,)).fetchone()["c"]
    rl_cnt = conn.execute("SELECT COUNT(*) AS c FROM brain_rules WHERE profile_slug = ?", (prof,)).fetchone()["c"]
    pl_cnt = conn.execute("SELECT COUNT(*) AS c FROM brain_plugins WHERE profile_slug = ?", (prof,)).fetchone()["c"]
    dv_cnt = conn.execute("SELECT COUNT(*) AS c FROM brain_devices WHERE profile_slug = ?", (prof,)).fetchone()["c"]
    h_row = conn.execute("SELECT stack_label, verify_checklist, test_command, build_command, enabled FROM brain_harness WHERE profile_slug = ?", (prof,)).fetchone()
    has_harness = bool(h_row and (h_row["stack_label"] or h_row["verify_checklist"] or h_row["test_command"] or h_row["build_command"]))
    ev_cnt = conn.execute("SELECT COUNT(*) AS c FROM evolution_candidates WHERE profile_slug = ? AND status = 'pending'", (prof,)).fetchone()["c"]
    return {
        "memory": int(mem_row["active"] or 0),
        "memory_total": int(mem_row["total"] or 0),
        "memory_hot": int(mem_row["hot"] or 0),
        "memory_warm": int(mem_row["warm"] or 0),
        "memory_cold": int(mem_row["cold"] or 0),
        "memory_draft": int(mem_row["draft"] or 0),
        "skills": int(sk_cnt or 0),
        "harness": 1 if has_harness else 0,
        "rules": int(rl_cnt or 0),
        "plugins": int(pl_cnt or 0),
        "devices": int(dv_cnt or 0),
        "pending_candidates": int(ev_cnt or 0),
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
    "brain_list_skills": op_brain_list_skills,
    "brain_upsert_skill": op_brain_upsert_skill,
    "brain_delete_skill": op_brain_delete_skill,
    "brain_bump_skill_metric": op_brain_bump_skill_metric,
    "brain_get_harness": op_brain_get_harness,
    "brain_upsert_harness": op_brain_upsert_harness,
    "brain_list_rules": op_brain_list_rules,
    "brain_upsert_rule": op_brain_upsert_rule,
    "brain_delete_rule": op_brain_delete_rule,
    "brain_list_plugins": op_brain_list_plugins,
    "brain_upsert_plugin": op_brain_upsert_plugin,
    "brain_delete_plugin": op_brain_delete_plugin,
    "brain_list_devices": op_brain_list_devices,
    "brain_upsert_device": op_brain_upsert_device,
    "brain_delete_device": op_brain_delete_device,
    "brain_list_candidates": op_brain_list_candidates,
    "brain_upsert_candidate": op_brain_upsert_candidate,
    "brain_resolve_candidate": op_brain_resolve_candidate,
    "brain_get_identity": op_brain_get_identity,
    "brain_upsert_identity": op_brain_upsert_identity,
    "brain_consolidate": op_brain_consolidate,
    "brain_counts": op_brain_counts,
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
