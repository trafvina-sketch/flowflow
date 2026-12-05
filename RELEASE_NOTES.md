## 🚀 Bản cập nhật v1.2.1 — Sửa triệt để lỗi Auto-Update tự thoát ra lại bản cũ

### Đã sửa lỗi quan trọng
1. **Sửa lỗi Auto-Update Portable `.exe` bị bật lại bản cũ:**
   - Thay thế script `.bat` cũ (`timeout /t 2` bị bỏ qua khi chạy ẩn + chưa kịp chờ NSIS giải phóng khóa file `.exe`) bằng **PowerShell UTF-8 Updater** có vòng lặp chờ thoát tiến trình và thử ghi đè an toàn đến 45 giây.
   - Hỗ trợ đầy đủ thư mục chứa dấu tiếng Việt (VD: `Desktop\Đường Thọ\...`).
   - Kiểm tra đủ dung lượng file tải về trước khi ghi đè; nếu file gốc bị khóa/chỉ đọc, tự lưu bản mới cạnh đó (`Flow-Veo-Studio-DuongTho-vX.Y.Z.exe`) và mở đúng bản mới thay vì mở lại bản cũ.
2. **Hiển thị % tiến trình tải cập nhật trực tiếp + nút `🌐 Tải thủ công`:**
   - Hiển thị rõ tiến độ tải (`45% — 36.2/80.4 MB`) ngay trên nút cập nhật và thêm nút mở trình duyệt tải thủ công dự phòng.

*(Bao gồm toàn bộ nâng cấp của `v1.2.0`: khóa cứng 1 dự án Flow duy nhất không tạo tab rác, chạy Ảnh SLL chung 1 phiên Chrome `gflow run`, chống chặn `PUBLIC_ERROR_UNUSUAL_ACTIVITY`, tạo Video R2V SLL và đặt tên file theo STT/Scene.)*

---
**Hỗ trợ:** Đường Thọ — Zalo/SĐT **0934 415 387** • [gencpu.com](https://gencpu.com) • [genpixo.com](https://genpixo.com)
