# 专家评审 round115 — backend-monitor 模块结构（整洁 / 拆分 / 命名）

scope=`modules: [backend-monitor]`，评审口径：用户本轮指定的「整洁、拆分清晰、命名精准」。模式：reviewer-only（不改代码、不建迁移、不动 backlog；仅产出报告与 findings 台账）。

## 1. 锚点

| 仓 | branch | HEAD（开工） | 工作树（开工） | HEAD（收工） | 工作树（收工） |
| --- | --- | --- | --- | --- | --- |
| newbie-modules | dev | `ff487f17` | 0 dirty | `ff487f17` | 0 dirty |
| nightwatch-backend | dev | `293d833a` | 0 dirty | `a59b6f06` | 0 dirty |

- 时间：2026-12-26 04:10–04:30 CST（Asia/Shanghai）。
- 并行会话：评审期间 nightwatch-backend 由 `293d833a` 前进到 `a59b6f06`（2026-12-26 04:18，`feat(penetration-runner): run the whitelisted ZAP active scan with L2 budget phases`），只改 `deploy/penetration-runner/**`、`src/modules/penetration-testing/**` 及 `newbie-modules.json`/`newbie-modules.lock.json` 的 PT 段；`git diff --stat 293d833a..a59b6f06 -- src/modules/backend-monitor src/application/project/applications` 为空。收工重跑 `diff -rq` backend-monitor registry ↔ 宿主退出码 0 → 本轮结论**非 provisional**。
- 装配 pin：宿主 `newbie-modules.json:5` 的 `sourceCommit` 为 `ff487f17`（registry HEAD，其后仅 PT 变化）；`newbie-modules.lock.json:282` 的 backend-monitor 条目 `sourceCommit` 为 `bb24fa0a`（最后一次触碰该模块的提交）→ 符合按模块记 pin 的机制，模块内容与宿主逐字节一致。
- 分支合规：两仓均在 `dev`，main 未出现。

## 2. 范围与方法

### 2.1 解析出的范围

- 真源：`newbie-modules/packages/modules/backend-monitor/**` — 17 个文件（`find packages/modules/backend-monitor -type f | wc -l` = 17），非测试 TS 源码 1327 行（`find ... -name "*.ts" ! -name "*.test.ts" -exec cat {} + | wc -l`），测试 152 行 / 2 个 `.test.ts`。
- 装配面：`nightwatch-backend/src/modules/backend-monitor/**`（`diff -rq` 开工、收工各一次，退出码均 0）。manifest wiring `backend-monitor.module` / `BackendMonitorModule` 与文件一致。
- 宿主消费点（findings 触及时引用，不扩审）：`grep -rln "@modules/backend-monitor/" nightwatch-backend/src --include="*.ts"` = 6 个文件，分别是 4 个 `project-application*.service.ts` 的 `MonitorInstallationService` 导入与 2 个端口绑定文件（`backend-monitor-application-ref.resolver.ts`、`backend-monitor-wiring.module.ts`）；前端仅核对了 `CreateMonitorInstallationDto` 生成类型与 credentials panel 对 `kind` 的消费情况。
- 明确排除：nightwatch-frontend 页面/i18n；宿主 application 层内部逻辑；采集端 SDK（devbie `packages/backend-monitor-sdk`、`@devbie/newbie`）实现；PG/ClickHouse 迁移执行与运行时行为（未启动服务）；其他模块只做命名/布局对照采样。

### 2.2 方法

- 17 个模块文件全读；跨模块对照用 python 清点 controller/service/dto/test 布局（命令输出见 §6/§7 引用）；grep 类名/`ApiTags`/ADR 引用/宿主符号使用面。
- 决策与契约对照：newbie-modules `ADR-008`（ClickHouse 前向迁移）、`ADR-009`（installation 认证）、`ADR-097`（ingest 补齐）；nightwatch-backend `ADR-078`（安装身份统一）；devbie `module-hub-design.md` §9.2；user_profile 命名条文与 user_profile「命名/结构调整分两步」。
- executed 证据（容器 `nightwatch-shell`）：
  - `npx --no-install prettier --check packages/modules/backend-monitor` → `All matched files use Prettier code style!`（exit 0）
  - `npx --no-install eslint packages/modules/backend-monitor` → exit 0
  - `node --import tsx --test src/modules/backend-monitor/backend-monitor.service.test.ts src/modules/backend-monitor/services/monitor-installation.service.test.ts` → `tests 5 / pass 5 / fail 0`（exit 0）
- 结论等级：file:line 定位与结构判定均为 `static`（逐文件 Read 确认）；格式/lint/测试为 `executed`。本轮无 P0/P1，不适用反驳轮（§5 的独立复核要求聚焦 P0/P1）。

### 2.3 非目标清单（候选落入即撤回）

1. ADR-097「影响」：`cause` / 两个自观测计数在前端展示本轮不动 → 不记 finding。
2. ADR-097 已知上限：宿主已有 `unhandledRejection` 监听器或 `--unhandled-rejections=warn` 时采不到 rejection；自观测为进程级累计、30s 节流、无事件流量不更新 → 不记 finding。
3. ADR-097 D3（计数不上 ClickHouse）与 D4（fingerprint 不掺 `cause`）为已采纳设计决定 → 不记 finding。
4. ADR-008 Errata：不做 `clickhouse/schema.sql` baseline 双轨 → 不记 finding。
5. 已登记 backlog（2026-12-26，ADR-097 之外）：newbie-modules backlog「日志列表 API 补时间窗与维度过滤 / 汇总端点」；devbie backlog「SDK 异常覆盖补到守卫/中间件阶段」「未匹配路由的 `route` 归一化」→ 已登记，不记 finding。
6. 模块内 `clickhouse/migrations/` 的两个 `V*.sql` 文件与 `prisma/schema.prisma` 组装方式属于 ADR-008 / ADR-078 既有机制 → 不记 finding。

### 2.4 需求出处表

| ID | 需求出处 |
| --- | --- |
| R115-01 | 用户本轮口径「整洁、拆分清晰」；兄弟采集器 health / heartbeat / module-hub 的同构布局（§6 计数） |
| R115-02 | 用户本轮口径「命名精准」；user_profile「命名：完整单词与边界一致」「同一层只能有一种拼法」；兄弟采集器完整模块前缀类名；project_memory frontend-monitor 双轴命名先例 |
| R115-03 | 用户本轮口径「命名精准」；user_profile「含义模糊、表述别扭的标识符必须重构」；`monitor-token.resolver.ts:24-33` 自述职责 |
| R115-04 | nightwatch-backend ADR-078 §1（事实表 `kind` 改名 `runtime`，避免与安装级 `kind` 一词两义）与「影响」段（不保留旧字段，不做兼容层）；user_profile「同一概念不得出现不同表述」 |
| R115-05 | 用户本轮口径「整洁、命名精准」；`backend-monitor.service.ts:57-60` 注释声明的行契约与 SQL select 列表矛盾（类型诚实性） |
| R115-06 | ADR-008 D1/Errata、ADR-009（nightwatch-backend ADR-016 单一源）、nightwatch-backend ADR-078、ADR-097；文档准确性（README 引用了不存在的迁移文件） |
| R115-07 | 用户本轮口径「拆分清晰」（两类读写路径、两套 API 面混在一个 service） |
| R115-08 | nightwatch-backend `AGENTS.md`「ADR 编号与跨仓引用」：跨仓引用一律写 `<repo> ADR-<n>`；ADR 存在性 grep（各条引用与原意不符） |
| R115-09 | 用户本轮口径「整洁、拆分清晰」；user_profile「同一层只能有一种拼法，同一个值只能有一种拼法」（同形状类型/入参/匿名返回类型多份声明） |

## 3. 结论摘要与维度评分

模块的**功能与安全骨架成立**：8 条路由（7 个 `@RequirePermission` + ingest 的 `@InstallationAuth`）边界清楚，service 层不做授权推导；组装产物与真源逐字节一致；格式、lint、5 个既有测试全绿。问题集中在**结构、命名与文档一致性**，没有发现任何运行时失效或安全风险，全部为 P2。

**候选 17 条 → 撤回 8 条 / 定级 9 条（P0 0、P1 0、P2 9）**。撤回类别：无需求出处 5、已声明不做 1、加固建议 2、功能未开工 0、证据不足 0。

| 维度 | 评分 | 依据 |
| --- | --- | --- |
| 安全 | A- | 8 路由 / 7 `@RequirePermission` + 1 `@InstallationAuth`；service 零权限逻辑；本轮未做运行时对抗取证 |
| 架构 | B- | 分层方向正确（controller → service → 端口），但同层文件分裂在根与子目录、service 混读写两类路径、resolver 名不符实 |
| 契约 | B- | `RequestLogRow`/`ErrorLogRow` 与 SQL select、响应 DTO 三方字段集不一致；`kind`/`runtime` 一义两名违反 nightwatch-backend ADR-078 |
| 测试 | B | 5/5 绿，锁住查询契约与 ADR-097 新字段；行类型字段集与指纹 util 未被测试锁定 |
| 门禁 | A- | prettier / eslint 均 exit 0（executed）；注释内 ADR 引用错号说明评审门禁不覆盖注释引用 |
| 治理 | C+ | README、module docstring 与多处代码注释停留在 `@NoGuard`/自建 token 表/手动 CH DDL 时代，并引用不存在的迁移文件 |

## 4. P0

无。

## 5. P1

无（本轮无运行时/安全失效，且无任何需即时修复的契约破坏；全部结论按定级矩阵落 P2）。

## 6. P2

### R115-01（newbie-modules）模块内同层文件分布分裂：根目录与 `controllers/`、`services/` 混用

- 证据（`find` 于 `packages/modules/backend-monitor`）：
  - 根目录：`backend-monitor.controller.ts`、`backend-monitor.service.ts`、`backend-monitor.service.test.ts`、`backend-monitor.dto.ts`、`monitor-installation.dto.ts`、`monitor-token.resolver.ts`、`error-fingerprint.util.ts`
  - `controllers/`：仅 `installation.controller.ts`；`services/`：仅 `monitor-installation.service.ts` 与其测试
- 对照计数（python 清点 `packages/modules` 全部模块）：controller 全部在 `controllers/` 的 3 个（health、heartbeat、module-hub），全部在根 32 个，**混用 2 个**（backend-monitor、developer-evaluation），无 controller 19 个；三个 collector 兄弟模块的 service、test、DTO 也全部位于 `controllers/`、`services/` 与单文件 `<key>.dto.ts`（health/heartbeat/module-hub 的完整文件清单已核对）。
- 需求出处/准入：用户本轮「整洁、拆分清晰」；同模块内两套摆放规则并存，新增端点/服务时需要先猜放哪，IDE 与 code search 必然分裂。
- 修法方向：二选一收敛——分层式（推荐，与三个 collector 兄弟同构）或全扁平；见 §10 结构整改提案。

### R115-02（newbie-modules + nightwatch-backend）跨模块可见的类/文件命名前缀不统一，`@ApiTags` 也分两种写法

- 证据：
  - 模块内：`BackendMonitorService`（`backend-monitor.service.ts:98`）与 `MonitorInstallationService`（`services/monitor-installation.service.ts:67`）、`MonitorInstallationView`（:39）、`CreateMonitorInstallationDto` / `ListMonitorInstallationsQueryDto`（`monitor-installation.dto.ts:7,35`）、`MonitorTokenResolver`（`monitor-token.resolver.ts:35`）、`MonitorApplicationRefResolver`（`ports/application-ref.resolver.ts:12`，token 常量为 `monitorApplicationRefResolverToken`，值却是 `"BACKEND_MONITOR_APPLICATION_REF_RESOLVER"`，:10）。
  - 兄弟 collector 类名全部用完整模块前缀：`HealthInstallationService`、`HeartbeatInstallationService`、`ModuleHubInstallationService`、`FrontendMonitorInstallationService`、`DeveloperEvaluationInstallationService`。
  - 宿主 `project-application.service.ts:7,11` 同时 import `FrontendMonitorInstallationService` 与 `MonitorInstallationService`，`Monitor*` 在 `FrontendMonitor*` 旁边容易被读成「所有 monitor 的」。
  - `@ApiTags`：`backend-monitor.controller.ts:17` 为 `"Backend Monitor"`，`controllers/installation.controller.ts:16` 为 `"backend-monitor"`；兄弟 health/heartbeat/module-hub 各自全模块共用一个标签（`"Health"` / `"Heartbeat"` / `"Module Hub"`）。
- 需求出处/准入：用户本轮「命名精准」；user_profile 命名条文；三兄弟命名先例；`Monitor*` 短前缀与模块 key `backend-monitor` 不一致。
- 修法方向：跨模块可见符号统一 `BackendMonitor*` 前缀（完整对照表见 §10），`@ApiTags` 统一为一个 `"Backend Monitor"`。

### R115-03（newbie-modules）`MonitorTokenResolver` 的名称与职责不符：它不解析 token

- 证据：`monitor-token.resolver.ts:24-33` 自述「Token verification (format, SHA-256 hash, indexed lookup, revocation, kind) is the shared InstallationAuthGuard (ADR-078)… This class only resolves the host-bound application identity and keeps the liveness write throttled」；`resolveForIngest()`（:49-57）返回 `{ installationId, applicationId }`，返回类型名 `ResolvedMonitorToken`（:8-12）进一步暗示「解析了 token」；`touchOnIngest()`（:60-62）实际是事实写入节流器。
- 需求出处/准入：user_profile「含义模糊、表述别扭的标识符必须重构为语义明确、无歧义的名称」；用户本轮「命名精准」。
- 修法方向：重命名为表达真实职责的名字（如 `BackendMonitorIngestIdentityResolver` / 返回类型 `ResolvedMonitorIngestIdentity`），或把节流与身份解析并回 `BackendMonitorService.ingest`（该类仅被 `backend-monitor.service.ts:101` 注入，无其他消费方）。

### R115-04（newbie-modules + nightwatch-backend）同一概念 `runtime` 在对外 API 仍叫 `kind`（ADR-078 改名未贯通）

- 证据：
  - 存储与 ingest 侧叫 `runtime`：`prisma/schema.prisma:34-36`（「Named `runtime` so it is not confused with the installation-level `kind`」）、`backend-monitor.dto.ts:219-226`（ingest DTO `runtime`）。
  - host integration API 仍叫 `kind`：`monitor-installation.dto.ts:28-32`（`kind?: string`，描述 "Reporter family/kind"）；`services/monitor-installation.service.ts:46-47`（`kind: string | null`，注释「formerly the fact column `kind` (now `runtime`)」）、`:86-90`（创建时 `kind` 写入 `runtime`）、`:247`（`kind: facts?.runtime ?? null`）。
  - nightwatch-backend `ADR-078-installation-identity-unification.md` §1：「backend-monitor 事实表原有的 `kind` 表示运行时类型，统一模型中改名 `runtime`，避免与安装级 `kind` 一词两义」；同文件「影响」段：「API：apits 重新生成，前端只经 `@/api` 消费；不保留旧字段，不做兼容层」。
  - 消费面核对：宿主 `project-application-onboarding.service.ts:418-421` 只传 `label`/`externalRef`；前端 `installation-credentials-panel.tsx` 未读取 view 的 `kind`（grep 无命中），`_gen/api.ts` 的 `PostBackendMonitorInstallationsResponse` 目前为 `any` → 改名影响面可控。
- 需求出处/准入：nightwatch-backend ADR-078 §1 与「影响」；user_profile「同一概念不得出现不同表述」。
- 修法方向：`CreateMonitorInstallationDto.kind` 与 `MonitorInstallationView.kind` 均改为 `runtime`（或移除创建入参的初值字段，统一由 ingest 刷新——ADR-097 D5 已订 last-non-empty-wins），重新生成 apits。

### R115-05（newbie-modules）`RequestLogRow` / `ErrorLogRow` 与 SQL select、响应 DTO 三方字段集不一致

- 证据：
  - `backend-monitor.service.ts:27-29`（request select 列出 `application_id, request_id, route, path, method, status_code, request_at, response_at, duration_ms, env, instance_id, app_version, ip, user_agent, ingested_at`，**无 `installation_id`**）；`:37-39`（error select 同型，**无 `installation_id`**，含 `cause` 与 `ingested_at`）。
  - `RequestLogRow`（:55-74）声明了 `installation_id: string`（:57-60，还带「installation that reported the row」注释），**没有 `ingested_at`**；`ErrorLogRow`（:76-95）声明 `installation_id: string`（:78），**没有 `ingested_at`**。
  - 响应 DTO：`backend-monitor.dto.ts:325-356` / `:359-396` 都有 `ingested_at`，**都没有 `installation_id`**。
  - 表结构确有 `installation_id` 列（`clickhouse/migrations/V20261016000000__init_backend_monitor_tables.sql:10,42`）——问题不是列不存在，而是查询从未 select，类型却对外声称有。
- 影响：`records[i].installation_id` 在类型上存在、运行时永远 `undefined`；`ingested_at` 在响应里存在、类型上没有。调用方以类型为准就会踩空（当前前端 `records` 走生成类型，未受影响）。
- 需求出处/准入：用户本轮「整洁、命名精准」；类型声明应与运行时数据一致（`:57-60` 注释自述的契约与 select 矛盾）。
- 修法方向：先决定 API 是否暴露 `installation_id`（若暴露：补进两处 select 与响应 DTO；若不暴露：从行接口删除并把 `:57-60` 注释改为说明「仅入库，不对 API 暴露」），两侧统一补 `ingested_at` 到行接口；补一条断言查询结果键集合的测试（§10 H2）。

### R115-06（newbie-modules）README、module docstring 与代码注释大面积停留在旧架构，并引用不存在的迁移文件

- 证据（逐条对应现状）：
  1. README:7-9、:43-44 与 `controllers/installation.controller.ts:12` 称 ingest 是 `@NoGuard`、只认 `X-Backend-Monitor-Token`；实际 `backend-monitor.controller.ts:41` 为 `@InstallationAuth("backend-monitor")`，Bearer 为主、旧 header 是 deprecated alias（:22-35）。`grep -rn "NoGuard"` 共 2 处（README:7、installation.controller.ts:12）。
  2. README:29-31 称模块自建 `BackendMonitorInstallation` token 表；实际身份与凭证在共享 `Installation` 表，模块只保留 1:1 事实表 `BackendMonitorAgentState`（`prisma/schema.prisma:7-22`，nightwatch-backend ADR-078）。
  3. README:42-44 称采集端发布在 `@newbie/core`（`BackendMonitorModule.forRoot`、`BACKEND_MONITOR_*`）；实际采集端为 `@devbie/backend-monitor-sdk`（ADR-097 归属注记与背景；devbie 2026-12-26 记录）。
  4. README:46-55 与 `backend-monitor.module.ts:25-26` 称 ClickHouse DDL 在宿主维护、无 migration runner、手工执行；ADR-008 已改为前向迁移 runner、SQL 属主是模块的 `clickhouse/migrations/`，模块自己就带两个 `V*.sql`（`ls clickhouse/migrations` = 2 个文件）。
  5. README:53-54 引用的 `20260930_add_installation_id_to_backend_monitor.sql` 不存在：ADR-008「干净起点」明确两个历史手动 migration 压成单个初始迁移；`clickhouse/migrations` 下只有 `V20261016000000__init_backend_monitor_tables.sql` 与 `V20261226000000__add_cause_to_backend_monitor_error_logs.sql`。
  6. README:38-40 的 liveness/事实清单仍写 `kind`，且未提 `droppedEvents` / `failedBatches`（ADR-097 D3/D5）。
  7. README 多个「module-hub design §9.2」引用（README:27、`monitor-installation.dto.ts:4`、`backend-monitor.service.ts:57`、`services/monitor-installation.service.ts:60`、`controllers/installation.controller.ts:11`）：该设计文档（devbie `designs/module-hub-design.md:414-417`）描述的「自建 `MonitorInstallation` 表」方向已被 ADR-078 取代，引用仍指向被取代的形态。
- 需求出处/准入：ADR-008、ADR-009、ADR-097、nightwatch-backend ADR-078；文档准确性与用户本轮「整洁、命名精准」。
- 修法方向：README 按当前身份/存储/迁移/采集端事实重写，删 `@NoGuard`、`BackendMonitorInstallation` 表名、旧 SQL 文件名与 `@newbie/core` 段落；module docstring 的 DDL 句改为指向 ADR-008；`§9.2` 引用改为「依据 nightwatch-backend ADR-078」或保留为历史注记。

### R115-07（newbie-modules）`BackendMonitorService` 把 ingest 写入与日志查询两类职责合在一个类

- 证据（`backend-monitor.service.ts`，308 行）：
  - 写入路径：`ingest`（:110-156）、`toRequestRow`（:163-197）、`toErrorRow`（:200-231）、`isTrustedTimestamp`（:238-241）、`MAX_PAST_SKEW_MS` / `MAX_FUTURE_SKEW_MS`（:51-53）；
  - 查询路径：`listRequestLogs`（:244-249）、`listErrorLogs`（:252-257）、`queryLogs`（:259-307）、`LogQuerySpec`（:16-22）、`REQUEST_LOG_QUERY` / `ERROR_LOG_QUERY`（:25-43）、`orderDirection`（:46-48）；
  - 两类路径的常量与函数交错排列（:25-48 查询规格与 :46-48 的方向函数夹在 :51-53 的时钟偏移常量之前），控制器也同时依赖两条路径；模块现有两个 service（:302 的 `MonitorInstallationService`）已经按「安装生命周期」拆开，说明按职责拆是既有方向。
- 需求出处/准入：用户本轮「拆分清晰」；读写两个 API 面、鉴权方式不同（ingest 走 installation token，查询走 JWT），后续 backlog 已登记要给查询面补时间窗/维度过滤/汇总端点，继续合在一个类会同时膨胀两个变更轴。
- 修法方向：拆成 `backend-monitor.service.ts`（ingest 写入）与 `backend-monitor-log-query.service.ts`（查询）；`LogQuerySpec` 与两份 query spec 随查询服务走，行/分页类型见 R115-09。

### R115-08（newbie-modules）源码内 ADR 引用在本仓局部编号下解析错误，或缺仓前缀

- 证据（`grep -rn "ADR-" packages/modules/backend-monitor` 与两仓 `decisions/` 标题对照）：
  - `backend-monitor.controller.ts:23`、`backend-monitor.service.ts:116` 的 `(ADR-016)`：newbie-modules ADR-016 是「notification-center 推送失败记录框架化」；原意 installation 认证的单一源在本仓是 **ADR-009**（「installation 认证作为 security 第八种认证策略」，nightwatch-backend ADR-016 为已迁移重定向存根）。
  - `backend-monitor.module.ts:18,38`、`monitor-token.resolver.ts:29`、`prisma/schema.prisma:9` 的 `(ADR-078)`：本仓 ADR-078 是「penetration-testing 当前执行配置与 Run 不可变快照」；原意是 **nightwatch-backend ADR-078**（跨仓引用须写仓名，nightwatch-backend `AGENTS.md`「ADR 编号与跨仓引用」与 ADR-078 头部均明确该规则）。
  - `clickhouse/migrations/V20261016000000__init_backend_monitor_tables.sql:1` 的 `(ADR-014 baseline)`：本仓 ADR-014 是「web-monitor 动态表族蛇形命名」；ClickHouse 前向迁移的单一源在本仓是 **ADR-008**（宿主侧 ADR-014 为存根）。
  - `services/monitor-installation.service.test.ts:10` 的 `(ADR-019)` 指 180s 在线窗口：本仓 ADR-019 是「installation 凭证原语收敛」；`grep -rln "online.*180\|180s\|ONLINE_THRESHOLD"` 在两仓 `decisions/` 均无命中，该引用当前无法落地，需确认原始决策号或删除该括号引用。
- 需求出处/准入：nightwatch-backend `AGENTS.md` 跨仓 ADR 引用规则；各 ADR 标题经 `head -3` 与 `grep` 确认存在。
- 修法方向：`ADR-016` 两处改为 `ADR-009`；`ADR-078` 系列全量改为 `nightwatch-backend ADR-078`；SQL 注释改为 `ADR-008`；测试注释的 `ADR-019` 核实后改号或删。

### R115-09（newbie-modules）同一形状的类型 / 入参 / 分页返回类型多份声明

- 证据：
  - Facts 形状三份：`BackendMonitorFacts`（`services/monitor-installation.service.ts:29-36`）、`touchOnIngest` 参数内联同形类型（:194-204）、`IngestFacts`（`monitor-token.resolver.ts:15-22`），字段完全一致（`env/appVersion/instanceId/runtime/droppedEvents/failedBatches`）。
  - 入参内联类型与 DTO 重复：`create(input: { label; externalRef?; env?; kind? })`（`services/monitor-installation.service.ts:75`）复制 `CreateMonitorInstallationDto`（`monitor-installation.dto.ts:7-33`）；`list(query: { externalRef?: string })`（:100）复制 `ListMonitorInstallationsQueryDto`（`monitor-installation.dto.ts:35-40`）。
  - 分页返回类型匿名重复三次：`backend-monitor.service.ts:244-247`、`:252-255`、`:262-265` 各写一遍 `{ records; pagination: { page; pageSize; countOfCurrentPage; countOfTotal } }`，而 DTO 层已有同形的 `CommonListResponseDto`（`backend-monitor.dto.ts:398-406` 继承）。
- 需求出处/准入：用户本轮「整洁、拆分清晰」；user_profile「同一层只能有一种拼法」；R115-05 的漂移正是多份声明各自演化的结果。
- 修法方向：Facts 只保留一份导出类型（查询/写入服务共用），入参直接用对应 DTO 类型，分页返回抽成命名类型（如 `PaginatedLogPage<T>` 或复用 `CommonListResponseDto<T>` 的 records/pagination 形状）。

## 7. 误报与撤回

| 候选 | 撤回类别 | 需求出处 / 理由 |
| --- | --- | --- |
| `InstallationController` 类名未带模块前缀 | 无需求出处 | health / heartbeat / module-hub 三个 collector 同名同文件（`controllers/installation.controller.ts`），已是本仓稳定约定；且不同模块的 class 由各自入口装配，不冲突 |
| 模块根目录扁平放 controller/service 本身 | 无需求出处 | registry 32 个模块 controller 全在根、无全局规则要求目录分层；真正的缺陷是「同一模块内混用」，已并入 R115-01 |
| `services/monitor-installation.service.test.ts` 用 `readFileSync` 字符串断言源码 | 无需求出处 | health / heartbeat 的 window 测试同样式（`de40c842` 起的既有模式）；本轮口径不据此改判 |
| 日志响应行用 snake_case 字段 | 无需求出处 | `backend-monitor.controller.ts:52-54` 明确沿用 legacy query contract；身份切换保持前端查询契约不变，属有意保持 |
| `backend-monitor.dto.ts` 406 行未拆 | 已声明不做 | registry backlog「registry 超大文件拆分（2026-12-25 已处理）」明写其余 >650 行为声明式 DTO、按需再评估；该文件未达阈值且为声明式 |
| `getOrThrow` 公开但无宿主调用（宿主 grep 只命中 `configService.getOrThrow`） | 加固建议 | 仅内部 `get`/`regenerateToken`/`revoke` 使用（`services/monitor-installation.service.ts:167,174,182`）；无条文要求私有化 → §10 H3 |
| `computeErrorFingerprint` 无独立行为测试（grep 只在 util 与 service 调用点命中）、ingest 校验分支覆盖薄 | 加固建议 | 测试覆盖议题本轮无对应条文 → §10 H4 |
| 注释/README 提及 `nightwatch`（`backend-monitor.module.ts:21,33`、`README.md:3`）违反「模块不得携带宿主业务词汇」 | 无需求出处 | 准入条文治理的是代码里的实体/状态/枚举名；`grep -rln "nightwatch" packages/modules` = 44 个模块文件同样提及，均非业务词汇 |

## 8. 已核验通过的不变量（正面结论）

1. **装配一致**：`diff -rq packages/modules/backend-monitor nightwatch-backend/src/modules/backend-monitor` 开工、收工各一次退出码 0；并行算提交未触及模块。
2. **manifest 与入口一致**：`newbie.module.json` 的 `key: backend-monitor`、`wiring.file: backend-monitor.module`、`wiring.className: BackendMonitorModule` 与 `backend-monitor.module.ts` 的类声明一致；`requires.modules: [audit, security, llm]` 与文件 import 不越界。
3. **授权边界**：8 条路由（`grep -rE "@(Get|Post|Delete|Put|Patch)\("` 输出 3 + 5）对应 7 个 `@RequirePermission`（`grep -c` 合计 7）与 ingest 的 1 个 `@InstallationAuth("backend-monitor")`；service 层无 userId/role/权限推导，符合 user_profile「权限只在调用层」。
4. **门禁绿**：prettier `--check` 与 eslint（executed）均退出 0。
5. **既有测试绿**：5/5 通过（executed），覆盖两条查询契约（request 仅 path 过滤与排序白名单、error 的 message/path 过滤且 select 带 `cause`）、ADR-097 的 `cause`/`runtime`/两计数转发、180s 窗口断言。
6. **CH 查询无注入面**：`sortField` 经 `allowedSortFields` 白名单（`backend-monitor.service.ts:266`），`sortOrder` 经 `asc|desc` 归一（:46-48），`keyword`/`applicationId` 全部走 ClickHouse 绑定参数（:270-283）。
7. **迁移可重入**：初始化 `CREATE TABLE IF NOT EXISTS`（`V20261016000000:6,39`）、增量 `ADD COLUMN IF NOT EXISTS`（`V20261226000000:3-4`），符合 ADR-008 公约。
8. **超时/节流序列化**：`ONLINE_THRESHOLD_SECONDS` 由 `DEFAULT_INSTALLATION_ONLINE_THRESHOLD_SECONDS` 派生且所有在线判定调用点显式传入（测试断言覆盖）；`MonitorInstallationService.create` 的 `env`/`runtime` 更新用 `undefined` 而非 null，避免覆盖既有值（:84-91）。

## 9. 覆盖率清单

审了：

- `packages/modules/backend-monitor` 全部 17 个文件：README、`newbie.module.json`、`backend-monitor.module.ts`、`backend-monitor.controller.ts`、`backend-monitor.dto.ts`、`backend-monitor.service.ts`、`backend-monitor.service.test.ts`、`controllers/installation.controller.ts`、`monitor-installation.dto.ts`、`monitor-installation.service.ts`、`monitor-installation.service.test.ts`、`monitor-token.resolver.ts`、`error-fingerprint.util.ts`、`ports/application-ref.resolver.ts`、`prisma/schema.prisma`、两份 `clickhouse/migrations/*.sql`
- 跨模块对照：`packages/modules` 56 个目录的 controller/service/dto/test 分布清点；health / heartbeat / module-hub / frontend-monitor / developer-evaluation 的命名与布局抽样
- 宿主消费点：`grep -rln "@modules/backend-monitor/"` 的 6 个文件；`newbie-modules.json` / `newbie-modules.lock.json` 的模块 pin 与文件哈希表；前端 `installation-credentials-panel.tsx` 与 `_gen/api.ts` 的对应字段
- 决策与登记：newbie-modules ADR-008 / 009 / 013 / 014 / 019 / 016 / 078 / 097 标题与正文核对，nightwatch-backend ADR-078 全文，devbie `module-hub-design.md` §9.2，两仓 backlog 2026-12-26 条目、newbie-modules findings 台账
- 执行：prettier、eslint、宿主容器内模块测试（5/5）

没审（明确排除）：

- nightwatch-frontend 的监控 UI 页面/i18n（只核对了安装凭据面板是否消费 `kind` 与生成 DTO）
- 宿主 application 层 4 个 service 的内部逻辑（仅确认 import 与调用形状）
- 采集端 SDK（devbie `packages/backend-monitor-sdk`、`@devbie/newbie`）的代码结构（本轮不在 scope）
- PG / ClickHouse 迁移执行、ClickHouse 真实查询行为、Nest 启动（未起服务；行为结论均为 static）
- 测试覆盖度、安全对抗（非本轮结构口径）
- 除 backend-monitor 外的模块缺陷（只做命名/布局对照采样）

## 10. 修复优先级

1. **R115-05**（类型诚实，模块内自洽、可加测试；最小改动先做）。
2. **R115-04**（nightwatch-backend ADR-078 已采纳决策，改 `kind`→`runtime` 并重新生成 apits；与 R115-02 的安装服务重命名同批做更省一次契约变更）。
3. **R115-01 + R115-02 + R115-03 + R115-07 + R115-09**（结构整改一批，见下方提案；按 user_profile「命名/结构调整分两步」先出提案获用户确认再改代码）。
4. **R115-06 + R115-08**（README/注释/ADR 引用同步修正，随后与结构整改同提交或独立 docs 提交）。

### 结构整改提案（待用户确认后执行）

**现状审计**

- 17 个文件里同层混放：根 8 个 `.ts`（含 1 个测试文件）与 `controllers/`、`services/` 各 1 个目录并存；DTO 两个文件两种前缀（`backend-monitor.dto.ts` / `monitor-installation.dto.ts`）。
- 类名双前缀：`BackendMonitor*`（主服务）与 `Monitor*`（安装服务/视图/DTO/解析器/端口）；`@ApiTags` 两种写法。
- 单类双职责：`BackendMonitorService` 同时承担 ingest 写入与日志查询；Facts 形状声明 3 份、分页返回匿名形状 3 份。

**目标目录结构（分层式，对齐 health / heartbeat / module-hub）**

```text
packages/modules/backend-monitor/
├── newbie.module.json
├── backend-monitor.module.ts
├── backend-monitor.dto.ts                       # 合并 monitor-installation.dto.ts
├── README.md
├── controllers/
│   ├── backend-monitor.controller.ts            # 自根目录迁入
│   └── installation.controller.ts               # 原地
├── services/
│   ├── backend-monitor.service.ts               # ingest 写入路径
│   ├── backend-monitor.service.test.ts          # 自根目录迁入
│   ├── backend-monitor-log-query.service.ts     # list* / queryLogs / LogQuerySpec（R115-07 拆分）
│   ├── backend-monitor-log-query.service.test.ts
│   ├── backend-monitor-installation.service.ts  # 自身重命名 + 安装视图
│   ├── backend-monitor-installation.service.test.ts
│   └── backend-monitor-ingest-identity.resolver.ts  # 原 monitor-token.resolver.ts
├── ports/application-ref.resolver.ts            # 符号改名，文件位置不变
├── error-fingerprint.util.ts
├── clickhouse/migrations/V*.sql
└── prisma/schema.prisma
```

**重命名对照表**

| 现状 | 目标 | 影响面 |
| --- | --- | --- |
| `MonitorInstallationService` | `BackendMonitorInstallationService` | 宿主 4 个 `project-application*.service.ts` import |
| `MonitorInstallationView` | `BackendMonitorInstallationView` | 模块内 + 宿主类型引用（当前 grep 仅模块内） |
| `services/monitor-installation.service.ts` | `services/backend-monitor-installation.service.ts` | 宿主 4 处 import 路径 |
| `CreateMonitorInstallationDto` | `CreateBackendMonitorInstallationDto` | apits 重新生成（前端 `_gen/api.ts`） |
| `ListMonitorInstallationsQueryDto` | `ListBackendMonitorInstallationsQueryDto` | 宿主 + apits |
| `MonitorTokenResolver` | `BackendMonitorIngestIdentityResolver` | 模块内（仅 service 注入） |
| `ResolvedMonitorToken` | `ResolvedMonitorIngestIdentity` | 模块内 |
| `IngestFacts` / `BackendMonitorFacts` | `BackendMonitorIngestFacts`（单一导出） | 模块内 |
| `MonitorApplicationRefResolver` / `monitorApplicationRefResolverToken` | `BackendMonitorApplicationRefResolver` / `BACKEND_MONITOR_REF_RESOLVER_TOKEN`（值不变 `BACKEND_MONITOR_APPLICATION_REF_RESOLVER`） | 宿主 `backend-monitor-application-ref.resolver.ts`、`backend-monitor-wiring.module.ts` |
| `CreateMonitorInstallationDto.kind` / `MonitorInstallationView.kind` | `runtime` | apits 重新生成；前端未消费该字段 |
| `@ApiTags("backend-monitor")` | `@ApiTags("Backend Monitor")` | Swagger 分组统一 |
| 文件移动/合并：2 个 controller、3 个 service/test、DTO 合并、resolver 路径 | 见目标树 | 宿主重装 `npx newbie modules update backend-monitor` |

**风险与迁移顺序**

1. 先在 registry 改（真源），一次提交完成目录/命名/拆分 + README/引用修正；执行 `npx prettier --check`、`eslint`、装配后宿主 `npx tsc --noEmit` 与模块测试（5 用例按新路径更新）。
2. 宿主导入 `npx newbie modules update backend-monitor` 重新装配，核对 `diff -rq` 为空且旧路径文件无残留（`services/monitor-installation.service.ts` 等）。
3. 改宿主 6 个文件 import（4 处服务路径 + 2 处端口/常量名），`npx tsc --noEmit`、eslint、模块测试全绿。
4. 重新生成 apits（前端）：`CreateBackendMonitorInstallationDto` 字段 `kind`→`runtime`、列表/视图响应类型同步；`npm run build` 验证前端无类型短路（credentials panel 当前未读 `kind`）。
5. 未上线系统无数据迁移（user_profile「未上线系统禁止过度考虑迁移问题」）；registry 单提交可整体 revert。改前重查 `git status`/`git log`，避开并行会话（本轮评审期间 nightwatch-backend 有 PT 并行提交）。

### 加固建议（不入台账）

- **H1**：`sortField` 白名单与 `INGEST_BATCH_LIMIT` 目前各有一份人写副本（`REQUEST_LOG_QUERY.allowedSortFields` vs `backend-monitor.dto.ts:281,311` 描述字符串；`INGEST_BATCH_LIMIT=500` vs DTO 描述 `"max 500"`）。让描述从常量生成，或 DTO 用 `@IsIn` 引用同一常量。
- **H2**：为 R115-05 类漂移加一条行为测试：断言 `selectColumns` 的列集合与对应行接口/DTO 的键集合一致（用列名常量生成，或测试里白名单比对）。
- **H3**：`getOrThrow` 改为 private（宿主无调用），或保留注释说明供宿主扩展。
- **H4**：为 `computeErrorFingerprint` 补行为测试（现在只有 service 单测间接走一行，未断言规范化/业务栈帧/数字掩码行为）。
- **H5**：合并 `backend-monitor.service.ts:3-4` 两条同包 import。
- **H6**：纯化模块文档时顺手去掉 `nightwatch` 示例名（README:3、`backend-monitor.module.ts:21,33`），非硬缺陷。

## 11. 台账指针

- 本轮 9 条已登记：`.trae/documents/findings.md` → `## round115（2026-12-26，scope=modules: [backend-monitor]）`，状态均 `open`（reviewer-only，未改代码）。
- 报告：`.trae/documents/reviews/expert-review-2026-12-26-round115-backend-monitor-structure.md`。
- 本轮无 carry-over P0/P1 需复验；未改动 backlog。
