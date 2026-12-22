# ADR-090: penetration-testing 的行读取类门禁在执行侧复验

状态：已采纳
日期：2026-12-21
归属：registry 模块契约（penetration-testing）
Supersedes: ADR-082 的"执行期只按冻结快照复验"、ADR-085 D5 的"清扫恢复不再检查"两段的适用边界

## 背景

`POST /security-evaluation/runs`（以及任何调用骨架 `open` 的入口）可以为一个 PT 目标开 run，只要给 `subjectId` + PT 的 `ruleSetVersionId` + `judgmentConfig`。PT 的准入（`requireForRun`：范围、级别输入、清洁恢复、跨级互斥）只在 PT 自己的 `startRun` 里，因此这条路径绕开了它。

上一轮复验确认执行侧的 `assertSnapshotForExecution` 已经重跑 target/verification/level/environment/window 五项，被绕过的只剩两处——而这两处恰好都是"读其它行"的门禁：

- **跨级互斥**：L4 要求该目标没有任何其它活跃 run，其它级别要求没有活跃 L4。它是 per-`(subjectId, ruleSetVersionId)` 唯一索引表达不了的（两级＝两个版本）。
- **L4 清扫恢复**：上一次 L4 执行没有可信收尾（`CLEANUP_FAILED`，或进程死在动作中途没写终态）时，L4 必须停到操作者保存范围为止。

## 决策

### D1. 准入是请求侧体验，执行侧才是安全边界

同一组门禁跑两次：

- **准入**（`requireForRun`）：把"这次 dispatch 能不能发"在请求路径上答成 400/409，不留下注定失败的 run；
- **执行**（`assertSnapshotForExecution`）：在动作发生前再判一次，因为 run 行不携带"它曾被准入过"这个事实——任何入口都能开出一行。

结论落在执行侧：只有它挡住的是真实伤害。互斥与清扫恢复因此进入 `assertSnapshotForExecution`，与既有的六项并列。

### D2. 执行侧的互斥必须排除"提问者自己"

执行时当前 run 自己就是活跃行，所以互斥按 run 的 `auditId`（ADR-087 的执行身份）排除自己。准入侧不需要排除：它的行还不存在。互斥实现因此收敛为 `PenetrationTestingConfigurationService.assertNoConflictingActiveRun(subjectId, level, auditId?)` 一处，准入与执行共用；`PenetrationTestingRunService` 不再自己查活跃 run，也不再依赖 prisma。

### D3. 清扫恢复的执行侧基线是范围行的保存时间

恢复门禁的语义是"范围最后一次保存之后没有未收尾的 L4"。冻结快照里没有这个时间戳，所以执行侧读一次范围行的 `updatedAt`（只读这一列，快照里的值仍是唯一执行依据）。这样两种情形都对：

- 崩溃后操作者保存范围 → 基线晚于崩溃行 → 放行（恢复流程不被破坏）；
- 绕开准入的 run 撞上未收尾的 L4 → 基线早于该行 → 拒绝。

范围行在执行期不存在时直接拒绝（"the run cannot proceed"），不再用 epoch 顶替。

## 非目标：一次性对象仍是操作者的自述

`PenetrationTestingTestObject` 的 `disposable` 与 `locator` 由操作者登记，模块只能要求"可用 = 属于该目标 + kind 匹配 playbook + `disposable = true` + 未过期"（`findUsable` 已全部检查）。`locator` 的形状只有宿主的破坏性动作端口懂，模块校验它等于发明一份宿主契约；而"操作者给自己的真实记录打上 disposable"不是软件不变量。此处是登记即信任的边界，写在这里以免被再次当作漏检。

## 影响

- `penetration-testing-configuration.service.ts`：新增 `assertNoConflictingActiveRun` / `activeStandardKeys`；`requireForRun` 末尾调用；`assertSnapshotForExecution` 增加 `auditId` 参数、复验互斥、读范围行 `updatedAt`、开启清扫恢复；`evaluate` 的 `checkCleanupRecovery` 开关消失（不再有调用方关掉它）。
- `penetration-testing-run.service.ts`：去掉 `prisma` 依赖与本地互斥块，准入只剩一次 `requireForRun`。
- `penetration-testing-evidence.provider.ts`：把 `auditId` 传给执行期复验。
- 单测：新增四条互斥用例（准入两级、执行侧排除自己、执行侧抓别的 run）与一条执行侧清扫恢复用例；阴性对照（移除执行侧两处检查）令其中两条转红。