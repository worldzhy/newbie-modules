# ADR-101: backend-monitor 业务关注点（SDK 声明 → 告警 → 按路由标签分流通知）

状态：已采纳（D2 的存储与端口转发、D4 的同步端口适配器部分由 ADR-102 取代）
日期：2026-12-26
更新：2026-12-26 — 已落地（newbie-modules `944af855`，devbie `f4bf5649` 发布 `@devbie/backend-monitor-sdk@1.6.0`，nightwatch-backend `2c55fcce` 装配 + 迁移 `20261226100000_backend_monitor_custom_concerns`，nightwatch-frontend `ff60d51d`）
Superseded by: ADR-102（2026-12-27，关注点事件改为落 ClickHouse 并由宿主定时 job 轮询消费）
归属注记：本决策治理 `packages/modules/backend-monitor` 的 ingest 契约（可选 `concerns` 事件面与关注点端口）、采集端 `@devbie/backend-monitor-sdk`（真源在 devbie `packages/backend-monitor-sdk`，契约的客户端实现随本 ADR 同步修改，不另立 ADR）、通知域的路由标签契约（`routingLabels`）与群订阅匹配契约；nightwatch-backend / nightwatch-frontend 侧的关注点目录、告警适配、群订阅与界面是宿主层实施，沿用本 ADR，不另立宿主 ADR（群绑定与推送仍归宿主 `src/application`，ADR-090/091 不变）。

## 背景

客户需求：业务代码有若干关注点 X / Y / Z，希望 X 发生时通知群 1、Y 发生时通知群 2、Z 发生时通知群 3。关注点由业务方直接通过 SDK 声明，不要求业务方预先在平台注册。盘点现状：

1. **SDK 无业务自声明入口**：只自动采集 HTTP 请求与异常，业务事件（下单失败、对账差异等）无法进入平台。
2. **告警源必须是代码注册的固定集合**：`AlertSourceRegistryService` 拒绝未注册源，没有承载任意关注点的通用家族。
3. **通知 key 必须是代码声明的固定集合**：`NotificationRegistryService` 与 `NotificationSetting` 要求每个通知 key 提前声明，任意关注点没法逐 key 声明。
4. **群推送是目标级广播**：`ChatPushService` 向 `targetId` 下全部 `NotificationChatBinding` 推送（ADR-090），绑定没有订阅维度，群无法只收自己关心的关注点。

约束：

- 业务方调用要足够简单：一次调用只传关注点 key 即可；恢复用单独方法。
- 默认行为不变：不配置订阅时，关注点告警与现有告警一样广播给项目已绑定的群。
- 协议扩展向后兼容：新字段全部可选；旧 SDK 对新模块、新 SDK 对旧模块均不得破坏请求/错误采集。
- 模块本身不依赖 alert-center / notification-center，保持可复制装配（宿主通过端口接线）。

## 候选方案

- **A. 模块内置阈值规则引擎**：按关注点做窗口聚合 / 阈值判断（类似 error spike），能覆盖“N 次才告警”，但配置重、无法自然表达“每次发生即通知”，且要自建规则表。
- **B. SDK 声明关注点 + ingest 接收 + 告警生命周期 + 通用通知模板 + 群订阅路由**（选定）：复用现有队列、告警状态机、提醒节奏、通知投递与群绑定，只在四处开口。
- **C. 独立 webhook / 第三方 Alertmanager**：脱离现有告警中心、通知中心与群绑定，运营面分裂，不选。

**整体分层原则**：告警中心、通知中心、群绑定保持三个有界上下文，不合并成一个大模块；三者通过同一套 **routing labels（路由标签）** 契约串联——告警是入口（生命周期），通知是策略与记录（是否外发、渲染什么），群绑定是出口（发给谁）。路由标签的命名与流向统一为：

```
alert.labels["routing.<name>"]
  → NotifyInput.routingLabels[<name>]
  → DeliveryCondition.routingLabels / NotificationRecord.routingLabels
  → PushRoutingLabels { notificationKey, routingLabels }
  → NotificationChatBinding.subscriptions
```

## 决策

### D1 SDK 接口（devbie `@devbie/backend-monitor-sdk`）

顶层导出两个函数，走现有 reporter 队列与批量 ingest（复用有界队列、重试、`droppedEvents` / `failedBatches` 自观测），监控未启动或已停止时静默 no-op、永不抛错：

```ts
reportConcern({ key, message?, severity?, data? });
resolveConcern({ key });
```

- **单参数对象**：`key` 必填，`message` / `severity` / `data` 可选；不提供位置重载。
- **`key` 即身份**：命名约定 `<domain>.<event>`（如 `order.payment.failed`），小写字母/数字与 `._-`，总长 ≤ 200。不要求启动期注册，任意 key 直接可用。
- **`severity`**：取告警/通知领域五级 `info | low | medium | high | critical`；归生产方所有（ADR-062），SDK 省略时自动填 `medium` 再入队，不依赖服务端目录配置。
- **枚举导出**：SDK 顶层同时导出 `CONCERN_SEVERITIES`（运行时常量数组）、`ConcernSeverity`（联合类型）与 `isConcernSeverity` 守卫，业务方可直接 `import { CONCERN_SEVERITIES, type ConcernSeverity } from "@devbie/backend-monitor-sdk"`。词表在 SDK 内本地定义、不跨包导入（零依赖约束，与 ADR-062 通知域自持词表同口径）。
- **`message`**：可选人类可读说明（≤ 4096）。省略时服务端以关注点 key / 展示名兜底。
- **`data`**：可选浅层键值对象（string / number / boolean / null），序列化后 ≤ 8192 字节，超限由 SDK 截断或省略；键直接作为通知模板变量，约定保留 `data.link` 作为通知点击跳转链接（不单独设 `link` 字段）。
- **恢复**：`resolveConcern({ key })` 触发 `resolved` 生命周期；主接口不暴露 `state` 字段。

### D2 ingest 协议（`packages/modules/backend-monitor`）

`POST /backend-monitor/ingest` 的 `CreateBackendMonitorIngestDto` 增加可选 `concerns?: BackendMonitorConcernEventDto[]`（长度上限沿用 `INGEST_BATCH_LIMIT`）：

| 字段       | 必填 | 说明                                        |
| ---------- | ---- | ------------------------------------------- |
| `key`      | 是   | 关注点 key，≤ 200，`^[a-z0-9][a-z0-9._-]*$` |
| `state`    | 否   | `firing`（默认）/ `resolved`                |
| `severity` | 否   | 五级枚举；缺省按 `medium` 处理              |
| `message`  | 否   | ≤ 4096                                      |
| `data`     | 否   | 浅层键值对象，序列化后 ≤ 8192 字节          |

- “至少一个事件数组非空”放宽为 `requests / errors / concerns` 任一非空；批级 `env / instanceId / appVersion / runtime` 不变。
- 本期**不写 ClickHouse**：告警生命周期行（occurrences、提醒、恢复）就是持久事实；关注点明细 / 趋势以后需要再另立表。
- 模块新增可选端口 `BACKEND_MONITOR_CONCERN_SINK`（interface `BackendMonitorConcernSink.handle(event, context)`，`context` 含 `applicationId / installationId / env / instanceId / appVersion`）：ingest 校验通过后按数组顺序逐条 `await` 交给端口；端口未绑定时接受批次并忽略关注点。端口实现负责把 `applicationId` 映射到项目、目录 upsert 与告警 raise/resolve。
- 兼容性：旧服务端（无 `concerns` 字段）收到纯关注点批次时，因 `requests/errors` 皆空返回 400，SDK 记为 `failedBatches`；随模块与 SDK 同版本发布消除。旧 SDK 对新模块无影响。

### D3 告警与通知（路由标签契约）

**告警源**：沿用既有 `backend-monitor` 源，新增 definition `custom-concern`（展示名「Custom Concern」）。告警 `alertKey` = 关注点 key，`scopeId` = 应用所属项目；`firing` → `AlertCenterService.raise()`，`resolved` → `resolve()`。重复 occurrence 由 alert-center 生命周期累加 `occurrences`，不重复打扰；提醒节奏沿用 `backend-monitor` 源设置，`raise()` 不传 `repeatIntervalMinutes`。

**告警 labels 约定**：`alert-center` 的 `labels: Record<string, string>` 保持单张表、零 schema 变更。展示/模板选择键沿用既有保留键（`notificationKey`、`subjectDisplayName`、`subjectKey`、`standardKey`）；**路由标签**统一使用 `routing.<name>` 前缀携带，例如：

```ts
labels: {
  notificationKey: "backend.custom-concern",
  subjectDisplayName: "支付回调失败",
  subjectKey: "order.payment.failed",
  "routing.concernKey": "order.payment.failed",
}
```

- `notificationKey` 为内建保留键，不重复放进 `routing.*`；它同时参与通知模板选择与订阅匹配。
- `data` 写展示上下文：`concernKey`、`concernName`、`concernMessage`、`link`、`projectName`、`applicationName`（系统字段覆盖业务透传的同名键）。

**告警 → 通知**：`AlertNotificationAdapter` 通用剥离 `routing.` 前缀，生成 `NotifyInput.routingLabels`：

```ts
// labels["routing.concernKey"] = "order.payment.failed"
routingLabels: {
  concernKey: "order.payment.failed";
}
```

**通知域字段统一为 `routingLabels`**（不再使用 `tags`）：

- `NotifyInput.routingLabels?: Record<string, string>`：键 `[a-zA-Z0-9._-]{1,64}`、值非空字符串 ≤ 200，最多 20 项；`notificationKey` 是保留键，禁止作为 routingLabels 键；非法返回 400。
- `DeliveryLabels.routingLabels`、`DeliveryCondition.routingLabels`：既有 `tags` 字段更名；投递规则条件按精确键值匹配（如 `routingLabels: { concernKey: "order.payment.failed" }` → `suppress` / `deliver`）。既有存储规则 JSON 中的 `tags` 键由迁移改写为 `routingLabels`。
- `NotificationRecord.routingLabels`（新增 `Json?` 列）：留存路由标签，供投递解释、模拟器回放（`labelsFromRecord` / `labelsFromInput`）使用；旧数据为 null。
- 通知 key：新增 `backend.custom-concern`（`kind: "alert"`，firing/recovered 模板渲染 `{{concernName}}` / `{{concernMessage}}` / `{{link}}` 等）；仅此一个通用 key，不为关注点逐个声明通知。
- 现有 `NotificationDeliveryRule` 的 `notificationKey` / `severityAtLeast` / `projectIds` / `routingLabels` 条件全部生效；`NotificationSetting` 的 `backend.custom-concern` 总开关作用于全部关注点。

### D4 关注点目录与群订阅路由（宿主层）

**关注点目录**（宿主表 `CustomConcern`，application schema，按 `(projectId, key)` 唯一）只承担“发现 + 接入开关”：

| 字段                         | 说明                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `projectId`                  | 项目                                                                           |
| `key`                        | 关注点 key                                                                     |
| `displayName`                | 首次发现默认 = key，可改                                                       |
| `enabled`                    | 默认 true；false = 停止接入（不再 raise，并在关闭时 resolve 现有 firing 告警） |
| `firstSeenAt` / `lastSeenAt` | 发现与最近出现时间（`lastSeenAt` 条件更新节流，避免每事件写库）                |

目录不存 `defaultSeverity`（严重级别归生产方）与 `repeatMinutes`（提醒节奏归告警源设置）；静音由投递规则 `routingLabels` suppress 承担。

- **端口适配器**：每次事件 upsert（刷新 `lastSeenAt`，不覆盖运营者改过的字段）；`enabled=false` 忽略；`firing` → `raise()`（labels/data 见 D3）；`resolved` → `resolve()`。单条失败记录日志，不影响同批其他事件与已写入的请求/错误日志。
- **管理接口与界面**：宿主提供 `GET /custom-concerns?projectId=` 与 `PATCH /custom-concerns/:id`（仅 `displayName` / `enabled`）；虚拟权限资源 `CustomConcern` 加入 Alert Center 权限组；UI 卡片置于 `/alert-center/settings`。
- **群订阅路由**：`NotificationChatBinding.subscriptions Json?`，类型 `Record<string, string[]>`（键 = 路由标签键或内建 `notificationKey`，值列表命中其一即可；跨键 AND）：
  - `null` / `{}` = 接收全部（兼容现状）。
  - 非空时按 `PushRoutingLabels { notificationKey, routingLabels? }` 匹配：`notificationKey` 取内建键，其余键查 `routingLabels`；缺标签即不命中。
  - 例：`{ concernKey: ["order.payment.failed"] }` 只接收该关注点通知。
  - 校验：≤ 10 个键、每键 ≤ 100 个值、单值 ≤ 200 字符，去空去重；空数组合法化为 null。
  - 仅允许项目绑定（`targetId != null`）配置；系统绑定提交 subscriptions 返回 400，系统推送端口不变。
  - 写入口只有 `PATCH /notification-chat-bindings/:id`（`NotificationChatBinding:Update`，Chat Bindings 权限组天然覆盖）；`POST /notification-chat-bindings` 只建立绑定（默认接收全部），不接受 subscriptions；PATCH 写审计事件。
  - `ChatPushService.push` 入参增加 `labels?: PushRoutingLabels`，取回绑定后按 `matchesBindingSubscription` 过滤；`ProjectNotificationPushService` 传 `labels: { notificationKey: input.notificationKey, routingLabels: input.routingLabels }`。
  - Chat Bindings 页面为项目绑定提供订阅编辑（列表读取走 `GET /notification-chat-bindings/concern-options?projectId=`，权限 `NotificationChatBinding:List`，不要求 Alert Center 权限）；系统绑定不展示订阅入口。
  - 匹配规则：空订阅恒真；有订阅但无 labels 恒假；其余逐键要求推送标签值存在且命中允许值列表。

## 跨宿主 / 演进检验（registry 模块设计必填）

| 维度         | 框架层（registry 模块 / devbie SDK 契约）                                                                                                      | 宿主层（nightwatch-backend / frontend 实施）                                                            |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| ingest / SDK | `concerns[]` DTO 与校验、`BACKEND_MONITOR_CONCERN_SINK` 端口、SDK `reportConcern` / `resolveConcern` / 枚举导出                                | 端口适配器：installation→application→project 映射、目录 upsert、`raise` / `resolve`                     |
| 告警源与标签 | 源 key 沿用 `backend-monitor`，definition `custom-concern`；`routing.*` 前缀约定                                                               | `AlertSourceRegistrar` 增加 definition；`AlertNotificationAdapter` 剥离 `routing.` 生成 `routingLabels` |
| 通知域       | `NotifyInput.routingLabels`、`DeliveryLabels.routingLabels`、`DeliveryCondition.routingLabels`、`NotificationRecord.routingLabels`；模拟器支持 | `backend.custom-concern` 模板声明；告警 data 上下文拼装；规则编辑与模拟器 UI                            |
| 群路由       | 通知域只透传 `routingLabels`，不感知群绑定                                                                                                     | `NotificationChatBinding.subscriptions`、匹配纯函数、`ChatPushService` 过滤、PATCH 端点、绑定订阅 UI    |
| 目录与界面   | 模块不存目录（无业务词汇、无 alert 依赖）                                                                                                      | `CustomConcern` 表 / 管理端点 / 告警中心设置页卡片、i18n                                                |

- 字段全部是通用词汇（concern key、severity、message、data、routing labels），无宿主业务实体或枚举。
- 不推翻任何既有 ADR：ADR-097/099/100 的采集与查询契约不变，ADR-062 的生产方拥有 severity 不变，ADR-065 告警生命周期不变，ADR-090/091 群推送通道不变（仅给绑定加订阅维度）。
- 其他宿主按同一 DTO 与端口即可接入自定义关注点；不接端口时行为与旧版一致。

## 影响

**更容易**：业务方一行 `reportConcern({ key })` 进入告警与通知链路；新增关注点零平台代码改动；按关注点分流只需在群绑定设置订阅；投递规则可按 `routingLabels` 精确到单个关注点；`routing.*` 前缀可扩展新维度，无需改 alert-center 表结构。

**更难 / 后续工作**：

1. **源级设置共享**：告警源级暂停/默认节奏作用于整个 `backend-monitor` 源，与 `error-spike` 共享；单关注点静音由投递规则承担，未来若要按关注点暂停生命周期再扩展 alert-center 的 definition 级覆盖。
2. **通知总开关粒度变粗**：`backend.custom-concern` 是一个 notification key，`NotificationSetting` 开关覆盖全部关注点；单关注点由投递规则与群订阅兜底。
3. **无明细存储**：关注点只留告警生命周期，不做逐次 occurrence 明细 / 趋势查询；有需求再加 ClickHouse 表与聚合端点。
4. **旧服务端过渡**：新 SDK 对未升级服务端上报纯关注点批次会被 400 拒收（计入 `failedBatches`），发布顺序应模块/后端先于业务方 SDK 升级。
