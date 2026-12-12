# NIGHT-PLAN — TunLink, đêm 11 rạng sáng 12/12/2026

Kế hoạch và nhật ký chạy xuyên đêm: tự kiểm tra, sửa lỗi, nâng cấp và kiểm thử TunLink trên hub thật.

- Hub: `https://tunlink.ksna.site` (máy `tungstalker-ubuntu24`, `node-9888bc6c`, cổng nội bộ `48788`)
- Repo: `/home/tungsta/TunLink`, nhánh `main`, remote GitHub `tunstalker/tunlink`
- Bản chạy cuối: **v5.23.8**

## 1. Mục tiêu

- Quét toàn bộ endpoint trên hub thật, ghi nhận PASS/FAIL, không gọi endpoint gây ghi dữ liệu.
- Sửa các lỗi thật tìm được, mỗi bản vá bump version, commit và push GitHub ngay.
- Sửa xong thì khởi động lại hub và chạy lại QA để xác nhận.

## 2. Ràng buộc

- Không xoá tính năng của phần mềm.
- Không xoá dữ liệu người dùng: nhóm, ví, API key, connector, host, cấu hình.
- Chỉ dừng lại hỏi chủ nhân khi phát sinh chi phí.
- QA chỉ dùng GET đọc; không tạo job, không đổi cấu hình.

## 3. Các bản đã phát hành trong đêm

| Bản | Commit | Nội dung |
|---|---|---|
| v5.23.2 | `46cee0b` | Sửa explorer blockchain rỗng, trạng thái online sai, panel Gateway không tải, giới hạn tự khắc phục |
| v5.23.3 | `44ac324` | Guard 1 instance, rate-limit bền vững, keystore PoUW tự động, health cảnh báo lệch mã |
| v5.23.4 | `a088b70` | Bỏ vòng tự khắc phục lặp, Local AI/Strata hiện đúng trạng thái, `/api/guide` không ghi khi đọc |
| v5.23.5 | `f266147` | Cảnh báo dung lượng `/tmp` và thư mục dự án trong `/api/health` |
| v5.23.6 | `f5adbaa` | Sửa `stateHash` escrow bị sửa sau restart, tách vault cho test |
| v5.23.7 | `117e1b5` | Nâng timeout upstream AI lên 15 phút, sửa lỗi "Stream ended without finish_reason" khi tóm tắt hội thoại |
| v5.23.8 | bản này | 7 endpoint trả 500 đổi về đúng mã 4xx (chi tiết mục 5) |

## 4. Kết quả QA live sau v5.23.8

Script `scripts/qa-live.mjs` quét **315 endpoint** trên hub thật:

| Mã | Số lượng | Ý nghĩa |
|---|---|---|
| 200 | 105 | PASS |
| 400 | 8 | Thiếu/sai tham số, đúng thiết kế |
| 401 | 6 | Thiếu thông tin đăng nhập, đúng thiết kế |
| 404 | 194 | Phần lớn là dương tính giả của script QA (xem mục 6) |
| 409 | 2 | Chụp màn hình bị Wayland chặn, trả hướng dẫn thay vì lỗi hệ thống |
| **500** | **0** | Không còn lỗi máy chủ |

Trước bản vá: 7 endpoint trả 500. Sau bản vá: 0.

## 5. Bản vá 500 → 4xx trong v5.23.8

Chỉ sửa `src/server.mjs`, không đổi hành vi khi tham số hợp lệ.

| Endpoint | Trước | Sau | Ghi chú |
|---|---|---|---|
| `/api/files/raw` | 500 | 404 / 400 | Thiếu `fileName`/`relPath` hoặc file không có trong Inbox |
| `/api/fs/read` | 500 | 404 / 400 | Đường dẫn không tồn tại hoặc không đọc được |
| `/api/mesh/fs/read` | 500 | 404 / 400 | Như trên, qua mesh |
| `/api/peer-ai/model-lab/inspect-model` | 500 | 400 | Thiếu tham số `model` |
| `/api/swarm/project-tree` | 500 | 400 / 404 | Thiếu `projectId` hoặc không tìm thấy dự án |
| `/api/remote/screen` | 500 | 409 | Wayland chặn chụp màn hình; giữ nguyên nội dung hướng dẫn |
| `/api/mesh/remote/screen` | 500 | 409 | Như trên, qua mesh |

Nguyên tắc: lỗi do đầu vào của client thì trả 4xx kèm thông báo cũ; chỉ lỗi nội bộ thật mới là 500.

## 6. Việc còn lại (chưa làm trong đêm)

- **Script QA còn 194 mã 404 dương tính giả**: script lấy mọi chuỗi `pathname === '/api/...'` trong `src/server.mjs`, kể cả route con nằm dưới `/api/mesh/*`, `/api/hub/*`, rồi gọi thẳng ở gốc. Nên lọc theo tiền tố trước khi probe để báo cáo sạch hơn.
- **`/api/health` bị Cloudflare cache**: có lúc trả bản cũ vài phút. Nên thêm header `Cache-Control: no-store` cho endpoint này.
- **Desktop CI**: workflow "Build & Publish TunLink Desktop Apps" chỉ chạy khi `desktop/**` thay đổi, nên các bản vá đêm nay không tạo lần chạy. Muốn phát hành app desktop thì chạy `workflow_dispatch`.

## 7. Cách chạy lại QA

```bash
cd /home/tungsta/TunLink
node scripts/qa-live.mjs --base http://127.0.0.1:48788 --json /tmp/qa-run.json
```

Đọc nhanh kết quả:

```bash
node -e "const r=require('/tmp/qa-run.json').results;const c={};r.forEach(x=>c[x.status]=(c[x.status]||0)+1);console.log(r.length,c)"
```

## 8. Khởi động lại hub

Hub chạy dưới `tunlink-safe-launcher.mjs` (supervisor). Gửi `SIGTERM` cho tiến trình `src/server.mjs` là supervisor tự dựng lại bản mới:

```bash
pkill -TERM -f 'TunLink/src/server.mjs'
```

Kiểm tra lại bằng `/api/health` (nhớ thêm query chống cache, ví dụ `?cb=123`).
