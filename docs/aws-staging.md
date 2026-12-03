# Triển khai Home Farm lên AWS staging

Bản này đưa stack Compose hiện tại lên EKS Auto Mode. Một image Node.js chạy
Core, Payment, Farming, Logistics và Notification bằng năm entry point riêng.
Nginx giữ một đường vào `/api/v1`. RDS là nguồn dữ liệu nghiệp vụ, MongoDB
nhận bản sao nhật ký/IoT, RabbitMQ chuyển sự kiện. Bản thử chạy thanh toán mô
phỏng. S3/CloudFront có bài kiểm tra hạ tầng độc lập ở cuối tài liệu.

Backend hiện dùng đăng nhập và tài khoản mẫu. **Giữ API nghiệp vụ trong VPC
và kiểm thử qua port-forward. Chỉ công bố route health qua API Gateway.**
Điều này vẫn cho phép chứng minh đường API Gateway → VPC Link → ALB → EKS.
Khi cần frontend Vercel công khai gọi các nghiệp vụ staging, bổ sung xác thực
token có chữ ký, kiểm quyền theo tài nguyên và kiểm thử các route trước khi
mở chúng. Cấu hình mạng và tài khoản trong tài liệu chỉ dành cho staging.

## 1. Kiểm tra local

```sh
docker compose config --quiet
docker compose ps
curl -fsS http://127.0.0.1:3003/api/v1/health/ready
kubectl kustomize deploy/k8s/staging
```

Nếu Compose chưa chạy, dùng `docker compose up -d --build`. Dùng cổng
`3010` cho AWS port-forward để Docker local vẫn dùng `3003`.

```sh
aws --version
kubectl version --client
docker buildx version
```

Nếu tài khoản dùng IAM Identity Center, cấu hình profile qua
`aws configure sso --profile homefarm-staging`, sau đó chạy
`aws sso login --profile homefarm-staging`. Nếu trường/nhóm cấp profile theo
cách khác, dùng profile được cấp. Xác nhận đang ở đúng tài khoản staging:

```sh
export AWS_PROFILE=homefarm-staging
export AWS_REGION=ap-southeast-1
export HF_CLUSTER=home-farm-staging
aws sts get-caller-identity
```

## 2. AWS Console · Budget và mạng

1. Mở **Billing and Cost Management → Budgets → Create budget**, đặt ngưỡng
   và email nhận thông báo. EKS, NAT, ALB, RDS và MQ có thể phát sinh phí
   trong thời gian đang chạy kể cả khi không trình diễn.
2. Chọn Region **Asia Pacific (Singapore)**. Mở **VPC → Create VPC → VPC
   and more**. Đặt tên `home-farm-staging`, CIDR ví dụ `10.40.0.0/16`,
   hai Availability Zone, hai public subnets và hai private app subnets.
   Dùng một NAT gateway cho staging nếu chấp nhận phụ thuộc một AZ. Node
   private cần đường ra cho image registry, Atlas và MoMo nếu bật về sau.
3. Tạo thêm hai **private DB subnets** trong hai AZ. Chọn các CIDR không trùng.
   Tạo DB subnet group từ hai subnet đó. Bật DNS resolution và DNS hostnames
   trên VPC. Gắn tag `kubernetes.io/role/internal-elb=1` cho hai app subnet
   dùng cho ALB nội bộ. Ghi lại VPC ID và hai app subnet ID.
4. Sau khi EKS tạo xong, lấy **cluster security group** ở tab Networking.
   Dùng security group thực gắn với node/pod để cấp ingress RDS TCP
   `5432` và MQ TCP `5671`. Với node mặc định, kiểm tra security group
   trên ENI của node trước khi mở rule. Không mở database ra Internet.
5. Nếu dùng MongoDB Atlas qua NAT, ghi lại **Elastic IP** của NAT để thêm
   vào Atlas IP access list ở bước 4.

## 3. AWS Console · EKS và ECR

1. **EKS → Add cluster → Create → Custom configuration.** Bật **EKS Auto
   Mode**, đặt tên `home-farm-staging`, dùng Kubernetes standard support.
   Dùng Cluster IAM role và Node IAM role đề xuất nếu tài khoản cho phép.
2. Chọn VPC vừa tạo, chọn private app subnets, bật node pool
   `general-purpose` và cấu hình node pool hệ thống theo thiết lập mặc định
   của cluster. Nếu truy cập bằng Terminal trên Mac, bật public endpoint
   cho **Kubernetes control plane** và giới hạn CIDR vào IP công khai
   hiện tại của bạn (`/32`). Giữ private endpoint được bật. Kiểm tra IAM
   trên máy có EKS access entry phù hợp. Endpoint quản trị Kubernetes và
   endpoint API Home Farm là hai thành phần riêng.
3. **ECR → Private repositories → Create repository.** Tên
   `home-farm-backend`. Dùng tag riêng mỗi lần build. Cluster cần quyền
   pull image từ ECR. Với role node mặc định, kiểm tra quyền trước khi
   cấp bổ sung.
4. Trên Mac, kết nối cluster và tạo namespace:

```sh
aws eks update-kubeconfig --name "$HF_CLUSTER" --region "$AWS_REGION"
kubectl config current-context
kubectl get namespace
kubectl create namespace home-farm --dry-run=client -o yaml | kubectl apply -f -
```

Auto Mode có thể chỉ cấp node khi có workload cần chạy. Danh sách node
trống trước khi deploy chưa đủ để kết luận cluster lỗi. Bản này dùng ALB
tích hợp trong Auto Mode. Tránh cài thêm AWS Load Balancer Controller cho
cùng IngressClass.

## 4. Console · PostgreSQL, RabbitMQ và MongoDB

| Thành phần | Giá trị cần điền |
| --- | --- |
| RDS PostgreSQL | **RDS → Create database**, chọn PostgreSQL, DB identifier `home-farm-staging`, database ban đầu `homefarm`, subnet group private, public access **No**, SG chỉ cho EKS. Chọn lớp/chi phí theo budget nhóm. Lưu endpoint, user và mật khẩu của database staging riêng. |
| Amazon MQ | **Amazon MQ → Create broker → RabbitMQ**, tên `home-farm-staging`, private access, chọn app subnets theo topology broker Console yêu cầu, SG cho EKS TCP `5671`. Lưu AMQPS endpoint và user/password. User cần quyền khai báo exchange/queue trong vhost được dùng. |
| MongoDB Atlas | Tạo cluster thử nghiệm, tạo Database User có quyền đọc/ghi `homefarm_farming`. Ở **Network Access**, cho phép Elastic IP của NAT theo `/32`, hoặc dùng kết nối riêng nếu đã có. Lấy URI trong **Connect → Drivers**. |

Với staging dùng một RDS chung để phù hợp lớp tương thích hiện tại.
Migration Job cần quyền tạo schema/bảng và thay đổi cấu trúc. Khi demo,
dùng tài khoản database staging riêng. Nếu dùng user runtime quyền hẹp,
tạo và cấp quyền cho user đó sau migration bằng tài khoản migration.

## 5. Local · Push image và cấu hình bí mật

```sh
HF_ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
HF_REGISTRY="$HF_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com"
HF_TAG="staging-$(date +%Y%m%d-%H%M%S)"
export HF_IMAGE="$HF_REGISTRY/home-farm-backend:$HF_TAG"

aws ecr get-login-password --region "$AWS_REGION" |
  docker login --username AWS --password-stdin "$HF_REGISTRY"

docker buildx build --target microservices \
  --platform linux/amd64,linux/arm64 \
  -t "$HF_IMAGE" --push .
```

Build hai kiến trúc để image chạy được trên cả node x86 và ARM. Dùng
`--platform linux/amd64` để rút ngắn thời gian nếu đã giới hạn mọi pod và
Job backend vào node x86. Kiểm tra tag vừa push trong ECR.

Tạo một file riêng **ngoài repo**, ví dụ `~/.homefarm-staging.env`, với các
dòng sau. Thay mọi placeholder rồi đặt quyền `chmod 600 ~/.homefarm-staging.env`.
Nếu mật khẩu có ký tự đặc biệt, URL-encode phần mật khẩu trong URI. Không
dán các URL thật vào chat, ảnh chụp hoặc Git.

```dotenv
PLATFORM_POSTGRES_URL=postgresql://USER:ENCODED_PASSWORD@RDS_ENDPOINT:5432/homefarm?sslmode=verify-full&sslrootcert=/etc/homefarm/rds/global-bundle.pem
RABBITMQ_URL=amqps://USER:ENCODED_PASSWORD@MQ_ENDPOINT:5671/%2F?heartbeat=10
FARMING_MONGO_URL=mongodb+srv://USER:ENCODED_PASSWORD@ATLAS_ENDPOINT/homefarm_farming?retryWrites=true&w=majority
```

`%2F` đại diện cho default vhost `/`. Nếu broker dùng vhost khác, thay
đúng tên đã URL-encode. `MQ_ENDPOINT` là hostname trong AMQPS endpoint,
không chép lại cả tiền tố `amqps://` vào hostname.

```sh
kubectl -n home-farm create secret generic homefarm-staging \
  --from-env-file="$HOME/.homefarm-staging.env" --dry-run=client -o yaml |
  kubectl apply -f -

HF_RDS_BUNDLE=$(mktemp)
curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o "$HF_RDS_BUNDLE"
kubectl -n home-farm create configmap homefarm-rds-ca \
  --from-file=global-bundle.pem="$HF_RDS_BUNDLE" --dry-run=client -o yaml |
  kubectl apply -f -

kubectl -n home-farm create configmap homefarm-migration-001 \
  --from-file=001-platform.sql=database/migrations/001-platform.sql \
  --dry-run=client -o yaml | kubectl apply -f -
```

Bản staging dùng Kubernetes Secret được nạp thủ công một lần. Nếu tổ chức
yêu cầu Secrets Manager, nối qua Pod Identity và cơ chế đồng bộ secret rồi
cấp ba biến có cùng tên cho pod. Kubernetes Secret không được tạo từ Git.

## 6. Chạy migration, seed riêng và deploy

```sh
kubectl apply -f deploy/k8s/jobs/migrate.yaml
kubectl wait -n home-farm --for=condition=complete job/homefarm-migrate-001 --timeout=180s
kubectl logs -n home-farm job/homefarm-migrate-001
```

Nếu migration Job lỗi, xem `kubectl describe job -n home-farm
homefarm-migrate-001` và log. Kiểm tra endpoint, security group, TLS CA và
quyền user trước khi tạo lần chạy migration mới.

Chỉ chạy seed khi database được dành riêng cho bài trình diễn kín:

```sh
sed "s|homefarm-backend:staging-placeholder|$HF_IMAGE|g" deploy/k8s/jobs/seed-demo.yaml |
  kubectl apply -f -
kubectl wait -n home-farm --for=condition=complete job/homefarm-seed-demo --timeout=180s

kubectl kustomize deploy/k8s/staging |
  sed "s|homefarm-backend:staging-placeholder|$HF_IMAGE|g" |
  kubectl apply -f -

kubectl get nodes
kubectl get pods,svc -n home-farm
kubectl rollout status -n home-farm deployment/gateway --timeout=300s
kubectl logs -n home-farm deployment/core --tail=30
kubectl logs -n home-farm deployment/farming --tail=30
kubectl logs -n home-farm deployment/notification --tail=30
```

Chờ Core/Farming/Notification báo đang consume queue. Health readiness
hiện chỉ xác nhận PostgreSQL, nên kiểm tra RabbitMQ và MongoDB bằng log và
nghiệp vụ, không suy ra từ readiness.

Mở một tab Terminal riêng:

```sh
kubectl port-forward -n home-farm svc/gateway 3010:8080
```

Qua tab khác:

```sh
curl -fsS http://127.0.0.1:3010/api/v1/health/ready
curl -fsS http://127.0.0.1:3010/api/v1/plots
```

Chạy hai frontend trên máy và đặt các origin sau, sau đó khởi động lại:

- `home-farm` dùng `NEXT_PUBLIC_API_URL=http://127.0.0.1:3010`.
- `home-farm-portal` dùng `NEXT_PUBLIC_HOME_FARM_API_URL=http://127.0.0.1:3010/api/v1`.

## 7. ALB nội bộ và API Gateway

1. Tạo Ingress cho Auto Mode:

```sh
kubectl apply -f deploy/k8s/staging/internal-alb.yaml
kubectl get ingress -n home-farm -w
```

2. Trong **EC2 → Load Balancers**, mở ALB do Ingress tạo. Kiểm tra
   **Scheme = Internal**, đúng VPC, listener HTTP 80 và target group
   có target khỏe. Khi target không khỏe, kiểm tra path
   `/api/v1/health/live` và security group.
3. Trong **API Gateway → VPC Links → Create**, tạo VPC Link V2, chọn hai
   app subnet và security group riêng cho Link. SG Link cần cho phép đi
   tới listener ALB, và SG ALB cần nhận cổng 80 từ Link. Nếu controller tự
   quản lý SG ALB, áp cấu hình ingress theo cách controller hỗ trợ để rule
   giữ qua các lần reconcile. Chờ trạng thái **Available**.
4. **API Gateway → Create API → HTTP API**. Tạo integration loại **Private
   resource → Application Load Balancer**, chọn đúng VPC Link và ARN
   **listener**. Tạo route duy nhất `GET /api/v1/health/ready`. Chọn stage
   `$default` hoặc dùng parameter mapping ghi đè đường dẫn thành
   `$request.path` nếu stage có tên. Bật access logs nếu cần đối chiếu.
5. Lấy Invoke URL, kiểm tra từ Mac:

```sh
curl -fsS 'https://YOUR_API_ID.execute-api.ap-southeast-1.amazonaws.com/api/v1/health/ready'
```

Kỳ vọng JSON `{"status":"ok","database":"postgresql"}`. Giữ các route
đặt hàng, đăng nhập và quản trị qua port-forward trong bài demo này.

## 8. S3 và CloudFront tùy phần trình bày

- **S3 → Create bucket** với tên duy nhất, bật **Block Public Access**.
  Upload một ảnh mẫu được phép công khai dùng làm bằng chứng hạ tầng.
- **CloudFront → Create distribution**. Chọn S3 bucket origin, dùng
  **Origin Access Control** và policy CloudFront cung cấp cho bucket.
  Kiểm tra truy cập qua domain CloudFront.
- Có thể dán URL ảnh CloudFront vào trường media của nhật ký thử. Bản
  staging này chưa cấp signed upload URL hay tự kết nối FCM, và không
  cung cấp quyền xem media riêng tư chỉ bằng một URL CDN công khai.

## 9. Tiêu chí nghiệm thu

1. `kubectl get deployment,pods,svc,ingress -n home-farm` thấy các workload
   riêng và có endpoint gateway.
2. Public health đi qua API Gateway/ALB. Hai frontend local đi qua
   port-forward của EKS.
3. Một đơn đi qua đặt lô, thanh toán mô phỏng, Farmer xác nhận, đăng nhật ký,
   QA và bàn giao. Thử restart Payment hoặc Core rồi đọc lại cùng dữ liệu.
4. MongoDB có document nhật ký/IoT và RabbitMQ có queue/consumer đúng tên.
5. Khi dọn môi trường, lập danh sách các tài nguyên phát sinh phí như
   ALB, EKS, RDS, broker, NAT và Atlas. Nếu cần giữ dữ liệu, xác nhận
   snapshot/backup trước khi quyết định xóa.
