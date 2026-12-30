# Custom Modules (`custom-modules/`)

Vùng mở rộng cách ly dành riêng cho người dùng TunLink:
- Mọi prompt, task, skill và tối ưu riêng CHỈ được đặt trong `custom-modules/<module-id>/` với file manifest `module.json`.
- Tuyệt đối KHÔNG ghi đè trực tiếp source gốc của TunLink (`src/`, `hub/`, `ledger/`, `public/`).
- Chế độ **Source Evolution** (cho phép tiến hóa chính mã nguồn gốc) bị khóa mặc định (`owner_dev_mode: false`); **Layer 1 Frozen Kernel** luôn bị chặn ngay cả khi bật `owner_dev_mode`.
