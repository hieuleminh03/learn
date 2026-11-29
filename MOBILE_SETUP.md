# Cài đặt & Đồng bộ Lib trên Samsung Galaxy A14 5G

Hướng dẫn kết nối điện thoại **Samsung Galaxy A14 5G** với thư viện **`lib`** tại **`https://lib.hieuleminh.com`** (chạy 24/7 trên Cloudflare, không cần bật PC, hỗ trợ đọc offline & đồng bộ hai chiều với `Lib.exe` trên Windows).

---

## Cách 1: Cài PWA 1 chạm (Nhanh nhất — 30 giây)

1. Mở Chrome trên Samsung Galaxy A14 5G và truy cập **`https://lib.hieuleminh.com`**.
2. Đăng nhập bằng **Owner passcode** (xem tại `cloud/.passcode` trên PC) — hoặc mở **`https://lib.hieuleminh.com/sync`** trên PC → bấm **Generate pairing QR** rồi quét bằng Camera điện thoại.
3. Chạm menu **`⋮`** góc trên bên phải Chrome → **Thêm vào màn hình chính** (*Add to Home screen*) → **Cài đặt** (*Install*).
4. Mở biểu tượng **`lib`** ngoài màn hình chính để dùng toàn màn hình mượt 90Hz.

---

## Cách 2: Cài App Android Native (`Lib-A14.apk`)

File APK đã biên dịch & ký sẵn tại [`android/dist/Lib-A14.apk`](android/dist/Lib-A14.apk) (~94 KB, chỉ xin đúng 2 quyền `INTERNET` và `ACCESS_NETWORK_STATE`, không telemetry).

**Ưu điểm bản APK trên A14 5G:**
- Ưu tiên kết nối trực tiếp **`https://lib.hieuleminh.com`** 24/7 qua 5G & Wi-Fi (chung cơ sở dữ liệu D1 với `Lib.exe` trên Windows); hỗ trợ cấu hình thêm đường dự phòng LAN / Tailscale trong bảng cài đặt.
- Đồng bộ màu thanh trạng thái OLED sáng/tối, tránh tai thỏ Infinity-V, mượt 90Hz, nút Back tự nhiên, nhận QR ghép cặp 1 chạm (`https://lib.hieuleminh.com/pair?...` và `lib://pair?...`), hỗ trợ cache offline.

### Cài đặt
- **Qua Quick Share / cáp USB:** chép `android/dist/Lib-A14.apk` sang điện thoại → mở trong **File của bạn** → **Cài đặt** *(nếu Play Protect báo app cá nhân tự ký, chọn Chi tiết khác → Vẫn cài đặt)*.
- **Hoặc qua ADB:**
  ```powershell
  C:\Users\hieul\AppData\Local\Android\Sdk\platform-tools\adb.exe install -r android\dist\Lib-A14.apk
  ```
- **Build lại APK khi cần:** `npm run android:apk`

---

## Đọc Offline & Đồng bộ tự động

- **Lưu offline trước khi ra ngoài:** chạm biểu tượng **Lưu offline** trong trang đọc/PDF, hoặc vào **`/sync`** → **Cache my Queue offline**.
- **Khi mất sóng / máy bay:** mở app vẫn đọc tiếp bình thường; tiến độ, highlight, ghi chú và ôn thẻ SM-2 (`/review`) tự xếp hàng trong IndexedDB và đồng bộ ngược lên `https://lib.hieuleminh.com` ngay khi có mạng trở lại.
