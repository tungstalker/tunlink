# TunLink Overnight Autonomous Evolution Report

**Date:** 2026-12-18  
**Branch:** `auto-evolve-ecosystem-20261218`  
**Release Version:** `v5.24.98` -> `v5.24.99`  
**Host Environment:** Ubuntu 24 (`Linux tungstalker-ubuntu24`, Node `v20.18.0`, 4 CPU cores, 11 GiB RAM, NVIDIA GeForce GTX 1050 4096 MiB VRAM)

---

## 1. Git Branch & Commit Summary

| Commit | Message |
| :--- | :--- |
| `0d0e33c` | `feat(power): add host power-manager with sleep inhibitor, screen-off timer, API & UI` |
| `1e4d234` | `feat(optimizer): add semantic/exact response cache, prompt compression, tiered routing & VRAM slot guard` |
| `4ca4992` | `feat(ledger): add Ed25519-signed CRDT swarm ledger with outcome pricing and map-reduce splits` |
| `9f47a44` | `feat(protocols): add WS event hub, ai-node discovery manifest, MCP ecosystem tools & overnight protocol test suite` |
| *(release)* | `v5.24.99: autonomous power manager, token optimizer, CRDT swarm ledger & multi-protocol suite` |

---

## 2. Power & Display Manager Status

- **Detected Session:** `XDG_SESSION_TYPE=wayland`, `XDG_CURRENT_DESKTOP=ubuntu:GNOME`, `WAYLAND_DISPLAY=wayland-0`, `DISPLAY=:0`.
- **Keep-Awake Mechanism:** `src/power-manager.mjs` (`PowerManager`) spawns `systemd-inhibit --what=sleep --who=TunLink --why="Autonomous AI Node Active" --mode=block sleep infinity` (explicitly omits `idle` so display blanking continues normally). Cross-platform stubs included for Windows (`SetThreadExecutionState(0x80000001)`) and macOS (`caffeinate -i`).
- **Screen-Off Timer:** Default `screenOffSeconds = 300` (5 minutes), persisted atomically in `data/power-manager.json` and applied via `gsettings set org.gnome.desktop.session idle-delay <seconds>` + `sleep-inactive-ac-type 'nothing'` on GNOME (or `xset +dpms` / `xset dpms` on X11). Immediate blanking supported via `gdbus` (`org.gnome.ScreenSaver.SetActive true`) on GNOME Wayland and `xset dpms force off` on X11.
- **API & UI Wiring:** `GET`/`POST /api/v1/system/power` exposed in `src/server.mjs` and `src/slots.mjs`; controls wired into `public/index.html` (`#power-manager-row`) and `public/app.js`.
- **Audit Fix:** Baseline audit (`systemd-inhibit --list`) found **23 leaked orphan `systemd-inhibit` processes** from earlier `src/power-guard.mjs` runs because `PowerGuardManager` lacked a `process.once('exit')` cleanup hook. Both `src/power-guard.mjs` and `src/power-manager.mjs` now register/unregister process exit cleanup hooks and terminate children cleanly on `SIGINT`/`SIGTERM`.

---

## 3. Before vs. After Metrics

| Metric | Before (Baseline) | After | Notes |
| :--- | :--- | :--- | :--- |
| **Inference / Cache Hit Latency** | `8,882 ms` (Ollama `qwen2.5:3b` cold-load + eval `177 ms`) | `0.282 ms` (exact cache hit) / `0.247 ms` (semantic cache hit) | Zero upstream call on `HIT-EXACT` / `HIT-SEMANTIC` |
| **Cached Request Token Cost** | `37+` tokens (`35` prompt + `2` eval on tiny prompt) | `0` tokens (`usage.total_tokens === 0`) | 100% token elimination on repeated/near-identical queries |
| **Multi-Turn Prompt Size** | `323` est. tokens (sample 14-msg + dup system prompt) | `208` est. tokens | `115` tokens saved (`35.6%` reduction) via system dedup + whitespace cleanup + history compaction |
| **Live Server Memory (PID 3201402)** | `233,828 KB` RSS (`2.0%` RAM) | `236,576 KB` RSS (`2.0%` RAM, untouched live process) | New optimizer/cache bounded at `500` entries / `10 MiB` max |
| **4GB VRAM Concurrency Guard** | Static semaphore (`6` concurrent calls) | `DynamicSlotQueue`: heavy concurrency capped at `1` under `< 1500 MiB` free VRAM + model-affinity queue ordering | Prevents GPU OOM & model load/unload thrashing |

---

## 4. Multi-Protocol & Economics Test Results

All **36 tests across 6 test suites** executed via `node --test` and passed (`36/36`, `0` failures):

| Capability / Protocol | Verification Scope | Result |
| :--- | :--- | :--- |
| **Power & Display Manager** (`src/power-manager.mjs`) | Real Linux `systemd-inhibit --what=sleep` spawn + PID liveness + exit cleanup; GNOME Wayland `gsettings`/`gdbus`, X11 `xset dpms`, Win32/macOS specs; `/api/v1/system/power` | **PASS** |
| **OpenAI REST & SSE** (`/v1/models`, `/v1/chat/completions`) | 10 concurrent REST + 5 concurrent SSE streaming requests + existing gateway failover/round-robin tests | **PASS** |
| **WebSocket Event Hub** (`src/ws-events.mjs`, `/ws/events`) | 5 concurrent pure-Node RFC 6455 clients: subscribe, `task.bidding` broadcast, ping/pong, clean close (`0` leaked clients) | **PASS** |
| **MCP JSON-RPC** (`src/studio-products.mjs`, `/v1/mcp`) | `initialize`, `tools/list`, `tunlink_system_power`, `tunlink_node_capabilities`, `tunlink_ledger_quote`, `-32601` guard, plus all existing Studio MCP tests | **PASS** |
| **Capability Manifest** (`/.well-known/ai-node.json`) | Live GPU/VRAM, loaded models (`qwen2.5:3b`, `ling-3.0-tiny:latest`), physical cost floor, cache reliability, and power state | **PASS** |
| **Token Optimizer & Slots** (`src/token-optimizer.mjs`, `src/slot-manager.mjs`, `src/autonomous-router.mjs`) | Exact/semantic 0-token cache hits, >30% prompt compression preserving code fences, `light`/`heavy` tier routing, `DynamicSlotQueue` VRAM cap | **PASS** |
| **Fair Economy & CRDT Ledger** (`src/ledger.mjs`, `/api/v1/ledger/*`) | Outcome-to-cost kWh floor pricing, 4-wallet Ed25519 Map-Reduce split (`sum(payouts)+fee === lockedAmount`), tampered/forged entry rejection, offline partition bidirectional `merge()` commutativity & idempotency | **PASS** |

---

## 5. Bottlenecks Discovered & Recommended Next Steps

1. **4 GB VRAM Saturation on GTX 1050:** Only ~1.0 GiB VRAM is free while `llama-server` / desktop compositor run. `DynamicSlotQueue` caps heavy jobs at `1` and prefers model affinity; keep `qwen2.5:3b` as the default `light` tier model and offload `heavy` reasoning to peers or cloud APIs when `vramFreeMb < 1500`.
2. **Pre-existing Orphan `systemd-inhibit` Processes:** 23 legacy `power-guard` inhibitors from earlier runs remain owned by previous server restarts; restarting the live TunLink service once (manually after reviewing this report) will pick up `v5.24.99` with the new exit cleanup hooks and `PowerManager` / WS / Ledger / Manifest routes.
3. **Pre-existing Dirty Workspace Files Left Untouched:** `docs/USER_GUIDE.md` (modified) and `scripts/gpu-fan-group.html`, `scripts/patch-gpu-fan-4.mjs` (untracked) were present before this session and intentionally excluded from all commits.
4. **Suggested Next Steps:**
   - Restart the live TunLink daemon to activate `v5.24.99` endpoints (`/.well-known/ai-node.json`, `/ws/events`, `/api/v1/system/power`, `/api/v1/ledger/*`).
   - Optionally wire periodic peer `POST /api/v1/ledger/crdt/merge` gossip into `swarmAlliance` background sync so distributed Swarm nodes reconcile CRDT ledger snapshots automatically.
