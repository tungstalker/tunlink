# REPORT_21H — Báo cáo sửa lỗi & nâng cấp TunLink AI Swarm

- **Nhánh git:** `auto/tunlink-fix-21h` (tách từ `d1395c966` / `v5.25.38`, **chưa push `origin/main`** theo yêu cầu an toàn)
- **Phiên bản đang chạy trên `tun-ubun-3080`:** `v5.25.42` (`http://127.0.0.1:48788/api/health` → `"status": "ok"`)
- **Mốc thời gian:** Bắt đầu `17:29 +0700`, bị gián đoạn restart tiến trình từ ~`17:43` đến `21:57 +0700`, hoàn tất chốt test & báo cáo lúc `21:59 +0700`. *(Sau khi quay lại không mở tính năng mới — chỉ sửa lỗi `Number(null) === 0`, kiểm chứng thật, chạy regression và xuất báo cáo.)*

---

## 1. Đã sửa & kiểm chứng thật

### A. Mục "AI Swarm & Model" không tải được danh sách AI (`3864cd90d` — `v5.25.39`)
- **Nguyên nhân gốc:**
  1. `public/app.js:6216` gọi `renderNodeOllamaPullsHtml(n)` trong vòng lặp `desktopRoster.map((r) => ...)` → **`ReferenceError: n is not defined`**, làm sập toàn bộ việc render `#ai-fleet-list`.
  2. `public/app.js:6046` gán `lastAiFleetFp = fleetFp` **trước** khi render xong, khiến cache bị đầu độc và giao diện treo vĩnh viễn ở `"Đang tải danh sách AI trên các máy..."`.
  3. `src/server.mjs:10200` ghi cứng `models: []` cho peer dạng hub-relay (`DESKTOP-NNDGK3C`), làm mất model `qwen3.5:4b`.
  4. `buildAiRoster(nodes)` mặc định lọc bỏ node offline nên danh sách AI ẩn máy offline.
- **Đã sửa:**
  - `public/app.js`, `public/index.html`: truyền `pullSourceNode` thay vì `n`; bọc `try/catch` từng card; chỉ cập nhật `lastAiFleetFp` sau `fleetEl.innerHTML = renderedCards`; gộp thêm node desktop offline vào `#ai-fleet-list`; nút Làm mới gửi `?refresh=1`.
  - `src/server.mjs`, `src/swarm.mjs`: giữ nguyên `kp.models` / `kp.activeModel` cho hub-relay; thêm `{ includeOffline = false }` cho `buildAiRoster` và `?includeOffline=1` / `?refresh=1` trên `/api/ai-bus/roster` & `/api/mesh/nodes`.
- **Bằng chứng thật:**
  - `node --test tests/ai-swarm-fleet-list.test.mjs tests/multi-gpu-and-engine-guard.test.mjs tests/task-lease-failover.test.mjs`: **15/15 PASS**.
  - `GET /api/mesh/nodes?refresh=1`: `DESKTOP-NNDGK3C` trả đúng `models: ['qwen3.5:4b']`.
  - **Kiểm chứng UI thật bằng trình duyệt** tại `http://127.0.0.1:48788/ai`: **0 lỗi JS console**, `loadingVisible: false`, hiển thị đủ **5 card máy**: `/1 tungstalker-ubuntu24` (`qwen2.5:3b`, `ling-3.0-tiny:latest`), `/3 tun-ubun-3080` (`Qwen4-35B-A3B-GGUF:IQ4_XS`, `qwen4:35b-a3b`), `/5 DESKTOP-NNDGK3C` (`qwen3.5:4b`), `/2 Tung-PC` (`Multi-Boot`), `/4 tun-ThinkPad-X1-Carbon-Gen-9` (`Offline`).

### B. Chat khi paste hình ảnh báo "AI không hiểu" (`8f58c2bfc` — `v5.25.40`)
- **Nguyên nhân gốc:**
  1. **Lỗi nghiêm trọng nhất (`src/swarm.mjs:5952`):** chế độ `direct` truyền `messages: directMessages` **thiếu `{ role: 'user', content: directUserPrompt }`**, khiến `_callNodeAiCore` gắn `images` vào tin nhắn `system` (hoặc `assistant` cũ) và đánh rơi prompt của người dùng.
  2. `src/autonomous-router.mjs:614` thiếu `qwen4`, `qwen3.5`, `gemma4`, `llama4`, `mimo` trong regex Vision và `src/ai-models.mjs` làm rơi `capabilities: ['vision']` từ Ollama `/api/tags`.
  3. Ghim/chọn node chỉ có model text khi gửi ảnh không tự chuyển sang node Vision trong cụm; khi cả cụm không có Vision không trả thông báo rõ ràng kèm model nhẹ gợi ý.
- **Đã sửa:**
  - `src/capability-routing.mjs`: thêm `VISION_MODEL_RE`, `isVisionModel`, `getVisionModelsForNode`, `VISION_MODEL_MISSING_HINT`.
  - `src/ai-models.mjs` & `src/model-lab.mjs`: giữ `capabilities` từ Ollama `/api/tags`, đồng bộ regex Vision.
  - `src/autonomous-router.mjs` & `src/swarm.mjs`: luôn đảm bảo tin nhắn cuối là `user` (không bao giờ gắn ảnh vào `system`); tự chuyển node text-only sang node có Vision trong cụm; khi cả cụm không có Vision trả lỗi `VISION_MODEL_REQUIRED` rõ ràng bằng tiếng Việt gợi ý model nhẹ (`moondream` ~1.7 GB, `qwen2.5vl:3b` ~3.2 GB, `gemma3:4b` ~3.3 GB); thêm fallback `thinking` cho peer non-stream call.
- **Bằng chứng thật:**
  - `node --test tests/chat-vision-routing.test.mjs ...`: **24/24 PASS**.
  - **E2E HTTP thật**: upload ảnh PNG đỏ `128×128` (`att-dde7b7bdbc3c075f`) → `POST /api/chat/send` cố tình ghim node text-only `tungstalker-ubuntu24` (`qwen2.5:3b`) → hệ thống tự chuyển sang `tun-ubun-3080` (`hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS`) và trả lời **`"Ảnh có màu đỏ."`** sau `16,395 ms` (`status: "done"`).

### C. Remote Desktop (`a5e90dc14` — `v5.25.41`)
- **Phát hiện lỗi thật:** Trên `tun-ubun-3080` dùng 2 màn hình X11 (`HDMI-2 1920×1080+0+201` + `DP-1 2560×1440+1920+0`), `scrot` chụp đủ **`4480×1440`**, nhưng `xdotool getdisplaygeometry` chỉ trả **`2560×1440`** → click/di chuột lệch tới **1920px**. Ngoài ra `closeRemoteDesktop` chưa abort fetch đang bay và chưa revoke `lastBlobUrl`.
- **Đã sửa:**
  - `src/control.mjs`: `linuxScreenSize()` ưu tiên `xrandr --current` (`current W x H`); thêm alias `mousemove` / `mouse_move` → `move`.
  - `public/app.js`: thêm `AbortController` trong `closeRemoteDesktop` / `scheduleRemoteFrame`, forward `signal` trong `meshOrLocalFetch`, revoke `lastBlobUrl` khi đóng.
- **Bằng chứng thật:**
  - `node --test tests/ux-remote-model.test.mjs`: **5/5 PASS**.
  - **Self X11 (`tun-ubun-3080`):** `GET /api/mesh/remote/screen` trả HTTP 200 JPEG, **`X-Screen-Width: 4480`, `X-Screen-Height: 1440`**; `POST /api/mesh/remote/input` (`type: "mousemove", nx: 0.5, ny: 0.5`) đưa chuột từ `(3116, 834)` về chính xác **`(2240, 720)`**, sau đó khôi phục về `(3116, 834)`. Kiểm tra `ps aux`: **0 tiến trình `scrot`/`xdotool` treo**.

### D. Tự chia việc thật, tách `online` vs `active_work`, Fan-Out/Fan-In & Pull Guard (`c09570a40` — `v5.25.42`)
- **Nguyên nhân gốc:**
  1. `src/capability-routing.mjs` xếp máy GTX 1050 4GB VRAM (`tungstalker-ubuntu24`) vào `tier = 'thin'` (phạt `-30`), dồn hầu hết tác vụ sang `tun-ubun-3080` (`gpu-heavy`).
  2. `buildAiRoster` trả `capabilities: []` và không tách `online` (heartbeat) khỏi `active_work`.
  3. Chưa có cơ chế chặn tải model quá nặng theo ổ đĩa/RAM/VRAM trong `startPullOllamaModelVerified`.
  4. *Lỗi phát sinh khi test:* `Number(null) === 0` trong `checkModelPullResources` khiến ổ trống bị đọc nhầm `0 GB` — đã phát hiện ngay qua `tests/ollama-pull-verified.test.mjs` và sửa dứt điểm trước khi commit.
- **Đã sửa:**
  - `src/capability-routing.mjs`: hạ ngưỡng `gpu-light` xuống `vramGb >= 4`; thêm `swarmTier` (`light` / `heavy` / `thin`), `classifyTaskWeight`, và `pickBalancedNodeForTask` (round-robin việc `light` sang node yếu trước, giữ node mạnh cho `heavy`/`vision`).
  - `src/swarm.mjs` & `src/server.mjs`:
    - Theo dõi live `activeWorkByNode` (tách riêng khỏi `online`), làm giàu `capabilities` + `tier` + `active_work` trong `/api/ai-bus/roster`.
    - Hỗ trợ auto-route (`targetNodeId: "auto"`) trên `/api/ai-bus/ask`, parallel fan-out/fan-in (`fanOut: true` / `subtasks`) trên `/api/ai-bus/swarm`, và endpoint `GET /api/ai-bus/telemetry`.
    - Ghi log JSONL (`root_task_id`, `subtask_id`, `node_id`, `node_name`, `model`, `weight`, `duration_ms`, `tokens`, `ok`) vào `data/swarm-dispatch.log.jsonl`.
  - `src/ai-models.mjs`: thêm `estimateOllamaPullSizeGb` + `checkModelPullResources` gắn trực tiếp vào `startPullOllamaModelVerified` (và truyền `vramGb`, `force` từ `/api/peer-ai/pull-model`).
- **Bằng chứng thật:**
  - **Live `/api/ai-bus/roster`:** `tun-ubun-3080` = `tier: 'heavy'` (`capabilities` gồm `heavy`, `vision`), `tungstalker-ubuntu24` = `tier: 'light'` (`capabilities` gồm `light`, `fast-chat`), cả hai đều tách rõ `online: true` và `active_work: { count: 0, busy: false, tasks: [] }`.
  - **Live Pull Guard:** `POST /api/peer-ai/pull-model {"model":"llama3.1:405b"}` → **HTTP 400**, `blockedByResourceGuard: true` (`diskFreeGb: 49.3 < requiredDiskGb: 242`), không tải model rác.
  - **Live Parallel Fan-Out (`qa-fanout-21h`):** chạy 3 subtask song song — `s1-light` (`LIGHT1_OK`, `3,921 ms`, 12 tok) và `s2-light` (`LIGHT2_OK`, `4,172 ms`, 12 tok) chạy trên **`tungstalker-ubuntu24` (`qwen2.5:3b`)**; `s3-heavy` (`HEAVY_OK`, `11,782 ms`, 11 tok) chạy trên **`tun-ubun-3080` (`Qwen4-35B-A3B`)**. Tổng wall-clock **`11,786 ms`** (thay vì `19,875 ms` tuần tự). Telemetry đọc lại đầy đủ qua `GET /api/ai-bus/telemetry?limit=10`.

### E. Full Regression Suite (`node --check` + `node --test`)
- Đã chạy **61/61 test PASS** (`duration_ms: 3103.7ms`, exit code `0`) trên 10 suite:
  `ai-swarm-fleet-list`, `chat-vision-routing`, `swarm-fair-dispatch-and-guard`, `ollama-pull-verified`, `ux-remote-model`, `task-lease-failover`, `swarm-media-sync-presence-routing`, `multi-gpu-and-engine-guard`, `ui-reliability`, `strata-parallel`.
- `ps aux`: **0 tiến trình treo** (`scrot`, `xdotool`, `node --test`).

---

## 2. Chưa xong / bị chặn (cần anh thao tác tay)

| Mục | Nguyên nhân | Bước anh cần làm tay |
|---|---|---|
| Remote Web trên `tungstalker-ubuntu24` | Đang chạy **GNOME Wayland** (trả HTTP 409 đúng thiết kế OS chặn `scrot`/`xdotool`). RDP `:3389` đã mở nhưng `hasPassword: false`. | Cách 1: Đặt mật khẩu RDP trong GNOME Settings → System → Remote Desktop (hoặc TunLink Integrations) rồi dùng nút **RDP 60 FPS**. Cách 2: Đăng xuất → chọn bánh răng → **Ubuntu on Xorg (X11)** để điều khiển trực tiếp qua trình duyệt. |
| RDP `:3389` trên `tun-ubun-3080` | `gnome-remote-desktop` đang `enabled/active`, nhưng `grdctl status` báo thiếu **TLS certificate**, **username** và **password**, nên cổng `3389` chưa lắng nghe. | Mở **Settings → System → Remote Desktop** trên `tun-ubun-3080` (bật Desktop Sharing / Remote Login & đặt mật khẩu), hoặc cấu hình `grdctl rdp set-tls-cert / set-tls-key / set-credentials`. |
| **Tailscale** | `tailscale status` báo **`Logged out.`** | Chạy `sudo tailscale up` và đăng nhập lại trên `tun-ubun-3080` nếu cần kết nối qua mạng ngoài LAN. |
| Remote Desktop tới `DESKTOP-NNDGK3C` | Là máy **hub-relay** (không ghép đôi trực tiếp với `tun-ubun-3080`) nên `/api/mesh/remote/screen` trả HTTP 404. | Nếu cần điều khiển trực tiếp từ `tun-ubun-3080`, mở từ Swarm Host `tungstalker-ubuntu24` hoặc ghép đôi trực tiếp giữa hai máy. |
| Telemetry 404 nền nhỏ trên UI | Khi mở `/ai`, browser ghi nhận 1 request nền `GET /api/mesh/telemetry?nodeId=node-16c8be88` trả HTTP 404 (hub-relay chưa expose endpoint). | Không chặn hiển thị hay hoạt động AI Swarm; xử lý ở ca sau. |
| Đồng bộ & auto-update toàn cụm (`updaterStatus: "error"`) | Toàn bộ fix đang nằm trên nhánh **`auto/tunlink-fix-21h`** (chưa merge/push `origin/main` theo yêu cầu). | Review diff trên `auto/tunlink-fix-21h`, sau đó merge vào `main` và `git push origin main` để các máy trong Swarm tự cập nhật lên `v5.25.42`. |
| File untracked/dirty sẵn có trước ca | Không tự đụng/commit `docs/USER_GUIDE.md`, `package-lock.json`, `src/02-Swarm-Memory/`, `src/l`, `src/lib/`, `src/machine-display.mjs`, `src/package-lock.json`, `src/utils.js`, `data/`. | Anh kiểm tra và dọn riêng nếu không dùng. |

---

## 3. Thống kê TunLink Swarm (phiên này)

| Node | Model | Số task thật | Tổng `duration_ms` | Tokens (ước tính) | Việc đã chạy |
|---|---|---:|---:|---:|---|
| `node-9888bc6c` (`tungstalker-ubuntu24`) | `qwen2.5:3b` | 5 | 52,185+ *(1 smoke test không đo ms)* | ~464 | Smoke test `PONG`; nháp unit test `buildAiRoster`; brainstorm 5 test case Step 5; 2 subtask `light` trong live fan-out (`LIGHT1_OK`, `LIGHT2_OK`) |
| `node-679f1574` (`tun-ubun-3080`) | `hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS` | 2 | 28,177 | ~91 | E2E Vision Chat (`"Ảnh có màu đỏ."`); subtask `heavy` trong live fan-out (`HEAVY_OK`) |
| `node-16c8be88` (`DESKTOP-NNDGK3C`) | `qwen3.5:4b` | 0 | 0 | 0 | Chỉ kết nối hub-relay (chưa có đường gọi trực tiếp từ worker này) |

**Việc Antigravity trực tiếp xử lý (và lý do):**
- Truy vết root cause sâu xuyên file (`ReferenceError: n`, thiếu `user` message trong `directMessages`, `xrandr` vs `xdotool` dual-monitor, `Number(null) === 0`), viết/chỉnh code sản phẩm, hiệu chỉnh output test từ `qwen2.5:3b` (model 3B sai import ESM/named export), chạy verify UI browser, test X11 thật, regression test 61/61 và commit git.

---

## 4. Gợi ý ngắn gọn cho ca sau
1. **Merge & push** `auto/tunlink-fix-21h` → `main` (`origin main`) để `tungstalker-ubuntu24` và các node khác tự cập nhật lên `v5.25.42` (giúp cả cụm có cùng `capabilities`, `active_work`, `fan-out`, và pull guard).
2. **Bật `tailscale up`** và hoàn tất `grdctl` / mật khẩu RDP cho `tun-ubun-3080` + `tungstalker-ubuntu24` để test Remote 60 FPS xuyên LAN/Tailscale.
3. **Bật thêm route gọi `DESKTOP-NNDGK3C` qua Hub** (proxy `/api/ai-bus/ask` sang `hubNodeId` khi target là hub-relay) để tăng node `light` thứ 2, kiểm chứng round-robin thực tế giữa 2 máy yếu.
4. **Sửa request nền 404** `GET /api/mesh/telemetry?nodeId=<hub-relay>` (bỏ qua hoặc trả stub rõ ràng cho hub-relay node).
