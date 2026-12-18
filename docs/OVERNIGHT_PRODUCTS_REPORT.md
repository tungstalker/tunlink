# TunLink Studio Hub ("Sản phẩm khác") — Báo cáo Phát triển Tự động Ban đêm

**Thời gian thực hiện:** `2026-12-18 17:04 +07:00` → `2026-12-18 22:35 +07:00` (`Asia/Ho_Chi_Minh`)  
**Tiến trình phiên bản:** `v5.25.2` → `v5.25.9`  
**Nhánh phát hành:** `main` (`origin/main`)

---

## 1. Lịch sử Phát hành & Commits

| Milestone | Version | Commit | Nội dung chính |
| :--- | :--- | :--- | :--- |
| **M1** | `v5.25.3` | `5cee63f98` | Kho công cụ Studio (1-Click Install SSE + link tải chính thức), thanh công cụ trên từng Studio & modal Hướng dẫn cấu hình (`docs/STUDIO_PRODUCTS_SETUP_GUIDE.md`) |
| **M2** | `v5.25.4` | `a3c661233` | Định tuyến lưu trữ `src/studio-storage.mjs` (Inbox/Export Local & NAS Swarm), đánh số tự động `0001`/`0002`, tên tùy chỉnh & mẫu `{index}_{slug}`, AI tự chọn thư mục |
| **M3** | `v5.25.5` | `ea9b749d0` | Sidebar Dự án & Hội thoại bên trái, bảng upload file/hình ảnh (kéo-thả / `Ctrl+V`), Bảng Chat kiểu TunLink cho toàn bộ các trang Sản phẩm khác (`src/studio-chat.mjs`) |
| **M4** | `v5.25.6` | `a109c7337` | Engine Workflow & Automation 1-Prompt (`src/studio-workflows.mjs`), 2 MCP tools (`tunlink_studio_list_workflows`, `tunlink_studio_run_workflow`) & tự xuất kết quả ra Dự án / NAS |
| **M5** | `v5.25.7` | `dcfe73557` | Cầu nối Local AI ↔ Gemini Web Chat qua Chromium profile (`src/studio-gemini-bridge.mjs`), cache 30 phút & tuân thủ đăng nhập/CAPTCHA thủ công |
| **M6** | `v5.25.8` | `0660e3d1e` | Audit 135 DOM ID trên UI, tối ưu responsive `<640px` / tự thu gọn sidebar mobile & chạy bộ test hồi quy 48/48 |
| **M7** | `v5.25.9` | *(release)* | Hoàn thiện báo cáo buổi sáng, kiểm thử chốt và dọn lịch chạy tự động |

---

## 2. Chi tiết Tính năng Đã Triển khai

1. **Kho Công cụ Đầy đủ & Tài liệu Cấu hình (`M1`)**:
   - `STUDIO_TOOL_CATALOG` & `buildStudioToolsCatalog()` trong `src/studio-products.mjs` hợp nhất trạng thái `FFmpeg`, `Edge-TTS`, `Remotion CLI`, `Playwright + Chromium`, `ComfyUI (Docker GPU)`, `Blender 3D`, `Godot 4`, `OBS Studio`, `Docker`, `TunLink Studio Bridge` và `OpenMotion`.
   - Endpoint `GET /api/studio/tools-catalog` & `GET /api/studio/guide` phục vụ UI trực tiếp trong `/products/*`.
   - Tài liệu hướng dẫn chi tiết cho người dùng: `docs/STUDIO_PRODUCTS_SETUP_GUIDE.md`.

2. **Định tuyến Thư mục, NAS Swarm, Auto-Numbering & Gửi File/Ảnh (`M2`)**:
   - `StudioStorageManager` (`src/studio-storage.mjs`) lưu cấu hình theo `(projectId, productId)` tại `data/studio-routing.json`.
   - Hỗ trợ chọn đích lưu riêng cho **Inbox** (file/ảnh gửi vào) và **Export** (kết quả xuất ra): thư mục Dự án Local, **NAS Host Share** (`src/nas-host.mjs`) hoặc **Swarm WebDAV Drive** (`src/cloud-hub.mjs`).
   - Hỗ trợ 3 chế độ đặt tên: `sequence` (`0001.png`, `0002.png`...), `custom` (tên người dùng ghi + chống trùng), `template` (`{index}_{slug}`).
   - Chế độ **🤖 AI tự chọn thư mục** tự phân loại vào `inputs/images`, `inputs/audio`, `exports/video`, `exports/3d`, `exports/reports`... với kiểm soát path traversal nghiêm ngặt.

3. **Sidebar Dự án Bên trái & Bảng Chat kiểu TunLink (`M3`)**:
   - `StudioChatManager` (`src/studio-chat.mjs`) quản lý hội thoại tách biệt theo từng Dự án và từng Studio (`data/studio-chat.json`).
   - Giao diện `/products/*` có cột trái chọn/tạo nhanh Dự án (`/api/projects`), vùng kéo-thả / dán ảnh `Ctrl+V` có thumbnail preview (`/api/studio/files/preview`), và khung chat cho phép xuất thẳng phản hồi AI ra thư mục Export.

4. **Workflow & Automation 1-Prompt (`M4`)**:
   - `StudioWorkflowManager` & `planWorkflowFromPrompt()` (`src/studio-workflows.mjs`) chuyển 1 câu prompt thành chuỗi bước thực thi (sinh nội dung AI, quét node Swarm, chạy lệnh an toàn qua `isDestructiveCommand`, gửi Studio Bridge và xuất file đầu ra vào Dự án / NAS).
   - Có sẵn 5 template chuẩn cho Video, Game/3D, Ops/Admin, OpenMotion, Studio Bridge và cho phép lưu lại thành Preset dùng lại 1 chạm.

5. **Cầu nối Local AI ↔ Gemini Web Chat (`M5`)**:
   - `GeminiWebBridge` (`src/studio-gemini-bridge.mjs`) dùng profile Chromium riêng (`data/browser-profiles/gemini-web`) qua `BrowserAgentManager` để Local AI hoặc Bảng Chat Studio (`🌐 Gemini Web Chat`) tận dụng luồng Gemini Web không tốn token API.
   - Luôn dừng an toàn với trạng thái `LOGIN_REQUIRED` hoặc `CHALLENGE_DETECTED` nếu gặp trang đăng nhập / CAPTCHA (không tự động vượt bảo mật).

---

## 3. Kết quả Kiểm thử Xác minh

- **Kiểm tra cú pháp (`node --check`)**: Pass trên toàn bộ module Studio (`studio-products.mjs`, `studio-modules.mjs`, `studio-storage.mjs`, `studio-chat.mjs`, `studio-workflows.mjs`, `studio-gemini-bridge.mjs`, `server.mjs`, `products.js`).
- **Kiểm thử tự động (`node --test`)**: **48/48 tests PASS** trên 9 bộ test:
  - `tests/studio-products-mcp.test.mjs`
  - `tests/studio-storage.test.mjs`
  - `tests/studio-chat.test.mjs`
  - `tests/studio-workflows.test.mjs`
  - `tests/studio-gemini-bridge.test.mjs`
  - `tests/auto-products-modellab-json-guard.test.mjs`
  - `tests/nas-host.test.mjs`
  - `tests/nas-webdav.test.mjs`
  - `tests/workflow-engine.test.mjs`
- **Kiểm tra HTTP Live (`127.0.0.1:48788`)**: `/products`, `/products/video`, `/products/game`, `/products/admin`, `/products/bridge`, `/products/openmotion` đều trả về `HTTP 200`.

---

## 4. Phối hợp Local AI Swarm & Tiết kiệm Token

- Đã điều phối kiểm tra roster Swarm (`node-679f1574` RTX 3080+3060 `Qwen4-35B-A3B` và `node-9888bc6c` GTX 1050 `qwen2.5:3b`) qua `/api/ai-bus/roster` & `/api/ai-bus/ask`, đồng tác giả tài liệu hướng dẫn và mẫu workflow 1-prompt bằng Local AI trước khi hoàn thiện kỹ thuật và kiểm thử.
- Lưu ý vận hành đã ghi nhận: chia nhỏ prompt (<500 từ) và gửi tuần tự từng prompt cho mỗi node để tránh nghẽn queue trên GPU 4 GB VRAM hoặc split CPU/GPU 35B vượt timeout.

---

## 5. Danh sách Kiểm tra Nhanh Buổi sáng

1. Mở `/products` (hoặc `/products/video`, `/products/game`, `/products/admin`, `/products/bridge`, `/products/openmotion`), bấm **📖 Hướng dẫn cấu hình** trên thanh trên cùng để xem tài liệu trực tiếp.
2. Tại **Kho công cụ**, thử bấm **⬇️ Cài 1-Click** cho `FFmpeg` / `Edge-TTS` / `Playwright + Chromium` nếu máy chưa cài.
3. Ở cột trái, chọn hoặc tạo 1 **Dự án**, chọn thư mục **Inbox / Export** (Local hoặc **NAS Swarm**), bật **🤖 AI tự chọn** và thử kéo-thả/dán ảnh để kiểm tra đánh số `0001`, `0002`.
4. Thử nhập 1 câu vào khung **⚡ Workflow & Automation 1-Prompt** để kiểm tra xuất file tự động.
5. Nếu muốn dùng cầu nối **Gemini Web Chat**, bấm nút **🌐 Gemini Web** trong Bảng Chat Studio và đăng nhập tài khoản Google 1 lần trên cửa sổ Chromium hiện ra.
