# TunLink v5.22.0 — Phân hệ Proof of Useful AI Work (PoUW)

Báo cáo bàn giao · nhánh `feat/swarm-pouw-blockchain` · commit `cd8fefa` · hub đang chạy v5.22.0

---

## 1. Kiến trúc bảo mật & sổ cái đã triển khai

### 1.1. Lỗ hổng của phân hệ token cũ (khảo sát Giai đoạn 1)

Đọc toàn bộ `src/alliance-blockchain.mjs`, `src/alliance.mjs`, `src/swarm.mjs`,
`src/autonomous-router.mjs`, `src/ai-pool.mjs` và các route `/api/alliance/*` trong
`src/server.mjs`, có bốn điểm yếu thực tế:

| # | Vấn đề | Vị trí | Hệ quả |
|---|--------|--------|--------|
| 1 | Private key Ed25519 lưu **cleartext** trong `data/swarm-alliance.wallet.json` | `src/alliance-blockchain.mjs:803-827` (`_loadOrCreateWallet`) | Ai đọc được file (backup, sync NAS, lỗi phân quyền) là chiếm được ví, ký giao dịch thay chủ ví |
| 2 | Escrow chỉ là `Map` trong RAM, không nằm trong sổ cái | `src/alliance-blockchain.mjs:790, 1055-1074` | Mất toàn bộ escrow khi restart; `settleComputeJob` không bắt buộc escrow phải tồn tại; hai tiến trình cùng mở sổ cái có thể chi vượt số dư |
| 3 | Không có giao dịch chuyển token thuần và **không có nonce theo ví** | `validateTransaction` chỉ nhận `WELCOME_GRANT` và `COMPUTE_SETTLE` | Chống replay dựa duy nhất vào `jobId`; không có thứ tự giao dịch, không có cửa sổ timestamp |
| 4 | Sổ cái chỉ nằm trên một host, không có quorum | `reconcileRemoteChain` + `/api/alliance/p2p/chain/gossip` | Host đó chết là mạng mất nguồn sự thật; các peer chỉ còn bản đồng bộ lần cuối, genesis tin tuyệt đối |

### 1.2. Module mới

Thư mục `ledger/`, chỉ dùng `node:crypto`, `node:fs`, `node:path` — không thêm thư viện ngoài.

**`ledger/crypto-wallet.mjs` (375 dòng)**
- Sinh cặp khóa Ed25519; địa chỉ dẫn xuất `TLA1_` + 32 hex đầu của SHA-256(SPKI DER) — **trùng công thức cũ**, ví và số dư hiện có giữ nguyên địa chỉ.
- Ký / xác thực giao dịch trên JSON chuẩn hóa (canonical JSON, khóa sắp xếp) để chữ ký không phụ thuộc thứ tự trường.
- Keystore mã hóa: scrypt (N=16384, r=8, p=1) + AES-256-GCM, AAD ràng buộc địa chỉ và tham số KDF; salt/IV ngẫu nhiên mỗi lần tạo. Sai mật khẩu hoặc sửa ciphertext đều bị GCM từ chối.
- `walletPublicInfo()` và `redactPrivateMaterial()`: `JSON.stringify(wallet)` chỉ trả về thông tin công khai; mọi phản hồi API đi qua bộ lọc, chặn cả PEM private key nằm lẫn trong chuỗi log.
- `fromLegacyWallet()` đọc ví cũ và nâng cấp sang keystore mà không đổi địa chỉ.

**`ledger/survival-ledger.mjs` (1004 dòng)**
- Sổ cái append-only: mỗi block có `prevHash`, `merkleRoot` (Merkle root giao dịch), `stateHash` (băm toàn bộ ảnh chụp số dư sau block) và `blockHash` phủ toàn bộ header.
- Khi khởi động: kiểm tra hash từng block, liên kết `prevHash`, Merkle root, rồi **phát lại toàn bộ giao dịch** và so `stateHash` — sửa một số dư trong file là lệch ngay.
- Thêm **file mốc neo** `pouw-ledger.anchor.json` (height + blockHash + stateHash). Kẻ tấn công có mine lại cả chuỗi cũng không khớp mốc neo.
- Khi phát hiện sửa đổi: sổ cái khóa ghi (`CHAIN_TAMPERED`), giữ bản sao `.tampered-<ts>.bak`, không tự xóa lịch sử.
- Chống replay: mỗi ví có `nonce` tăng đúng 1; timestamp phải nằm trong cửa sổ ±10 phút; block timestamp tăng dần.
- Chống double-spend: mọi thay đổi đi qua **mutex** (chuỗi promise), kiểm tra số dư khả dụng và áp dụng trong cùng một khóa; ghi đĩa xong mới commit state trong RAM.
- Dynamic quorum: `ceil(2N/3)`, tối thiểu 1, ghi vào header từng block; `setActiveNodes(1)` chuyển ngay sang `mode: solo`, vẫn đóng block bình thường.
- Đồng bộ: `reconcile()` chỉ nhận chuỗi hợp lệ nặng hơn (height, rồi tổng difficulty), kiểm tra độ khó tối thiểu để chặn hạ difficulty.

**`ledger/pouw-escrow.mjs` (351 dòng)**
- Vòng đời job: khóa token → xác thực bằng chứng → giải ngân hoặc hoàn tiền.
- Bằng chứng: `sha256(output)` phải khớp `evidenceHash`, output không được rỗng; tùy chọn bắt buộc chữ ký Ed25519 của worker trên `{jobId, workerAddress, outputHash}`.
- Phí mạng mặc định 1% (100 bps), vào ví `TLA1_TREASURY`; worker nhận phần còn lại.
- Faucet chống Sybil: đúng 100 token/lần, proof-of-work nhẹ (difficulty 4), một lần mỗi dấu vân tay thiết bị, tối đa 3 lần mỗi ví, rate-limit theo IP.
- Hook swarm: `onJobStarted` khóa escrow theo ngân sách ước tính, `onJobFinished` giải ngân khi có output hợp lệ, `onJobFailed` hoàn tiền.

**`ledger/pouw-api.mjs` + `ledger/index.mjs`**
- 11 endpoint `/api/pouw/*`: status, tạo/mở khóa ví, faucet + PoW, chuyển token, khóa/giải ngân/hoàn escrow, xem chuỗi, kiểm tra toàn vẹn, đồng bộ chuỗi.
- Mật khẩu keystore chỉ dùng để giải mã trong RAM; API không bao giờ trả private key.

### 1.3. Gắn vào luồng swarm và router

- `src/swarm.mjs`: thêm hook `pouw` vào `SwarmOrchestrator`, gọi ở 4 điểm: sau khi tạo job, khi chat xong, khi lỗi điều phối, khi fast-path tải model lỗi. Mọi lời gọi đều bọc `try/catch`, lỗi sổ cái không làm hỏng chat.
- `src/autonomous-router.mjs`: thêm `estimatePouwTokenBudget()` dùng lại `assessTaskHeaviness()` để tính ngân sách token (60 + trọng số loại việc + điểm nặng × 18 + độ dài prompt, kẹp 10–5000, làm tròn 10).
- `src/server.mjs`: khởi tạo hệ thống PoUW cạnh sổ cái cũ, thêm `/api/pouw/*` vào danh sách route có xác thực web, và mount handler trước khối `/api/alliance/`.

Tương thích ngược: không đổi endpoint, cổng, biến môi trường hay định dạng ví cũ. Khi chưa mở khóa ví PoUW, hook tự bỏ qua nên hành vi chat giữ nguyên.

Cấu hình bằng biến môi trường (đều có mặc định): `TUNLINK_POUW_KEYSTORE_PASSWORD`,
`TUNLINK_POUW_DIFFICULTY` (2), `TUNLINK_POUW_FEE_BPS` (100), `TUNLINK_POUW_FAUCET_AMOUNT` (100),
`TUNLINK_POUW_FAUCET_DIFFICULTY` (4), `TUNLINK_POUW_FAUCET_MAX_PER_ADDRESS` (3).

---

## 2. Mô hình kinh tế Token (Tokenomics & PoUW Flow)

### 2.1. Vòng tuần hoàn khép kín

```
Người dùng / máy cần chạy AI
        │
        │ 1. ESCROW_LOCK (ký Ed25519, nonce+1)
        ▼
   Token bị khóa trong escrow          ← số dư khả dụng giảm ngay
        │
        │ 2. Worker node xử lý, nộp output + sha256(output)
        ▼
   Xác thực bằng chứng:
     - output không rỗng
     - hash khớp nội dung
     - (tùy chọn) chữ ký Ed25519 của worker
        │
        ├── hợp lệ ──► ESCROW_SETTLE: worker nhận amount − phí, treasury nhận phí
        │
        └── rỗng/lỗi/hash sai ──► ESCROW_REFUND: hoàn đủ cho người yêu cầu
```

### 2.2. Phát hành có kiểm soát

- **Không có mint tự do.** Ví mới sinh ra với số dư 0; chỉ nhận token qua faucet, chuyển khoản, hoặc giải ngân escrow.
- **Faucet**: 100 token, PoW difficulty 4, một lần mỗi dấu vân tay thiết bị, tối đa 3 lần/ví, rate-limit IP 10 lần/giờ. Đủ để chạy thử, không đủ để rút cạn quỹ.
- **Give-to-Get**: giữ nguyên quy tắc cũ — hết quỹ khởi đầu thì phải cung cấp tài nguyên AI để kiếm token.

### 2.3. Phí và động lực

- Phí mạng 1% mỗi lần giải ngân, chuyển vào `TLA1_TREASURY`. Có thể chỉnh bằng `TUNLINK_POUW_FEE_BPS`.
- Worker chỉ được trả khi có bằng chứng; không có chuyện "nhận việc rồi bỏ" mà vẫn có tiền.
- Job không có ví worker xác định: escrow được hoàn thay vì tự trả cho chính người yêu cầu (chống self-dealing).

### 2.4. Solo-survival

- `computeQuorum(N)` co từ `ceil(2N/3)` xuống 1 khi `N = 1`.
- Node cuối cùng vẫn tạo ví, ký, đóng block, ghi đĩa và đọc lại sau restart; khi có node mới, `POST /api/pouw/chain/sync` nhận chuỗi nặng hơn.

---

## 3. Kết quả kiểm thử bảo mật & sinh tồn

### 3.1. Kiểm tra cú pháp

- Trên hub: `189` file `.js/.mjs`, `0` lỗi (`node --check` từng file).
- Riêng 5 module `ledger/*` đã kiểm tra lại sau khi deploy: `LEDGER_CHECK_OK`.

### 3.2. Bộ test `tests/blockchain-security-survival.test.mjs` — 18/18 PASS

```
1..18
# tests 18
# suites 0
# pass 18
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 485.613657
```

Các nhóm kiểm thử:

| Nhóm | Bài test | Kết quả |
|------|----------|---------|
| Mật mã | Địa chỉ dẫn xuất từ public key; private key không lộ khi serialize | PASS |
| Keystore | scrypt + AES-GCM round-trip; sai mật khẩu bị từ chối; sửa ciphertext bị từ chối | PASS |
| Kinh tế | Ví mới số dư 0, không tự sinh tiền, không chuyển được khi không có token | PASS |
| Giả mạo | Chữ ký của khóa khác, sửa payload sau khi ký, tráo public key — bị từ chối | PASS |
| Replay | Gửi lại cùng giao dịch **10 lần** — chặn 100%, không đóng thêm block | PASS |
| Double-spend | Hai lệnh chi song song cùng số dư — đúng 1 lệnh thắng, tổng token bảo toàn | PASS |
| Toàn vẹn | Sửa số dư trong `pouw-ledger.json` — phát hiện khi khởi động, khóa chi tiêu | PASS |
| Chống fork | Sửa state + băm lại toàn chuỗi — mốc neo phát hiện | PASS |
| Escrow | Kết quả hợp lệ + chữ ký worker → trả đúng, trừ 1% phí | PASS |
| Escrow | Hash bằng chứng sai → không trả, escrow vẫn khóa | PASS |
| Escrow | Output rỗng hoặc job lỗi → hoàn đủ cho người yêu cầu | PASS |
| Escrow | Khóa vượt số dư khả dụng → bị từ chối | PASS |
| Faucet | Cần PoW, một lần mỗi thiết bị, giới hạn theo ví; PoW giả bị từ chối | PASS |
| Quorum | 5→4, 3→2, 1→1 (solo) | PASS |
| 1-node | Node duy nhất giao dịch, đóng 2 block, restart vẫn đủ số dư, giao dịch tiếp | PASS |
| 1-node | Solo khóa escrow, giải ngân, restart vẫn giữ trạng thái settled | PASS |
| Chữ ký | Giao dịch hợp lệ verify được; sửa amount hoặc chữ ký thì không | PASS |

### 3.3. Deploy trên hub

- Phiên bản: **5.22.0**, commit `cd8fefa7ade45b0245ec4983ce5cb719b54f5e05`, đã push `main` và nhánh `feat/swarm-pouw-blockchain`.
- `GET /api/health`: `status: ok`, `version: 5.22.0`, bootId `df71c448a183`.
- `GET /api/pouw/status`: HTTP 200, sổ cái khởi tạo height 0, `integrity.ok = true`, quorum solo.
- Trên hub chưa tạo ví PoUW (chưa có mật khẩu keystore), nên hook escrow đang ở trạng thái chờ — đúng thiết kế "không đổi hành vi mặc định".

---

## 4. Khuyến nghị vận hành thực tế

### 4.1. Sao lưu private key lạnh (quan trọng nhất)

1. Tạo ví tại máy không nối Internet (hoặc ít nhất không qua trình duyệt): `POST /api/pouw/wallet/create` trên máy cục bộ, hoặc dùng `createKeystore()` trong script offline.
2. Sao chép **file keystore** `data/pouw-wallet.keystore.json` ra 2 USB khác nhau, dán nhãn ngày tạo + địa chỉ `TLA1_...`.
3. **Không lưu mật khẩu keystore cùng chỗ với file keystore.** Ghi mật khẩu vào trình quản lý mật khẩu hoặc giấy niêm phong để nơi khác.
4. Kiểm tra khả năng phục hồi mỗi 6 tháng: copy keystore về máy sạch, `decryptKeystore(file, password)`, so địa chỉ với bản ghi. Không in private key ra màn hình.
5. Khi nghi ngờ lộ: tạo ví mới, chuyển toàn bộ token sang ví mới, khóa ví cũ. Địa chỉ cũ vẫn còn trên chuỗi nhưng không còn giá trị sử dụng.

Sao lưu sổ cái: chép **cùng lúc** `pouw-ledger.json` và `pouw-ledger.anchor.json`; chép lệch cặp (chỉ ledger, hoặc ledger cũ + anchor mới) sẽ bị coi là sửa đổi và khóa ghi. Tần suất đề xuất: mỗi ngày một bản, giữ 14 bản gần nhất.

### 4.2. Phân tách node xác thực

- Nên chạy ít nhất 3 máy giữ bản sao sổ cái và đồng bộ định kỳ; quorum tự co nhưng vẫn nên có ≥3 để tránh một máy hỏng là mất dữ liệu mới nhất.
- Máy giữ ví treasury/keystore không nên là máy nhận job AI công khai.
- Trước khi mở escrow cho người ngoài, bật `requireWorkerSignature: true` để mọi khoản trả đều gắn với chữ ký worker, không chỉ hash output.

### 4.3. Mở rộng trao đổi dịch vụ thật

- Mỗi dịch vụ (trạm sạc, đặt phòng, API bên thứ ba) tạo một `jobId` riêng và một escrow riêng; không dùng lại `jobId`.
- Dùng `requestHash` để ràng buộc escrow với nội dung yêu cầu; đối chiếu trước khi giải ngân.
- Ghi phí mạng vào hóa đơn hiển thị cho người dùng (1% mặc định) để tránh tranh chấp.
- Với thanh toán giá trị lớn, đặt ngưỡng duyệt tay trước khi giải ngân, và theo dõi log `recentEvents` trong `/api/pouw/status`.

### 4.4. Giới hạn đã biết (nói rõ để không kỳ vọng sai)

- **Giải ngân do node cục bộ thực hiện.** Ledger không có đồng thuận đa chữ ký giữa các validator; quorum hiện là ngưỡng ghi nhận trong header, chưa phải bỏ phiếu BFT.
- **Hook swarm nội bộ chưa yêu cầu chữ ký worker** (các máy trong swarm chưa trao đổi public key ví); API `/api/pouw/escrow/settle` mặc định bắt buộc chữ ký. Muốn an toàn tuyệt đối cho job nội bộ thì gán `job.pouwWorkerAddress` + public key và bật cờ này.
- **Đồng bộ chuỗi chưa tự động**: có endpoint `POST /api/pouw/chain/sync` nhưng chưa nối vào vòng gossip/WebDAV; hiện phải gọi tay hoặc viết cron.
- **Dấu vân tay thiết bị có thể bị giả** bởi kẻ tấn công có chủ đích; faucet chỉ chặn spam tự động quy mô lớn, không chặn Sybil thủ công kiên trì. Muốn chặn mạnh hơn cần KYC nhẹ hoặc stake tối thiểu.
- **Faucet/escrow chỉ nằm trong ledger PoUW mới**, chưa gộp số dư với sổ cái alliance cũ; hai hệ thống chạy song song, cùng định dạng địa chỉ.

---

## Phụ lục: file thay đổi

```
ledger/crypto-wallet.mjs                     +375
ledger/survival-ledger.mjs                  +1004
ledger/pouw-escrow.mjs                       +351
ledger/index.mjs                             +133
ledger/pouw-api.mjs                          +246
src/swarm.mjs                                 +24
src/autonomous-router.mjs                     +19
src/server.mjs                                +36
tests/blockchain-security-survival.test.mjs  +533
package.json / public/index.html        version 5.22.0
```
