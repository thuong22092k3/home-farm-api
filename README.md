<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

NestJS MVP API cho nền tảng "Trang trại tại nhà": nhận nuôi cây/lô đất, nhật ký canh tác, IoT/AI, thanh toán, thu hoạch, QA/QC và giao nhận D2C.

Tất cả endpoint dùng prefix `api/v1`. Dữ liệu hiện được lưu in-memory và có sẵn tài khoản/ruộng mẫu để frontend tích hợp ngay; lớp lưu trữ có thể được thay bằng PostgreSQL/MongoDB mà không đổi contract controller.

### API groups

- Auth: `/auth/register`, `/auth/login`, `/auth/me`
- Discovery and subscription: `/farms`, `/plots`, `/plans`, `/orders`, `/contracts`
- Payment and farmer wallet: `/payments`, `/farmer-wallet`
- Farming: `/diaries`, `/iot/readings`, `/plots/:id/timeline`, `/plots/:id/yield-forecasts`
- Live and engagement: `/livestreams`, `/interactions`, `/messages`, `/notifications`
- Harvest and fulfillment: `/harvests`, `/quality-checks`, `/shipments`
- After-sales and community market: `/reviews`, `/market-listings`

Các callback VNPay/Momo, kết quả AI, IoT và trạng thái logistics được thiết kế thành endpoint adapter để có thể nối nhà cung cấp thật sau này.

## Diagrams

Xem [logic architecture, ERD, activity, class, sequence và status diagrams](docs/architecture-diagrams.md).

Xem [ma trận API tích hợp Home Farm Portal và phân quyền](docs/portal-api-matrix.md).

### Prototype accounts

- Super Admin: `superadmin@homefarm.vn` / `123456`
- Admin: `admin@homefarm.vn` / `123456`
- Farmer: `farmer@homefarm.vn` / `123456`

Farmer mới đăng ký qua `POST /api/v1/auth/farmer/register` và phải được Admin duyệt. Admin mới chỉ được tạo qua namespace `/api/v1/super-admin`.

## Project setup

```bash
$ bun install
```

## Compile and run the project

```bash
# development
$ bun run start

# watch mode
$ bun run start:dev

# production mode
$ bun run start:prod
```

## Run tests

```bash
# unit tests
$ bun run test

# e2e tests
$ bun run test:e2e

# test coverage
$ bun run test:cov
```

## Deployment

### Sandbox checkout

Set `PAYMENT_SANDBOX_ENABLED=true` on the demo API. No merchant credentials required.
On Vercel, set this variable for Production in the `home-farm-api` project before deploying to `home-farm-api.vercel.app`.
After creating an order, call `POST /api/v1/payments/intents` as the customer
with `orderId` and `provider` (`MOMO`, `VNPAY`, or `MOBILE_BANKING`).
Online methods use a local
simulation with no provider credentials or real transactions.
Resolve the returned `checkoutUrl` against the API origin and open it in the
browser. Treat that URL as private. Scan the QR with a phone camera to open
the demo confirmation page, or continue on the current device. Closing the page
leaves the order pending.
The 15-minute deadline starts when the order reserves the plot.
Expired orders remain available by ID for status checks, are omitted from lists,
and release their reserved plot on the next relevant API request.
For phone testing, set `PAYMENT_SANDBOX_ORIGIN` to the reachable API origin
(for example the computer's LAN address with the API port).

The demo uses the in-memory store, so the order and payment must be handled
by the same running instance. Use a local API for reliable testing.

#### Official MoMo test gateway

Keep `PAYMENT_SANDBOX_ENABLED=true`. Add these backend variables:

- `MOMO_SANDBOX_ENABLED=true`
- `MOMO_PARTNER_CODE`, `MOMO_ACCESS_KEY`, `MOMO_SECRET_KEY` from your MoMo test merchant account
- `MOMO_API_ORIGIN` set to the public HTTPS origin of the running API
- `MOMO_RETURN_URL` set to the HTTPS URL of the frontend orders page

For `MOMO`, open the absolute `checkoutUrl` returned by the API. Refresh order
status after returning. Only a verified MoMo IPN updates the payment status.
For end-to-end testing use one running local API with a public HTTPS tunnel
for the IPN. Separate Vercel instances can lose access to the in-memory
order or payment. Late successful payments require reconciliation.

#### Official VNPay test gateway

Keep `PAYMENT_SANDBOX_ENABLED=true`. Add these backend variables:

- `VNPAY_SANDBOX_ENABLED=true`
- `VNPAY_TMN_CODE` and `VNPAY_HASH_SECRET` from the VNPay test merchant email
- `VNPAY_URL=https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html`
- `VNPAY_API_ORIGIN` set to the public HTTPS origin of the running API
- `VNPAY_FRONTEND_RETURN_URL` set to the public customer checkout URL

Register this public IPN URL in the VNPay Sandbox merchant form:
`https://<api-origin>/api/v1/payments/vnpay/ipn`. The API creates signed
VNPay 2.1.0 checkout URLs and validates HMAC-SHA512 on both IPN and browser
return callbacks. Do not expose `VNPAY_HASH_SECRET` to either frontend.

The demo store is in-memory, so use one long-running API instance or a public
HTTPS tunnel for reliable end-to-end callback testing. A serverless cold start
can lose the pending payment before VNPay calls the IPN URL.

Production is deployed to Vercel as a Node.js serverless function through `api/index.ts`.

Required GitHub environment secrets for the `production` environment:

```text
VERCEL_TOKEN
VERCEL_ORG_ID
VERCEL_PROJECT_ID
```

Pushes to `main` run Quality Check first. A successful check triggers `.github/workflows/deploy-production.yml`, which pulls the linked Vercel project, builds it, and deploys the verified commit to production.

For a manual production deployment from a linked local checkout:

```bash
bun run deploy
```

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

This project is already instrumented. Create a free account at [observe.nestjs.com](https://observe.nestjs.com), add an application, and paste the generated app key and secret into the `ObserveModule.forRoot()` call in `src/app.module.ts`.

The free plan needs no payment details and covers 300,000 events a month. You can also browse the [live demo](https://www.observe-demo.nestjs.com/dashboard) first - the whole dashboard over a busy service's data, with nothing to install.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy the API to Vercel through the serverless entrypoint in `api/index.ts`.
- Auto-instrument your application with [NestJS Observe](https://observe.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).

## Local microservices demo

Start the stack from the backend repository:

```sh
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3003/api/v1/health/ready
```

The PostgreSQL container applies `database/migrations/001-platform.sql` when you
create its volume. If using an existing database without the schema, apply it
before starting the stack:

```sh
docker compose exec -T postgres psql -U homefarm -d homefarm -v ON_ERROR_STOP=1 \
  -f /docker-entrypoint-initdb.d/001-platform.sql
```

The one-off `seed` container loads the local accounts, plots and plans. It exits
successfully and does not overwrite existing records. The Compose stack is for
local demo data. `.env.compose.example` lists its settings. Pass
`--env-file .env.compose` to Compose if you create a local override file.

Both frontends use the single gateway. Restart the frontend dev servers after
setting these values:

| Frontend            | Local setting                                                |
| ------------------- | ------------------------------------------------------------ |
| Customer web        | `NEXT_PUBLIC_API_URL=http://127.0.0.1:3003`                  |
| Farmer/Admin portal | `NEXT_PUBLIC_HOME_FARM_API_URL=http://127.0.0.1:3003/api/v1` |

### Services and events

Each NestJS service has an entry point under `src/apps`, its own container, and
an internal port 3000. They share a Node.js runtime image for this local stack. Nginx exposes
only the gateway on port 3003. Core owns web sign-in, plot reservation, orders and
contracts. Core validates checkout requests before calling Payment. Payment serves checkout pages and MoMo IPN. Farming serves diary and
IoT routes, including the Farmer Portal aliases. Logistics serves harvest, QA
and shipment routes. Notification serves notification and interaction routes
and runs the notification consumer.

Core relays PostgreSQL outbox entries over `homefarm.events`. Payment success
and fulfillment completion are written with their outbox entries in the source
transaction, then Core updates the order from the event. Notification stores
in-app notifications from the same events. Consumers acknowledge after writing,
with deduplication, three retries and a dead-letter queue per consumer.

```sh
docker compose logs --tail=30 core farming notification
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged
docker compose exec mongo mongosh --quiet homefarm_farming --eval 'db.diaries.find({}, {id:1,plotId:1,mediaUrls:1}).limit(3).toArray()'
```

The local stack shares PostgreSQL through the current compatibility layer.
MongoDB holds an asynchronous projection of the diary, media metadata and IoT
records; API reads and writes still run through PostgreSQL so that the existing
farmer/admin dashboards and diary APIs stay consistent. For local testing pass
sample media URLs. S3 uploads, CloudFront and FCM are staging work. Use
`MOMO_SANDBOX_ENABLED=false` for the built-in demo. MoMo's test gateway is
optional and requires separate test credentials and a public HTTPS IPN origin.

RabbitMQ management is at `http://127.0.0.1:15672` with user `homefarm`
and local password `homefarm-local-rabbit`. PostgreSQL is available on
`127.0.0.1:5433`, database/user `homefarm`, schema `home_farm`.

AWS staging setup: see [docs/aws-staging.md](docs/aws-staging.md).

Low-cost demo: see [local Kubernetes, ECR and S3/CloudFront](docs/aws-free-demo.md).

For uploads and fruit counting on Vercel, see the [S3 and ONNX setup](docs/vercel-s3-onnx.md).
If uploads return `503` with `Chưa cấu hình kho ảnh S3.`, check the S3 environment variables in the Home Farm API project and redeploy Production after saving them.

### Đếm quả trong ảnh nhật ký

Backend có thể chạy bản ONNX của CITDET YOLO11m trên CPU. Cài
`python3 -m pip install onnxruntime pillow numpy` trong môi trường Python của
backend, giải nén riêng `best.onnx` từ gói model, rồi cấu hình:

- `FRUIT_COUNT_MODEL_PATH` — đường dẫn tuyệt đối tới `best.onnx`.
- `FRUIT_COUNT_MEDIA_ORIGIN` — origin của URL ảnh do Farmer Portal tạo,
  ví dụ `http://localhost:3001` khi backend chạy trực tiếp cùng máy.
- `FRUIT_COUNT_PYTHON` — đường dẫn tới Python đã cài thư viện, mặc định `python3`.

Với Docker, dùng target `microservices-fruit-count` thay cho `microservices`,
mount model vào container và chọn origin mà container truy cập được.
Bật `FRUIT_COUNT_WORKER=true` trên tiến trình API hoặc Farming chạy liên tục.
Ảnh JPG, PNG hoặc WebP được nhà vườn chọn khi đăng nhật ký cây có múi ở giai đoạn
đậu quả hoặc gần thu hoạch. Nhật ký được lưu trước, worker đếm số quả nhìn thấy
trong ảnh sau. Khách chỉ thấy số đếm sau khi nhà vườn xác nhận ở chi tiết nhật ký.
Với API chạy trên Vercel, tác vụ nền cần một tiến trình Farming chạy liên tục
dùng chung PostgreSQL.

#### Chạy thử cả luồng trên Mac

Đặt ba repo `home-farm`, `home-farm-portal` và `home-farm-api` cạnh nhau.
Mở Terminal của VS Code trong bất kỳ repo nào rồi chạy:

```bash
make dev
```

Lệnh này mở web ở `localhost:3000`, portal ở `localhost:3001` và API ở
`localhost:3003`. API dùng Neon theo `PLATFORM_POSTGRES_URL` hoặc cấu hình kết nối `homefarm-neon` đã dùng cho backup. Chọn cùng database và branch với biến `PLATFORM_POSTGRES_URL` của project API trên Vercel. Khi chạy chung DB, thao tác local cũng thay đổi dữ liệu online. Chạy `make dev DB=memory` để thử trên dữ liệu mẫu, tải ảnh cục bộ và bật YOLO nếu đã cài model và môi trường Python như bên dưới.
Bấm Ctrl+C để dừng ba tiến trình. Nếu cần đổi cổng, truyền `WEB_PORT`,
`PORTAL_PORT` hoặc `API_PORT` cho `make dev`.

##### Cấu hình YOLO và chạy từng tiến trình

Từ thư mục API, tạo môi trường Python và cài công cụ suy luận:

```bash
brew install python@3.13
"$(brew --prefix python@3.13)/bin/python3.13" -m venv .venv-fruit-py313
.venv-fruit-py313/bin/python -m pip install onnxruntime pillow numpy
.venv-fruit-py313/bin/python -c "import onnxruntime, PIL, numpy; print(onnxruntime.__version__)"
npm run build
```

Đặt file CITDET YOLO11m `best.onnx` tải từ gói model của dự án vào
`models/best.onnx`, hoặc thay đường dẫn trong lệnh sau. Terminal API:

```bash
AUTH_JWT_SECRET="$(openssl rand -hex 32)" \
PLATFORM_POSTGRES_URL='' HOMEFARM_SPLIT_MODE=false PORT=3003 \
FRUIT_COUNT_WORKER=true FRUIT_COUNT_PYTHON="$PWD/.venv-fruit-py313/bin/python" \
FRUIT_COUNT_MODEL_PATH="$PWD/models/best.onnx" \
FRUIT_COUNT_MEDIA_ORIGIN=http://localhost:3001 \
bun --no-env-file dist/main.js
```

Cấu hình trên dùng dữ liệu mẫu trong bộ nhớ và mất dữ liệu phiên thử khi tắt API.
Terminal portal, chạy từ repo `home-farm-portal`:

```bash
HOMEFARM_MEDIA_LOCAL=true NEXT_PUBLIC_HOME_FARM_API_URL=http://localhost:3003/api/v1 \
npm run dev -- --port 3001
```

Terminal web khách hàng, chạy từ repo `home-farm`:

```bash
NEXT_PUBLIC_API_URL=http://localhost:3003 npm run dev -- --port 3000
```

1. Đăng nhập Farmer ở `http://localhost:3001/login/farmer` bằng tài khoản demo cục bộ
   `farmer@homefarm.vn` và mật khẩu `123456`. Chọn lô **Bưởi da xanh**.
2. Tạo nhật ký, chọn **Đậu quả**, tải một ảnh rõ quả và chọn **Đếm quả bằng AI**.
   Sau khi gửi, mở nhật ký vừa gửi. Số đếm có thể được sửa hoặc xác nhận ở đây.
3. Để xem nhật ký từ web khách hàng, đăng nhập cục bộ bằng `customer@homefarm.vn`
   và mật khẩu `123456`, tạo đơn thử cho cùng lô và đi qua luồng nhận cây,
   rồi mở nhật ký của lô đó. Có thể kiểm tra trực tiếp response timeline
   của lô mẫu tại `http://localhost:3003/api/v1/plots/plot-demo-pomelo/timeline`.
4. Thử thêm nhật ký **Ra hoa**. Khách thấy ảnh và giai đoạn cây, không có số đếm.
   Nếu model bị lỗi, nhật ký vẫn tồn tại và Farmer có thể thử lại hoặc xác nhận
   số đếm thủ công.

Chế độ ảnh local dùng thư mục tạm của máy và chỉ hoạt động trên portal chạy
development qua localhost. Dùng đúng `localhost` khi mở portal để URL ảnh
khớp cấu hình API.
