# ADR-101: backend-monitor 业务关注点（SDK 声明 → 告警 → 按关注点分流通知）

状态：提议中
日期：2026-12-26
归属注记：本决策治理 registry 模块 `packages/modules/backend-monitor` 的 ingest 契约（新增可选 `concerns` 事件面与关注点端口）、采集端 `@devbie/backend-monitor-sdk`（真源在 devbie `packages/backend-monitor-sdk`，契约的客户端实现随本 ADR 同步修改，不另立 ADR），以及通知域用于分流路由的可选标签透传。nightwatch-backend / nightwatch-frontend 侧的关注点目录、告警适配、群订阅与界面是宿主层实施，沿用本 ADR，不另立宿主 ADR（群绑定与推送仍归宿主 `src/application`，ADR-090/091 不变）。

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

## 决策

### D1 SDK 接口（devbie `@devbie/backend-monitor-sdk`）

顶层导出两个函数，走现有 reporter 队列与批量 ingest（复用有界队列、重试、`droppedEvents` / `failedBatches` 自观测），监控未启动或已停止时静默 no-op、永不抛错：

```ts
reportConcern({ key, message?, severity?, data? });
resolveConcern({ key });
```

- **单参数对象**：`key` 必填，`message` / `severity` / `data` 可选；不再提供 `(key, message?)` 之类的位置重载。
- **`key` 即身份**：命名约定 `<domain>.<event>`（如 `order.payment.failed`），小写字母/数字与 `._-`，总长 ≤ 200。不要求启动期注册，任意 key 直接可用。
- **`severity`**：取告警/通知领域五级 `info | low | medium | high | critical`；省略时不传，由服务端按关注点目录配置、再退回 `medium`（保证目录默认级别可覆盖 SDK 缺省）。
- **枚举导出**：SDK 顶层同时导出 `CONCERN_SEVERITIES`（运行时常量数组）、`ConcernSeverity`（联合类型）与 `isConcernSeverity` 守卫，业务方可直接 `import { CONCERN_SEVERITIES, type ConcernSeverity } from "@devbie/backend-monitor-sdk"` 获得类型提示与运行时枚举。词表在 SDK 内本地定义、不跨包导入（零依赖约束，与 ADR-062 通知域自持词表同口径），服务端 DTO 用同一组五值校验。
- **`message`**：可选人类可读说明（≤ 4096）。省略时服务端按 key 渲染。
- **`data`**：可选浅层键值对象（string / number / boolean / null），序列化后 ≤ 8192 字节，超限由 SDK 截断或省略；键直接作为通知模板变量，约定保留 `data.link` 作为通知点击跳转链接（不单独设 `link` 字段）。
- **恢复**：`resolveConcern({ key })` 触发 `resolved` 生命周期；不在主接口暴露 `state` 字段。

### D2 ingest 协议（`packages/modules/backend-monitor`）

`POST /backend-monitor/ingest` 的 `CreateBackendMonitorIngestDto` 增加可选 `concerns?: BackendMonitorConcernEventDto[]`（长度上限沿用 `INGEST_BATCH_LIMIT`）：

| 字段       | 必填 | 说明                                        |
| ---------- | ---- | ------------------------------------------- |
| `key`      | 是   | 关注点 key，≤ 200，`^[a-z0-9][a-z0-9._-]*$` |
| `state`    | 否   | `firing`（默认）/ `resolved`                |
| `severity` | 否   | 五级枚举，缺省由目录/默认值决定             |
| `message`  | 否   | ≤ 4096                                      |
| `data`     | 否   | 浅层键值对象，序列化后 ≤ 8192 字节          |

- “至少一个事件数组非空”放宽为 `requests / errors / concerns` 任一非空；批级 `env / instanceId / appVersion / runtime` 不变。
- 本期**不写 ClickHouse**：告警生命周期行（occurrences、提醒、恢复）就是持久事实；关注点明细 / 趋势以后需要再另立表。
- 模块新增可选端口 `BACKEND_MONITOR_CONCERN_SINK`（interface `BackendMonitorConcernSink.handle(event, context)`，`context` 含 `applicationId / installationId / env / instanceId / appVersion`）：ingest 校验通过后按数组顺序逐条 `await` 交给端口；端口未绑定时接受批次并忽略关注点（该宿主未启用此能力）。端口实现负责把 `applicationId` 映射到项目、目录 upsert 与告警 raise/resolve。
- 兼容性：旧服务端（无 `concerns` 字段）收到纯关注点批次时，因 `requests/errors` 皆空返回 400，SDK 记为 `failedBatches`；随模块与 SDK 同版本发布消除。旧 SDK 对新模块无影响。

### D3 告警与通知（通用源 + 通用模板）

- **告警源**：沿用既有 `backend-monitor` 源，新增 definition `custom-concern`（展示名「业务关注点 / Custom concern」）。告警 `alertKey` = 关注点 key，`scopeId` = 应用所属项目；`state = firing` → `AlertCenterService.raise()`，`resolved` → `resolve()`。重复 occurrence 由 alert-center 生命周期累加 `occurrences`，不重复打扰；提醒节奏按关注点目录的 `repeatMinutes` 在 raise 时通过 `repeatIntervalMinutes` 传入，未配置沿用源默认。
- **告警写入**：宿主端口适配器在 raise 时写 `labels: { notificationKey: "backend.custom-concern", concernKey }` 与 `data`（`concernKey`、`message`、`link`、`projectName`、`applicationName` 等展示上下文）。
- **通知 key**：新增 `backend.custom-concern`（与现有 `backend.error-spike` 同命名空间，`kind: "alert"`，firing/recovered 模板用 `{{concernKey}}` / `{{message}}` / `{{link}}` 等渲染）。仅此一个通用 key，不为关注点逐个声明通知。
- **通知路由标签**：`NotifyInput` 增加可选 `tags?: Record<string, string>`，并原样进入 `DeliveryLabels.tags`（`DeliveryRuleCondition.tags` 已存在，可直接按 `{ concernKey: "..." }` 写投递/抑制规则）。`AlertNotificationAdapter` 对存在 `labels.concernKey` 的告警（任意源）填充 `tags: { concernKey }`；其他通知不填，投递规则行为不变。
- **投递粒度**：现有 `NotificationDeliveryRule` 按 `notificationKey` / `severityAtLeast` / `projectIds` / `tags` 生效；`NotificationSetting` 的 `backend.custom-concern` 总开关作用于全部关注点，单关注点粒度由关注点目录启停、投递规则 `tags` 与群订阅承担。

### D4 关注点目录与群订阅路由（宿主层）

- **关注点目录**（宿主表，按 `(projectId, key)` 唯一）：`displayName`（首次发现默认 = key）、`defaultSeverity`（默认 `medium`）、`enabled`（默认 true）、`repeatMinutes`、`firstSeenAt`、`lastSeenAt`。端口适配器在每次收到事件时 upsert（刷新 `lastSeenAt`，不覆盖运营者改过的字段）。
- **目录控制告警**：`enabled = false` 时不 raise 且通过 API 关闭时把该关注点当前 firing 告警 resolve；`enabled` 恢复后下一次 occurrence 重新 raise。`severity` 生效顺序：事件显式值 > 目录 `defaultSeverity` > `medium`。
- **管理接口与界面**：宿主提供关注点列表/更新端点（`displayName`、`enabled`、`defaultSeverity`、`repeatMinutes`）与页面卡片（放在告警中心设置页，权限沿用 Alert Center 既有权限组）。
- **群订阅路由**：`NotificationChatBinding` 增加 `subscriptions: string[]`（关注点 key 列表，默认空数组）。`ProjectNotificationPushService` 把 `NotifyInput.tags?.concernKey` 作为路由键传给 `ChatPushService.push({ targetId, message, concernKey? })`：
  - 带 `concernKey` 的推送：只发给 `subscriptions` 为空（= 全部关注点）或包含该 key 的绑定；
  - 不带 `concernKey` 的推送（现有 `url-check`、`heartbeat`、`backend.error-spike` 等）：行为不变，仍发给该 target 下全部绑定。
- **绑定编辑界面**：群绑定行增加“订阅关注点”多选（不选 = 接收全部；列出该 target 项目关注点目录已发现的 key + 手输补充），保存进 `subscriptions`。

## 跨宿主 / 演进检验（registry 模块设计必填）

| 维度         | 框架层（registry 模块 / devbie SDK 契约）                                                            | 宿主层（nightwatch-backend / frontend 实施）                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| ingest / SDK | `concerns[]` DTO 与校验、`BACKEND_MONITOR_CONCERN_SINK` 端口、SDK `reportConcern` / `resolveConcern` | 端口适配器：installation→application→project 映射、目录 upsert、`raise` / `resolve`                                                   |
| 告警源       | 源 key 沿用 `backend-monitor`，definition `custom-concern` 仅为契约口径                              | `AlertSourceRegistrar` 增加 definition、`backend.custom-concern` 通知声明与 `AlertNotificationAdapter` 映射                           |
| 通知域       | `NotifyInput.tags` 可选标签透传并参与投递规则 `tags` 匹配                                            | `backend.custom-concern` 模板声明、告警 data 上下文拼装                                                                               |
| 群路由       | 通知域只透传标签，不感知群绑定                                                                       | `NotificationChatBinding.subscriptions` 字段与迁移、`ChatPushService` 过滤、`ProjectNotificationPushService` 传 `concernKey`、绑定 UI |
| 目录与界面   | 模块不存目录（保持无业务词汇、无 alert 依赖）                                                        | 关注点目录表 / 管理端点 / 告警中心设置页卡片、i18n                                                                                    |

- 字段全部是通用词汇（concern key、severity、message、data），无宿主业务实体或枚举。
- 不推翻任何既有 ADR：ADR-097/099/100 的采集与查询契约不变，ADR-090/091 的群推送通道不变，仅给绑定加订阅维度。
- 其他宿主按同一 DTO 与端口即可接入自定义关注点；不接端口时行为与旧版一致。

## 影响

**更容易**：业务方一行 `reportConcern({ key })` 即可进入告警与通知链路；新增关注点零平台代码改动；按关注点分流只需在群绑定勾选订阅，不改通知模板；投递规则可借 `tags.concernKey` 精确到单个关注点。

**更难 / 后续工作**：

1. **源级设置共享**：告警源级暂停/默认节奏作用于整个 `backend-monitor` 源，与 `error-spike` 共享；单关注点的启停与节奏靠目录，未来若要按关注点暂停整个告警生命周期，再扩展 alert-center 的 definition 级覆盖。
2. **通知总开关粒度变粗**：`backend.custom-concern` 是一个 notification key，`NotificationSetting` 开关覆盖全部关注点；单关注点由目录与订阅兜底。
3. **无明细存储**：关注点只留告警生命周期，不做逐次 occurrence 明细 / 趋势查询；有需求再加 ClickHouse 表与聚合端点。
4. **旧服务端过渡**：新 SDK 对未升级服务端上报纯关注点批次会被 400 拒收（计入 `failedBatches`），发布顺序应模块/后端先于业务方 SDK 升级。
