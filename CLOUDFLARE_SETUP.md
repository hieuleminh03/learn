# Learn trên Cloudflare (Always Free)

Web app cá nhân đang chạy trực tiếp tại:

- **URL hiện tại:** `https://learn-app.mhieujobtest.workers.dev`
- **Tài nguyên Cloudflare:** Worker `learn-app`, D1 `learn-user` (`ce4fb67e-5487-48d5-af4b-a5b00f09fd4c`, region APAC), R2 `learn-content` (9.405 file, 3,32 GB).

---

## 1. Đăng nhập lần đầu & ghép nối điện thoại

1. Mở `https://learn-app.mhieujobtest.workers.dev` (sẽ chuyển tới `/pair`).
2. Chọn tab **Owner passcode** và nhập mã chủ lưu sẵn ở máy cục bộ tại `cloud/.passcode` (file này nằm trong `.gitignore`, không đẩy lên Git).
   - Muốn đổi passcode bất cứ lúc nào:
     ```powershell
     cd cloud
     wrangler secret put LEARN_ADMIN_PASSCODE
     ```
3. **Ghép nối Samsung Galaxy A14 5G:** trên PC đã đăng nhập, vào `/sync` → bấm **Generate pairing QR** → quét bằng camera điện thoại (hoặc nhập mã 6 ký tự trên điện thoại tại `/pair`). Phiên đăng nhập lưu bằng cookie `HttpOnly; Secure` nên dùng bình thường qua 5G/Wi-Fi kể cả khi tắt PC.

---

## 2. Hai bước sau khi mua Custom Domain & bật Cloudflare Access

Hiện tại hệ thống đã bảo vệ bằng Owner passcode + phiên thiết bị D1. Sau khi mua tên miền riêng (ví dụ `learn.tenmien.com`) và trỏ DNS về Cloudflare, chỉ cần làm đúng 2 bước:

### Bước 1: Gắn Custom Domain vào Worker `learn-app`

Cách nhanh nhất trên Cloudflare Dashboard:
1. Vào **Workers & Pages** → chọn Worker **`learn-app`** → **Settings** → **Domains & Routes** → **Add** → **Custom Domain**.
2. Nhập tên miền (ví dụ `learn.tenmien.com`) rồi bấm **Add domain**. Cloudflare tự tạo bản ghi DNS và cấp chứng chỉ TLS.

*(Nếu thích khai báo bằng file cấu hình: thêm `"routes": [{ "pattern": "learn.tenmien.com", "custom_domain": true }]` vào `cloud/wrangler.jsonc`, rồi chạy `cd cloud && wrangler deploy`.)*

### Bước 2: Bật Cloudflare Access (Zero Trust)

Worker (`cloud/src/auth.ts`) đã cài sẵn xác thực chữ ký JWT RS256 qua JWKS của Cloudflare Access. Khi nhận đúng header `Cf-Access-Jwt-Assertion`, bạn vào thẳng quyền `owner` mà không cần nhập passcode.

1. Vào **Cloudflare Zero Trust** → **Access** → **Applications** → **Add an application** → **Self-hosted**.
2. Điền domain vừa gắn ở Bước 1 (`learn.tenmien.com`), tạo policy **Allow** theo Email (`hieulm.data@gmail.com`).
3. Lưu lại 2 giá trị hiển thị sau khi tạo xong:
   - **Team Domain** (dạng `<ten-team>.cloudflareaccess.com`, nằm ở mục Zero Trust → Settings → Custom Pages / Team domain).
   - **Application Audience (AUD) Tag** (chuỗi 64 ký tự hex trong trang ứng dụng Access vừa tạo).
4. Điền 2 giá trị đó vào phần `"vars"` của `cloud/wrangler.jsonc`:
   ```jsonc
   "vars": {
     "CLOUD_MODE": "1",
     "CF_ACCESS_TEAM_DOMAIN": "<ten-team>.cloudflareaccess.com",
     "CF_ACCESS_AUD": "<chuoi-aud-64-ky-tu>"
   }
   ```
5. Triển khai lại Worker:
   ```powershell
   cd cloud
   wrangler deploy
   ```
*(Tùy chọn: có thể tắt route `*.workers.dev` trong **Settings → Domains & Routes** của Worker sau khi kiểm tra custom domain chạy ổn.)*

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
- **R2:** 10 GB lưu trữ miễn phí (đang dùng ~3,32 GB cho 244 nguồn / 17.589 tài liệu & PDF), không tính phí egress. Các file PDF lớn (như sách 144 MB) được stream từng đoạn qua HTTP `Range` (`206 Partial Content`).
- **D1:** 5 GB lưu trữ, 5 triệu lượt đọc & 100 nghìn lượt ghi/ngày.
- **Cloudflare Access:** miễn phí tối đa 50 người dùng.
