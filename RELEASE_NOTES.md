## 🚀 Bản cập nhật v1.3.4 — Bổ sung gói `.zip` dễ tải & gia cố tự cập nhật

### Mới trong `v1.3.4`
1. **Thêm bản nén `Flow-Veo-Studio-DuongTho.zip`** (kèm `Flow-Veo-Studio-DuongTho.exe` + `HUONG_DAN_SU_DUNG.txt`) cạnh file `.exe` để tải qua trình duyệt (Chrome/Cốc Cốc/Edge) thuận tiện hơn, hạn chế cảnh báo chặn `.exe` trực tiếp (*"Cần có quyền để tải xuống"*).
2. **Gia cố bộ cập nhật trong app**: thêm timeout, giới hạn redirect, `res.resume()`, tự thử lại 1 lần khi mạng gián đoạn; kiểm tra bản mới chạy ngay khi mở app (không phải chờ tải danh sách profile/dự án).
3. **Cách tải nhanh nếu trình duyệt vẫn chặn:**
   ```powershell
   curl.exe -L -o "$env:USERPROFILE\Downloads\Flow-Veo-Studio-DuongTho.zip" "https://github.com/trafvina-sketch/flowflow/releases/latest/download/Flow-Veo-Studio-DuongTho.zip"
   ```

*(Bao gồm toàn bộ nâng cấp từ `v1.3.0`–`v1.3.3`: kho ảnh tham chiếu I2I/R2V không giới hạn + tự khớp ảnh theo `@Tag`/tên file/kéo thả, lõi `gflow-cli v0.119.0`, `Nano Banana 3`, 14 tỷ lệ ảnh, ảnh gốc full-size `=s0`, mốc thời lượng video `3–15s`, ô `Giới hạn Credit / cảnh`, nút `Mở Chrome` & nút `Xóa` tài khoản cũ.)*

---
**Hỗ trợ:** Đường Thọ — Zalo/SĐT **0934 415 387** • [gencpu.com](https://gencpu.com) • [genpixo.com](https://genpixo.com)
