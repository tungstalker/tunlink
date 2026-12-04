# TunLink v5.13.133 — Cổng Website Đa Máy (`/1` `/2` `/3`), Điều Khiển Từ Xa & Liên Minh AI Swarm

> 🌐 **Language:** [English (`README.md`)](./README.md) | **🇻🇳 Tiếng Việt (`README.vi.md`)**

> [!IMPORTANT]
> **🛡️ Cảnh Báo Bảo Mật & Chính Sách Kho Mã Nguồn Chính Thức (Chỉ Đọc / Khóa Sửa Từ Bên Ngoài):**
> Vì **TunLink** là công cụ điều khiển máy tính từ xa và quản trị hệ thống, kho mã nguồn chính thức **`https://github.com/tungstalker/tunlink`** áp dụng chính sách **chỉ đọc (Read-Only)** đối với bên thứ ba. Mọi yêu cầu chỉnh sửa tệp và Pull Request từ bên ngoài đều bị tự động đóng và khóa nhằm ngăn chặn mã độc điều khiển từ xa (RAT/malware), cửa hậu và tấn công chuỗi cung ứng. Chỉ tải và sử dụng TunLink từ duy nhất kho chính thức của `@tungstalker` — tuyệt đối không dùng bản fork hoặc bản đóng gói lại không rõ nguồn gốc. Xem thêm tại [SECURITY.md](./SECURITY.md) & [CONTRIBUTING.md](./CONTRIBUTING.md).

**TunLink** là công cụ mã nguồn mở (thuần **Node.js**, **0 thư viện phụ thuộc ngoài**, không cần tài khoản đám mây bên thứ 3) giúp biến mạng lưới máy tính **Windows, Ubuntu/Linux, macOS & Android** thành **một Website cá nhân duy nhất** (vd `https://tunlink.yourdomain.com`) kết hợp **Điều khiển từ xa 1-Click**, **AI Swarm đa máy**, **Liên minh Swarm Toàn cầu dùng Blockchain Token**, và **Mạng lưới riêng nhóm bạn (0 Token)**!

---

## 🚀 Cài Đặt & Gỡ Cài Đặt 1-Click (Tất Cả Trong Một)

**0 thư viện phụ thuộc ngoài** — không cần chạy `npm install`!

### 1. Windows — Cài Đặt & Gỡ Cài Đặt 1-Click (Tự Xin Quyền Admin UAC)
```powershell
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
```
- **Cài đặt trọn gói 1-Click:** Nhấp đúp **`Install-TunLink.bat`**.
  - Tự động bật hộp thoại xin quyền **Administrator (UAC)**.
  - Tự kiểm tra và cài đặt **Node.js LTS**, **Git**, và **Python 3 + Pillow** (giúp Remote Web trên Windows chạy mượt ngay lập tức) qua `winget` nếu máy chưa có.
  - Tự mở cổng Windows Firewall (**`48788/TCP`** & **`48787/UDP`**) cho mạng LAN (Private & Public).
  - Tự đăng ký **Scheduled Task** khởi chạy cùng Windows (`AtLogOn`, Interactive, `RunLevel Highest`) kèm dự phòng Startup Registry.
  - Tự tạo shortcut **`TunLink.lnk`** ngoài màn hình Desktop và mở thẳng Dashboard **`http://localhost:48788`** trên trình duyệt!
- **Cập nhật bản mới:** Chạy **`Update-TunLink.bat`**.
- **Gỡ cài đặt hoàn toàn 1-Click:** Nhấp đúp **`Uninstall-TunLink.bat`**.
  - Tự xin quyền **Administrator (UAC)**, hỏi xác nhận, dừng toàn bộ tiến trình TunLink, gỡ Scheduled Task, xóa Startup Registry (`HKCU` & `HKLM`), xóa quy tắc Firewall, xóa shortcut Desktop, và hỏi tùy chọn tắt Windows Auto-Login, xóa thư mục `data/` hoặc xóa sạch thư mục cài đặt TunLink.

### 2. Ubuntu / Linux — Cài Đặt & Gỡ Cài Đặt 1-Click
```bash
git clone https://github.com/tungstalker/tunlink.git ~/TunLink
cd ~/TunLink
bash setup-ubuntu.sh
```
- `setup-ubuntu.sh` tự cài công cụ hỗ trợ Remote Desktop (`scrot`, `xdotool`, `xclip`), mở cổng `ufw` (`48788/TCP`, `48787/UDP`) và cài dịch vụ chạy ngầm `systemd --user` tự khởi động khi bật máy.
- **Mở Dashboard:** `http://localhost:48788`
- **Xem log:** `journalctl --user -u tunlink -n 20`
- **Cập nhật nhanh:** `cd ~/TunLink && ./update-tunlink.sh`
- **Gỡ cài đặt hoàn toàn:** `bash uninstall-tunlink.sh` (tự dừng & xóa `tunlink.service` và autostart Desktop, có tùy chọn xóa quy tắc UFW, tắt Auto-Login GDM3/LightDM/SDDM, xóa `data/` hoặc xóa toàn bộ thư mục).

---

## ✨ Điểm Mới Trên TunLink v5.13.0

- **🔀 Mục `Workflow` Mới, Biểu Đồ Quota CLI & Bộ Điều Phối DAG Tối Ưu Phần Cứng**: Theo dõi trực tiếp từng Wave khi chat giao việc AI Swarm, xem **Biểu đồ Quota CLI & AI** (`Antigravity`, `OpenCode`, `Claude`, `Codex`, `Gemini`, `OpenClaw`, `Hermes`, `NOD`, `Local AI`) để AI tự tránh CLI cạn quota và ưu tiên GPU cục bộ đang rảnh, kèm bảng chẩn đoán **Local AI Workers & Daily Tasks**, tùy chỉnh preset theo dự án, giới hạn luồng theo VRAM/nhiệt độ, khóa file chống xung đột và nút Dừng / Thử lại sang máy khác.
- **🪟 Bộ Cài Đặt `.exe` Chuẩn Windows (`TunLink-Setup.exe` — Không Cần `.bat`)**: Cài đặt như phần mềm Windows bình thường, tự cài Node.js/Git/Python+Pillow, mở Firewall, chạy khay hệ thống (`TunLink.exe`) ngay sau khi cài, kèm trình kiểm tra phần mềm sẵn sàng vào Swarm trên từng máy.
- **🧹 Tinh Gọn Header & Tắt Quét LAN Mặc Định**: Header chỉ giữ lại Đổi Swarm, Cập nhật và Đăng xuất; bỏ thanh chuyển máy nhanh và bỏ quét mạng LAN tự do (kết nối qua Link & đăng nhập).
- **🛡️ Gia Cố Remote Desktop, Truyền File & Phân Quyền**: Bổ sung fallback chụp màn hình/chuột phím bằng PowerShell `.NET` trên Windows, hỗ trợ gửi/nhận file qua Reverse WebSocket Tunnel (`agent-ws://`) và siết chặt Control ACL khi ghi file vào thư mục dự án.

## ✨ Điểm Mới Trên TunLink v5.12.0

- **🐝 1 Máy Tham Gia Nhiều Swarm Cách Ly (Multi-Swarm Membership)**: Một máy tính nay có thể đồng thời làm chủ Swarm riêng và tham gia nhiều Swarm thành viên khác nhau, hoàn toàn cách ly dữ liệu — máy ở Swarm A không thấy và không điều phối được sang máy ở Swarm B (chỉ máy tham gia cả hai mới nhìn thấy cả hai).
- **🔢 Bảng Slot `/1 /2 /3` Độc Lập Theo Từng Swarm**: Mỗi Swarm lưu bảng thứ tự slot riêng; slot cục bộ chỉ đồng bộ từ Hub của Swarm đang hoạt động, không bao giờ đè lên bảng slot của Swarm khác.
- **🔀 Bộ Chuyển Swarm, Đổi Tên, Rời Từng Swarm & Chọn Swarm Khi Giao Việc AI**: Chuyển nhanh Swarm đang hoạt động ngay trên thanh tiêu đề hoặc khung **Swarm của tôi**, đổi tên hiển thị cục bộ, rời riêng từng Swarm (tự gỡ liên kết các máy không còn chung Swarm nào khác), xem badge Swarm & nút **Hiện máy của mọi Swarm** trên danh sách máy, và chọn Swarm đích ngay khi tạo AI Swarm job.

## ✨ Điểm Mới Trên TunLink v5.11.0

- **⬇️ Download & Gia Nhập Swarm Ngay Tại Trang Đăng Nhập**: Máy chưa cài TunLink sẽ hiện nút **Download TunLink** tự nhận diện hệ điều hành (Windows, Ubuntu/Linux, macOS, Android) ở dưới cùng trang đăng nhập; máy đã chạy TunLink cục bộ sẽ hiện nút **Gia nhập Swarm này** với xác nhận an toàn trên `localhost` (`/join-swarm`).
- **🔐 Mã PIN Điều Khiển & Phân Quyền Zero-Trust Từng Máy**: Khi máy mới gia nhập Swarm, mặc định chỉ thấy trạng thái, Chat/AI Swarm và gửi Inbox — **không tự động có quyền điều khiển máy khác**. Mỗi máy giữ **Mã PIN điều khiển** và **Danh sách cấp quyền 1 chiều** riêng:
  - **Cấp quyền chủ động / Thu hồi**: Chủ máy bật/tắt quyền điều khiển cho từng máy trong Swarm ngay trên thanh quản lý.
  - **Xin cấp quyền bằng Mã PIN**: Từ máy mới (vd Máy #4), bấm **Xin cấp quyền truy cập** và nhập đúng Mã PIN của máy đích để mở khóa điều khiển ngay lập tức mà không cần chạy qua lại.
  - **Đổi Mã PIN không mất quyền cũ**: Khi đổi Mã PIN điều khiển, các máy đã được cấp quyền trước đó vẫn giữ nguyên quyền truy cập.

## ✨ Điểm Mới Trên TunLink v5.10.0

- **🧰 Cài Nhanh Phần Mềm Thiết Yếu 1-Click Tự Nhận Diện Hệ Điều Hành (Điều Khiển & Remote)**: Khi bấm vào bất kỳ máy nào trong mục **Điều khiển & Remote**, TunLink tự hiển thị bộ nút cài phần mềm thiết yếu 1-Click phù hợp đúng hệ điều hành của máy đó (Windows `winget`, Ubuntu/Linux `apt`, macOS `brew`) để cài nhanh công cụ từ xa chỉ bằng 1 cú bấm.
- **🔓 Tự Động Đăng Nhập Khi Khởi Động Lại Máy (Auto-Login on Boot)**: Nhập tên người dùng và mật khẩu hệ điều hành ngay trên mục **Điều khiển & Remote** để cấu hình **Auto-Login** (Windows Winlogon / Ubuntu GDM3, LightDM, SDDM). Sau khi khởi động lại máy từ xa hoặc mất điện có lại, máy tự đăng nhập thẳng vào màn hình Desktop và tự mở TunLink để sẵn sàng điều khiển ngay lập tức.
- **⚡ Bộ Cài Đặt & Gỡ Cài Đặt 1-Click Chuẩn Quyền Admin (`Install-TunLink.bat`, `Uninstall-TunLink.bat`, `uninstall-tunlink.sh`)**: Tự động nâng quyền UAC, mở tường lửa, tạo lịch chạy tự động, tạo shortcut Desktop và gỡ sạch gọn gàng khi không dùng nữa.
- **🛡️ Khóa Chỉnh Sửa & Pull Request Từ Bên Ngoài Trên GitHub**: Áp dụng `.github/workflows/lock-contributions.yml`, `CODEOWNERS`, `SECURITY.md` và `CONTRIBUTING.md` để chống mã độc/chèn code lậu, bảo đảm toàn bộ tệp phát hành chỉ đến từ `@tungstalker`.

---

## 🔥 Tính Năng Nổi Bật

- **🖥️ Bộ Công Cụ Điều Khiển Máy Tính Từ Xa Toàn Diện (Điều Khiển & Remote)**:
  - **Cài phần mềm & AI CLI 1-Click theo đúng OS** (`Antigravity`, `OpenCode`, `Claude Code`, `Codex`, `Gemini`, `OpenClaw`, `Hermes`, `NOD`), **Tự động đăng nhập khi khởi động máy (Auto-Login on Boot)**, **Remote Desktop 60 FPS**, **RustDesk 1-Click**, **CrossDesk (`github.com/kunkundi/crossdesk` — App Desktop, Web Client & Direct IP `:52888`)**, **Tailscale VPN**, **Điều khiển màn hình ngay trên trình duyệt**, **File Explorer**, **Terminal từ xa**, **Wake-on-LAN** & **Đồng bộ Clipboard 2 chiều**.
- **🌐 Giao diện Song ngữ Tiếng Việt & English (1-Click chuyển đổi)**:
  - Nút chuyển ngôn ngữ **🌐 VI → EN** ngay trên màn hình đăng nhập, thanh tiêu đề Dashboard, Chat AI (`/chat`) và mục **⚙️ Cài đặt & Bảo mật** — đổi ngôn ngữ tức thì không cần tải lại trang.
- **🤝 Liên minh Swarm Toàn Cầu (Swarm Alliance) & Sổ Cái Token Blockchain chống giả mạo**:
  - **1-click Tham gia Liên minh Swarm**: liên kết dàn máy Swarm AI của bạn với toàn bộ các hệ thống TunLink chính thống trên Internet qua giao thức P2P ký số `Ed25519` + Gossip Discovery (hỗ trợ Cloudflare Quick Tunnel / Named Tunnel).
  - **Bảo vệ 0đ chi phí — Ngắt 100% CLI & API trả phí theo mặc định**: công tắc tổng **Chỉ chia sẻ Local AI (Ollama)** chặn hoàn toàn các CLI/API trả phí (`Claude`, `Codex`, `Gemini`, `OpenAI`, `Anthropic`...), đồng thời cho phép chọn lọc từng model Local AI, giới hạn tác vụ song song, hạn mức ngày, ngưỡng nhiệt GPU và khóa cứng chặn Shell/Đọc File từ Internet.
  - **Kinh tế Token Blockchain (`TLT`) — 10.000.000 Token đầu tiên miễn phí & Quy tắc Cho-Nhận**: tặng **10.000.000 TLT** khởi đầu (chống tạo ví ảo bằng Proof-of-Work + dấu vân tay phần cứng); khi dùng hết quỹ miễn phí 10M, bạn chỉ được tiếp tục nhận hỗ trợ khi có đóng góp tài nguyên cho Liên minh. Mọi giao dịch đều ký 3 bước hai chiều (`JOB_REQUEST` + `JOB_RESULT` + `RECEIPT_ACK`), đóng khối bằng Merkle Tree + PoW và kiểm chứng toàn vẹn toàn chuỗi chống sửa đổi cục bộ.
  - **👥 Mạng lưới riêng nhóm bạn (0 Token — Chia sẻ tự do & Nhật ký Nhận/Gửi)**: tự tạo nhóm riêng bằng Mã mời bí mật (`tla-group://...`, xác thực `HMAC-SHA256` + `Ed25519`), **không tính Token Blockchain**, ghi rõ cán cân & nhật ký Nhận/Gửi theo từng thành viên để chặn thành viên hoặc bấm **🚪 Rời nhóm** bất kỳ lúc nào.
  - **🔒 Ô tick cho phép Liên minh hỗ trợ từng Dự án & Cài đặt mặc định (ON/OFF + Nhóm chỉ định)**: trong Chat AI (`/chat`), tab Cài đặt và tab Liên minh, có thể đặt sẵn mặc định BẬT/TẮT và nhóm chỉ định cho mọi đoạn chat mới & dự án mới, hoặc tùy chỉnh riêng từng dự án; luôn tự động ẩn API Key/Password/DB URL/đường dẫn cục bộ trước khi gửi và cấm tuyệt đối máy ngoài đọc file hay chạy Shell.
  - **Yêu cầu phiên bản TunLink chính thống & mới nhất**: xác thực 4 lớp (nguồn `tungstalker/tunlink`, phiên bản mới nhất trên GitHub, SHA-256 mã nguồn sạch không chỉnh sửa lậu, và đối chiếu chữ ký hai chiều giữa các peer).
- **🌐 Website & Mobile Web App (PWA) bảo mật bằng Mật khẩu + Lưu thiết bị tin cậy**:
  - Truy cập bằng domain cố định qua Cloudflare Tunnel (vd `https://tunlink.yourdomain.com`) trên điện thoại, máy tính bảng hay trình duyệt bất kỳ — bảo vệ bằng `scrypt` hash, cookie `HttpOnly; Secure` và quản lý thu hồi thiết bị từ xa.
- **🔗 Đường dẫn nhanh cố định từng máy (`/1`, `/2`, `/3`...) + Tự điều hướng máy phụ**:
  - Mỗi máy liên kết tự động có đường dẫn cố định `https://domain/1`, `/2`, `/3`...; máy phụ mở trang chủ `/` tự điều hướng thẳng về đúng slot của mình và tách biệt toàn bộ cài đặt từng máy.
- **🧪 Test Local AI Model (Model Lab Đa Máy & Tự Xoay Model)**:
  - Benchmark `tok/s`, `TTFT`, VRAM & chất lượng, giữ Top 3 model hiệu quả nhất (bảo vệ model đã **🔒 Khóa**), tự stream model P2P qua LAN nội bộ (0 MB Internet) hoặc tự tải online khi qua Internet, và tự xoay model theo loại việc.
- **🧠 AI Swarm Orchestrator & 📱 Mobile Chat AI PWA (`/chat`)**:
  - Điều phối song song **Local Ollama**, **Antigravity (`agy`)**, **Claude Code**, **OpenCode**, **Codex**, **Gemini CLI**, và **API Pool xoay vòng đa nhà cung cấp** kèm Voice AI & Inter-AI Bus (`/api/ai-bus/*`).

---

## 🔗 Liên Kết 2 Máy (Chỉ Nhập Mật Khẩu 1 Lần)

1. Bật **TunLink** trên 2 máy trong cùng mạng LAN — sau ~3 giây tự thấy nhau ở mục **📡 Máy phát hiện trong LAN**.
2. Nhập mã ghép đôi 2 chiều → tự sinh khóa tin cậy 256-bit riêng, từ lần sau tự động kết nối mãi mãi.

---

## 🛡️ Bảo Mật & Giấy Phép

- **Chính sách kho chính thức chỉ đọc:** Xem [SECURITY.md](./SECURITY.md) và [CONTRIBUTING.md](./CONTRIBUTING.md). Không chấp nhận Pull Request hoặc chỉnh sửa từ bên ngoài nhằm bảo đảm an toàn tuyệt đối cho người dùng.
- **Giấy phép:** Phát hành theo giấy phép **MIT** — xem chi tiết tại [LICENSE](./LICENSE). Luôn tải bản chính thức từ `https://github.com/tungstalker/tunlink`.
