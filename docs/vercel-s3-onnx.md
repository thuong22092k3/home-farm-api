# Ảnh công khai trên S3 và đếm quả trên Vercel

## AWS

1. Mở **S3 → homefarm-demo → Properties** để xem Region thực tế. Giữ **Object Ownership → Bucket owner enforced** và giữ hai lựa chọn chặn ACL công khai. Trong **Permissions → Block public access**, tắt hai lựa chọn về *public bucket policies* cho bucket này. Nếu AWS vẫn chặn, kiểm tra cài đặt hiệu lực ở cấp tài khoản hoặc tổ chức.
2. Trong **Bucket policy**, thêm statement sau. Nếu bucket có policy, giữ các statement đang dùng và thêm vào mảng `Statement`.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "ReadFarmerPhotos",
    "Effect": "Allow",
    "Principal": "*",
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::homefarm-demo/public/media/*"
  }]
}
```

3. Trong **Permissions → Cross-origin resource sharing (CORS)**, lưu cấu hình sau. Thay domain mẫu bằng domain Farmer Portal đang dùng, và thêm từng domain nếu có nhiều bản deploy cần tải ảnh.

```json
[{
  "AllowedOrigins": ["https://home-farm-portal.vercel.app"],
  "AllowedMethods": ["POST"],
  "AllowedHeaders": ["*"],
  "MaxAgeSeconds": 300
}]
```

4. Cấp một IAM identity của Home Farm API quyền `s3:PutObject` trên `arn:aws:s3:::homefarm-demo/public/media/*`. Cấp identity của hàm ONNX quyền `s3:GetObject` trên `arn:aws:s3:::homefarm-demo/models/best.onnx` và `s3:PutObject` trên `arn:aws:s3:::homefarm-demo/public/media/*` để lưu ảnh YOLO đã vẽ bounding box. Tải file `models/best.onnx` lên đúng key này và dùng mã hóa SSE-S3 mặc định. Tạo credentials riêng cho hai project Vercel. Chính sách bucket chỉ công khai ảnh và giữ model riêng tư.

## Vercel

| Project | Environment Variables ở Production |
| --- | --- |
| Home Farm API | `HOMEFARM_MEDIA_BUCKET=homefarm-demo`, `HOMEFARM_MEDIA_REGION=<Region của bucket>`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `FRUIT_COUNT_INFERENCE_URL=https://<project-onnx>.vercel.app/api/count`, `FRUIT_COUNT_INFERENCE_SECRET`, `FRUIT_COUNT_WORKER=false` |
| ONNX | `HOMEFARM_MEDIA_BUCKET=homefarm-demo`, `HOMEFARM_MEDIA_REGION=<Region của bucket>`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `FRUIT_COUNT_INFERENCE_SECRET` |
| Farmer Portal và trang khách | Dùng API production. Tải lại bản deploy Farmer Portal sau khi API đã có endpoint ký tải ảnh. |

Dùng cùng một secret ngẫu nhiên cho API và ONNX. Dùng IAM credentials riêng của từng project. Nếu dùng thông tin xác thực tạm thời, thêm `AWS_SESSION_TOKEN`. Chỉ đặt credentials ở phần cấu hình phía máy chủ. Tạo project ONNX từ repo API, đặt **Root Directory** là `deploy/fruit-inference`, **Framework Preset** là **Flask** (hoặc để Vercel tự nhận diện). Sau khi cập nhật mã nguồn trên Git, chọn bản deploy từ commit mới. Đảm bảo Home Farm API gọi được URL production của hàm qua Vercel Deployment Protection, nếu project bật tính năng đó.

Farmer Portal tải ảnh thẳng lên S3 bằng POST được Home Farm API ký qua phiên farmer. Giới hạn mỗi ảnh là 5 MB. Ai có URL ảnh đều mở được, kể cả ảnh nhật ký. Khách có quyền xem nhật ký nhận nuôi sẽ thấy kết quả sau khi farmer xác nhận số quả nhìn thấy. Phạm vi nhận diện hiện là cây có múi và ảnh JPEG, PNG hoặc WebP. Dự đoán đếm quả trong ảnh, còn số thu hoạch thực tế cập nhật riêng.

Kiểm tra production bằng một ảnh mới ở hồ sơ lô và một ảnh cây có múi trong nhật ký. Mở URL ảnh trong cửa sổ ẩn danh, chọn **Dự đoán số quả**, xác nhận rồi mở nhật ký bằng tài khoản khách. Ảnh cũ trỏ về localhost hoặc prefix riêng tư cần tải lại hay chuyển file và cập nhật URL đã lưu.

Khi chạy `make dev DB=neon`, Farmer Portal cũng gửi ảnh lên S3. Trước khi chạy,
đặt `HOMEFARM_MEDIA_BUCKET`, `HOMEFARM_MEDIA_REGION`, `AWS_ACCESS_KEY_ID` và
`AWS_SECRET_ACCESS_KEY` trong môi trường của tiến trình API hoặc trong
`.env.s3.local` của repo API. Script cũng đọc các biến S3 từ `.env` và
`.env.local`, hỗ trợ tên `AWS_S3_BUCKET` và `AWS_REGION` làm giá trị dự phòng. Thêm
`http://localhost:3001` (hoặc origin đang mở Farmer Portal) vào `AllowedOrigins`
của CORS trên S3. Với `make dev DB=memory`, ảnh demo được lưu cục bộ.
