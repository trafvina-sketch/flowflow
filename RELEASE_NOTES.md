## 🚀 Bản cập nhật v1.2.2 — Tối ưu tuyệt đối Auto-Update Portable & Hiển thị phiên bản

### Cải tiến trong v1.2.2
1. **Tối ưu tiến trình Auto-Update cho Portable `.exe`:**
   - Chạy tiến trình cập nhật PowerShell trong thư mục `%TEMP%` (`cwd: os.tmpdir()`) để không bao giờ giữ khóa thư mục giải nén tạm của NSIS Portable Wrapper.
   - Chờ cả tiến trình Electron lẫn tiến trình NSIS wrapper bên ngoài thoát hẳn trước khi ghi đè, đồng thời ghi nhật ký chẩn đoán vào `%TEMP%\flow_veo_updater.log`.
2. **Hiển thị rõ số phiên bản (`v1.2.2`) ngay dưới tên phần mềm** ở góc trên bên trái để dễ kiểm tra đang chạy bản nào.

*(Lưu ý: Khách đang dùng bản cũ `v1.0.0`–`v1.2.0` vui lòng tải trực tiếp bản `v1.2.2` một lần từ link GitHub bên dưới; từ `v1.2.1` / `v1.2.2` trở đi có thể bấm "Cập nhật ngay" ngay trong phần mềm.)*

---
**Hỗ trợ:** Đường Thọ — Zalo/SĐT **0934 415 387** • [gencpu.com](https://gencpu.com) • [genpixo.com](https://genpixo.com)
