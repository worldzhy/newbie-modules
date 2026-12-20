# 专家评审 round114 — penetration-testing 模块

scope=`modules: [penetration-testing]`。模式：reviewer-only（本轮不改代码、不改 backlog）。

## 1. 锚点

| 仓 | branch | HEAD（开工） | 工作树（开工） | HEAD（收工） | 工作树（收工） |
| --- | --- | --- | --- | --- | --- |
| newbie-modules | dev | `1bd330e3` | 0 dirty | `1bd330e3` | 0 dirty |
| nightwatch-backend | dev | `986c93cd` | 5 dirty（`chat-binding/push/lark-chat-push.channel.test.ts`、`chat-binding/push/lark-chat-push.channel.ts`、`notifications/chat-notification-push.adapter.ts`、`modules/notification-center/README.md`、`modules/notification-center/notification-center.service.ts`） | `9ff2eb5d` | 0 dirty |

- 时间：2026-12-20 05:20–05:50 CST（Asia/Shanghai）。
- 并行会话：评审期间宿主 HEAD 由 `986c93cd` 前进到 `9ff2eb5d`，提交内容全部在 chat/notification 域，**未触及 `src/modules/penetration-testing/**` 与 PT 适配器**；`nightwatch-backend/src/modules/penetration-testing` 与 registry 的 `diff -rq` 在收工时仍为空（见 §2）。因此本轮 PT 结论**非 provisional**。
- 装配 pin：`newbie-modules.json` 的 `sourceCommit` 为 `779162e9`（落后 registry HEAD `1bd330e3` 两个提交），但 PT 目录内容与宿主逐字节一致，pin 滞后不影响本轮判定。
- 分支合规：两仓均在 `dev`，main 未出现。

## 2. 范围与方法

### 2.1 解析出的范围

- 真源：`newbie-modules/packages/modules/penetration-testing/**`，28 个文件（`find . -type f | wc -l`）、源码 4298 行（`find . -name "*.ts" ! -name "*.test.ts" -exec cat {} + | wc -l`）、测试 1239 行 / 6 个 `.test.ts`。
- 装配面：`newbie-modules.json` 中 34 个模块里唯一命中 `penetration-testing` 的仓是 `nightwatch-backend`（其余工作区仓未装配 → 排除）。纳入：`src/modules/penetration-testing/**`（渲染产物）、`src/application/penetration-testing/**`（三个宿主端口的实现，904 行）、`deploy/penetration-runner/**` 中与 PT 契约相接的部分、`prisma/seeds/permission-groups.ts` 的 PT 组、`prisma/models/evaluation.prisma` 的活跃 run 索引注释。
- 装配一致性：`diff -rq packages/modules/penetration-testing src/modules/penetration-testing` → 退出码 0，零差异（开工、收工各一次）。
- 明确排除：nightwatch-frontend 的 PT 控制台页面（既非装配产物也非模块导出符号的消费者，属宿主 UI，另轮次审）；`deploy/penetration-runner` 的 L1/L2/L4 引擎实现细节（只在 findings 触及时单点引用）；migrations（PT 侧无独立迁移文件，schema 片段由 CLI 组装）。

### 2.2 方法

- 三路并行：①逐文件逻辑评审（29 个模块文件全读）；②模式扫描（无 `@RequirePermission` 的 controller 方法、handler 内的外部 I/O、`|| 'default'` 兜底、`UncheckedCreateInput`、日志记录 token/落点、`\$\$`/raw SQL、`--no-sandbox`）；③跨层对照（gate ↔ DTO ↔ 宿主适配器 ↔ runner ↔ 权限 seed ↔ ADR-082/085）。
- 计数取证：`grep -cE "^  @(Get|Post|Put|Patch|Delete)\(" penetration-testing.controller.ts` = 21；`grep -c "@RequirePermission(" penetration-testing.controller.ts` = 21。
- **执行证据缺口（重要）**：本轮无法产出任何 `executed` 级证据，原因是两侧环境都不可跑：
  - registry 侧 `npx vitest run packages/modules/penetration-testing` → 6/6 文件失败，`Cannot find package '@generated/prisma/client'`（registry 的 harness 不提供宿主 Prisma client）；
  - 宿主侧 `node --import tsx --test src/modules/penetration-testing/gate/penetration-testing-gate.test.ts` → `You installed esbuild for another platform … "@esbuild/linux-arm64" is present but this platform needs "@esbuild/darwin-arm64"`（宿主 `node_modules` 是容器内安装的）。
  - 按 §5 证据门禁，本轮所有结论最高只到 `static`（file:line 已逐条 Glob/Read 确认），**不判任何 P0/P1**。这也意味着 6 个 PT 测试文件当前在本地两条路径上都不可执行 → 见 R114-13。

## 3. 结论摘要

模块的**安全骨架是成立的**：21 个路由 21 个原子权限、三个宿主端口独占全部 I/O、未绑定端口一律 fail-closed、L4 三重门（非生产 + 维护窗口 + 清扫恢复）在纯函数里与就绪投影共用。没有发现越权、密钥外泄或跨租户问题（§9 列出了 9 条已核验不变量）。

问题集中在**审计与准入的边界条件**：执行审计行（本模块存在的理由是"进程死了也知道摸过哪些地址"）在三种竞态下会失真或被挂错 run；L4 的清扫恢复门禁的时间基准有一处可绕；L3 的类别目录远大于执行能力。全部为 P2/P3，无 P0/P1。

| 维度 | 评分 | 依据 |
| --- | --- | --- |
| 安全 | B+ | 授权、凭证、fail-closed 端口纪律无缺口；扣分在 L4 清扫门禁的时间基准与审计行可失真 |
| 架构 | A- | 端口分层干净（模块零 I/O、判定确定性、playbook 是代码）；扣分在能力端口只表达 level，不表达 attack class |
| 契约 | B | ADR-085 四键共用版本常量、D5「执行侧不回查 finding」与代码不符、模块侧不绑定 L3 落点范围 |
| 测试 | B- | 38 个断言组覆盖 gate 全部分支（含 ADR-085 两条新判定）；但两侧环境都跑不起来，且并发/停止竞态无测试 |
| 门禁 | C+ | 本地无法执行模块测试；治理上"测试只在装配后才有意义"未在流程里写明 |
| 治理 | B | 台账/ADR 齐备且与实现大体一致；R112-10/R112-11/R112-20/R112-21 仍 open |

## 4. P0

无。

## 5. P1

无（本轮全部结论为 `static`，按证据门禁不得定 P1）。

## 6. P2

### R114-01（newbie-modules）L4 清扫恢复门禁的时间基准与查询窗口错位，可放行"未确认清扫"的下一次 L4

- 证据：`configurations/penetration-testing-configuration.service.ts:247-254`（`findFirst({level:"L4"}, orderBy:{startedAt:"desc"})`，命中 `CLEANUP_FAILED` 时返回 **`startedAt`**）；`gate/penetration-testing-gate.ts:131-137`（`lastL4CleanupFailedAt >= configuration.scopeUpdatedAt` 才拦）。
- 两条漏法：
  1. **时间基准**：清扫失败发生在 `finishedAt`，门禁比的是 `startedAt`。若操作者在 L4 run 在途期间保存过 scope（`scopeUpdatedAt > startedAt`），随后清扫失败，则 `startedAt < scopeUpdatedAt` → 门禁认为"已恢复"，下一次 L4 直接放行。修法：用 `finishedAt ?? startedAt`。
  2. **只看最新一行**：门禁只读"按 startedAt 最新的一条 L4 行"。A 先起、B 后起，A 清扫失败、B 成功 → 最新是 B（SUCCEEDED）→ A 的未确认清扫被完全遮蔽。修法：查"自 `scopeUpdatedAt` 以来是否存在任何 `CLEANUP_FAILED`"。
- 可达性：持 `PenetrationTestingTarget:Update`（saveScope）+ 能触发 L4 的操作者。暴露面：live（代码已装配），但 L4 当前不可达（runner `/healthz` 不含 L4：sqlmap 镜像未 build/push，见 `nightwatch-backend/.trae/documents/backlog.md:23`）→ 按"不可达即 P2"定级。
- 复现路径（静态）：`PUT .../configuration` 保存 scope（T1）→ `POST .../runs` L4（T2）→ 再次 `PUT .../configuration`（T3>T2）→ 清扫失败（T4）→ 下一次 L4 准入：`lastL4CleanupFailedAt=T2 < scopeUpdatedAt=T3` → ok。
- 测试反向证据：`gate/penetration-testing-gate.test.ts:297-315` 只测了"scope 在失败之前保存"的形态，恰好绕开了这两种漏法。

### R114-02（newbie-modules）`stopRun` 与执行审计写回竞态：KILLED 会被 `finish` 覆盖，或把真实 SUCCEEDED 改写成 KILLED

- 证据：`runs/penetration-testing-run.service.ts:113-133`（`markCancelled` 后 `updateMany({where:{auditId}})` 强写 `KILLED`）；`evidence/penetration-testing-execution.service.ts:37-70`（`record` 建行、`finish` 后写真实 outcome）；`evidence/penetration-testing-evidence.provider.ts:200-247`（record → finish 之间无 fencing，fencing 在 collect 返回之后才由 runner 做）。
- 两种失真：
  - 停止发生在 `scanner.scan` 在途：`updateMany` 命中 0 行（行还没建），随后 collect 正常 `record` + `finish`（可能是 SUCCEEDED）→ 审计说"执行成功、共 N 次请求"，运维的操作是"已停止"。同时 R112-06 的 FAILED 事件与行状态 CANCELLED 也不一致。
  - 停止发生在 `finish` 之后：`updateMany` 把已经 SUCCEEDED 的行改写成 KILLED，抹掉"这次扫描确实完成并触碰过目标"这一事实。
- 另外 L4 的破坏性动作没有中止信号，`KILLED` 只是记账，不改变动作是否继续（与方法注释的承诺不同）。
- 可达性：持 `EvaluationRun:Update` 的操作者（MEMBER 全量原子）；暴露面 live（L1–L3 已可达）。

### R114-03（newbie-modules）并发同级 run 时，执行审计会挂到别人的 run 上或直接失败

- 证据：`evidence/penetration-testing-evidence.provider.ts:166-177`（`resolveRunId` 用 `findFirst({subjectId, ruleSetVersionId, status:"RUNNING"})`，无唯一化依据）；`prisma/schema.prisma:121`（`runId String? @unique`）；`runs/penetration-testing-run.service.ts:48-57`（准入只拦 L4 与任何在途 run 的冲突，L1/L2/L3 之间互不排斥）；`nightwatch-backend` 侧无 `EvaluationRun_one_active_per_subject_version` 迁移（R112-01，仍 open）。
- 后果：同一 `(subject, ruleSetVersionId)` 两条 RUNNING 行时，`findFirst` 可能取到"不是我的那条"，第二条 `record` 因 `runId` 唯一约束报 P2002 → run 失败；先写者则把"本 run 摸过哪些 IP/端口"的快照挂到另一条 run 的 `runId` 上（schema 注释称这是权威答案）。
- 可达性：双次点击/并发调用即触发；暴露面 live。这不是新根因（R112-01 的数据库缺索引），但 PT 侧把它变成了**审计归属错误**，因此单列。

### R114-04（newbie-modules + nightwatch-backend）畸形引擎 finding 被静默丢弃，仍计入 `evaluated`，run 以 SUCCEEDED 收尾

- 证据：`judgment/penetration-testing-judgment.service.ts:64-70`（`readEngineFinding` 返回 null 就 `continue`）、`:52`（`evaluatedRefs = input.evidence.map(id)`）、`:54`（`skipped: { total: 0 }`）；`evidence/penetration-testing-evidence.provider.ts:381-393`（全部 finding 无条件入 evidence）；`nightwatch-backend/src/application/penetration-testing/penetration-scanner-access.ts:105-113`（`return entry as PenetrationTestingEngineFinding`——**直接 cast**，与同文件 `runner-payload.ts:1-8` 自称的"payload 是不可信输入，逐字段读取"相反）。
- 后果：runner 少一个 `severityRaw`（或降级/改字段）时，该 finding 既不出 finding、也不进 skipped/unconsumed，coverage 仍声称已被判定，run SUCCEEDED → 一条"干净"结论建立在被丢弃的数据上。模块自己的注释（"an engine finding either matches a named criterion or falls into unclassified; nothing is dropped"）在这一路径不成立。
- 可达性：被动（runner payload 漂移）；暴露面 live。

### R114-05（newbie-modules）L3 的可验证类别目录远大于执行能力：准入通过、运行必然失败

- 证据：`penetration-testing.constants.ts:186-194`（`injection → sql-injection/stored-xss/command-injection`、`unrestricted-upload → unrestricted-file-upload`）+ `penetration-testing.constants.ts:140-173`（4 个 playbook 类别）；`nightwatch-backend/deploy/penetration-runner/scan.mjs:333-338`（`only 'sql-injection' is implemented`）、`:346-352`（只实现 GET）。能力端口只表达 level（`ports/runner-capability.access.ts:16-19`），没有 attack-class 维度。
- 后果：操作者选 `stored-xss` / `command-injection` / `unrestricted-file-upload` 时，`requireForRun` 与 readiness 都判"可发起"，run 进 RUNNING 后被 runner 以 `L3 attack class … has no engine in this runner` 拒绝 → FAILED。就绪投影与实际能力不一致，正是 ADR-082 D4 用能力端口想消除的那类不一致，只是维度没覆盖到。
- 可达性：L3 操作者；暴露面 live 但 L3 今日不可达（同名 backlog 条目：镜像未接）。
- 修法方向：能力端口从 `levels()` 扩为 `levels()` + `attackClasses(level)`（或 `capabilities()`），gate 用同一份声明判定 `L3_ATTACK_CLASS_UNKNOWN` 之外的"本部署不支持"。

### R114-06（newbie-modules + nightwatch-backend）R112-02 复验：门禁仍可被骨架端点绕过，但残余只剩两道准入闸门（建议由 P1 降 P2）

- 本轮复验（不变量："`requireForRun` 建立的每一条准入前置，是否在另一条路径上仍然成立？"）：
  - 仍可到达：`nightwatch-backend/src/modules/security-evaluation/security-evaluation.controller.ts:274-289`（`EvaluationRun:Create` + 调用方自带的 `judgmentConfig`）、`security-evaluation.dto.ts:342`（`judgmentConfig?: Record<string, unknown>`）。
  - **执行侧会重跑**：`configurations/penetration-testing-configuration.service.ts:171-190` → `gate:78-145` 覆盖 target 存在/active/未吊销/verification、level 能力、L4 environment、维护窗口。所以在该路径上"跳过 `requireForRun`"并不等于"跳过门禁"。
  - **真正被跳过的**：① L4 与其它在途 run 的互斥（`runs/…run.service.ts:48-57` 只在 `startRun` 里）；② 清扫恢复门禁（`assertSnapshotForExecution` 显式 `checkCleanupRecovery:false`）。
  - 授权面：调用者本来持有 PT 组全部原子（`nightwatch-backend/prisma/seeds/permission-groups.ts:227-233` 授予 `module/penetration-testing` + `module/evaluation`，MEMBER = 除 IAM 外全部 builtin）→ 不构成提权。
- 裁决：残余为"安全联锁可被同位权限跳过"，不是越权，也不是新的破坏面；R112-02 的建议等级由 P1 降 **P2**（若用户不同意，请维持台账 P1）。R114-01 是其中②的另一半（时间基准），两条一起修才闭合。

## 7. P3

- **R114-07**（carry-over R112-21，补强）L1–L3 的未知规则兜底：`judgment/penetration-testing.mapping.ts:84-89` 落到"第一个允许判据"，L1 的 criterion 集合没有 `unclassified`（`penetration-testing.constants.ts:99-104`）。**新增证据**：L3 的允许集合只有 `confirmed-exploit`，所以任何未匹配的引擎 finding 在 L3 会被兜底成 `confirmed-exploit` 并享受 E2 提级（`judgment/penetration-testing-judgment.service.ts:71-73`）——即"任意 finding 变成已确认高危"。今日 runner 的 L3 只产出 `ruleId=confirmed-exploit`，故不可达；一旦 L3 引擎扩充即为真。
- **R114-08**（carry-over R112-20）`GET .../executions/:auditId` 的 `auditId` 只 `@IsString()`（`penetration-testing.dto.ts:561-566`），列是 `@db.Uuid` → 非 UUID 500；`listExecutions` 的 `page = offset/limit + 1`（`penetration-testing.controller.ts:330-340`）在 `pageSize>200` 时与服务端 `Math.min(limit,200)`（`evidence/penetration-testing-execution.service.ts:117`）错位。
- **R114-09**（carry-over R112-10）PT 的惰性重验与 `deactivate` 无任何消费方：`assets/penetration-testing-target.service.ts:280-311`、`:421-424`；宿主侧 `listActiveVerified` 的调用点只有 security-evaluation 的同名方法（`src/application/evaluation/project-subject.provider.ts:271`）。后果：30 天重验策略与失败阈值（`penetration-testing.constants.ts:232-233`）永不生效，`VERIFIED` 目标不再过期。
- **R114-10**（newbie-modules）四个标准键共用同一个版本常量：`penetration-testing.constants.ts:54` + `criteria/penetration-testing-criteria.seed.ts:94-269`（四条 baseline 都用 `PENETRATION_TESTING_RULE_SET_VERSION`）。ADR-085 把 L2 内容变更升到 v2，实际连带把 L1/L3/L4 的版本号也推到 v2（内容逐字未变）。代价是"每条 standardKey 的版本＝内容"这条契约被稀释，ADR-085 未记录该代价。
- **R114-11**（newbie-modules）L3 落点在模块侧只校验形状、不校验归属：`configurations/…configuration.service.ts:340-357`（`isAbsoluteHttpUrl`）与 `gate:114-117`（只判存在）。ADR-085 D1 称落点是"已被审批行覆盖的目标地址"，模块不验证它落在 `target.origin`/`allowedCidrs` 内。宿主 runner 有兜底（`deploy/penetration-runner/scan.mjs:361-374` `assertInsideSnapshot`），故今日不可利用；缺的是模块契约层的那条不变量。
- **R114-12**（newbie-modules）执行侧回查 finding，与 ADR-085 D5 相反：ADR 写"执行侧不回查当前 finding 行，finding 后续被解析/抑制/删除都不改变已发生的 run"，代码在 `configurations/…configuration.service.ts:206-207` 于 `assertSnapshotForExecution` 里按 `snapshot.findingId` 重读，finding 消失即 `L3_FINDING_NOT_FOUND` 否决一条已准入的 run。影响面窄（无单条 finding 删除接口，subject 删除被在途 run 拦住），属文档-实现漂移。
- **R114-13**（newbie-modules + 环境）PT 的 6 个测试文件在本地两条路径上都不可执行：registry 缺 `@generated/prisma/client`（模块测试结构性只能在装配后跑，流程里未写明），宿主 `node_modules` 为 linux-arm64 安装。后果：任何 PT 改动的红绿证据只能来自容器内 CI，本轮评审也因此无法产出 executed 证据。
- **R114-14**（newbie-modules）模块无 README，且 `packages/modules/penetration-testing/authorization/` 是空目录（`ls -la` 零项，git 不跟踪）。作者/复核者只能从 ADR 反推端口契约与 issue 词表；R112-22 的"README 漂移"条目因此已不可复验（该文件不存在）。
- **R114-15**（newbie-modules）"一次性对象"由调用方自述：`assets/penetration-testing-test-object.service.ts:36-63` 只校验 `disposable` 是布尔、`locator` 是非空 JSON，`penetration-testing.dto.ts:320-347` 亦无进一步约束；L4 的唯一真实约束是 playbook 的 `testObjectKind`。L4 未启用前不可达。

## 8. 误报剔除

- **`_nightwatch-verify` DNS 前缀 / `/.well-known/nightwatch-verification.txt`**：看似违反"模块不得携带宿主词汇"，但 R112 已对 security-evaluation 的同类命名裁定为"对外协议命名空间（类比 `google-site-verification`）"，本轮沿用，不计 finding。
- **`assertSnapshotForExecution` 使用调用方快照里的 `allowedCidrs`（不读存库 scope）**：初看像范围放宽，但 `allowedCidrs` 在 runner 侧是"目标解析结果必须落在该 CIDR 内"的**收窄**条件（`deploy/penetration-runner/snapshot.mjs:150-196`），且该动作等于调用者用自己已有的 PT 权限保存同样的 scope。撤销，仅作为 R114-06 的背景说明。
- **`verificationToken` 出现在 `POST /targets` 与 `POST .../verification` 的响应里**：两条路由分别要求 Create/Update 原子，读接口的投影不含 token（`assets/…target.service.ts:574-606`），符合 ADR-074 D3 形状。撤销。
- **`skipVerification` 让归属校验退化为一个开关**：ADR-083 已采纳该设计，且 REVOKED/inactive 不被绕过（gate:78-84）。撤销（不作为 finding，仅在 §3 记分时计入）。
- **空目录 `authorization/`**：R112 已记为未跟踪空目录；本轮只把它并入 R114-14，不单列。

## 9. 已核验通过的不变量（正面结论）

1. **授权 1:1**：21 个动词装饰器对应 21 个 `@RequirePermission`（两个 `grep -c` 均为 21），无裸路由；每个路由用模块自身模型或骨架模型的原子（`penetration-testing.controller.ts` 全文）。
2. **凭证不外溢**：`verificationToken` 只由 `create`（Create 原子）与 `verificationChallenge`（Update 原子）返回；`material`/`list` 的投影不含 token。
3. **模块零 I/O**：模块内无 `fetch`/`axios`/`dns`/容器调用，全部外联经三个端口（`ports/{scanner,destructive-action,verification}.access.ts`）；无 raw SQL、无 `child_process`。
4. **端口未绑定即 fail-closed**：scan/destructive/verification 缺失时抛 500 而非返回空集合（`evidence/…provider.ts:194-198`、`:264-268`；`assets/…target.service.ts:238-243`）；能力端口缺失/为空 → 全部 level `LEVEL_NOT_SUPPORTED`（`gate:88-90`）。
5. **就绪与准入同源**：`read()` 与 `requireForRun()` 都调同一个纯函数 `evaluatePenetrationTestingGate`，readiness 用 `scopeOnly` 显式跳过"本条 dispatch 才提供"的输入（`gate:55-61`、`:92`、`:139-141`），ADR-082 D5 的承诺成立。
6. **ADR-085 D3 已实现且有阴性对照**：`standardKey !== vulnerability-scan` 的 finding 与错配 class 各自命中 `L3_ATTACK_CLASS_MISMATCH`，无落点命中 `L3_FINDING_NOT_VERIFIABLE`（`gate:99-117`；测试 `gate/…test.ts:136-229`）。
7. **快照由服务端作者化**：`requireForRun` 用存库 scope 覆盖调用方入参，并把 `findingLocation` 从 finding 的 `metadata` 派生（`configurations/…service.ts:152-158`、`:330-338`）——经 PT 端点调用时，调用方无法自带落点或 CIDR。
8. **预算超限不抹掉已发生的 I/O**：超预算在 `record`+`finish` 之后抛错（`evidence/…provider.ts:224-247`），审计行保留真实 `requestCount`。
9. **覆盖不可自证**：`evaluated` 桶由 judgment 的 `evaluatedRefs` 反推，且 `evaluated ref 不在 manifest` 会被骨架判为 problem（`evaluation-invariants.ts:89-130`）；PT 无法直接声称覆盖。

## 10. 覆盖率清单

审了：

- `penetration-testing.constants.ts`、`.controller.ts`（21 路由）、`.dto.ts`（全部 DTO）、`.module.ts`、`newbie.module.json`
- `gate/penetration-testing-gate.ts`（全文）、`configurations/penetration-testing-configuration.service.ts`（全文）、`runs/penetration-testing-run.service.ts`（全文）
- `assets/penetration-testing-target.service.ts`（全文）、`assets/penetration-testing-test-object.service.ts`（全文）
- `evidence/penetration-testing-evidence.provider.ts`（全文）、`evidence/penetration-testing-execution.service.ts`（全文）
- `judgment/penetration-testing-judgment.service.ts`、`judgment/penetration-testing.mapping.ts`、`criteria/*.ts`（seed 与 provider）
- `ports/*.ts`（5 个）、`prisma/schema.prisma`（PT 四个模型）
- 6 个测试文件（gate 全文、其余按用例名清点）
- 跨层：`evaluation-runner.service.ts`、`evaluation-run.service.ts`、`evaluation-invariants.ts`、`evaluation-finding.service.ts:102-120`（resolveAbsentFindings 作用域）
- 宿主：`src/application/penetration-testing/**`（7 个文件；`runner-payload.ts`、`penetration-scanner-access.ts`、`penetration-runner-capability.ts` 全文）、`deploy/penetration-runner/{scan,result,snapshot}.mjs` 的 L3/快照分支、`prisma/seeds/permission-groups.ts` 的 PT 组、`prisma/models/evaluation.prisma:189` 的索引注释
- 治理：`ADR-085` 全文、registry backlog 2026-12-20 条目、findings `round112` 台账、`AGENTS.md` 模块准入标准

没审（明确排除）：

- nightwatch-frontend 的 PT 控制台（页面、i18n、权限门渲染）——非本模块导出符号的消费者
- `deploy/penetration-runner` 的 L1/L2 引擎实现（probe/httpx/sslyze/zap/nuclei 的容器参数、模板集、代理策略）与 L4 playbook 执行细节
- 迁移与建表 SQL（PT 无独立迁移；`EvaluationRun` 部分唯一索引缺失延续 R112-01，不在本轮改判）
- 宿主 e2e（`test/*.e2e.ts`）、Dockerfile 与 ECR/CFN 部署链（镜像未接，见 backlog）
- R112 中属 security-evaluation 的条目（R112-03/04/05/07/08/09/12/13..19/23/24）未复验

## 11. 修复优先级

1. R114-01 + R114-06（同一道 L4 联锁的两半：时间基准 + 准入唯一入口）——开 L4 之前必须闭合。
2. R114-02 / R114-03（执行审计不可失真：KILLED 竞态、runId 归属），以及其根因 R112-01（数据库部分唯一索引）。
3. R114-04（畸形引擎输入必须 fail-closed，宿主适配器去掉 cast）。
4. R114-05（能力端口扩到 attack class）——开 L3 之前。
5. R114-07 / R114-09 / R114-11 / R114-12（契约与文档一致性，可批量处理）。
6. R114-08 / R114-10 / R114-13 / R114-14 / R114-15（P3 清理项）。

## 12. 台账指针

- 本轮条目已登记：`.trae/documents/findings.md` → `## round114（2026-12-20，scope=modules: [penetration-testing]）`。
- carry-over 状态更新：R112-02（P1→建议 P2，见 R114-06）、R112-10 → R114-09、R112-11（并入 R114-01/02 的语境，仍 open）、R112-20 → R114-08、R112-21 → R114-07、R112-22（PT 部分不可复验，并入 R114-14）。