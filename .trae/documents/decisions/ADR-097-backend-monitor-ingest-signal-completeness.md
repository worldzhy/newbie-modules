# ADR-097: backend-monitor 采集信号补齐（进程级异常、自观测、cause 链、runtime 刷新）

状态：已采纳
日期：2026-12-26
更新：2026-12-26 — 已按 D1–D5 落地（devbie `94224dfb` + `099dc085`，newbie-modules `bb24fa0a`，nightwatch-backend `3b97a219` + `07369a7f` + `293d833a`）
归属注记：本决策治理 registry 模块 `packages/modules/backend-monitor` 的 ingest 契约（DTO / ClickHouse / PG 事实列）与采集端 `@devbie/backend-monitor-sdk`（真源在 devbie `packages/backend-monitor-sdk`，契约的客户端实现，随本 ADR 同步修改，不另立 ADR）；nightwatch-backend 侧为装配产物、PG 迁移与发布执行，不另立 ADR。

## 背景

2026-12-26 盘点 backend-monitor 采集面（模块 + SDK）确认五处缺口：

1. **进程级未捕获异常无采集端**：SDK 只注册了 Express 中间件与 Nest 拦截器，`unhandledRejection` / `uncaughtException` 导致的崩溃完全不进监控。DTO 注释里"requestId 为空表示进程级错误"只是协议预留，无实现。
2. **优雅停机丢尾巴**：`MonitorEventReporter.stop()` 只清定时器与 `beforeExit` 监听、不 flush 剩余队列；Nest `onModuleDestroy` 与 `@devbie/newbie` 的 `registerGracefulShutdown`（`app.close()` 后直接 `process.exit(0)`）都会丢掉最多一个 flush 周期（5s）的事件。
3. **采集器自观测缺失**：队列溢出丢弃、批次发送失败只在进程内计数（`droppedCount` / `failedBatchCount`），平台侧不可见，会把"监控自己漏报"误读成"应用健康"。
4. **错误详情缺 cause 链**：只上报顶层 `type/message/stack`，Prisma、axios 等包装异常的 `Error.cause` 根因丢失。
5. **runtime 事实不刷新**：`BackendMonitorAgentState.runtime` 只在 enrollment 时从 `kind` 写一次；ingest 没有对应入参（`MonitorTokenResolver.IngestFacts.runtime` 定义了却无人传），字段永远停在注册时的值或 null。

约束：

- 监控 SDK 不得改变宿主进程的崩溃语义：不能因挂监听器把默认崩溃变成"吞掉"，也不能阻塞退出。
- 所有协议扩展向后兼容：新增字段全部可选；旧 SDK 对新模块照常工作，新 SDK 对旧模块依赖全局 `ValidationPipe` 的 `whitelist: true` 剥掉未知字段后照常工作。
- 不碰隐私边界：body / 请求头（除 UA）/ query / 用户身份继续不采。

## 候选方案

- **A. 只补 SDK 内部（进程级异常 + 优雅 flush）**：协议零改动，但不解决自观测、cause、runtime 三处协议/存储缺口。
- **B. 单 ADR 一次补齐 1–5**：协议加 3 个可选面（批次级 `runtime`、`droppedEvents`/`failedBatches`；错误事件级 `cause`），SDK 补采集，模块补 CH 列（cause）与 PG 列（自观测计数、runtime 刷新）——**选定**。
- **C. 引入 OpenTelemetry / 全链路 tracing 一并解决**：范围过大，属独立能力决策，不在本模块收口。

## 决策

### D1 进程级异常采集：`uncaughtException` 监听器 + AsyncLocalStorage 关联

- SDK 在 `MonitorEventReporter.start()` 挂 `process.on("uncaughtException", ...)`、`stop()` 摘除。不挂 `unhandledRejection` 监听器——挂上会抑制 Node 默认 `--unhandled-rejections=throw` 的崩溃语义；默认模式下 unhandledRejection 会由 Node 以 `uncaughtException` 形式抛出，被本监听器自然覆盖（宿主自带 `unhandledRejection` 监听器或 `--unhandled-rejections=warn` 的场景为已知不覆盖项）。
- **行为等价**：捕获时若进程中还有其他 `uncaughtException` 监听器（`listenerCount > 1`），只采集、不接管进程命运，由宿主决定；若只有本 SDK 的监听器，则复刻 Node 默认行为——`console.error` 打印、best-effort flush（硬上限 1s）、`process.exit(1)`。监听器在 `start()` 才挂，因此宿主先挂监听器的场景在捕获点即可判定。
- **请求关联**：新增 `AsyncLocalStorage` 请求上下文，Express 中间件在 `storage.run(context, next)` 中继续后续链路；进程级异常捕获时读取当前 store，命中则填 `requestId`（及 `route/path/method/ip/userAgent`），否则 `requestId` 省略、`route/path/method` 为空串、`statusCode = 0`——完全复用既有错误事件协议，无新字段。
- 捕获到的错误事件与其他错误同样走队列（`type` 取构造器名、非 Error 取 `UnknownError`，`message/stack` 同拦截器口径，`cause` 见 D4）。

### D2 优雅停机 flush

- `MonitorEventReporter.stop()` 改为 `async`：**同步**完成摘定时器/摘监听器/摘进程钩子（保证调用方随后立即重启或退出不悬空），然后等待在途 flush 完成并排空剩余队列，整体硬上限 3s、任何失败不外抛。
- `setBackendMonitoring` 的 handle `stop()` 返回 Promise；Nest `BackendMonitorModule` 的 `onModuleDestroy` 返回该 Promise。
- `@devbie/newbie` 的 `registerGracefulShutdown` 增加可选收尾钩子，`app.close()` 之后、`process.exit(0)` 之前调用 `startBackendMonitoring` 返回的 handle `stop()`。dev 的 port-race 快速退出路径不动（设计上就跳过异步收尾），`beforeExit` 兜底保留。

### D3 采集器自观测：批次级累计计数

- ingest 批次新增两个可选整数：`droppedEvents`、`failedBatches`（`@IsInt @Min(0)`），语义为**报告进程自启动以来的累计值**（与 SDK 既有 `droppedCount` / `failedBatchCount` 一致，进程重启归零）。
- 选累计差量（delta）被否的理由：liveness/facts 写入有 30s 节流且投递无重试，delta 会在被节流跳过的批次里丢失；累计值 last-write-wins 只会滞后、不会丢账。
- SDK 在每个非空批次里携带当前累计值。模块在既有 `touchOnIngest`（30s 节流）里把两值写入 `BackendMonitorAgentState` 新列 `droppedEvents Int @default(0)`、`failedBatches Int @default(0)`，并在 `MonitorInstallationView` 只读暴露（`droppedEvents` / `failedBatches`）。
- 不上 ClickHouse：统计是批次元数据而非逐事件数据，塞进事件行会淹没语义；单开 CH 表在现阶段无查询方。

### D4 错误事件 `cause` 链

- 错误事件新增可选字符串 `cause`（`@MaxLength(4096)`）：SDK 把 `Error.cause` 链序列化为文本 `类型: 消息` 各段以 ` <- ` 连接（最多 4 层、防环、非 Error 的 cause 用 `UnknownError: String(cause)`），客户端按 DTO 上限截断。
- 模块侧：ClickHouse `backend_monitor_error_logs` 前向迁移新增 `cause String DEFAULT ''` 列；`toErrorRow` 写列、错误列表查询 select 与响应 DTO 带出 `cause`。
- **fingerprint 不变**：仍只取 `type + 规范化 message + 顶层业务栈帧`（ADR 口径稳定），cause 不参与分组，避免同一错误因包装层 cause 文案抖动而分裂。

### D5 `runtime` 入参

- ingest 批次新增可选字符串 `runtime`（`@MaxLength(32)`），语义为报告端 family（如 `newbie`）。服务端非空时经 `touchOnIngest` 刷新 `BackendMonitorAgentState.runtime`（此前仅 enrollment 写）。
- SDK 新增可选配置 `runtime?: string`，未配置不发该字段；`@devbie/newbie` 的 `startBackendMonitoring` 显式传 `runtime: "newbie"`。enrollment 的 `kind` 仍可设初值，ingest 上报后以报告端 family 为准（last non-empty wins，与 `env` / `appVersion` / `instanceId` 同规则）。

## 跨宿主 / 演进检验（registry 模块设计必填）

- 换任意宿主装配：新增字段无宿主业务词汇（`runtime` 是报告端 family、`cause` 是标准异常概念、两个计数是采集器自描述），`runtime` 取值由报告端自报，模块不硬编码任何框架名。
- 旧宿主 / 旧 SDK 兼容：全部新字段可选，旧客户端不感知；新客户端对旧服务端因 `whitelist: true` 剥字段而不报错。
- 存储演进：CH 用前向迁移 `ADD COLUMN IF NOT EXISTS`，存量实例自动补齐；PG 列走宿主版本化迁移（nightwatch-backend 已上线，`prisma migrate` 生成）。
- 边界保持：不采集 body/头/query/用户身份，不引入 tracing，不碰 health/heartbeat 领域。

## 影响

**更容易**：崩溃型错误（定时任务、事件回调、fire-and-forget Promise 的 `unhandledRejection`）首次可见且能关联到请求；滚动发布不再固定丢最后 5s 事件；监控自身的溢出/发送失败可被平台侧观测；包装异常根因随行带出；`runtime` 不再永远为空。

**更难 / 后续工作**：

- 宿主已有 `unhandledRejection` 监听器或使用 `--unhandled-rejections=warn` 时仍采不到 rejection（Node 没有无副作用的 rejection 观测钩子），如需覆盖由各宿主自行决定是否引入 OpenTelemetry 级方案。
- 自观测是进程级累计、30s 节流、随非空批次上送：平台侧短时间内可能看到滞后值；无事件流量时不更新。
- `@devbie/backend-monitor-sdk` 与 `@devbie/newbie` 需发版（minor）；nightwatch-backend 需生成 PG 迁移并重跑 `newbie modules update backend-monitor`；前端若要展示 `cause` / 两个计数需另行消费（本轮不动前端）。
