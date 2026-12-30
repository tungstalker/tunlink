# TunLink Workspace Rules

## Mandatory Release & GitHub Auto-Update Rule

1. **Always Bump Version After Any Code/Feature/Fix Change**:
   - Before finishing any task that modifies TunLink source code, UI, config, or assets, ALWAYS increment the version number (e.g. patch `v5.18.41` -> `v5.18.42`) cleanly via `node scripts/bump-version.mjs <x.y.z|patch>` so **all three** stay in sync:
     - `package.json` (`"version"`)
     - `src/server.mjs` (`let APP_VERSION = '...'`)
     - `public/index.html` (`#login-version` and `#badge-version`)
2. **Verify Tests Before Pushing**:
   - Run relevant `node --test tests/*.test.mjs` suites and syntax checks (`node --check`) after the version bump and ensure all pass.
3. **Commit & Push to GitHub (`origin/main`)**:
   - Stage only legitimate project files (NEVER commit `data/`, vault files, keys, tokens, `.env`, or local credentials).
   - Commit using the standard TunLink release message format:
     `vX.Y.Z: <concise summary of changes>`
   - Push immediately to `origin main` (`git push origin main`) so all connected TunLink machines in the swarm can auto-update to the new version.

## TunLink Core Autonomy & Safety Rule (Constitution)

1. **Autonomy on Install**: TunLink nodes ship with autonomous defaults enabled (4-engine auto-switching, dynamic context, SSD/HDD hot-cold cache tiering, 10m GPU idle cool-down, durable task leases, and sandboxed post-task evolution).
2. **Security & Secrets**: Never leak, commit, exfiltrate, or modify secrets, `.env`, vault/key files, `src/auth.mjs`, `src/secret-guard.mjs`, `src/owner-sovereignty.mjs`, or `src/tunlink-rules.mjs`.
3. **Zero Data Loss**: Never delete user data, `data/`, backups, databases, or model stores without explicit human confirmation.
4. **Zero Hardware/OS Harm & Guarded Evolution**: Respect GPU cool-down, `GAMING`/`HEAVY_GPU` eviction, low-RAM/VRAM guards, and SSD TBW limits. Self-evolution runs only when `IDLE` inside isolated sandboxes and requires human/Telegram approval before promoting core code or core prompts.
5. **Hard 80% OS Disk Cap Rule**: The **80% ceiling** (`OS_DISK_HARD_CAP_PERCENT = 80`) applies strictly to the **OS disk (`/`)** (including blocking writes to unmounted mountpoints that fall back onto `/`) to prevent OS freezes and `failed to start gdm.service`. Dedicated model storage drives (`HDD 2TB`, `SSD 120GB`) are NOT capped at 80% and use their normal `minReserveGb` headroom. Clean stale `.tmp` files and runaway Xorg logs proactively.

## Modular Architecture & Self-Evolution Rules

- **Layer 1 (Frozen Kernel):** `src/auth.mjs`, `src/brain-vault.mjs`, `src/control-acl.mjs`, `src/config.mjs`, `src/atomic-fs.mjs`, `src/dev-worktree.mjs`, `src/host-first-updater.mjs`, `src/arch-link.mjs`, `src/help-requests.mjs` — forbidden for Local AI self-modification; manual owner approval only.
- **Layer 2 (Modular Domain):** Single `index.mjs` entrypoint per domain; forbid external deep-imports; target ≤ 400 LOC for new/refactored files; one-way deps `channels -> orchestrator -> (routing, runtime, brain, mesh) -> core`.
- **Layer 3 (Hot-Evolvable):** Prompts, Skills, Connectors, Routing weights, MCP Memory — prioritize self-evolution here before modifying core code. User-specific prompts/tasks/optimizations live strictly inside `custom-modules/` (never overwrite core source); Source Evolution requires `owner_dev_mode: true`.
- **Mandatory AI Rules:** Prefer shrinking/reusing existing code before creating new files; after code edits, run `node scripts/check-boundaries.mjs` and `node --test tests/smoke-architecture.test.mjs`.

### Contract-First Parallel Swarm Rule

- Every parallel batch that dispatches **code + test** tasks simultaneously across Swarm workers **MUST** include an explicit shared **Interface Contract** inside every worker prompt covering: exact module path/exports, method signatures, input/output shapes, and error codes (`code`, `statusCode`).
- Do **not** dispatch implementation and unit tests in parallel without that contract (prevents hallucinated method names and wasted rework).

## macOS Support & Operations Playbook

- Whenever diagnosing, editing, updating, or testing TunLink on **macOS (Apple Silicon / Intel)**, read [docs/MACOS_AI_GUIDE.md](docs/MACOS_AI_GUIDE.md) first.
- Key macOS invariants:
  - **Attach-first Splash/oMLX**: Never kill user-managed engines (`managed_by_tunlink=false`); 30s background inspect syncs newly started Splash engines to the Hub automatically.
  - **WKWebView (`TunLink.app`)**: Never rely on `window.prompt()` or `window.open()` after `await`; always use `openPairKeypadModal` or `window.__TUNLINK_DESKTOP__.openExternal()`.
  - **Fast-update & Atomic App Swap**: Keep `NO_DESKTOP_CHANGES` fast restarts (Node-only), use `src/macos-app-updater.mjs` for `.app` changes, and respect `notifyPeerVersion` unpushed-Host backoff (`--no-tags`).
  - **Non-interactive OS calls**: Never invoke interactive `sudo` or touch TCC-protected folders (`~/Downloads`) from background commands; use `src/macos-node.mjs` helpers.
