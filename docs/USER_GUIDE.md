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
