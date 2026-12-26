# ADR-102: backend-monitor 关注点事件统一落库，接收端只存储，业务层定时轮询消费

状态：已采纳
日期：2026-12-27
更新：2026-12-27 — 已落地（newbie-modules `0b12fb17` / `a0286107` / `d7179881` / `dc468c7f`，nightwatch-backend `6a690016` / `28fd7c70` / `ee09b84a` / `87402046` / `ec244bf2` / `ed8b6d88` / `2926315a`，nightwatch-frontend `45f043c3` / `604e7395` / `5ea1854c` / `93a492f8`）
Supersedes: ADR-101 的 D2（关注点不写 ClickHouse、经端口同步转发）与 D4 的同步端口适配器部分
归属注记：本决策治理 `packages/modules/backend-monitor` 的 ingest 存储契约（新增 `backend_monitor_concern_events` 表、移除 `BACKEND_MONITOR_CONCERN_SINK` 端口），以及 nightwatch-backend 宿主层的关注点事件消费者（定时 job 轮询、目录投影、告警 raise/resolve）。SDK 接口（ADR-101 D1）、告警与通知路由标签契约（ADR-101 D3）、群订阅与前端界面（ADR-101 D4 其余部分）不变。

## 背景

理念：**BM 的所有信息同等地位；BM 接收端只负责存储；业务层决定怎么消费这些 BM 数据**（可能是按时间窗口统计某个指标，也可能发现某条信息就立即发送通知）。

按这个理念盘点现状（ADR-101 落地后的代码）：

1. `requests` / `errors` 已满足：ingest 只校验并写入 ClickHouse 两张明细表，业务层各自消费（定时任务做 error spike、overview 聚合、panorama、copilot 模板、analysis SQL）。
2. `concerns` 不满足：
   - ingest 不落任何原始事件，而是在请求内同步逐条调用 `BACKEND_MONITOR_CONCERN_SINK`，宿主 `CustomConcernSink` 立即写 PG 目录并调用 `AlertCenterService.raise/resolve`；
   - 接收端不是"只存储"，消费策略（发现即 upsert 目录 + 立即 raise/resolve）被写死在接收链路里，新增窗口统计 / 趋势 / 延迟消费都必须改接收端或 SDK；
   - 没有逐条事件存储：sink 单条失败只打日志跳过，sink 未绑定则静默丢弃，事件永久丢失、无法重放；
   - 信息地位不对等：`env` / `instanceId` / `appVersion` 等维度只在端口调用时传递、没有落库，没有明细 / 趋势 / 回放，查询面（overview / log query / analysis / copilot）只覆盖 request/error 两张表；
   - 排障入口分裂：error spike 可在 Job Scheduler run 记录与 ClickHouse 追溯，custom concern 只能看 Alert 行和 60s 节流的 `CustomConcern.lastSeenAt`，且 Event Catalog 不可见。

## 候选方案

- **A. 维持同步端口，只补观测**：不改数据流，只加日志/文档。成本最低，但"接收端只存储、信息同等地位"仍不成立，事件丢失与无法扩展消费方的问题仍在。
- **B. 关注点事件与 request/error 同等落 ClickHouse，业务层定时 job 轮询消费**（选定）：ingest 只做存储前置处理与批量写入；宿主业务层用定时 job 读 ClickHouse，投影目录与告警生命周期。通知延迟等于轮询周期，换取统一存储、可重放、可扩展消费方。
- **C. 关注点事件走 event-emitter，宿主监听消费**：保留同步/近实时语义，但事件总线不是持久存储，仍需落库才能重放；且 ingest 请求内发事件仍把消费耦合在接收链路里。
- **D. 引入流式消费（CDC / 消息队列）**：延迟最低，但需要新增基础设施，超出当前规模。

## 决策

### D1 ClickHouse 事件表

新增 `backend_monitor_concern_events`，与 `backend_monitor_request_logs` / `backend_monitor_error_logs` 并列（DDL 随模块 `clickhouse/migrations/V*.sql` 前向迁移）：

| 列                | 类型                   | 说明                                                     |
| ----------------- | ---------------------- | -------------------------------------------------------- |
| `application_id`  | `UUID`                 | 安装映射后的应用 ID                                      |
| `installation_id` | `UUID`                 | 上报安装 ID                                              |
| `key`             | `LowCardinality(String)` | 关注点 key（`<domain>.<event>`）                         |
| `state`           | `LowCardinality(String)` | `firing` / `resolved`（缺省 `firing`）                   |
| `severity`        | `LowCardinality(String)` | 五级枚举原值；省略时存空串，由消费者按 `medium` 兜底     |
| `message`         | `String`               | 可选说明；省略时存空串                                   |
| `data`            | `String`               | 浅层键值对象的 JSON 文本；省略时存空串                   |
| `env`             | `LowCardinality(String)` | 批次级部署环境                                           |
| `instance_id`     | `String`               | 批次级实例 ID                                            |
| `app_version`     | `LowCardinality(String)` | 批次级应用版本                                           |
| `event_index`     | `UInt16`               | 同批次内 `concerns[]` 下标，用于批次内保序               |
| `occurred_at`     | `DateTime64(3, 'UTC')` | 服务端接收时间（SDK 不上报 concern 时间戳）              |
| `ingested_at`     | `DateTime64(3, 'UTC')` | 写入时间，默认 `now64(3)`；轮询游标按此列推进           |

引擎 `MergeTree`，`PARTITION BY toYYYYMM(occurred_at)`，`ORDER BY (ingested_at, installation_id, event_index, key)`（支撑按游标范围扫描），`TTL occurred_at + INTERVAL 90 DAY`（与另两张表一致）。

### D2 ingest 只存储

- `POST /backend-monitor/ingest` 的 `concerns[]` 与 `requests[]` / `errors[]` 同等处理：校验通过后一次批量 insert 进 `backend_monitor_concern_events`，最多一条 insert / 表。
- **删除**模块的 `BACKEND_MONITOR_CONCERN_SINK` 端口与宿主绑定；ingest 不再调用任何目录 / 告警 / 通知逻辑。
- SDK 契约与 `BackendMonitorConcernEventDto` 字段不变；"至少一个数组非空"、批次上限、key/state/severity/message/data 校验不变。
- 接收端保留的存储前置处理：鉴权、DTO 校验、installation → application 映射、服务端时间戳与 `event_index` 盖章、data JSON 序列化。不写业务表、不 raise 告警、不触发通知。

### D3 业务层定时轮询消费（宿主）

- 新增定时 job `backend.consume-concerns`（`ScheduledJob`，cron `* * * * *`，默认每 1 分钟）：**通知延迟 ≤ 轮询周期**，这是纯轮询方案的固有取舍。
- 消费者按 `(ingested_at, installation_id, event_index, key)` 元组游标分页读取 ClickHouse 新事件，顺序应用：
  1. `installation/application → project` 映射（application 不存在则记录日志跳过）；
  2. 按 `(projectId, key)` upsert `CustomConcern` 目录：首次发现 `displayName = key`，刷新 `lastSeenAt`，不覆盖运营者的 `displayName` / `enabled`；同时写入该 key 的已处理水位；
  3. `enabled = false`：只记录目录水位与 `lastSeenAt`，不 raise / resolve；
  4. `state = resolved`：`AlertCenterService.resolve(source: "backend-monitor", alertKey: key, scopeId: projectId)`；
  5. `state = firing`：`AlertCenterService.raise(...)`，labels / data 与 ADR-101 D3 完全一致（`backend.custom-concern` 通知 key、`routing.concernKey`、展示上下文与安全链接兜底）。
- **幂等与顺序**：PG 保存两类位点——
  - 全局游标（单行）：`(lastIngestedAt, lastInstallationId, lastEventIndex, lastKey)`，job 每处理完一批更新；失败时游标不推进，下次重试；
  - 每个 `CustomConcern` 行的水位：`(lastEventAt, lastEventInstallationId, lastEventIndex)`，处理事件前先比较水位，已处理过的重放事件直接跳过，避免重复 `raise` 累加 `occurrences` 或旧 firing 在 resolved 后误重开。
- 失败语义：job 抛错由 Job Scheduler 记 failed run 并触发既有 `job.run-failed` 告警；原始事件仍在 ClickHouse，游标未推进，下次轮询重试，不丢事件。

### D4 数据模型与存储归属

- 模块：只拥有 ClickHouse `backend_monitor_concern_events`；不新增 PG 模型，不依赖 alert-center / notification-center。
- 宿主 PG（`application` schema）：
  - `CustomConcern` 增加 `lastEventAt` / `lastEventInstallationId` / `lastEventIndex` 三列作为消费水位；
  - 新增单行表 `BackendMonitorConcernCursor`（`id` 固定 `"default"`，四列游标 + `updatedAt`）。
- `CustomConcern` 仍是运营覆盖与发现投影（`displayName` / `enabled` / `firstSeenAt` / `lastSeenAt`）；`Alert` 生命周期、通知与群订阅链路不变。

### D5 明确不做

- 不引入流式消费 / 消息队列；不改变 SDK 上报契约；不改变 alert-center 的 `raise/resolve` 契约；不改变通知模板、投递规则、群订阅匹配；不改前端 API。
- 暂不提供关注点明细 / 趋势查询端点（原始事件已在 ClickHouse，后续业务层可直接加查询面）。

## 跨宿主 / 演进检验

| 维度 | 框架层（registry 模块 / 契约） | 宿主层（nightwatch-backend 实施） |
| --- | --- | --- |
| ingest 契约 | `concerns[]` DTO 不变；新增 `backend_monitor_concern_events` 表与批量写入；删除 `BACKEND_MONITOR_CONCERN_SINK` 端口 | 无 ingest 侧业务逻辑；删除端口绑定 |
| 存储 | ClickHouse 表 + 前向迁移 SQL；只存不算 | 消费游标与 per-key 水位（PG） |
| 消费 | 模块不感知消费方 | `backend.consume-concerns` 定时 job + `CustomConcernConsumer` 投影目录与告警 |
| 告警 / 通知 | 沿用 alert-center `raise/resolve` 与通知域路由标签契约（ADR-101 D3） | labels / data / 链接兜底与既有 `CustomConcernSink` 一致 |
| 可移植性 | 任意宿主可写自己的消费者读同一张表 | nightwatch 的目录 / 告警投影是宿主实施，沿用本 ADR 不另立宿主 ADR |

## 影响

**更容易**：关注点与 request/error 同等落库、可查询、可重放；接收端失败不影响业务消费，消费者失败可重试；新增消费策略（窗口统计、趋势、静默策略）只需加业务层消费者，不改 ingest / SDK；排障统一到 ClickHouse + Job Scheduler。

**更难 / 取舍**：

1. 通知从"ingest 同步触发"变为"≤ 轮询周期延迟"，秒级实时性不满足；
2. 消费者需要维护游标与水位，新增一套幂等/顺序约束；
3. 原始事件 90 天 TTL，长期目录事实（`firstSeenAt` 等）依赖 `CustomConcern` 投影保留；
4. 关注点 `occurrences` 仍按每条 firing 事件调用一次 `raise` 累加，与旧行为一致。

## 落地补充（2026-12-27）

- **查询与消费面**：模块新增 `GET /backend-monitor/concern-events`（分页 + keyword/key/state/time/env/instance 过滤，返回 `installation_id`）与 `GET /backend-monitor/concern-trend`（按小时分桶，缺省最近 24h）；`GET /backend-monitor/overview` 增加 `concernEventCount`；宿主 copilot overview、`concern_event_trend`/`top_concerns` 模板、项目 panorama 与 analysis 白名单/提示词同步接入 concern 表；前端 BM 页新增 Concerns tab（含趋势图）与 overview 卡片，Alert Center 设置页展示最新事件摘要（`lastState`/`lastSeverity`/`lastMessage`）。
- **运维与重放**：消费进度由 `application."BackendMonitorConcernCursor"`（单行 `id='default'`）与 `CustomConcern` 的 `lastEventAt/lastEventInstallationId/lastEventIndex` 水位共同决定。需要重放某关注点时，清空该行水位（或删除游标行从头扫描，表内保留 90 天原始事件）；消费者延迟通过 Job Scheduler 的 `backend.consume-concerns` run 记录观察，失败走既有 `job.run-failed` 告警。
- **已知边界**：旧 ADR-101 端口期只留下目录/告警、没有 ClickHouse 事件行，无法回填历史；90 天 TTL 之后明细不可查，长期事实以 `CustomConcern` 投影为准。
