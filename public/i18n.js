(function () {
  'use strict';

  const STORAGE_KEY = 'tunlink_lang_v1';

  // Exact-match dictionary (Vietnamese -> Idiomatic English)
  const EXACT_MAP = new Map([
    // Global Brand, Header & Navigation
    ['TunLink — Không gian Đa Máy & AI Swarm', 'TunLink — Multi-Machine Workspace & AI Swarm'],
    ['TunLink AI Swarm — Trò chuyện & Điều phối AI Toàn màn hình', 'TunLink AI Swarm — Fullscreen AI Chat & Orchestration'],
    ['Mạng lưới Đa Máy & AI Swarm • Remote 60fps, File Explorer, Terminal & Local AI', 'Multi-Machine Mesh & AI Swarm • 60fps Remote, File Explorer, Terminal & Local AI'],
    ['Cổng kết nối Đa Máy & AI Swarm bảo mật', 'Secure Multi-Machine & AI Swarm Portal'],
    ['TÍNH NĂNG CHÍNH', 'CORE FEATURES'],
    ['TRUY CẬP NHANH', 'QUICK ACCESS'],
    ['Chat AI', 'AI Chat'],
    ['Điều khiển & Remote', 'Control & Remote'],
    ['AI Swarm & Model', 'AI Swarm & Models'],
    ['Máy ảo', 'Virtual Machines'],
    ['Liên minh Swarm', 'Swarm Alliance'],
    ['Test Local AI Model', 'Local AI Model Lab'],
    ['API & Xoay vòng AI', 'API Pool & AI Rotation'],
    ['NAS, Cloud & Backup', 'NAS, Cloud & Backup'],
    ['App, Agent & Bot Chat', 'Apps, Agents & Chat Bots'],
    ['Watchdog & Tự sửa', 'Watchdog & Self-Evolve'],
    ['Duyệt File', 'File Explorer'],
    ['Terminal', 'Terminal'],
    ['Ghi chú & Gửi File', 'Notes & File Bridge'],
    ['Tùy biến', 'Customize'],
    ['Tùy biến Giao diện & Mở rộng Tính năng', 'Customize UI & Safe Feature Extensions'],
    ['🎨 Tùy biến Giao diện & Mở rộng Tính năng', '🎨 Customize UI & Safe Feature Extensions'],
    ['Hướng dẫn sử dụng', 'User Guide'],
    ['Hướng dẫn', 'Guide'],
    ['Hướng dẫn sử dụng & Mô tả Tính năng', 'User Guide & Feature Overview'],
    ['Cài đặt & Bảo mật', 'Settings & Security'],
    ['Tải App Mobile', 'Get Mobile App'],
    ['Quét', 'Scan'],
    ['Quét LAN & Đồng bộ', 'Scan LAN & Sync'],
    ['Cập nhật', 'Update'],
    ['Đăng xuất', 'Log Out'],
    ['Đăng nhập', 'Log In'],
    ['Trang chủ', 'Home'],
    ['Dự án', 'Projects'],
    ['Hội thoại mới', 'New Chat'],
    ['＋ Hội thoại mới', '+ New Chat'],
    ['➕ Dự án', '+ Project'],
    ['☰ Menu', '☰ Menu'],
    ['🧩 Module', '🧩 Modules'],
    ['➕ Module', '+ Module'],
    ['Gửi tin', 'Send'],
    ['🎙️ Nói', '🎙️ Speak'],
    ['Thu gọn ▲', 'Collapse ▲'],
    ['Xem thêm ▼', 'Show More ▼'],
    ['Làm mới', 'Refresh'],
    ['🔄 Làm mới', '🔄 Refresh'],
    ['Đang kiểm tra...', 'Checking...'],
    ['Đang tải...', 'Loading...'],
    ['Đang đồng bộ các cập nhật gần nhất...', 'Syncing latest updates...'],
    ['🆕 Cập nhật mới nhất', '🆕 Latest Updates'],
    ['🟢 Sẵn sàng', '🟢 Ready'],

    // Control & Remote Machine Software Installer & Auto-Login (v5.10.0)
    ['Tải phần mềm', 'Download Software'],
    ['📦 Cài phần mềm', '📦 Install Software'],
    ['⬇️ Tải phần mềm TunLink cho máy này (Windows / Ubuntu / macOS)', '⬇️ Download TunLink Software for This PC (Windows / Ubuntu / macOS)'],
    ['⬇️ Tải phần mềm TunLink — Bộ cài 1-Click cho mọi hệ điều hành', '⬇️ Download TunLink — 1-Click Installer for Every OS'],
    ['⬇️ Tải Install-TunLink.bat (1-Click Full Admin)', '⬇️ Download Install-TunLink.bat (1-Click Full Admin)'],
    ['🗑️ Tải Uninstall-TunLink.bat', '🗑️ Download Uninstall-TunLink.bat'],
    ['⬇️ Tải setup-ubuntu.sh', '⬇️ Download setup-ubuntu.sh'],
    ['🗑️ Tải uninstall-tunlink.sh', '🗑️ Download uninstall-tunlink.sh'],
    ['📱 Mở QR & Tải APK Android', '📱 Open QR & Download Android APK'],
    ['🔑 Tự đăng nhập', '🔑 Auto-Login'],
    ['✏️ Đổi tên máy', '✏️ Rename Machine'],
    ['✅ Cấp quyền (không cần PIN)', '✅ Grant Control (No PIN)'],
    ['🔒 Thu hồi quyền', '🔒 Revoke Control'],
    ['🔒 Bỏ quyền điều khiển', '🔒 Relinquish Control'],
    ['🔑 Nhập mã PIN để điều khiển', '🔑 Enter PIN to Control'],
    ['🎮 Điều khiển được', '🎮 Controllable'],
    ['🤝 Cho phép máy kia', '🤝 Inbound Allowed'],
    ['🛡️ Chưa cấp quyền máy kia', '🛡️ Inbound Locked'],
    ['📦 Cài phần mềm cần thiết theo hệ điều hành', '📦 Install Essential Software by OS'],
    ['⚡ Cài tất cả thiết yếu', '⚡ Install All Essentials'],
    ['🔄 Quét lại', '🔄 Rescan'],
    ['🔑 Tự động đăng nhập Desktop & Khởi chạy TunLink khi bật máy', '🔑 Desktop Auto-Login & Auto-Start TunLink on Boot'],
    ['🔑 Thiết lập Tự động đăng nhập', '🔑 Configure Auto-Login'],
    ['Tên đăng nhập máy đích (Username)', 'Target Machine Username'],
    ['Mật khẩu đăng nhập máy đích (Password)', 'Target Machine Login Password'],
    ['Tên máy / Domain (Windows - tùy chọn)', 'Computer / Domain Name (Windows - optional)'],
    ['✅ Bật Tự động đăng nhập + Auto-Start TunLink', '✅ Enable Auto-Login + Auto-Start TunLink'],
    ['🛑 Tắt Tự động đăng nhập', '🛑 Disable Auto-Login'],
    ['⚙️ Cài đặt nhanh AI, Màn hình, Nguồn & Quạt', '⚙️ Quick AI, Display, Power & Fan Settings'],
    ['⚡ Treo máy 24/7 (Chống tắt/ngủ/gập)', '⚡ Always-On 24/7 (No Sleep/Shutdown/Lid)'],
    ['🖥️ Màn hình • 🔋 Nguồn & Tự tắt', '🖥️ Display • 🔋 Power & Auto-Off'],
    ['💡 Bật MH', '💡 Screen On'],
    ['🌑 Tắt MH', '🌑 Screen Off'],
    ['🖥️ Không tự tắt', '🖥️ Keep Screen On'],
    ['⏱️ Tắt sau 15p', '⏱️ Off After 15m'],
    ['🌀 Quạt GPU & Hệ thống', '🌀 GPU & System Fans'],
    ['Card áp dụng', 'Target GPU'],
    ['Tất cả GPU', 'All GPUs'],
    ['Chế độ quạt', 'Fan Mode'],
    ['Tự động (Sàn % → Full khi nóng)', 'Auto (Min Floor % → Full when Hot)'],
    ['Thủ công (Cố định %)', 'Manual (Fixed %)'],
    ['Tốc độ quạt:', 'Fan Speed:'],
    ['✅ Áp dụng', '✅ Apply'],
    ['🔄 Làm mới', '🔄 Refresh'],
    ['↩️ Auto gốc', '↩️ Stock Auto'],
    ['🔐 Áp dụng với sudo', '🔐 Apply with sudo'],
    ['☁️ Kho API & FreeLLMAPI', '☁️ API Pool & FreeLLMAPI'],
    ['🌐 Cấp API Ra Ngoài', '🌐 Outbound Gateway'],
    ['👤 Email, CLI & OTP', '👤 Email, CLI & OTP'],
    ['🤖 Worker & Quota', '🤖 Workers & Quota'],
    ['🧩 Công cụ AI', '🧩 AI Tools'],
    ['📋 Tất cả', '📋 All'],
    ['⚡ Cài FreeLLMAPI', '⚡ Install FreeLLMAPI'],
    ['🔁 Đồng bộ Key', '🔁 Sync Keys'],
    ['🚀 1-Click Tự động Login & Điền Token', '🚀 1-Click Auto Login & Fill Tokens'],
    ['➕ Thêm API Key / Token thủ công hoặc nhập hàng loạt', '➕ Add API Key / Token Manually or in Bulk'],
    ['➕ Thêm API Key / Token thủ công', '➕ Add API Key / Token Manually'],
    ['🔁 Đồng bộ API cả cụm', '🔁 Sync Cluster APIs'],
    ['📧 Quản lý Email', '📧 Manage Email'],
    ['🔄 Xoay vòng Email', '🔄 Rotate Email'],
    ['🛡️ Độc lập (1 Email / máy)', '🛡️ Independent (1 Email / Machine)'],
    ['⚡ Tự phân bổ cho các máy', '⚡ Auto-Assign to Machines'],
    ['🤖 Tự động Local AI ↔ Kho API', '🤖 Auto Local AI ↔ API Pool'],
    ['☁️ Ưu tiên Kho API / FreeLLMAPI', '☁️ Prefer API Pool / FreeLLMAPI'],
    ['💻 Ưu tiên Local AI (Ollama/Strata)', '💻 Prefer Local AI (Ollama/Strata)'],
    ['🛡️ Chạy độc lập 1 Email / máy (Không tự xoay — chống BAN)', '🛡️ Independent 1 Email / Machine (No Rotation — Anti-BAN)'],
    ['🔋 Auto Sleep • Auto Shutdown • Gập máy', '🔋 Auto Sleep • Auto Shutdown • Lid Close'],
    ['🚫 Tắt Auto Sleep', '🚫 Disable Auto Sleep'],
    ['💤 Bật Sleep', '💤 Enable Sleep'],
    ['🛑 Tắt Auto Shutdown', '🛑 Disable Auto Shutdown'],
    ['⏱️ Bật Hibernate', '⏱️ Enable Hibernate'],
    ['💻 Không Sleep khi gập', '💻 Ignore Lid Close'],
    ['😴 Sleep khi gập', '😴 Sleep on Lid Close'],
    ['🚀 Hiệu năng cao', '🚀 High Performance'],
    ['⚖️ Cân bằng', '⚖️ Balanced'],

    // Cluster Stats
    ['Máy đã liên kết', 'Linked Machines'],
    ['Phát hiện mới', 'Newly Discovered'],
    ['Tổng RAM / VRAM cụm', 'Cluster RAM / VRAM'],
    ['Local AI mạnh nhất', 'Strongest Local AI'],

    // Login Gate
    ['Mật khẩu truy cập', 'Access Password'],
    ['Nhập mật khẩu truy cập TunLink...', 'Enter your TunLink access password...'],
    ['Nhập lại mật khẩu', 'Confirm Password'],
    ['Nhập lại mật khẩu vừa tạo...', 'Re-enter your new password...'],
    ['💡 Xem gợi ý mật khẩu', '💡 Show Password Hint'],
    ['🔓 Đăng nhập', '🔓 Sign In'],
    ['Ghi nhớ thiết bị này', 'Remember this device'],
    ['✨ Tạo mật khẩu ngay', '✨ Create Password Now'],
    ['⚠️ Chưa tạo mật khẩu bảo vệ Website', '⚠️ Web Access Password Not Set Yet'],

    // Theme, Day/Night & Font Scale Settings
    ['🎨 Giao diện Ngày / Đêm & Cỡ chữ', '🎨 Day / Night Theme & Font Size'],
    ['Tùy chỉnh chế độ Sáng (Ngày) / Tối (Đêm) / Theo hệ thống và độ thoáng cỡ chữ cho PC & Điện thoại.', 'Customize Day (Light), Night (Dark), or System Auto theme and font density for PC & Mobile.'],
    ['Chế độ màu (Theme)', 'Color Mode (Theme)'],
    ['☀️ Ngày (Sáng)', '☀️ Day (Light)'],
    ['🌙 Đêm (Tối)', '🌙 Night (Dark)'],
    ['🖥️ Tự động', '🖥️ System Auto'],
    ['Cỡ chữ & mật độ (Font Scale)', 'Font Size & Density'],
    ['Nhỏ gọn', 'Compact'],
    ['Tiêu chuẩn', 'Standard'],
    ['Lớn rõ', 'Comfortable'],

    // External API Gateway (Per-Machine & Swarm /v1 + Hermes)
    ['🔌 Cấp API', '🔌 Issue API'],
    ['🔌 Cấp API cho Hermes', '🔌 Issue API for Hermes'],
    ['🌐 Cấp API Ra Ngoài (Gateway / Hermes)', '🌐 Outbound API Gateway (Hermes / 3rd-Party)'],
    ['☁️ Kho API Vào (Pool)', '☁️ Inbound API Pool'],
    ['🤖 Worker & CLI', '🤖 Workers & CLI'],
    ['📋 Tất cả', '📋 All'],
    ['⏸ Tạm tắt Gateway', '⏸ Pause Gateway'],
    ['▶ Bật Gateway', '▶ Enable Gateway'],
    ['🔑 Tạo Key Swarm', '🔑 Create Swarm Key'],
    ['🔑 Cấp Key', '🔑 Issue Key'],
    ['🖥️ Cấp cho Từng Máy', '🖥️ Per-Machine Scope'],
    ['🐝 Cấp cho Toàn Swarm', '🐝 Whole-Swarm Scope'],
    ['🔑 Tạo API Key & Lấy cấu hình Hermes', '🔑 Create API Key & Get Hermes Config'],
    ['📋 Copy API Key', '📋 Copy API Key'],
    ['Thu hồi', 'Revoke'],

    // Homepage + 9Router-Style Live Electric Topology Graph
    ['⚡ Bản đồ Luồng Điện Hệ thống (Live Topology)', '⚡ Live System Electric Topology'],
    ['⊡ Vừa khung', '⊡ Fit View'],
    ['↺ Xếp lại', '↺ Reset Layout'],
    ['⚡ Giật điện thử', '⚡ Test Spark'],
    ['⤢ Mở rộng', '⤢ Expand'],
    ['⤡ Thu gọn', '⤡ Collapse'],
    ['Local LLM đang chạy', 'Running Local LLM'],
    ['Điều khiển / Remote', 'Control & Remote'],
    ['API ra thế giới (/v1) & Cloud', 'World API (/v1) & Cloud'],
    ['Swarm & Liên minh', 'Swarm & Alliance'],
    ['🖥️ Các máy trong cụm (Điều khiển & Remote)', '🖥️ Cluster Machines (Control & Remote)'],

    // Login Download / Join Swarm Gate & Zero-Trust Control ACL (v5.11.0)
    ['Thiết bị này', 'This Device'],
    ['Chưa có TunLink trên máy này?', 'TunLink not installed on this device?'],
    ['⬇️ Download TunLink', '⬇️ Download TunLink'],
    ['⬇️ Download TunLink (Windows)', '⬇️ Download TunLink (Windows)'],
    ['⬇️ Download TunLink (Linux)', '⬇️ Download TunLink (Linux)'],
    ['⬇️ Download TunLink (macOS)', '⬇️ Download TunLink (macOS)'],
    ['⬇️ Download TunLink (Android)', '⬇️ Download TunLink (Android)'],
    ['🔄 Đã cài? Kiểm tra lại', '🔄 Installed? Re-check'],
    ['🔄 Kiểm tra lại', '🔄 Re-check'],
    ['🤝 Gia nhập Swarm này', '🤝 Join This Swarm'],
    ['✅ Máy này đã thuộc Swarm', '✅ This device is already in the Swarm'],
    ['✅ Đang mở trực tiếp trên máy chủ Swarm', '✅ Opened directly on the Swarm host'],
    ['⏳ Máy này đang có yêu cầu gia nhập chờ Chủ Swarm duyệt.', '⏳ This device has a pending join request awaiting Swarm owner approval.'],
    ['Đồng thời gia nhập máy này vào Swarm', 'Also join this device into the Swarm'],
    ['sau khi đăng nhập', 'after signing in'],
    ['⬇️ Tải & Cài đặt TunLink v5.11.0', '⬇️ Download & Install TunLink v5.11.0'],
    ['Tải về máy này để tự động kết nối và gia nhập Swarm nhanh chóng', 'Download on this device to connect and join the Swarm quickly'],
    ['🔄 Tôi đã cài & mở TunLink — Kiểm tra lại', '🔄 I Installed & Opened TunLink — Re-check'],
    ['Đóng', 'Close'],
    ['🔐 Mã PIN & Quyền Điều khiển', '🔐 Control PIN & Access ACL'],
    ['Mã PIN & Quyền Điều khiển', 'Control PIN & Access ACL'],
    ['Mã PIN điều khiển máy này. Dùng để cấp quyền cho máy khác trong Swarm — đổi mã không làm mất quyền các máy đã cấp.', 'Control PIN for this machine. Used to authorize other Swarm machines — rotating it preserves existing grants.'],
    ['🛡️ Máy được phép điều khiển máy này', '🛡️ Machines Allowed to Control This PC'],
    ['Chưa có máy khác trong Swarm.', 'No other machines in the Swarm yet.'],
    ['Cài đặt Mã PIN điều khiển, tên máy & tự động cập nhật', 'Control PIN, machine name & auto-update settings'],
    ['Mã PIN tự chọn (4-12 chữ số, vd: 123456)...', 'Custom Control PIN (4-12 digits, e.g. 123456)...'],
    ['Lưu Mã PIN', 'Save PIN'],
    ['Máy này chưa cấp quyền điều khiển cho máy của bạn.', 'This machine has not granted control access to your device yet.'],
    ['🔑 Xin cấp quyền truy cập (Nhập PIN)', '🔑 Request Control Access (Enter PIN)'],
    ['🔑 Xin cấp quyền truy cập', '🔑 Request Control Access'],
    ['🔒 Cần Mã PIN', '🔒 PIN Required'],
    ['🔒 Chưa có quyền ĐK', '🔒 No Control Access'],
    ['🔑 Xin cấp quyền →', '🔑 Request Access →'],
    ['✅ Duyệt Gia nhập', '✅ Approve Join'],
    ['👑 Duyệt + Cấp quyền ĐK', '👑 Approve + Grant Control'],
    ['❌ Từ chối', '❌ Reject'],
    ['✅ Được phép điều khiển', '✅ Control Allowed'],
    ['🔒 Đang khóa (chỉ AI/Inbox)', '🔒 Locked (AI/Inbox only)'],
    ['🔒 Thu hồi', '🔒 Revoke'],
    ['✅ Cấp quyền', '✅ Grant Access'],
    ['🔓 Xác nhận cấp quyền', '🔓 Confirm Unlock'],
    ['Nhập Mã PIN điều khiển do chủ máy cung cấp', 'Enter the Control PIN provided by the machine owner'],

    // Swarm Alliance Hero & Gates
    ['🤝 Liên minh Swarm Toàn Cầu (Swarm Alliance)', '🤝 Global Swarm Alliance'],
    ['🚀 Tham gia Liên minh Swarm', '🚀 Join Swarm Alliance'],
    ['⏸️ Rời Liên minh', '⏸️ Leave Alliance'],
    ['🔄 Đồng bộ Mạng & Chuỗi', '🔄 Sync Network & Chain'],
    ['🛡️ Kiểm tra Bản chính thống', '🛡️ Verify Official Build'],
    ['Trạng thái Liên minh', 'Alliance Status'],
    ['Máy Liên minh Online', 'Online Alliance Peers'],
    ['Số dư Ví (TLT)', 'Wallet Balance (TLT)'],
    ['Quỹ Miễn phí 10M còn lại', 'Remaining 10M Free Pool'],
    ['Chiều cao Blockchain', 'Blockchain Height'],
    ['🛡️ Cổng Xác thực TunLink Chính thống & Mới nhất', '🛡️ Official & Latest TunLink Attestation Gate'],
    ['Nguồn chính thống', 'Official Repository'],
    ['Phiên bản mới nhất', 'Latest Version'],
    ['Toàn vẹn mã nguồn', 'Code Integrity (SHA-256)'],
    ['Cổng Internet công khai', 'Public Internet Endpoint'],
    ['🌐 Bật Quick Tunnel Miễn phí', '🌐 Start Free Quick Tunnel'],
    ['⬆️ Cập nhật TunLink mới nhất', '⬆️ Update TunLink to Latest'],

    // Blockchain Wallet & Give-to-Get
    ['⛓️ Ví Blockchain TLT & Kinh tế Cho - Nhận', '⛓️ TLT Blockchain Wallet & Give-to-Get Economy'],
    ['Địa chỉ Ví mật mã', 'Cryptographic Wallet Address'],
    ['📋 Copy Ví', '📋 Copy Wallet'],
    ['Số dư khả dụng', 'Available Balance'],
    ['Đang khóa Escrow', 'Locked in Escrow'],
    ['Đã cho đi (Kiếm được)', 'Contributed (Earned)'],
    ['Đã nhận hỗ trợ (Đã dùng)', 'Received Help (Spent)'],
    ['Quỹ 10,000,000 TLT Miễn phí đầu tiên', 'First 10,000,000 Free Starter TLT Pool'],
    ['Quy tắc Cho - Nhận (Give-to-Get)', 'Give-to-Get Rule'],

    // Resource Policy & Paid Cutoff
    ['🛡️ Chính sách Chia sẻ Tài nguyên & Ngắt CLI / API Trả phí', '🛡️ Resource Sharing Policy & Paid CLI / API Cutoff'],
    ['🛡️ Chế độ Chỉ Local AI — Ngắt 100% CLI & API trả phí (0đ chi phí)', '🛡️ Local AI Only Mode — Cut Off 100% Paid CLIs & APIs ($0 Cost)'],
    ['💾 Lưu chính sách chia sẻ', '💾 Save Sharing Policy'],
    ['↩ Khôi phục', '↩ Reset'],
    ['🔒 Chặn Shell từ Internet', '🔒 Block Internet Shell'],
    ['🔒 Chặn Đọc File máy cục bộ', '🔒 Block Local File Access'],

    // Private Friend Groups
    ['👥 Mạng Lưới Riêng Nhóm Bạn (0 Token • Chia sẻ tự do & Nhật ký Nhận/Gửi)', '👥 Private Friend Alliance Groups (0 Tokens • Free Sharing & Send/Receive Log)'],
    ['➕ Tạo Nhóm Bạn Riêng mới', '➕ Create New Private Friend Group'],
    ['✨ Tạo Nhóm & Lấy Mã Mời', '✨ Create Group & Get Invite Code'],
    ['🔗 Tham Gia Nhóm Bạn bằng Mã Mời', '🔗 Join Friend Group with Invite Code'],
    ['🤝 Tham Gia Nhóm (0 Token)', '🤝 Join Group (0 Tokens)'],
    ['Tên nhóm (vd: Team Dev Nhà Tùng)...', 'Group name (e.g. Dev Squad)...'],
    ['Mô tả ngắn (tùy chọn)...', 'Short description (optional)...'],
    ['Dán mã mời tla-group://... của bạn bè vào đây...', 'Paste your friend\'s tla-group://... invite code here...'],
    ['Thành viên & Cán cân Nhận / Gửi:', 'Members & Send / Receive Balance:'],
    ['📋 Copy Mã Mời', '📋 Copy Invite Code'],
    ['🔄 Đồng bộ', '🔄 Sync'],
    ['⚡ Gửi việc (0 TLT)', '⚡ Dispatch (0 TLT)'],
    ['🚪 Rời nhóm', '🚪 Leave Group'],
    ['🗑️ Xóa hẳn', '🗑️ Delete'],
    ['🚫 Chặn', '🚫 Block'],
    ['🔓 Mở chặn', '🔓 Unblock'],
    ['🟢 Đang tham gia • 0 Token', '🟢 Active Member • 0 Tokens'],
    ['⚪ Đã rút khỏi nhóm', '⚪ Left Group'],
    ['🎁 0 TLT Miễn phí', '🎁 0 TLT Free'],

    // Default Chat & Project Alliance Settings
    ['⚙️ Mặc định Nhờ Liên minh cho Chat AI & Dự án mới', '⚙️ Default Alliance Assistance for New Chats & Projects'],
    ['🤝 Mặc định Nhờ Liên minh Swarm (Chat mới & Dự án mới)', '🤝 Default Swarm Alliance Settings (New Chats & Projects)'],
    ['🤝 Cài đặt Mặc định Nhờ Liên minh (Chat mới & Dự án mới)', '🤝 Default Alliance Settings (New Chats & Projects)'],
    ['Mặc định BẬT', 'Default ON'],
    ['nhờ Liên minh hỗ trợ', 'for Alliance assistance'],
    ['Nhóm chỉ định / Phạm vi mặc định', 'Designated Group / Default Scope'],
    ['Nhóm / Phạm vi mặc định', 'Default Group / Scope'],
    ['Ngân sách Token mặc định (TLT)', 'Default Token Budget (TLT)'],
    ['Áp dụng luôn cho các dự án đã chỉnh trước đó', 'Also override previously customized projects'],
    ['Áp dụng ghi đè lên cả các dự án đã cài đặt riêng trước đó', 'Also override previously customized projects'],
    ['💾 Lưu mặc định', '💾 Save Defaults'],
    ['💾 Lưu cài đặt mặc định', '💾 Save Default Settings'],
    ['🤝 Mở trang Liên minh', '🤝 Open Alliance Tab'],
    ['Mặc định: TẮT', 'Default: OFF'],
    ['Mặc định: BẬT', 'Default: ON'],
    ['🔒 Mặc định: TẮT', '🔒 Default: OFF'],
    ['🟢 Mặc định: BẬT', '🟢 Default: ON'],
    ['🛡️ Tự ẩn bí mật: LUÔN BẬT', '🛡️ Secret Redaction: ALWAYS ON'],
    ['🔒 Chỉ Nhóm Bạn Riêng (0 Token • Bảo mật nhất)', '🔒 Private Friend Groups Only (0 Tokens • Most Secure)'],
    ['🌐 Nhóm Bạn ưu tiên + Liên minh Toàn cầu', '🌐 Friend Groups First + Global Alliance'],
    ['⛓️ Liên minh Toàn cầu (Blockchain Token)', '⛓️ Global Alliance (Blockchain Tokens)'],
    ['↩ Theo mặc định', '↩ Follow Default'],
    ['🛡️ Tự ẩn bí mật • Cấm Shell/File', '🛡️ Auto-Redact Secrets • No Shell/File'],
    ['🛡️ BẬT bảo vệ: Tự ẩn bí mật • Chỉ gửi văn bản • Cấm Shell/File', '🛡️ Protected: Auto-Redact Secrets • Text Only • No Shell/File'],
    ['🔒 ĐANG TẮT: 100% xử lý nội bộ trên máy của bạn', '🔒 OFF: 100% Local Processing on Your Machines'],

    // Alliance Dispatch, Peers & Blockchain Explorer
    ['⚡ Gửi Việc lên Liên minh Swarm / Nhóm Bạn Riêng', '⚡ Dispatch AI Job to Swarm Alliance / Private Group'],
    ['Mạng lưới đích (Liên minh Toàn cầu tính Token hay Nhóm Bạn Riêng 0 Token)', 'Target Network (Global Blockchain TLT or Private Friend Group 0 Tokens)'],
    ['🌐 Liên minh Toàn cầu (Blockchain Token TLT)', '🌐 Global Swarm Alliance (Blockchain TLT)'],
    ['Yêu cầu / Prompt cần Liên minh AI xử lý', 'Prompt / Task for Alliance AI'],
    ['System Prompt (tùy chọn)', 'System Prompt (optional)'],
    ['Chế độ phân phối', 'Dispatch Mode'],
    ['🤖 Tự chọn máy tối ưu (Auto)', '🤖 Auto-Select Best Peer'],
    ['🎯 Chọn máy cụ thể (Single)', '🎯 Specific Peer (Single)'],
    ['🌐 Chạy song song nhiều máy (Swarm)', '🌐 Parallel Multi-Peer (Swarm)'],
    ['Máy Liên minh mục tiêu', 'Target Alliance Peer'],
    ['Số máy chạy song song', 'Parallel Peer Count'],
    ['Loại tác vụ', 'Task Type'],
    ['💬 Tổng quát (General)', '💬 General'],
    ['💻 Lập trình (Coding)', '💻 Coding'],
    ['🧠 Suy luận sâu (Reasoning)', '🧠 Deep Reasoning'],
    ['📝 Tóm tắt (Summary)', '📝 Summary'],
    ['Model ưu tiên (tùy chọn)', 'Preferred Model (optional)'],
    ['Tự động chọn tốt nhất...', 'Auto-select best...'],
    ['Ngân sách Token tối đa (TLT)', 'Max Token Budget (TLT)'],
    ['⚡ Gửi việc lên Liên minh Swarm', '⚡ Dispatch to Swarm Alliance'],
    ['📋 Lịch sử Tác vụ Liên minh gần đây', '📋 Recent Alliance Jobs'],
    ['🌍 Mạng lưới Peer Liên minh Swarm', '🌍 Swarm Alliance Peer Network'],
    ['➕ Kết nối Peer', '➕ Connect Peer'],
    ['📋 Copy Link Node của tôi', '📋 Copy My Node Link'],
    ['⛓️ Sổ cái Blockchain Chống giả mạo (TLT Explorer)', '⛓️ Tamper-Proof Blockchain Ledger (TLT Explorer)'],
    ['🛡️ Xác minh toàn vẹn chuỗi Blockchain', '🛡️ Verify Full Blockchain Integrity'],
    ['Blocks', 'Blocks'],
    ['Giao dịch Token', 'Token Transactions'],

    // Chat AI Settings & Quick Chips
    ['⚙️ Cài đặt AI, Ngữ cảnh & Giọng nói', '⚙️ AI, Context & Voice Settings'],
    ['🧠 Trợ lý AI điều phối chính', '🧠 Lead AI Orchestrator'],
    ['📁 Dự án đích trên máy chủ', '📁 Target Host Project'],
    ['🔀 Chế độ thực thi', '🔀 Execution Mode'],
    ['✨ Tự động điều phối thông minh (AI cục bộ, API và các thiết bị)', '✨ Smart Auto-Orchestration (Local AI, APIs & Devices)'],
    ['🤖 Chia nhỏ công việc cho nhiều máy chạy song song', '🤖 Parallel Multi-Machine Swarm Split'],
    ['💬 Trò chuyện trực tiếp 1-1', '💬 Direct 1-on-1 Chat'],
    ['📏 Cài đặt độ dài ngữ cảnh & bộ nhớ hội thoại', '📏 Context Length & Conversation Memory'],
    ['Độ dài ngữ cảnh mô hình (token)', 'Model Context Length (tokens)'],
    ['Số tin nhắn lưu nhớ ngữ cảnh', 'Conversation Memory Turns'],
    ['💾 Lưu ngữ cảnh', '💾 Save Context'],
    ['🔄 Lưu & Nạp lại mô hình', '🔄 Save & Reload Model'],
    ['🎙️ Cài đặt giọng nói & Voice Chat với AI', '🎙️ Voice Chat & Speech Settings'],
    ['Bộ nhận diện giọng nói (Voice-to-Text)', 'Speech-to-Text Engine'],
    ['✨ Tự động (Trình duyệt → Server AI)', '✨ Auto (Browser → Server AI)'],
    ['🌐 Trình duyệt (Web Speech API)', '🌐 Browser (Web Speech API)'],
    ['☁️ Server AI (Whisper / Gemini / Groq)', '☁️ Server AI (Whisper / Gemini / Groq)'],
    ['Ngôn ngữ nhận diện giọng nói', 'Speech Recognition Language'],
    ['Giọng đọc phản hồi của AI', 'AI Reply Voice'],
    ['✨ Tự động chọn giọng tốt nhất', '✨ Auto-select Best Voice'],
    ['Tốc độ giọng đọc của AI', 'AI Voice Speed'],
    ['Tự động gửi ngay sau khi nói xong', 'Auto-send After Speaking'],
    ['🔊 Nghe thử', '🔊 Test Voice'],
    ['🗣️ Voice Chat', '🗣️ Voice Chat'],
    ['🔴 Đang Voice Chat', '🔴 Voice Chat On'],
    ['⏹️ Gửi ngay', '⏹️ Send Now'],
    ['🎙️ Ngắt & Nói tiếp', '🎙️ Interrupt & Speak'],
    ['⏸️ Tạm dừng', '⏸️ Pause'],
    ['▶️ Tiếp tục', '▶️ Resume'],
    ['↩️ Tắt 24/7', '↩️ Disable 24/7'],
    ['⚡ 24/7', '⚡ 24/7'],
    ['💻 Chống gập', '💻 Lid Guard'],
    ['💡 Bật MH', '💡 Wake Screen'],
    ['Nhập yêu cầu hoặc bấm nút Nói / Voice Chat để trò chuyện bằng giọng nói với AI...', 'Type your request or press Speak / Voice Chat to talk with AI...'],
    ['🗺️ Ma trận hoạt động AI trực tiếp', '🗺️ Live AI Activity Matrix'],
    ['📊 Trạng thái các máy', '📊 Machine Status'],
    ['🌐 Mở trình duyệt web', '🌐 Open Web Browser'],
    ['📱 Thông báo điện thoại', '📱 Phone Notifications'],
    ['🛡️ Sao lưu đám mây', '🛡️ Cloud Backup'],
    ['Nhập yêu cầu hoặc bấm nút Nói để trò chuyện bằng giọng nói với AI...', 'Type your request or press Speak to talk with AI...'],
    ['💬 Hỏi đáp và điều phối tự do (không gắn dự án)', '💬 Free Chat & Orchestration (No Project Bound)'],
    ['🖥️ Theo máy (Chưa chọn dự án)', '🖥️ Machine Scope (No Project)'],
    ['🧩 Module tùy chọn', '🧩 Custom Modules'],
    ['🖥️ Chế độ theo Máy', '🖥️ Machine Scope'],
    ['🔄 Tự động cập nhật & Rollback phiên bản GitHub', '🔄 Auto-Update & GitHub Version Rollback'],
    ['🌐 Ngôn ngữ Giao diện (Language)', '🌐 Interface Language'],

    // Multi-Swarm Memberships
    ['🐝 Swarm của tôi', '🐝 My Swarms'],

    // WebDAV NAS & Isolated Per-Local-AI Storage
    ['🗄️ Kho lưu trữ NAS (WebDAV) riêng biệt cho từng Local AI', '🗄️ WebDAV NAS Storage Isolated Per Local AI'],
    ['✨ Tự cấp kho cho Local AI', '✨ Auto-Provision Local AIs'],
    ['🔁 Đồng bộ NAS sang Swarm', '🔁 Sync NAS to Swarm'],
    ['➕ Kết nối / Chỉnh sửa NAS WebDAV (Synology, QNAP, Nextcloud, TrueNAS)', '➕ Connect / Edit WebDAV NAS (Synology, QNAP, Nextcloud, TrueNAS)'],
    ['🧪 Test WebDAV', '🧪 Test WebDAV'],
    ['💾 Lưu NAS WebDAV', '💾 Save WebDAV NAS'],
    ['🔒 Phân vùng cách ly cho từng Local AI (Máy × Model / Agent)', '🔒 Isolated Storage Spaces Per Local AI (Node × Model / Agent)'],
    ['➕ Tạo kho AI cách ly', '➕ Create Isolated AI Space'],
    ['Tất cả máy trong Swarm', 'All Swarm Machines'],
    ['📤 Gửi File Lớn / Thư mục qua Internet về NAS (Drop Folder cho AI)', '📤 Upload Large Files / Folders via Internet to NAS (AI Drop Folder)'],
    ['🔄 Làm mới Drop Folders', '🔄 Refresh Drop Folders'],
    ['📄 Chọn File lớn', '📄 Select Large Files'],
    ['📁 Chọn cả Thư mục', '📁 Select Entire Folder'],
    ['🚀 Bắt đầu đẩy lên NAS', '🚀 Start Upload to NAS'],
    ['📤 Gửi file lớn lên NAS', '📤 Upload Large Files to NAS'],
    ['+ Tham gia Swarm khác', '+ Join Another Swarm'],
    ['⚙️ Quản lý', '⚙️ Manage'],
    ['Hiện máy của mọi Swarm', 'Show machines from all Swarms'],
    ['🐝 Swarm thực thi', '🐝 Target Swarm'],
    ['👑 Chủ Swarm', '👑 Swarm Owner'],
    ['🤝 Thành viên', '🤝 Member'],
    ['Đang hoạt động', 'Active'],
    ['🔀 Chuyển sang', '🔀 Switch'],
    ['✏️ Đổi tên', '✏️ Rename'],
    ['🚪 Rời Swarm', '🚪 Leave Swarm'],
    ['Swarm khác', 'Other Swarm'],
    ['🤝 Tham gia Swarm khác', '🤝 Join Another Swarm'],
    ['🤝 Mở trang xác nhận gia nhập', '🤝 Open Join Confirmation Page'],
    ['Workflow', 'Workflow'],
    ['🔀 Workflow Điều Phối AI Swarm (DAG + Tối ưu Phần cứng)', '🔀 AI Swarm Workflow Orchestrator (DAG + Hardware Optimizer)'],
    ['✨ Tự động tối ưu theo phần cứng', '✨ Auto-Optimize for Hardware'],
    ['🚀 Chạy Workflow', '🚀 Run Workflow'],
    ['📡 Theo dõi Workflow Đang chạy & Gần đây', '📡 Active & Recent Workflow Monitor'],
    ['⚙️ Tùy chỉnh Workflow theo Dự án', '⚙️ Per-Project Workflow Customizer'],
    ['💾 Lưu Workflow dự án', '💾 Save Project Workflow'],
    ['↩️ Khôi phục mặc định', '↩️ Reset to Default'],
    ['Workflow đang chạy', 'Running Workflows'],
    ['⬇️ Tải TunLink-Setup.exe (Chuẩn Windows)', '⬇️ Download TunLink-Setup.exe (Windows Installer)'],
    ['🔍 Tìm hội thoại, dự án...', '🔍 Search chats, projects...'],
    ['Tất cả', 'All'],
    ['⭐ Sao', '⭐ Starred'],
    ['📦 Lưu trữ', '📦 Archived'],
    ['Thu gọn', 'Show less'],
    ['📌 Ghim lên đầu', '📌 Pin to top'],
    ['📌 Bỏ ghim', '📌 Unpin'],
    ['⭐ Đánh dấu sao', '⭐ Star'],
    ['⭐ Bỏ dấu sao', '⭐ Unstar'],
    ['✏️ Đổi tên', '✏️ Rename'],
    ['✨ Tự đặt tiêu đề AI', '✨ Auto-title with AI'],
    ['📁 Chuyển sang dự án...', '📁 Move to project...'],
    ['📋 Sao chép hội thoại', '📋 Copy transcript'],
    ['⬇️ Xuất file Markdown', '⬇️ Export Markdown'],
    ['📤 Khôi phục', '📤 Unarchive'],
    ['🗑️ Xóa hội thoại', '🗑️ Delete conversation'],
    ['📁 Chuyển hội thoại sang dự án', '📁 Move conversation to project'],
    ['Chọn dự án đích để di chuyển hội thoại này:', 'Choose destination project for this conversation:'],
    ['🛠️ Tự cài đặt', '🛠️ Auto-Setup'],
    ['🛠️ Tự cài đặt TunLink (Local 24/24)', '🛠️ Auto-Setup TunLink (Local 24/24)'],
    ['🛠️ Tự động Cài đặt TunLink & Online 24/24 (Máy Local)', '🛠️ TunLink Auto-Setup & 24/24 Online (Local Machine)'],
    ['🔄 Quét lại', '🔄 Rescan'],
    ['⚡ Gợi ý cấu hình nhanh 1 chạm', '⚡ 1-Click Quick Setup Presets'],
    ['💡 Ý tưởng cấu hình của bạn *', '💡 Your setup idea *'],
    ['🧠 Phân tích & Xem kế hoạch', '🧠 Analyze & Preview Plan'],
    ['⚡ Phân tích & Cài đặt tự động ngay', '⚡ Analyze & Auto-Configure Now'],
    ['📋 Kế hoạch cấu hình chi tiết', '📋 Detailed Setup Plan'],
    ['✅ Áp dụng các bước đã chọn', '✅ Apply Selected Steps'],
    ['📁 Dự án', '📁 Projects'],
    ['AI: Tự động', 'AI: Auto'],
    ['Thu gọn ▲', 'Collapse ▲'],
    ['💬 Về Chat AI', '💬 Back to AI Chat'],
    ['Bảng Dự án & Hội thoại: Ẩn', 'Projects & Chats Panel: Hidden'],
    ['Cột Module phải: Đã thu gọn', 'Right Module Column: Collapsed'],
    ['＋ Thêm Module', '＋ Add Module']
  ]);

  // Pattern-based translations for dynamic / parameterized strings
  const PATTERNS = [
    [/^Cho phép nhờ Liên minh hỗ trợ dự án "(.+)" \(theo mặc định\)$/, 'Allow Alliance help for project "$1" (default)'],
    [/^Cho phép nhờ Liên minh hỗ trợ dự án "(.+)" \(tùy chỉnh riêng\)$/, 'Allow Alliance help for project "$1" (custom)'],
    [/^Cho phép nhờ Liên minh hỗ trợ dự án "(.+)"$/, 'Allow Alliance help for project "$1"'],
    [/^Nhờ Liên minh hỗ trợ đoạn chat này \(theo mặc định\)$/, 'Request Alliance help for this chat (default)'],
    [/^Nhờ Liên minh hỗ trợ đoạn chat này \(tùy chỉnh riêng\)$/, 'Request Alliance help for this chat (custom)'],
    [/^👥 Nhóm chỉ định: (.+) \(0 Token • (\d+) online\)$/, '👥 Designated Group: $1 (0 Tokens • $2 online)'],
    [/^👥 Nhóm: (.+) \(0 Token • (\d+) online\)$/, '👥 Group: $1 (0 Tokens • $2 online)'],
    [/^👥 Nhóm Bạn Riêng: (.+) \(0 Token • (\d+) online\)$/, '👥 Private Group: $1 (0 Tokens • $2 online)'],
    [/^🌐 Nhóm Bạn ưu tiên \+ Liên minh Toàn cầu \((\d+) online\)$/, '🌐 Friend Groups First + Global Alliance ($1 online)'],
    [/^⛓️ Liên minh Toàn cầu \(Blockchain Token • (\d+) online\)$/, '⛓️ Global Alliance (Blockchain Tokens • $1 online)'],
    [/^⚡ Gửi vào Nhóm "(.+)" \(0 TLT\)$/, '⚡ Dispatch to Group "$1" (0 TLT)'],
    [/^📤 Mình nhờ: (\d+) việc \(~([^)]+) tok\)$/, '📤 Requested: $1 jobs (~$2 tok)'],
    [/^📥 Mình giúp: (\d+) việc \(~([^)]+) tok\)$/, '📥 Helped: $1 jobs (~$2 tok)'],
    [/^📜 Nhật ký chi tiết Nhận \/ Gửi \((\d+) lượt gần nhất — 0 Token\)$/, '📜 Detailed Send / Receive Log ($1 recent — 0 Tokens)'],
    [/^👥 (\d+) Nhóm đang tham gia$/, '👥 $1 Active Groups'],
    [/^🖥️ (\d+) Bạn bè Online$/, '🖥️ $1 Friends Online'],
    [/^🌍 (\d+) Peer sẵn sàng$/, '🌍 $1 Peers Ready'],
    [/^💳 Khả dụng: (.+) TLT$/, '💳 Available: $1 TLT'],
    [/^Auto-Update: Bật$/, 'Auto-Update: ON'],
    [/^Auto-Update: Tắt$/, 'Auto-Update: OFF'],
    [/^(\d+) máy tính(?: và (\d+) điện thoại Android)? trực tuyến • (\d+) mô hình AI sẵn sàng$/, (_, pc, andr, ai) => `${pc} PC${pc === '1' ? '' : 's'}${andr ? ` & ${andr} Android` : ''} online • ${ai} AI models ready`],
    [/^📏 Ngữ cảnh: (.+)$/, '📏 Context: $1'],
    [/^📅 Daily: (\d+) bật$/, '📅 Daily: $1 active'],
    [/^(\d+) tác vụ$/, '$1 jobs'],
    [/^🛡️ Ẩn (\d+) bí mật$/, '🛡️ Redacted $1 secrets'],
    [/^📤 Gửi nhờ$/, '📤 Sent'],
    [/^📥 Nhận giúp$/, '📥 Helped'],
    [/^Chưa có tác vụ Liên minh nào\.?$/, 'No Alliance jobs yet.'],
    [/^Chưa có mạng lưới nhóm bạn riêng nào\..*$/, 'No private friend groups yet. Create a new group or paste an invite code to connect with friends!'],
    [/^Hiển thị thêm \((\d+)\)$/, 'Show more ($1)']
  ];

  const origTextMap = new WeakMap();
  const origAttrMap = new WeakMap();
  const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'];
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'NOSCRIPT', 'SVG']);

  function detectInitialLang() {
    try {
      const urlParam = new URLSearchParams(window.location.search).get('lang');
      if (urlParam === 'en' || urlParam === 'vi') {
        localStorage.setItem(STORAGE_KEY, urlParam);
        return urlParam;
      }
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'vi') return saved;
    } catch {}
    const nav = String(navigator.language || '').toLowerCase();
    return nav.startsWith('vi') ? 'vi' : 'vi'; // Default VI, 1-click toggle to EN
  }

  let currentLang = detectInitialLang();
  let isApplying = false;
  let observer = null;
  let pendingRaf = null;

  function translateString(raw) {
    if (currentLang === 'vi' || typeof raw !== 'string') return raw;
    const trimmed = raw.trim();
    if (!trimmed) return raw;

    let translated = EXACT_MAP.get(trimmed);
    if (!translated) {
      for (const [re, repl] of PATTERNS) {
        if (re.test(trimmed)) {
          translated = typeof repl === 'function' ? trimmed.replace(re, repl) : trimmed.replace(re, repl);
          break;
        }
      }
    }
    if (!translated || translated === trimmed) return raw;

    // Preserve leading/trailing whitespace
    const lead = raw.match(/^\s*/)?.[0] || '';
    const trail = raw.match(/\s*$/)?.[0] || '';
    return `${lead}${translated}${trail}`;
  }

  function shouldSkipElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hasAttribute('data-no-i18n')) return true;
    if (el.classList && (el.classList.contains('msg-body') || el.classList.contains('ally-mono') || el.classList.contains('term-output'))) {
      return true;
    }
    return false;
  }

  function applyToNode(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      const parent = root.parentElement;
      if (!parent || shouldSkipElement(parent)) return;
      const cur = root.nodeValue || '';
      if (!origTextMap.has(root)) {
        if (!cur.trim()) return;
        origTextMap.set(root, cur);
      } else if (currentLang === 'en') {
        // If dynamic JS replaced the Vietnamese text, capture the new Vietnamese source!
        const prevOrig = origTextMap.get(root);
        const prevTrans = translateString(prevOrig);
        if (cur !== prevTrans && cur !== prevOrig) {
          origTextMap.set(root, cur);
        }
      }
      const orig = origTextMap.get(root);
      const next = currentLang === 'en' ? translateString(orig) : orig;
      if (next !== cur) root.nodeValue = next;
      return;
    }

    if (root.nodeType !== 1 && root.nodeType !== 9) return;
    if (root.nodeType === 1) {
      if (shouldSkipElement(root)) return;
      for (const attr of TRANSLATABLE_ATTRS) {
        if (!root.hasAttribute(attr)) continue;
        let rec = origAttrMap.get(root);
        if (!rec) {
          rec = {};
          origAttrMap.set(root, rec);
        }
        const curVal = root.getAttribute(attr) || '';
        if (rec[attr] === undefined) {
          rec[attr] = curVal;
        } else if (currentLang === 'en') {
          const prevTrans = translateString(rec[attr]);
          if (curVal !== prevTrans && curVal !== rec[attr]) {
            rec[attr] = curVal;
          }
        }
        const nextVal = currentLang === 'en' ? translateString(rec[attr]) : rec[attr];
        if (nextVal !== curVal) root.setAttribute(attr, nextVal);
      }
    }

    const children = root.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) {
      applyToNode(children[i]);
    }
  }

  function syncSwitcherButtons() {
    document.querySelectorAll('[data-lang-toggle]').forEach((btn) => {
      btn.textContent = currentLang === 'en' ? '🌐 EN → VI' : '🌐 VI → EN';
      btn.title = currentLang === 'en' ? 'Switch to Vietnamese (Tiếng Việt)' : 'Switch to English (Tiếng Anh)';
    });
    document.querySelectorAll('[data-lang-select]').forEach((sel) => {
      if (sel.value !== currentLang) sel.value = currentLang;
    });
  }

  function applyAll() {
    if (isApplying) return;
    isApplying = true;
    try {
      document.documentElement.lang = currentLang;
      if (document.title) {
        if (!document.documentElement.dataset.origTitle) {
          document.documentElement.dataset.origTitle = document.title;
        }
        const origTitle = document.documentElement.dataset.origTitle;
        document.title = currentLang === 'en' ? translateString(origTitle) : origTitle;
      }
      if (document.body) {
        applyToNode(document.body);
      }
      syncSwitcherButtons();
    } finally {
      isApplying = false;
    }
  }

  function scheduleApply() {
    if (pendingRaf || currentLang !== 'en') return;
    pendingRaf = window.requestAnimationFrame(() => {
      pendingRaf = null;
      applyAll();
    });
  }

  function startObserver() {
    if (observer || !document.body || typeof MutationObserver === 'undefined') return;
    observer = new MutationObserver(() => {
      if (!isApplying && currentLang === 'en') {
        scheduleApply();
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  function setLang(lang) {
    const next = lang === 'en' ? 'en' : 'vi';
    currentLang = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {}
    applyAll();
    try {
      window.dispatchEvent(new CustomEvent('tunlink:langchange', { detail: { lang: next } }));
    } catch {}
    return next;
  }

  function toggleLang() {
    return setLang(currentLang === 'en' ? 'vi' : 'en');
  }

  function t(viText, enText) {
    if (currentLang === 'en') {
      return enText != null ? String(enText) : translateString(String(viText || ''));
    }
    return String(viText || '');
  }

  function bindUi() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-lang-toggle]');
      if (!btn) return;
      toggleLang();
    });
    document.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-lang-select]');
      if (!sel) return;
      setLang(sel.value);
    });
  }

  window.TunLinkI18n = {
    getLang: () => currentLang,
    setLang,
    toggleLang,
    t,
    translateString,
    applyAll
  };

  function boot() {
    bindUi();
    startObserver();
    applyAll();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
