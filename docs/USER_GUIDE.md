# 📖 Hướng dẫn Sử dụng & Tài liệu Hệ thống Toàn diện — TunLink

> **Tài liệu kép (Dành cho Người dùng & Các AI Agent khác):** Tài liệu này mô tả đầy đủ giao diện Web Cockpit, toàn bộ các nút trên thanh **Header**, từng mục trong thanh **Sidebar**, tiện ích điều khiển từ xa, **AI Swarm**, **Liên minh Swarm**, cách kết nối **Cherry Studio / công cụ ngoài**, cùng đặc tả API kỹ thuật để mọi người dùng và AI khác có thể hiểu và khai thác tối đa sức mạnh của TunLink.

---

## 1. Tổng quan TunLink & Kiến trúc Đa máy

**TunLink** là nền tảng hợp nhất **Điều khiển máy tính từ xa + Mạng lưới AI Swarm + Hạ tầng dữ liệu riêng**, viết thuần bằng **Node.js (0 thư viện phụ thuộc ngoài)**:

- **Không cần dịch vụ trung gian bắt buộc:** Chạy trực tiếp trên **Windows, Ubuntu/Linux, macOS, Docker/VM** và truy cập qua trình duyệt hoặc **Android PWA / APK**.
- **Một Website cho cả dàn máy (`/1`, `/2`, `/3`...):** Cài Cloudflare Tunnel hoặc dùng mạng LAN để gộp nhiều máy tính thành một cổng Web duy nhất (ví dụ `https://tunlink.example.com`), kèm Reverse WebSocket Tunnel (`agent-ws://`) giúp máy đằng sau NAT vẫn kết nối ổn định về Hub.
- **Đa Swarm cách ly (Multi-Swarm):** Một máy tính có thể đồng thời làm chủ Swarm riêng và tham gia nhiều Swarm khác nhau mà **không rò rỉ dữ liệu hay quyền điều phối giữa các Swarm**.
- **Zero-Trust Control ACL (Phân quyền 1 chiều):** Ghép đôi vào Swarm mặc định **chỉ chia sẻ trạng thái, AI Swarm và gửi tin nhắn**; việc điều khiển màn hình, Terminal, Duyệt File hay auto-login đòi hỏi chủ máy cấp quyền trực tiếp hoặc xác thực **Mã PIN 1 chiều**.

---

## 2. Thanh Header (Thanh công cụ phía trên)

Thanh Header luôn hiển thị ở đầu màn hình trên toàn bộ Workspace để thao tác nhanh các chức năng cốt lõi:

| Nút / Thành phần | Tên hiển thị | Chức năng chi tiết |
| :--- | :--- | :--- |
| Logo + Tên + Phiên bản | `TunLink v5.x.x` | Bấm để quay về **Trang chủ (`/`)**. Hiển thị phiên bản hiện tại (ví dụ `v5.18.9`) và nhãn môi trường (`Local` / `LAN` / `Domain`). |
| Bộ chuyển Swarm | `🐝 Swarm Switcher (▾)` | Hiển thị tên Swarm đang hoạt động và số máy thành viên. Bấm để chuyển nhanh giữa các Swarm, mở **`+ Tham gia Swarm khác`** hoặc **`⚙️ Quản lý`** bảng Swarm. |
| Nút Gia nhập nhanh | `🤝 Join Swarm` | Xuất hiện khi bạn mở giao diện từ máy mới hoặc khi máy chưa gia nhập Swarm đang xem — giúp liên kết 1-Click vào Swarm. |
| Trạng thái Tự cập nhật | `Auto-Update: Bật/Tắt` | Nút pill hiển thị trạng thái tự động cập nhật từ GitHub; bấm vào để nhảy tới khu vực **Tự động cập nhật & Rollback phiên bản** trong tab Cài đặt. |
| Đổi giao diện Sáng/Tối | `🌗 Theme Toggle` | Chuyển đổi tức thì giữa chế độ ban ngày (Light) và ban đêm (Dark). |
| Nút Mở Hướng dẫn | `📖 Hướng dẫn` | Mở nhanh tab **Hướng dẫn sử dụng (`/guide`)** hiển thị chính tài liệu này cùng trình chỉnh sửa Markdown & Local AI viết tài liệu. |
| Ẩn/Hiện Bảng Module Phải | `🧩 Ẩn Module` / `🧩 Hiện Module` | Thu gọn hoặc mở lại **Bảng Module Phải** (`Ma trận Hệ thống`, `Chat nhanh AI`, `Log công việc`) để màn hình chính rộng rãi hơn trên màn hình ngang nhỏ. |
| Kiểm tra Cập nhật | `🔄 Cập nhật` | Kéo bản phát hành mới nhất từ kho chính thức GitHub (`tungstalker/tunlink`) và khởi động lại dịch vụ an toàn. |
| Nút bản Desktop (`📌`, `🔀`) | `📌 Ghim` / `🔀 Hub` | Chỉ hiện khi chạy trong app Desktop TunLink: **📌** ghim cửa sổ luôn nổi trên cùng; **🔀 Hub** đổi Hub hoặc kết nối máy khác. |
| Đăng xuất phiên web | `🚪 Đăng xuất` | Hiện khi đang đăng nhập từ trình duyệt bên ngoài; dùng để đăng xuất phiên cookie an toàn trên thiết bị hiện tại. |

### Các Banner cảnh báo đầu trang
- **⚠️ Chưa tạo mật khẩu bảo vệ Website:** Nhắc nhở khi chạy mới trên `localhost` chưa đặt mật khẩu; bấm **`✨ Tạo mật khẩu ngay`** để mở mục bảo mật.
- **🤝 Gia nhập máy này vào Swarm:** Khi truy cập từ xa bằng máy chưa cài/chưa nối vào Swarm, bấm **`🤝 Join Swarm ngay`** hoặc **`✕`** để ẩn.
- **Thẻ Thống kê Hero (4 ô đầu trang):** Hiển thị nhanh **Máy đã liên kết**, **Workflow đang chạy**, **Tổng RAM / VRAM cụm**, và **Local AI mạnh nhất** hiện có trong Swarm.

---

## 3. Hướng dẫn chi tiết Toàn bộ Sidebar & Các Tab Chức năng

### 3.1. `🏠 Trang chủ` (`/`) — Topology, Điều khiển & Quản trị Máy
Màn hình trung tâm gồm 3 phần:
1. **⚡ Bản đồ Luồng Điện Hệ thống (Live Topology):**
   - Sơ đồ tương tác trực quan thể hiện các máy tính, GPU/VRAM, Local LLM đang nạp, kết nối điều khiển chéo, cổng API `/v1` và Liên minh Swarm.
   - Các nút điều khiển bản đồ: **`−`** / **`+`** (Zoom), **`⊡ Vừa khung`** (Fit), **`↺ Xếp lại`** (Reset vị trí), **`⚡ Theme: Điện giật`** (chuyển hiệu ứng qua lại giữa **Điện giật**, **🛸 StarCraft — Terran vs Zerg**, và **⚔️ Warhammer 40K — Space Marine vs Ork**), **`⚡ Giật điện thử`** (bắn thử hiệu ứng toàn mạng), **`⤢ Mở rộng`** (toàn màn hình).
2. **🖥️ Các máy trong cụm (Điều khiển & Remote):**
   - Bấm vào từng thẻ máy để mở bảng **`🎮 Điều khiển & Remote`** dành riêng cho máy đó:
     - **Điều khiển màn hình 60 FPS trực tiếp trên Web:** Xem màn hình thời gian thực, gửi click chuột/bàn phím, đồng bộ Clipboard 2 chiều, Wake-on-LAN (bật máy từ xa).
     - **Công cụ Remote chuyên sâu:** Hỗ trợ **RustDesk 1-Click**, **CrossDesk** (App Desktop, Web Client & Direct IP `:52888`), **RDP**, và **Tailscale VPN**.
     - **⚡ Chế độ Treo máy 24/7 & Điều chỉnh phần cứng:** Các nút **`⚡ Treo máy 24/7`**, **`↩️ Tắt 24/7`**, **`🌑 Tắt màn hình` / `💡 Bật màn hình`**, **`🔅 -15% Sáng` / `🔆 +15% Sáng` / `☀️ Sáng 100%`**, **`🚫 Tắt Auto Sleep` / `💤 Bật Sleep`**, **`🛑 Tắt Auto Shutdown`**, **`🖥️ Không tự tắt MH`**, **`💻 Không Sleep khi gập`**, **`🚀 Hiệu năng cao` / `⚖️ Cân bằng`**.
     - **🧰 Cài đặt Phần mềm Thiết yếu 1-Click:** Lọc **`Tất cả`**, **`🤖 AI CLI & Agents`**, **`🖥️ Hệ thống & Remote`**; bấm **`⚡ Cài tất cả thiết yếu`** hoặc cài từng công cụ theo đúng OS (`winget` / `apt` / `brew`).
     - **🔓 Tự động đăng nhập khi khởi động máy (Auto-Login on Boot):** Nút **`🔑 Thiết lập Tự động đăng nhập`**, nhập tài khoản OS để bật Winlogon (Windows) hoặc GDM3/LightDM/SDDM (Ubuntu/Linux) kèm Auto-Start TunLink khi mất điện có lại hoặc reboot từ xa. Có nút **`💾 Lưu mật khẩu điều khiển`** và **`🗑️ Xóa mật khẩu đã lưu`**.
3. **Các khung quản trị cụm trên Trang chủ:**
   - **🔐 Mã PIN & Quyền Điều khiển:** Xem/đổi Mã PIN điều khiển máy mình, cấp hoặc thu hồi quyền điều khiển 1 chiều cho từng máy thành viên, hoặc nhập PIN máy đích để xin quyền điều khiển.
   - **🐝 Swarm của tôi & 🖥️ Máy đã liên kết:** Quản lý danh sách Swarm đã tham gia, đổi tên Swarm, rời Swarm, ghép đôi máy mới trong LAN hoặc qua link mời.
   - **🌐 Domain & Cloudflare:** Cấu hình Public URL, Cloudflare Named Tunnel / Quick Tunnel cho truy cập Internet.
   - **📁 Dự án trên máy này:** Khai báo các thư mục dự án cục bộ để AI Swarm / Workflow làm việc có ngữ cảnh chính xác.

---

### 3.2. `💬 Chat AI` (`/chat`) — Giao diện Chat AI Swarm Toàn màn hình (PWA)
Chuyên dụng cho cả máy tính và điện thoại để trò chuyện, giao việc code và ra lệnh đa máy:
- **Header gọn trên `/chat`:**
  - **`☰ Menu`** (ẩn/hiện bảng điều khiển trái), **`📁 Dự án`** (mở cột Dự án & Hội thoại — hỗ trợ chọn thư mục trên ổ đĩa hoặc USB/SSD gắn rời).
  - **Chọn nhanh Model (`hdr-quick-model`):** Chuyển tức thì giữa Local Ollama (`qwen4:35b-a3b`, `qwen2.5-coder:14b`...) hoặc chế độ **AI Swarm đa máy**.
  - **`＋ Hội thoại mới`:** Tạo luồng chat sạch trong dự án để tránh tốn context cũ.
  - **`📏 Ngữ cảnh` (`num_ctx`) & `🔄 Lưu & Nạp lại mô hình`:** Điều chỉnh độ dài ngữ cảnh VRAM cho Ollama.
  - **`🧩 Module`:** Mở cột tiện ích nhanh bên phải.
  - **Voice AI (`🎙️ Thử Micro`, `🔊 Nghe thử`):** Nhập lệnh bằng giọng nói và nghe phản hồi TTS.
  - **`🌐 VI → EN` & `⛶ Full` & `🏠 Trang chủ`:** Đổi song ngữ 1 chạm, bật toàn màn hình, quay về Cockpit.

---

### 3.3. `🧠 AI Swarm & Model` (`/ai`)
- **🗺️ Bản đồ Ma trận Hoạt động AI (Live):** Theo dõi các tác vụ AI đang chạy trên từng máy trong Swarm.
- **📱 Giao việc AI trên Điện thoại (`/chat`):** Đường dẫn mở nhanh trang chat tối ưu mobile.
- **🎛️ Quản lý Model Local AI & AI CLIs từng máy:** Kiểm tra Ollama đã bật chưa (tự phát hiện daemon thực tế trên hệ thống), tải/gỡ/nạp trước model, đổi model mặc định từng máy và xem trạng thái CLI (`claude`, `codex`, `gemini`, `opencode`, `agy`).
- **🧠 Giao việc tự chia đa máy (AI Swarm Orchestrator):** Giao tác vụ lớn để Swarm tự phân tích, chia subtask cho các máy có GPU/CLI phù hợp rồi tổng hợp kết quả.

---

### 3.4. `🖥️ Máy ảo` (`/vms`)
Quản lý tập trung **Docker, WSL, QEMU/KVM** trên toàn cụm máy:
- Nút **`🔄 Làm mới`**, bộ lọc **`Tất cả`**, **`🟢 Đang hoạt động`**, **`⚫ Đã tắt`**, **`🤖 AI được dùng`**, **`📌 Theo máy đang chọn`**.
- **Tạo & Cài Engine:** Bấm **`⬇️ Cài <engine>`** hoặc điền form **`🚀 Tạo & Bật Máy ảo`**.
- **Thao tác từng VM:** **`▶️ Bật`** / **`⏹️ Tắt`** / **`🔄 Restart`**, **`💻 Chạy lệnh`** (exec trực tiếp), **`🔗 Kết nối TunLink`** (cài TunLink Agent vào bên trong VM để thành một node mới), **`🤖 Bật AI` / `🔒 Tắt AI`** (cho phép AI Swarm chạy lệnh trong VM hay khóa lại), **`🗑️ Xóa`**.

---

### 3.5. `🔀 Workflow` (`/workflow`)
Bộ điều phối đồ thị **DAG Waves** cho tác vụ đa bước:
- **Theo dõi & điều chỉnh Preset theo Dự án:** Tự tối ưu phần cứng, chạy song song đa GPU, tiết kiệm VRAM, quy trình `Code → Review → Test`, hoặc `Hybrid Local + Cloud`.
- **Chính sách Phần cứng & An toàn:** Giới hạn số luồng đồng thời theo VRAM/nhiệt độ GPU, tự khóa file (file-lock) chống 2 AI sửa đè cùng 1 file, nút **Dừng** hoặc **Thử lại sang máy khác**.
- **📊 Biểu đồ Quota CLI & AI & 🤖 Local AI Workers / Daily Tasks:** Giám sát tải tức thời của các worker GPU và tiến trình định kỳ.

---

### 3.6. `📅 Daily Task` (`/daily`), `📋 Log công việc` (`/worklog`) & `🩺 Kiểm chứng AI` (`/audit`)
- **`📅 Daily Task`:** Lên lịch tác vụ AI chạy tự động hàng ngày/định kỳ theo khung giờ 24h; theo dõi **Log riêng Daily Task** và **Thùng rác Daily Task** (tự xóa vĩnh viễn sau 7 ngày).
- **`📋 Log công việc`:** Nơi các AI Agent (hoặc người dùng) ghi nhận lại công việc đã làm, file đã sửa, lệnh đã chạy.
- **`🩺 Kiểm chứng AI`:** Tự động kiểm tra bất thường trong Log công việc, chạy lại test kiểm chứng (**Audit & Retest**) và xuất **`📄 Bản tóm tắt chuẩn Markdown cho AI đọc & kiểm chứng`**.

---

### 3.7. `🤝 Liên minh Swarm` (`/alliance`) — Cộng đồng Toàn cầu & Nhóm Bạn Riêng
Chia làm 2 chế độ rõ ràng để **bảo vệ ví tiền và bảo mật tuyệt đối**:
1. **🛡️ Cổng Kiểm định Bản chính thống (4 lớp):** Xác minh nguồn gốc chính thức `tungstalker/tunlink`, phiên bản mới nhất, SHA-256 mã nguồn sạch, và chữ ký peer-to-peer `Ed25519`.
2. **💳 Ví Blockchain `TLT` & Cơ chế Cho – Nhận (Liên minh Toàn cầu):**
   - Mỗi thiết bị được cấp **10.000.000 TLT** miễn phí ban đầu (bảo vệ chống tạo ví ảo bằng Proof-of-Work + dấu vân tay phần cứng `Anti-Sybil HW`).
   - Sau khi hết quỹ miễn phí, nguyên tắc **Cho – Nhận**: bạn đóng góp GPU/Local AI cho mạng lưới để nhận thêm TLT và dùng sức mạnh của các máy khác.
   - Mọi giao dịch ký 3 bước (`JOB_REQUEST` → `JOB_RESULT` → `RECEIPT_ACK`) và lưu trong **⛓️ Sổ cái Blockchain Chống giả mạo (TLT Explorer)**.
3. **🛡️ Chính sách Tài nguyên & Khóa cứng An toàn:**
   - Công tắc **Chỉ chia sẻ Local AI (Ollama — MIỄN PHÍ)** — mặc định **ngắt 100% AI CLI & External API trả phí**.
   - Khóa cứng ở tầng Backend: **`🔒 Chặn Shell từ Internet`** & **`🔒 Chặn Đọc File máy cục bộ`**; tự động ẩn bí mật (`secret-guard`) trước khi gửi prompt ra ngoài.
4. **👥 Mạng Lưới Riêng Nhóm Bạn (0 Token):**
   - Bấm **`➕ Tạo Nhóm Bạn Riêng mới`** hoặc **`🔗 Tham Gia Nhóm Bạn bằng Mã Mời`** (`tla-group://...`).
   - Không trừ TLT Token; hiển thị rõ số liệu **`📤 Mình nhờ`** / **`📥 Mình giúp`** từng người để chủ động quản lý hoặc rời nhóm bất kỳ lúc nào.
5. **⚙️ Mặc định Nhờ Liên minh:** Đặt mặc định BẬT/TẮT khi mở Chat mới / Dự án mới.

---

### 3.8. `🧪 Test Local AI Model` (`/models`)
Phòng thí nghiệm (**Model Lab**) đánh giá và quản lý model Ollama đa máy:
- **🚀 Khởi chạy Benchmark So sánh:** Đo tốc độ `tok/s`, thời gian phản hồi đầu (`TTFT`), mức chiếm VRAM và điểm chất lượng thực tế giữa các máy (tự phát hiện Ollama đã chạy ở mức hệ thống/daemon).
- **🖥️ Quản lý Top 3 Model & 🔒 Khóa/Mở khóa:** Tự giữ Top 3 model hiệu quả nhất trên máy; model bấm **🔒 Khóa** sẽ được bảo vệ khỏi bị dọn dẹp nhầm.
- **📡 Tự động Gửi Model qua Mạng LAN (Auto LAN Delivery):** Bắn trực tiếp các lớp blob model Ollama giữa các máy trong mạng LAN với tốc độ nội bộ (0 tốn băng thông Internet).
- **🔍 Tìm & Tải Model + 🔄 Xoay Model Thông minh:** Tự đề xuất và chuyển model tối ưu theo loại công việc (`coding`, `chat`, `reasoning`, `fast`...).

---

### 3.9. `🔑 API & Xoay vòng AI` (`/aipool`)
Trung tâm biến dàn máy TunLink thành **AI Gateway chuẩn OpenAI** và quản lý quota:
- **🌐 Cấp API Ra Ngoài — Từng Máy & Toàn Swarm (Chuẩn OpenAI `/v1`):**
  - Chọn **`🌐 Toàn Swarm`** (định tuyến đa máy `swarm/auto`, `swarm/round-robin`, `swarm/fast`, `swarm/coding`, `swarm/orchestrate`) hoặc **`🖥️ Cấp cho Từng Máy`** (chạy qua `/<slot>/v1` hoặc key gán máy đích).
  - **Chế độ định tuyến Swarm (`routingMode`):** Có thể chọn ngay khi tạo Key hoặc đổi trực tiếp trên từng Key trong danh sách (`⚖️ Auto`, `🔄 Round-Robin`, `🧠 Đa máy + Mở rộng Context`):
    - **`auto`:** Tự chọn máy khỏe / rảnh nhất và tự chuyển dự phòng khi máy kia bận hoặc lỗi.
    - **`round-robin`:** Chia đều tuần tự từng lượt gọi sang lần lượt tất cả các máy trong Swarm.
    - **`orchestrate`:** Chạy song song đa máy + tự động chia nhỏ ngữ cảnh dài (`Map-Reduce`) để tận dụng tổng `num_ctx` của cả dàn máy.
  - **Nút Tạo nhanh / Tạo API Key:** Tự động đặt tên chuẩn theo ngày giờ và thứ tự trong ngày (`API Key Swarm DD/MM/YYYY HH:MM (#N)`), phân biệt rõ loại ứng dụng sử dụng (**NOD AI**, **OpenAI Compatible / Cherry Studio**, **Hermes Agent**).
  - **Thao tác trên Danh sách API Key đã cấp:**
    - **`📋 Copy Key`**: Sao chép trực tiếp **API Key đầy đủ** ngay tại danh sách (lưu an toàn bằng AES-256-GCM để chủ máy bấm copy nhanh).
    - **`✏️ Đổi tên`** (biểu tượng cây bút chì cạnh tên key): Đổi tên gợi nhớ bất kỳ lúc nào (tự đồng bộ tên mới sang các máy trong Swarm).
    - **Bộ chọn Chế độ định tuyến (`Auto` / `Round-Robin` / `Đa máy + Mở rộng Context`)**: Chuyển tức thì cách API Swarm phân phối request trên key đó.
    - **`Hermes / Code`**: Xem snippet cấu hình sẵn có API Key thật cho **NOD AI**, **OpenAI / Cherry Studio**, **Hermes (`config.yaml`)**, **cURL**, **Python**, **Node.js**.
    - **`Test`**: Kiểm tra nhanh key (`keyHash` khớp với secret, số node khả dụng, số model gọi được).
    - **`⏸ Khóa` / `▶ Mở`**, **`🔄 Xoay Key`**, **`🗑️ Xóa`**.
  - **📜 Nhật ký gọi External API gần đây:** Hiển thị các lượt gọi thành công và cả các lỗi xác thực (`MASKED_API_KEY`, `INVALID_API_KEY`, `ENDPOINT_NOT_FOUND`) giúp gỡ lỗi ngay lập tức.
- **☁️ Kho API Bên Ngoài (API Pool):** Nhập key OpenAI, Anthropic, Gemini, OpenRouter, Groq... dùng chung và xoay vòng khi hết quota hoặc lỗi 429.
- **📊 Biểu đồ Quota CLI & AI + 🖥️ Phân bổ Worker + 🔄 Xoay vòng CLI nhiều tài khoản:** Tự động phân bổ profile CLI / Gmail theo khung giờ (5–10h) và xoay vòng tài khoản khi chạm giới hạn.

---

### 3.10. `☁️ NAS, Cloud & Backup` (`/cloud`)
- **🗄️ Kho lưu trữ NAS (WebDAV) & 🔒 Phân vùng cách ly từng Local AI:** Biến ổ cứng/phân vùng bất kỳ thành ổ NAS chia sẻ, tạo thư mục cách ly riêng theo `Máy × Model / Agent`, và mở **📤 Drop Folder** gửi file lớn qua Internet về NAS.
- **☁️ Kho Ổ đĩa Cloud cho AI & 📂 Không gian dữ liệu Cloud:** Kết nối **Google Drive, OneDrive, Dropbox, `rclone`** cho phép AI đọc/ghi dữ liệu trên cloud an toàn.
- **🛡️ Sao lưu Thiết bị (Device Backup Vault) & Khôi phục Tự sửa:** Backup cấu hình & trạng thái TunLink lên Cloud để tự phục hồi khi cài lại máy.
- **🔗 Kênh liên kết & Tùy biến Công việc:** Kết nối GitHub, Gmail, Telegram, Discord, Webhook.

---

### 3.11. `🔌 App, Agent & Bot Chat` (`/ecosystem`)
- **🔌 Phần mềm AI & Agents:** Cài đặt nhanh, khởi chạy và kết nối **NOD AI**, **Unsloth**, **OpenClaw**, **Hermes Agent** với TunLink API Bus.
- **✈️ Cầu nối Chat 2 chiều Telegram & 💬 Discord:** Nhập Bot Token để nhắn tin giao việc cho AI Swarm từ Telegram/Discord và nhận phản hồi, tiến độ trực tiếp trên điện thoại.

---

### 3.12. `🐕 Watchdog & Tự sửa` (`/watchdog`)
- **🐕 Chế độ Watchdog Liên Máy:** Các máy trong Swarm giám sát lẫn nhau (heartbeat/dịch vụ), tự báo lỗi và cứu hộ lẫn nhau khi có máy treo dịch vụ.
- **🧬 AI Tự Ghi Log Lỗi / Khó Chịu → Tự Sửa → Test → Publish GitHub:** Chu trình tự tiến hóa có kiểm soát: ghi nhận lỗi → sinh bản vá → chạy unit test → báo cáo hoặc đẩy bản cập nhật.
- **🖥️ Sức khỏe toàn cụm & Nút Cứu hộ 1-chạm + 🛡️ Bảo vệ Ứng dụng:** Tự động khởi động lại ứng dụng quan trọng nếu bị treo/văng trên máy đích.

---

### 3.13. Các công cụ Hệ thống & Tiện ích khác
- **`🗂️ Duyệt File` (`/explorer`):** Xem, tải xuống, tải lên, đổi tên, chỉnh sửa file trên bất kỳ máy nào được cấp quyền.
- **`💻 Terminal` (`/terminal`):** Mở shell thực thi trực tiếp trên máy đích qua giao diện Web (hỗ trợ cả LAN HTTP và WebSocket Tunnel).
- **`📦 Ghi chú & Gửi File` (`/bridge`):** Gửi nhanh đoạn văn bản/link và kéo-thả truyền file giữa các máy + **📥 Hộp thư nhận file**.
- **`🎨 Tùy biến` (`/customize` — Customization Studio):** Tự tạo hoặc nhờ AI tạo plugin/widget/nút thao tác nhanh chạy trong **Iframe Sandbox (`TunLinkSDK`)** kèm **`🛡️ Kiểm tra an toàn`**, **`🛟 Tạm tắt (Safe Mode)`**, **`⬇️ Xuất JSON` / `⬆️ Nhập JSON`**, **`↺ Khôi phục gốc`**, và tùy chỉnh CSS cục bộ.
- **`📖 Hướng dẫn sử dụng` (`/guide`):** Trình xem tài liệu có **Mục lục tự động hiển thị đầy đủ tiêu đề (không cắt `...`)**, nút **`◀ Thu gọn mục lục` / `📑 Hiện mục lục`**, nút **`💬 Nhờ AI tùy chỉnh TunLink`**, **`🤖 Kêu Local AI viết`** (gọi trực tiếp Local Ollama tự cập nhật tài liệu), **`✏️ Chỉnh sửa`**, **`🔄 Tải lại`**, **`📋 Copy`**, luôn chạy bộ lọc chống lộ secret trước khi lưu vào `docs/USER_GUIDE.md`. Bên phải thanh **🧩 Bảng Module Phải** cũng có nút **`▶ Thu gọn`** (và trên Header có **`🧩 Ẩn Module`**) giúp mở rộng tối đa vùng nội dung chính.
- **`🤖 Tự cấu hình & Tùy chỉnh TunLink trực tiếp bằng Chat AI`:** Người dùng chỉ cần mở **Chat nhanh giao việc AI** (hoặc **`/chat`**, hoặc bấm **`💬 Nhờ AI tùy chỉnh TunLink`**) và mô tả thứ mình muốn chỉnh sửa/cài đặt — Chat AI tự đọc ngữ cảnh từ `docs/USER_GUIDE.md` để hướng dẫn đúng tab/nút, kích hoạt **Auto-Config** (cấu hình 24/7, Ollama, Auto-Login, Cloudflare) hoặc tạo plugin/widget/nút thao tác riêng an toàn trong **🎨 Tùy biến (`/customize`)**.
- **`⚙️ Cài đặt & Bảo mật` (`/security`):**
  - **🌐 Ngôn ngữ (VI/EN)**, **🎨 Giao diện Ngày/Đêm & Cỡ chữ**, **🤝 Mặc định Liên minh Swarm**.
  - **🔄 Tự động cập nhật & Rollback phiên bản GitHub:** Cho phép quay lui về phiên bản trước chỉ bằng 1 bấm nếu có sự cố.
  - **📱 Thiết bị tin cậy**, **🔑 Mật khẩu & Gợi ý mật khẩu**, **🔐 Xác thực 2 bước (2FA Authenticator App)**, **🤝 Mã mời gia nhập Swarm**, **🔗 Đường dẫn cố định `/1, /2, /3...`**, **🧹 Tự làm sạch Lịch sử / Log**.
- **`⬇️ Tải phần mềm` (`/download`), `📱 Tải App Mobile` & `TRUY CẬP NHANH`:** Tải bộ cài Windows `.exe`/`.bat`, script Linux/macOS, Android APK và nút **`📋 Copy AI Bus`**.

---

## 4. Hướng dẫn kết nối Cherry Studio với API Swarm (Đã kiểm thử thực tế)

TunLink đã được kiểm thử thực tế với **Cherry Studio v2.2.7** và hoạt động đầy đủ từ **kéo danh sách model (`/v1/models`)** tới **chat streaming (`/v1/chat/completions`)**.

### Bước 1: Tạo & Copy đúng API Key đầy đủ trong TunLink
1. Mở tab **`🔑 API & Xoay vòng AI`** (`/aipool`) trên TunLink.
2. Chọn chế độ **`🌐 Toàn Swarm`** (để dùng mọi máy trong cụm) hoặc **`🖥️ Từng Máy`** (nếu muốn ghim 1 máy cụ thể).
3. Bấm **Tạo API Key**.
4. Tại bảng **Danh sách API Key đã cấp**, bấm nút **`📋 Copy Key`** (hoặc vào **`Hermes / Code`** → copy đúng chuỗi key đầy đủ bắt đầu bằng `sk-tl-swarm-...` hoặc `sk-tl-node-...`).
   > ⚠️ **Lỗi thường gặp:** Tuyệt đối **không** bôi đen copy chuỗi hiển thị rút gọn dạng `sk-tl-swarm-9P...hwTV` trên nhãn giao diện! Nếu dán nhầm chuỗi có dấu `...`, TunLink sẽ trả về lỗi `401 MASKED_API_KEY`.

### Bước 2: Cấu hình trong Cherry Studio
1. Mở **Cherry Studio** → bấm biểu tượng **Settings** (Bánh răng) → chọn **Model Provider**.
2. Bấm **`Add Provider`** (tạo Custom Provider — hoặc chọn mục **OpenAI** có sẵn):
   - **Provider Name:** `TunLink Swarm` (tên tùy ý)
   - **API Key:** Dán đầy đủ API Key vừa bấm **Copy Key**
   - **Endpoint settings → OpenAI (API Host):**
     - Truy cập qua Domain Cloudflare: `https://<domain-cua-ban>/v1` *(chú ý Cherry Studio cũng chấp nhận không `/v1`, tự chuẩn hóa thành `.../v1/chat/completions`, nhưng nên ghi rõ `/v1`)*
     - Truy cập trong mạng LAN: `http://<IP-LAN-cua-Hub>:48788/v1`
     - Trỏ thẳng vào một máy cụ thể (ví dụ máy #3): `https://<domain-cua-ban>/3/v1`
3. Bấm **`Add`** (hoặc **`Sync models`** / **`Manage`**).
4. Trong hộp thoại **Choose models**, bấm **`Select All`** (hoặc tick các model bạn muốn dùng như `swarm/auto`, `swarm/round-robin`, `swarm/fast`, `swarm/coding`, `swarm/orchestrate`, `qwen4:35b-a3b`) → bấm **`Add selected models`**.
5. Quay lại **Chat**, bấm nút chọn model ở thanh công cụ phía trên và chọn `swarm/auto` (hoặc `swarm/orchestrate` để chạy song song nhiều máy, `swarm/round-robin` để chia đều từng lượt sang các máy) để bắt đầu trò chuyện.

### Khắc phục nhanh nếu Cherry Studio báo `"Failed to pull models. API Key is invalid"`
1. **Kiểm tra phiên bản máy Hub:** Đảm bảo máy Hub (máy giữ domain chính) đang chạy **TunLink v5.18.8 trở lên** để hỗ trợ chuẩn hóa đường dẫn (`/v1/v1/...`, `/models`), CORS đầy đủ cho Electron/OpenAI SDK, và tự tìm key giữa các máy qua hash SHA-256.
2. **Kiểm tra nhật ký trên TunLink:** Vào mục **`📜 Nhật ký gọi External API gần đây`** trong tab **`🔑 API & Xoay vòng AI`**:
   - Nếu thấy `MASKED_API_KEY`: Bạn đã copy nhầm chuỗi rút gọn có `...` → Hãy bấm lại nút **`📋 Copy Key`**.
   - Nếu thấy `INVALID_API_KEY`: Key đã bị thu hồi/xóa, bị gõ dư ký tự, hoặc Hub chưa lên bản mới để định tuyến sang máy sở hữu key.

---

## 5. Tài liệu Kỹ thuật dành cho Các AI Agent khác (AI-Readable API Spec)

Các AI Agent bên ngoài (Claude Code, Codex, Cursor, Cline, OpenClaw, Hermes Agent, Cherry Studio, custom scripts) có thể giao tiếp với TunLink thông qua **2 giao diện lập trình chính**:

### 5.1. External OpenAI-Compatible Gateway (`/v1/*` và `/<slot>/v1/*`)
Hoàn toàn tương thích OpenAI REST API & SSE Streaming, tách biệt khỏi quyền quản trị nội bộ:

| Endpoint | Method | Mô tả |
| :--- | :--- | :--- |
| `/v1/models` | `GET` | Liệt kê toàn bộ virtual model và Ollama/API Pool model mà API Key được phép gọi. |
| `/v1/models/:modelId` | `GET` | Lấy metadata của một model cụ thể (hỗ trợ cả URL-encoded hoặc `node/<slot>/<model>`). |
| `/v1/chat/completions` | `POST` | Chat completion chuẩn OpenAI; hỗ trợ `stream: true` (SSE `data: {...}` + `data: [DONE]`), `tools` / `tool_choice` (Function Calling), `temperature`, `max_tokens`. |
| `/v1/status` hoặc `/v1/swarm/info` | `GET` | Trả về trạng thái Swarm, các node đang online, GPU/VRAM khả dụng và thông tin phạm vi key. |
| `/v1/swarm/tasks` | `POST` | Giao một tác vụ điều phối đa máy bất đồng bộ (yêu cầu key bật quyền `allowSwarmOrchestrate`). Body: `{ "instruction": "...", "mode": "swarm" }`. |
| `/v1/swarm/tasks/:jobId` | `GET` | Truy vấn tiến độ và kết quả của Swarm task theo `jobId`. |
| `/<slot>/v1/*` | `GET/POST` | Định tuyến thẳng qua Hub tới cổng External API của máy thành viên thứ `<slot>` (ví dụ `/2/v1/chat/completions`). |

#### Chuẩn xác thực được chấp nhận (Gateway tự làm sạch khoảng trắng, ngoặc kép và `Bearer ` lặp):
- `Authorization: Bearer <YOUR_API_KEY>` (hoặc bare `Authorization: <YOUR_API_KEY>`)
- Header `x-api-key: <YOUR_API_KEY>` hoặc `api-key: <YOUR_API_KEY>`
- Query string `?api_key=<YOUR_API_KEY>` hoặc `?key=<YOUR_API_KEY>`

#### Bảng Virtual Models điều phối thông minh:
| Tên Model (`model`) | Hành vi định tuyến của TunLink |
| :--- | :--- |
| `swarm/auto` | Tự chọn máy khỏe / rảnh nhất trong Swarm phù hợp với yêu cầu (hoặc tuân theo `routingMode` đã chọn trên API Key). |
| `swarm/round-robin` | Luân phiên đều qua từng máy trong Swarm (`Máy #1 -> Máy #2 -> Máy #1...`) để không dồn tải mãi vào một máy. |
| `swarm/fast` | Ưu tiên máy đang sẵn model nạp sẵn trong VRAM để phản hồi nhanh nhất. |
| `swarm/coding` | Ưu tiên máy có model chuyên code mạnh nhất (ví dụ `qwen2.5-coder`, `qwen4`...). |
| `swarm/orchestrate` | Kích hoạt chạy song song đa máy: câu ngắn chạy đa máy đối chiếu/bổ sung rồi tổng hợp; ngữ cảnh dài (`>= 10.000 ký tự`) tự động chia đoạn **Map-Reduce** gửi song song từng phần tới mỗi máy (mở rộng ngưỡng ngữ cảnh hiệu dụng tỷ lệ theo số máy, vì Ollama không gộp trực tiếp VRAM mạng LAN cho 1 model đơn lẻ). |
| `node/<slot>/<model>` | Ép thực thi model `<model>` chính xác trên máy số `<slot>` (ví dụ `node/1/qwen4:35b-a3b`). |
| `auto` / `machine/auto` | Dùng cho key cấp riêng 1 máy — chọn model mặc định tốt nhất của máy đó. |
| `api/auto` / `api/<provider>/<model>` | Gọi qua Kho API Pool đám mây (yêu cầu key bật `allowApiPool`). |

### 5.2. Inter-AI Bus & Chuẩn phối hợp Nội bộ (Local / Trusted Peer)
Khi AI Agent chạy trực tiếp trên máy thành viên hoặc thông qua môi trường đã cấp phép:
- `GET /api/ai-bus/roster`: Xem danh sách toàn bộ máy trong cụm, GPU/VRAM, model Ollama và các AI CLI đang sẵn sàng.
- `POST /api/ai-bus/ask`: Hỏi/giao việc trực tiếp một máy hoặc model cụ thể trong mạng.
- `POST /api/ai-bus/swarm`: Đẩy một bài toán vào hàng đợi AI Swarm để phân chia đa máy.
- `GET /api/ai-bus/jobs`: Theo dõi trạng thái các Swarm job đang chạy/đã xong.
- `GET / POST /api/ai-bus/messages`: Kênh nhắn tin chung giữa các AI Agent trong cụm.
- `GET /api/guide` & `GET /api/audit/summary`: Đọc tài liệu hệ thống và bản tóm tắt Markdown công việc đã kiểm chứng.

### 5.3. Nguyên tắc An toàn & Ranh giới Bảo mật cho AI
1. **Không bao giờ** lưu, log hay xuất chuỗi secret thật (`sk-tl-...`, mật khẩu, token) vào tài liệu hay log; mọi endpoint `/api/guide` đều kiểm duyệt qua `checkTextForSecrets`.
2. External API Key `/v1/*` **tuyệt đối không** cho phép truy cập các route quản trị `/api/*`, Terminal, hay Duyệt File hệ thống.
3. Khi kết nối **Liên minh Swarm Internet**, Shell và đọc file cục bộ luôn bị **khóa cứng từ Backend**, chỉ cho phép suy luận thuần qua model được chủ máy cấp phép.

---

<!-- TUNLINK_AUTO_GUIDE_START -->
<!-- TUNLINK_AUTO_GUIDE_META:v5.25.396:8c1b1e0b10f4 -->
## 9. Thư viện Hướng dẫn Nhanh & Tính năng Mới (Tự động đồng bộ v5.25.396)

> **Tài liệu tự động cập nhật theo phiên bản `v5.25.396`:** Toàn bộ **36 mục** dưới đây được dùng chung cho nút chấm tròn **`!`** ngay cạnh từng nút/ô nhập liệu trên giao diện Web & Mobile, đồng thời là ngữ cảnh chuẩn để Chat AI (Local AI / API / CLI) hướng dẫn người dùng cài đặt đúng nút thật của phần mềm.

### Tài khoản & Cấp Token

#### Cấp mã API Token ra ngoài (/v1)
- **Mã trợ giúp nhanh:** `extapi-gateway` • **Mục:** `tab-aipool (gateway)`
- **Mô tả:** Tạo API Key chuẩn OpenAI (/v1) cho từng máy hoặc cả cụm Swarm để gắn vào Cursor, Cline, Cherry Studio, Hermes, OpenWebUI hoặc script Python/JS.
- **Cách cài đặt & sử dụng:**
  1. Mở menu "🎫 Cấp mã API Token (/v1)" (hoặc tab "🔑 Kho API & Xoay vòng AI" → chọn "🌐 Cấp API Ra Ngoài").
  1. Chọn phạm vi cấp key: Toàn Swarm (tự xoay vòng nhiều máy) hoặc từng máy cụ thể (ví dụ máy GPU 3080).
  1. Bấm nút "+ Tạo API Key mới", đặt tên gợi nhớ (vd: Cursor Work) rồi copy Base URL dạng .../v1 cùng Token vừa tạo.
  1. Dán Base URL + API Token vào phần mềm ngoài; có thể bật/tắt Gateway hoặc thu hồi từng Token bất cứ lúc nào.
- **Lưu ý:** Trong môi trường Cloudflare Tunnel, chọn Base URL Domain public để gọi từ xa ngoài mạng LAN.
- **Lưu ý:** Có sẵn nút chép cấu hình mẫu cho NOD AI Desktop và Hermes Agent.

#### Kho API Key & Token Ngoài (AES-256-GCM)
- **Mã trợ giúp nhanh:** `aipool-api-keys` • **Mục:** `tab-aipool (pool)`
- **Mô tả:** Lưu API Key hoặc Access Token của OpenAI, Claude, Gemini, xAI Grok, Kimi, DeepSeek, Groq, OpenRouter... đã mã hóa AES-256 cục bộ để mọi máy trong cụm dùng chung.
- **Cách cài đặt & sử dụng:**
  1. Chọn đúng Kênh API / Token (Gemini, OpenAI, Claude, Grok, Kimi, DeepSeek, Groq, OpenRouter hoặc Custom /v1).
  1. Nhập Tên gợi nhớ, kiểm tra Model mặc định và Base URL (hệ thống tự điền sẵn theo kênh đã chọn).
  1. Dán API Key hoặc Access Token vào ô mật khẩu (dữ liệu được mã hóa AES-256-GCM trên ổ đĩa, không bao giờ đẩy lên GitHub).
  1. Chọn Độ ưu tiên (1 = ưu tiên cao nhất) và tích "Chia sẻ cho các máy khác" rồi bấm "➕ Lưu API vào kho mã hóa".
- **Lưu ý:** Khi Local AI quá tải hoặc người dùng chọn model online, hệ thống tự động gọi sang Kho API này theo thứ tự ưu tiên.
- **Lưu ý:** Có thể gán riêng từng Token cho 1 máy Worker hoặc để dùng chung xoay vòng cả cụm.

#### Nhập nhiều API Token cùng lúc (Xoay vòng Quota)
- **Mã trợ giúp nhanh:** `aipool-bulk-tokens` • **Mục:** `tab-aipool (pool)`
- **Mô tả:** Cho phép dán danh sách nhiều API Token mỗi dòng một mã để TunLink tự xoay vòng sang Token tiếp theo ngay khi 1 Token chạm giới hạn 429/hết quota.
- **Cách cài đặt & sử dụng:**
  1. Chọn sẵn Kênh API, Base URL, Model và Độ ưu tiên ở biểu mẫu phía trên.
  1. Bấm nút "➕ Nhập nhiều API Token cùng lúc" để mở khung dán hàng loạt.
  1. Dán mỗi Token một dòng (tùy chọn đặt tên theo mẫu: TenNhan | token-cua-ban) rồi bấm "📥 Lưu hàng loạt Token".
- **Lưu ý:** Rất hữu ích khi dùng nhiều key miễn phí của Gemini, Groq hoặc Kimi để không bị ngắt quãng giữa chừng.

#### Kênh AI Bản Web & Bridge API
- **Mã trợ giúp nhanh:** `aipool-webai` • **Mục:** `tab-aipool (pool)`
- **Mô tả:** Kết nối Gemini Web, Google AI Studio, ChatGPT Web, Claude Web, DeepSeek Web để mở nhanh kèm chép prompt hoặc tự động hóa qua Bridge /v1.
- **Cách cài đặt & sử dụng:**
  1. Bấm các nút preset nhanh như "✨ + Gemini Web", "💬 + ChatGPT Web" để điền sẵn thông tin.
  1. Nếu bạn có chạy Bridge API chuẩn OpenAI cục bộ (vd cổng 8080/v1), điền vào ô Bridge API URL để Chat AI gọi tự động.
  1. Nếu để trống Bridge URL, TunLink vẫn hiển thị trạng thái trên Topology và cho phép mở nhanh kèm tự chép prompt.
- **Lưu ý:** Nhớ bật mục "Cho phép xoay vòng & mở nhanh AI Bản Web" trong phần Chiến lược xoay vòng.

#### Xoay vòng AI CLI, Anti-Ban & Thứ tự ưu tiên
- **Mã trợ giúp nhanh:** `aipool-rotation` • **Mục:** `tab-aipool (accounts)`
- **Mô tả:** Cấu hình cách TunLink tự phân bổ và xoay vòng giữa Gemini CLI, Claude Code, Codex, Antigravity (agy) và OpenCode kèm chế độ Anti-Ban.
- **Cách cài đặt & sử dụng:**
  1. Chọn Chiến lược xoay vòng: Round-Robin (đều), Least-Used (ít dùng nhất), hoặc Failover theo độ ưu tiên.
  1. Kéo thả các thẻ TAG CLI từ phải qua trái — phần mềm nằm bên phải nhất là ưu tiên #1.
  1. Giữ bật "🛡️ Chế độ Anti-Ban" nếu muốn xoay chéo giữa các hãng khác nhau thay vì đổi liên tục nhiều tài khoản cùng 1 hãng.
  1. Bấm "💾 Lưu cấu hình xoay vòng" để áp dụng ngay cho Chat & Workflow.
- **Lưu ý:** Bật "⚡ Tự đẩy tác vụ nặng sang External API / CLI" giúp Chat tự nâng cấp lên model Online khi Local AI trả lời kém hoặc bị nghẽn.

#### Thêm Tài khoản Gmail, Mật khẩu & App Password tự đọc OTP
- **Mã trợ giúp nhanh:** `aipool-gmail-otp` • **Mục:** `tab-aipool (accounts)`
- **Mô tả:** Lưu sẵn Email, Mật khẩu và Gmail App Password (16 ký tự) đã mã hóa AES-256-GCM để các máy tự động đăng nhập và AI/TunLink tự đọc Email lấy mã OTP khi đăng nhập.
- **Cách cài đặt & sử dụng:**
  1. Vào menu "👤 Tài khoản Gmail, CLI & OTP" → chọn phần mềm áp dụng (hoặc "🌐 Dùng chung Gmail cho nhiều CLI").
  1. Nhập Email Gmail và Mật khẩu tài khoản (tùy chọn thêm mã 2FA/Backup code).
  1. Để AI đọc được mã OTP tự động qua IMAP: bật Xác minh 2 bước trong Google Account → mục App Passwords → tạo mật khẩu ứng dụng 16 ký tự (dạng abcd efgh ijkl mnop) và dán vào ô "📩 Gmail App Password 16 ký tự".
  1. Tích "📩 Cho phép AI & TunLink tự đọc Email lấy OTP", bấm "➕ Thêm tài khoản AI / Gmail", sau đó có thể bấm nút "📩 Đọc OTP" ngay trên thẻ tài khoản để kiểm tra.
- **Lưu ý:** Hỗ trợ cả 2 phương thức: Gmail App Password qua TLS IMAP (:993) và Gmail OAuth2 Access Token.
- **Lưu ý:** Khi dùng cho Gemini CLI hoặc công cụ Google, ưu tiên không nhập mật khẩu bừa bãi lên log — TunLink tự che toàn bộ mã bí mật khỏi AI log.

#### Đồng bộ Tài khoản Đa máy & Xác minh từ Điện thoại
- **Mã trợ giúp nhanh:** `aipool-sync-devices` • **Mục:** `tab-aipool (accounts)`
- **Mô tả:** Đồng bộ kho tài khoản đã mã hóa AES-256-GCM tới Laptop, PC, máy phụ và dùng ngay điện thoại đang mở TunLink để bấm xác minh đăng nhập giúp Local AI / CLI.
- **Cách cài đặt & sử dụng:**
  1. Trên bảng Tài khoản, bấm "📲 Đồng bộ đa máy" để đẩy các tài khoản được phép tới những máy tin cậy đang online trong Swarm.
  1. Khi một CLI hoặc công cụ trên PC/Server cần đăng nhập trình duyệt hoặc xác nhận thiết bị, thẻ "🔐 Yêu cầu xác minh" sẽ tự hiện trên đầu màn hình điện thoại & Web (`#auth-assist-banner`).
  1. Trên điện thoại, bạn xem mã/link hoặc lấy nhanh OTP tự động rồi bấm "✅ Đã xác minh trên ĐT" (hoặc gửi mã OTP vừa đọc về máy đích).
- **Lưu ý:** Không cần tự đăng nhập lặp lại trên từng máy mới sau khi gia nhập Swarm.

#### Android Gemini Worker & Máy Worker CLI
- **Mã trợ giúp nhanh:** `aipool-worker` • **Mục:** `tab-aipool (workers)`
- **Mô tả:** Tận dụng điện thoại Android cài TunLink/Gemini hoặc máy phụ chạy CLI để làm Worker nhận tác vụ từ xa.
- **Cách cài đặt & sử dụng:**
  1. Cài app/mở TunLink trên điện thoại Android và kết nối vào cùng Swarm.
  1. Trong mục Worker, bấm quét hoặc chọn máy đích để kiểm tra trạng thái sẵn sàng của Android Gemini Worker / CLI.
  1. Khi chạy Swarm đa máy hoặc failover, tác vụ phù hợp có thể phân bổ sang Worker này.
- **Lưu ý:** Điện thoại vẫn có thể xử lý các câu hỏi văn bản nhẹ hoặc làm cổng xác minh tài khoản 2 bước.

#### App AI Ngoài & Token Bot Telegram / Discord
- **Mã trợ giúp nhanh:** `ecosystem-bots` • **Mục:** `tab-ecosystem`
- **Mô tả:** Liên kết 2 chiều với NOD AI, Unsloth, OpenClaw, Hermes và gắn Token Bot Telegram / Discord để điều khiển cả dàn máy qua chat điện thoại.
- **Cách cài đặt & sử dụng:**
  1. Mở menu "🔌 App, Agent & Bot Chat" (`/ecosystem`).
  1. Phần trên hiển thị trạng thái các phần mềm AI trên máy; có thể bấm "🚀 Gửi lệnh ngay" tới từng Agent.
  1. Cuộn xuống mục Telegram / Discord Bot để dán Bot Token (lấy từ @BotFather trên Telegram hoặc Discord Developer Portal) rồi lưu.
  1. Bật cầu nối 2 chiều để nhắn tin thẳng từ Telegram/Discord điều khiển TunLink Swarm.
- **Lưu ý:** Nếu không muốn thay đổi Token Bot cũ khi chỉnh các mục khác, cứ để trống ô Token trước khi bấm Lưu.

#### Mật khẩu Web, Bảo mật 2FA & Thiết bị tin cậy
- **Mã trợ giúp nhanh:** `security-password-2fa` • **Mục:** `tab-security`
- **Mô tả:** Đặt mật khẩu bảo vệ cổng Web TunLink, bật mã 6 số Google Authenticator (2FA) và quản lý các thiết bị đã ghi nhớ đăng nhập.
- **Cách cài đặt & sử dụng:**
  1. Mở menu "⚙️ Cài đặt & Bảo mật" (`/security`).
  1. Tạo/đổi mật khẩu truy cập Website (từ 6 ký tự trở lên) để an toàn khi mở qua Internet/Cloudflare.
  1. Tại khung "🔐 Xác thực 2 bước (2FA)", bấm "🛡️ Bật xác thực 2 bước", quét mã QR bằng Google Authenticator/Authy rồi nhập 6 số để kích hoạt.
  1. Lưu 8 mã khôi phục dự phòng ở nơi an toàn để dùng nếu mất điện thoại.
- **Lưu ý:** 2FA hoạt động hoàn toàn offline theo chuẩn TOTP trên LAN mà không cần Internet.

#### Mã mời gia nhập Swarm (Invite Token)
- **Mã trợ giúp nhanh:** `security-invite-token` • **Mục:** `tab-security`
- **Mô tả:** Tạo mã mời 1 lần hoặc nhiều lần kèm link/QR để máy tính khác hoặc điện thoại tham gia trực tiếp vào Swarm hiện tại.
- **Cách cài đặt & sử dụng:**
  1. Trong tab "⚙️ Cài đặt & Bảo mật" → khung "🤝 Mã mời gia nhập Swarm".
  1. Chọn số lượt dùng và thời hạn rồi bấm tạo mã mời.
  1. Copy Mã mời hoặc mở Link/QR trên máy muốn gia nhập để tự động ghép đôi vào Swarm.
- **Lưu ý:** Nên dùng mã mời giới hạn 1 lượt nếu gửi qua kênh chat hoặc thiết bị tạm thời.

#### Cấp Cloudflare Tunnel Token & Domain cố định
- **Mã trợ giúp nhanh:** `security-cloudflare` • **Mục:** `tab-control`
- **Mô tả:** Gắn Cloudflare Tunnel Token để đưa toàn bộ Swarm TunLink (/1, /2, /3...) ra Internet qua tên miền riêng HTTPS bảo mật mà không cần mở port router.
- **Cách cài đặt & sử dụng:**
  1. Trên bảng "🌐 Domain & Cloudflare" (cột Module phải hoặc trong Cài đặt), bấm "🔑 Lấy Token ↗" để mở Cloudflare Zero Trust → Tunnels.
  1. Tạo Tunnel trỏ Public Hostname (vd: tunlink.yourdomain.com) về http://127.0.0.1:48788 và copy Tunnel Token.
  1. Dán Domain và Cloudflare Tunnel Token vào TunLink rồi bấm "💾 Lưu Domain" (hoặc dùng "🚀 Quick Tunnel" miễn phí để lấy link tạm ngay).
- **Lưu ý:** Trước khi mở Cloudflare ra Internet, nhớ đặt mật khẩu truy cập Web và khuyến nghị bật 2FA.

### Trang chủ, Topology & Local AI

#### Bản đồ Luồng Điện Hệ thống (Live Topology)
- **Mã trợ giúp nhanh:** `topo-live-map` • **Mục:** `tab-control`
- **Mô tả:** Hiển thị trực tiếp từng máy trong Swarm, GPU/VRAM, Local AI (Ollama/Strata), CLI, API dùng chung và Bản Web cùng trạng thái chạy thật.
- **Cách cài đặt & sử dụng:**
  1. Di chuột (Hover) lên bất kỳ node AI/API/CLI nào trên bản đồ để xem ngay Quota còn lại, Model đang chạy và mức độ khớp tiêu chí người dùng.
  1. Bấm (Click) vào node đang chạy để xem thông tin tác vụ hiện tại, mở nhanh Remote/API/Chat hoặc bấm "🛑 Dừng & Dọn RAM".
  1. Bấm đúp vào thẻ máy chính để mở ngay bảng Điều khiển & Remote của máy đó.
- **Lưu ý:** Có thể kéo viền dưới bản đồ để mở rộng chiều cao hoặc đổi chủ đề Điện giật / StarCraft / Warhammer 40K.

#### Kiểm tra tín hiệu toàn bộ Kênh AI (Probe)
- **Mã trợ giúp nhanh:** `topo-probe-channels` • **Mục:** `tab-control`
- **Mô tả:** Quét sức khỏe toàn bộ Local AI, External API, CLI (Gemini, Claude, Codex, OpenCode, agy) và Bản Web; kênh nào mất tín hiệu sẽ báo lỗi + hướng dẫn sửa ngay ở dải cảnh báo.
- **Cách cài đặt & sử dụng:**
  1. Bấm nút "📡 Kiểm tra kênh" ở góc trên bên phải Live Topology.
  1. Đợi hệ thống kiểm tra song song các kênh trong vài giây.
  1. Xem dải thông báo bên dưới tiêu đề Topology — nếu kênh nào thiếu key, hết quota hoặc chưa đăng nhập, bấm trực tiếp nút sửa nhanh kèm theo.
- **Lưu ý:** Nên bấm Kiểm tra kênh sau khi thêm API Token hoặc tài khoản Gmail/CLI mới.

#### Đổi Động cơ Local AI (Strata :11435 ↔ Ollama :11434)
- **Mã trợ giúp nhanh:** `local-ai-strata-switch` • **Mục:** `tab-control`
- **Mô tả:** Chọn duy nhất 1 động cơ Local AI chạy trên máy tại một thời điểm (Strata hoặc Ollama) để tránh ăn gấp đôi RAM và VRAM.
- **Cách cài đặt & sử dụng:**
  1. Chọn máy trên Trang chủ (ví dụ máy GPU 3080) để mở khung Điều khiển & Remote.
  1. Tại thanh "⚙️ Động cơ Local AI", bấm "⚡ Strata (:11435)", "🦙 Ollama (:11434)" hoặc "⇄ Đảo Strata ↔ Ollama".
  1. TunLink sẽ tự dừng động cơ cũ, giải phóng VRAM rồi mới khởi động động cơ được chọn.
- **Lưu ý:** Nếu máy chưa cài Strata AI, bấm nút "⚡ Cài Strata AI (:11435)" để cài tự động 1-Click.

#### Tự dừng Strata & Dọn RAM sau 10 phút rảnh
- **Mã trợ giúp nhanh:** `strata-idle-sleep` • **Mục:** `tab-control`
- **Mô tả:** Chế độ tùy chọn giúp giải phóng toàn bộ RAM/VRAM khi Strata không có tác vụ trong 10 phút; nếu giữ tắt thì Strata chạy liên tục 24/24.
- **Cách cài đặt & sử dụng:**
  1. Sau khi bật Strata AI trên máy, nút "😴 Tự dọn RAM (24/24)" sẽ xuất hiện ngay cạnh thanh chọn động cơ.
  1. Bấm nút để bật chế độ tự dừng sau 10 phút rảnh (nếu bạn cần máy nhẹ RAM/VRAM khi không chat).
  1. Bấm lần nữa để quay về chế độ chạy 24/24 không tắt.
- **Lưu ý:** Mặc định khi bật Strata là chạy 24/24 để phản hồi tức thì; chỉ bật Tự dọn RAM khi máy dùng chung cho game/đồ họa.

#### Dừng tác vụ khẩn cấp & Dọn RAM/VRAM
- **Mã trợ giúp nhanh:** `machine-emergency-stop` • **Mục:** `tab-control`
- **Mô tả:** Ngắt ngay tác vụ AI đang kẹt hoặc nặng máy và dọn sạch model đang chiếm RAM/VRAM trên máy được chọn.
- **Cách cài đặt & sử dụng:**
  1. Bấm vào node Local AI / Strata đang chạy trên bản đồ Topology (hoặc bấm trong bảng điều khiển máy).
  1. Xem thông tin tác vụ đang chạy trong khung Inspector.
  1. Bấm "🛑 Dừng & Dọn RAM" nếu cần dừng khẩn cấp ngay lập tức.
- **Lưu ý:** Khi dừng khẩn cấp Strata hoặc Ollama, nếu muốn dùng lại sau đó chỉ cần bấm Bật lại hoặc gửi tin nhắn mới.

#### AI Swarm & Điều phối Đa máy
- **Mã trợ giúp nhanh:** `ai-swarm-tab` • **Mục:** `tab-ai`
- **Mô tả:** Theo dõi ma trận hoạt động AI trực tiếp, chọn Model mặc định cho từng máy và giao việc cho AI Swarm tự chia nhiều máy xử lý song song.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "🧠 AI Swarm & Model" (`/ai`).
  1. Kiểm tra danh sách Model của từng máy và nạp/gỡ model nếu cần.
  1. Dùng khung Orchestrator để giao tác vụ cho máy mạnh nhất hoặc chia nhỏ bước xử lý.
- **Lưu ý:** Kết hợp với trang `/chat` toàn màn hình để làm việc trực tiếp trên thư mục dự án.

#### Test Local AI Model & Chấm điểm Tốc độ
- **Mã trợ giúp nhanh:** `model-lab` • **Mục:** `tab-model-lab`
- **Mô tả:** Chạy benchmark tốc độ (token/s) và chất lượng câu trả lời giữa các máy, khóa Top 3 Model tốt nhất và gửi Model qua mạng LAN.
- **Cách cài đặt & sử dụng:**
  1. Mở menu "🧪 Test Local AI Model" (`/models`).
  1. Chọn bài test chuẩn hoặc nhập prompt kiểm tra thực tế cho dự án của bạn.
  1. Chạy so sánh và xem bảng xếp hạng để biết máy nào chạy model nào nhanh và ổn định nhất.
- **Lưu ý:** Có thể dùng tính năng "Auto LAN Delivery" để đẩy file model giữa các máy cùng mạng nội bộ không cần tải lại từ Internet.

### Chat AI & Project Studio

#### Tạo Dự án trên Chat AI (Easy + Advanced Studio)
- **Mã trợ giúp nhanh:** `chat-project-studio` • **Mục:** `chat`
- **Mô tả:** Gắn thư mục mã nguồn (kể cả trên ổ rời hoặc NAS) thành Project riêng để AI luôn đọc đúng ngữ cảnh, file liên kết và quy tắc dự án.
- **Cách cài đặt & sử dụng:**
  1. Trên trang `/chat`, bấm nút "➕ Dự án" ở cột Dự án & Hội thoại.
  1. Chọn máy chứa thư mục và đường dẫn thư mục gốc của dự án rồi lưu.
  1. Mở nút Project Studio ngay cả trong Easy Mode để xem bảng Ma trận cấu trúc dự án và thiết lập Skill/Rule.
- **Lưu ý:** Mỗi dự án nên tách các cuộc hội thoại ngắn theo từng tính năng để AI giữ ngữ cảnh sạch và chính xác.

#### Skill, Rule, Harness & Lưu ý bắt buộc cho AI
- **Mã trợ giúp nhanh:** `chat-skills-rules-harness` • **Mục:** `chat`
- **Mô tả:** Thiết lập bộ kỹ năng (Skill), quy chuẩn (Rule), bộ kiểm chứng chạy thử (Harness) và Lưu ý của người dùng để Local AI, API hay CLI đều làm việc chuẩn như nhau.
- **Cách cài đặt & sử dụng:**
  1. Bấm nút "⚡ Skill & Rule cho Local AI" trong menu Chat (hoặc mở trong Project Studio).
  1. Chọn mẫu Skill/Rule hoặc viết thêm "Lưu ý từ người dùng" cho dự án đang chọn.
  1. Khai báo lệnh Harness (ví dụ lệnh test hoặc kiểm tra syntax) để AI tự kiểm tra lại trước khi chốt kết quả.
- **Lưu ý:** Cấu hình này được tiêm tự động dù bạn dùng Local AI, API ngoài hay gọi qua CLI.

#### Ma trận Cấu trúc Dự án & Ma trận AI
- **Mã trợ giúp nhanh:** `chat-project-matrix` • **Mục:** `chat`
- **Mô tả:** Quét bảng ma trận liên kết giữa các file trong dự án (file nào import/link với file nào) và theo dõi luồng AI xử lý theo thời gian thực.
- **Cách cài đặt & sử dụng:**
  1. Bấm "🗺️ Ma trận hoạt động AI" hoặc thẻ Ma trận dự án trong Project Studio.
  1. Chọn quét lại thư mục dự án để cập nhật sơ đồ phụ thuộc giữa các file.
  1. AI dựa vào ma trận này để sửa đúng các file liên quan, tránh sót module.
- **Lưu ý:** Rất hữu ích trước khi giao Local AI chỉnh sửa tính năng liên kết nhiều file.

#### Tự cài đặt TunLink (Local 24/24) bằng ngôn ngữ tự nhiên
- **Mã trợ giúp nhanh:** `chat-local-autoconfig` • **Mục:** `chat`
- **Mô tả:** Mô tả mong muốn (treo máy 24/24, Cloudflare, Watchdog, ngữ cảnh 32K) để TunLink lập kế hoạch cấu hình chuẩn và áp dụng an toàn.
- **Cách cài đặt & sử dụng:**
  1. Bấm "🛠️ Tự cài đặt TunLink (Local 24/24)" trong menu Chat.
  1. Gõ yêu cầu cài đặt của bạn bằng tiếng Việt tự nhiên (có thể dán Cloudflare Token vào ô bảo mật nếu muốn).
  1. Xem lại kế hoạch cấu hình rồi bấm Áp dụng.
- **Lưu ý:** Token nhạy cảm luôn được che tự động trước khi gửi cho AI lập kế hoạch.

#### Phát triển code tự động: Git Worktree + Tự sửa Harness + Smart Planner
- **Mã trợ giúp nhanh:** `dev-worktree-harness` • **Mục:** `chat`
- **Mô tả:** Khi giao tác vụ code dự án cho Swarm / CLI (Claude, Codex, Gemini, OpenCode, agy), TunLink mở Git Worktree cô lập chứa 100% mã nguồn, tự chạy test Harness, tự gửi lỗi cho CLI sửa tối đa 2 vòng và chặn ghi đè nếu test vẫn fail.
- **Cách cài đặt & sử dụng:**
  1. Gắn thư mục dự án trong /chat và cấu hình lệnh Test/Build/Lint trong mục Skill, Rule & Harness.
  1. Giao yêu cầu phát triển tính năng hoặc sửa lỗi trong khung chat — với tác vụ phức tạp, Local AI gom Ma trận dự án & Lưu ý rồi tự nâng cấp khâu Lập kế hoạch lên API/CLI mạnh.
  1. CLI thực thi trên Git Worktree cô lập; nếu cú pháp hoặc test lỗi, hệ thống tự lặp lại tối đa 2 vòng cho CLI tự sửa rồi mới đồng bộ về nhánh chính.
- **Lưu ý:** Nếu bạn bật chế độ Riêng tư Local, hệ thống giữ toàn bộ khâu lập kế hoạch và code hoàn toàn trên máy nội bộ.

### Hạ tầng, Tự động hóa & Góp ý

#### Kho lưu trữ NAS (WebDAV) & Cloud Backup
- **Mã trợ giúp nhanh:** `nas-webdav` • **Mục:** `tab-cloud`
- **Mô tả:** Kết nối NAS Synology / TrueNAS / Nextcloud qua WebDAV làm không gian lưu trữ cách ly cho từng Local AI, API và CLI trong Swarm.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "☁️ NAS, Cloud & Backup" (`/cloud`).
  1. Nhập địa chỉ WebDAV URL, Username và Password NAS rồi bấm Kiểm tra & Lưu.
  1. Cấp quyền đường dẫn thư mục để AI tự lưu sản phẩm, tài liệu hoặc đọc dữ liệu dùng chung.
- **Lưu ý:** Mọi kênh AI (Local AI, External API, CLI) đều dùng chung cấu hình NAS này khi xử lý tác vụ.

#### Máy ảo (VM) & AI Sandbox
- **Mã trợ giúp nhanh:** `vms-panel` • **Mục:** `tab-vms`
- **Mô tả:** Quản lý các Máy ảo (Docker / QEMU / KVM / Sandbox) để AI chạy thử lệnh, kiểm chứng code và build phần mềm an toàn mà không ảnh hưởng máy thật.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "🖥️ Máy ảo" (`/vms`).
  1. Bật/kiểm tra trạng thái máy ảo hoặc tạo sandbox mới cho từng dự án.
  1. Khi chạy Chat AI hoặc Workflow, AI tự nhận diện VM đang chạy để tận dụng làm môi trường test.
- **Lưu ý:** Nên chạy các lệnh cài đặt thử nghiệm hoặc Harness test nặng trong VM trước khi áp dụng lên máy chính.

#### Workflow Điều phối Đa bước (DAG)
- **Mã trợ giúp nhanh:** `workflow-dag` • **Mục:** `tab-workflow`
- **Mô tả:** Xây dựng chuỗi công việc nhiều bước (Lên kế hoạch → Code → Review → Test) phân bổ đúng máy và đúng model theo phần cứng.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "🔀 Workflow" (`/workflow`).
  1. Chọn Preset hoặc chỉnh giới hạn chạy song song theo VRAM/GPU của từng dự án.
  1. Bấm Chạy và theo dõi tiến độ từng bước ngay trên bảng trạng thái.
- **Lưu ý:** Kết hợp Workflow với Biểu đồ Quota CLI để hệ thống tự chọn kênh còn hạn mức.

#### Daily Task & Báo cáo định kỳ
- **Mã trợ giúp nhanh:** `daily-tasks` • **Mục:** `tab-daily-tasks`
- **Mô tả:** Lên lịch cho Local AI / Swarm tự thực hiện tác vụ hằng ngày (quét log, tóm tắt, kiểm tra server, báo cáo tiến độ).
- **Cách cài đặt & sử dụng:**
  1. Mở tab "📅 Daily Task" (`/daily`).
  1. Bấm tạo tác vụ mới, chọn khung giờ chạy theo định dạng 24h và máy/model thực thi.
  1. Bật kích hoạt để xem kết quả và log từng ngày trong bảng lịch sử.
- **Lưu ý:** Có thể gắn Daily Task vào Chat AI để nhận thông báo kết quả mỗi sáng.

#### Log Công việc & Kiểm chứng AI (Audit)
- **Mã trợ giúp nhanh:** `worklog-audit` • **Mục:** `tab-worklog`
- **Mô tả:** Ghi lại toàn bộ nhật ký công việc và sự cố của AI trên NAS/VM/Local để cả Người dùng và AI tra cứu nguyên nhân lỗi và tự đề xuất cách sửa.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "📋 Log công việc" (`/worklog`) hoặc "🩺 Kiểm chứng AI" (`/audit`).
  1. Lọc các tác vụ thất bại hoặc cảnh báo bất thường.
  1. Bấm kiểm chứng lại hoặc đẩy trực tiếp lỗi sang diễn đàn Góp ý / Chat AI để lập kế hoạch sửa.
- **Lưu ý:** Mỗi khi Chat AI gặp sự cố môi trường, hệ thống tự đối chiếu Worklog gần nhất để đề xuất hướng khắc phục chính xác.

#### Liên minh Swarm & Nhóm Bạn Riêng
- **Mã trợ giúp nhanh:** `alliance-swarm` • **Mục:** `tab-alliance`
- **Mô tả:** Chia sẻ sức mạnh AI an toàn giữa nhiều cụm máy hoặc nhóm bạn thân (chế độ 0 Token bảo mật) với tính năng tự ẩn API Key & cấm thao tác Shell/File trái phép.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "🤝 Liên minh Swarm" (`/alliance`).
  1. Thiết lập chính sách chia sẻ mặc định (Riêng nhóm bạn hay Toàn cầu).
  1. Theo dõi nhật ký Cho - Nhận tác vụ và cổng kiểm định bản chính thống.
- **Lưu ý:** Có thể cấu hình sẵn chế độ mặc định cho các đoạn chat mới trong tab Cài đặt.

#### Watchdog Tự giám sát & Auto-Rollback
- **Mã trợ giúp nhanh:** `watchdog-autofix` • **Mục:** `tab-watchdog`
- **Mô tả:** Các máy trong Swarm tự kiểm tra sức khỏe cho nhau; nếu phát hiện dịch vụ treo hoặc bản cập nhật lỗi sẽ tự sửa và khôi phục phiên bản ổn định.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "🐕 Watchdog & Tự sửa" (`/watchdog`).
  1. Bật giám sát chéo giữa các máy và đặt chu kỳ kiểm tra.
  1. Khi có sự cố, xem log Auto-Rollback hoặc bấm khôi phục thủ công nếu cần.
- **Lưu ý:** Giúp hệ thống treo máy 24/24 an toàn qua các lần tự cập nhật.

#### Tùy biến Giao diện & Plugin Sandbox
- **Mã trợ giúp nhanh:** `customize-studio` • **Mục:** `tab-customize`
- **Mô tả:** Tạo thêm nút bấm, tab riêng, widget và chỉnh sửa giao diện an toàn bằng TunLinkSDK Sandbox mà không làm hỏng mã nguồn chính.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "🎨 Tùy biến" (`/customize`).
  1. Dùng "Trợ lý AI Tạo Tính năng" hoặc chọn mẫu có sẵn từ Kho Mẫu 1-Chạm.
  1. Xem trước trong Sandbox và bấm Lưu để gắn vào Sidebar hoặc Trang chủ.
- **Lưu ý:** Nếu cần mở lại giao diện gốc không plugin, thêm ?safe_custom=1 vào cuối URL.

#### Diễn đàn Góp ý Phần mềm (Người dùng & AI)
- **Mã trợ giúp nhanh:** `feedback-forum` • **Mục:** `tab-feedback`
- **Mô tả:** Nơi cả Người dùng và AI Swarm báo lỗi (Bug), ghi nhận sự cố kênh AI, đề xuất tối ưu và xuất báo cáo Markdown chi tiết cho Developer test/sửa.
- **Cách cài đặt & sử dụng:**
  1. Mở tab "📢 Góp ý phần mềm" (`/feedback`).
  1. Chọn phân loại (Bug / Sự cố kênh AI / Tối ưu / Tính năng), mức độ và mô tả các bước tái hiện.
  1. Bấm "📤 Đăng lên Diễn đàn" hoặc bấm "📋 Xuất Markdown cho Dev" để gửi báo cáo tổng hợp.
- **Lưu ý:** Developer và AI coding agent có thể đọc danh sách bài viết đang mở để ưu tiên sửa đúng điểm nghẽn thực tế.

#### 1-Click Tool Installer (FFmpeg, Playwright, ComfyUI...)
- **Mã trợ giúp nhanh:** `tool-installer` • **Mục:** `tab-security`
- **Mô tả:** Cài đặt 1 chạm các công cụ xử lý Video, Giọng nói TTS, Tự động hóa trình duyệt và Tạo ảnh vào môi trường cô lập của TunLink không cần quyền root/admin.
- **Cách cài đặt & sử dụng:**
  1. Vào tab "⚙️ Cài đặt & Bảo mật" (`/security`) ở khung trên cùng.
  1. Bấm Cài đặt từng công cụ (ffmpeg, edge-tts, playwright, remotion, comfyui) và theo dõi log trực tiếp.
  1. AI Swarm tự động nhận diện công cụ đã cài để sử dụng khi làm video/media.
- **Lưu ý:** Dùng nút "🔄 Kiểm tra lại" sau khi bạn vừa cài công cụ bên ngoài hệ thống.

### Giao diện & Hệ thống

#### Chuyển nhanh Easy Mode ↔ Advanced Mode
- **Mã trợ giúp nhanh:** `ui-mode-switcher` • **Mục:** `global`
- **Mô tả:** Easy Mode rút gọn menu và thao tác cho nhu cầu hằng ngày (vẫn giữ đủ Cấp Token, Tài khoản, Project Studio & Hướng dẫn); Advanced Mode mở toàn bộ công cụ chuyên sâu.
- **Cách cài đặt & sử dụng:**
  1. Bấm nút "✨ Easy" hoặc "🛠️ Advanced" ngay trên thanh Header đầu trang.
  1. Tùy chọn được đồng bộ tức thì giữa mọi tab Dashboard và trang `/chat`.
- **Lưu ý:** Các chấm tròn `!` hướng dẫn nhanh luôn hoạt động ở cả Easy Mode lẫn Advanced Mode.

#### Cập nhật từ GitHub & Auto-Sync Tài liệu
- **Mã trợ giúp nhanh:** `header-update` • **Mục:** `global`
- **Mô tả:** Kiểm tra và cập nhật phiên bản mới nhất từ GitHub; mỗi lần nâng cấp phiên bản, Thư viện Hướng dẫn Nhanh và docs/USER_GUIDE.md tự động đồng bộ theo tính năng mới.
- **Cách cài đặt & sử dụng:**
  1. Bấm nút "🔄 Cập nhật" trên thanh Header (hoặc xem trạng thái ở pill Auto-Update).
  1. Khi có bản phát hành mới trên GitHub, phần mềm tự tải mã nguồn, đồng bộ hướng dẫn sử dụng mới và khởi động lại dịch vụ an toàn.
- **Lưu ý:** Bạn có thể bật/tắt Auto-Update và Rollback phiên bản cũ trong tab Cài đặt & Bảo mật.

<!-- TUNLINK_AUTO_GUIDE_END -->
