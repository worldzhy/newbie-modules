# ADR-087: penetration-testing 的执行审计与判定只记录事实

状态：已采纳
日期：2026-12-20
归属：registry 模块契约（penetration-testing）
Supersedes: 无（ADR-075 §3 的"执行审计在 collect 内立即写、KILLED/CLEANUP_FAILED 只落 feature"继续生效；本 ADR 收紧谁写、写什么、门禁读什么）

## 背景

`PenetrationTestingExecution` 存在的理由是"进程死了也知道摸过哪些地址"。评审发现它在三处会失真：

1. **停止运行会改写执行结果**。`stopRun` 在把 run 标记 CANCELLED 之后，又按 `auditId` 把执行行强写为 `KILLED`。扫描在该时刻有两种形态：行还没建（在途），随后的真实结果被记成 `SUCCEEDED` 或 `FAILED`；行已完成，真实 `SUCCEEDED` 被改写成 `KILLED`，抹掉"确实完成并触碰过目标"这一事实。模块也无法终止已在 runner 内运行的扫描，写 `KILLED` 本身就不成立。
2. **执行快照可能挂到别人的 run 上**。`resolveRunId` 用 `(subjectId, ruleSetVersionId, status=RUNNING)` 的 `findFirst` 猜当前 run；同一版本并发派发（`EvaluationRun` 的"每 subject 每版本仅一个活跃 run"目前只有注释与测试 fake，缺部分唯一索引）时，猜中的可能不是自己，第二条还会撞 `runId` 唯一约束。
3. **L4 恢复门禁读不到"未确认完成"**。门禁只读"按 `startedAt` 最新的那条 L4 行"，并且只认 `CLEANUP_FAILED`，比较值取 `startedAt`。于是在途保存 scope（`scopeUpdatedAt > startedAt`）会遮蔽随后的清扫失败；后续一次成功 L4 会完全遮蔽更早的失败；行停在占位 `FAILED`/`finishedAt=null`（执行器抛错）时门禁认为"没有失败"；动作中途进程被硬杀时更是没有任何行。
4. **判定静默丢弃畸形 finding**。evidence 里 `layer="finding"` 但 payload 读不出必填字段时，判定 `continue`，而 coverage 仍把该 evidence 计入 `evaluated`、`skipped.total=0`，run 以 SUCCEEDED 收尾——结论建立在被丢掉的数据上。

## 决策

### D1. 执行结果只有一个写入者

`finish` 是 `outcome` 的唯一写入者，写执行器报告的结果；`KILLED` 时同批写 `killedAt`。停止运行只改骨架 run 行（CANCELLED + 原因），不再触碰执行行；执行行随后照实记录"这次扫描做了什么"。`markKilled`/`linkRun` 两个没有调用方的方法随同删除。

### D2. 执行行按 auditId 绑定 run

`resolveRunId` 改为按 `judgmentConfig.auditId` 查运行行——auditId 由 `startRun` 生成并写入该 run 的 `judgmentConfig`，一对一，不再依赖"当前 RUNNING"的猜测。查不到即拒绝写无归属的快照（fail-closed）。这不替代缺失的部分唯一索引（R112-01），但让审计归属不再依赖它。

### D3. L4 恢复门禁读"未确认完成"

L4 在动作执行**前**先写占位行（未解析快照），动作返回后写真实快照并 `finish`；这样后端若在动作中途被硬杀，留下的未完成行就是"目标可能没清干净"的唯一证据。

门禁输入改为 `l4RecoveryPendingAt`：取该 subject 最近一条**未确认完成**的 L4 执行行——`outcome = CLEANUP_FAILED` 或 `finishedAt = null`（已登记但未完成，含执行器抛错与进程死亡两种情况）——以其 `finishedAt ?? startedAt` 与 `scopeUpdatedAt` 比较。保存 scope 仍然是唯一的恢复动作（ADR-082 D1），但只有在失败/中断**完成之后**保存才算恢复；更晚的成功 run 不再遮蔽它。

### D4. 判定不静默丢弃

`layer="finding"` 的 evidence 必须能读出完整引擎 finding，否则整次判定拒绝（BadRequest），run 失败而非"干净通过"；非 finding 层（target/scan/action）照旧跳过。未知引擎规则在允许集合含 `unclassified` 时落 `unclassified`，不含时同样拒绝——不再用"第一个允许判据"兜底（L3 的允许集合只有 `confirmed-exploit`，兜底等于把任意 finding 变成已确认高危）。

## 影响

- 模块：执行服务、run 服务、evidence provider、configuration 服务、gate、judgment/mapping 与单测。
- 语义变化：停止 run 后，执行行显示执行器真实结果，run 行显示操作者的停止动作；L4 在一次失败或中断后必须重新保存 scope 才能再次发起；畸形 finding 会让 run 失败。
- 遗留：骨架 `EvaluationRunnerService.execute` 在 `collect` 前不校验 run 是否已被停止，停止一个 QUEUED run 仍会执行一次扫描；该缺陷在 evaluation 骨架，另记。