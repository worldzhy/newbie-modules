# ADR-091: 结论只能声称已检查的事实

状态：已采纳
日期：2026-12-21
归属：registry 模块契约（evaluation 骨架 + security-evaluation）
Supersedes: 无。补足 ADR-020 D5.2 的空集与解析分支、ADR-022 D3 / ADR-037 D9.4 的预算分支

## 背景

round112 的四条 finding 指向同一个缺口：**骨架允许一次 run 把"没看见"写成"不存在"。**

1. INTEL 采集在 scope 实体为空时返回空清单，判定又在候选为空时直接返回空判定；run 以 SUCCEEDED 结束，`resolveAbsentFindings` 把这个 subject 上所有 OPEN 的 threat-intel finding 关掉。而"实体为空"意味着没有可匹配对象，"候选为空"意味着这一轮没有任何情报材料可复核——两者都不构成"问题已消失"。
2. OSV `querybatch` 只校验响应是对象：`results` 短于查询数或整体缺失时，缺项的包按"无漏洞"处理，既不进 `failedPackageKeys`，也不进 skipped，coverage 仍声称这些包已被判定。
3. `lastSeenAt` 取 `run.startedAt`，不是单调量。同 standardKey 的两个版本并发时，先开始、后完成的 run 会把时间戳回退，另一个 run 的解析窗口因此把这个"刚被观测过"的 finding 判为 RESOLVED。CAS 落败后的兜底 `updateMany({ where: { id } })` 没有守卫，还会把并发写出的状态覆盖掉：一条已被并发解析的 finding 即使本次观测到了，也不会被重开。
4. `validateCoverageStats` 的三处漏洞让 coverage 变成可以被调用方断言的事实：`evaluated` 省略 `items` 即跳过 manifest 归属校验；`skipped.items` 与 `evaluated` 可以指向同一个 id（同一材料同时被"判定"和"丢弃"）；`unconsumed` 完全由调用方给出，不与 manifest 相减。

共同根因：**覆盖与缺席都是关于"检查过什么"的事实，却由结论一侧自行声明。**

## 决策

### D1. 空材料集不是结论，是失败

采集层不得以"空清单"作为成功返回。threat-intel 没有 scope 实体时抛 `BadRequestException`，与 DEPENDENCY 缺 lockfile / 无包、CODE_SCAN 无可扫文件同一纪律：一次对空集运行的评估会报出不实的干净结果。`emptyCollection()` 因此删除。

### D2. 两个端口各声明一次 `conclusive`

`EvidenceCollection.conclusive?: boolean` 与 `EvaluationJudgment.conclusive?: boolean` 的语义相同：**本阶段是否检查了复核既有 finding 所需的全部材料**。缺省为 `true`；只有明确 `false` 才是"这一轮的缺席不可作为证据"。

- 骨架按 AND 合成（`mergeJudgments` 亦按 AND 合成多机制），任一阶段为 `false` 时，runner 跳过 `resolveAbsentFindings`：finding 保持 OPEN，`resolvedFindingCount` 为 0，run 仍然 SUCCEEDED。
- security-evaluation 的取值：
  - INTEL 采集：证据预算截断（`overBudgetIds` 非空）为 `false`；negative cache 命中为 `true`（同一签名的判定已存在）。
  - INTEL 判定：re-rank 预算截断、LLM `unavailable`（候选未被判定）、以及**零候选**为 `false`。零候选意味着 7 日窗口内没有任何材料——这与知识源断流不可区分，因此不能关闭 finding；窗口内材料的确为空时，finding 会在下一轮有候选出现后按常规缺席解析。
  - DEPENDENCY 判定：OSV 部分包查询失败为 `false`（这些包本轮无法复核）。
  - 其余机制（CODE_SCAN 的宿主截断文件、低于严重度阈值未送模型的候选）保持 `true`：前者从未注册为 manifest 项、不可能承载既有 finding；后者是与 run 无关的稳定策略。

### D3. 覆盖是由 manifest 派生的事实

`validateCoverageStats`（唯一写入点 `EvaluationResultService.createResult` 前）新增：

- `evaluated.total > 0` 必须列出 `items`，且 `items.length === total`——判定项没有"聚合计数"这种合法形态（ADR-054 的聚合只适用于宿主截断的 skipped）。
- `evaluated` 与 `skipped` 的 id 集合互斥：同一材料不能既被判定又被丢弃。
- 同一桶内 id 不重复。
- 给出 manifest 时，`unconsumed` 必须恰好等于 manifest 减去 evaluated 减去 skipped 的 id 集合；`skipped` 仍允许 `total > items.length`（宿主聚合截断），但它列出的 id 同样参与相减。

### D4. `lastSeenAt` 单调，观测是 CAS 重试而不是一次写

- 观测写入的 `lastSeenAt` 取 `max(现有值, 本次观测时刻)`：先开始、后结束的 run 不能把时钟拨回去。
- CAS 键从 `(id, status)` 扩为 `(id, status, lastSeenAt)`；落败即重读该行并重新决策，因此并发抑制仍然胜出，而被并发解析的行会被本次观测重新打开。重试有界，耗尽即抛冲突（run 失败可重试，不静默写错）。
- 解析侧的 CAS 键已是 `(id, status, lastSeenAt)`，不做改动；单调性使它的"更晚的 run 没再到它"语义成立。

### D5. 外部响应形状是判定的前置事实

OSV `querybatch` 的 `results` 必须是与查询等长的对象数组。缺失、短于查询数或含非对象项时，整块按失败记账（`failedPackageKeys` + `failureNote`），由 DEPENDENCY 判定进入 skipped 并把 `conclusive` 置 `false`；`results[i]` 存在但没有 `vulns` 仍是"无已知漏洞"，这是 OSV 的正常形态。

## 影响

- `evaluation/ports/{evidence.provider,judgment.port}.ts`：新增可选字段，既有实现无需改动。
- `evaluation/evaluation-runner.service.ts`：解析缺席 finding 前的门禁。
- `evaluation/evaluation-invariants.ts`：覆盖校验改为派生校验。
- `evaluation/evaluation-finding.service.ts`：观测写入单调 + CAS 重试。
- `security-evaluation`：intel 采集/判定、dependency 判定、OSV 客户端。
- 测试：`evaluation-invariants.test.ts`、`evaluation-runner-events.test.ts`、`evaluation-finding-lifecycle.test.ts`、`security-evaluation-intel.test.ts`、`security-evaluation-dependency-judgment.test.ts`、新增 `security-evaluation-osv-client.test.ts`。
- 宿主：只同步模块源码，无迁移、无端口/事件变更；`conclusive` 缺省为 `true`，未改动的 feature 行为不变。