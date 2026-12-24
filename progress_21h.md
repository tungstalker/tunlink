# TunLink AI Swarm Time-Box Progress (Final)

- **Branch:** `auto/tunlink-fix-21h` (branched from `d1395c966` / `v5.25.38`)
- **Final Version:** `v5.25.42`
- **Started:** `2026-12-24 17:29 +0700`
- **Finished:** `2026-12-24 21:59 +0700` *(gián đoạn server restart từ ~17:43 đến 21:57 GMT+7; không mở thêm tính năng mới sau khi quay lại, chỉ sửa lỗi `Number(null)===0`, chốt kiểm chứng sống, regression 61/61 test và xuất báo cáo)*

## Checklist

- [x] **Step 1: Survey & branch setup** (`auto/tunlink-fix-21h`)
- [x] **Step 2: Bug #1 — "AI Swarm & Model" không tải được danh sách AI** (`3864cd90d` / `v5.25.39`)
- [x] **Step 3: Bug #2 — Chat paste ảnh báo "AI không hiểu"** (`8f58c2bfc` / `v5.25.40`)
- [x] **Step 4: Remote Desktop audit & real test** (`a5e90dc14` / `v5.25.41`)
- [x] **Step 5: Fair Swarm dispatch, fan-out telemetry & Ollama pull guard** (`c09570a40` / `v5.25.42`)
- [x] **Step 6: Full regression (61/61 pass) & `REPORT_21H.md`**

## Swarm Delegation Log

| # | Time | Node | Model | Task | Duration (ms) | Tokens (est.) | OK | Fallback / Notes |
|---|---|---|---|---|---:|---:|---|---|
| 1 | 17:28 | `node-9888bc6c` (`tungstalker-ubuntu24`) | `qwen2.5:3b` | Smoke test `/api/ai-bus/ask` (`PONG`) | — | ~20 | ✅ | Returned `PONG` |
| 2 | 17:30 | `node-9888bc6c` (`tungstalker-ubuntu24`) | `qwen2.5:3b` | Draft unit test `buildAiRoster` | 28,377 | ~260 | ✅ | Validated & corrected import/assert before saving `tests/ai-swarm-fleet-list.test.mjs` |
| 3 | 17:34 | `node-9888bc6c` (`tungstalker-ubuntu24`) | `qwen2.5:3b` | Brainstorm 5 test assertions cho Step 5 | 15,715 | ~160 | ✅ | Validated & expanded into `tests/swarm-fair-dispatch-and-guard.test.mjs` |
| 4 | 21:58 | `node-9888bc6c` (`tungstalker-ubuntu24`) | `qwen2.5:3b` | Live fan-out `qa-fanout-21h/s1-light` | 3,921 | 12 | ✅ | `LIGHT1_OK` (auto-routed to light tier) |
| 5 | 21:58 | `node-9888bc6c` (`tungstalker-ubuntu24`) | `qwen2.5:3b` | Live fan-out `qa-fanout-21h/s2-light` | 4,172 | 12 | ✅ | `LIGHT2_OK` (auto-routed to light tier) |
| 6 | 21:58 | `node-679f1574` (`tun-ubun-3080`) | `hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS` | Live fan-out `qa-fanout-21h/s3-heavy` | 11,782 | 11 | ✅ | `HEAVY_OK` (parallel wall-clock 11,786ms) |
| 7 | 17:32 | `node-679f1574` (`tun-ubun-3080`) | `hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS` | E2E Vision Chat (`test-red-square.png`, pinned text-only node → auto-reroute) | 16,395 | ~80 | ✅ | Replied `"Ảnh có màu đỏ."` |
