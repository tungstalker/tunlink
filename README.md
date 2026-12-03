# TunLink v5.8.10 — Cổng Website Đa Máy (`/1` `/2` `/3`) & Liên Minh AI Swarm Blockchain + Nhóm Bạn Riêng

**TunLink** là công cụ mã nguồn mở (thuần **Node.js**, **0 thư viện phụ thuộc ngoài**, không cần tài khoản đám mây bên thứ 3) giúp biến mạng lưới máy tính **Windows, Ubuntu/Linux & macOS** thành **một Website cá nhân duy nhất** (vd `https://tunlink.yourdomain.com`) truy cập mượt mà trên cả máy tính lẫn điện thoại!

Ai thích cứ clone về dùng hoặc chỉnh sửa thoải mái theo giấy phép **MIT**!

---

## Tính năng nổi bật

- **🌐 Website & Mobile Web App (PWA) bảo mật bằng Mật khẩu + Lưu thiết bị tin cậy**:
  - Truy cập bằng domain cố định qua Cloudflare Tunnel (vd `https://tunlink.yourdomain.com`) trên điện thoại, máy tính bảng hay trình duyệt bất kỳ — giao diện tự động tối ưu Website & thanh điều hướng dưới cùng cho điện thoại (hỗ trợ *Add to Home Screen*).
  - **Cổng đăng nhập Mật khẩu (`scrypt` hash)** bắt buộc khi vào từ bên ngoài; tích chọn **Ghi nhớ thiết bị** để lưu phiên cookie `HttpOnly; Secure` 1 năm — các lần sau mở trình duyệt vào thẳng không hỏi lại mật khẩu.
  - **Quản lý & Xóa thiết bị từ xa**: xem danh sách mọi điện thoại/trình duyệt đang được phép vào, đổi tên thiết bị và bấm **🗑️ Xóa quyền** để thu hồi truy cập ngay lập tức (hoặc đăng xuất tất cả thiết bị khác).
  - **Đổi mật khẩu an toàn**: yêu cầu nhập đúng mật khẩu hiện tại trước khi đặt mật khẩu mới.
- **🔗 Đường dẫn nhanh cố định từng máy (`/1`, `/2`, `/3`...) + Cổng Reverse Proxy**:
  - Mỗi máy liên kết tự động có đường dẫn cố định `https://domain/1`, `/2`, `/3`... (tùy chỉnh số thứ tự được và tự đồng bộ thứ tự slot từ Hub sang các máy phụ).
  - **Tự điều hướng máy phụ vào đúng slot (`/2`, `/3`...) & tách cài đặt từng máy**: khi máy phụ (như Ubuntu) truy cập trang chủ `/`, TunLink tự nhận diện đúng ID máy (qua LAN/Tailscale IP, localhost probe `127.0.0.1` trên domain Cloudflare, hoặc nhận diện máy phụ) để điều hướng thẳng về `/2` hoặc `/3` và định tuyến mọi thao tác cài đặt (`config`, tên máy, cập nhật, dự án, Remote, Storage, Watchdog, RustDesk/Tailscale) sang đúng máy đang chọn — tránh chỉnh nhầm cài đặt Máy `/1`!
  - Mở `/2` trên điện thoại sẽ vào thẳng bảng điều khiển Máy #2 (Remote màn hình, File, Terminal, Model AI); đồng thời máy TunLink khác ở ngoài Internet có thể kết nối/ghép đôi trực tiếp với Máy #2 qua chính địa chỉ `domain/2`!

- **Tự động phát hiện trong LAN (Zero-Config Discovery)**: Chỉ cần bật TunLink lên trên các máy trong cùng mạng LAN là tự thấy nhau trong ~3 giây (qua UDP `48787`), không cần copy file cấu hình thủ công. Hỗ trợ thêm IP thủ công cho Tailscale / khác mạng con.
- **Bảo mật xác thực mật khẩu 2 chiều — Nhập 1 lần dùng mãi mãi**:
  - Mỗi máy có **mật khẩu kết nối riêng** (dạng `XXXX-XXXX`), có thể bấm **🔄 Tạo mã khác** hoặc đặt mật khẩu riêng bất kỳ lúc nào.
  - **Bắt tay 2 chiều**: Máy A muốn nối Máy B phải nhập đúng mật khẩu của Máy B → Máy B hiện thông báo yêu cầu và phải nhập đúng mật khẩu của Máy A mới hoàn tất liên kết.
  - Chống dò mật khẩu (khóa tạm 5 phút nếu nhập sai quá 5 lần) và so sánh constant-time (`timingSafeEqual`).
  - Sau khi ghép thành công, mỗi cặp máy tự sinh **khóa tin cậy 256-bit riêng (`sharedSecret`)** lưu cục bộ trong `data/tunlink.config.json` → từ lần sau tự động kết nối mãi mãi, kể cả khi bạn tạo mật khẩu mới cho máy.
  - Tự cập nhật IP khi máy đổi IP LAN kèm xác thực `HMAC-SHA256` chống giả mạo.
- **Gỡ liên kết & Ẩn hai chiều**: Bất kỳ máy nào cũng có thể bấm **🔓 Gỡ liên kết** (ngắt kết nối cả 2 phía) hoặc **🚫 Xóa & Ẩn hai chiều** để hai máy không còn thấy nhau nữa.
- **Cầu nối Gửi & Nhận File (File Bridge)**:
  - Kéo thả gửi nhiều file trực tiếp qua LAN (streaming trực tiếp xuống ổ cứng, hỗ trợ tới **500 MB/file**, tự kiểm tra toàn vẹn `SHA-256`).
  - Gửi vào **Hộp thư nhận file (`Inbox`)** hoặc gửi thẳng vào **thư mục dự án** trên máy đích.
- **Điều khiển từ xa & Dùng chung Local AI (Ollama)**:
  - Chạy lệnh Shell (toàn máy / thư mục Home hoặc trong dự án), chạy **Local AI Coding Agent** dùng chung GPU/Ollama mạnh nhất trong cụm, hoặc gọi **Antigravity CLI (`agy`)**.
  - Cung cấp sẵn API cục bộ (`http://127.0.0.1:48788`) để **NOD** hoặc AI Agent trên máy chính điều khiển và trao đổi file với máy phụ (ví dụ PC Windows điều khiển laptop Ubuntu).
- **🧪 Test Local AI Model (Model Lab Đa Máy & Tự Xoay Model)**:
  - Menu chuyên biệt để tải, chạy **Benchmark Local AI** (đo `tok/s`, `TTFT`, thời gian nạp, VRAM/RAM, điểm chất lượng & hiệu quả `S/A/B/C/D`) và **so sánh trực tiếp giữa các máy** trong cụm.
  - **Hạn mức Top 3 model hiệu quả nhất mỗi máy + Khóa/Mở khóa bảo vệ**: tìm và tải model theo yêu cầu (Ollama Library / HuggingFace GGUF / catalog gợi ý tương thích phần cứng) ở trạng thái **🔒 Khóa không cho xóa**; khi người dùng **🔓 Mở khóa**, AI tự đánh giá giữ lại Top 3 hay dọn bỏ model kém hiệu quả.
  - **Tự động gửi Model qua mạng LAN / Tự tải Online khi qua Internet**: khi yêu cầu Test hoặc Tải một model trên máy khác, TunLink tự phát hiện máy nào trong **cùng mạng LAN nội bộ** đã có sẵn model để **tự động stream P2P nội bộ** (0 MB Internet, bỏ qua blob trùng `HEAD /api/blobs`); nếu 2 máy chỉ thấy nhau qua **Internet (Domain/Tunnel/Tailscale)** thì tự động chuyển sang tải online trực tiếp trên máy đích để không tốn băng thông mạng ngoài.
  - **Xoay vòng Model AI thông minh theo tình huống công việc**: tự chọn và chuyển đổi model + máy tối ưu nhất cho từng loại việc (`Chat nhanh`, `Lập trình/Code`, `Phân tích & Suy luận`, `Vision`) dựa trên dữ liệu benchmark thực tế.
- **🧠 AI Swarm Orchestrator — Tự động chia việc đa máy & đồng bộ code về Host**:
  - Mỗi máy có thể host **Local AI (Ollama)** riêng và toàn quyền **chuyển đổi model**, xả VRAM, tải model mới (`ollama pull`), đặt vai trò AI ngay trên TunLink.
  - Tự động nhận diện và điều phối không giới hạn mọi AI CLI đã cài trên từng máy: **Local Ollama**, **Antigravity (`agy`)**, **Claude Code (`claude`)**, **OpenCode (`opencode`)**, **Codex (`codex`)**, **Gemini CLI (`gemini`)**.
  - **1 AI Điều phối trưởng (Lead AI)** do bạn chỉ định sẽ tự phân tách yêu cầu thành nhiều việc con, giao song song cho các máy AI phù hợp nhất, thu hồi file code sửa xong và **cập nhật trực tiếp vào thư mục dự án trên máy Host** kèm kiểm tra `git diff`.
  - Cung cấp **Inter-AI Bus (`/api/ai-bus/*`)** làm kênh trung gian để các AI ngoài (Antigravity, Claude, OpenCode, NOD...) tự tìm và giao việc cho nhau.
- **📱 Mobile AI Chat PWA (`/chat`) — Giao việc từ Điện thoại**:
  - Giao diện chat tối ưu cho iPhone/Android (hỗ trợ *Add to Home Screen*), bảo vệ bằng **Mã PIN 6 số + Cookie 30 ngày** (mở được qua Wi-Fi LAN, Tailscale hoặc Domain/Quick Tunnel).
  - Chọn **AI Điều phối trưởng**, chọn dự án đích, **chuyển đổi model từng máy ngay trên điện thoại** và theo dõi tiến độ các AI chia việc theo thời gian thực.
- **⚡ Remote Desktop 60 FPS tự đăng nhập (Windows / Ubuntu / macOS)**:
  - Bấm **⚡ RDP** trên bất kỳ máy nào để nhập hoặc cấp trực tiếp **Tài khoản & Mật khẩu đăng nhập** (trên Ubuntu tự động chạy `grdctl` cấp tài khoản GNOME Remote Desktop cổng `3389` ngay lập tức!).
  - Tự động lưu và điền thông tin đăng nhập cho `mstsc.exe` (Windows), `xfreerdp` / `remmina` (Ubuntu), và Screen Sharing VNC/RDP (macOS).
- **🦀 Tích hợp RustDesk & 🛡️ Tailscale VPN Mesh**:
  - Tự động phát hiện **RustDesk** & **RustDesk ID** của các máy, lưu mật khẩu cố định và kết nối 1-click ngay trên TunLink (hỗ trợ cài nhanh 1-click).
  - Tự động phát hiện **Tailscale** (`100.x.y.z`), bật/tắt, quét máy TunLink trên toàn bộ Tailnet, và nâng cấp định tuyến thông minh **3 tầng**: **🏠 LAN → 🛡️ Tailscale VPN → 🌐 Domain/Tunnel** (hỗ trợ cả RDP 60 FPS xuyên Internet qua Tailscale!).
- **🗂️ Trình duyệt File toàn máy (Full Remote Explorer)**:
  - Duyệt toàn bộ ổ đĩa / thư mục trên máy Windows & Ubuntu kia ngay trên trình duyệt, xem & sửa trực tiếp file code/text, upload file vào bất kỳ thư mục nào, tải về, tạo thư mục, đổi tên, xóa file.
- **💻 Terminal trực tiếp có lưu phiên (`cwd`)**:
  - Chạy lệnh liên tục trên máy kia giống như đang ngồi mở Terminal/CMD trực tiếp (nhớ `cd`, có phím `↑`/`↓` xem lại lịch sử lệnh, nút lệnh nhanh `nvidia-smi`, `docker ps`, `df -h`, `git status`...).
- **💬 Ghi chú chia sẻ tức thì & 🔄 Tự động đồng bộ Clipboard 2 chiều**:
  - Bật tự động đồng bộ Clipboard: `Ctrl+C` trên máy này → ~2 giây sau tự có để `Ctrl+V` trên máy kia!
  - Khung Ghi chú & Link chia sẻ gửi tức thì tới toàn bộ máy đã liên kết.
- **🖥️ Remote Màn hình & Điều khiển Chuột/Phím trực tiếp trên trình duyệt**:
  - Xem màn hình thời gian thực (tùy chỉnh 2–10+ FPS & chất lượng ảnh) ngay trong Web Dashboard, không cần cài TeamViewer hay AnyDesk.
  - Điều khiển click trái/phải, đúp chuột, **kéo thả chuột (drag & drop)**, cuộn trang, gõ chữ tiếng Việt Unicode, bắt phím trực tiếp, tổ hợp phím nóng (`Win`, `Alt+Tab`, `Ctrl+C/V`, `TaskMgr`), chụp ảnh màn hình & toàn màn hình.
  - Hỗ trợ cả **Windows** (Python + Pillow) và **Ubuntu/Linux** (tự nhận diện `DISPLAY`/`XAUTHORITY`/`WAYLAND_DISPLAY` ngay cả khi chạy `systemd --user`).
- **⚡ Wake-on-LAN (Bật máy từ xa & xuyên Internet qua Relay)**:
  - Tự động nhận diện và lưu **địa chỉ MAC + Subnet Broadcast** của từng máy khi online.
  - Khi máy ở trạng thái Offline, bấm **⚡ Bật máy (Wake-on-LAN)** để gửi gói Magic Packet đánh thức máy (hỗ trợ gửi trực tiếp trong LAN **hoặc** nhờ 1 máy đang online ở nhà chuyển tiếp Relay khi bạn đang ở ngoài Internet!).
- **🎮 Điều khiển Hệ thống & Giám sát thời gian thực**:
  - Theo dõi CPU, RAM, GPU (nhiệt độ, % tải, VRAM), Pin laptop & Uptime theo thời gian thực.
  - Khóa màn hình, Sleep, Restart, Shutdown (kèm Hủy tắt), chỉnh âm lượng, đồng bộ Clipboard 2 chiều, mở URL web trên máy kia và xem/dừng tiến trình (Task Manager).
- **Kết nối xuyên Internet & Tự gán Domain riêng (Wide-Area Mesh)**:
  - Không bị giới hạn trong mạng LAN — có thể gán domain riêng của bạn (vd `https://tunlink.yourdomain.com`, `https://pc2.yourdomain.com`) qua **Cloudflare Tunnel**, **Nginx/Caddy**, hoặc **Quick Tunnel miễn phí 1-click** (`*.trycloudflare.com`).
  - **Định tuyến thông minh 2 đường (LAN-first → Domain fallback)**: khi 2 máy ở cùng mạng LAN tự động đi qua LAN tốc độ Gigabit; khi mang laptop ra ngoài (quán cafe, văn phòng, 4G) tự động chuyển sang kết nối qua Domain HTTPS!
  - Hỗ trợ ghép đôi xuyên NAT ngay cả khi **chỉ 1 trong 2 máy** có domain công khai.
  - **Chống lộ Dashboard qua Reverse Proxy**: mọi request đi qua Cloudflare/Nginx/domain công khai đều bị chặn truy cập giao diện quản trị (`403 Forbidden`), chỉ máy đã liên kết có khóa tin cậy 256-bit mới gọi được API.
- **Tự động cập nhật từ GitHub (Auto-Update)**: TunLink tự kiểm tra bản mới trên GitHub mỗi 10 phút (và có nút **🔄 Kiểm tra cập nhật** ngay trên Dashboard). Khi có commit mới, TunLink tự `git pull --ff-only` và tự khởi động lại ngầm mà **không mất mật khẩu, khóa tin cậy hay dữ liệu trong `data/`** (nếu máy đang chạy tác vụ thì tự chờ chạy xong mới cập nhật).
- **An toàn giao diện**: Web Dashboard chỉ cho phép truy cập từ `localhost` (`127.0.0.1`); mọi yêu cầu từ máy khác trong LAN đều phải xác thực bằng token của cặp máy đã ghép đôi.

---

## Yêu cầu hệ thống
- **Node.js 18+** (khuyên dùng **Node.js 20 LTS** trở lên).
- Không cần `npm install` (chạy hoàn toàn bằng module tích hợp sẵn của Node.js).

---

## 1. Cài đặt & Chạy trên Windows
```powershell
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
```
1. *(Lần đầu)* Chuột phải **`Setup-Firewall.bat`** → chọn **Run as administrator** để mở cổng LAN Private (`48788/TCP` và `48787/UDP`).
2. Nhấp đúp **`Start-TunLink.bat`** → trình duyệt tự mở Dashboard tại `http://localhost:48788`.
3. Khi có bản cập nhật mới trên GitHub, chạy **`Update-TunLink.bat`**.

---

## 2. Cài đặt & Chạy trên Ubuntu / Linux
```bash
git clone https://github.com/tungstalker/tunlink.git ~/TunLink
cd ~/TunLink
bash setup-ubuntu.sh
```
Script `setup-ubuntu.sh` sẽ tự động:
- Mở cổng `48788/TCP` và `48787/UDP` trên tường lửa `ufw` (nếu đang bật).
- Cài `systemd --user` service để TunLink tự chạy ngầm mỗi khi mở máy.

Một số lệnh hữu ích trên Ubuntu:
- Mở Dashboard: `http://localhost:48788`
- Xem mật khẩu kết nối / log đang chạy: `journalctl --user -u tunlink -n 20`
- Cập nhật bản mới nhất từ GitHub: `cd ~/TunLink && ./update-tunlink.sh`
- Hoặc chạy trực tiếp không qua systemd: `./start-tunlink.sh`

---

## 3. Hướng dẫn liên kết 2 máy (Chỉ cần nhập mật khẩu 1 lần)
1. Chạy **TunLink** trên cả 2 máy trong cùng mạng LAN. Trong vòng 3 giây, 2 máy sẽ tự hiện trong mục **📡 Máy phát hiện trong LAN**.
2. Trên **Máy A**: nhập **Mật khẩu kết nối của Máy B** vào ô cạnh tên Máy B → bấm **🔗 Kết nối**.
3. Trên **Máy B**: một khung thông báo yêu cầu liên kết sẽ xuất hiện ngay đầu trang → nhập **Mật khẩu kết nối của Máy A** → bấm **✅ Xác nhận liên kết**.
4. Hoàn tất! Từ giờ 2 máy nằm trong mục **🖥️ Máy đã liên kết** và tự kết nối lại mỗi khi bật máy.
   - Bấm **🔄 Tạo mã khác** chỉ đổi mật khẩu cho các máy *mới* muốn ghép sau này, **không ảnh hưởng** các máy đã liên kết.
   - Bấm **🔓 Gỡ liên kết** để ngắt kết nối 2 chiều, hoặc **🚫 Xóa & Ẩn hai chiều** để hai máy không còn nhìn thấy nhau.

---

## 4. Tích hợp với NOD / AI Agent (Local API)
Bấm nút **📋 Copy cấu hình cho Nod** trên Dashboard rồi dán vào khung chat của NOD, hoặc gọi trực tiếp từ `http://127.0.0.1:48788`:

| API | Chức năng |
| --- | --- |
| `GET /api/mesh/nodes` | Lấy danh sách máy đã liên kết, cấu hình GPU/RAM, dự án, file trong Inbox |
| `POST /api/mesh/dispatch` | Chạy lệnh `shell`, `local-ai`, hoặc `agy` trên máy đích (`projectId: "__system__"` để chạy ở thư mục Home) |
| `POST /api/mesh/files/send-path` | Gửi 1 file trên máy hiện tại sang Inbox hoặc thư mục dự án của máy đích |
| `POST /api/mesh/files/pull` | Kéo 1 file từ Inbox hoặc dự án của máy đích về máy hiện tại |
| `GET /api/mesh/files/list?nodeId=<tên>` | Xem danh sách file trong Inbox của máy chỉ định |
| `POST /api/mesh/wol` | Gửi gói Wake-on-LAN bật máy đang tắt (hỗ trợ `relayNodeId` xuyên Internet) |
| `POST /api/mesh/control` | Điều khiển nguồn (`lock`, `sleep`, `restart`, `shutdown`), âm lượng, Clipboard, mở URL, kill PID |
| `GET /api/mesh/telemetry?nodeId=<tên>` | Lấy thông số CPU, RAM, GPU, nhiệt độ, Pin trực tiếp |
| `GET /api/mesh/remote/screen?nodeId=<tên>` | Chụp khung hình JPEG màn hình máy đích |

---

## Giấy phép
Phát hành theo giấy phép **MIT** — xem chi tiết tại [LICENSE](./LICENSE).
