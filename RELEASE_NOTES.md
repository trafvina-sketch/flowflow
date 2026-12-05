## 🚀 Bản cập nhật v1.2.3 — Sửa lỗi Tạo Ảnh Text-to-Image (Google Flow đổi giao diện 04/12)

### Đã sửa lỗi & Cải tiến
1. **Tự động phát hiện & nâng cấp lõi `gflow-cli` lên `v0.114.0+` (+ Playwright Chromium đồng bộ):**
   - Google Flow vừa đổi giao diện chọn tỷ lệ ảnh (`aspect-ratio-menu-trigger`) khiến lõi `gflow-cli` cũ (`< 0.114.0`) báo lỗi `TimeoutError` khi tạo ảnh Text-to-Image / I2I.
   - Phần mềm giờ tự kiểm tra phiên bản lõi khi khởi động và hiện thanh **⚡ Nâng cấp lõi ngay** (1 chạm cập nhật cả `gflow-cli` lẫn Playwright Chromium).
2. **Sửa lỗi prompt bắt đầu bằng dấu `-` / `--`:**
   - Thêm dấu tách `--` trước prompt khi gọi lệnh để prompt có dấu gạch đầu dòng không bị lỗi cú pháp CLI (`exit 2`).
3. **Tự phục hồi khi Tạo Ảnh đơn gặp `Unusual Activity` & hiển thị rõ chi tiết lỗi:**
   - Tự thử lại 1 lần bằng Chrome thật (`headed`) khi chạy ẩn bị Google chặn; hiển thị rõ dòng lỗi chi tiết thay vì chỉ hiện mã số.

---
**Hỗ trợ:** Đường Thọ — Zalo/SĐT **0934 415 387** • [gencpu.com](https://gencpu.com) • [genpixo.com](https://genpixo.com)
