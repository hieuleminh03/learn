# Lib trên Cloudflare (`https://lib.hieuleminh.com`)

Web app cá nhân đang chạy trực tiếp bằng tên miền riêng trên Cloudflare Always Free (\$0/tháng):

- **URL chính thức:** `https://lib.hieuleminh.com` *(đã gắn Custom Domain + TLS tự động + `robots.txt` chặn crawl)*
- **Tài nguyên Cloudflare:** Worker `learn-app`, D1 `learn-user` (`ce4fb67e-5487-48d5-af4b-a5b00f09fd4c`, region APAC), R2 `learn-content` (10.281 file, 3,63 GB).

---

## 1. Đăng nhập lần đầu & ghép nối điện thoại

1. Mở `https://lib.hieuleminh.com` (chưa đăng nhập sẽ tự chuyển tới `/pair`).
2. Chọn tab **Owner passcode** và nhập mã chủ lưu sẵn ở máy cục bộ tại `cloud/.passcode` (file này nằm trong `.gitignore`, không đẩy lên Git).
   - Muốn đổi passcode bất cứ lúc nào:
     ```powershell
     cd cloud
     wrangler secret put LEARN_ADMIN_PASSCODE
     ```
3. **Ghép nối Samsung Galaxy A14 5G:** trên PC đã đăng nhập, vào `/sync` → bấm **Generate pairing QR** → quét bằng camera điện thoại (hoặc mở app **`Lib-A14.apk`** / PWA rồi nhập mã 6 ký tự tại `/pair`). Phiên đăng nhập lưu bằng cookie `HttpOnly; Secure` nên dùng bình thường qua 5G/Wi-Fi kể cả khi tắt PC.

---

## 2. (Tùy chọn) Bật thêm lớp Cloudflare Access (Zero Trust OTP / Google)

Hiện tại hệ thống đã khóa bằng Owner passcode + phiên thiết bị D1. Nếu muốn thêm lớp xác thực OTP email / Google ở ngay biên Cloudflare trước cả Worker (`cloud/src/auth.ts` đã hỗ trợ xác thực JWT RS256 qua JWKS):

1. Vào **Cloudflare Zero Trust** → **Access** → **Applications** → **Add an application** → **Self-hosted**.
2. Điền domain `lib.hieuleminh.com`, tạo policy **Allow** theo Email (`hieulm.data@gmail.com`).
3. Lưu lại **Team Domain** (`<ten-team>.cloudflareaccess.com`) và **Application Audience (AUD) Tag**.
4. Điền vào `"vars"` trong `cloud/wrangler.jsonc` rồi chạy `cd cloud && wrangler deploy`.
*(Tùy chọn: tắt route `*.workers.dev` trong **Workers & Pages → learn-app → Settings → Domains & Routes** nếu chỉ muốn vào qua `lib.hieuleminh.com`.)*

---

## 3. Cập nhật nội dung & triển khai lại khi cần

- **Chỉ sửa giao diện hoặc mã Worker trong `cloud/`:**
  ```powershell
  npm --prefix cloud run typecheck
  npm --prefix cloud run build:client
  cd cloud
  wrangler deploy
  ```
- **Thêm sách, paper, bài học mới vào `sources/` rồi đẩy lên R2:**
  ```powershell
  node cloud/scripts/export-content.mjs
  node cloud/scripts/upload-r2.mjs
  ```
- **Đồng bộ lại dữ liệu đọc từ `data/user.db` lên D1 (chỉ dùng khi cần import một chiều từ máy cục bộ):**
  ```powershell
  node cloud/scripts/seed-d1.mjs
  ```

---

## 4. Ghi chú hạn mức Always Free

- **Workers:** 100.000 request/ngày, gói hiện tại ~166 KiB gzip.
- **R2:** 10 GB lưu trữ miễn phí (đang dùng ~3,63 GB cho 266 nguồn / 28.497 tài liệu & PDF), không tính phí egress. Các file PDF lớn (như sách 144 MB) được stream từng đoạn qua HTTP `Range` (`206 Partial Content`).
- **D1:** 5 GB lưu trữ, 5 triệu lượt đọc & 100 nghìn lượt ghi/ngày.
- **Cloudflare Access:** miễn phí tối đa 50 người dùng.
