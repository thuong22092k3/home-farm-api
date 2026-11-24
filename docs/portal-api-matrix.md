# Home Farm Portal API Matrix

Home Farm Portal có hai không gian độc lập. Mọi endpoint dưới đây dùng prefix `/api/v1` và yêu cầu `Authorization: Bearer <token>` hoặc `x-user-id` trong môi trường prototype.

## Role model

| Role | Phạm vi |
| --- | --- |
| `SUPER_ADMIN` | Tài khoản gốc; tạo, khóa/mở và phân quyền cho các Admin khác; tự động vượt qua kiểm tra permission |
| `ADMIN` | Quản trị toàn hệ thống, phê duyệt, can thiệp đơn, QA/QC, đối soát, cấu hình và audit log |
| `FARMER` | Được tự đăng ký; chỉ hoạt động sau khi Admin duyệt; chỉ xem và thay đổi tài nguyên thuộc quyền sở hữu của mình |
| `CUSTOMER` | User App; không được truy cập namespace Admin hoặc Farmer |
| `QA` | Dự kiến tách riêng cho nhân viên kiểm định ở giai đoạn tiếp theo |
| `LOGISTICS` | Dự kiến tách riêng cho đơn vị vận chuyển ở giai đoạn tiếp theo |

## Farmer Portal

| Màn hình | Endpoint chính | Quyền |
| --- | --- | --- |
| Tổng quan | `GET /farmer/dashboard` | FARMER |
| Đơn nhận nuôi | `GET /farmer/orders`, `GET /farmer/orders/:id`, `PATCH /farmer/orders/:id/confirm` | FARMER, kiểm tra sở hữu plot |
| Cây và lô trồng | `GET /farmer/plots`, `POST /farmer/plots`, `PATCH /farmer/plots/:id` | FARMER, tạo mới phải Admin duyệt |
| Nhật ký một chạm | `GET /farmer/journal`, `POST /farmer/journal`, `POST /farmer/journal/sync` | FARMER, kiểm tra sở hữu plot |
| Trạm IoT | `GET /farmer/iot` | FARMER, chỉ dữ liệu plot thuộc farm |
| Phân tích AI | `GET /farmer/ai`, `POST /farmer/ai/:diaryId/confirm` | FARMER |
| Livestream | `GET /farmer/livestreams`, `POST /farmer/livestreams`, `PATCH /farmer/livestreams/:id` | FARMER, tạo mới phải Admin duyệt |
| Thu hoạch và QA | `GET /farmer/harvests`, `POST /farmer/harvests` | FARMER |
| Ví và giải ngân | `GET /farmer/wallet`, `POST /farmer/wallet/payouts` | FARMER |
| Báo cáo mùa vụ | `GET /farmer/reports` | FARMER |

## Admin Portal

| Màn hình | Endpoint chính | Quyền |
| --- | --- | --- |
| Tổng quan | `GET /admin/dashboard` | ADMIN |
| Người dùng | `GET/POST /admin/users`, `GET/PATCH /admin/users/:id` | ADMIN |
| Nhà vườn và HTX | `GET/POST /admin/partners`, `PATCH /admin/partners/:id` | ADMIN |
| Hàng chờ phê duyệt | `GET/POST /admin/approvals`, `PATCH /admin/approvals/:id/decision` | ADMIN |
| Đơn hàng | `GET /admin/orders`, `GET /admin/orders/:id`, `PATCH /admin/orders/:id/intervene` | ADMIN |
| Gói subscription | `GET/POST /admin/subscriptions`, `PATCH /admin/subscriptions/:id` | ADMIN |
| QA/QC và tuân thủ | `GET /admin/compliance`, `POST /admin/compliance/inspections`, `PATCH /admin/compliance/inspections/:id/confirm` | ADMIN |
| Tài chính | `GET /admin/finance`, `PATCH /admin/finance/payouts/:id/decision` | ADMIN |
| Doanh thu và quảng cáo | `GET /admin/revenue`, `POST /admin/revenue/campaigns`, `PATCH /admin/revenue/campaigns/:id` | ADMIN |
| Hỗ trợ | `GET/POST /admin/support`, `PATCH /admin/support/:id` | ADMIN |
| Báo cáo hệ thống | `GET /admin/analytics` | ADMIN |
| Cấu hình | `GET/PATCH /admin/settings` | ADMIN |
| Nhật ký quản trị | `GET /admin/audit-logs` | ADMIN |

## Super Admin

| Chức năng | Endpoint | Quyền |
| --- | --- | --- |
| Danh mục permission | `GET /super-admin/permissions` | SUPER_ADMIN |
| Danh sách Admin | `GET /super-admin/admins` | SUPER_ADMIN |
| Tạo Admin | `POST /super-admin/admins` | SUPER_ADMIN |
| Gán lại permission | `PATCH /super-admin/admins/:id/permissions` | SUPER_ADMIN |
| Khóa hoặc mở Admin | `PATCH /super-admin/admins/:id/status` | SUPER_ADMIN |

Admin thường không thể tạo Admin, nâng role người dùng thành Admin hoặc sửa tài khoản Admin khác.

## Farmer registration

1. Farmer gửi `POST /auth/farmer/register` kèm hồ sơ nhà vườn.
2. User, partner và approval được tạo với trạng thái `PENDING_APPROVAL`.
3. Farmer chưa thể đăng nhập hoặc truy cập Farmer Portal.
4. Admin có permission `APPROVALS_MANAGE` duyệt hồ sơ.
5. User và partner chuyển sang `ACTIVE`; farm tương ứng được khởi tạo.

## Approval flow

1. Farmer tạo plot hoặc livestream.
2. Resource nhận trạng thái `PENDING_APPROVAL`.
3. Hệ thống tạo record trong `/admin/approvals`.
4. Admin gửi `PATCH /admin/approvals/:id/decision` với `decision=APPROVED` hoặc `REJECTED`.
5. Resource tương ứng chuyển sang `ACTIVE` hoặc `REJECTED` và quyết định được ghi vào audit log.

## Portal integration notes

- Portal hiện dùng dữ liệu tĩnh; cần tạo API client với `NEXT_PUBLIC_API_URL` trỏ tới backend.
- Sau login, lưu access token bằng HTTP-only cookie hoặc cơ chế session phía server; không dùng `x-user-id` ở production.
- Layout Admin phải chặn user không có role `ADMIN`; layout Farmer phải chặn user không có role `FARMER`.
- Mỗi trang gọi endpoint tổng hợp tương ứng thay vì tự ghép dữ liệu từ nhiều generic endpoint.
- Các mutation cần hiển thị lỗi `401`, `403`, `409` và trạng thái đang gửi.
