# TunLink Self-Evolution Standard

Standardized safety, capability-routing, verification, and release protocol governing autonomous evolution (`TunLink-Dev` → `TunLink`).

## 1. Three Protection Zones

| Zone | Scope | Policy |
| :--- | :--- | :--- |
| **Zone 0 — Frozen / Boot Kernel** | **9 Layer-1 Kernel**: `src/auth.mjs`, `src/brain-vault.mjs`, `src/control-acl.mjs`, `src/config.mjs`, `src/atomic-fs.mjs`, `src/dev-worktree.mjs`, `src/host-first-updater.mjs`, `src/arch-link.mjs`, `src/help-requests.mjs`<br>**3 Constitution**: `src/secret-guard.mjs`, `src/owner-sovereignty.mjs`, `src/tunlink-rules.mjs`<br>**8 Boot/Core**: `src/launcher.mjs`, `src/safe-mode-http.mjs`, `src/updater.mjs`, `src/macos-app-updater.mjs`, `src/server.mjs`, `src/swarm.mjs`, `scripts/bump-version.mjs`, `scripts/check-boundaries.mjs`<br>**State/Non-code**: `.tunlink/`, `.worklog/`, `graphify-out/`, `data/`, `.env`, keys/vaults | Hard-blocked (`FROZEN_KERNEL_LOCKED`, `CONSTITUTION_LOCKED`, `BOOT_CORE_LOCKED`, `NON_CODE_STATE_LOCKED`). Manual owner approval only. |
| **Zone 1 — 24h Owner-Fix Shield** | Any file touched by a non-`TunLink Dev batch release` commit in the last 24 hours (`collectRecentOwnerProtectedFiles`) | Excluded from autonomous scan/plan/redirect unless explicitly targeted by the owner. |
| **Zone 2 — Autonomous Sandbox** | Layer-2/3 modules (`src/routing/`, `src/orchestrator/`, `src/evolution/`, `src/routes/`, `src/runtime/`, `src/engines/`, `hub/`, `ledger/`, `public/`, `tests/`) | Editable only inside isolated git worktrees; paired `src/<p>.mjs` ↔ `tests/<p>.test.mjs` cooldown applies together. |

## 2. Model Intelligence Capability Tiers (S / A / B / C)

Parameter parsing (`parseModelParamsBillions`) strips active MoE suffixes (`A3B`, `A7B`, `A22B`) so `35BA3B` resolves to **35B** (never 3B).

| Tier | Models | `plan` | `code` | `reactFix` | `review` | `veto` | `scout` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **S** | Cloud APIs & local `>= 24B` (e.g. Mac Mini 35B/95B) | Yes | Yes | Yes | Yes | Yes | Yes |
| **A** | Local `12B–23B` (e.g. RTX 3080 14B) | Yes | Yes | Yes | Yes | Yes | Yes |
| **B** | Local `6B–11B` (e.g. RTX 3060 7B) | No | No | No | Yes | No | Yes |
| **C** | Local `< 6B` (e.g. 3B/4B) | No | No | No | No | No | Yes |

- Critic panel caps at **2 Tier S/A reviewers** (`canVeto: true`) to minimize Hub contention and eliminate low-tier false vetoes.
- When all deterministic gates pass, a single Tier S/A `major` disagreement against an approving peer (or a hallucinated `deep-import`/`circular import`/`syntax error` claim) is downgraded to a warning rather than rejecting a verified fix.

## 3. Five-Gate Verification Pipeline

Every autonomous patch (worktree verification AND pre-push batch release) must pass all 5 gates:

1. **Syntax & Structural Integrity**: `node --check` on changed JS/MJS, JSON validation, inline HTML `<script>` syntax check, and Layer-2 `<= 400 LOC`.
2. **Architecture Boundaries**: `node scripts/check-boundaries.mjs --strict` (0 deep-imports, 0 circular imports).
3. **ESM Domain Boot-Import Smoke**: When any `src/` file changes, dynamically imports existing domain barrels (`src/routes/index.mjs`, `src/routing/index.mjs`, `src/orchestrator/index.mjs`, `src/evolution/index.mjs`, `src/runtime/index.mjs`, `src/engines/index.mjs`) in a clean Node process.
4. **Recursive & Domain-Wide Unit Tests**: Uses recursive `listTestFilesRecursive()` (never shallow `readdir`) to run:
   - Core guards (`tests/smoke-architecture.test.mjs`, `tests/control-acl.test.mjs`, `tests/swarm-reap-stale.test.mjs`, `tests/tunlink-dev-summary.test.mjs` on release),
   - Every test matching changed file stems across all nested folders,
   - Every test inside each touched domain directory (`tests/<domain>/*.test.mjs`).
5. **Honesty & Security Shield**: `auditPatchHonesty`, `findUndefinedAddedRefsInDiff`, `scanTextForSecrets`, and `scanPatchForSecurityThreats`.

## 4. Safe Release & Quarantine

- **Poison-Batch Quarantine**: `executeBatchGithubRelease` returns `droppedTaskIds` on `VERIFY_FAILED`, `NOTHING_TO_COMMIT`, `EMPTY_DIFF`, `SECRET_DETECTED`, `SECURITY_SHIELD_BLOCKED`, `NO_PATHS`, and `BLOCKED_PATH` so one failing task never deadlocks the release queue.
- **No Double-Timeout Cascades**: Direct `directBaseUrl` timeouts fail fast instead of cascading into a second 95s Hub relay timeout.
- **Host-First & Safe-Mode Recovery**: Version bumps sync `package.json`, `src/server.mjs`, and `public/index.html`; `launcher.mjs` keeps port `:48788` in Safe-Mode on boot crash with one-click rollback (`POST /api/safe-mode/rollback`).
