## 🚀 Bản cập nhật v1.2.0 — Sửa triệt để tạo dự án rác & Chống chặn Unusual Activity

### Đã sửa lỗi & Tối ưu quan trọng
1. **Khóa cứng 1 Dự án duy nhất TRƯỚC khi chạy SLL (100% không còn tạo nhiều tab/dự án trống rác):**
   - Trước khi chạy cảnh đầu tiên, phần mềm tự kiểm tra tên dự án đã tồn tại chưa — nếu đã có (VD `t0`) sẽ **tự dùng lại luôn**, nếu chưa có chỉ tạo **đúng 1 lần duy nhất** rồi khóa cứng `--project <id>` cho toàn bộ hàng đợi và mọi lần chạy lại (kể cả khi cảnh bị lỗi).
   - Tự bắt `project_id` từ log kể cả khi lệnh bị lỗi, không bao giờ để rò dự án trống.
2. **Chạy Ảnh SLL trong 1 phiên Chrome duy nhất (`gflow run`) — Nhanh hơn 3–5 lần & Giảm hẳn lỗi `PUBLIC_ERROR_UNUSUAL_ACTIVITY`:**
   - Thay vì đóng/mở mới Chrome 20 lần liên tiếp (dễ bị Google WAF đánh dấu bất thường), toàn bộ ảnh SLL giờ chạy liền mạch trong **1 cửa sổ Chrome duy nhất + 1 dự án duy nhất** kèm khoảng nghỉ ngẫu nhiên tự nhiên.
   - Mặc định chế độ **Chrome hiện cửa sổ (`headed`)** cho SLL để tăng độ tin cậy reCAPTCHA với Google.
3. **Cơ chế tự bảo vệ khi gặp `PUBLIC_ERROR_UNUSUAL_ACTIVITY`:**
   - Nếu đang chạy ẩn (`auto`) mà bị chặn, tự động nghỉ 8s rồi thử lại 1 lần bằng Chrome thật (`headed`).
   - Nếu bị chặn 2 lần liên tiếp, hàng đợi **tự dừng thông minh** (giữ nguyên các cảnh còn lại ở trạng thái `Chờ chạy`, không spam tiếp gây lỗi hàng loạt).

---
**Hỗ trợ:** Đường Thọ — Zalo/SĐT **0934 415 387** • [gencpu.com](https://gencpu.com) • [genpixo.com](https://genpixo.com)
