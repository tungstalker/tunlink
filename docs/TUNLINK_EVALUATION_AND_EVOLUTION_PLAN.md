# 📊 Bảng Đánh Giá TunLink & Lộ Trình Tự Động Hóa / Tự Tiến Hóa Swarm

**Ngày đánh giá:** `2026-12-19`  
**Phiên bản hiện trạng:** `v5.25.9`  
**Lộ trình triển khai:** `2026-12-19 11:04 +07:00` → **`2026-12-20 22:00 +07:00`** (`Asia/Ho_Chi_Minh`)

---

## 1. Bảng Đánh Giá Hiện Trạng TunLink (Scorecard)

| Trụ cột | Điểm / 10 | Điểm mạnh đã có | Khoảng trống cần tối ưu |
| :--- | :---: | :--- | :--- |
| **1. Multi-Machine Swarm & Local AI** | **9.0** | `ai-bus`, roster GPU đa máy (`tun-ubun-3080` 24GB VRAM `Qwen4-35B-A3B` + `tungstalker-ubuntu24` 4GB VRAM `qwen2.5:3b`), `autonomous-router.mjs`, `task-decomposer.mjs` | Chưa có bộ leo thang chuẩn hóa tự chuyển việc quá khó từ Local AI → Web AI → Antigravity CLI |
| **2. Tối ưu Token (`token-optimizer.mjs`)** | **8.5** | Cache exact/semantic (0 token hit), nén ngữ cảnh, định tuyến theo tier VRAM | Chưa tự động ưu tiên hỏi **Web AI (Gemini/ChatGPT)** trước khi tiêu tốn cloud API/CLI token |
| **3. Tự tiến hóa & Bộ nhớ (`self-evolve.mjs`, `local-memory.mjs`)** | **8.0** | Worktree cô lập, canary watchdog, `learning-signals.mjs`, `dataset-builder.mjs`, `lora-trainer.mjs` | Chưa nối vòng **Distillation**: bài giải từ Gemini/ChatGPT/Antigravity chưa tự động nạp vào `LocalMemory` + NAS để Local AI học lại |
| **4. Máy ảo Sandbox (`vm-manager.mjs`)** | **7.5** | 1241 dòng hỗ trợ tạo, chạy lệnh, kết nối VM vào TunLink (`VM_TEMPLATES`, `execInLocalVm`) | Chưa có workflow dựng sẵn để Swarm tự động chạy test/phát triển bên trong VM sandbox |
| **5. NAS Swarm (`nas-host.mjs`, `cloud-hub.mjs`, `studio-storage.mjs`)** | **8.5** | Chia sẻ WebDAV RFC 4918, đồng bộ NAS Swarm, định tuyến Inbox/Export, `0001`/`0002`, AI tự chọn thư mục | Chưa có workflow tự động sao lưu bài học, snapshot tiến hóa và artifact của Swarm lên NAS |
| **6. Sản phẩm khác (`/products`)** | **8.5** | Kho công cụ cài 1-Click, Guide modal, Sidebar Dự án, Upload/Routing NAS, Bảng Chat, Automation 1-Prompt, Gemini Web Bridge | Chưa tích hợp **ChatGPT Web**, nút **Auto-Escalate (Local → Web → Antigravity)** và bảng điều khiển **VM/NAS Self-Evolve** |
| **7. Chat AI (`/chat`)** | **8.0** | Fullscreen PWA, tối ưu mobile (`v5.25.0`), `chat.js` 8744 dòng, hàng đợi, voice, review file | Chưa có thanh **Local-First Auto-Escalate**, nút hỏi nhanh Gemini/ChatGPT Web và đồng bộ dự án nhanh sang `/products` |
| **8. Bảo mật, Ổn định & Kích thước file** | **7.5** | Chặn lệnh phá hủy, chống path traversal NAS, 48/48 test Studio/NAS/Workflow pass | `server.mjs` (22.183 dòng), `chat.js` (8.744 dòng), `ai-pool.mjs` (5.667 dòng) rất lớn → cần tách module mới rõ ràng (`web-ai-bridge.mjs`, `swarm-escalation.mjs`, `swarm-evolve-workflows.mjs`) |

---

## 2. Kiến Trúc Leo Thang 3 Tầng & Vòng Lặp Tự Tiến Hóa (Local-First)

```text
Người dùng / Task Tự động
   │
   ▼
[Tầng 1 • 0 Token] Local AI Swarm
   ├── Tác vụ nhẹ / phân loại / JSON / nháp → qwen2.5:3b (node-9888bc6c)
   └── Tác vụ code / kiến trúc → Qwen4-35B-A3B (node-679f1574)
   │  (nếu lỗi, confidence thấp hoặc vượt ngưỡng phức tạp)
   ▼
[Tầng 2 • 0 API Token] Web AI Browser Bridge (Chromium Profile bền vững)
   ├── Google Gemini Web (https://gemini.google.com/app)
   └── ChatGPT Web (https://chatgpt.com)
   │  (dừng ngay nếu gặp LOGIN_REQUIRED / CAPTCHA — người dùng xác thực thủ công)
   │  (nếu cần sửa nhiều file / verify thực tế mà Tầng 1-2 chưa giải quyết được)
   ▼
[Tầng 3 • Cloud CLI Chính xác] Antigravity CLI (`agy`) / CLI Autopilot
   │
   ▼
[Vòng Chưng Cất — Distillation Loop]
   Lưu lời giải đã xác minh → data/swarm-escalation-history.json
                           → LocalMemoryManager (truy xuất lại 0 token)
                           → Dataset JSONL (phục vụ LoRA/fine-tune)
                           → Swarm NAS (chia sẻ tri thức toàn cụm máy)
```

---

## 3. Workflow Tự Động Sử Dụng Máy Ảo (VM) & NAS Cho Swarm Tự Phát Triển

1. **`vm-sandbox-evolve`**: Tự chọn hoặc tạo VM sandbox từ `vm-manager.mjs`, chạy kiểm thử cô lập (`node --check`, `node --test`) trước khi áp bản vá vào repo chính. Nếu máy host chưa cài engine VM, tự fallback về kiểm tra worktree cục bộ kèm hướng dẫn bật VM.
2. **`nas-knowledge-sync`**: Gom `learning-signals`, lịch sử leo thang đã giải xong (`swarm-escalation-history.json`) và báo cáo tiến hóa, đẩy lên NAS Swarm (`nas-share` / `nas-drive`) để toàn bộ máy trong cụm dùng chung.
3. **`local-first-escalate-evolve`**: Vòng lặp khép kín — lấy mục tiêu cải tiến → Local AI đề xuất → nếu kẹt thì leo thang sang Gemini Web / ChatGPT Web / Antigravity → kiểm thử an toàn (VM / worktree) → lưu báo cáo & bài học lên NAS.

---

## 4. Lộ Trình Triển Khai Tự Động (`E1` → `E10` đến Tối Mai `2026-12-20 22:00 +07:00`)

- **E1 (`v5.25.10`)**: Xuất bản bảng đánh giá & kiến trúc tiến hóa này (`docs/TUNLINK_EVALUATION_AND_EVOLUTION_PLAN.md`) + `GET /api/studio/evolution-plan`.
- **E2**: Hợp nhất `src/web-ai-bridge.mjs` hỗ trợ cả **Gemini Web** và **ChatGPT Web** (cache 30 phút, tuân thủ đăng nhập/CAPTCHA thủ công).
- **E3**: Xây dựng `src/swarm-escalation.mjs` (`Local → Gemini/ChatGPT Web → Antigravity CLI`) kèm chưng cất bài học vào bộ nhớ & NAS.
- **E4**: Xây dựng `src/swarm-evolve-workflows.mjs` (3 workflow tự tiến hóa dùng **VM Sandbox** & **NAS Swarm**) + MCP tool `tunlink_evolve_run_workflow`.
- **E5**: Tối ưu trang **Sản phẩm khác (`/products`)** — thêm lựa chọn `Auto-Escalate`, `ChatGPT Web`, `Antigravity CLI`, nút mở đăng nhập Gemini/ChatGPT Web và panel **🧬 Tự tiến hóa Swarm (VM + NAS)**.
- **E6**: Tối ưu trang **Chat AI (`/chat`)** — thanh gọn `Swarm Auto-Escalate & Evolve` (toggle Local-First Auto-Escalate, nút hỏi nhanh Gemini Web / ChatGPT Web, mở VM/NAS Evolve, chuyển nhanh sang `/products` giữ nguyên Dự án).
- **E7**: Kiểm thử hồi quy toàn diện, smoke check HTTP 200 trên toàn bộ route, xuất báo cáo checkpoint giai đoạn 2 `docs/TUNLINK_EVOLUTION_SPRINT_REPORT.md`.
- **E8 — AI Compute Economy Spec & `x402` / USDC Pricing Gateway**: Tạo `docs/SWARM_CRYPTO_ECONOMY_SPEC.md` + module `src/swarm-economy-gateway.mjs` quy đổi `TLA ↔ USDC` (dựa trên `calculateFairTaskPrice` trong `src/ledger.mjs` + `ledger/pouw-escrow.mjs`), hỗ trợ header chuẩn `HTTP 402 (x402)` + báo giá USDC trên Base/Solana và điểm uy tín/anti-sybil.
- **E9 — Non-Custodial P2P Compute & Token Marketplace**: Tạo `src/swarm-marketplace.mjs` + API `/api/marketplace/*` (Orderbook mua/bán Compute & `TLA` credit, ký quỹ Non-Custodial Escrow xác thực PoUW, phí giao thức 0.5%–1% về `TLA1_TREASURY`) + tích hợp giao diện Marketplace & Ví doanh thu AI vào `/alliance` (hoặc panel liên kết từ `/products`).
- **E10 — On-Chain Settlement Bridge Adapter (Base Sepolia / Solana Devnet) & Merkle Batch Claim**: Tạo `src/swarm-settlement-bridge.mjs` sinh Merkle Proof từ `pouw-ledger.anchor.json`, hỗ trợ adapter kết nối ví tự quản (EVM/Solana) ở chế độ testnet/dry-run an toàn để rút batch `TLA → USDC / wTLA` và xuất smart-contract escrow spec/ABI.
- **E11+ — Continuous Autonomous Evolution**: Sau khi hoàn thành `E1..E10`, mỗi chu kỳ 2 giờ Swarm + Antigravity tự đề xuất và triển khai thêm cải tiến an toàn cho đến hạn `2026-12-20 22:00 +07:00`.

---

## 5. Rủi Ro & Guardrails

- **Không bao giờ tự vượt CAPTCHA, Cloudflare Turnstile hay màn hình đăng nhập** trên Gemini Web / ChatGPT Web.
- **Không commit `data/`, khóa bí mật, `.env`, `docs/USER_GUIDE.md` hay file untracked sẵn có**.
- **Luôn giữ tương thích ngược** với `tests/auto-products-modellab-json-guard.test.mjs`, `tests/auto-chat-*.test.mjs` và `/api/studio/gemini-web/*`.
- **Kinh tế Crypto & P2P Marketplace bắt buộc phi lưu ký (Non-Custodial)**: Không giữ hộ private key/tiền người dùng trên server trung tâm, không tích hợp nạp/rút fiat trực tiếp (tránh rủi ro pháp lý VASP/KYC/AML), chỉ phát sinh phần thưởng từ nhu cầu thực qua PoUW Escrow.
