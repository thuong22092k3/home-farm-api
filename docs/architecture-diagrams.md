# Home Farm Architecture and Domain Diagrams

Các sơ đồ dưới đây mô tả kiến trúc mục tiêu và luồng nghiệp vụ của nền tảng Trang trại tại nhà. Mermaid được GitHub, GitLab và nhiều extension VS Code hỗ trợ trực tiếp.

## 1 Logic architecture

```mermaid
flowchart TB
    subgraph Clients[Client applications]
        UA[User App<br/>React Native]
        FA[Farmer App<br/>React Native]
        WP[Admin and Farmer Portal<br/>Next.js]
        DEV[IoT devices]
    end

    CDN[CloudFront CDN]
    GW[API Gateway<br/>Authentication Rate limiting]

    subgraph Backend[NestJS services]
        AUTH[Auth Service]
        COM[Commerce Service]
        FARM[Farming Diary Service]
        PAY[Payment Service]
        LOG[Logistics Service]
        NOTI[Notification Service]
        MEDIA[Media Service]
        IOT[IoT Ingestion Service]
    end

    subgraph Async[Asynchronous processing]
        MQ[RabbitMQ]
        AI[AI Service<br/>Python FastAPI]
        PUSH[FCM Worker]
        IMG[Media Worker]
    end

    subgraph Data[Data infrastructure]
        PG[(PostgreSQL)]
        MONGO[(MongoDB)]
        REDIS[(Redis)]
        S3[(S3 Object Storage)]
        MQTT[MQTT Broker]
    end

    UA --> CDN --> GW
    FA --> CDN
    WP --> CDN
    GW --> AUTH
    GW --> COM
    GW --> FARM
    GW --> PAY
    GW --> LOG
    GW --> NOTI
    GW --> MEDIA

    AUTH --> PG
    COM --> PG
    PAY --> PG
    LOG --> PG
    FARM --> MONGO
    FARM --> PG
    MEDIA --> S3
    AUTH --> REDIS
    COM --> REDIS

    DEV --> MQTT --> IOT
    IOT --> MONGO
    IOT --> MQ
    FARM --> MQ
    PAY --> MQ
    LOG --> MQ
    MQ --> AI
    MQ --> PUSH
    MQ --> IMG
    AI --> MONGO
    PUSH --> UA
    PUSH --> FA
    IMG --> S3
```

## 2 Entity relationship diagram

```mermaid
erDiagram
    USER {
        uuid id PK
        string name
        string email UK
        string passwordHash
        enum role
        datetime createdAt
    }

    FARM {
        uuid id PK
        uuid farmerId FK
        string name
        string region
        decimal latitude
        decimal longitude
    }

    PLOT {
        uuid id PK
        uuid farmId FK
        string cropType
        string season
        decimal price
        enum status
        datetime expectedHarvestAt
    }

    SERVICE_PLAN {
        uuid id PK
        string name
        enum type
        int durationMonths
        decimal priceMultiplier
        decimal minimumYieldKg
    }

    ORDER {
        uuid id PK
        uuid customerId FK
        uuid plotId FK
        uuid planId FK
        decimal total
        enum status
        enum fulfillmentMethod
    }

    PAYMENT {
        uuid id PK
        uuid orderId FK
        enum provider
        decimal amount
        enum status
        string providerReference
    }

    ADOPTION_CONTRACT {
        uuid id PK
        uuid orderId FK
        uuid customerId FK
        uuid plotId FK
        enum status
        datetime seasonStartedAt
        string certificateName
    }

    DIARY_ENTRY {
        uuid id PK
        uuid plotId FK
        uuid farmerId FK
        string activityType
        string description
        datetime occurredAt
        enum aiAnalysisStatus
    }

    MEDIA_ASSET {
        uuid id PK
        uuid diaryEntryId FK
        enum type
        string objectKey
        string contentType
        enum status
    }

    IOT_READING {
        uuid id PK
        uuid plotId FK
        uuid deviceId FK
        float temperature
        float soilMoisture
        float humidity
        datetime measuredAt
    }

    HARVEST {
        uuid id PK
        uuid orderId FK
        decimal actualYieldKg
        enum status
        datetime harvestedAt
    }

    QUALITY_CHECK {
        uuid id PK
        uuid harvestId FK
        uuid inspectorId FK
        enum result
        string reportUrl
    }

    SHIPMENT {
        uuid id PK
        uuid orderId FK
        enum method
        enum status
        string trackingCode
        datetime deliveredAt
    }

    REVIEW {
        uuid id PK
        uuid orderId FK
        uuid customerId FK
        int rating
        int npsScore
        string comment
    }

    USER ||--o{ FARM : manages
    FARM ||--o{ PLOT : contains
    USER ||--o{ ORDER : places
    PLOT ||--o{ ORDER : selected_for
    SERVICE_PLAN ||--o{ ORDER : applies_to
    ORDER ||--o{ PAYMENT : has
    ORDER ||--o| ADOPTION_CONTRACT : activates
    PLOT ||--o{ DIARY_ENTRY : records
    USER ||--o{ DIARY_ENTRY : writes
    DIARY_ENTRY ||--o{ MEDIA_ASSET : includes
    PLOT ||--o{ IOT_READING : produces
    ORDER ||--o| HARVEST : fulfills
    HARVEST ||--o{ QUALITY_CHECK : inspected_by
    ORDER ||--o| SHIPMENT : delivered_by
    ORDER ||--o| REVIEW : receives
    USER ||--o{ REVIEW : writes
```

## 3 Activity diagram

```mermaid
flowchart TD
    START([Bắt đầu]) --> DISCOVER[Khách hàng tìm kiếm và lọc lô cây]
    DISCOVER --> SELECT[Chọn lô và gói dịch vụ]
    SELECT --> AVAILABLE{Lô còn trống?}
    AVAILABLE -- Không --> DISCOVER
    AVAILABLE -- Có --> RESERVE[Giữ lô và tạo đơn]
    RESERVE --> PAY[Thanh toán VNPay hoặc MoMo]
    PAY --> PAID{Thanh toán thành công?}
    PAID -- Không --> RETRY{Thử lại?}
    RETRY -- Có --> PAY
    RETRY -- Không --> CANCEL[Huỷ đơn và giải phóng lô]
    CANCEL --> END([Kết thúc])
    PAID -- Có --> FARMER_CONFIRM[Nông dân xác nhận đơn]
    FARMER_CONFIRM --> CONTRACT[Kích hoạt hợp đồng và chứng nhận]
    CONTRACT --> GROW[Canh tác và chăm sóc]
    GROW --> UPDATE[Nhật ký ảnh video và dữ liệu IoT]
    UPDATE --> AI[AI phân tích sinh trưởng và sâu bệnh]
    AI --> ALERT{Có cảnh báo?}
    ALERT -- Có --> TREAT[Nông dân kiểm tra và xử lý]
    TREAT --> UPDATE
    ALERT -- Không --> READY{Đến kỳ thu hoạch?}
    READY -- Chưa --> UPDATE
    READY -- Có --> HARVEST[Thu hoạch]
    HARVEST --> QA[Kiểm định QA QC]
    QA --> PASSED{Đạt kiểm định?}
    PASSED -- Không --> REMEDY[Xử lý bồi hoàn hoặc sản phẩm thay thế]
    REMEDY --> END
    PASSED -- Có --> METHOD{Hình thức nhận}
    METHOD -- Giao tận nhà --> DELIVERY[Đóng gói và giao chuỗi lạnh]
    METHOD -- Tự thu hoạch --> PICKUP[Đặt lịch tham quan và tự hái]
    DELIVERY --> COMPLETE[Hoàn tất đơn và ghi nhận doanh thu]
    PICKUP --> COMPLETE
    COMPLETE --> REVIEW[Đánh giá CSAT NPS]
    REVIEW --> SURPLUS{Có nông sản dư?}
    SURPLUS -- Có --> MARKET[Đăng lên chợ cư dân]
    SURPLUS -- Không --> END
    MARKET --> END
```

## 4 Domain class diagram

```mermaid
classDiagram
    class User {
        +UUID id
        +String name
        +String email
        +Role role
        +registerDeviceToken()
        +receiveNotification()
    }

    class Customer {
        +discoverPlots()
        +placeOrder()
        +trackCrop()
        +reviewOrder()
    }

    class Farmer {
        +confirmOrder()
        +createDiaryEntry()
        +startLivestream()
        +requestPayout()
    }

    class Farm {
        +UUID id
        +String name
        +String region
        +Certification[] certifications
    }

    class Plot {
        +UUID id
        +String cropType
        +PlotStatus status
        +Money price
        +reserve()
        +adopt()
        +release()
    }

    class ServicePlan {
        +PlanType type
        +int durationMonths
        +Decimal priceMultiplier
        +calculatePrice()
    }

    class Order {
        +UUID id
        +OrderStatus status
        +Money total
        +FulfillmentMethod fulfillmentMethod
        +confirmPayment()
        +confirmByFarmer()
        +complete()
        +cancel()
    }

    class Payment {
        +PaymentProvider provider
        +PaymentStatus status
        +Money amount
        +succeed()
        +fail()
        +refund()
    }

    class AdoptionContract {
        +ContractStatus status
        +Date seasonStartedAt
        +String certificateName
        +activate()
        +complete()
    }

    class DiaryEntry {
        +String activityType
        +String description
        +Date occurredAt
        +MediaAsset[] media
        +requestAIAnalysis()
    }

    class IoTReading {
        +float temperature
        +float soilMoisture
        +float humidity
        +Date measuredAt
    }

    class Harvest {
        +Decimal actualYieldKg
        +HarvestStatus status
        +submitForInspection()
    }

    class QualityCheck {
        +QualityResult result
        +String reportUrl
        +approve()
        +reject()
    }

    class Shipment {
        +FulfillmentMethod method
        +ShipmentStatus status
        +String trackingCode
        +dispatch()
        +deliver()
    }

    User <|-- Customer
    User <|-- Farmer
    Farmer "1" --> "0..*" Farm : manages
    Farm "1" *-- "1..*" Plot : contains
    Customer "1" --> "0..*" Order : places
    Order "1" --> "1" Plot : reserves
    Order "1" --> "1" ServicePlan : uses
    Order "1" *-- "0..*" Payment : payments
    Order "1" *-- "0..1" AdoptionContract : contract
    Plot "1" *-- "0..*" DiaryEntry : timeline
    Plot "1" *-- "0..*" IoTReading : telemetry
    Order "1" *-- "0..1" Harvest : harvest
    Harvest "1" *-- "0..*" QualityCheck : checks
    Order "1" *-- "0..1" Shipment : fulfillment
```

## 5 Order sequence diagram

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant APP as User App
    participant API as API Gateway
    participant COM as Commerce Service
    participant DB as PostgreSQL
    participant PAY as Payment Service
    participant PSP as VNPay or MoMo
    participant MQ as RabbitMQ
    participant NOTI as Notification Service
    actor F as Farmer

    C->>APP: Chọn lô và gói dịch vụ
    APP->>API: POST /orders
    API->>COM: createOrder()
    COM->>DB: Transaction lock plot and create order
    DB-->>COM: Order PENDING_PAYMENT
    COM-->>APP: Order and total

    APP->>API: POST /payments/intents
    API->>PAY: createPaymentIntent()
    PAY->>PSP: Tạo payment URL
    PSP-->>PAY: Checkout URL
    PAY-->>APP: Redirect information
    C->>PSP: Xác nhận thanh toán
    PSP->>PAY: Signed webhook SUCCESS
    PAY->>DB: Payment SUCCEEDED and Order PAID
    PAY->>MQ: payment.succeeded
    MQ->>NOTI: Push payment confirmation
    NOTI-->>C: Thanh toán thành công
    NOTI-->>F: Có đơn hàng mới

    F->>API: PATCH /orders/{id}/confirm
    API->>COM: confirmOrder()
    COM->>DB: Plot ADOPTED and Order CONFIRMED
    F->>API: POST /contracts/{orderId}/activate
    API->>COM: activateContract()
    COM->>DB: Contract ACTIVE and Order GROWING
    COM->>MQ: season.started
    MQ->>NOTI: Send certificate and season notification
    NOTI-->>C: Vụ mùa đã được khởi tạo
```

## 6 Status diagrams

### 6.1 Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT: Tạo đơn và giữ lô
    PENDING_PAYMENT --> PAID: Webhook thanh toán thành công
    PENDING_PAYMENT --> CANCELLED: Hết hạn hoặc khách huỷ
    PAID --> CONFIRMED: Nông dân xác nhận
    PAID --> REFUNDED: Hoàn tiền
    CONFIRMED --> GROWING: Kích hoạt hợp đồng
    GROWING --> HARVESTED: Ghi nhận thu hoạch
    HARVESTED --> FULFILLING: QA đạt và tạo giao nhận
    HARVESTED --> COMPENSATION_REQUIRED: QA không đạt
    FULFILLING --> COMPLETED: Đã giao hoặc tự hái
    FULFILLING --> DELIVERY_FAILED: Giao thất bại
    DELIVERY_FAILED --> FULFILLING: Lên lịch giao lại
    COMPENSATION_REQUIRED --> REFUNDED: Hoàn tiền
    COMPENSATION_REQUIRED --> GROWING: Cấp lô hoặc mùa vụ thay thế
    CANCELLED --> [*]
    REFUNDED --> [*]
    COMPLETED --> [*]
```

### 6.2 Plot lifecycle

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE: Khởi tạo lô
    AVAILABLE --> RESERVED: Khách tạo đơn
    RESERVED --> AVAILABLE: Hết thời gian thanh toán hoặc huỷ
    RESERVED --> ADOPTED: Thanh toán và nông dân xác nhận
    ADOPTED --> GROWING: Bắt đầu vụ mùa
    GROWING --> READY_TO_HARVEST: Đạt độ trưởng thành
    READY_TO_HARVEST --> HARVESTED: Thu hoạch
    HARVESTED --> AVAILABLE: Chuẩn bị vụ mới
    AVAILABLE --> INACTIVE: Tạm dừng khai thác
    INACTIVE --> AVAILABLE: Mở lại lô
```

### 6.3 Payment lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING: Tạo payment intent
    PENDING --> SUCCEEDED: Webhook hợp lệ
    PENDING --> FAILED: Nhà cung cấp từ chối
    PENDING --> EXPIRED: Quá thời gian
    FAILED --> PENDING: Tạo lần thanh toán mới
    SUCCEEDED --> REFUND_PENDING: Yêu cầu hoàn tiền
    REFUND_PENDING --> REFUNDED: Hoàn tiền thành công
    REFUND_PENDING --> REFUND_FAILED: Hoàn tiền thất bại
    REFUND_FAILED --> REFUND_PENDING: Thử lại
    EXPIRED --> [*]
    REFUNDED --> [*]
    SUCCEEDED --> [*]: Không hoàn tiền
```

## Diagram ownership

- Logic architecture: kiến trúc mục tiêu khi triển khai cloud; code hiện tại vẫn là modular monolith.
- ERD: nền tảng cho Prisma schema và migration PostgreSQL/MongoDB.
- Activity: luồng nghiệp vụ end-to-end của khách hàng và nông dân.
- Class: aggregate và hành vi domain, không phải ánh xạ một-một với controller.
- Sequence: luồng đặt lô, thanh toán và kích hoạt vụ mùa.
- Status: nguồn chuẩn để kiểm tra transition trong service thay vì cập nhật trạng thái tuỳ ý.
