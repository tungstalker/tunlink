# 📖 Hướng dẫn Cấu hình & Sử dụng TunLink Studio Hub (Sản phẩm khác)

Tài liệu này hướng dẫn đầy đủ cách tải công cụ, cấu hình **TunLink Studio Bridge**, thiết lập **MCP JSON-RPC 2.0**, định tuyến thư mục **Dự án / NAS Swarm**, quy trình **Workflow 1-Prompt** và dùng **Bảng Chat + Cầu nối Gemini Web** để tối ưu token.

---

## 1. Kiến trúc "Sản phẩm khác" & Giao thức MCP

TunLink Studio Hub (`/products`) cung cấp các không gian làm việc chuyên biệt giao tiếp với cụm máy Swarm thông qua chuẩn **JSON-RPC 2.0 MCP** (`POST /api/mcp` nội bộ hoặc `POST /v1/mcp` cho app ngoài):

- **🎬 Video Studio (`/products/video`)**: Viết kịch bản AI, dựng storyboard, lồng tiếng Edge-TTS, chạy FFmpeg / Remotion / ComfyUI.
- **🎮 Game & 3D Studio (`/products/game`)**: Thiết kế GDD, sinh mã Godot 4 GDScript / Three.js và chạy script **Blender 3D (`bpy`)**.
- **🛡️ Ops & Admin Studio (`/products/admin`)**: Giám sát sức khỏe GPU/RAM/Disk đa máy, phân tích log bằng AI Sysadmin và chạy lệnh chẩn đoán an toàn.
- **🌉 Studio Bridge (`/products/bridge`)**: Kết nối máy trạm Windows/Linux/macOS có sẵn Blender, Godot, FFmpeg, OBS vào làm worker render cho Swarm.
- **🎞️ OpenMotion (`/products/openmotion`)**: Module làm video AI mã nguồn mở (cài rời vào `data/modules/openmotion` khi cần, mặc định 0 MB).

---

## 2. Kho công cụ & Cài đặt 1-Click

Mỗi trang Studio đều hiển thị thanh **🧰 Công cụ** ngay phía trên, hoặc xem toàn bộ tại **Kho công cụ** trên `/products`:

- **Cài 1-Click trực tiếp vào `data/tools/`**:
  - **FFmpeg & FFprobe** — Cắt ghép video, trộn audio, gắn phụ đề `.srt/.ass`, hỗ trợ NVENC.
  - **Edge-TTS** — Tổng hợp giọng đọc tiếng Việt/Anh miễn phí (`vi-VN-HoaiMyNeural`, `vi-VN-NamMinhNeural`) và xuất `.srt`.
  - **Remotion CLI** — Render video motion graphics lập trình bằng React/TypeScript.
  - **Playwright + Chromium** — Tự động hóa trình duyệt cho workflow web và cầu nối Gemini Web Chat.
  - **ComfyUI (Docker GPU)** — Render ảnh/video AI cục bộ trên NVIDIA GPU (`http://127.0.0.1:8188`).
- **Tải / Cài đặt ứng dụng Desktop & Module**:
  - **Blender 3D** (`https://www.blender.org/download/`) — Dựng 3D và chạy headless `blender -b --python`.
  - **Godot Engine 4** (`https://godotengine.org/download/`) — Game engine hỗ trợ GDScript 2.0.
  - **OBS Studio** (`https://obsproject.com/download`) — Quay màn hình & livestream.
  - **Docker Engine** (`https://docs.docker.com/get-docker/`) — Chạy container hạ tầng và ComfyUI GPU.
  - **TunLink Studio Bridge** — Tải trực tiếp file `tunlink-studio-bridge.mjs` từ `/api/studio/bridge/download`.
  - **OpenMotion by Nexu.io** — Cài Full Local Studio hoặc Agent Skill (~50 KB) tại `/products/openmotion`.

---

## 3. Kết nối TunLink Studio Bridge & MCP ngoài

1. Mở `/products/bridge` và bấm **⬇️ Tải tunlink-studio-bridge.mjs**.
2. Chạy trên máy có cài Blender / FFmpeg / Godot / OBS (yêu cầu Node.js 18+):
   ```bash
   # Trên cùng máy hoặc mạng LAN tin cậy:
   node tunlink-studio-bridge.mjs --hub http://127.0.0.1:48788

   # Nếu kết nối từ xa qua API Key TunLink:
   node tunlink-studio-bridge.mjs --hub https://your-tunlink-domain --token "<YOUR_TUNLINK_API_KEY>"
   ```
3. **Cấu hình MCP JSON-RPC 2.0** cho Cursor, Claude Desktop hoặc app ngoài:
   ```json
   {
     "mcpServers": {
       "tunlink": {
         "url": "http://127.0.0.1:48788/v1/mcp",
         "headers": {
           "Authorization": "Bearer <YOUR_TUNLINK_API_KEY>"
         }
       }
     }
   }
   ```

---

## 4. Quản lý Thư mục Dự án, NAS Swarm, Auto-Numbering & AI Tự chọn Thư mục

- **Chọn Dự án ở Sidebar trái**: Đồng bộ trực tiếp danh sách dự án của TunLink (`/api/projects`) hoặc tạo nhanh dự án mới để gắn ngữ cảnh chat và đường dẫn xuất file riêng.
- **Định tuyến Thư mục Inbox (khi gửi file / hình ảnh)**: Chọn trước nơi lưu file đính kèm đầu vào — thư mục trong Dự án Local hoặc **NAS chia sẻ trong Swarm**.
- **Định tuyến Thư mục Export (khi xuất kết quả dự án)**: Chọn nơi lưu script, video, scene 3D hoặc báo cáo đầu ra trên máy hoặc NAS Swarm.
- **Đánh số tự động (`0001`, `0002`, ...) hoặc Tên tùy chỉnh**:
  - Chế độ **Auto-Numbering**: Hệ thống tự quét thư mục đích để sinh tên không trùng (`0001.png`, `0002.mp4`, ...).
  - Chế độ **Tên tùy chỉnh / Mẫu tên**: Đặt tên file cố định hoặc theo mẫu `{index}_{slug}`.
- **Chế độ 🤖 AI tự chọn thư mục**: Bật tùy chọn này để AI tự phân loại file đầu vào/đầu ra vào đúng thư mục con (`inputs/images`, `inputs/audio`, `exports/video`, `exports/3d`, `exports/scripts`, ...) giúp giảm thao tác thủ công.

---

## 5. Quy trình Workflow & Automation 1-Prompt

- Mỗi Studio hỗ trợ **Automation 1-Prompt**: bạn chỉ cần nhập 1 câu yêu cầu (ví dụ: *"Tạo kịch bản 45s về AI Local, sinh giọng đọc HoaiMy và lưu script vào thư mục Export"*).
- Hệ thống chuyển prompt thành chuỗi bước có kiểm soát an toàn, tự động gọi Local AI / MCP tools / Studio Bridge và lưu file đầu ra đúng thư mục Dự án hoặc NAS đã cấu hình.
- Các workflow hay dùng có thể lưu thành preset để chạy lại chỉ với 1 bấm nút.

---

## 6. Bảng Chat trong Studio & Cầu nối Gemini Web Chat (Tiết kiệm Token)

- **Bảng Chat tích hợp ngay trong từng Studio**: Giữ nguyên trải nghiệm chat TunLink (chọn Dự án ở sidebar trái, đính kèm file/ảnh kéo-thả hoặc `Ctrl+V`, chọn node GPU Local AI trong Swarm).
- **Cầu nối Gemini Web Chat qua trình duyệt**:
  - Cho phép Local AI trên Swarm hoặc Bảng Chat Studio chọn `🌐 Gemini Web Chat (Browser Bridge • 0 Token API)` để trao đổi luồng thông tin trực tiếp với **Gemini Web (`https://gemini.google.com/app`)** thông qua profile trình duyệt Chromium riêng (`data/browser-profiles/gemini-web`), hạn chế tối đa tiêu tốn token cloud API.
  - **API dành cho Local AI trên Swarm**:
    - `GET /api/studio/gemini-web/status` — Kiểm tra trạng thái profile Chromium và kết nối CDP.
    - `POST /api/studio/gemini-web/open-login` — Mở cửa sổ trình duyệt để người dùng đăng nhập Google thủ công.
    - `POST /api/studio/gemini-web/ask` (`{ "prompt": "..." }`) — Gửi câu hỏi qua tab Gemini Web (có bộ nhớ đệm 30 phút để tránh hỏi lặp).
  - **Lưu ý đăng nhập & bảo mật**: Bấm nút **🌐 Gemini Web** trên Bảng Chat Studio để đăng nhập tài khoản Google của bạn 1 lần trực tiếp trên cửa sổ Chromium (hệ thống không tự vượt CAPTCHA hay màn hình xác minh bảo mật). Sau khi đăng nhập, phiên được giữ lại trong `data/browser-profiles/gemini-web`.

---

## 7. SkyDive Computer-Use Engine (Local AI Điều khiển Máy tính Real-Time)

- **Tích hợp sẵn tại `/products/admin`** (kèm 4 MCP tools: `tunlink_skydive_start`, `tunlink_skydive_status`, `tunlink_skydive_interrupt`, `tunlink_skydive_stop`).
- **Cơ chế an toàn mặc định**:
  - Bật sẵn **🛡️ Dry-Run** để mô phỏng kế hoạch thao tác chuột/bàn phím/cửa sổ trước khi cho chạy thật.
  - Tự động yêu cầu duyệt bước khi thao tác chạm cửa sổ nhạy cảm (mật khẩu, thanh toán, OTP) hoặc phím tắt nhạy cảm (`Alt+F4`, `Ctrl+Alt+Del`, `Super+L`).
  - Tự chặn nhập lệnh phá hủy (`rm -rf /`, `mkfs`, `format`) và dừng ngay khi gặp CAPTCHA.
- **Đổi hướng giữa chừng & Dừng khẩn cấp**: Có thể gửi chỉ dẫn mới trong lúc phiên đang chạy mà không cần khởi động lại, hoặc bấm **🛑 Dừng khẩn cấp**.

---

## 8. Liên Thông 2 Chiều Antigravity ↔ Local AI Swarm

- Cho phép **Antigravity** giao việc bất đồng bộ cho **Local AI** (`POST /api/antigravity/dispatch`), và khi Local AI / Studio Workflow hoàn tất hoặc gặp lỗi, TunLink tự động gọi ngược về cuộc hội thoại Antigravity (`agentapi send-message` hoặc `ConversationService/CreateConversation`) để tiếp tục công việc.
- Các endpoint chính:
  - `POST /api/antigravity/register` — Đăng ký `conversationId`, `projectId`, `lsAddress`, `csrfToken` (lưu an toàn chế độ `0600`, không bao giờ trả `csrfToken` ra API).
  - `GET /api/antigravity/status` — Kiểm tra trạng thái liên thông & lịch sử callback gần nhất.
  - `POST /api/antigravity/dispatch` — Giao task cho Local AI chạy nền và tự báo về Antigravity khi xong.
  - `POST /api/antigravity/notify` — Gửi thông báo/bàn giao trực tiếp (hoặc qua MCP tool `tunlink_notify_antigravity`).
- Ngoài ra có thể truyền `notifyAntigravity: true` (hoặc `callbackConversationId`) vào `POST /api/ai-bus/ask` và `POST /api/studio/workflows/run`.
