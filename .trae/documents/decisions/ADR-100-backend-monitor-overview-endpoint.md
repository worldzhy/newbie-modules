# ADR-100: backend-monitor 时间窗概览聚合端点

状态：已采纳
日期：2026-12-26
更新：2026-12-26 — 已落地（newbie-modules `3138d1de`，nightwatch-backend `65fda6ee`，nightwatch-frontend `62f2188a`）
归属注记：本决策治理 registry 模块 `packages/modules/backend-monitor` 的查询契约（新增只读聚合端点的 DTO / SQL 口径）；采集端无改动。

## 背景

ADR-099 给日志列表补了时间窗与维度过滤，但"某个应用最近 1 小时 / 24 小时整体怎么样"仍只能靠 Copilot SQL 现查：
`request-logs` / `error-logs` 是分页明细，没有按窗口聚合的 QPS / 错误率 / 耗时分位接口；前端 Server Logs 页顶部也没有任何汇总视图。

约束：只读端点、无 schema 变更；口径必须复用 ADR-099 的过滤语义（时间窗闭区间 + `env` / `instanceId` 等值）。

## 候选方案

- **A. 什么都不做**：聚合继续留在 Copilot SQL 侧，前端无汇总。
- **B. 新增 `GET /backend-monitor/overview` 实时聚合端点**（单请求 2 条 ClickHouse 聚合 SQL，不建预聚合表）—— **选定**。
- **C. 引入分钟级预聚合表 / 物化视图**：查询更快但引入写入侧双写、迁移与 TTL 口径，当前数据量不需要，留给后续按需要另立决策。

## 决策

新增只读端点 `GET /backend-monitor/overview`，权限沿用 `@RequirePermission(PermissionAction.List, "BackendMonitorLog")`。

**请求参数**（`BackendMonitorOverviewRequestDto`）：`applicationId`（必填 UUID）+ ADR-099 公共维度：`startTime` / `endTime`（ISO 8601 闭区间，可选）、`env`、`instanceId`（可选等值）。不支持 `keyword` / `statusCode`（汇总口径不看这几项）。

**响应**（`BackendMonitorOverviewResponseDto`，全部数字）：

| 字段 | 口径 |
| --- | --- |
| `requestCount` | 请求表窗口内行数 |
| `clientErrorCount` | `400 <= status_code < 500` 行数 |
| `serverErrorCount` | `status_code >= 500` 行数 |
| `errorEventCount` | 错误表窗口内行数 |
| `avgDurationMs` | 请求表 `duration_ms` 平均，四舍五入取整 |
| `p95DurationMs` | 请求表 `quantile(0.95)(duration_ms)`，四舍五入取整 |

SQL 口径：

- 请求表一条聚合查询出前五项（`count()` / `countIf(...)` / `avg` / `quantile(0.95)`，空集用 `ifNotFinite(round(...), 0)` 归零）；错误表一条 `count()` 出 `errorEventCount`。
- WHERE 复用日志列表的绑定参数过滤构造（`application_id` + 时间窗 `toDateTime64(..., 3, 'UTC')` + `env` / `instance_id` 等值，flag 模式）。
- 响应由服务端统一转为 number（ClickHouse JSONEachRow 的 UInt64 以字符串返回），空结果返回全 0。

## 跨宿主 / 演进检验（registry 模块设计必填）

- 字段全部是通用 HTTP 指标名，无宿主业务词汇；权限沿用既有日志资源。
- 纯增量端点，旧调用方无感知；后续若引入预聚合（候选 C）只换内部实现，响应形状不变。
- 前端消费方（nightwatch）只依赖这套聚合字段，其他宿主可按同契约渲染自己的概览。

## 影响

**更容易**：前端可在 Server Logs 页顶部展示所选时间窗与部署维度的请求量、4xx/5xx、错误事件数、平均/95 分位耗时；宿主 Copilot 也可直接复用端点而非拼 SQL。

**更难 / 后续工作**：每次概览请求执行 2 条 ClickHouse 聚合查询，窗口很大且高频轮询时成本高于预聚合；本轮前端只在筛选变化时查询、不做轮询。预聚合表、按 `route` 分组 TopN 等留待后续需求。
