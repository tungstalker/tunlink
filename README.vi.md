# TunLink v5.9.0 — Cổng Website Đa Máy (`/1` `/2` `/3`) & Liên Minh AI Swarm Blockchain + Nhóm Bạn Riêng

> 🌐 **Language:** [English (`README.md`)](./README.md) | **🇻🇳 Tiếng Việt (`README.vi.md`)**

**TunLink** là công cụ mã nguồn mở (thuần **Node.js**, **0 thư viện phụ thuộc ngoài**, không cần tài khoản đám mây bên thứ 3) giúp biến mạng lưới máy tính **Windows, Ubuntu/Linux, macOS & Android** thành **một Website cá nhân duy nhất** (vd `https://tunlink.yourdomain.com`) kết hợp **AI Swarm đa máy**, **Liên minh Swarm Toàn cầu dùng Blockchain Token**, và **Mạng lưới riêng nhóm bạn (0 Token)**!

Ai thích cứ clone về dùng hoặc chỉnh sửa thoải mái theo giấy phép **MIT**!

---

## Tính năng nổi bật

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
- **⚡ Remote Desktop 60 FPS, RustDesk, Tailscale VPN, File Explorer, Terminal, Wake-on-LAN & Clipboard 2 chiều**:
  - Đầy đủ công cụ điều khiển máy Windows, Ubuntu/Linux, macOS & Android ngay trên trình duyệt.

---

## Yêu cầu hệ thống
- **Node.js 18+** (khuyên dùng **Node.js 20 LTS** trở lên).
- **0 thư viện phụ thuộc ngoài** — không cần chạy `npm install`!

---

## 1. Cài đặt & Chạy trên Windows
```powershell
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
```
1. *(Lần đầu)* Chuột phải **`Setup-Firewall.bat`** → chọn **Run as administrator** để mở cổng LAN Private (`48788/TCP` và `48787/UDP`).
2. Nhấp đúp **`Start-TunLink.bat`** → trình duyệt tự mở Dashboard tại `http://localhost:48788`.
3. Khi có bản cập nhật mới trên GitHub, chạy **`Update-TunLink.bat`**.

## 2. Cài đặt & Chạy trên Ubuntu / Linux
```bash
git clone https://github.com/tungstalker/tunlink.git ~/TunLink
cd ~/TunLink
bash setup-ubuntu.sh
```
- Mở Dashboard: `http://localhost:48788`
- Xem log: `journalctl --user -u tunlink -n 20`
- Cập nhật nhanh: `cd ~/TunLink && ./update-tunlink.sh`

## 3. Liên kết 2 máy (Chỉ nhập mật khẩu 1 lần)
1. Bật **TunLink** trên 2 máy trong cùng mạng LAN — sau ~3 giây tự thấy nhau ở mục **📡 Máy phát hiện trong LAN**.
2. Nhập mã ghép đôi 2 chiều → tự sinh khóa tin cậy 256-bit riêng, từ lần sau tự động kết nối mãi mãi.

---

## Giấy phép
Phát hành theo giấy phép **MIT** — xem chi tiết tại [LICENSE](./LICENSE).
