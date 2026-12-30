# TunLink macOS Playbook & Working Guide for AI Agents

> Tài liệu chuẩn hóa quy trình làm việc, chẩn đoán, sửa lỗi và phát hành TunLink trên **macOS (Apple Silicon M1–M6 & Intel)** để mọi AI Agent (Antigravity, Claude Code, Codex, TunLink Local AI / Swarm) có thể hỗ trợ máy Mac nhanh, an toàn và không đạp lại lỗi cũ.

---

## 1. Kiến trúc & Vị trí tệp chuẩn trên macOS

| Thành phần | Đường dẫn / Cổng mặc định | Ghi chú |
| --- | --- | --- |
| Mã nguồn & Runtime | `~/TunLink` (cổng `:48788`) | Supervisor `src/launcher.mjs` → `src/server.mjs` |
| Dữ liệu local (tuyệt đối KHÔNG xóa/commit) | `~/TunLink/data/` | `tunlink.config.json`, vaults, keys, inbox |
| Desktop Wrapper (`WKWebView`) | `/Applications/TunLink.app` | Swift (`desktop/macos/TunLinkApp.swift`), inject `window.__TUNLINK_DESKTOP__` |
| Metadata Desktop App | `~/Library/Application Support/TunLink/instance.json` | Trỏ tới `appDir` đang chạy |
| LaunchAgent nền 24/7 | `~/Library/LaunchAgents/com.tunlink.server.plist` | Core chạy độc lập, không bị ảnh hưởng khi cập nhật `.app` |
| Log runtime | `~/Library/Logs/TunLink/agent-desktop.log` | Xem nhanh boot, updater, Splash, monitors |
| Splash AI (MLX Engine) | `/opt/homebrew/bin/splash` (cổng `127.0.0.1:8000`) | Model lưu tại `~/Library/Application Support/Splash/models` |
| Node.js chuẩn | `/usr/local/bin/node`, `/opt/homebrew/bin/node`, hoặc `~/.tunlink/node/bin/node` | Luôn ghép `MACOS_STANDARD_PATH` trong `src/macos-node.mjs` |

---

## 2. Local AI trên macOS (Splash / oMLX / LM Studio / Ollama)

1. **Nguyên tắc Attach-First (Bắt buộc):**
   - Quản lý tập trung tại `src/runtime/splash-lifecycle.mjs` và `src/runtime/macos-engine-discovery.mjs`.
   - **Không bao giờ** `kill` hoặc spawn đè lên tiến trình Splash/oMLX do người dùng tự mở (`managed_by_tunlink=false`).
   - TunLink lắng nghe nội bộ và proxy Swarm qua `/api/ai/*` với header `x-tunlink-engine: splash` → `http://127.0.0.1:8000`, nên Splash nghe `127.0.0.1:8000` vẫn phục vụ cả Swarm bình thường qua Desktop Outbound Tunnel (kể cả khi chưa cài Tailscale).
2. **Tự động phát hiện sau khi boot:**
   - `src/server.mjs` chạy timer quét lại `macEngineManager.inspect()` mỗi **30 giây** trên `darwin` (có mutex chống chồng chéo và dọn dẹp timer khi shutdown).
   - Khi người dùng cài/bật Splash sau khi TunLink đã khởi động, `onStateChange` tự xóa cache profile và đẩy `desktopTunnelClient.pushProfilesNow()` lên Hub ngay lập tức.
3. **Apple Silicon Unified Memory & Chia tải nhiều máy Mac:**
   - `src/routing/vram-fit-guard.mjs` tính VRAM khả dụng cho `darwin` (unified memory) = `75% RAM` (VD: 32 GB RAM → 24 GB VRAM, giới hạn 90% = 21.6 GB; model 4-bit MLX ~20.5 GB đạt chuẩn).
   - Khi cụm có nhiều máy Mac chạy Splash (VD: Slot 9 & Slot 10), `findAlternativeNodeForModel` và `pickBalancedNodeForTask` chia tải theo `inFlight` ít nhất trước + xoay vòng (`mlxCursor` / `heavyCursor`) để không dồn hết việc vào 1 máy.
   - `rankLocalFailoverNodes` (`src/swarm-stability-guards.mjs`) tính cả `splashAvailable` / `omlxAvailable` / `lmstudioAvailable` và `detected_engines` đang chạy.

### Lệnh kiểm tra nhanh Local AI trên macOS
```bash
/opt/homebrew/bin/splash --version && /opt/homebrew/bin/splash list
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/v1/models
curl -fsS -X POST http://127.0.0.1:48788/api/node/engines/inspect -H "Content-Type: application/json" -d '{}'
```

---

## 3. Quy trình Git, Phát hành & Cập nhật tự động trên macOS

1. **Chuyển thư mục cài từ ZIP sang full Git repo (giữ nguyên 100% `data/`):**
   - Nếu máy cài bằng `install-macos.sh` fallback ZIP (chưa có `.git`), tuyệt đối **không** xóa thư mục cũ; chỉ cần chạy trong `~/TunLink`:
     ```bash
     git init -b main
     git remote add origin https://github.com/tungstalker/tunlink.git
     git fetch origin
     git reset --mixed origin/main
     git branch --set-upstream-to=origin/main main
     ```
   - Xác thực GitHub trên macOS dùng `credential.helper=osxkeychain` (PAT có quyền `repo`, lưu 1 lần qua `git push origin main`).
2. **Nâng version đồng bộ (Bắt buộc dùng script):**
   - **Luôn chạy** `node scripts/bump-version.mjs <x.y.z>` (hoặc `patch`) thay vì sửa tay từng file, vì `tests/control-acl.test.mjs` kiểm tra đồng bộ cả 3 nơi:
     - `package.json` (`"version"`)
     - `src/server.mjs` (`let APP_VERSION = '...'`)
     - `public/index.html` (`#login-version` & `#badge-version`)
   - Lưu ý: `docs/USER_GUIDE.md` có thể tự động đồng bộ tiêu đề phiên bản lúc server chạy — không stage nhầm file này nếu không chủ đích sửa tài liệu hướng dẫn.
3. **Cơ chế Fast-Update & Atomic App Update trên macOS:**
   - **Fast-Update (`NO_DESKTOP_CHANGES` / `NO_DESKTOP_DIFF`):** Khi commit mới không chạm thư mục `desktop/`, `src/updater.mjs` bỏ qua bước tải/biên dịch lại `TunLink.app`, chỉ `git pull` + kiểm tra cú pháp JS + restart tiến trình Node trong vài giây.
   - **Atomic `TunLink.app` Update (`src/macos-app-updater.mjs`):** Khi `desktop/` thay đổi, tự động kiểm tra SHA-256, kiến trúc `lipo -archs` (`arm64`/`x86_64`), chữ ký `codesign --verify --strict`, hoán đổi nguyên tử có backup `.bak`, kiểm tra health sau khi mở và tự rollback nếu gặp lỗi hoặc phát sinh `.ips` crash report.
   - **Chống spam fetch khi Hub có bản nội bộ chưa push:** `notifyPeerVersion` dùng exponential backoff có jitter ±15% (`60s → 120s → 240s → tối đa 300s`) và `git fetch --no-tags`, đồng thời ghi trạng thái `updater.hostAheadUnpushed`. Khi Hub push bản mới hoặc lên version mới, backoff được reset tức thì.
   - **Tránh restart giữa chừng lúc đang commit:** `src/updater.mjs` kiểm tra `.git/index.lock` trước khi tự khởi động lại theo `diskVer > runningVer`.

---

## 4. Phân quyền Điều khiển (Control ACL) & Quyền OS macOS (TCC / sudoers)

1. **Ràng buộc đặc thù của `WKWebView` trong `TunLink.app`:**
   - `WKWebView` **không hỗ trợ `window.prompt()`** (trả về `null` im lặng) và thường **chặn `window.open()` sau `await`** (mất user gesture).
   - Mọi luồng nhập PIN cấp quyền phải đi qua modal bàn phím ảo HTML `openPairKeypadModal('control-grant' | 'control-unlock')` trong `public/app.js`; mở URL cục bộ từ Desktop app dùng `window.__TUNLINK_DESKTOP__.openExternal(url)`.
   - Mọi chuỗi truyền vào thuộc tính `onclick="..."` trong HTML phải bọc bằng `escapeJsAttr(...)`, **không** dùng `escapeHtml(...).replace(/'/g, "\\'")`.
2. **Hiển thị quyền của máy cùng Swarm (Member Siblings):**
   - Trên máy thành viên (không phải Hub), mọi chỗ gọi `hydrateHubSiblingNode()` trong `src/server.mjs` **bắt buộc** truyền `allowsInboundControl: isPeerControlAllowed(config, sibId)` và `allowsFullAdmin: isPeerFullAdminAllowed(config, sibId)`.
   - Khi Hub chuyển tiếp `/api/mesh/control-acl/unlock` cho máy thành viên, `src/server.mjs` chuyển tiếp `X-TunLink-Origin-Node` (lấy từ peer đã xác thực) để máy đích mở khóa đúng cho máy yêu cầu.
3. **Quyền OS macOS (TCC & non-interactive sudo):**
   - Luôn dùng `runMacNonInteractiveSudo` và `stripMacQuarantine` trong `src/macos-node.mjs` — **không bao giờ** chạy `sudo` tương tác gây treo tiến trình nền.
   - Kiểm tra 6 hạng mục sẵn sàng macOS qua `GET /api/macos/readiness` (`sudoers`, `full_disk_access`, `remote_login_ssh`, `screen_sharing`, ...). Không tự ý đọc `~/Downloads` hay thư mục bảo vệ TCC từ tiến trình nền vì sẽ làm treo lệnh chờ popup hệ thống.

---

## 5. Checklist chẩn đoán & kiểm thử bắt buộc cho AI trên macOS

### Kiểm tra sức khỏe nhanh (1 lệnh)
```bash
curl -fsS http://127.0.0.1:48788/api/health
curl -fsS http://127.0.0.1:48788/api/control-acl
curl -fsS http://127.0.0.1:48788/api/macos/readiness
tail -n 40 ~/Library/Logs/TunLink/agent-desktop.log
```

### Kiểm thử bắt buộc trước khi commit & push
```bash
node scripts/check-boundaries.mjs
node --test \
  tests/smoke-architecture.test.mjs \
  tests/macos-app-stability-and-atomic-update.test.mjs \
  tests/splash-lifecycle-and-remote-engines.test.mjs \
  tests/splash-model-guard-and-sticky-loaded.test.mjs \
  tests/vram-fit-and-relay-regression.test.mjs \
  tests/control-acl.test.mjs
```
