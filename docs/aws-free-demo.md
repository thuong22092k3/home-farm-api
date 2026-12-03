# Home Farm trên Kubernetes local và AWS Free Plan

Cụm Kubernetes chạy trên Mac bằng kind và Docker Desktop. ECR lưu image của
cùng backend, còn S3 và CloudFront phân phối ảnh minh họa. Bản Vercel Preview
là API riêng để xem từ xa. Đơn hàng và dữ liệu của các môi trường độc lập.

## 1. Chạy Kubernetes local

Mở Docker Desktop, rồi ở thư mục gốc `home-farm-api` chạy:

```sh
kind version
kubectl version --client
bash scripts/k8s-local-up.sh
```

Script tạo cụm `kind-homefarm`, build image Node.js có các entry point
riêng, nạp image vào kind, tạo PostgreSQL/MongoDB/RabbitMQ cùng volume,
chạy migration và seed, rồi chạy các Deployment. Database của kind tách
biệt database Docker Compose. Compose vẫn có thể dùng cổng 3003.

Giữ lệnh này chạy trong một tab riêng:

```sh
kubectl --context kind-homefarm -n home-farm port-forward svc/gateway 3010:8080
```

Ở tab khác:

```sh
curl -fsS http://127.0.0.1:3010/api/v1/health/ready
curl -fsS http://127.0.0.1:3010/api/v1/plots
kubectl --context kind-homefarm -n home-farm get deploy,statefulset,pods,svc,pvc
```

Đặt biến vào môi trường local của hai frontend rồi chạy lại dev server:

| Repo | Biến |
| --- | --- |
| home-farm | `NEXT_PUBLIC_API_URL=http://127.0.0.1:3010` |
| home-farm-portal | `NEXT_PUBLIC_HOME_FARM_API_URL=http://127.0.0.1:3010/api/v1` |

Giữ địa chỉ loopback cho API Kubernetes và dùng frontend chạy trên Mac.
Vercel Preview dùng bản backend hiện tại theo kiểu Vercel. Nó không dùng
được luồng đa tiến trình local hay dữ liệu trong kind. Bản demo Kubernetes
dùng thanh toán mô phỏng, PostgreSQL làm nguồn dữ liệu, MongoDB giữ bản
sao nhật ký/IoT, và RabbitMQ nối các worker. Sau khi xác nhận thanh toán,
quay lại tab frontend local và tải lại mục Đơn hàng. Nút trên trang thanh
toán hiện giữ URL của frontend Vercel.

## 2. AWS Console · kiểm tra Free Plan

1. Đăng nhập AWS Console. Mở **Billing and Cost Management → Free Tier**
   và **Credits**. Kiểm tra tên plan, số dư và ngày hết hạn. Nếu tài khoản
   là Paid Plan, thuộc trường/nhóm, hoặc có cơ chế credit khác, xem giới
   hạn tương ứng trước khi thao tác. Giữ Free Plan nếu mục tiêu là thử
   nghiệm trong credit.
2. Chọn Region **Asia Pacific (Singapore) – ap-southeast-1** ở góc phải.
   ECR và bucket S3 dùng Region này. CloudFront là dịch vụ toàn cầu.
3. Chỉ cấp ba tài nguyên bên dưới là ECR repo, S3 bucket và CloudFront
   distribution. Theo dõi Credit và mức dùng sau khi upload/push. Dùng
   một image tag và một ảnh mẫu nhỏ cho buổi bảo vệ.
4. Nếu tài khoản dùng IAM Identity Center, cấu hình Terminal bằng
   `aws configure sso --profile homefarm-demo` rồi
   `aws sso login --profile homefarm-demo`. Dùng thông tin đăng nhập do
   chủ tài khoản AWS cấp nếu trường/nhóm dùng cách khác. Giữ khóa và
   token ở máy bạn.

```sh
export AWS_PROFILE=homefarm-demo
export AWS_REGION=ap-southeast-1
aws sts get-caller-identity
```

[Xem dịch vụ được AWS Free Plan hỗ trợ](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html).

## 3. AWS Console · tạo ECR và đẩy image từ Terminal

1. Mở **Elastic Container Registry → Private registry → Repositories →
   Create repository**. Chọn **Private** nếu Console hỏi visibility.
2. Repository name nhập `home-farm-backend`. Có thể bật tag immutability
   và dùng tag khác nhau mỗi lần. Giữ cấu hình mã hóa mặc định cho repo
   staging. Bấm **Create repository**.
3. Mở repo và chọn **View push commands** để kiểm tra registry URI.
4. Ở repo backend, chạy lệnh dưới đây. Để đưa đúng image đang dùng trên
   Mac lên ECR, dùng tag local `home-farm-backend:kind` mà script đã build.

```sh
HF_ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
HF_REGISTRY="$HF_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com"
HF_TAG="demo-$(date +%Y%m%d-%H%M%S)"
HF_ECR_IMAGE="$HF_REGISTRY/home-farm-backend:$HF_TAG"

aws ecr get-login-password --region "$AWS_REGION" |
  docker login --username AWS --password-stdin "$HF_REGISTRY"
docker tag home-farm-backend:kind "$HF_ECR_IMAGE"
docker push "$HF_ECR_IMAGE"

aws ecr describe-images --region "$AWS_REGION" \
  --repository-name home-farm-backend --image-ids "imageTag=$HF_TAG" \
  --query 'imageDetails[0].imageDigest' --output text
```

Mở lại ECR để đối chiếu tag và digest. Image build trên Mac Apple Silicon
thường là ARM64. Nếu sau này triển khai lên node x86, build thêm AMD64.
Trong kịch bản này, kind lấy image bằng `kind load docker-image` và ECR
lưu bản dùng để trình bày. Bạn có thể thử tải lại bản đã push bằng
`docker pull "$HF_ECR_IMAGE"`.

[Tài liệu đẩy image lên ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/docker-push-ecr-image.html).

## 4. AWS Console · tạo S3 bucket

1. Mở **S3 → Buckets → Create bucket**. Chọn **General purpose**.
2. Điền tên duy nhất, ví dụ `homefarm-demo-<hậu-tố-riêng>`. Chọn Singapore.
3. Ở **Object Ownership**, giữ **Bucket owner enforced** với ACL disabled.
   Giữ **Block all public access**. Giữ mã hóa mặc định **SSE-S3**.
4. Tạo bucket. Mở **Objects → Create folder**, đặt `demo`. Upload một ảnh
   cây trồng được phép chia sẻ, đặt tên không dấu, ví dụ `vuon-ca-chua.jpg`.
   Object key dự kiến là `demo/vuon-ca-chua.jpg`. Kiểm tra Content-Type
   của ảnh là `image/jpeg`.

## 5. AWS Console · CloudFront và quyền đọc S3

1. Mở **CloudFront → Distributions → Create distribution**. Nếu Console
   cho chọn pricing plan, kiểm tra mức sử dụng và chọn Free nếu tài khoản
   có lựa chọn phù hợp. Dùng domain mặc định `*.cloudfront.net`.
2. Chọn **S3 bucket origin** vừa tạo. Chọn endpoint bucket từ danh sách
   S3 và để trống Origin path để URL sau cùng chứa `/demo/...`.
3. Ở **Origin access**, chọn **Origin access control (OAC)**. Tạo OAC
   kiểu S3, chọn **Sign requests (recommended)** và chọn lại OAC vừa tạo.
4. Với behavior mặc định, chọn **Redirect HTTP to HTTPS** và **GET, HEAD**
   cho ảnh. Dùng managed cache policy phù hợp nội dung tĩnh, chẳng hạn
   `CachingOptimized`. Tạo distribution.
5. Nếu Console hiện yêu cầu cập nhật bucket policy, dùng **Copy policy**
   của chính distribution. Mở **S3 → bucket → Permissions → Bucket
   policy**, thêm statement đó và lưu. Policy cho principal
   `cloudfront.amazonaws.com` quyền `s3:GetObject`, giới hạn bằng
   `AWS:SourceArn` là ARN của đúng distribution. Giữ Block Public Access.
6. Đợi distribution triển khai. Mở
   `https://<distribution>.cloudfront.net/demo/vuon-ca-chua.jpg`.
   Kiểm tra trả HTTP 200 và hiển thị ảnh. URL trực tiếp của object S3
   phải từ chối truy cập ẩn danh. Nếu CloudFront trả 403, kiểm lại object
   key, OAC, bucket policy và SourceArn.
7. Dùng URL CloudFront làm dữ liệu ảnh thử trong `mediaUrls` của nhật ký
   Farming. Có thể gửi qua `POST /api/v1/farmer/journal` với phiên farmer
   và lô thuộc farmer. Body gồm `plotId`, `activityType`, `notes` và
   `mediaUrls: ["https://<distribution>.cloudfront.net/demo/vuon-ca-chua.jpg"]`.
   Mở lại timeline và URL để minh họa phân phối ảnh. Luồng tự cấp URL
   upload lên S3 và quyền xem ảnh riêng tư nằm ngoài bài minh họa này.

[Tài liệu AWS về S3 Origin Access Control](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html).

## 6. Minh chứng khi bảo vệ

- Dùng `kubectl --context kind-homefarm -n home-farm get deployments,pods`
  để chỉ rõ từng dịch vụ đang chạy trên Kubernetes local.
- Tạo đơn, thanh toán thử, xác nhận bên Farmer, đăng nhật ký và mở ảnh
  CloudFront. Thử restart Core rồi tải lại đơn để thấy dữ liệu còn trong
  PostgreSQL.
- Mở AWS Console và chỉ ECR tag/digest, S3 object và CloudFront
  distribution. Ghi rõ Kubernetes chạy local, ECR và media chạy AWS.
- Sau buổi bảo vệ, kiểm tra Billing. Khi không còn cần giữ ảnh và image,
  tắt/xóa distribution theo quy trình CloudFront rồi dọn bucket và ECR
  theo chính sách của nhóm.
