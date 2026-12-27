# ADR-099: backend-monitor 日志查询过滤与采集补齐二期

状态：已采纳
日期：2026-12-26
更新：2026-12-26 — 已按 D1–D3 落地（devbie `5ea510c4` + `3bbf8572`，newbie-modules `86ef81d2`，nightwatch-backend `efcc9274` + `af3f2ac1` + `0f4cd8ae`，nightwatch-frontend `b816ff1d`）
更新：2026-12-27 — D3 导出函数与 reporter 方法由 `observeBackendMonitorException` / `observeException` 更名为 `reportException`（去冗余包名中缀、动词对齐 `reportConcern`；`@devbie/backend-monitor-sdk` 1.7.0 + `@devbie/newbie` 1.26.0）
归属注记：本决策治理 registry 模块 `packages/modules/backend-monitor` 的查询契约（DTO / 查询服务）与采集端 `@devbie/backend-monitor-sdk` / `@devbie/newbie` 的采集语义；真源与 ADR-097 同址（模块契约在 newbie-modules，SDK 客户端实现在 devbie）。不另立 ADR。

## 背景

ADR-097 落地后 2026-12-26 盘点剩余的采集与查询盲区，三条可由一个增量批次收口：

1. **日志列表查不了时间窗与维度**：`request-logs` / `error-logs` 只有 `applicationId` + `keyword` + 分页 + 排序，连"最近 1 小时 500 错误"都需要全表扫再翻页。
2. **未匹配路由的 `route` 为空**：404 请求行的 `route`（路由模板）是空串，按 `route` 聚合只能丢回带具体 id 的 `path`。
3. **守卫阶段的意外异常漏采**：SDK 的 Nest 拦截器只包住管道之后的处理链；守卫（rate limiter 之前/之后的 guard）抛出的 5xx、或在守卫阶段抛出的非 HttpException 由框架异常过滤器兜底，永远不会被拦截器看到（4xx 属于既有噪声边界，继续只记请求行）。中间件阶段的 4xx 同样只记请求行。

约束沿用 ADR-097：协议/查询扩展全部可选向后兼容；SDK 不改变宿主响应与崩溃语义。

## 候选方案

- **A. 什么都不做**：维持现状，查询侧继续靠 Copilot SQL 兜底，守卫 5xx 与 404 聚合保持缺口。
- **B. 单 ADR 三项增量**：查询过滤（只加过滤条件，不加汇总端点）、未匹配路由归一化、异常观测钩子 —— **选定**。
- **C. 顺带补齐汇总端点与预聚合表**：范围过大，且没有前端消费方；留给后续按 UI 需求另立决策。

## 决策

### D1 日志列表过滤（模块契约）

`ListBackendMonitorRequestLogsRequestDto` / `ListBackendMonitorErrorLogsRequestDto` 增加可选过滤参数：

- `startTime` / `endTime`：ISO 8601 时间戳（`@IsDateString`），闭区间，服务端用 `toClickHouseDateTime` 归一后以 `toDateTime64({startTime:String}, 3, 'UTC')` 比较对应表的时间列（请求表 `request_at`、错误表 `occurred_at`）。
- `statusCode`：整数 0–599（错误表允许 0 表示非 HTTP 错误；请求表 100–599 由数据自然约束，统一用 `0..599` 声明）。
- `env`、`instanceId`：等值过滤（`env` 最大 100、`instanceId` 最大 100，与 ingest DTO 对齐）。

实现沿用既有 `{hasX:UInt8} = 0 OR ...` 绑定参数模式，计数与数据查询共用同一 WHERE；无排序白名单/分页契约变化；不做 DB schema 变更。

### D2 未匹配路由的 `route` 归一化（SDK 采集语义）

Express 中间件在响应 `finish` 时：`routeTemplate(request)` 非空则照旧；为空（未匹配路由 / 404）时把 pathname 按 `/` 分段、纯数字段与 UUID 段替换为 `:id` 后写入 `route`。`path` 保持原样（含具体 id）；已匹配路由的模板不受影响。归一化规则保守（只掩码数字与 UUID，不推测 slug），避免把语义路径误折叠。

### D3 守卫阶段异常观测钩子（SDK + newbie 框架）

- SDK 导出 `reportException(error, statusCode = 500)`：指向当前活跃的 reporter（`start()` 登记、`stop()` 解除），按 AsyncLocalStorage 请求上下文生成错误事件（`requestId` 可空、`statusCode` 取传入值），复用既有错误事件协议，无新线字段；无活跃 reporter 时无副作用。
- 去重：reporter 维护 `WeakSet<object>` 记录已捕获异常对象；Nest 拦截器上报前先 `markExceptionCaptured(exception)`，`reportException` 遇到已捕获对象直接返回，避免"控制器内异常被拦截器与过滤器各报一次"。
- 接入点在 `@devbie/newbie` 的全局异常过滤器：`HttpExceptionFilter` 在 `httpStatus >= 500` 时调用观测钩子（4xx 不报，维持噪声边界），`AllExceptionFilter`（兜底未匹配异常）始终按 500 调用。过滤器仍自行写响应，观测在写响应前后都不改变响应内容与顺序；非 newbie 宿主可由自己的异常过滤器直接调用同一导出函数。

## 跨宿主 / 演进检验（registry 模块设计必填）

- 过滤参数是通用日志查询维度（时间窗 + HTTP 状态 + 部署维度），不含宿主业务词汇；旧调用方不传即保持原行为。
- 路由归一化只改未匹配路由的 `route` 值（原为空串），对已匹配路由与 `path` 零影响；下游按 `route` 聚合只会从空串变为 `:id` 模板。
- 异常观测钩子是 SDK 的公开导出，由框架层按自身过滤链调用；模块侧无感知、无新字段，任意宿主可实现同名接线。
- 不触碰隐私边界（body/头/query/身份仍不采集）。

## 影响

**更容易**：列表 API 可按时间窗/状态码/部署维度过滤；404 行可按归一化模板聚合；守卫阶段抛出的意外 5xx 进入错误流且不重复上报。

**更难 / 后续工作**：`@devbie/backend-monitor-sdk` 与 `@devbie/newbie` 需 minor 发版；前端页面如需过滤 UI / 汇总卡片仍需另做（本轮只补数据面与 `cause` / 计数展示）；守卫阶段的 4xx 仍只有请求行，不进入错误行。
