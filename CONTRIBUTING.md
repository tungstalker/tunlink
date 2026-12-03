# Contributing Policy / Chính Sách Đóng Góp

## 🛡️ External Contributions & Pull Requests Are Disabled

**TunLink** is a remote desktop, system administration, and multi-machine AI orchestration platform that runs with elevated capabilities on users' personal workstations and servers.

To protect all users from **backdoors, remote-access malware, malicious dependencies, and supply-chain tampering**:

- **External Pull Requests and third-party file edits are strictly disabled.**
- Only the official repository owner (**`@tungstalker`**) writes, audits, and commits code to `https://github.com/tungstalker/tunlink`.
- Any Pull Request opened by an external account is automatically closed and locked by `.github/workflows/lock-contributions.yml`.
- TunLink maintains a strict **Zero External Dependencies (`0 npm packages`)** policy so every single line of code can be audited directly.

### How You Can Help
- **Bug Reports & Feature Requests:** You are welcome to open a GitHub **Issue** describing the issue, OS version, and reproduction steps.
- **Security Audits:** Please inspect the source code anytime and report any security concern privately as described in [SECURITY.md](./SECURITY.md).

---

## 🛡️ Khóa Chỉnh Sửa Mã Nguồn & Pull Request Từ Bên Ngoài

**TunLink** là nền tảng điều khiển máy tính từ xa, quản trị hệ thống và điều phối AI đa máy chạy trực tiếp trên máy tính cá nhân và máy chủ của người dùng.

Nhằm bảo vệ tuyệt đối người dùng khỏi **mã độc điều khiển từ xa (RAT/malware), cửa hậu (backdoor) và tấn công chuỗi cung ứng (supply-chain attack)**:

- **Mọi yêu cầu chỉnh sửa mã nguồn (Pull Request) từ bên ngoài đều bị vô hiệu hóa.**
- Chỉ duy nhất chủ sở hữu chính thức (**`@tungstalker`**) có quyền viết, kiểm duyệt và cập nhật mã nguồn trên `https://github.com/tungstalker/tunlink`.
- Mọi Pull Request tạo bởi tài khoản bên ngoài sẽ tự động bị đóng và khóa bình luận bởi quy trình `.github/workflows/lock-contributions.yml`.
- TunLink giữ nguyên tắc **0 thư viện phụ thuộc ngoài (`0 npm packages`)** để bất kỳ ai cũng có thể đọc kiểm chứng toàn bộ mã nguồn dễ dàng.

### Cách Bạn Có Thể Góp Ý
- **Báo lỗi & Đề xuất tính năng:** Bạn có thể mở **Issue** trên GitHub kèm mô tả chi tiết, hệ điều hành và các bước tái hiện.
- **Báo cáo bảo mật:** Nếu phát hiện lỗ hổng bảo mật, vui lòng gửi báo cáo riêng tư theo hướng dẫn tại [SECURITY.md](./SECURITY.md).
