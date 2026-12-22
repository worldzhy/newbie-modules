# ADR-089: 骨架 run 的终态由行决定，执行前先 fence

状态：已采纳
日期：2026-12-21
归属：registry 模块契约（evaluation 骨架）
Supersedes: ADR-032 D5 的"失败文本单一来源"、ADR-038 的 reaper 段（只补足，不推翻）

## 背景

evaluation 骨架把"一次 run 的结局"写在执行代码的路径上，而不是读 run 行：

1. `EvaluationRunnerService.execute()` 的第一个 `assertActive` 在 `collect()` 之后。停止一个还在 QUEUED 的 run，执行侧仍会先读证据、对目标做一次扫描甚至破坏性动作，然后才被 fence 丢弃——副作用已经发生。
2. 失败分支不问行的终态：`persistFailure` 写不进 FAILED（行已被 `markCancelled` 关掉）时回读行取 `failureReason`，但随后照样广播 `evaluation.run-failed` 并通知 observer。于是行是 CANCELLED、事件与 PT 告警是"运行失败"——操作者自己按的停止，被自己的告警系统报成了故障。
3. 与之配套的并发不变量只活在注释里：`EvaluationRun_one_active_per_subject_version` 部分唯一索引没有出现在任何消费仓迁移中，`startRun` 的 409 与 `isUniqueViolation` 都是死路径，两个并发 dispatch 会同时开 run。

三条同一根因：**run 的终态事实没有被行与执行两侧的职责边界固定下来**。

## 决策

### D1. 执行前的 fence 与写前的 fence 是同一条规则

`execute()` 在 `try` 的第一行、任何 provider 调用之前调用 `assertActive`；写前 fence 保持不变。证据采集是副作用发生地，只 fence 写等于允许"为一个已死的 run 去碰目标"。心跳可以更早开始（它只 touch 活跃行），但 fence 必须先于第一次读。

### D2. 终态发布读行，不读代码路径

失败分支改为 `settleFailure`：

- 行仍活跃 → `markFailed` 成功，落库文本即所有通道的文本（ADR-032 D5 不变）；
- 行已被关闭 → 回读行：`CANCELLED` 一律不发布任何终态事件、不通知 observer（取消不是 run 结局，它已经有操作者这一个知情人）；`FAILED` 用行内 reason（reaper 的文本）发布，与既有的"行内文本为准"一致；
- 行不可读 → 退回本次执行自己的错误文本，调用方仍原样 rethrow，绝不吞掉原始错误。

骨架不为取消新增 `evaluation.run-cancelled` 事件：取消是请求侧动作，它的记录是 run 行的状态与 `failureReason`，不是一条结局广播。

### D3. 并发不变量由消费仓迁移落地

部分唯一索引是 Prisma 表达不了的，所以它属于消费仓的 raw-SQL 迁移，与本模块 `prisma/schema.prisma` 注释里的定义逐字一致（`WHERE "status" IN ('QUEUED','RUNNING')`）。迁移必须先收敛历史上被竞态写出的重复活跃行（保留最早一行，其余置 FAILED 并写明原因），再建索引；否则迁移在生产上会因重复数据直接失败。nightwatch-backend 的 `20261221090000_evaluation_run_single_active` 即此实现。

## 影响

- `evaluation-runner.service.ts`：`execute` 前置 fence；`persistFailure` → `settleFailure`（返回 `null` 表示"行已 CANCELLED，无事可发布"）。
- 单测：`evaluation-runner-events.test.ts` 新增"停止的 run 不取证、不发布失败"与"采集中被取消的 run 不发布失败"两例；两者在旧实现下红。
- 消费仓：新增一条迁移；`startRun` 的 409 与 `P2002` 映射自此可被真实触发，代码无需改动。
- 取消的语义变化：停止一个 run 之后，通知渠道不再收到"运行失败"。依赖该事件的宿主（PT 告警）因此只会在真正的失败上响。