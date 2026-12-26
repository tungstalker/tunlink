# TunLink Overnight Evolution Memory — 2026-12-26

## Checkpoint Summary
- **Release**: `v5.25.74` (bumped from `v5.25.73`)
- **Session Window**: 2026-12-26 13:35 → 13:45 (+07:00)
- **Swarm Status**:
  - `node-679f1574` (`tun-ubun-3080`, 24GB VRAM RTX 3080+3060, 62GB RAM): `ollamaNumCtx: 65536`, `chatContextMessages: 40`, `flashAttention: "1"`, `kvCacheType: "q8_0"`, `hostSensor: { lightTierMaxCtx: 65536, fullTierMaxCtx: 131072 }`
  - `node-9888bc6c` (`tungstalker-ubuntu24`, 4GB VRAM GTX 1050, 11.1GB RAM, CLIs: `agy, opencode, gemini, openclaw, hermes`): `ollamaNumCtx: 32768`, `chatContextMessages: 32`, `flashAttention: "1"`, `kvCacheType: "q8_0"`
  - Verified live dual-machine collaboration:
    - Remote **Antigravity (`agy`)** on `tungstalker-ubuntu24` answered via `POST /api/ai-bus/ask` (`engine: "agy"`, `28.3s`, `ok: true`, `Gemini Neon (Low)`).
    - Parallel **Swarm Fan-Out** (`evo-sprint-1`) succeeded `2/2` (`tungstalker-ubuntu24` `qwen2.5:3b` light CSS draft + `tun-ubun-3080` `Qwen4-35B-A3B` heavy tool matrix).
  - Disk check: `/` 50GB free (77%), `/mnt/Games_NVMe` 35GB free (93% — clean before pulling huge models!).
  - VM readiness: Docker running (7 containers), `qemu-system-x86_64 8.2.2` installed.

## Completed Changes (`v5.25.74`)
1. **White-on-white `<select>` contrast fix** (Video Studio screenshot & global):
   - `public/products.css`: `color-scheme: dark`, `appearance: none` + inline SVG chevron, explicit `#0b1220` / `#f8fafc` on `.studio-select` & `select option`, focus ring.
   - `public/style.css`, `public/chat.css`, `public/theme.css`, `public/discover-models.css`: dark/light explicit `select` & `option` contrast guards.
2. **Compact UI & AI Swarm Machine Picker**:
   - `public/app.js`, `public/style.css`, `public/theme.css`: replaced long stacked machine cards in `#tab-ai` with compact `.ai-node-picker-grid` (icon + status dot + name + `⭐ Máy này` + compact specs/model/ctx). Defaults to local host (`isSelf === true`). Clicking any machine displays only that machine's config with 4 engine tabs (`Ollama | Strata | Basalt | Magnitude`) + context quick-presets (`32K/64K/128K/256K`).
   - `public/index.html`: collapsed heavy secondary drawers (`#project-harness-card`, `#obsidian-vault-card`, `#ap-account-form-details`) by default.
3. **Larger Context & Multi-Machine Cooperative Load Sharing**:
   - `src/config.mjs`: default `chatContextMessages` 16 → 32.
   - `src/server.mjs` & `src/local-autoconfig.mjs`: raised max `chatContextMessages` 60 → 120.
   - `src/capability-routing.mjs`: upgraded `parseModelContextLimit()` for modern long-context families (`qwen4/qwen3/qwen2.5/gemma3/gemma4/deepseek-r1/llama3.3/llama4/mistral-small3/phi4`).
   - `src/host-sensor.mjs`: high-VRAM (`>=16GB`) workstations preserve up to `65536` ctx in `ACTIVE_LIGHT` when no explicit smaller override is set.
   - `src/task-decomposer.mjs`: `multiNode: true` lowers decomposition threshold (`180` chars), recognizes Vietnamese/English multi-clause conjunctions (Unicode-safe, fixed `\b` before `đ`), tags each part `light`/`heavy`.
   - `src/swarm.mjs`: load- and weight-aware multi-node map-reduce distribution + `cooperativeSwarmRule` in `plannerSystem` + `buildToolRecommendationsPromptBlock()` injection.
4. **Lightweight GitHub Alternative Tools ("Sản phẩm khác") & Automated Benchmark Scoring**:
   - New `src/tool-benchmarks.mjs`: catalog (`sculta`, `sculptgl`, `typst`, `d2`, `mermaid-cli`, `marp-cli`, `resvg`, `imagemagick`, `yt-dlp`, `ffmpeg`, `edge-tts`, `sox`, `cli-anything`), deterministic 0–100 / S–D scoring, real smoke-test runner, 1–5★ rating, category leaderboard, AI planner prompt injection.
   - `tools_manifest.json`: added zero-sudo multi-OS 1-click installs for `sculta`, `typst`, `d2`, `marp-cli`, `yt-dlp`.
   - `src/studio-products.mjs`: merged catalog & benchmark scores, added MCP tools `tunlink_benchmark_tools` & `tunlink_recommend_tool`.
   - `src/server.mjs`: added `GET /api/studio/tool-benchmarks`, `POST /api/studio/tool-benchmarks/run`, `POST /api/studio/tool-benchmarks/rate`, enriched `/api/studio/tools-catalog`.
   - `public/products.html`, `public/products.js`, `public/products.css`: added category filter pills, `🏆 Chấm điểm tất cả`, `🧪 Test`, `↪ Thay:` badge, score/latency badge, 1–5★ rating stars.

## Live Installed & Benchmarked Tools (`data/tools/`)
| Tool | Category | Replaces | Score | Latency | Notes |
|---|---|---|---|---|---|
| `sculta` (`sculta-3d` 0.5.1 WASM) | 3D & CAD | Blender 3D (code/parametric) | **100/100 [S]** | 104ms SVG / 16.26ms PNG | Real `box(2,1.5,1)` rendered 7.6KB PNG (`WT=ok`, MCP-native) |
| `typst` (0.15.1) | Docs & Slides | LaTeX / Word / InDesign | **92/100 [S]** | 80ms | Real `.typ` → `.pdf` compiled (12 KB) |
| `d2` (v0.12.0) | Diagrams | Visio / Draw.io | **92/100 [S]** | 28ms | Real `.d2` → `.svg` rendered |
| `yt-dlp` (2026.12.12) | Video | GUI media downloaders | **88/100 [A]** | 358ms | Standalone binary |
| `ffmpeg`, `edge-tts`, `marp-cli` | Video/Audio/Docs | Premiere/TTS/PowerPoint | Not yet installed | — | Honest `ok=false` until installed |

## Sprint 2 Update (`v5.25.75`)
- **Dual-Antigravity review**: `tungstalker-ubuntu24` (`agy`, `Gemini Neon (High)`, 35.3s) confirmed `qwen2.5-coder:3b` (~1.9GB disk, 2.5–3.0GB VRAM) fits GTX 1050 4GB with zero CPU offload, and flagged 4 edge cases for the Section Pill Navigator (direct-child scan, CSS non-unmount hide, `resize` event for charts, sticky horizontal scroll + sessionStorage).
- **VM Sandbox Optimization & Live Multi-OS Test**:
  - `src/vm-manager.mjs`: parallelized `detectHostVmCapabilities()` via `Promise.all` + 15s cache (`invalidateVmCapabilitiesCache()`). Latency dropped from **>5000ms timeout → 60ms first / 0ms cached**.
  - Created & tested real **Alpine Linux 3.20** sandbox VM (`alpine-tunlink-test`, Docker `alpine-lite`), ran `cat /etc/os-release && uname -a` inside it (`NAME="Alpine Linux"`), then stopped it cleanly.
- **Compact Multi-Page Section Pill Navigator & Cooperative Badge**:
  - `public/app.js`, `public/style.css`, `public/theme.css`: added `initCompactTabSectionPills()` (`.tl-sec-nav-bar`, `.tl-sec-pill`, `.tl-sec-hidden`) on tall tabs (`tab-security`, `tab-cloud`, `tab-watchdog`, `tab-audit`, `tab-workflow`, `tab-model-lab`, `tab-ecosystem`) + `🤝 Chia tải đa máy: BẬT (N máy)` badge in `#ai-swarm-load-banner`.
- **Expanded Toolkit (`resvg`, `ffmpeg`, `marp-cli`) — 7/8 Real Benchmarks Passed**:
  | Tool | Category | Replaces | Score | Latency | Status |
  |---|---|---|---|---|---|
  | `sculta` (`sculta-3d` 0.5.1 WASM) | 3D & CAD | Blender 3D (code/parametric) | **100/100 [S]** | 96ms SVG / 15.66ms PNG | Installed & Verified |
  | `resvg` (0.51.0) | Vector SVG→PNG | Inkscape CLI | **95/100 [S]** | 15ms | Installed & Verified |
  | `d2` (v0.12.0) | Diagrams | Visio / Draw.io | **92/100 [S]** | 33ms | Installed & Verified |
  | `typst` (0.15.1) | Docs & Slides | LaTeX / Word / InDesign | **88/100 [A]** | 162ms | Installed & Verified |
  | `yt-dlp` (2026.12.12) | Video | GUI media downloaders | **88/100 [A]** | 388ms | Installed & Verified |
  | `ffmpeg` (N-130785) | Video / Audio | Premiere / DaVinci CLI | **88/100 [A]** | 27ms | Installed & Verified |
  | `marp-cli` (v4.5.1) | Slides | PowerPoint / Keynote | **84/100 [A]** | 197ms | Installed & Verified |
  | `edge-tts` | Audio / TTS | Voiceover Studio | Pending | — | Needs `sudo apt install python3.12-venv` (or `pipx`) |

## Wave 1 Overnight Update (`v5.25.76`)
- **Fixed all 3 baseline test failures**: `tests/auto-client-validation-400.test.mjs` (`60 -> 120`), 4-way version sync across `package.json`, `src/server.mjs`, `public/index.html` (`#login-version`, `#badge-version`).
- **4GB Peer Context Cap Fixed** (`src/host-sensor.mjs`, `src/server.mjs`): added `configuredNumCtx` sync so `tungstalker-ubuntu24` preserves up to `32768` ctx in `ACTIVE_LIGHT` when external VRAM is low (plus Unit Test Case 6).
- **Both New Coding Models Verified Live**:
  - `tun-ubun-3080`: `qwen2.5-coder:7b` (`ok=true`, `7018ms` cold, `5689 MiB` VRAM on RTX 3060, RTX 3080 completely free `11922 MiB`).
  - `tungstalker-ubuntu24`: `qwen2.5-coder:3b` pulled & live!
- **Multi-OS Sandbox VMs Verified (Docker)**:
  - `alpine-tunlink-test` (`Alpine Linux 3.20`) — created, exec'd, stopped.
  - `node-tunlink-test` (`Debian GNU/Linux 12 bookworm` + `Node v20.20.2`) — created, exec'd, stopped.
- **12/12 Lightweight Tools Installed & Benchmarked (`data/tools/`, zero-sudo)**:
  | Tool | Category | Replaces | Score | Latency |
  |---|---|---|---|---|
  | `sculta` (`0.5.1 WASM`) | 3D & CAD | Blender 3D (code/parametric) | **100/100 [S]** | 98ms |
  | `resvg` (`0.51.0`) | Vector SVG→PNG | Inkscape CLI | **95/100 [S]** | 23ms |
  | `jq` (`1.8.2`) | Data & JSON | GUI JSON tools | **95/100 [S]** | 17ms |
  | `typst` (`0.15.1`) | Docs & Slides | LaTeX / Word | **92/100 [S]** | 78ms |
  | `d2` (`v0.12.0`) | Diagrams | Visio / Draw.io | **92/100 [S]** | 29ms |
  | `edge-tts` (`7.4.2`) | Audio / TTS | Voiceover Studio | **92/100 [S]** | 139ms |
  | `pandoc` (`3.15`) | Docs Convert | MS Office / LibreOffice | **92/100 [S]** | 17ms |
  | `duckdb` (`v2.0.1`) | Data & SQL | Excel / Tableau | **92/100 [S]** | 38ms |
  | `sharp-img` (`0.35.6`) | Raster Image | GIMP / Photoshop (batch) | **92/100 [S]** | 57ms |
  | `yt-dlp` (`2026.12.12`) | Video | GUI downloaders | **88/100 [A]** | 374ms |
  | `ffmpeg` (`N-130785`) | Video / Audio | Premiere / DaVinci CLI | **88/100 [A]** | 47ms |
  | `marp-cli` (`v4.5.1`) | Slides | PowerPoint / Keynote | **84/100 [A]** | 190ms |

## Wave 2 Overnight Update (`v5.25.77`)
- **Local AI Swarm Fan-Out (`overnight-w2`)**: 2/2 OK in 21s (`331` local tokens, 0 cloud tokens) — `tungstalker-ubuntu24` drafted Sculta DSL hints, `tun-ubun-3080` prioritized Wave 3 reliability checks (failover, auto-update rollback, Mobile PWA offline).
- **Studio App Strips & Workspaces Upgraded**:
  - `src/studio-products.mjs`: switched `detectLocalStudioApps()` to `buildToolProcessEnv()` and added 9 lightweight probes (`sculta`, `resvg`, `sharp-img`, `yt-dlp`, `typst`, `d2`, `duckdb`, `jq`, `pandoc`) so all `data/tools/` installs appear green!
  - `public/products.html` & `public/products.js`: added `🪨 Sculta 3D Pipe DSL` mode + `Test Sculta 3D` / `Test resvg SVG→PNG` in Game & 3D Studio, `yt-dlp` / `Sharp WebP` presets in Video Studio, and `DuckDB SQL` / `jq JSON` / `Typst/D2/Pandoc` presets in Ops Studio.
- **VRAM Pressure Early-Warning**: enriched `/api/ai-bus/telemetry` (`vramGb`, `vramFreeGb`, `vramPressurePct`, `vramAlert`) and displayed `⚠️ VRAM XX%` in `#tab-ai` machine picker & load banner.
- **CSS Contrast Sweep**: added `color-scheme: dark` + dark `option` guards in `public/alliance.css`, `public/hub.css`, and `public/worklog-daily.css`.
- **3rd Multi-OS Sandbox VM Verified**: `ubuntu-tunlink-test` (`Ubuntu 24.04.5 LTS`, `x86_64`) created, exec'd, stopped cleanly in 11s.

## Wave 3 Overnight Update (`v5.25.78`)
- **Local AI Swarm Fan-Out (`overnight-w3`)**: 2/2 OK in `11.0s` (`358` local tokens, `0` cloud tokens).
- **Studio App Probe Cache**: `detectLocalStudioApps()` now caches for 15s (`invalidateLocalStudioAppsCache()`).
- **5/5 Real Cross-Tool Lightweight Pipelines MCP (`tunlink_run_lightweight_pipeline` + `POST /api/studio/tool-benchmarks/pipeline`)**:
  - `sculta_render`: `ok=true`, `7,780 B` PNG (`238ms`)
  - `d2_to_webp` (`d2 -> resvg -> sharp-img`): `ok=true`, `1,636 B` WebP (`81ms`)
  - `typst_pdf`: `ok=true`, `7,521 B` PDF (`68ms`)
  - `pandoc_html`: `ok=true`, `68 B` HTML (`120ms`)
  - `duckdb_sql`: `ok=true`, `16 B` JSON (`33ms`) + SQL file-write/extension guardrail.
- **Browser Visual UI Check (verified live via browser subagent)**:
  - `/products/video`: **FIXED** — `<select id="video-node-select">` confirmed dark navy background with crisp light text (no white-on-white!).
  - `/ai`: Caught & **FIXED** real duplicate `⭐ Máy này` bug (remote Hub roster relayed its own `isSelf: true`, causing `tungstalker-ubuntu24` to be auto-selected instead of `tun-ubun-3080`!). Fixed via `localSelfNodeId` / `isTrulySelf()` in `public/app.js`, wrapped `.ai-node-pill-top` so names don't clip sharply, and wrapped `#ai-cluster-routing-card .form-row`.

## Wave 4 Overnight Update (`v5.25.79`)
- **Cron schedule cancelled** (`task-496` killed) per user directive: replaced timer polling with **true event-driven Swarm → Antigravity callback loop**!
- **Fixed `language_server` vs `agentapi` subcommand bug** (`src/antigravity-bridge.mjs`): added `buildAgentApiArgs()`, prioritized `~/.gemini/antigravity/bin/agentapi`, and formatted multi-node `results[]` fan-out summaries.
- **Wired event-driven callbacks** (`src/swarm.mjs`, `src/server.mjs`): `submitChatRequest` accepts `callback`, `onJobFinished` immediately calls `antigravityBridge.notifyAntigravity()`, `POST /api/ai-bus/swarm` supports `async: true` + callback, and added dedicated `POST /api/antigravity/dispatch-swarm`.

## Wave 5 Overnight Update (`v5.25.80`) — Event-Driven Callback Verified!
- **Swarm → Antigravity Callback (`agytask-a8050d07e9`) woke this conversation in `20.9s` (`2/2 OK`, `464` local tokens, ZERO cron/timers!)**.
- **Implemented Swarm's #1 finding — Staggered Rolling Update Broadcast** (`src/server.mjs`): replaced simultaneous `await Promise.all(tasks)` with rolling batches (`rolling: true`, `maxConcurrent: 1`, `staggerMs: 1200`) to prevent full-cluster downtime.
- **Model Lab Overflow Guard** (`public/model-lab.css`): added `min-width: 0` + `overflow-wrap: anywhere` on `.mlab-job-top` & `.mlab-job-meta` to prevent long model/node text overflow.

## Wave 6 Callback Resilience Fix (`v5.25.81`)
- **Root cause of silent Wave 6 task (`agytask-fa7edab7b9`)**: local `:48788` auto-reloaded to `v5.25.80` 12s after dispatch because `updater`/`autoPush` only checked `busyState.busy` (ignoring active `antigravityBridge` tasks & `swarm` work), `updater` didn't record `_pendingStaleRestart` when busy, and `AntigravityBridgeManager` had no `resumeSpec`, `onTaskSettled`, or startup orphan recovery.
- **Fixes**:
  - `src/antigravity-bridge.mjs`: added `hasActiveTasks()`, `getActiveTaskCount()`, `setOnTaskSettled()`, `_executeTask()`, `resumeSpec` persistence, `recoverInterruptedTasks()`, single retry on transient `agentapi:send-message` failures, and status telemetry (`activeTaskCount`, `runningPersistedCount`, `lastCallbackOk`, `lastCallbackAt`).
  - `src/updater.mjs`: added `_pendingStaleRestart` deferral & drain in `scheduleLoop()` and `onTaskFinished()`.
  - `src/server.mjs`: added `isServerBusyForUpdate()` across `autoPush` & `updater`, wired `antigravityBridge.setOnTaskSettled(() => updater?.onTaskFinished?.())`, persisted `resumeSpec` on all 3 async dispatch routes, added `POST /api/antigravity/recover`, and scheduled startup `recoverAntigravityTasks()` 6s after listen.

## Wave 6→7 Swarm Hardening (`v5.25.82`)
- **Idle Load & False Rebalance Fix** (`src/capability-routing.mjs`): idle nodes (`activeCount === 0 && queueDepth === 0`) now report `load: 0` without historical latency inflating load or triggering false rebalance warnings.
- **Fan-Out Cross-Node Failover & Timeout** (`src/swarm.mjs`): `runParallelFanOut()` now wraps each subtask with `subtaskTimeoutMs`, logs start/failover messages on the bus, treats `ok === false` as error, automatically retries failed subtasks on another healthy peer (`failoverFrom`, `failoverCount`, `failedCount`).
- **Hard Task Timeout & Stalled-Task Watchdog** (`src/antigravity-bridge.mjs`, `src/server.mjs`): added `taskTimeoutMs`, late-resolve guard (`if (task.status !== 'running') return;`), `checkStalledTasks()`, `startWatchdog()`/`stopWatchdog()` wired to `server.listen` & `updater.onBeforeRestart`.
- **Live Bridge Status & Mobile `/ai` Layout** (`public/app.js`, `public/style.css`): `#ai-swarm-load-banner` now displays live `🤖 Antigravity: KẾT NỐI` / active count / last callback time + `♻️ Check Bridge` button, fixed idle pill severity, and added narrow-viewport responsive rules (`@media (max-width: 640px)`).

## Wave 7→8 Evolution (`v5.25.83`)
- **Long-Context Cap Fix** (`src/swarm.mjs`): raised `historyWindow` clamp in `getConversationContextUsage()` and `_runExecuteJobAsync()` from `60` (default `16`) to `120` (default `32`), matching `config.mjs` / `server.mjs` / `local-autoconfig.mjs`.
- **Callback Preview Cap** (`src/antigravity-bridge.mjs`): increased per-worker reply preview `700 → 1200` and total callback preview `2600 → 4200` so multi-node audits aren't truncated prematurely.
- **Studio Tools 1-Click Pipeline Try Bar & Benchmark Table** (`public/products.html`, `public/products.js`, `public/products.css`): added 5 1-click pipeline buttons (`sculta_render`, `d2_to_webp`, `typst_pdf`, `pandoc_html`, `duckdb_sql`) and a collapsible Benchmark Comparison Table.

## Wave 8→9 Overnight Resilience (`v5.25.84`)
- **4GB VRAM Concurrency Guard & Overflow** (`src/capability-routing.mjs`): `pickBalancedNodeForTask()` caps `<8GB` light nodes at `1` concurrent task (`>=8GB` at `2`) and automatically overflows extra `light` subtasks to spare `heavy` GPU nodes (`🌊 Light node bão hòa ... → san tải sang ...`), preventing overnight OOM/thrashing on GTX 1050 4GB while still keeping heavy GPUs shielded when light nodes have spare capacity.
- **Bounded Atomic Telemetry Log Rotation** (`src/swarm.mjs`): `recordDispatchTelemetry()` trims `data/swarm-dispatch.log.jsonl` atomically (`.tmp` + `renameSync`) to the newest `1000` lines when exceeding `512 KB`.

## Wave 9→10 Tool Expansion (`v5.25.85`)
- **Live proof of 4GB overflow cooperation**: Wave 9 (`agytask-5874497db7`, 2 `light` subtasks) automatically ran `w9-vm-audit` on `tungstalker-ubuntu24` (`25.5s`) and overflowed `w9-audio-cad-tools` to `tun-ubun-3080` (`34.3s`) in parallel!
- **Added 13th live lightweight GitHub tool — `oxipng` v10.2.1** (`oxipng/oxipng`, Rust static musl `1.1 MB` uncompressed, 0 dependency, lossless PNG optimizer): wired into `tools_manifest.json`, `src/tool-benchmarks.mjs`, `src/studio-products.mjs`, and installed/benchmarked in `data/tools/bin/oxipng`.

## Wave 10→11 Update (`v5.25.86`)
- **Added 14th live lightweight GitHub tool — `svgo` v4.1.0** (`svg/svgo`, zero-sudo SVG optimizer): wired into `tools_manifest.json`, `src/tool-benchmarks.mjs`, `src/studio-products.mjs`, installed in `data/tools/bin/svgo`, and live-benchmarked.
- **Compact Section Pill Bar & Card Density** (`public/style.css`): added 36px touch targets on `@media (max-width: 640px)` for `.tl-sec-pill` and tighter card padding (`12px 14px`) inside tabbed panes using `.tl-sec-nav-bar`.

## Wave 11→12 Pipeline & PolicyGate Update (`v5.25.87`)
- **2 New Optimizing Pipelines (`sculta_to_oxipng`, `d2_to_svgo`)** (`src/tool-benchmarks.mjs`, `src/studio-products.mjs`, `public/products.html`, `public/products.js`): returns real `beforeBytes`, `afterBytes`, `savedPct`, and `stages`, wired into MCP `tunlink_run_lightweight_pipeline` and `/products` 1-click try bar.
- **MCP PolicyGate Guards** (`src/tool-benchmarks.mjs`): caps pipeline `input` at `64 KB`, confines `outputPath` strictly inside `os.tmpdir()` or `DATA_DIR`, enforces `maxBuffer: 4MB`, and clamps `timeoutMs` (`1s–60s`).

## Wave 12→13 Watchdog Anti-Loop (`v5.25.88`)
- **Sliding-Window Circuit Breaker in `MeshWatchdog`** (`src/watchdog.mjs`): guards `restart-ollama`, `restart-tunnel`, `restart-apps`, `restart-tunlink` to `maxHealAttempts = 3` per `60 min` window (`canRunHealAction` / `recordHealAction`, bypassable with explicit `force: true`), logging a warning instead of causing infinite overnight restart loops.
- Added unit test `tests/watchdog-circuit-breaker.test.mjs`.

## Wave 13→14 Auto-Updater Lock Guard (`v5.25.89`)
- **Pre-flight Git Lock & Mid-Merge Guard** (`src/updater.mjs`): exported `inspectGitRepoLockState()` and invoked it inside `applyUpdateNow()` to fail fast on `MERGE_HEAD`/`REBASE_HEAD`/`rebase-merge`/`rebase-apply`/`CHERRY_PICK_HEAD` and fresh `.git/index.lock`, while safely auto-cleaning stale `index.lock` (`>= 5 min`).
- Added unit test in `tests/updater-dirty-guard.test.mjs`.

## Wave 14→15 Escalation Upgrade (`v5.25.90`)
- **Structured Abstain Detection & Unicode-Safe Vietnamese Matching** (`src/swarm-escalation.mjs`): fixed ASCII `\b` boundary bug for Vietnamese phrases (`không chắc`, `tái cấu trúc`, `nhiều file`, `toàn bộ dự án`), added `ABSTAIN_PATTERNS` (`NOT_FOUND`/`ABSTAIN`/`LOW_CONFIDENCE`, returning `abstained: true`), and exported `buildGroundedAbstainInstruction()`.
- **Tier 1.5 (`local-heavy`) Escalation**: `runEscalatedTask()` accepts optional `callHeavyLocalAiFn` to escalate low-confidence/abstained 3B–7B replies to a heavy Local AI node (e.g. 24GB/35B MoE) before consuming Web AI or cloud quota; added `'local-heavy'` counter in `getStatus().byTier`.
- Added unit tests in `tests/swarm-escalation.test.mjs`.

## Wave 15→16 Wiring (`v5.25.91`)
- **Wired Tier 1.5 `callHeavyLocalAiFn` live** into `POST /api/swarm/escalate/run` (`src/server.mjs`): automatically selects an online `tier === 'heavy'` Local AI GPU node (preferring a distinct node from Tier 1, sorted by lowest active work & highest VRAM) before touching Web AI/cloud.
- **Added `GET /api/vms/health`** (`src/server.mjs`): minimal non-secret VM health endpoint exposing `engines`, `testContainers` (strictly `-tunlink-test` owned Docker containers), and aggregate `userVms: { count, running }`.

## Wave 16 Fix (`v5.25.92`)
- **Fixed `GET /api/vms/health` engine array keying** (`src/server.mjs`): mapped `capabilities.engines` array entries by `id` (`docker`, `multipass`, `kvm`) instead of numeric indices `"0"/"1"/"2"`, and distinguished `up` (`runnable`) from `installed`.

## Wave 17→18 Tool Doctor & `/vms` Health Chip (`v5.25.93`)
- **Added `scripts/tool-doctor.mjs`** (`npm run doctor:tools`, supports `--json` & `--skip-pipelines`): smoke-tests all 14 manifest lightweight tools + all 7 optimizing pipelines with exit code `0/1`.
- **Added live `/api/vms/health` chip** (`#vms-sum-health`) in `public/vms.js` showing active engines (`docker 29.1.3`) and owned test sandbox count.

## Wave 18 Observability & UI Guard (`v5.25.94`)
- **Extended `GET /api/metrics`** (`src/metrics-ring.mjs`, `src/watchdog.mjs`, `src/server.mjs`): added `localTokens`, `cloudFallbackTokens`, `totalTokens`, `tokenSavingRatio`, `failoverCount`, `watchdogBreakerOpen`, and `watchdogBreakers` snapshot.
- **Static UI Contrast & Mobile Breakpoint Test Guard** (`tests/metrics-ring.test.mjs`): verifies `color-scheme: dark` and mobile `@media (max-width: ...)` breakpoints across `style.css`, `products.css`, and `chat.css`.

## Wave 19→20 Banner Upgrade (`v5.25.95`)
- **`#ai-swarm-load-banner` live badges** (`public/app.js`): renders `💚 Local XX%` (`tokenSavingRatio` with Local/Cloud/Failover tooltip) and `🛡️ Breaker OPEN` warning when `watchdogBreakerOpen` is true.
- Live baseline at `v5.25.94`: `60` dispatches, `0%` errorRate, **`22,434` local tokens vs `319` cloud fallback (`98.6%` Local AI)**.

## Wave 20→21 Tail-Latency Diagnostic (`v5.25.96`)
- **`topSlowest` in `GET /api/metrics`** (`src/metrics-ring.mjs`): returns the 5 slowest subtasks (`subtaskId`, `nodeName`, `model`, `durationMs`, `tokens`, `ok`, `ts`) sorted descending to diagnose `p95` tail latency instantly.

## Browser Visual Audit Fixes (`v5.25.97`)
- **Fixed direct `/vms` URL load blank panel** (`public/vms.js`): added `autoBootIfVisible()` so navigating directly to `/vms` renders `#vms-root` and fetches `/api/vms/health` immediately even if `vms.js` loads after initial tab routing.
- **Fixed low-contrast number inputs on `/vms`** (`public/vms.css`): explicit dark `color-scheme: dark`, `#0b1220` fill, `#f8fafc` text (with light-theme override).
- **Fixed idle high-VRAM pill severity on `/ai`** (`public/app.js`): idle nodes with resident high VRAM (`active=0 && vramAlert`) now show amber `pill-busy` instead of red `pill-err`.

## Desktop Header Occlusion & Overnight Swarm Reactivation (`v5.25.98`)
- **Why Local AI looked stopped**: `ollama` never crashed (`active`, `23.21 GB` VRAM free); after `v5.25.97` shipped, ~73m passed without Swarm waves so Ollama's default 5m `keep_alive` unloaded models from VRAM. Re-activated **Wave 21** (`agytask-85af7f2907`, 2/2 OK, `27.2s`, `2,062` local tokens) across both nodes (`tungstalker-ubuntu24` + `tun-ubun-3080`) with automatic callback.
- **Fixed header/topbar clipping defects**:
  - `public/workspace-tabs-bar.js`: subtracted `TABBAR_HEIGHT_PX` from desktop `.site-shell` (`min-width: 920px`) and offset `body.tl-has-ws-tabs .studio-topbar` below `#tl-ws-tabbar`.
  - `public/style.css`: subtracted `var(--tl-topbar-h, 0px)` from desktop `.site-shell` height and set `flex-shrink: 1; min-width: 0; max-width: 100%;` on `.header-inner .top-actions` so `🔄 Cập nhật` wraps instead of clipping at `~1120px`.
  - `public/products.css`: subtracted `var(--tl-topbar-h, 0px)` from `.studio-app` and set `.studio-topbar` `top: var(--tl-topbar-h, 0px)`.
- **Active overnight cadence**: keep Swarm continuously fed via Wave completion callbacks + 20m heartbeat (`task-747`) dispatching the next wave whenever `activeTaskCount === 0`. Wave 22 queued: `POST /api/vms/cleanup-tests` (strictly confined to owned `-tunlink-test` containers).
- **v5.25.99 desktop `.site-header` double-offset fix**: fixed `-66px` `#section-stats` occlusion on `/vms` & `/ai` caused by `sticky top: 78px` inside `.site-shell` (`overflow: hidden` starting at `y=78px` → `y=156px`). Set desktop `@media (min-width: 920px)` `.site-header` to `position: relative; top: 0;` (preserving `z-index: 1200` for `#header-swarm-menu`) in `public/style.css` & `public/workspace-tabs-bar.js`.
- **v5.25.100 Hub-relayed `viaHub` peers in AI Swarm (`DESKTOP-NNDGK3C`)**: included Hub-synced `knownPeers` siblings via opt-in `isNodeInSwarm(..., { includeKnownPeers: true })` and `getLinkedNodes({ includeHubSiblings: true })`, wired `getKnownPeer` into `SwarmOrchestrator`, added `noRelay` loop guard + 120s relay timeout + `tier`/`targetNodeId` routing in `runParallelFanOut()`, enriched Hub `knownPeers` with `models`/`ramGb`/`gpuName`, and authorized `swarm-peer-relay` strictly for Local AI engines on `POST /api/ai-bus/ask`.
- **v5.25.101 safe `POST /api/vms/cleanup-tests` endpoint (from 3-node Wave 22)**: added `cleanupTestContainers()` in `src/vm-manager.mjs` with `dryRun=true` default, strict `-tunlink-test` suffix & ownership check, hex ID regex, CRLF-safe parsing, running guard unless `force=true`, `maxAgeHours` cutoff, `limit<=50` clamp, and in-flight lock; wired into `src/server.mjs` with unit tests in `tests/vm-manager.test.mjs`.
- **v5.25.102 `viaHub` telemetry metadata & high-contrast badge on `/ai` (from 3-node Wave 23)**: added `viaHub`/`hubNodeId`/`routeType` to `GET /api/ai-bus/telemetry` `nodeLoads` and rendered high-contrast dark/light `.tl-via-hub-tag` pills inside `#ai-swarm-load-banner` for Hub-relayed nodes (`DESKTOP-NNDGK3C`).
- **v5.25.103 Hub-aware failover, 2-step VM cleanup UI & optional CLI doctor checks (from 3-node Wave 24)**: exported `filterFallbackRoster()` in `src/swarm.mjs` (skips dead Hub & siblings on relay/network errors, prefers direct nodes), added 2-step `🧹 Dọn test` button next to `#vms-sum-health` in `public/vms.js` (`dryRun: true` preview → confirm → `dryRun: false`), and added optional `jq`/`dot` checks to `scripts/tool-doctor.mjs`.
- **v5.25.104 Ollama `keep_alive` warm default & right-rail toolbar wrap fix (from 3-node Wave 25)**: forwarded normalized `keep_alive` (`config.localAiConfig.ollama.keepAlive || '15m'`) in `callOllamaChat()` (`src/executor.mjs`, `src/swarm.mjs`) so Local AI stays warm between waves while still allowing instant `keep_alive: 0` eviction by `host-sensor.mjs`; fixed `.side-dock-toolbar` wrapping & `#swarm-lead-select` overflow at `1071px` in `public/style.css`.
- **v5.25.105 tool catalog deep-freeze/validation & VMs cleanup timeout (from 3-node Wave 27)**: added `deepFreeze()` + `assertCatalogValid()` on `LIGHTWEIGHT_ALTERNATIVE_CATALOG` (`src/tool-benchmarks.mjs`), and added `fetchJsonWithTimeout()` (`AbortController`) + busy labels (`Đang quét...` / `Đang dọn...`) to `#btn-vms-cleanup-tests` (`public/vms.js`).
- **v5.25.106 `tool-benchmarks` scoring & persistence fixes (from 3-node Wave 28)**: stopped awarding `speedPts=15` to failed/timed-out smoke tests (`passRate <= 0`), logged non-`ENOENT` errors in `loadToolBenchmarks()`, and switched `saveToolBenchmarks()` to unique PID+timestamp atomic `.tmp` with cleanup on error.
- **v5.25.107 `inspectGitRepoLockState` hardening (from 3-node Wave 29)**: resolved `.git` pointer files (worktrees/submodules), expanded markers (`REVERT_HEAD`, `BISECT_LOG`, `sequencer`), added `HEAD.lock` check, eliminated `existsSync→statSync` TOCTOU, clamped `staleLockMs`, and treated future clock-skew `mtime` (>60s) as stale.
- **v5.25.108 bridge recovery isolation & watchdog clock-skew pruning (from 3-node Wave 30)**: wrapped per-orphan `notifyAntigravity()` in `try/catch` inside `recoverInterruptedTasks()` (`src/antigravity-bridge.mjs`) and added `_pruneHealTimestamps()` (`src/watchdog.mjs`) to drop future-skewed (>60s) & non-finite timestamps.
- **v5.25.109 `MeshDiscovery` resilience & socket/timer cleanup (from 6-subtask Wave 31)**: coalesced `syncAll()` via `_syncInFlight` + `Promise.allSettled`, guarded missing `sharedSecret` in `probePeerProfile()`, moved `clearTimeout` into `finally`, and cancelled `res.body` on early `!res.ok` / invalid-proof returns.
- **v5.25.110 security fix — prototype-key ACL bypass (from 4-subtask Wave 32)**: blocked `__proto__`/`constructor`/`prototype`/`toString`/`valueOf` inherited property lookups via `getOwnEntry()`/`hasOwnKey()` across `src/control-acl.mjs` and `src/swarm-membership.mjs`, with regression tests.
- **v5.25.111 `buildExecutionWaves` DAG fixes (from 4-subtask Wave 33)**: disambiguated duplicate subtask IDs (`s1`, `s1-2`) instead of overwriting/double-scheduling, coerced/trimmed numeric & whitespace `deps` before `byId.has()`, and stripped repeated leading `./` in `normalizeFilePath()`.
- **v5.25.112 security & identity fixes (from 6-subtask Wave 34)**: removed dead inner `if` in `validateCustomMediaDir()` (`src/chat-media-vault.mjs`) so `/root`, `/run`, `/srv`, `/Library` throw unconditionally, froze defaults, rejected UNC/device paths; anchored `MachineGuid` regex, rejected all-zero machine-ids, removed `existsSync` TOCTOU, and stopped caching weak fallback IDs in `src/machine-identity.mjs`.
- **v5.25.113 secret-guard hardening (from Wave 35)**: blocked `.npmrc`, SSH private keys (`id_rsa`, `id_ed25519`, `id_ecdsa`, `id_dsa`, optional `.priv`), backup/temp suffixes (`~`, `.tmp`, `.swp`, `.bak.*`), and trimmed/stripped repeated leading `./` prefixes in `checkPathAllowed()` (`src/secret-guard.mjs`).
- **v5.25.114 shared `vault-crypto` & `auth-assist` pruning fixes (from Wave 36)**: extracted `src/vault-crypto.mjs` to eliminate silent vault key overwrites, enforce `0o600` chmod on every read/write, and strictly validate `enc:v1:<iv>:<tag>:<hex>` payloads across all 5 vault modules (`ecosystem`, `chat-bridge`, `cloud-hub`, `machine-credentials`, `ai-pool`); fixed immortal `NaN`/far-future sessions in `AuthAssistManager._pruneExpired()` (`src/auth-assist.mjs`).
- **v5.25.115 Swarm `subtask.model` pinning & Ollama `think` pass-through**: honored caller `st.model` in `runParallelFanOut()` (falling back to `activeModel` only when unavailable), exported `isThinkingCapableOllamaModel()` in `src/executor.mjs`, threaded optional `think` flag across `POST /api/ai-bus/ask` → `SwarmOrchestrator` → Hub-relay → `callOllamaChat()` with single HTTP 400 retry without `think` on unsupported models.
- **v5.25.116 `log-auditor` atomic writes & `external-api` message cap**: switched `LogAuditor._saveState()` (`src/log-auditor.mjs`) to unique atomic `.tmp` + `renameSync` (with `mkdirSync` on target dir & cleanup on error) and dropped `existsSync` TOCTOU in `_loadState()`; enforced `MAX_EXTERNAL_MESSAGES = 200` (HTTP 400) in `handleChatCompletions()` (`src/external-api.mjs`). Verified `v5.25.115` `model` pinning live in Wave 37 (`qwen2.5-coder:7b` at `8.3s`/`8.7s`).
- **v5.25.117 `SwarmSettlementBridge` NaN/atomic hardening & Studio chat error feedback (from 3.84s 3-node Wave 39)**: guarded `tokenUsdRate`, `maxBatches`, and persisted `stats` with `finiteNumber()` clamping, removed `existsSync` TOCTOU in `_load()`, switched `_save()` to unique atomic `.tmp` + cleanup on error (`src/swarm-settlement-bridge.mjs`); surfaced error toasts in `createStudioConversation()` and `clearStudioChat()` (`public/products.js`). Wave 39 hit `6/6 OK` in `3.84s` (`DESKTOP-NNDGK3C` `953ms`!).
- **v5.25.118 shared `atomic-fs` helper & TLS listener cleanup (105K+ local tokens!)**: extracted `src/atomic-fs.mjs` (`atomicWriteFileSync` with unique sibling `.tmp`, `chmod`, and unlink-on-error) and adopted it in `src/antigravity-bridge.mjs`, `src/wal-journal.mjs` (plus unique temp + cleanup in `compactVerified`), and `src/task-lease-manager.mjs`; cleaned up TLS `secureConnect`/`error`/`timer` listeners on settle in `src/email-otp-reader.mjs`. Added `tests/atomic-fs.test.mjs`.
- **v5.25.119 completed repo-wide atomic write migration (0 static `.tmp` writers left!)**: migrated all remaining 10 static `.tmp` sites (`skydive-agent`, `studio-chat`, `studio-storage`, `studio-workflows`, `swarm-economy-gateway`, `swarm-escalation`, `swarm-evolve-workflows`, `swarm-marketplace`, `verification-harness`, `swarm.mjs` dispatch log rotation) to `atomicWriteFileSync()`. Verified Wave 43 (`6/6 OK`, `6,704` local tokens, `0` cloud fallback).
- **v5.25.120 crash-safe atomic saves for all encrypted vaults & auth sessions**: switched bare `fs.writeFileSync` to `atomicWriteFileSync(..., { encoding: 'utf8', mode: 0o600 })` in `auth.mjs` (`DEVICES_PATH`), `chat-bridge.mjs`, `cloud-hub.mjs`, `ecosystem.mjs`, `external-api.mjs`, `freellmapi.mjs`, and `machine-credentials.mjs`; added static regression guard in `tests/atomic-fs.test.mjs`.
- **v5.25.121 light-theme contrast fixes across `/workflow`, `/aipool`, `/security` + final atomic `.tmp` cleanups**: fixed `.wf-hw-banner`/`.wf-hw-summary`, `.readiness-chip.is-miss`, `.quota-row`, `.ap-flm-hero`/`.ap-flm-prov-card.*`, `.extapi-subnav-btn.active`, `.engine-power.*`, and `.btn-secondary:disabled` in `public/theme.css` (from browser sweep at 1280×900 dark+light); migrated `src/dataset-builder.mjs` and `src/lora-trainer.mjs` to `atomicWriteFileSync()` (from Wave 45).
- **v5.25.122 remaining core state stores crash-safe + `learning-signals` TOCTOU removal (from Wave 46)**: switched `help-requests.mjs` (`0o600`), `bridge.mjs` (`NOTES_PATH`), `config.mjs` (`saveHistory`/`saveFilesLog`), `customizations.mjs`, `daily-tasks.mjs`, and `gpu-fan.mjs` to `atomicWriteFileSync()`; removed `existsSync` TOCTOU in `LearningSignalsManager._readRawLines()`; extended static regression guard in `tests/atomic-fs.test.mjs`.
- **v5.25.123 `/aipool` FreeLLMAPI nested box light-theme fix**: added `html[data-theme="light"]` overrides for `.ap-flm-provision-box` (`#ffffff`) and `.ap-flm-job-box` (`#eff6ff`) in `public/theme.css` after browser re-verification (`final_step_186.png`) confirmed `/workflow` & `/security` PASS and caught only those nested dark boxes on `/aipool`.
- **v5.25.124 crash-safe atomic writes for Swarm/Workflow/Worklog/Updater state**: switched `swarm.mjs` (`saveJsonArray`), `workflow-engine.mjs`, `worklog.mjs`, `model-catalog.mjs`, `updater.mjs` (`_writeNonGitState`), and `update-mirror.mjs` (manifest/transaction/incident writes) to `atomicWriteFileSync()`; extended static guard in `tests/atomic-fs.test.mjs`. Browser verified **6/6 pages PASS** dark & light themes (`final_step_198.png`).
- **v5.25.125 `self-evolve` atomic canary state & `dev-worktree` path normalization (from Wave 48)**: switched all 3 canary state writes (`canaryPath`/`this.canaryPath`) in `src/self-evolve.mjs` to `atomicWriteFileSync()` and extended `tests/atomic-fs.test.mjs` guard; trimmed before stripping repeated leading `./` in `normalizeRelPath()` (`src/dev-worktree.mjs`).
- **v5.25.126 Mobile PWA (`390×844`) `/ai` card overflow fix, quick-strip spacing, & `basalt_config.json` atomic merge**: constrained `.ai-node-picker-grid` (`minmax(0, 1fr)` on `<=640px`) and `.ai-node-pill-card` (`width: 100%; min-width: 0; overflow: hidden`) in `public/style.css`; spaced `#mob-active-tab-label` child spans in `public/app.js` (`🖥️ Máy ảo 0`); switched `ensureBasaltConfigFile()` (`src/ai-models.mjs`) to `atomicWriteFileSync()` with non-array object guard and no `existsSync` TOCTOU (from Wave 49).
- **v5.25.127 Windows CLI escaping & atomic backup restore (from Wave 51)**: exported `escapeWinCmdQuoted()` in `src/executor.mjs` (strips CR/LF/NUL, escapes backslashes before quotes & trailing backslashes, doubles `%`) and enforced positive `execAsync` timeout floor on Windows `.cmd` fallback; switched `cloud-hub.mjs` `restoreBackup()` writes to `atomicWriteFileSync(..., { mode: 0o600 })`. Added regression test in `tests/atomic-fs.test.mjs`.
- **v5.25.128 `ledger.mjs` `vectorClock` prototype/Infinity guard & atomic save (from Wave 53)**: blocked `Object.prototype` / `__proto__` / `constructor` / `prototype` keys and clamped non-finite/negative values when loading `vectorClock`, dropped `existsSync` TOCTOU, and switched `_save()` to `atomicWriteFileSync()`. Verified **6/6 Desktop & 9/9 Mobile PWA routes PASS** (Dark & Light).
- **v5.25.129 `peerFetch` unconditional `AbortSignal.timeout` (from Wave 54)**: ensured default 12s HTTP peer requests without `explicitTimeoutMs`/`hasWs` always attach `AbortSignal.timeout(Math.max(1000, ...))` instead of hanging up to undici's 300s default (`src/server.mjs`).
- **v5.25.130 `chat-media-utils` prototype-key MIME bypass & CR/NUL path guard (from Wave 55)**: froze `CHAT_MEDIA_MIME_EXT` & `EXT_TO_CHAT_MEDIA_MIME` with `Object.create(null)`, guarded lookups with `Object.prototype.hasOwnProperty.call(...)`, and rejected `\r`/`\n`/`\0` in `normalizeLocalMediaPath()`; added regression test in `tests/media-storage-and-privacy.test.mjs`.
- **v5.25.131 `studio-modules` skill path containment & atomic writes (from Wave 56)**: validated `targetFile` stays strictly inside `path.resolve(skillDir) + path.sep` and switched both skill file writes and `manifest.json` in `_installSkillMode()` (`src/studio-modules.mjs`) to `atomicWriteFileSync()`.
- **v5.25.132 `skydive-agent` JSON object guard & `swarm-evolve-workflows` TOCTOU removal (from Waves 57–58)**: rejected non-object/array JSON in `parseSkyDiveAction()` (`src/skydive-agent.mjs`) before reading `parsed.action`, and dropped `existsSync` TOCTOU in `SwarmEvolveWorkflowManager._load()` (`src/swarm-evolve-workflows.mjs`).
- **v5.25.133 CLI fallback accuracy & diagnostics**: marked CLI-to-External-API fallbacks in `src/executor.mjs` (`usedFallbackApi: true`) and propagated `usedFallbackApi` + `cliLogs` through `SwarmOrchestrator._callNodeAiCore()` (`src/swarm.mjs`), preventing `callNodeAi()` from recording false `breakers.success()` on failed remote CLIs (found while diagnosing remote `agy` on `tungstalker-ubuntu24`).
- **v5.25.134 `watchdog` `updateSettings` null/Infinity guard (from Wave 60)**: guarded `MeshWatchdog.updateSettings(patch)` against `null`/non-object/array input and `Infinity`/`NaN` numeric settings (`intervalSec`, `peerFailureThreshold`, `maxTaskHungMin`) in `src/watchdog.mjs`. Hit **`99.4%`** Local AI saving (`176,908` local vs `1,055` cloud fallback).
- **v5.25.135 `ai-pool` null guard & `cloud-hub` TOCTOU removal (from Wave 61)**: guarded `assessApiProviderRisk()` against `null`/non-object `prov`, `allProviders` items, and `rotation` (`src/ai-pool.mjs`, + test #6 in `tests/ai-pool-workers.test.mjs`); removed `existsSync(VAULT_PATH)` TOCTOU in `CloudHubManager.load()` (reads directly, handles `ENOENT`) and logged safe read/parse warnings without exposing secrets (`src/cloud-hub.mjs`). Diagnosed Wave 61 `DESKTOP-NNDGK3C` (`qwen3.5:4b` `viaHub`) 120s timeout as cold-start (`loadedModels: []`) + 2 concurrent 100-line prompts; direct probe verified warm latency `539ms` (cold `17.7s`).
- **v5.25.136 `assessCliAccountRisk` null guard & `obsidian-vault` atomic writes (from Wave 62)**: guarded `assessCliAccountRisk()` against `null`/non-object `acc` and `allAccounts` entries (`src/ai-pool.mjs`, + test #7 in `tests/ai-pool-workers.test.mjs`); switched `ObsidianVaultManager._saveConfig()` and `saveNote()` to `atomicWriteFileSync()` (`src/obsidian-vault.mjs`). Wave 62 completed **`6/6 OK` in `18.8s`** (`9,904` local tokens, `0` cloud fallback; `DESKTOP-NNDGK3C` `6.68s` warm with compact slice + `think: false`). Also confirmed root cause of `tungstalker-ubuntu24` `agy` fallback via `v5.25.133` `cliLogs`: all CLI accounts in cooldown/unavailable → fell back to OpenRouter free.
- **v5.25.137 `/api/studio/files/preview` XSS hardening & `obsidian-vault` `updateConfig` guard (from Wave 63)**: added `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, and forced `Content-Disposition: attachment` for active markup (`html`/`xhtml`/`svg`/`xml`) on `/api/studio/files/preview` (`src/server.mjs`, + test in `tests/studio-chat.test.mjs`); guarded `ObsidianVaultManager.updateConfig()` against `null`/array patch (`src/obsidian-vault.mjs`). Wave 63 completed **`6/6 OK` in `13.1s`** (`9,226` local tokens, `0` cloud fallback).
- **v5.25.138 `chat-media-vault` corrupt-key safety, backup CRLF fix & `bandit-router` atomic IO (from Wave 64)**: reused `getOrCreateVaultKeyFile()` in `ChatMediaVault._getKey()` (refuses overwriting corrupt key, `wx` + `0o600`) and switched `writeMediaFile()`/`writeMeta()` to `atomicWriteFileSync(..., { mode: 0o600 })` (`src/chat-media-vault.mjs`); stripped `["\r\n]` in `Content-Disposition` filename and added `X-Content-Type-Options: nosniff` on `/api/cloud/backup/download/` (`src/server.mjs`); removed `existsSync` TOCTOU & static `.tmp` write in `BanditRouter` (`src/bandit-router.mjs`). Added regression tests in `tests/media-storage-and-privacy.test.mjs`. Wave 64 completed **`6/6 OK` in `31.1s`** (`11,118` local tokens, `0` cloud fallback).
- **v5.25.139 deduplicate `atomicWriteJson` in `alliance` & `alliance-blockchain` (from Wave 65)**: delegated both remaining custom `atomicWriteJson()` helpers (`src/alliance.mjs`, `src/alliance-blockchain.mjs`) to shared `atomicWriteFileSync()` (`src/atomic-fs.mjs`), removing temp-file leak on error & `existsSync` TOCTOU. Wave 65 completed **`6/6 OK` in `13.1s`** (`9,014` local tokens, `0` cloud fallback).
- **v5.25.140 fix ancestor/dangling symlink escape in `StudioStorage` & atomic `LocalMemory` IO (from Waves 66–67)**: walked up to nearest existing ancestor for `realpathSync()` containment and explicitly rejected direct/dangling symlinks via `lstatSync()` in `StudioStorageManager._resolveSafeLocalDest()`, switched `saveFile()` to `atomicWriteFileSync()`, and dropped `existsSync` TOCTOU in `_loadJson()` (`src/studio-storage.mjs`, + symlink-escape regression tests in `tests/studio-storage.test.mjs`); migrated `LocalMemoryManager._saveIndex()` and `_saveSuggestions()` to `atomicWriteFileSync()` (`src/local-memory.mjs`). Waves 66–67 completed **`6/6 OK`** (`27.7s` / `21.2s`, `10,582` + `11,053` local tokens, `0` cloud fallback — crossed **200,000+ local tokens!**).
- **v5.25.141 shared symlink guard in `files`/`cloud-hub`, `nosniff` on `/api/files/raw` & full 6-subtask callback budget (from Wave 68)**: exported `assertPathWithinRealRoot()` in `src/files.mjs` and enforced it in `safeResolveInRoot()` and `cloud-hub.mjs` `safeJoinInside()` (blocking ancestor & dangling symlink escapes across inbox/project/cloud-drive writes), switched `cloud-hub.mjs` local-cloud write to `atomicWriteFileSync()`, added `X-Content-Type-Options: nosniff` on `/api/files/raw`, and dynamically budgeted per-subtask preview length (`perCap` inside 5200 chars) in `src/antigravity-bridge.mjs` so all 6 Swarm subtasks fit in callbacks. Wave 68 completed **`6/6 OK` in `28.5s`** (`12,266` local tokens, `0` cloud fallback).
- **v5.25.142 atomic `0o600` pairing store with `NaN` prune guard & `nosniff` on all `Content-Disposition` routes (from Waves 69–70)**: removed `existsSync` TOCTOU, validated finite `createdAt`/`expiresAt`/`resetAt` in `load()`/`prune()`, and switched `persist()` to `atomicWriteFileSync(..., { mode: 0o600 })` (`src/pairing.mjs`); added `X-Content-Type-Options: nosniff` to all 11 remaining `Content-Disposition` routes (`src/server.mjs`); added regression tests in `tests/atomic-fs.test.mjs`. Waves 69–70 both completed **`6/6 OK` in ~`4.06s`** (`8,372` + `8,707` local tokens, `0` cloud fallback).
- **v5.25.143 symlink-escape guard & atomic writes in `executor` & `auto-push` (from Wave 71)**: delegated `safeResolve()` (`src/executor.mjs`) and `mirrorCleanSourceToPublishRepo()` (`src/auto-push.mjs`) to shared `assertPathWithinRealRoot()` (`src/files.mjs`, blocking ancestor & dangling symlink escapes during AI patch/file writes and GitHub mirror sync), and switched all 5 file writes (`executor.mjs` × 4, `auto-push.mjs` × 1) to `atomicWriteFileSync()`. Extended symlink test in `tests/media-storage-and-privacy.test.mjs`. Wave 71 completed **`6/6 OK` in `4.16s`** (`7,710` local tokens, `0` cloud fallback; `DESKTOP-NNDGK3C` `1.34s`).
- **v5.25.144 `freellmapi` sudo command-injection fix & `machine-credentials` `stdin` `EPIPE` guard (from Waves 72–74)**: replaced unsafe `JSON.stringify(a)` and unescaped `"${cwd}"` inside bash `sudo` command in `_runDockerCompose()` with strict POSIX single-quoting (`src/freellmapi.mjs`); added `child.stdin.on('error', () => {})` + `settled` once-guard + `try/catch` around `stdin.write()` in `verifySudoPassword()` and `runLinuxAdminCommand()` (`src/machine-credentials.mjs`); added regression test in `tests/atomic-fs.test.mjs`. Waves 72–74 all completed **`6/6 OK` in `3.96s–4.48s`** (`0` cloud fallback!).
- **v5.25.145 long-lived worker `stdin` `EPIPE` guards & `linux-dpms-guard` numeric clamp (from Wave 75)**: attached `stdin?.on('error', () => {})` and wrapped `stdin.write()` in `try/catch` (with clean promise/timer teardown) across `src/cli-autopilot.mjs`, `src/voice.mjs` (`LocalWhisperWorker`), and `src/control.mjs` (`WindowsRemoteWorker`); clamped `xset dpms` timeout seconds strictly to `[1, 86400]` integer in `src/linux-dpms-guard.mjs`; added regression test in `tests/atomic-fs.test.mjs`. Wave 75 hit a **new speed record: `6/6 OK` in `2.96s`** (`7,213` local tokens, `0` cloud fallback).

## Overnight Backlog (Wave 6+)
1. **Install `edge-tts` & remaining alternatives**: run `sudo apt install python3.12-venv` to enable `edge-tts`, then evaluate `sox` (Audacity), `imagemagick`/`libvips` (GIMP), `openscad`/`build123d`, and `HKUDS/CLI-Anything`.
2. **Pull & benchmark new models** (check `/mnt/Games_NVMe` free space first — only 35GB free! Prune unused duplicates before pulling):
   - `tungstalker-ubuntu24` (4GB GTX 1050): pull `qwen2.5-coder:3b` or `gemma3:4b` (vision!) via `POST /api/ai-control/pull-model`.
   - `tun-ubun-3080` (24GB): test `qwen4:35b-a3b` latency/VRAM at `65536` vs `131072` ctx; consider `qwen2.5-coder:14b` or `gemma3:12b` if space cleared.
3. **Create & verify multi-OS test VMs** using `src/vm-manager.mjs` / Docker / QEMU 8.2.2 (`alpine-lite`, `ubuntu-ai`, `node-dev`) and test TunLink auto-update & isolated execution inside them.
4. **Full UI compactness & contrast sweep** across remaining tabs (`/models`, `/workflow`, `/vms`, `/aipool`, `/explorer`, `/cloud`, `/security`) on both dark & light themes + mobile viewport.
5. **Dual-Antigravity evolution loop**: pair `tun-ubun-3080` Pro + `tungstalker-ubuntu24` `agy` Pro to run end-to-end review → patch → test → release cycles with real verification on both machines.
6. **Note on local pre-existing untracked files** (do NOT commit blindly): `package-lock.json`, `src/02-Swarm-Memory/`, `src/l`, `src/lib/`, `src/machine-display.mjs`, `src/package-lock.json`, `src/utils.js`, and modified `docs/USER_GUIDE.md`.
