import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const AUTO_GUIDE_START_MARKER = '<!-- TUNLINK_AUTO_GUIDE_START -->';
export const AUTO_GUIDE_END_MARKER = '<!-- TUNLINK_AUTO_GUIDE_END -->';

const DEFAULT_VERSION = '5.18.47';

/**
 * Thư viện Hướng dẫn Nhanh chuẩn hóa theo phiên bản TunLink.
 * Nguồn chân lý dùng chung cho:
 *  1) Chấm tròn `!` hướng dẫn trực tiếp cạnh từng nút/mục trên giao diện Web & Mobile.
 *  2) Tài liệu `docs/USER_GUIDE.md` tự động đồng bộ mỗi khi phần mềm lên phiên bản mới.
 *  3) Ngữ cảnh cho Chat AI (Local AI, API ngoài, CLI Online) giải đáp chính xác cho người dùng.
 */
export const GUIDE_LIBRARY = [
  // ================= 1. TÀI KHOẢN, API & CẤP TOKEN =================
  {
    key: 'extapi-gateway',
    tab: 'tab-aipool',
    subview: 'gateway',
    category: 'Tài khoản & Cấp Token',
    selector: '#ext-api-gateway-section .card-head h2',
    placement: 'append',
    title: 'Cấp mã API Token ra ngoài (/v1)',
    version: '5.18.46',
    summary: 'Tạo API Key chuẩn OpenAI (/v1) cho từng máy hoặc cả cụm Swarm để gắn vào Cursor, Cline, Cherry Studio, Hermes, OpenWebUI hoặc script Python/JS.',
    steps: [
      'Bước 1: Mở menu "🎫 Cấp mã API Token (/v1)" (hoặc tab "🔑 Kho API & Xoay vòng AI" → chọn "🌐 Cấp API Ra Ngoài").',
      'Bước 2: Chọn phạm vi cấp key: Toàn Swarm (tự xoay vòng nhiều máy) hoặc từng máy cụ thể (ví dụ máy GPU 3080).',
      'Bước 3: Bấm nút "+ Tạo API Key mới", đặt tên gợi nhớ (vd: Cursor Work) rồi copy Base URL dạng .../v1 cùng Token vừa tạo.',
      'Bước 4: Dán Base URL + API Token vào phần mềm ngoài; có thể bật/tắt Gateway hoặc thu hồi từng Token bất cứ lúc nào.'
    ],
    tips: [
      'Trong môi trường Cloudflare Tunnel, chọn Base URL Domain public để gọi từ xa ngoài mạng LAN.',
      'Có sẵn nút chép cấu hình mẫu cho NOD AI Desktop và Hermes Agent.'
    ],
    keywords: ['cap api', 'api token', 'gateway', '/v1', 'openai', 'cursor', 'cline', 'cherry studio', 'hermes', 'tao key'],
    guideHeading: 'Cấp mã API Token ra ngoài (/v1)'
  },
  {
    key: 'aipool-api-keys',
    tab: 'tab-aipool',
    subview: 'pool',
    category: 'Tài khoản & Cấp Token',
    selector: '#aipool-in-providers-card .card-head h2',
    placement: 'append',
    title: 'Kho API Key & Token Ngoài (AES-256-GCM)',
    version: '5.18.46',
    summary: 'Lưu API Key hoặc Access Token của OpenAI, Claude, Gemini, xAI Grok, Kimi, DeepSeek, Groq, OpenRouter... đã mã hóa AES-256 cục bộ để mọi máy trong cụm dùng chung.',
    steps: [
      'Bước 1: Chọn đúng Kênh API / Token (Gemini, OpenAI, Claude, Grok, Kimi, DeepSeek, Groq, OpenRouter hoặc Custom /v1).',
      'Bước 2: Nhập Tên gợi nhớ, kiểm tra Model mặc định và Base URL (hệ thống tự điền sẵn theo kênh đã chọn).',
      'Bước 3: Dán API Key hoặc Access Token vào ô mật khẩu (dữ liệu được mã hóa AES-256-GCM trên ổ đĩa, không bao giờ đẩy lên GitHub).',
      'Bước 4: Chọn Độ ưu tiên (1 = ưu tiên cao nhất) và tích "Chia sẻ cho các máy khác" rồi bấm "➕ Lưu API vào kho mã hóa".'
    ],
    tips: [
      'Khi Local AI quá tải hoặc người dùng chọn model online, hệ thống tự động gọi sang Kho API này theo thứ tự ưu tiên.',
      'Có thể gán riêng từng Token cho 1 máy Worker hoặc để dùng chung xoay vòng cả cụm.'
    ],
    keywords: ['api key', 'kho api', 'ai pool', 'gemini', 'openai', 'claude', 'grok', 'kimi', 'deepseek', 'groq', 'openrouter', 'aes-256'],
    guideHeading: 'Kho API Key & Token Ngoài (AES-256-GCM)'
  },
  {
    key: 'aipool-bulk-tokens',
    tab: 'tab-aipool',
    subview: 'pool',
    category: 'Tài khoản & Cấp Token',
    selector: '#btn-ap-multi-toggle',
    placement: 'after',
    title: 'Nhập nhiều API Token cùng lúc (Xoay vòng Quota)',
    version: '5.18.46',
    summary: 'Cho phép dán danh sách nhiều API Token mỗi dòng một mã để TunLink tự xoay vòng sang Token tiếp theo ngay khi 1 Token chạm giới hạn 429/hết quota.',
    steps: [
      'Bước 1: Chọn sẵn Kênh API, Base URL, Model và Độ ưu tiên ở biểu mẫu phía trên.',
      'Bước 2: Bấm nút "➕ Nhập nhiều API Token cùng lúc" để mở khung dán hàng loạt.',
      'Bước 3: Dán mỗi Token một dòng (tùy chọn đặt tên theo mẫu: TenNhan | token-cua-ban) rồi bấm "📥 Lưu hàng loạt Token".'
    ],
    tips: [
      'Rất hữu ích khi dùng nhiều key miễn phí của Gemini, Groq hoặc Kimi để không bị ngắt quãng giữa chừng.'
    ],
    keywords: ['nhap nhieu token', 'bulk token', 'hang loat', 'xoay vong', 'quota', '429'],
    guideHeading: 'Nhập nhiều API Token cùng lúc (Xoay vòng Quota)'
  },
  {
    key: 'aipool-webai',
    tab: 'tab-aipool',
    subview: 'pool',
    category: 'Tài khoản & Cấp Token',
    selector: '#aipool-webai-card .card-head h2',
    placement: 'append',
    title: 'Kênh AI Bản Web & Bridge API',
    version: '5.18.46',
    summary: 'Kết nối Gemini Web, Google AI Studio, ChatGPT Web, Claude Web, DeepSeek Web để mở nhanh kèm chép prompt hoặc tự động hóa qua Bridge /v1.',
    steps: [
      'Bước 1: Bấm các nút preset nhanh như "✨ + Gemini Web", "💬 + ChatGPT Web" để điền sẵn thông tin.',
      'Bước 2: Nếu bạn có chạy Bridge API chuẩn OpenAI cục bộ (vd cổng 8080/v1), điền vào ô Bridge API URL để Chat AI gọi tự động.',
      'Bước 3: Nếu để trống Bridge URL, TunLink vẫn hiển thị trạng thái trên Topology và cho phép mở nhanh kèm tự chép prompt.'
    ],
    tips: [
      'Nhớ bật mục "Cho phép xoay vòng & mở nhanh AI Bản Web" trong phần Chiến lược xoay vòng.'
    ],
    keywords: ['ban web', 'web ai', 'gemini web', 'chatgpt web', 'claude web', 'ai studio', 'bridge'],
    guideHeading: 'Kênh AI Bản Web & Bridge API'
  },
  {
    key: 'aipool-rotation',
    tab: 'tab-aipool',
    subview: 'accounts',
    category: 'Tài khoản & Cấp Token',
    selector: '#aipool-cli-card .card-head h2',
    placement: 'append',
    title: 'Xoay vòng AI CLI, Anti-Ban & Thứ tự ưu tiên',
    version: '5.18.46',
    summary: 'Cấu hình cách TunLink tự phân bổ và xoay vòng giữa Gemini CLI, Claude Code, Codex, Antigravity (agy) và OpenCode kèm chế độ Anti-Ban.',
    steps: [
      'Bước 1: Chọn Chiến lược xoay vòng: Round-Robin (đều), Least-Used (ít dùng nhất), hoặc Failover theo độ ưu tiên.',
      'Bước 2: Kéo thả các thẻ TAG CLI từ phải qua trái — phần mềm nằm bên phải nhất là ưu tiên #1.',
      'Bước 3: Giữ bật "🛡️ Chế độ Anti-Ban" nếu muốn xoay chéo giữa các hãng khác nhau thay vì đổi liên tục nhiều tài khoản cùng 1 hãng.',
      'Bước 4: Bấm "💾 Lưu cấu hình xoay vòng" để áp dụng ngay cho Chat & Workflow.'
    ],
    tips: [
      'Bật "⚡ Tự đẩy tác vụ nặng sang External API / CLI" giúp Chat tự nâng cấp lên model Online khi Local AI trả lời kém hoặc bị nghẽn.'
    ],
    keywords: ['xoay vong', 'cli', 'rotation', 'anti-ban', 'round-robin', 'failover', 'gemini cli', 'claude', 'codex', 'agy', 'opencode'],
    guideHeading: 'Xoay vòng AI CLI, Anti-Ban & Thứ tự ưu tiên'
  },
  {
    key: 'aipool-gmail-otp',
    tab: 'tab-aipool',
    subview: 'accounts',
    category: 'Tài khoản & Cấp Token',
    selector: '[data-help-key="aipool-gmail-otp"], #ap-acc-app-pass',
    placement: 'append',
    title: 'Thêm Tài khoản Gmail, Mật khẩu & App Password tự đọc OTP',
    version: '5.18.46',
    summary: 'Lưu sẵn Email, Mật khẩu và Gmail App Password (16 ký tự) đã mã hóa AES-256-GCM để các máy tự động đăng nhập và AI/TunLink tự đọc Email lấy mã OTP khi đăng nhập.',
    steps: [
      'Bước 1: Vào menu "👤 Tài khoản Gmail, CLI & OTP" → chọn phần mềm áp dụng (hoặc "🌐 Dùng chung Gmail cho nhiều CLI").',
      'Bước 2: Nhập Email Gmail và Mật khẩu tài khoản (tùy chọn thêm mã 2FA/Backup code).',
      'Bước 3: Để AI đọc được mã OTP tự động qua IMAP: bật Xác minh 2 bước trong Google Account → mục App Passwords → tạo mật khẩu ứng dụng 16 ký tự (dạng abcd efgh ijkl mnop) và dán vào ô "📩 Gmail App Password 16 ký tự".',
      'Bước 4: Tích "📩 Cho phép AI & TunLink tự đọc Email lấy OTP", bấm "➕ Thêm tài khoản AI / Gmail", sau đó có thể bấm nút "📩 Đọc OTP" ngay trên thẻ tài khoản để kiểm tra.'
    ],
    tips: [
      'Hỗ trợ cả 2 phương thức: Gmail App Password qua TLS IMAP (:993) và Gmail OAuth2 Access Token.',
      'Khi dùng cho Gemini CLI hoặc công cụ Google, ưu tiên không nhập mật khẩu bừa bãi lên log — TunLink tự che toàn bộ mã bí mật khỏi AI log.'
    ],
    keywords: ['gmail', 'otp', 'app password', 'imap', 'tai khoan', 'account', 'mat khau', 'doc otp', 'xac minh email'],
    guideHeading: 'Thêm Tài khoản Gmail, Mật khẩu & App Password tự đọc OTP'
  },
  {
    key: 'aipool-sync-devices',
    tab: 'tab-aipool',
    subview: 'accounts',
    category: 'Tài khoản & Cấp Token',
    selector: '#btn-ap-sync-accounts-devices',
    placement: 'after',
    title: 'Đồng bộ Tài khoản Đa máy & Xác minh từ Điện thoại',
    version: '5.18.46',
    summary: 'Đồng bộ kho tài khoản đã mã hóa AES-256-GCM tới Laptop, PC, máy phụ và dùng ngay điện thoại đang mở TunLink để bấm xác minh đăng nhập giúp Local AI / CLI.',
    steps: [
      'Bước 1: Trên bảng Tài khoản, bấm "📲 Đồng bộ đa máy" để đẩy các tài khoản được phép tới những máy tin cậy đang online trong Swarm.',
      'Bước 2: Khi một CLI hoặc công cụ trên PC/Server cần đăng nhập trình duyệt hoặc xác nhận thiết bị, thẻ "🔐 Yêu cầu xác minh" sẽ tự hiện trên đầu màn hình điện thoại & Web (`#auth-assist-banner`).',
      'Bước 3: Trên điện thoại, bạn xem mã/link hoặc lấy nhanh OTP tự động rồi bấm "✅ Đã xác minh trên ĐT" (hoặc gửi mã OTP vừa đọc về máy đích).'
    ],
    tips: [
      'Không cần tự đăng nhập lặp lại trên từng máy mới sau khi gia nhập Swarm.'
    ],
    keywords: ['dong bo da may', 'xac minh dien thoai', 'phone verification', 'auth assist', 'pc', 'laptop', 'dien thoai'],
    guideHeading: 'Đồng bộ Tài khoản Đa máy & Xác minh từ Điện thoại'
  },
  {
    key: 'aipool-worker',
    tab: 'tab-aipool',
    subview: 'workers',
    category: 'Tài khoản & Cấp Token',
    selector: '#aipool-worker-card .card-head h2',
    placement: 'append',
    title: 'Android Gemini Worker & Máy Worker CLI',
    version: '5.18.46',
    summary: 'Tận dụng điện thoại Android cài TunLink/Gemini hoặc máy phụ chạy CLI để làm Worker nhận tác vụ từ xa.',
    steps: [
      'Bước 1: Cài app/mở TunLink trên điện thoại Android và kết nối vào cùng Swarm.',
      'Bước 2: Trong mục Worker, bấm quét hoặc chọn máy đích để kiểm tra trạng thái sẵn sàng của Android Gemini Worker / CLI.',
      'Bước 3: Khi chạy Swarm đa máy hoặc failover, tác vụ phù hợp có thể phân bổ sang Worker này.'
    ],
    tips: [
      'Điện thoại vẫn có thể xử lý các câu hỏi văn bản nhẹ hoặc làm cổng xác minh tài khoản 2 bước.'
    ],
    keywords: ['android', 'gemini worker', 'worker', 'dien thoai'],
    guideHeading: 'Android Gemini Worker & Máy Worker CLI'
  },
  {
    key: 'ecosystem-bots',
    tab: 'tab-ecosystem',
    category: 'Tài khoản & Cấp Token',
    selector: '#tab-ecosystem .card-head h2',
    placement: 'append',
    title: 'App AI Ngoài & Token Bot Telegram / Discord',
    version: '5.18.46',
    summary: 'Liên kết 2 chiều với NOD AI, Unsloth, OpenClaw, Hermes và gắn Token Bot Telegram / Discord để điều khiển cả dàn máy qua chat điện thoại.',
    steps: [
      'Bước 1: Mở menu "🔌 App, Agent & Bot Chat" (`/ecosystem`).',
      'Bước 2: Phần trên hiển thị trạng thái các phần mềm AI trên máy; có thể bấm "🚀 Gửi lệnh ngay" tới từng Agent.',
      'Bước 3: Cuộn xuống mục Telegram / Discord Bot để dán Bot Token (lấy từ @BotFather trên Telegram hoặc Discord Developer Portal) rồi lưu.',
      'Bước 4: Bật cầu nối 2 chiều để nhắn tin thẳng từ Telegram/Discord điều khiển TunLink Swarm.'
    ],
    tips: [
      'Nếu không muốn thay đổi Token Bot cũ khi chỉnh các mục khác, cứ để trống ô Token trước khi bấm Lưu.'
    ],
    keywords: ['telegram', 'discord', 'bot token', 'botfather', 'ecosystem', 'hermes', 'openclaw', 'unsloth', 'nod'],
    guideHeading: 'App AI Ngoài & Token Bot Telegram / Discord'
  },
  {
    key: 'security-password-2fa',
    tab: 'tab-security',
    category: 'Tài khoản & Cấp Token',
    selector: '#sec-2fa-card .card-head h2',
    placement: 'append',
    title: 'Mật khẩu Web, Bảo mật 2FA & Thiết bị tin cậy',
    version: '5.18.46',
    summary: 'Đặt mật khẩu bảo vệ cổng Web TunLink, bật mã 6 số Google Authenticator (2FA) và quản lý các thiết bị đã ghi nhớ đăng nhập.',
    steps: [
      'Bước 1: Mở menu "⚙️ Cài đặt & Bảo mật" (`/security`).',
      'Bước 2: Tạo/đổi mật khẩu truy cập Website (từ 6 ký tự trở lên) để an toàn khi mở qua Internet/Cloudflare.',
      'Bước 3: Tại khung "🔐 Xác thực 2 bước (2FA)", bấm "🛡️ Bật xác thực 2 bước", quét mã QR bằng Google Authenticator/Authy rồi nhập 6 số để kích hoạt.',
      'Bước 4: Lưu 8 mã khôi phục dự phòng ở nơi an toàn để dùng nếu mất điện thoại.'
    ],
    tips: [
      '2FA hoạt động hoàn toàn offline theo chuẩn TOTP trên LAN mà không cần Internet.'
    ],
    keywords: ['2fa', 'mat khau', 'bao mat', 'authenticator', 'qr', 'thiet bi tin cay', 'recovery code'],
    guideHeading: 'Mật khẩu Web, Bảo mật 2FA & Thiết bị tin cậy'
  },
  {
    key: 'security-invite-token',
    tab: 'tab-security',
    category: 'Tài khoản & Cấp Token',
    selector: '#btn-sec-copy-invite-token',
    placement: 'after',
    title: 'Mã mời gia nhập Swarm (Invite Token)',
    version: '5.18.46',
    summary: 'Tạo mã mời 1 lần hoặc nhiều lần kèm link/QR để máy tính khác hoặc điện thoại tham gia trực tiếp vào Swarm hiện tại.',
    steps: [
      'Bước 1: Trong tab "⚙️ Cài đặt & Bảo mật" → khung "🤝 Mã mời gia nhập Swarm".',
      'Bước 2: Chọn số lượt dùng và thời hạn rồi bấm tạo mã mời.',
      'Bước 3: Copy Mã mời hoặc mở Link/QR trên máy muốn gia nhập để tự động ghép đôi vào Swarm.'
    ],
    tips: [
      'Nên dùng mã mời giới hạn 1 lượt nếu gửi qua kênh chat hoặc thiết bị tạm thời.'
    ],
    keywords: ['ma moi', 'invite token', 'join swarm', 'ghep doi', 'qr'],
    guideHeading: 'Mã mời gia nhập Swarm (Invite Token)'
  },
  {
    key: 'security-cloudflare',
    tab: 'tab-control',
    category: 'Tài khoản & Cấp Token',
    selector: '[data-help-key="security-cloudflare"], #input-cf-token',
    placement: 'after',
    title: 'Cấp Cloudflare Tunnel Token & Domain cố định',
    version: '5.18.46',
    summary: 'Gắn Cloudflare Tunnel Token để đưa toàn bộ Swarm TunLink (/1, /2, /3...) ra Internet qua tên miền riêng HTTPS bảo mật mà không cần mở port router.',
    steps: [
      'Bước 1: Trên bảng "🌐 Domain & Cloudflare" (cột Module phải hoặc trong Cài đặt), bấm "🔑 Lấy Token ↗" để mở Cloudflare Zero Trust → Tunnels.',
      'Bước 2: Tạo Tunnel trỏ Public Hostname (vd: tunlink.yourdomain.com) về http://127.0.0.1:48788 và copy Tunnel Token.',
      'Bước 3: Dán Domain và Cloudflare Tunnel Token vào TunLink rồi bấm "💾 Lưu Domain" (hoặc dùng "🚀 Quick Tunnel" miễn phí để lấy link tạm ngay).'
    ],
    tips: [
      'Trước khi mở Cloudflare ra Internet, nhớ đặt mật khẩu truy cập Web và khuyến nghị bật 2FA.'
    ],
    keywords: ['cloudflare', 'tunnel token', 'domain', 'quick tunnel', 'internet', 'https', 'mo port'],
    guideHeading: 'Cấp Cloudflare Tunnel Token & Domain cố định'
  },

  // ================= 2. TRANG CHỦ, TOPOLOGY & LOCAL AI =================
  {
    key: 'topo-live-map',
    tab: 'tab-control',
    category: 'Trang chủ, Topology & Local AI',
    selector: '#home-topology-card .topo-title-row h2',
    placement: 'append',
    title: 'Bản đồ Luồng Điện Hệ thống (Live Topology)',
    version: '5.18.46',
    summary: 'Hiển thị trực tiếp từng máy trong Swarm, GPU/VRAM, Local AI (Ollama/Strata), CLI, API dùng chung và Bản Web cùng trạng thái chạy thật.',
    steps: [
      'Bước 1: Di chuột (Hover) lên bất kỳ node AI/API/CLI nào trên bản đồ để xem ngay Quota còn lại, Model đang chạy và mức độ khớp tiêu chí người dùng.',
      'Bước 2: Bấm (Click) vào node đang chạy để xem thông tin tác vụ hiện tại, mở nhanh Remote/API/Chat hoặc bấm "🛑 Dừng & Dọn RAM".',
      'Bước 3: Bấm đúp vào thẻ máy chính để mở ngay bảng Điều khiển & Remote của máy đó.'
    ],
    tips: [
      'Có thể kéo viền dưới bản đồ để mở rộng chiều cao hoặc đổi chủ đề Điện giật / StarCraft / Warhammer 40K.'
    ],
    keywords: ['topology', 'luong dien', 'hover', 'quota', 'inspector', 'trang chu', 'ban do'],
    guideHeading: 'Bản đồ Luồng Điện Hệ thống (Live Topology)'
  },
  {
    key: 'topo-probe-channels',
    tab: 'tab-control',
    category: 'Trang chủ, Topology & Local AI',
    selector: '#btn-topo-probe-channels',
    placement: 'after',
    title: 'Kiểm tra tín hiệu toàn bộ Kênh AI (Probe)',
    version: '5.18.46',
    summary: 'Quét sức khỏe toàn bộ Local AI, External API, CLI (Gemini, Claude, Codex, OpenCode, agy) và Bản Web; kênh nào mất tín hiệu sẽ báo lỗi + hướng dẫn sửa ngay ở dải cảnh báo.',
    steps: [
      'Bước 1: Bấm nút "📡 Kiểm tra kênh" ở góc trên bên phải Live Topology.',
      'Bước 2: Đợi hệ thống kiểm tra song song các kênh trong vài giây.',
      'Bước 3: Xem dải thông báo bên dưới tiêu đề Topology — nếu kênh nào thiếu key, hết quota hoặc chưa đăng nhập, bấm trực tiếp nút sửa nhanh kèm theo.'
    ],
    tips: [
      'Nên bấm Kiểm tra kênh sau khi thêm API Token hoặc tài khoản Gmail/CLI mới.'
    ],
    keywords: ['kiem tra kenh', 'probe', 'tin hieu', 'loi kenh', 'topology', 'failover'],
    guideHeading: 'Kiểm tra tín hiệu toàn bộ Kênh AI (Probe)'
  },
  {
    key: 'local-ai-strata-switch',
    tab: 'tab-control',
    category: 'Trang chủ, Topology & Local AI',
    selector: '#home-detail-engine-bar .engine-switch-lbl, [data-help-key="local-ai-strata-switch"]',
    placement: 'append',
    title: 'Đổi Động cơ Local AI (Strata :11435 ↔ Ollama :11434)',
    version: '5.18.46',
    summary: 'Chọn duy nhất 1 động cơ Local AI chạy trên máy tại một thời điểm (Strata hoặc Ollama) để tránh ăn gấp đôi RAM và VRAM.',
    steps: [
      'Bước 1: Chọn máy trên Trang chủ (ví dụ máy GPU 3080) để mở khung Điều khiển & Remote.',
      'Bước 2: Tại thanh "⚙️ Động cơ Local AI", bấm "⚡ Strata (:11435)", "🦙 Ollama (:11434)" hoặc "⇄ Đảo Strata ↔ Ollama".',
      'Bước 3: TunLink sẽ tự dừng động cơ cũ, giải phóng VRAM rồi mới khởi động động cơ được chọn.'
    ],
    tips: [
      'Nếu máy chưa cài Strata AI, bấm nút "⚡ Cài Strata AI (:11435)" để cài tự động 1-Click.'
    ],
    keywords: ['strata', 'ollama', '11435', '11434', 'dong co local ai', 'vram', 'ram', 'doi dong co'],
    guideHeading: 'Đổi Động cơ Local AI (Strata :11435 ↔ Ollama :11434)'
  },
  {
    key: 'strata-idle-sleep',
    tab: 'tab-control',
    category: 'Trang chủ, Topology & Local AI',
    selector: '#btn-detail-strata-auto-sleep, [data-help-key="strata-idle-sleep"]',
    placement: 'after',
    title: 'Tự dừng Strata & Dọn RAM sau 10 phút rảnh',
    version: '5.18.46',
    summary: 'Chế độ tùy chọn giúp giải phóng toàn bộ RAM/VRAM khi Strata không có tác vụ trong 10 phút; nếu giữ tắt thì Strata chạy liên tục 24/24.',
    steps: [
      'Bước 1: Sau khi bật Strata AI trên máy, nút "😴 Tự dọn RAM (24/24)" sẽ xuất hiện ngay cạnh thanh chọn động cơ.',
      'Bước 2: Bấm nút để bật chế độ tự dừng sau 10 phút rảnh (nếu bạn cần máy nhẹ RAM/VRAM khi không chat).',
      'Bước 3: Bấm lần nữa để quay về chế độ chạy 24/24 không tắt.'
    ],
    tips: [
      'Mặc định khi bật Strata là chạy 24/24 để phản hồi tức thì; chỉ bật Tự dọn RAM khi máy dùng chung cho game/đồ họa.'
    ],
    keywords: ['tu dung', 'auto sleep', 'don ram', 'strata', '10 phut', '24/24'],
    guideHeading: 'Tự dừng Strata & Dọn RAM sau 10 phút rảnh'
  },
  {
    key: 'machine-emergency-stop',
    tab: 'tab-control',
    category: 'Trang chủ, Topology & Local AI',
    selector: '[data-help-key="machine-emergency-stop"], #btn-topo-emergency-stop',
    placement: 'after',
    title: 'Dừng tác vụ khẩn cấp & Dọn RAM/VRAM',
    version: '5.18.46',
    summary: 'Ngắt ngay tác vụ AI đang kẹt hoặc nặng máy và dọn sạch model đang chiếm RAM/VRAM trên máy được chọn.',
    steps: [
      'Bước 1: Bấm vào node Local AI / Strata đang chạy trên bản đồ Topology (hoặc bấm trong bảng điều khiển máy).',
      'Bước 2: Xem thông tin tác vụ đang chạy trong khung Inspector.',
      'Bước 3: Bấm "🛑 Dừng & Dọn RAM" nếu cần dừng khẩn cấp ngay lập tức.'
    ],
    tips: [
      'Khi dừng khẩn cấp Strata hoặc Ollama, nếu muốn dùng lại sau đó chỉ cần bấm Bật lại hoặc gửi tin nhắn mới.'
    ],
    keywords: ['dung khan cap', 'emergency stop', 'clean ram', 'don ram', 'vram', 'qua tai'],
    guideHeading: 'Dừng tác vụ khẩn cấp & Dọn RAM/VRAM'
  },
  {
    key: 'ai-swarm-tab',
    tab: 'tab-ai',
    category: 'Trang chủ, Topology & Local AI',
    selector: '#tab-ai .card-head h2',
    placement: 'append',
    title: 'AI Swarm & Điều phối Đa máy',
    version: '5.18.46',
    summary: 'Theo dõi ma trận hoạt động AI trực tiếp, chọn Model mặc định cho từng máy và giao việc cho AI Swarm tự chia nhiều máy xử lý song song.',
    steps: [
      'Bước 1: Mở tab "🧠 AI Swarm & Model" (`/ai`).',
      'Bước 2: Kiểm tra danh sách Model của từng máy và nạp/gỡ model nếu cần.',
      'Bước 3: Dùng khung Orchestrator để giao tác vụ cho máy mạnh nhất hoặc chia nhỏ bước xử lý.'
    ],
    tips: [
      'Kết hợp với trang `/chat` toàn màn hình để làm việc trực tiếp trên thư mục dự án.'
    ],
    keywords: ['ai swarm', 'orchestrator', 'model', 'da may', 'dieu phoi'],
    guideHeading: 'AI Swarm & Điều phối Đa máy'
  },
  {
    key: 'model-lab',
    tab: 'tab-model-lab',
    category: 'Trang chủ, Topology & Local AI',
    selector: '#tab-model-lab .card-head h2',
    placement: 'append',
    title: 'Test Local AI Model & Chấm điểm Tốc độ',
    version: '5.18.46',
    summary: 'Chạy benchmark tốc độ (token/s) và chất lượng câu trả lời giữa các máy, khóa Top 3 Model tốt nhất và gửi Model qua mạng LAN.',
    steps: [
      'Bước 1: Mở menu "🧪 Test Local AI Model" (`/models`).',
      'Bước 2: Chọn bài test chuẩn hoặc nhập prompt kiểm tra thực tế cho dự án của bạn.',
      'Bước 3: Chạy so sánh và xem bảng xếp hạng để biết máy nào chạy model nào nhanh và ổn định nhất.'
    ],
    tips: [
      'Có thể dùng tính năng "Auto LAN Delivery" để đẩy file model giữa các máy cùng mạng nội bộ không cần tải lại từ Internet.'
    ],
    keywords: ['test model', 'model lab', 'benchmark', 'so sanh', 'token/s', 'lan delivery'],
    guideHeading: 'Test Local AI Model & Chấm điểm Tốc độ'
  },

  // ================= 3. CHAT AI & PROJECT STUDIO =================
  {
    key: 'chat-project-studio',
    tab: 'chat',
    category: 'Chat AI & Project Studio',
    selector: '#btn-open-project-modal',
    placement: 'after',
    title: 'Tạo Dự án trên Chat AI (Easy + Advanced Studio)',
    version: '5.18.46',
    summary: 'Gắn thư mục mã nguồn (kể cả trên ổ rời hoặc NAS) thành Project riêng để AI luôn đọc đúng ngữ cảnh, file liên kết và quy tắc dự án.',
    steps: [
      'Bước 1: Trên trang `/chat`, bấm nút "➕ Dự án" ở cột Dự án & Hội thoại.',
      'Bước 2: Chọn máy chứa thư mục và đường dẫn thư mục gốc của dự án rồi lưu.',
      'Bước 3: Mở nút Project Studio ngay cả trong Easy Mode để xem bảng Ma trận cấu trúc dự án và thiết lập Skill/Rule.'
    ],
    tips: [
      'Mỗi dự án nên tách các cuộc hội thoại ngắn theo từng tính năng để AI giữ ngữ cảnh sạch và chính xác.'
    ],
    keywords: ['project', 'du an', 'chat ai', 'project studio', 'easy mode', 'thu muc'],
    guideHeading: 'Tạo Dự án trên Chat AI (Easy + Advanced Studio)'
  },
  {
    key: 'chat-skills-rules-harness',
    tab: 'chat',
    category: 'Chat AI & Project Studio',
    selector: '#btn-menu-skills-rules',
    placement: 'append',
    title: 'Skill, Rule, Harness & Lưu ý bắt buộc cho AI',
    version: '5.18.46',
    summary: 'Thiết lập bộ kỹ năng (Skill), quy chuẩn (Rule), bộ kiểm chứng chạy thử (Harness) và Lưu ý của người dùng để Local AI, API hay CLI đều làm việc chuẩn như nhau.',
    steps: [
      'Bước 1: Bấm nút "⚡ Skill & Rule cho Local AI" trong menu Chat (hoặc mở trong Project Studio).',
      'Bước 2: Chọn mẫu Skill/Rule hoặc viết thêm "Lưu ý từ người dùng" cho dự án đang chọn.',
      'Bước 3: Khai báo lệnh Harness (ví dụ lệnh test hoặc kiểm tra syntax) để AI tự kiểm tra lại trước khi chốt kết quả.'
    ],
    tips: [
      'Cấu hình này được tiêm tự động dù bạn dùng Local AI, API ngoài hay gọi qua CLI.'
    ],
    keywords: ['skill', 'rule', 'harness', 'luu y', 'user notes', 'local ai', 'chuan'],
    guideHeading: 'Skill, Rule, Harness & Lưu ý bắt buộc cho AI'
  },
  {
    key: 'chat-project-matrix',
    tab: 'chat',
    category: 'Chat AI & Project Studio',
    selector: '#btn-toggle-matrix',
    placement: 'append',
    title: 'Ma trận Cấu trúc Dự án & Ma trận AI',
    version: '5.18.46',
    summary: 'Quét bảng ma trận liên kết giữa các file trong dự án (file nào import/link với file nào) và theo dõi luồng AI xử lý theo thời gian thực.',
    steps: [
      'Bước 1: Bấm "🗺️ Ma trận hoạt động AI" hoặc thẻ Ma trận dự án trong Project Studio.',
      'Bước 2: Chọn quét lại thư mục dự án để cập nhật sơ đồ phụ thuộc giữa các file.',
      'Bước 3: AI dựa vào ma trận này để sửa đúng các file liên quan, tránh sót module.'
    ],
    tips: [
      'Rất hữu ích trước khi giao Local AI chỉnh sửa tính năng liên kết nhiều file.'
    ],
    keywords: ['ma tran', 'matrix', 'dependency', 'cau truc du an', 'link file'],
    guideHeading: 'Ma trận Cấu trúc Dự án & Ma trận AI'
  },
  {
    key: 'chat-local-autoconfig',
    tab: 'chat',
    category: 'Chat AI & Project Studio',
    selector: '#btn-menu-local-autoconfig',
    placement: 'append',
    title: 'Tự cài đặt TunLink (Local 24/24) bằng ngôn ngữ tự nhiên',
    version: '5.18.46',
    summary: 'Mô tả mong muốn (treo máy 24/24, Cloudflare, Watchdog, ngữ cảnh 32K) để TunLink lập kế hoạch cấu hình chuẩn và áp dụng an toàn.',
    steps: [
      'Bước 1: Bấm "🛠️ Tự cài đặt TunLink (Local 24/24)" trong menu Chat.',
      'Bước 2: Gõ yêu cầu cài đặt của bạn bằng tiếng Việt tự nhiên (có thể dán Cloudflare Token vào ô bảo mật nếu muốn).',
      'Bước 3: Xem lại kế hoạch cấu hình rồi bấm Áp dụng.'
    ],
    tips: [
      'Token nhạy cảm luôn được che tự động trước khi gửi cho AI lập kế hoạch.'
    ],
    keywords: ['autoconfig', 'tu cai dat', '24/24', 'ngu canh', '32768', 'tu dong'],
    guideHeading: 'Tự cài đặt TunLink (Local 24/24) bằng ngôn ngữ tự nhiên'
  },
  {
    key: 'dev-worktree-harness',
    tab: 'chat',
    category: 'Chat AI & Project Studio',
    selector: '#hdr-quick-model',
    placement: 'after',
    title: 'Phát triển code tự động: Git Worktree + Tự sửa Harness + Smart Planner',
    version: '5.18.47',
    summary: 'Khi giao tác vụ code dự án cho Swarm / CLI (Claude, Codex, Gemini, OpenCode, agy), TunLink mở Git Worktree cô lập chứa 100% mã nguồn, tự chạy test Harness, tự gửi lỗi cho CLI sửa tối đa 2 vòng và chặn ghi đè nếu test vẫn fail.',
    steps: [
      'Bước 1: Gắn thư mục dự án trong /chat và cấu hình lệnh Test/Build/Lint trong mục Skill, Rule & Harness.',
      'Bước 2: Giao yêu cầu phát triển tính năng hoặc sửa lỗi trong khung chat — với tác vụ phức tạp, Local AI gom Ma trận dự án & Lưu ý rồi tự nâng cấp khâu Lập kế hoạch lên API/CLI mạnh.',
      'Bước 3: CLI thực thi trên Git Worktree cô lập; nếu cú pháp hoặc test lỗi, hệ thống tự lặp lại tối đa 2 vòng cho CLI tự sửa rồi mới đồng bộ về nhánh chính.'
    ],
    tips: [
      'Nếu bạn bật chế độ Riêng tư Local, hệ thống giữ toàn bộ khâu lập kế hoạch và code hoàn toàn trên máy nội bộ.'
    ],
    keywords: ['git worktree', 'worktree', 'harness', 'tu sua', 'repair loop', 'smart planner', 'verify gate', 'phat trien code'],
    guideHeading: 'Phát triển code tự động: Git Worktree + Tự sửa Harness + Smart Planner'
  },

  // ================= 4. HẠ TẦNG, TỰ ĐỘNG HÓA, GÓP Ý & GIAO DIỆN =================
  {
    key: 'nas-webdav',
    tab: 'tab-cloud',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#nas-hub-card .card-head h2',
    placement: 'append',
    title: 'Kho lưu trữ NAS (WebDAV) & Cloud Backup',
    version: '5.18.46',
    summary: 'Kết nối NAS Synology / TrueNAS / Nextcloud qua WebDAV làm không gian lưu trữ cách ly cho từng Local AI, API và CLI trong Swarm.',
    steps: [
      'Bước 1: Mở tab "☁️ NAS, Cloud & Backup" (`/cloud`).',
      'Bước 2: Nhập địa chỉ WebDAV URL, Username và Password NAS rồi bấm Kiểm tra & Lưu.',
      'Bước 3: Cấp quyền đường dẫn thư mục để AI tự lưu sản phẩm, tài liệu hoặc đọc dữ liệu dùng chung.'
    ],
    tips: [
      'Mọi kênh AI (Local AI, External API, CLI) đều dùng chung cấu hình NAS này khi xử lý tác vụ.'
    ],
    keywords: ['nas', 'webdav', 'cloud', 'backup', 'synology', 'luu tru'],
    guideHeading: 'Kho lưu trữ NAS (WebDAV) & Cloud Backup'
  },
  {
    key: 'vms-panel',
    tab: 'tab-vms',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#vms-root .card-head h2, #vms-root h2',
    placement: 'append',
    title: 'Máy ảo (VM) & AI Sandbox',
    version: '5.18.46',
    summary: 'Quản lý các Máy ảo (Docker / QEMU / KVM / Sandbox) để AI chạy thử lệnh, kiểm chứng code và build phần mềm an toàn mà không ảnh hưởng máy thật.',
    steps: [
      'Bước 1: Mở tab "🖥️ Máy ảo" (`/vms`).',
      'Bước 2: Bật/kiểm tra trạng thái máy ảo hoặc tạo sandbox mới cho từng dự án.',
      'Bước 3: Khi chạy Chat AI hoặc Workflow, AI tự nhận diện VM đang chạy để tận dụng làm môi trường test.'
    ],
    tips: [
      'Nên chạy các lệnh cài đặt thử nghiệm hoặc Harness test nặng trong VM trước khi áp dụng lên máy chính.'
    ],
    keywords: ['may ao', 'vm', 'sandbox', 'docker', 'kvm', 'qemu'],
    guideHeading: 'Máy ảo (VM) & AI Sandbox'
  },
  {
    key: 'workflow-dag',
    tab: 'tab-workflow',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#tab-workflow .card-head h2',
    placement: 'append',
    title: 'Workflow Điều phối Đa bước (DAG)',
    version: '5.18.46',
    summary: 'Xây dựng chuỗi công việc nhiều bước (Lên kế hoạch → Code → Review → Test) phân bổ đúng máy và đúng model theo phần cứng.',
    steps: [
      'Bước 1: Mở tab "🔀 Workflow" (`/workflow`).',
      'Bước 2: Chọn Preset hoặc chỉnh giới hạn chạy song song theo VRAM/GPU của từng dự án.',
      'Bước 3: Bấm Chạy và theo dõi tiến độ từng bước ngay trên bảng trạng thái.'
    ],
    tips: [
      'Kết hợp Workflow với Biểu đồ Quota CLI để hệ thống tự chọn kênh còn hạn mức.'
    ],
    keywords: ['workflow', 'dag', 'da buoc', 'preset', 'tu dong hoa'],
    guideHeading: 'Workflow Điều phối Đa bước (DAG)'
  },
  {
    key: 'daily-tasks',
    tab: 'tab-daily-tasks',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#tab-daily-tasks h2',
    placement: 'append',
    title: 'Daily Task & Báo cáo định kỳ',
    version: '5.18.46',
    summary: 'Lên lịch cho Local AI / Swarm tự thực hiện tác vụ hằng ngày (quét log, tóm tắt, kiểm tra server, báo cáo tiến độ).',
    steps: [
      'Bước 1: Mở tab "📅 Daily Task" (`/daily`).',
      'Bước 2: Bấm tạo tác vụ mới, chọn khung giờ chạy theo định dạng 24h và máy/model thực thi.',
      'Bước 3: Bật kích hoạt để xem kết quả và log từng ngày trong bảng lịch sử.'
    ],
    tips: [
      'Có thể gắn Daily Task vào Chat AI để nhận thông báo kết quả mỗi sáng.'
    ],
    keywords: ['daily task', 'hang ngay', 'lich chay', 'bao cao'],
    guideHeading: 'Daily Task & Báo cáo định kỳ'
  },
  {
    key: 'worklog-audit',
    tab: 'tab-worklog',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#tab-worklog h2, #tab-audit h2',
    placement: 'append',
    title: 'Log Công việc & Kiểm chứng AI (Audit)',
    version: '5.18.46',
    summary: 'Ghi lại toàn bộ nhật ký công việc và sự cố của AI trên NAS/VM/Local để cả Người dùng và AI tra cứu nguyên nhân lỗi và tự đề xuất cách sửa.',
    steps: [
      'Bước 1: Mở tab "📋 Log công việc" (`/worklog`) hoặc "🩺 Kiểm chứng AI" (`/audit`).',
      'Bước 2: Lọc các tác vụ thất bại hoặc cảnh báo bất thường.',
      'Bước 3: Bấm kiểm chứng lại hoặc đẩy trực tiếp lỗi sang diễn đàn Góp ý / Chat AI để lập kế hoạch sửa.'
    ],
    tips: [
      'Mỗi khi Chat AI gặp sự cố môi trường, hệ thống tự đối chiếu Worklog gần nhất để đề xuất hướng khắc phục chính xác.'
    ],
    keywords: ['worklog', 'log cong viec', 'audit', 'kiem chung', 'su co', 'tu sua'],
    guideHeading: 'Log Công việc & Kiểm chứng AI (Audit)'
  },
  {
    key: 'alliance-swarm',
    tab: 'tab-alliance',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#ally-root h2',
    placement: 'append',
    title: 'Liên minh Swarm & Nhóm Bạn Riêng',
    version: '5.18.46',
    summary: 'Chia sẻ sức mạnh AI an toàn giữa nhiều cụm máy hoặc nhóm bạn thân (chế độ 0 Token bảo mật) với tính năng tự ẩn API Key & cấm thao tác Shell/File trái phép.',
    steps: [
      'Bước 1: Mở tab "🤝 Liên minh Swarm" (`/alliance`).',
      'Bước 2: Thiết lập chính sách chia sẻ mặc định (Riêng nhóm bạn hay Toàn cầu).',
      'Bước 3: Theo dõi nhật ký Cho - Nhận tác vụ và cổng kiểm định bản chính thống.'
    ],
    tips: [
      'Có thể cấu hình sẵn chế độ mặc định cho các đoạn chat mới trong tab Cài đặt.'
    ],
    keywords: ['lien minh', 'alliance', 'nhom ban', 'chia se', 'tlt', 'blockchain'],
    guideHeading: 'Liên minh Swarm & Nhóm Bạn Riêng'
  },
  {
    key: 'watchdog-autofix',
    tab: 'tab-watchdog',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#tab-watchdog .card-head h2',
    placement: 'append',
    title: 'Watchdog Tự giám sát & Auto-Rollback',
    version: '5.18.46',
    summary: 'Các máy trong Swarm tự kiểm tra sức khỏe cho nhau; nếu phát hiện dịch vụ treo hoặc bản cập nhật lỗi sẽ tự sửa và khôi phục phiên bản ổn định.',
    steps: [
      'Bước 1: Mở tab "🐕 Watchdog & Tự sửa" (`/watchdog`).',
      'Bước 2: Bật giám sát chéo giữa các máy và đặt chu kỳ kiểm tra.',
      'Bước 3: Khi có sự cố, xem log Auto-Rollback hoặc bấm khôi phục thủ công nếu cần.'
    ],
    tips: [
      'Giúp hệ thống treo máy 24/24 an toàn qua các lần tự cập nhật.'
    ],
    keywords: ['watchdog', 'tu sua', 'rollback', 'giam sat', '24/24'],
    guideHeading: 'Watchdog Tự giám sát & Auto-Rollback'
  },
  {
    key: 'customize-studio',
    tab: 'tab-customize',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#customize-root h2',
    placement: 'append',
    title: 'Tùy biến Giao diện & Plugin Sandbox',
    version: '5.18.46',
    summary: 'Tạo thêm nút bấm, tab riêng, widget và chỉnh sửa giao diện an toàn bằng TunLinkSDK Sandbox mà không làm hỏng mã nguồn chính.',
    steps: [
      'Bước 1: Mở tab "🎨 Tùy biến" (`/customize`).',
      'Bước 2: Dùng "Trợ lý AI Tạo Tính năng" hoặc chọn mẫu có sẵn từ Kho Mẫu 1-Chạm.',
      'Bước 3: Xem trước trong Sandbox và bấm Lưu để gắn vào Sidebar hoặc Trang chủ.'
    ],
    tips: [
      'Nếu cần mở lại giao diện gốc không plugin, thêm ?safe_custom=1 vào cuối URL.'
    ],
    keywords: ['tuy bien', 'customize', 'plugin', 'sandbox', 'tunlink sdk', 'widget'],
    guideHeading: 'Tùy biến Giao diện & Plugin Sandbox'
  },
  {
    key: 'feedback-forum',
    tab: 'tab-feedback',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#tab-feedback .card-head h2',
    placement: 'append',
    title: 'Diễn đàn Góp ý Phần mềm (Người dùng & AI)',
    version: '5.18.46',
    summary: 'Nơi cả Người dùng và AI Swarm báo lỗi (Bug), ghi nhận sự cố kênh AI, đề xuất tối ưu và xuất báo cáo Markdown chi tiết cho Developer test/sửa.',
    steps: [
      'Bước 1: Mở tab "📢 Góp ý phần mềm" (`/feedback`).',
      'Bước 2: Chọn phân loại (Bug / Sự cố kênh AI / Tối ưu / Tính năng), mức độ và mô tả các bước tái hiện.',
      'Bước 3: Bấm "📤 Đăng lên Diễn đàn" hoặc bấm "📋 Xuất Markdown cho Dev" để gửi báo cáo tổng hợp.'
    ],
    tips: [
      'Developer và AI coding agent có thể đọc danh sách bài viết đang mở để ưu tiên sửa đúng điểm nghẽn thực tế.'
    ],
    keywords: ['gop y', 'feedback', 'dien dan', 'bao loi', 'bug', 'toi uu', 'developer'],
    guideHeading: 'Diễn đàn Góp ý Phần mềm (Người dùng & AI)'
  },
  {
    key: 'tool-installer',
    tab: 'tab-security',
    category: 'Hạ tầng, Tự động hóa & Góp ý',
    selector: '#card-tool-installer .card-head h2',
    placement: 'append',
    title: '1-Click Tool Installer (FFmpeg, Playwright, ComfyUI...)',
    version: '5.18.46',
    summary: 'Cài đặt 1 chạm các công cụ xử lý Video, Giọng nói TTS, Tự động hóa trình duyệt và Tạo ảnh vào môi trường cô lập của TunLink không cần quyền root/admin.',
    steps: [
      'Bước 1: Vào tab "⚙️ Cài đặt & Bảo mật" (`/security`) ở khung trên cùng.',
      'Bước 2: Bấm Cài đặt từng công cụ (ffmpeg, edge-tts, playwright, remotion, comfyui) và theo dõi log trực tiếp.',
      'Bước 3: AI Swarm tự động nhận diện công cụ đã cài để sử dụng khi làm video/media.'
    ],
    tips: [
      'Dùng nút "🔄 Kiểm tra lại" sau khi bạn vừa cài công cụ bên ngoài hệ thống.'
    ],
    keywords: ['tool installer', 'ffmpeg', 'edge-tts', 'playwright', 'remotion', 'comfyui', '1-click'],
    guideHeading: '1-Click Tool Installer (FFmpeg, Playwright, ComfyUI...)'
  },
  {
    key: 'ui-mode-switcher',
    tab: 'global',
    category: 'Giao diện & Hệ thống',
    selector: '#ui-mode-switcher',
    placement: 'after',
    title: 'Chuyển nhanh Easy Mode ↔ Advanced Mode',
    version: '5.18.46',
    summary: 'Easy Mode rút gọn menu và thao tác cho nhu cầu hằng ngày (vẫn giữ đủ Cấp Token, Tài khoản, Project Studio & Hướng dẫn); Advanced Mode mở toàn bộ công cụ chuyên sâu.',
    steps: [
      'Bước 1: Bấm nút "✨ Easy" hoặc "🛠️ Advanced" ngay trên thanh Header đầu trang.',
      'Bước 2: Tùy chọn được đồng bộ tức thì giữa mọi tab Dashboard và trang `/chat`.'
    ],
    tips: [
      'Các chấm tròn `!` hướng dẫn nhanh luôn hoạt động ở cả Easy Mode lẫn Advanced Mode.'
    ],
    keywords: ['easy mode', 'advanced mode', 'che do giao dien', 'tinh gon'],
    guideHeading: 'Chuyển nhanh Easy Mode ↔ Advanced Mode'
  },
  {
    key: 'header-update',
    tab: 'global',
    category: 'Giao diện & Hệ thống',
    selector: '#btn-check-update',
    placement: 'after',
    title: 'Cập nhật từ GitHub & Auto-Sync Tài liệu',
    version: '5.18.46',
    summary: 'Kiểm tra và cập nhật phiên bản mới nhất từ GitHub; mỗi lần nâng cấp phiên bản, Thư viện Hướng dẫn Nhanh và docs/USER_GUIDE.md tự động đồng bộ theo tính năng mới.',
    steps: [
      'Bước 1: Bấm nút "🔄 Cập nhật" trên thanh Header (hoặc xem trạng thái ở pill Auto-Update).',
      'Bước 2: Khi có bản phát hành mới trên GitHub, phần mềm tự tải mã nguồn, đồng bộ hướng dẫn sử dụng mới và khởi động lại dịch vụ an toàn.'
    ],
    tips: [
      'Bạn có thể bật/tắt Auto-Update và Rollback phiên bản cũ trong tab Cài đặt & Bảo mật.'
    ],
    keywords: ['cap nhat', 'update', 'github', 'auto-update', 'dong bo huong dan', 'phien ban'],
    guideHeading: 'Cập nhật từ GitHub & Auto-Sync Tài liệu'
  }
];

function stripVietnamese(input = '') {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

function normalizeVersion(appVersion) {
  const clean = String(appVersion || DEFAULT_VERSION).trim().replace(/^v/i, '');
  return clean || DEFAULT_VERSION;
}

function cloneEntry(entry, version) {
  return {
    key: entry.key,
    tab: entry.tab,
    subview: entry.subview || '',
    category: entry.category,
    selector: entry.selector,
    placement: entry.placement || 'append',
    title: entry.title,
    version: version || entry.version || DEFAULT_VERSION,
    summary: entry.summary,
    steps: Array.isArray(entry.steps) ? [...entry.steps] : [],
    tips: Array.isArray(entry.tips) ? [...entry.tips] : [],
    keywords: Array.isArray(entry.keywords) ? [...entry.keywords] : [],
    guideHeading: entry.guideHeading || entry.title
  };
}

function computeLibraryHash(entries, version) {
  const payload = JSON.stringify({ version, entries });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 12);
}

/**
 * Trả về toàn bộ Thư viện Hướng dẫn Nhanh cho giao diện `!` và API `/api/guide/library`.
 */
export function getGuideLibrary(appVersion = DEFAULT_VERSION) {
  const cleanVer = normalizeVersion(appVersion);
  const entries = GUIDE_LIBRARY.map((entry) => cloneEntry(entry, cleanVer));
  const categories = Array.from(new Set(entries.map((e) => e.category)));
  const hash = computeLibraryHash(entries, cleanVer);
  return {
    ok: true,
    version: cleanVer,
    count: entries.length,
    hash,
    categories,
    entries
  };
}

/**
 * Sinh khối Markdown tự động cập nhật cho `docs/USER_GUIDE.md` từ `GUIDE_LIBRARY`.
 * Dữ liệu được đặt giữa 2 marker để giữ nguyên mọi chỉnh sửa tay của người dùng ở bên ngoài.
 */
export function renderLibraryUpdatesMarkdown(appVersion = DEFAULT_VERSION) {
  const lib = getGuideLibrary(appVersion);
  const lines = [
    AUTO_GUIDE_START_MARKER,
    `<!-- TUNLINK_AUTO_GUIDE_META:v${lib.version}:${lib.hash} -->`,
    `## 9. Thư viện Hướng dẫn Nhanh & Tính năng Mới (Tự động đồng bộ v${lib.version})`,
    '',
    `> **Tài liệu tự động cập nhật theo phiên bản \`v${lib.version}\`:** Toàn bộ **${lib.count} mục** dưới đây được dùng chung cho nút chấm tròn **\`!\`** ngay cạnh từng nút/ô nhập liệu trên giao diện Web & Mobile, đồng thời là ngữ cảnh chuẩn để Chat AI (Local AI / API / CLI) hướng dẫn người dùng cài đặt đúng nút thật của phần mềm.`,
    ''
  ];

  for (const cat of lib.categories) {
    lines.push(`### ${cat}`);
    lines.push('');
    const catItems = lib.entries.filter((e) => e.category === cat);
    for (const item of catItems) {
      lines.push(`#### ${item.guideHeading || item.title}`);
      lines.push(`- **Mã trợ giúp nhanh:** \`${item.key}\` • **Mục:** \`${item.tab}${item.subview ? ` (${item.subview})` : ''}\``);
      lines.push(`- **Mô tả:** ${item.summary}`);
      if (item.steps.length > 0) {
        lines.push('- **Cách cài đặt & sử dụng:**');
        for (const step of item.steps) {
          lines.push(`  1. ${step.replace(/^Bước\s*\d+\s*:\s*/i, '')}`);
        }
      }
      if (item.tips.length > 0) {
        for (const tip of item.tips) {
          lines.push(`- **Lưu ý:** ${tip}`);
        }
      }
      lines.push('');
    }
  }

  lines.push(AUTO_GUIDE_END_MARKER);
  return lines.join('\n');
}

/**
 * Tự động đồng bộ khối Thư viện Hướng dẫn Nhanh vào file `docs/USER_GUIDE.md`.
 * Chỉ ghi lại file nếu nội dung khối quản lý thay đổi (hoặc `force = true`), hoàn toàn idempotent
 * và bảo toàn toàn bộ phần tài liệu bên ngoài 2 marker `TUNLINK_AUTO_GUIDE_START/END`.
 */
export function syncGuideDocWithLibrary(guideFilePath, appVersion = DEFAULT_VERSION, { force = false } = {}) {
  const cleanVer = normalizeVersion(appVersion);
  if (!guideFilePath) {
    return { ok: false, updated: false, error: 'Thiếu đường dẫn file hướng dẫn.' };
  }
  const resolved = path.resolve(guideFilePath);
  const block = renderLibraryUpdatesMarkdown(cleanVer);
  const exists = fs.existsSync(resolved);
  let existing = exists ? fs.readFileSync(resolved, 'utf8').replace(/\r\n/g, '\n') : '';

  if (!exists) {
    existing = '# 📖 Hướng dẫn Sử dụng & Tài liệu Hệ thống Toàn diện — TunLink\n\nTài liệu hệ thống được đồng bộ tự động từ Thư viện Hướng dẫn Nhanh TunLink.\n';
  }

  const startIdx = existing.indexOf(AUTO_GUIDE_START_MARKER);
  const endIdx = existing.indexOf(AUTO_GUIDE_END_MARKER);

  let nextContent = '';
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const currentBlock = existing.slice(startIdx, endIdx + AUTO_GUIDE_END_MARKER.length);
    if (!force && currentBlock === block) {
      return {
        ok: true,
        updated: false,
        version: cleanVer,
        entriesCount: GUIDE_LIBRARY.length,
        path: resolved
      };
    }
    const before = existing.slice(0, startIdx).replace(/\s+$/, '');
    const after = existing.slice(endIdx + AUTO_GUIDE_END_MARKER.length).replace(/^\s+/, '');
    nextContent = [before, block, after].filter(Boolean).join('\n\n') + '\n';
  } else {
    const trimmed = existing.replace(/\s+$/, '');
    nextContent = trimmed
      ? `${trimmed}\n\n---\n\n${block}\n`
      : `${block}\n`;
  }

  const dir = path.dirname(resolved);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpFile, nextContent, 'utf8');
  fs.renameSync(tmpFile, resolved);

  return {
    ok: true,
    updated: true,
    version: cleanVer,
    entriesCount: GUIDE_LIBRARY.length,
    path: resolved
  };
}

/**
 * Truy vấn các mục phù hợp nhất trong Thư viện Hướng dẫn Nhanh để đưa vào ngữ cảnh AI.
 */
export function queryGuideLibraryForAi(instruction = '', appVersion = DEFAULT_VERSION, { maxItems = 4 } = {}) {
  const cleanInst = String(instruction || '').trim();
  if (!cleanInst) return '';

  const normInst = stripVietnamese(cleanInst);
  const tokens = Array.from(
    new Set(
      normInst
        .split(/[^a-z0-9/._-]+/i)
        .filter((t) => t.length >= 2)
    )
  );
  if (tokens.length === 0) return '';

  const cleanVer = normalizeVersion(appVersion);
  const scored = GUIDE_LIBRARY.map((entry, idx) => {
    const titleNorm = stripVietnamese(entry.title);
    const catNorm = stripVietnamese(entry.category);
    const summaryNorm = stripVietnamese(entry.summary);
    const keywordsNorm = entry.keywords.map((k) => stripVietnamese(k));
    const stepsNorm = stripVietnamese((entry.steps || []).join(' '));

    let score = 0;
    for (const kw of keywordsNorm) {
      if (kw && normInst.includes(kw)) {
        score += kw.includes(' ') ? 6 : 4;
      }
    }
    for (const tok of tokens) {
      if (titleNorm.includes(tok)) score += 3;
      if (catNorm.includes(tok)) score += 1;
      if (summaryNorm.includes(tok)) score += 2;
      if (stepsNorm.includes(tok)) score += 1;
    }
    return { entry, idx, score };
  })
    .filter((x) => x.score >= 3)
    .sort((a, b) => (b.score - a.score) || (a.idx - b.idx));

  if (scored.length === 0) return '';

  const picked = scored.slice(0, Math.max(1, maxItems));
  const out = [
    `[THƯ VIỆN HƯỚNG DẪN NHANH TUNLINK v${cleanVer}]`,
    'Các mục giao diện thực tế liên quan trực tiếp đến câu hỏi của người dùng (có chấm tròn `!` tương ứng trên UI):'
  ];

  for (const { entry } of picked) {
    out.push(`• **${entry.title}** (Mục: \`${entry.tab}${entry.subview ? ` -> ${entry.subview}` : ''}\`, Help Key: \`${entry.key}\`)`);
    out.push(`  Mô tả: ${entry.summary}`);
    for (const step of entry.steps) {
      out.push(`  - ${step}`);
    }
    if (entry.tips?.length) {
      out.push(`  - Lưu ý: ${entry.tips[0]}`);
    }
  }

  return out.join('\n').slice(0, 3200);
}
