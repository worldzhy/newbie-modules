# Expert Review round112 — evaluation 骨架 + security-evaluation + penetration-testing

- 日期：2026-12-11（Asia/Shanghai）
- scope：`modules: [evaluation, security-evaluation, penetration-testing]`
- 评审方式：只读。未改代码、未建迁移、未动 backlog；按协议 §6 追加 findings 台账。
- 并行路数：5 个子代理（骨架 / SE 网络情报层 / SE 资产报告保留期 / PT 全量 / 装配与文档），另 1 个独立反驳代理复核 P1。上限 5，无排队重跑。

## 1. 锚点

| 仓 | branch | HEAD | 工作树 | 角色 |
| --- | --- | --- | --- | --- |
| newbie-modules | dev | `9614099` | 0 dirty | 模块真源（scope 主仓） |
| nightwatch-backend | dev | `5294ea36` | 0 dirty | 装配面（三个模块均装配） |
| nightwatch-frontend | dev | `f8bf2a8d` | 0 dirty | 只读消费面（DTO/页面抽查） |
| devbie | dev | `df797d8d` | 1 dirty：`.trae/documents/backlog.md`（不属于被审域） | CLI/门禁工具 |

评审开始 2026-12-11 18:57 CST，结束 2026-12-11 19:12 CST。并行会话：无。所有结论均基于上述 HEAD；无 provisional 项。

## 2. 范围与方法

- scope 解析：三个模块真源均在 `newbie-modules/packages/modules/<key>`；装配面 `nightwatch-backend/newbie-modules.json` 同时列出 `evaluation`、`security-evaluation`、`penetration-testing`（另有 `developer-evaluation`，不在本轮 scope，仅在其消费骨架契约时引用）。
- 装配一致性（executed，2026-12-11）：
  - `diff -rq packages/modules/evaluation /Users/worldzhy/src/nightwatch-backend/src/modules/evaluation` → 空
  - `diff -rq packages/modules/security-evaluation ...` → 空
  - `diff -rq packages/modules/penetration-testing ...` → 仅 registry 侧多一个未跟踪空目录 `packages/modules/penetration-testing/authorization`（`git ls-files` 无条目，不进入载荷）
- 规模（executed）：`for m in ...; do find $m -type f | wc -l; find $m -name '*.test.ts' | wc -l; done` → evaluation 33 文件 / 8 测试；security-evaluation 83 / 16；penetration-testing 27 / 6。
- 风险分区：骨架运行语义与并发、finding/结果不变量、SE 网络情报层、SE 资产/报告/保留期、PT 配置与破坏性门禁、装配/权限/调度/文档。
- 反驳轮：独立代理只拿到三条 P1 的「结论 + file:line」，未拿到主会话推理。结论 1、3 确认成立；结论 2 确认链路成立但建议降级为 P2，主会话裁决见 R112-02。
- 执行限制：两仓 `node_modules` 的 esbuild 为 linux-arm64，darwin 上无法按仓库脚本跑 vitest/tsx；本轮 executed 证据限于 grep/diff/CLI lint/tsc（子代理执行）/纯函数探针/正则计时。未连数据库、未启动服务。

## 3. 结论摘要与维度评分

本轮无 P0。P1 三条：骨架核心并发不变量在消费仓**没有数据库约束**（R112-01）、PT 门禁可被另一条运行入口绕过（R112-02）、PT 模块清单缺依赖导致 registry 门禁在 HEAD 上红灯（R111-01，carry-over）。P2 集中在 SE 的 fail-open 静默清洁、外部内容无上限、GET 写副作用，以及骨架取消/观测通道与 finding 时间戳回退。

| 维度 | 分数（10 制） | 依据 |
| --- | --- | --- |
| 安全 | 5 | 无 P0；PT 破坏性门禁有可达绕过；SSRF 主链路防护完整，但 egress/知识抓取边界不一致 |
| 架构 | 6 | 端口/骨架分层清晰、装配零漂移；per-run config 成为跨 feature 的非受控总线 |
| 契约 | 5 | README 的并发/fencing/coverage 承诺与实现有差距；ADR-080 已采纳未实施无状态标注 |
| 测试 | 5 | 单测覆盖主要守卫，但并发测试用 fake 索引自证，关键 DB 约束无人验证 |
| 门禁 | 3 | registry 模块 lint 在 HEAD 失败；权限覆盖门对无装饰器路由永久盲区 |
| 治理 | 6 | ADR-079 落地干净；ADR-088/079 取代关系缺登记；运行时取证能力受环境限制 |

## 4. P0

无。

## 5. P1

### R112-01 — evaluation 并发不变量没有数据库约束，唯一的 409 防线不存在

- 仓/暴露面：newbie-modules + nightwatch-backend，**live**。
- 证据（executed grep，HEAD 见 §1）：
  - 契约要求：`packages/modules/evaluation/README.md:87-98`（“Without this index the invariant is not enforced”）。
  - 消费仓迁移全量：`grep -rn "CREATE UNIQUE INDEX.*WHERE" prisma/migrations` → 无匹配；`EvaluationRun` 只有普通索引——`prisma/migrations/20261110000000_init/migration.sql:1515`（`EvaluationRun_subjectId_ruleSetVersionId_idx`）与 `:1518`（status）。
  - 索引名只出现在注释与测试 fake：`prisma/models/evaluation.prisma:183`、`src/modules/evaluation/prisma/schema.prisma:180`、`src/modules/evaluation/evaluation-run.service.ts:344`、`evaluation-run-concurrency.test.ts:60`。
  - `startRun` 在 insert 前**不查询**活跃行：`evaluation-run.service.ts:121-152`；唯一冲突处理 `isUniqueViolation`（`:340-345`）因此是死分支。
- 可达性：任何能触发 run 的已登录用户（PT 入口登录即可，SE 入口需 `EvaluationRun.Create`，MEMBER 已继承）。
- 影响：同一 `(subject, version)` 可同时存在多条 QUEUED/RUNNING；并发 409 永不返回；PT `resolveRunId` 用 `findFirst`（`penetration-testing/evidence/penetration-testing-evidence.provider.ts:158-169`）会把执行审计行归属到任意一条活跃 run；`evaluation-run-concurrency.test.ts:49-69` 用 fake 索引伪造 P2002，给出虚假保证。
- 复现：对同一 subject 与同一已发布版本并发两次 `POST /security-evaluation/runs`，得到两条活跃行（static 推断；需真实 PG 验证）。
- 修复方向：在消费仓新增 raw SQL 迁移创建部分唯一索引（Prisma 无法表达）；CI 增加 `pg_indexes` 断言；并发测试改用真实数据库或至少对迁移文件做静态断言。
- 置信：static（迁移 grep executed；运行时未连库）。

### R112-02 — PT 的“配置必须 ready / L4 清理失败暂停”门禁可被 security-evaluation 的运行入口绕过

- 仓/暴露面：newbie-modules + nightwatch-backend，**live**。
- 链路（逐环已读码）：
  1. `security-evaluation.controller.ts:270-286` 的 `POST /security-evaluation/runs` 接受任意 `subjectId`、可选 `ruleSetVersionId`、任意 `judgmentConfig`（`security-evaluation.dto.ts:299-313`，仅 `@IsUUID`/`@IsObject`）。
  2. `security-evaluation-run.service.ts:51-56` 只做自身 web-origin 门禁；非 web-origin subject 无 material 行即放行（`:77-83`）。
  3. 骨架只校验 `version.subjectKind === subject.kind`（`evaluation-run.service.ts:121-132`），不校验 subject 的 `subjectType` 与调用方 feature 的归属。
  4. PT evidence provider 直接使用 runConfig：`auditId`、`configurationId`、`configurationSnapshot`（`penetration-testing/evidence/penetration-testing-evidence.provider.ts:73-93`）。
  5. `assertSnapshotForExecution` 只做值合法校验，不校验 `configurationId` 对应本 subject+level 的已存行（`penetration-testing/configurations/penetration-testing-configuration.service.ts:137-155`），且以 `cleanupOverride=null`（`:151`）短路 `lastL4CleanupFailedAt`（`:194-199`），使 gate 的 `L4_CLEANUP_PENDING_RECOVERY`（`gate/penetration-testing-gate.ts:99-109`）永不触发。
  6. PT 自己的准入 `requireForRun`（`configuration.service.ts:115-134`）与跨级互斥（`runs/penetration-testing-run.service.ts:47-59`）只存在于 PT 入口。
- 可达性：已登录且持 `EvaluationRun.Create` 的用户（MEMBER 继承）；PT 自身入口本来对全部登录用户开放（ADR-078 D4），因此**不构成提权**，而是安全门禁被绕。
- 影响：在没有保存过 ready 配置、或上一次 L4 清理失败尚未恢复的情况下，仍可发起 L4 破坏性动作；与 R112-01 叠加可并发多条活跃 run。剩余硬约束仍在：target 必须 `VERIFIED + NON_PRODUCTION`、playbook 已登记、test object 可用且未过期、destructive port 已绑定。
- 反驳轮分歧与裁决：反驳代理确认链路成立，但主张降 P2（PT 入口更宽松，绕过不放大权限面；L4 仍有 target/testObject 约束）。主会话裁决维持 **P1**：`L4_CLEANUP_PENDING_RECOVERY` 是破坏性路径唯一的安全事实来源，绕过它意味着“目标可能仍处于脏状态”这一前提被取消，属于“任意登录用户可达 + 破坏性写（非生产）”的影响档。
- 修复方向：feature 入口只派发自己的 subject（SE 侧校验 `subjectType === "security-evaluation"`，PT 侧校验 `subjectType === "penetration-testing"`）；或由骨架把 `judgmentConfig` 的写权限交给声明了该 kind 的 feature，禁止跨 feature 注入。
- 置信：static（调用链完整；未实跑）。

### R111-01（carry-over，仍 open）— penetration-testing 漏声明 alert-center，registry 模块门禁在 HEAD 失败

- 仓/暴露面：newbie-modules，artifact（新宿主装配门禁）。
- 证据（executed，HEAD `9614099`，工作树干净）：
  - `node /Users/worldzhy/src/devbie/packages/newbie-cli/dist/index.js modules lint`（cwd=newbie-modules）→ `x [penetration-testing] imports '@modules/alert-center' but does not declare it in moduleDependencies`，`Layer lint found 1 problem(s).`
  - `npx --yes @devbie/newbie-cli@1.20.0 modules lint`（CI pin）→ 同一条 error。
  - import 点：`packages/modules/penetration-testing/runs/penetration-testing-run.service.ts:5`；清单 `newbie.module.json` 只有 `["evaluation","security"]`。
- 影响：`newbie modules add penetration-testing` 按 `requires.modules` 拉闭包（devbie `packages/newbie-cli/src/assemble/module-graph.ts:46`），新宿主不会带入 alert-center → 编译/启动失败；现有 nightwatch 宿主因另行列了 alert-center 未受影响。
- 状态：devbie round111 报告已记为 P1 open（`.trae/documents/reviews/expert-review-2026-12-07-round111-module-registries.md:80`），本轮复核仍存在，不新建 ID。
- 置信：executed。

## 6. P2

| ID | 仓 | 标题 | 暴露面 | 可达性 | 证据（file:line） | 置信 |
| --- | --- | --- | --- | --- | --- | --- |
| R112-03 | newbie-modules | INTEL 在“零 scope 实体/零候选”时返回空判定，run SUCCEEDED 且 `resolveAbsentFindings` 关闭该 subject 全部 threat-intel OPEN finding（R31-01 同类 fail-open） | live | 持 `EvaluationRun.Create` 手动触发 | `security-evaluation/evidence/security-evaluation-evidence.provider.ts:162`；`judgment/intel/security-evaluation-intel.judgment.ts:69-71`；`evaluation/evaluation-runner.service.ts:219`；对照 code-scan 的显式拒绝 `judgment/code-scan/security-evaluation-code-scan.mechanism.ts:186-199` | static |
| R112-04 | newbie-modules | OSV querybatch 只校验“是对象”，不校验 results 长度；响应缺项被当作“无漏洞”，coverage 仍声称已判定 | live | 被动（依赖外部 API） | `judgment/dependency/security-evaluation-osv.client.ts:65-78,126-129` | static |
| R112-05 | newbie-modules | knowledge 抓取无响应体上限，RSS 正则对未闭合 `<item>` 二次方回溯；在 API 进程内可长时间阻塞事件循环 | live | 被动（daily intel job 拉外部源） | `knowledge/adapters/http.util.ts:41,66`；`knowledge/adapters/rss.util.ts:26`；`knowledge/security-evaluation-knowledge.service.ts:101,114`；实测 400KB 未闭合标签 7166ms（命令见 §9） | executed（计时）+ static |
| R112-06 | newbie-modules + nightwatch-backend | `markCancelled` 后 runner 的 catch 无差别广播 FAILED：行是 CANCELLED、事件与告警是“运行失败”；PT 停止按钮会 raise 一条 run-failed 告警 | live | PT 停止操作者 | `evaluation/evaluation-runner.service.ts:236-246`；`evaluation/evaluation-run.service.ts:190-200`；`penetration-testing/runs/penetration-testing-run.service.ts:142-160,91-106` | static |
| R112-07 | newbie-modules | `lastSeenAt` 非单调（取 run.startedAt）+ CAS 输掉后的 `updateMany({id})` 无守卫，可让同 standardKey 双版本并发时“刚被另一 run 观测”的 finding 被下一次 run 解析为 RESOLVED | live | 双版本并发（README 明确支持） | `evaluation/evaluation-finding.service.ts:282-307`；解析侧 `:100-120` | static + inferred |
| R112-08 | newbie-modules | coverage 校验可绕过：`evaluated` 省略 `items` 即跳过 manifest 归属校验；`skipped.items` 不校验属于 manifest；同一 id 可同时计入 evaluated 与 skipped（已执行探针） | source（直接调用 `createResult` 的 feature 代码） | 模块代码误用；runner 正常路径不可达 | `evaluation/evaluation-invariants.ts:169-219`；`evaluation/evaluation-result.service.ts:71-89`；探针 P1/P1b/P2/P3 均返回 `[]` | executed（子代理探针）+ static |
| R112-09 | nightwatch-backend + newbie-modules | web-origin 归属重验只剩读模型副作用：项目读请求会触发外部 DNS/HTTPS 与写库（GET 有副作用，且 ADR-079 删除 scan job 后无周期性触发） | live | 任一项目读路径 | `src/application/evaluation/project-subject.provider.ts:267-284`；`src/modules/security-evaluation/assets/security-evaluation-web-origin.service.ts:281-312`；README 仍称周期性重验 `security-evaluation/README.md:46-48` | static |
| R112-10 | newbie-modules | ADR-079 删除 weekly 派发后，PT 的惰性重验（`listActiveVerified`）与 `deactivate` 无任何消费方；`VERIFIED` 目标不再过期，域名易主后仍可被 L1–L4 触达 | live/source | 无人调用即永不重验 | `penetration-testing/assets/penetration-testing-target.service.ts:266-307,384-387`；`penetration-testing.constants.ts:212-215`；全工作区 grep `listActiveVerified` 仅 SE 有调用方 | static |
| R112-11 | newbie-modules | L4 执行审计以占位 `outcome="FAILED"` 建行；runner 超时/进程崩溃时审计停在 FAILED，清理门禁读不到 `CLEANUP_FAILED`，下一次 L4 直接放行 | live | L4 触发者（时序条件） | `penetration-testing/evidence/penetration-testing-execution.service.ts:37-56,49`；`configurations/penetration-testing-configuration.service.ts:214-221` | inferred |
| R112-12 | nightwatch-backend | ADR-079 要求删除的两个 `JobSchedule` 行只有 spec 散文说明，无迁移/脚本；缺 handler 的启用行会持续写 failed JobRun | ops/source | 部署期 | `nightwatch-backend/.trae/documents/specs/security-evaluation-evidence-and-intel/spec.md:161`；`src/modules/job-scheduler/scheduler/job-scheduler.service.ts:119-141,347-350`；`prisma/migrations/**` 无 DELETE | static（未查库） |

补充说明：

- R112-03 与 R31-01 的区别：R31-01 是“scope 不可解析仍判成功”，已修（现在返回 `null` 抛 400）；本轮剩的是“可解析但实体/候选为空”这一合法空集分支，缺少 skipped 记账或显式拒绝。
- R112-05 的对照：同仓 well-known 抓取明确设 4096 字节上限（`src/application/security-evaluation/web-origin-verification-fetch-access.ts:9-10,89-105`），knowledge 路径违反同一纪律。
- R112-09 同时违反 HTTP 契约（GET 只读、无副作用）与可用性（读请求阻塞在外部 I/O 上）。

## 7. P3

| ID | 仓 | 标题 | 证据（file:line） | 置信 |
| --- | --- | --- | --- | --- |
| R112-13 | newbie-modules | 报告 `latestResultsBySubject` 用 `findMany({distinct})` 无 `take`，注释自称受 R5-P2-06 约束，实际 `distinct` 在查询引擎侧去重、行仍全量取回 | `security-evaluation/reporting/security-evaluation-report.service.ts:187-200` | inferred |
| R112-14 | newbie-modules | ADR-080 状态“已采纳”且 Supersedes 用现在时描述“删除 matchEvidence/证据只随 finding 删除”，但代码仍执行旧契约，无“阶段 1 待实施”状态标注 | `.trae/documents/decisions/ADR-080-finding-owned-evidence.md:3-6,66-72`；`evaluation/evaluation-finding.service.ts:63-86`（无证据参数、无事务）；`security-evaluation.controller.ts:377-441` | static |
| R112-15 | newbie-modules | finding 详情 `observedAt` 被伪造成请求时刻：JsonB 读回的是 ISO 字符串，`instanceof Date` 恒 false | `security-evaluation.controller.ts:424`；`evaluation/evaluation-result.service.ts:127-134` | static |
| R112-16 | newbie-modules | reaper 与存活 runner 可能各发一次同文本终态事件；README“terminal events fire exactly once”只覆盖多副本 reaper 之间 | `evaluation/evaluation-runner.service.ts:109-130,236-246`；README:99-111 | static + inferred |
| R112-17 | newbie-modules | fencing 是“每阶段一次”而非 README 所述的“before every write”；finding 循环与逐条 resolve 通知可在 run 被 reap 后继续写入 | `evaluation/evaluation-runner.service.ts:211-221`；`evaluation/evaluation-finding.service.ts:82-86,111-131`；README:99-103 | static |
| R112-18 | newbie-modules | 抑制/重开无状态守卫（对已 SUPPRESSED 再 suppress、对 OPEN 再 reopen 会重复发通知）；checkpoint.status 是自由字符串 | `evaluation/evaluation-finding.service.ts:140-186`；`evaluation/evaluation-decision.dto.ts:132-136` | static |
| R112-19 | newbie-modules | 报告聚合静默偏差：未知 severity 使 `open ≠ Σ bySeverity`；缺失/非法 urgency 一律记 P4 并参与 topOpen | `security-evaluation-report.service.ts:229-243,415-419` | static |
| R112-20 | newbie-modules | `GET /executions/:auditId` 的 `auditId` 只做 `@IsString`（列为 Uuid，非 UUID 会 500 而非 400）；executions 用 offset/limit 反推 page，pageSize>200 或负值时页码/偏移错 | `penetration-testing/penetration-testing.dto.ts:511-516`；`penetration-testing.controller.ts:266-275`；`evidence/penetration-testing-execution.service.ts:84-86,117` | static |
| R112-21 | newbie-modules | L1–L3 未知引擎规则兜底到 `[...allowedCriteria][0]`；L1 允许集无 `unclassified`，未知规则被报成具体高危判据（当前 runner 只产出已知规则，换引擎即成真） | `penetration-testing/judgment/penetration-testing.mapping.ts:60-77`；`penetration-testing.constants.ts:96-102` | static |
| R112-22 | newbie-modules | 文档-实现漂移：README 称并发不变量“装配后用消费仓数据库验证”（实际无人验证）；Tables/Ports 未收录 `evaluation-asset-verification.ts`；决策 DTO 写三桶而代码/库是四桶 | `packages/modules/evaluation/README.md:54-64,120-141,219-231`；`evaluation/evaluation-asset-verification.ts:1-60`；`evaluation/evaluation-decision.dto.ts:206-210` | static |
| R112-23 | newbie-modules | 骨架内的 `evaluation-asset-verification.ts` 携带 origin 核验词汇且仅 PT 使用，按模块准入标准更适合宿主 `src/application/` | `evaluation/evaluation-asset-verification.ts:1-60`；消费方 `penetration-testing/.../penetration-testing-target.service.ts:15-19` | static（判断性） |
| R112-24 | nightwatch-backend + newbie-modules | ADR-079 未把承载 weekly 派发条款的 `ADR-088 D2` 列为 superseded；宿主注释仍写“daily scan / scheduler 派发” | `nightwatch-backend/.trae/documents/decisions/ADR-088-penetration-testing-configuration-cutover.md:28-32`；`src/application/evaluation/evaluation-wiring.module.ts:6-9`；`src/application/evaluation/project-subject.provider.ts:20-34`；`src/modules/security-evaluation/security-evaluation-run.service.ts:29` | static |

## 8. 误报剔除

- 「PT 绕过入口直接信任 runConfig」——**措辞过强**：`normalizeConfigurationSnapshot` 仍强制等级字段与互斥，`evaluatePenetrationTestingGate` 仍校验 target 状态、环境、维护窗口、playbook 与 test object。R112-02 只保留“未绑定已存配置 + 关闭清理门禁 + 绕过互斥”三点。
- 「`recordFindings` 传 `verdicts: []` 使既有校验失效」——**不成立**：validator 本就不含跨集合完整性校验；真正缺口是“从未存在判据必须被处置的校验”，已并入 R112-08 的正面/负面清单。
- 「前端 add-asset 可用 web-origin 经 ingest 绕过验证」——**已不成立**：前端走 `POST /subjects` 且 kind 限三种；R51-02 只剩直连 API 的未知 kind。
- 「对 CANCELLED 计划再决策可改写结果」——**不成立**：`decidePlan` 是 `WHERE status = OPEN` 条件写，关闭后冻结（`evaluation-remediation.service.ts:99-114`）。
- 「人工抑制会被并发 run 冲掉」——**不成立**：`updateFinding` 的 observation 不含 status，SUPPRESSED 行只刷新观测字段。
- 「DI 断裂 / 未绑定端口静默跳过」——**不成立**：必需端口 `moduleRef.get` 失败即抛；observer 单独容错且失败不影响 run。
- 「http origin 是唯一失败通道」——**低估**：`https://hostname` 同时丢端口，非 443 的 https 也恒失败（见 R51-04 复验）。

## 9. 已核验通过的不变量

1. **装配一致**：三模块 `diff -rq` 零内容差异（PT 仅未跟踪空目录）；`newbie-modules.lock.json` 143 个文件的 sha256 与宿主逐一比对 0 不一致（子代理 executed）。
2. **权限种子完整**：`module/evaluation` 7 个模型与 `module/security-evaluation` 9 个模型全部被 `Security Evaluation` / `Developer Evaluation` 组覆盖，两组均被 MEMBER 继承；三模块 controller 上出现的 atom 全在 supply 内（PT 零装饰器按 ADR-078 D4 为设计豁免）。
3. **ADR-079 模块侧彻底**：三模块内 `SECURITY_EVALUATION_SCHEDULES|FINDING_STALE_AFTER_DAYS|ASSET_STALE_AFTER_DAYS|staleOnly|lastSeenBefore|assets.stale|gapStaleAssetsHint|recommendedInterval` 零命中；报告 `assets` 只剩 `total`；README 调度段删除。
4. **ADR-079 宿主侧落地**：`security-evaluation.scan.job`、`penetration-testing.scan.job` 已删除；intel job 只 `collect + prune`；新增 maintenance job 并在 `scheduled-jobs.module.ts` 注册；无自动派发 subject run 的路径；两仓 `tsc --noEmit` 无诊断（子代理 executed）。
5. **契约漂移为零**：backend/frontend grep 已删字段零命中；`src/api/_gen/api.ts` 无 stale/recommendedInterval/lastObservedAt，PT 路由与 remediation-plan 路由已生成。
6. **manifestHash 只由骨架计算**：唯一写入点 `evaluation-result.service.ts:98`；结果快照除 review 三列外无更新路径（`:181-189`）。
7. **判据不可变**：版本更新 `WHERE publishedAt IS NULL`；criterion 增删改 `FOR UPDATE` + 事务；发布拒绝零 criterion 版本（`evaluation-criteria.service.ts:65-107,135-212`）。
8. **finding 身份与抑制语义**：唯一索引真实存在（init migration `:1536`，d6 改名迁移 `:147`）；`firstSeenAt` 不重写；SUPPRESSED 被重新观测时抑制保留。
9. **端口注册 fail-closed**：必需端口缺失即抛；observer 失败只 warn（`evaluation-provider.registry.ts:46-60`）。
10. **reaper 多副本正确**：条件写 `(id, ACTIVE, updatedAt 原值)`，只有关闭成功者上报；`reapInFlight` 防重入（`evaluation-run.service.ts:315-332`，测试 `evaluation-stale-reaper.test.ts:74-111`）。
11. **决策面权限齐全**：7 个端点全部带 `@RequirePermission`（`evaluation-decision.controller.ts:44-140`）。
12. **SSRF 主链路防护完整**：模块只放 https；宿主 `assertPublicHttpUrl/requireHttps/assertPubliclyResolvable`；sidecar 逐 IP 判私网/回环/链路本地/保留/组播，重定向逐跳复验且上限 3；验证抓取 4096 字节上限（`web-origin-probe-access.ts:104-110`、`web-origin-verification-fetch-access.ts:44-105`、`services/web-scanner/server.py:51-56,108-138,226-258`）。
13. **CODE_SCAN 全链路 fail-closed**：scope 不可解析、全文件不可判、缺 excerpt、空清单/全读失败均抛错；缓存写失败只降级缓存。
14. **OSV 失败分类正确**：30s 超时、chunk 失败进 skipped、全部失败抛错、详情失败不删 finding（短响应缺口见 R112-04）。
15. **lockfile 解析无路径穿越/循环**；0 包显式抛错；YAML 别名炸弹被库默认上限拦截（executed：10 层别名 → `Excessive alias count`）。
16. **PT 快照服务端独占**：写面只 `{subjectId, level}`；历史/在途 run 回放快照，不读当前配置；目标 material 变更会关闭在途 run；无凭据存储。
17. **PT 破坏性动作硬约束（除 R112-02 外）**：L4 仅 NON_PRODUCTION、维护窗口准入+执行双检、playbook 固定目录、testObject 属主/kind/未过期、runner 侧再次校验公网地址与 CIDR。
18. **PT 无“审批后可执行”不变量是 ADR-078 显式决策**，不作为缺陷。
19. **SE 读面不泄漏验证 token**；material 读写按 kind 拒绝跨字段；PUT/PATCH 默认值语义与 ADR-072 一致。
20. **excerpt 读侧有 cutoff**（R34-11 已修）：`security-evaluation-code-scan-excerpt.service.ts:55-57` 与 prune `:67-70` 同切口，`save()` 刷新 `updatedAt`。

## 10. 覆盖率清单

**已审**：

- `evaluation` 全模块 33 文件：运行状态机、runner/reaper、finding/result/criteria/subject、invariants、decision controller、ports、schema、README、8 个测试（静态阅读 + 单项纯函数执行）。
- `security-evaluation` 全部 83 文件中的：controller、run service、asset service（ingest/material/delete/知识项）、web-origin service、web-posture/aws-config/code-scan/intel/dependency evidence+judgment、OSV client、lockfile、knowledge adapters、report、retention、persistence、constants、DTO、README；16 个测试作对照阅读。
- `penetration-testing` 全模块 27 文件：controller、DTO、run/configuration/target/test-object service、gate、mapping、judgment、evidence/execution、ports、constants、schema。
- 装配面：两仓 `newbie-modules.json/lock`、`modules.config.ts/module.ts`、权限种子、scheduled jobs、前端生成 API 与 SE/PT 页面入口、ADR-079/080/088、findings 台账相关条目。

**明确未审**：

- 前端 UI 的逐页交互与视觉一致性（仅抽查路由与字段消费）；浏览器未启动。
- `deploy/penetration-runner` 与 `services/web-scanner` 的镜像/容器/网络隔离/egress ACL、sslyze 自身 CVE。
- 数据库实况：`pg_indexes`、JobSchedule 残留行、权限实际行、迁移数据正确性（ADR-088 D1 的数据重写）均未连库。
- ClickHouse、其它模块（account/alert-center/job-scheduler 内部实现只按调用点引用）、`developer-evaluation` 模块本体（不在 scope）。
- 运行测试：环境 esbuild 平台不匹配，除 `evaluation-invariants` 纯函数套件外未复跑；无阴性对照（F5/F6/F11 类并发场景未构造复现）。

**计数出处**：文件/测试数用 §2 的 `find|wc -l`；迁移数 `ls prisma/migrations | wc -l` = 40；lint 结果 §5 R111-01；正则计时：

```bash
node -e 'const re=/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/g; for (const kb of [50,100,200,400]) { const s="<item>".repeat(kb*1024/6); const t=Date.now(); s.match(re); console.log(kb+"KB ms="+(Date.now()-t)); }'
# 50KB 110ms / 100KB 438ms / 200KB 1812ms / 400KB 7166ms
```

## 11. 修复优先级

1. **R112-01**：先补消费仓部分唯一索引迁移 + CI `pg_indexes` 断言；这是骨架“数据库裁决并发”承诺的唯一载体。
2. **R112-02**：feature 入口按 `subjectType` 收窄，禁止跨 feature 派发与注入 `judgmentConfig`。
3. **R111-01**：`newbie.module.json` 补 `alert-center`，恢复 registry 门禁。
4. **R112-03/R112-04/R112-05**：SE 的三条 fail-open/无上限路径，优先补“空集必须记账或拒绝”与响应体上限。
5. **R112-06/R112-07**：取消语义与 finding 时间戳单调性，属运行正确性。
6. **R112-09/R112-10/R112-11**：重验触发与清理门禁的部署/运行时语义。
7. 其余 P3 随对应模块下次改动顺带处理（尤其 R112-19/R112-22/R112-24）。

## 12. 台账与 carry-over

新条目已追加到 `newbie-modules/.trae/documents/findings.md` 的 round112 段。carry-over 复验：

| 旧 ID | 本轮结论 | 依据 |
| --- | --- | --- |
| R31-03（SE 页缺 code-scan） | **fixed** | 前端筛选与手动运行菜单已含 code-scan（`security-evaluation/constants.ts:11,62`；`assets.tsx:49`） |
| R34-11（excerpt 读侧无 cutoff） | **fixed** | `code-scan-excerpt.service.ts:55-57` 读侧 cutoff，`save()` 刷新 `updatedAt` |
| R46-01（路径角色未进契约） | **fixed** | 导出常量 `SECURITY_EVALUATION_WEB_ORIGIN_PATH_ROLES` 且 ingest 校验未知角色（`constants.ts:23`；`web-origin.service.ts:417-419`） |
| R46-02（OTP 占位与禁止外发互斥） | **resolved** | ADR-066 已把占位值改为“不存在的占位账号名与占位口令”，OTP 规则停止（ADR-066 §1，2026-11-16 记录） |
| R51-02（ingest kind 白名单） | **仍 open**（细节更新：前端绕过子句已失效，剩直连 API 未知 kind） | `asset.service.ts:632-642`；`constants.ts:9-15` |
| R51-03（defaultRegion 重放清空） | **仍 open，降级 P3** | `asset.service.ts:626` 与 update 守卫 `:157-167`；scan job 已删，自动重放路径消失 |
| R51-04（http origin WELL_KNOWN 恒失败） | **仍 open，范围扩大** | `web-origin.service.ts:355,363,389,442`：http 恒失败，非 443 的 https 也恒失败（hostname 丢端口） |
| R51-05/R51-06（宿主 SE 面） | **未复验** | 需连库/运行取证，超出本轮 static 能力 |
| R111-01（PT 缺 alert-center） | **仍 open（P1）** | 见 §5 |
| R56-01/R56-02（developer-evaluation） | **不在本轮 scope** | — |

报告位置：`newbie-modules/.trae/documents/reviews/expert-review-2026-12-11-round112-evaluation-se-pt.md`（时点快照，不改写）。
