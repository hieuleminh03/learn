# lib (`lib.hieuleminh.com`)

Thư viện học kỹ thuật cá nhân (Cloudflare Always Free + local fallback, đồng bộ 24/7 giữa Windows Desktop và Android). Nội dung lấy trực tiếp từ 266 nguồn công khai thật trong `sources/manifest.json` — không AI bịa nội dung, không quảng cáo, không branding thừa. Thiết kế chi tiết nằm trong `DESIGN.md`.

## Tính năng học hàng ngày

- **Desk (`/`)**: mục tiêu đọc hàng ngày + streak, hàng đợi **Up Next** (ghim bài học hôm nay), **Continue Reading** phục hồi đúng vị trí cuộn/trang PDF, **Due Today**, **Paths**, **Paper of the Day** và biểu đồ hoạt động 26 tuần.
- **Reader (`/read/...`)**: hỗ trợ Markdown, MDX, Quarto, Jupyter Notebook, AsciiDoc, RST, HTML, Code và PDF (`pdf.js` có dark-pages). Có **Focus Mode (`f`)**, ghim vào Queue (`q`), **Save Offline**, **Inline Highlights** (bôi đen văn bản để highlight / ghi chú / tạo flashcard), **Warm Paper** (`Aa`), và thanh đọc 1 tay cho điện thoại.
- **Spaced Repetition (`/review`)**: ôn tập tổng hợp Flashcards + bài System Design đến hạn theo thuật toán SM-2 (`Space` lật thẻ, `1`–`4` Again/Hard/Good/Easy).
- **Notes & Highlights (`/notes`)**: quản lý tập trung ghi chú, đoạn highlight, bookmark và flashcard.
- **Cross-Device Sync & Offline (`/sync`, `/pair`)**: ghép cặp điện thoại qua QR / mã 6 ký tự, đồng bộ thời gian thực qua SSE + delta pull/push + hàng đợi offline IndexedDB + Service Worker cache (hỗ trợ cả HTTP Range cho PDF offline) + backup/restore JSON.

## Chạy nhanh

### 1. App Native Windows (Electron — khuyên dùng)
- Mở trực tiếp shortcut **`Lib`** trên Desktop / Start Menu (`%LOCALAPPDATA%\Programs\Lib\Lib.exe`, cài một lần bằng `desktop/dist/Lib Setup.exe` và tự động cập nhật ngầm qua gói delta ~29 KB).
- Mặc định kết nối thẳng **`https://lib.hieuleminh.com`** (đồng bộ 24/7 chung D1 với điện thoại); có thể chuyển sang server local (`127.0.0.1:4321`) bất cứ lúc nào từ menu System Tray.
- Build lại app Windows khi cần:
```bash
npm run build
npm run desktop:build
```

### 2. Chạy Web Server trực tiếp
```bash
npm run build
npm run start        # chỉ 127.0.0.1:4321
npm run start:lan    # nghe 0.0.0.0:4321 (cho điện thoại LAN/Tailscale, bắt buộc ghép cặp /pair)
```

### 3. Điện thoại Android (Samsung Galaxy A14 5G)
Xem hướng dẫn chi tiết tại [`MOBILE_SETUP.md`](MOBILE_SETUP.md) và [`CLOUDFLARE_SETUP.md`](CLOUDFLARE_SETUP.md):
- **Cách 1 (PWA 1 chạm)**: mở `https://lib.hieuleminh.com` → đăng nhập passcode hoặc quét QR từ `/sync` → chọn **Add to Home screen / Install app**.
- **Cách 2 (Native APK)**: cài [`android/dist/Lib-A14.apk`](android/dist/Lib-A14.apk) (~94 KB, ưu tiên `https://lib.hieuleminh.com` 24/7 trên 5G & Wi-Fi, fallback LAN/Tailscale/Offline tự động). Rebuild APK bằng `npm run android:apk`.

## Dữ liệu & Khôi phục trên máy mới

| Đường dẫn | Nội dung |
|---|---|
| `sources/manifest.json`, `sources/lock/` | Danh sách 266 nguồn công khai & snapshot provenance (tracked trong Git) |
| `sources/git/`, `sources/files/`, `sources/web/`, `sources/assets/` | Nội dung đã tải (~6 GB, ignored bởi Git) |
| `curation/paths.yaml`, `curation/problems.yaml` | Lộ trình học & 52 bài luyện đề (tracked trong Git) |
| `data/user.db` | **Dữ liệu cá nhân** (tiến độ, ghi chú, highlight, flashcard, bookmark, luyện đề, thiết bị ghép cặp — ignored bởi Git, sao lưu qua `/sync` Export JSON) |
| `data/index.db`, `data/cache/` | Chỉ mục FTS5 & cache render, dựng lại tự động |

Tải lại toàn bộ nội dung trên máy mới sau khi clone:
```bash
npm install
node scripts/fetch-sources.mjs
npm run mirror-images
npm run index
npm run build
```

## Phím tắt

`Ctrl K` hoặc `/` tìm kiếm · `f` Focus Mode · `q` ghim Queue · `c` thêm Flashcard · `[` `]` hoặc `k` `j` bài trước/sau · `m` đánh dấu xong · `b` bookmark · `n` ghi chú · `t` mục lục · `?` bảng phím tắt · `g d` Desk · `g l` Library · `g v` Review · `g r` Paths · `g x` Problems · `g p` Papers · `g n` Notes · `g s` Sync
