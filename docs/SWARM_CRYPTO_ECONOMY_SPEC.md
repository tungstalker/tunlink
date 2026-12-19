# TunLink AI Compute Economy Spec (`x402` / USDC & Non-Custodial Settlement)

> **Phiên bản spec:** `v1.0` (`v5.25.19`)  
> **Trạng thái mạng mặc định:** `testnet` / `dry-run` (phi lưu ký hoàn toàn — `custodial: false`, `fiatEnabled: false`)

---

## 1. Kiến trúc Dual-Layer (0-Gas Nội Bộ + Quyết Toán On-Chain)

| Lớp | Thành phần TunLink | Vai trò |
| :--- | :--- | :--- |
| **Layer 1 (Off-chain)** | [survival-ledger.mjs](../ledger/survival-ledger.mjs), [pouw-escrow.mjs](../ledger/pouw-escrow.mjs), [ledger.mjs](../src/ledger.mjs) | Ghi nhận tác vụ vi mô tốc độ mili-giây, **0 gas**, tính điểm `TLA` theo kWh + khấu hao phần cứng + loại đầu ra. |
| **Layer 2 (M2M `x402`)** | [swarm-economy-gateway.mjs](../src/swarm-economy-gateway.mjs) (`/api/economy/*`) | Trả báo giá `TLA ↔ USDC` kèm challenge chuẩn **`HTTP 402 Payment Required` (`x402`)** cho tác vụ AI API / Swarm Compute trên **Base Sepolia** hoặc **Solana Devnet**. |
| **Layer 3 (Batch Settlement & P2P)** | Roadmap `E9` & `E10` (`src/swarm-marketplace.mjs`, `src/swarm-settlement-bridge.mjs`) | Chợ P2P phi lưu ký (Smart-Contract Escrow) và rút batch `TLA → USDC / wTLA` bằng Merkle Proof từ `pouw-ledger.anchor.json`. |

---

## 2. Công thức Quy đổi Sức lao động AI (`TLA ↔ USDC`)

Tái sử dụng trực tiếp `calculateFairTaskPrice()` từ [ledger.mjs](../src/ledger.mjs):

- **Giá sàn vật lý (`physicalCostFloor`):** Điện năng tiêu thụ (`watts / 1000 * durationHours * kwhRateUsd`) + khấu hao GPU (`amortizationPerHourUsd`).
- **Giá trị đầu ra (`outcomeValue`):** `DELIVERABLE_BASE_VALUES[deliverableType] × (0.5 + complexityScore/100 × 1.5)`.
- **Tổng `TLA` (`totalTokens`):** `max(minViableTokens, outcomeValue)`.
- **Quy đổi `USDC`:** `usdcAmount = totalTokens × tokenUsdRate` (làm tròn lên theo micro-units 6 chữ số thập phân `1 USDC = 1_000_000 microUSDC`).
- **Phí giao thức:** Mặc định **1% (`100 bps`)** chuyển về `TLA1_TREASURY` (khớp với `pouw-escrow.mjs`); **99%** về node thực thi.

---

## 3. Giao thức `x402` (`HTTP 402 Payment Required`)

1. Client/Agent gọi `POST /api/economy/quote` (tùy chọn `asHttp402: true`).
2. Server trả challenge gồm:
   - `x402Version: 1`, `scheme: "exact"`, `network` (`base-sepolia` | `solana-devnet` | `internal-pouw`), `asset: "USDC"`
   - `maxAmountRequired` (`usdcMicroUnits` dạng chuỗi số nguyên), `payTo`, `resource`, `nonce`, `expiresAt`
   - Header chuẩn `X-PAYMENT-REQUIRED` (Base64 JSON) — **tuyệt đối không chứa mật khẩu, API key, hay private key**.
3. Client tự ký bằng ví cá nhân và gửi proof tới `POST /api/economy/x402/verify`.
4. Gateway xác minh: đúng mạng, đúng tài sản, đúng người nhận, số tiền `>= maxAmountRequired`, chưa hết hạn, nonce chưa dùng (chống replay attack).

---

## 4. Điểm Uy Tín & Chống Sybil (`computeNodeReputation`)

- Điểm uy tín `0..100` tính từ tỷ lệ tác vụ **đã xác thực PoUW / escrow thật** (`verifiedJobs / completedJobs`), độ trễ trung bình, lượng `TLA` stake, và trừ nặng khi bị `slashed` hoặc lỗi liên tiếp.
- **Không tặng token miễn phí theo số lượt gọi:** Mọi phần thưởng chỉ phát sinh khi có nhu cầu thực đi qua PoUW Escrow hoặc proof thanh toán hợp lệ.
- Phân hạng: `slashed` (<35 hoặc có phạt), `new` (chưa đủ lịch sử), `verified` (≥60), `trusted` (≥82).

---

## 5. Guardrails Pháp lý & Bảo mật Bắt buộc

- **Non-Custodial (`custodial: false`):** Server TunLink **không bao giờ** giữ hộ private key/seed phrase của người dùng hay làm sàn lưu ký tập trung.
- **No Fiat Rails (`fiatEnabled: false`):** Không tích hợp nạp/rút tiền pháp định (VND/USD) trực tiếp trong phần mềm.
- **Testnet / Dry-Run Default (`networkMode: 'testnet'`):** Toàn bộ xác minh on-chain ở Giai đoạn 3 chạy ở chế độ mô phỏng/testnet cho tới khi có kiểm toán bảo mật smart contract độc lập.
