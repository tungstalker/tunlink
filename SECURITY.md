# Security Policy / Chính Sách Bảo Mật

## 🛡️ Official Source & Supply-Chain Protection

**Download and run TunLink ONLY from the official GitHub repository:**

- **Official Repository:** `https://github.com/tungstalker/tunlink`
- **Official Maintainer:** `@tungstalker`

### Critical Security Rules
1. **Never trust unofficial forks, repacks, or third-party builds.** Because TunLink provides remote desktop, remote terminal, and remote software installation capabilities, running an unauthorized fork or modified script could expose your computer to remote takeover or malware.
2. **Read-Only Official Repository:** External Pull Requests and third-party commits are strictly blocked and locked (see [CONTRIBUTING.md](./CONTRIBUTING.md)) to guarantee that all releases originate solely from `@tungstalker`.
3. **Zero External Dependencies:** TunLink runs on pure Node.js built-ins (`0 npm packages`), eliminating third-party npm supply-chain attacks and making full manual code inspection straightforward.
4. **Built-in Secret Guard:** `src/secret-guard.mjs` scans commits to prevent accidental leaks of `data/`, credentials, tokens, private keys, or API secrets.

### Reporting a Vulnerability
If you discover a security vulnerability in TunLink:
- **Do NOT** open a public GitHub Issue containing exploit details.
- Use **GitHub Private Security Advisories** on `https://github.com/tungstalker/tunlink/security/advisories/new` (or contact `@tungstalker` directly via GitHub).
- Include clear steps to reproduce, affected version, and potential impact. We will investigate and patch confirmed issues promptly.

---

## 🛡️ Nguồn Tải Chính Thức & Bảo Vệ Chống Mã Độc

**Chỉ tải xuống và chạy TunLink từ duy nhất kho GitHub chính thức:**

- **Kho mã nguồn chính thức:** `https://github.com/tungstalker/tunlink`
- **Tác giả chính thức:** `@tungstalker`

### Nguyên Tắc An Toàn Bắt Buộc
1. **Tuyệt đối không dùng bản fork, bản đóng gói lại (repack) hay file sửa đổi từ bên thứ ba.** Vì TunLink có quyền điều khiển màn hình từ xa, chạy Terminal và cài đặt phần mềm trên máy, việc chạy mã nguồn không chính chủ có nguy cơ bị cài mã độc hoặc chiếm quyền điều khiển máy tính.
2. **Kho chính thức khóa sửa đổi từ bên ngoài (Read-Only):** Mọi Pull Request và chỉnh sửa tệp từ bên thứ ba đều bị chặn và tự động khóa (xem [CONTRIBUTING.md](./CONTRIBUTING.md)) để đảm bảo 100% mã nguồn chỉ đến từ `@tungstalker`.
3. **0 thư viện phụ thuộc ngoài:** TunLink chạy hoàn toàn bằng Node.js thuần (`0 npm packages`), loại bỏ rủi ro chuỗi cung ứng từ gói npm và giúp người dùng dễ dàng kiểm tra từng dòng code.
4. **Cơ chế chống lộ bí mật tích hợp:** `src/secret-guard.mjs` tự động chặn lộ thư mục `data/`, mật khẩu, token, khóa riêng hoặc API key.

### Báo Cáo Lỗ Hổng Bảo Mật
Nếu bạn phát hiện lỗ hổng bảo mật trong TunLink:
- **KHÔNG** đăng công khai chi tiết khai thác lên mục Issues.
- Hãy gửi báo cáo riêng tư qua **GitHub Private Security Advisories** tại `https://github.com/tungstalker/tunlink/security/advisories/new` (hoặc liên hệ trực tiếp `@tungstalker`).
- Cung cấp rõ phiên bản bị ảnh hưởng, các bước tái hiện và mức độ tác động để tác giả xác minh và vá lỗi sớm nhất.
