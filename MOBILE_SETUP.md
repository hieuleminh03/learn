# Cài đặt & Đồng bộ Learn trên Samsung Galaxy A14 5G

Hướng dẫn kết nối điện thoại **Samsung Galaxy A14 5G** với thư viện cá nhân `learn` chạy trên PC qua Wi-Fi nội bộ, 5G (Tailscale) và chế độ đọc offline.

---

## Chuẩn bị trên PC (làm 1 lần)

1. **Bật server cho phép kết nối từ điện thoại:**
   - Nếu mở bằng ứng dụng **Learn** trên Windows (`Learn.exe`): server đã tự mở sẵn cổng đồng bộ và tiếp tục chạy ngầm ở khay hệ thống (System Tray) ngay cả khi đóng cửa sổ.
   - Nếu chạy thủ công bằng dòng lệnh:
     ```powershell
     $env:HOST="0.0.0.0"; $env:PORT="4321"; $env:LEARN_ALLOW_REMOTE="1"; npm run start
     ```
2. **Các địa chỉ kết nối của PC này:**
   - **Wi-Fi nội bộ (nhanh nhất khi ở nhà):** `http://192.168.100.78:4321`
   - **Tailscale HTTPS (dùng 5G ở bất kỳ đâu):** `https://hieule.tail12764f.ts.net` *(chạy `tailscale serve --bg 4321` trên PC 1 lần nếu chưa bật HTTPS)*
   - **Tailscale IP trực tiếp (dự phòng):** `http://100.108.29.21:4321`
3. Mở `http://127.0.0.1:4321/sync` trên PC, bấm tạo mã ghép nối để lấy **mã QR** hoặc **mã 6 ký tự** (hiệu lực 10 phút, dùng 1 lần).

---

## Cách 1: Cài PWA 1 chạm (Nhanh nhất, không cần chép file)

Phù hợp khi muốn cài ngay từ trình duyệt trong 30 giây:

1. Kết nối Samsung Galaxy A14 5G vào **cùng mạng Wi-Fi nhà**, hoặc bật ứng dụng **Tailscale** trên điện thoại (đăng nhập cùng tài khoản với PC khi dùng 5G).
2. Mở **Camera** trên A14 5G quét mã QR ở trang `/sync` trên PC — hoặc mở **Chrome**, truy cập `https://hieule.tail12764f.ts.net/pair` (hay `http://192.168.100.78:4321/pair` khi chung Wi-Fi) rồi nhập **mã 6 ký tự**.
3. Sau khi ghép nối xong, chạm biểu tượng menu **`⋮`** góc trên bên phải Chrome -> chọn **Thêm vào màn hình chính** (*Add to Home screen*) -> **Cài đặt** (*Install*).
4. Mở ứng dụng **learn** từ màn hình chính để đọc toàn màn hình ở tần số quét 90Hz.

---

## Cách 2: Cài App Android Native (`Learn-A14.apk` — Khuyên dùng lâu dài)

File cài đặt đã được biên dịch sẵn tại [`android/dist/Learn-A14.apk`](android/dist/Learn-A14.apk) (gói `com.hieule.learn`, không quảng cáo hay telemetry, chỉ xin quyền `INTERNET` và `ACCESS_NETWORK_STATE`).

**Điểm hơn bản trình duyệt trên Samsung Galaxy A14 5G:**
- Tự đo độ trễ song song (timeout 1.2 giây) giữa Wi-Fi LAN, Tailscale HTTPS và Tailscale IP để vào đường nhanh nhất. Ghép nối 1 lần duy nhất — đi từ Wi-Fi nhà ra đường bật 5G app tự chuyển sang Tailscale mà không hỏi đăng nhập lại.
- Đồng bộ màu thanh trạng thái & thanh điều hướng theo giao diện Sáng / Tối (`#0d0e10`), tránh tai thỏ camera Infinity-V, mượt 90Hz, hỗ trợ nút Back/vuốt cạnh và nhập/xuất file sao lưu `.json`.

### Bước 1: Đưa APK sang máy và cài đặt

- **Chép file sang điện thoại:** Gửi `android/dist/Learn-A14.apk` qua Quick Share, cáp USB, hoặc Google Drive sang A14 5G -> mở trong **File của bạn** (*My Files*) -> chạm vào file để **Cài đặt**. *(Nếu One UI hỏi cấp quyền cài từ nguồn này hoặc Play Protect báo ứng dụng cá nhân tự ký, bấm **Chi tiết khác** -> **Vẫn cài đặt** / **Install anyway**).*
- **Hoặc cài thẳng qua cáp USB bằng ADB:** Bật *Gỡ lỗi USB (USB debugging)* trong *Tùy chọn nhà phát triển* trên điện thoại, cắm cáp vào PC và chạy:
  ```powershell
  C:\Users\hieul\AppData\Local\Android\Sdk\platform-tools\adb.exe install -r android\dist\Learn-A14.apk
  ```

### Bước 2: Ghép nối với PC

1. Trên PC, mở `http://127.0.0.1:4321/sync` để hiển thị mã QR / mã 6 ký tự.
2. Trên Samsung Galaxy A14 5G, chọn 1 trong 2 cách:
   - **Quét QR 1 chạm:** Mở ứng dụng **Camera** mặc định của Samsung hướng vào mã QR -> chạm thông báo mở trong **Learn**. App sẽ tự nhận token và hoàn tất ghép nối.
   - **Nhập mã 6 ký tự:** Mở app **Learn** -> trong bảng **Server & Pairing** (hoặc chạm nút bánh răng / mục **Sync**), nhập mã 6 ký tự vào ô *Pair device* -> bấm **Pair**.

*(Khi cần tự biên dịch lại file APK sau khi chỉnh mã nguồn `android/`, chạy `node android/build-apk.mjs` trên PC).*

---

## Dùng Offline & Đồng bộ tự động khi tắt PC hoặc ra ngoài dùng 5G

### 1. Tải trước tài liệu để đọc khi tắt PC
- Khi đang kết nối với PC:
  - Trong trang đọc tài liệu hoặc PDF (`/read/...`), chạm biểu tượng **Lưu offline** trên thanh công cụ để lưu toàn bộ chương, ảnh và công thức về máy.
  - Hoặc mở mục **Sync** (`/sync`) -> bấm **Cache my Queue offline** để tải sẵn toàn bộ danh sách bài đọc đã ghim trong ngày.

### 2. Đọc và ôn tập khi PC đang tắt / mất sóng
- Mở app **Learn** như bình thường. Nếu cả 3 địa chỉ máy chủ đều không phản hồi sau 1.2 giây (ví dụ PC đã tắt ngủ hoặc đang ở tầng hầm/máy bay), app tự động nạp giao diện và tài liệu từ bộ nhớ đệm (`Offline cache`).
- Bạn vẫn đọc tiếp đúng vị trí đang dở, đánh dấu hoàn thành, tô sáng (highlight), ghi chú và ôn thẻ ghi nhớ SM-2 ở mục **Review** (`/review`). Mọi thay đổi được lưu tạm an toàn trong IndexedDB ngay trên điện thoại.

### 3. Tự động đồng bộ hai chiều khi kết nối lại
- Khi bạn bật **Tailscale** trên 5G (trong lúc PC đang mở) hoặc về nhà bắt lại Wi-Fi:
  - Mọi tiến độ đọc, vị trí trang, ghi chú, highlight và kết quả ôn thẻ làm lúc offline sẽ tự đẩy lên PC.
  - Các thay đổi bạn vừa học trên PC cũng tự cập nhật sang điện thoại theo thời gian thực mà không ghi đè mất dữ liệu.
- Nếu đổi router Wi-Fi làm thay đổi IP LAN của PC, chạm nút **bánh răng** ở góc dưới phải khi offline (hoặc mở cài đặt máy chủ từ trang `/sync`) để kiểm tra độ trễ `ms` của từng đường truyền và cập nhật lại địa chỉ mới.
