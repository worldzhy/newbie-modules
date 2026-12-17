# ADR-079: 定时任务只承担平台级工作，评估与陈旧信号改为事实驱动

状态：已采纳
日期：2026-12-11
归属：registry 模块契约（security-evaluation、penetration-testing）；宿主实现见 nightwatch-backend `.trae/documents/specs/security-evaluation-evidence-and-intel/spec.md`
Supersedes: ADR-039 中“模块声明推荐间隔、宿主决定触发条件并逐个 subject 派发”的调度条款；nightwatch-backend ADR-049 的 weekly 派发条款；finding 与资产两级 stale 的时间窗读模型约定

## 背景

ADR-039 的划分是：模块只声明 `SECURITY_EVALUATION_SCHEDULES`（standardKey + subjectKind + recommendedInterval），cron 与触发条件由宿主决定，模块不注册调度器。落地后，宿主两个定时任务各自从声明反推“每个 kind 跑哪些 standardKey”：

- `security-evaluation.scan.job` 用 `recommendedInterval === "daily"` 反推每日 run；
- `security-evaluation.intel.job` 用 `recommendedInterval === "hourly" && kind === repository` 反推情报 run；
- scan job 还内置了 web-origin 验证状态过滤等模块策略；intel job 的 subject 查询漏了 `subjectType` 过滤。

同一份模块规则被复刻两次，已经产生漂移：threat-intel 声明写 `hourly`、实际 cron 是每日 02:00，日志与 README 也写 hourly；把声明校正为 daily 会让 intel job 静默地一条 run 都不触发。

2026-12-11 用户重新拍板：每日定时只执行平台级的情报采集与维护清理，所有 subject run 只能手动触发。

同时，两级 stale 信号失去依据：

- finding 级 stale 是“OPEN 且 `lastSeenAt` 超过 7 天”。run 相对判定其实已经由 `resolveAbsentFindings` 实现——每次成功 run 会关闭同 subject + standardKey 下未被复现的 OPEN finding；时间窗剩下的唯一含义是“这个标准很久没跑过”。
- 资产级 stale 的 `observedAt` 取自知识项采集时间，而不是 run 时间；只跑 code-scan 的仓库资产不会刷新包知识项，会被误标为陈旧。run 手动化后，7 天窗口只会稳定命中大部分资产，不指向任何具体动作。

## 候选方案

- A. 保持现状：模块声明调度，宿主 job 继续逐 subject 派发。保留自动扫描，但模块规则继续住在宿主，漂移与两套实现无法消除；与“run 全手动”的决定冲突。
- B. 派发下沉模块但保留自动：宿主只注册通用 tick，模块读取自己的声明派发。解决归属问题，但仍与“run 全手动”冲突，且需要新增一套调度入口。
- C. 定时任务只保留平台级工作，模块不再声明调度，所有 subject run 手动（选定）。

## 决策

### D1. 定时任务只有平台级职责

- 情报任务：每日 `collect()` + `pruneExpired()`，不枚举 subject、不派发 run；
- 维护任务：每日 `retention.pruneExpired()`，只清理 code-scan 的 verdict cache 与摘录缓存；
- 两者互不合并：职责与 job 名称一致，失败互不掩盖。

### D2. 模块不再声明调度

删除 `SECURITY_EVALUATION_SCHEDULES`，penetration-testing 的推荐间隔声明按同一规则处理；模块 README 的调度段落同步删除。模块不再提供“建议执行频率”这一契约，避免出现无消费方的事实源。

### D3. 删除自动派发任务

- 删除 `security-evaluation.scan.job`；
- `security-evaluation.intel.job` 收缩为采集与清理，删除 run 派发及其依赖；
- penetration-testing 的 weekly 派发删除，保留其非派发的职责（如有）；
- 手动触发仍走统一 run 接口，权限与审计不变。

### D4. 删除两级 stale 信号

- finding 级：删除 `SECURITY_EVALUATION_FINDING_STALE_AFTER_DAYS`、findings 列表的 `staleOnly` 参数与 `lastSeenBefore` 过滤、前端“仅陈旧”筛选与文案；
- 资产级：删除 `SECURITY_EVALUATION_ASSET_STALE_AFTER_DAYS`、报告 `assets.stale` 与 `assets.lastObservedAt`、基于知识项的 `observedAtBySubject` 聚合、报告 DTO、生成的前端类型与无引用的 `gapStaleAssetsHint` 文案。

### D5. 时间事实由 run 提供

“最近一次成功评估时间”直接读 `EvaluationRun.finishedAt`；“有多少资产从未评估”由既有 `coverage.assetsWithResult` 与资产列表表达。不新增派生指标，不为将来的评估政策预留时间窗；如果产品未来定义评估政策（例如关键资产每月至少一次），以显式政策模型重新引入阈值。

## 跨宿主 / 演进检验

- 换一个宿主消费这两个模块：调度不再属于模块契约，宿主只需注册两个平台级任务（或等价机制）与手动触发入口；不存在任何 kind → standardKey 映射需要复刻。
- 模块不再泄漏宿主调度形态：cron 表达式、job key、运行间隔全部留在宿主；模块只描述能力。
- 失败可观测性：没有自动 run，就不存在“漏扫但显示正常”的静默状态；资产是否被评估过是显式事实（有无成功 run）。
- 清理不依赖 subject：两个平台级任务都不枚举资产，宿主规模不影响其语义。
- 陈旧信号删除后，`resolveAbsentFindings` 仍是唯一的“未被复现”判定，语义集中在 finding 生命周期，不再有第二个时间窗解释同一件事。

## 影响

- 模块侧：删除调度声明、stale 常量、列表参数与 DTO 字段，README 同步；这属于 wire 契约变更，前端与 `apits` 必须同批落地。
- 宿主侧：删除 scan job、收缩 intel job、新增 maintenance job、删除报告与前端 stale 展示；staging 不再产生自动 run 与失败噪音。
- 运维语义变化：评估节奏由人决定；需要时通过手动触发执行，run 历史提供时间事实。
- 调度平台现状：删除 job 类不会删除数据库里的 `JobSchedule` 行，缺少 handler 的行会持续记录失败；部署时必须一次性删除这两个 key 的行及其运行历史，不留残留。
- 后续工作：本决定是 security-evaluation 证据归属与 subject 覆盖工作的阶段 0；阶段 1 起按 spec 推进。
