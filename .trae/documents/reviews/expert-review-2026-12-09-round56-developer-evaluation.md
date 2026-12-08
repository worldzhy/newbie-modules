# Expert Review Round 56 — developer-evaluation 模块（ADR-077 更名后）

## 1. 锚点

| 仓 | branch | HEAD | 工作树 | 备注 |
| --- | --- | --- | --- | --- |
| newbie-modules | dev | 34779bb | 干净（0 dirty） | 模块真源 |
| nightwatch-backend | dev | 45949c41 | 干净（0 dirty） | 装配消费仓 |
| nightwatch-frontend | dev | 1bbda4c1 | 干净（0 dirty） | 前端表面 |

- 评审时间：2026-12-09 00:42–01:05（Asia/Shanghai）。
- 无并行会话在途改动，全部结论非 provisional。
- git 来源：GitHub Desktop 自带发行版（PATH 前置）。

## 2. 范围与方法

- `scope: modules: [developer-evaluation]`；`mode: registry + assembled`（非 consumer-only）。
- 解析路径：真源 `newbie-modules/packages/modules/developer-evaluation/**`；装配面 `nightwatch-backend/src/modules/developer-evaluation/**` + `prisma/models/developer-evaluation.prisma` + `newbie-modules.json`（命中 1 处 key，`grep -c developer-evaluation newbie-modules.json` = 1）；更名触及的前端表面 `nightwatch-frontend/src/app/(dashboard)/developer-evaluation/**` 仅作更名完整性核验，不做全量前端评审。
- 明确排除：通用骨架 `packages/modules/evaluation/` 全量评审（仅审被消费点）、`security-evaluation` 模块本体、前端其他模块、生成物 `_gen/api.ts` 内容质量。
- 方法：4 路并行子代理（run 域 / evidence 域 / 更名核验 / 模式扫描）+ 主会话对全部高风险点读码裁决。**披露：子代理仅返回证据片段未返回判定清单，全部结论由主会话直接读码得出；本轮无独立反驳轮代理，故不定 P0/P1 的规则不受影响（本轮也无 P0/P1 候选）。**
- 装配一致性：`diff -rq registry↔assembled` 输出 `ASSEMBLY_IDENTICAL`。
- 测试计数：`ls packages/modules/developer-evaluation/ | grep -c '\.test\.ts$'` = 11。

## 3. 结论摘要与维度评分

更名后模块处于健康状态：核心授权与数据隔离不变量全部核验通过，三仓源码旧名残留为零，装配一致。无 P0、无 P1；2 条 P2。

| 维度 | 评分（10 制） | 依据 |
| --- | --- | --- |
| 安全 | 9 | ingest 单身份源、judgment 工具 manifest 围栏、CH 参数化查询均成立 |
| 架构 | 8 | service 层无权限推导（权限在 controller），骨架复用清晰 |
| 契约 | 9 | ADR-077 更名面完整闭合，wire/持久层无双拼法残留 |
| 测试 | 8 | 11 个测试文件覆盖 admission/evidence access/redaction/judgment/window |
| 门禁 | 8 | 装配 diff 为零、lock sourceCommit = registry HEAD 34779bb |
| 治理 | 8 | 遗留命名尾巴见 R56-02 |

## 4. P0

无。

## 5. P1

无。

## 6. P2

### R56-01（newbie-modules）`getDocument` 跨成员隔离存在两种不同防护机制，服务层签名默认可绕过

- 证据：`packages/modules/developer-evaluation/developer-evaluation-evidence.service.ts:234` `getDocument(id, developerId?)` 的作用域参数是可选的；两个调用点各用一套防护——controller 传 evaluatee 行作用域（`controllers/evidence.controller.ts:229`），judgment 工具不传作用域、靠 manifest 成员资格前置拦截（`developer-evaluation-judgment.tools.ts:219-225`）。
- 影响：当前两个调用点都安全（已分别核验），但服务层默认形态是不带作用域读取，未来新增调用点若忘记任何一层防护即构成跨成员读取。属健壮性/演进风险，非现存漏洞。
- 暴露面 source + live；可达性：当前不可达（两条路径均有前置守卫）。
- 修复方向：把 evaluatee 作用域变为必传参数（`getDocument(id, developerId: string)`），judgment 工具在 manifest 校验后同样传 `context.developerId`，让行级隔离成为唯一机制。

### R56-02（nightwatch-frontend）更名尾巴：`evaluations` 路由段与 `EvaluationsTable` 符号仍与 runs 概念不一致

- 证据：`src/app/(dashboard)/developer-evaluation/[subjectId]/evaluations/page.tsx:3` 从 `../../runs-table` 导入的符号仍叫 `EvaluationsTable`；ADR-077 D3 只改了文件名（`runs-table.tsx`），导出符号与路由段 `evaluations` 未跟随。
- 影响：文件叫 runs、组件叫 evaluations、URL 段也叫 evaluations，同页三个概念两种拼法；无功能影响。
- 暴露面 live；可达性：全部用户可见（仅命名层面）。
- 修复方向：符号改 `RunsTable`；路由段 `evaluations` → `runs` 是否跟随属 wire 变更（前端内部 URL），需拍板后执行。

## 7. 误报剔除

- **ClickHouse SQL 拼接疑似注入（子代理扫描命中）→ 剔除**：`developer-evaluation-session.store.ts:50-64、71-75` 的模板字符串只拼接静态片段与表名常量，用户值全部走 `{param:Type}` + `query_params` 参数化，无注入面。
- **evidence ingest 端点无 `@RequirePermission` 疑似失防 → 剔除**：`controllers/evidence.controller.ts:97-113` 等端点走 `@InstallationAuth("developer-evaluation")`，token 解析到唯一 evaluatee，payload 无第二身份源，属设计内鉴权而非缺失。
- **judgment prompt 的 `??` / `|| "(none)"` fallback → 剔除**：`developer-evaluation-judgment.prompt.ts:115-123、150-175` 是文案拼装默认值，不涉及密钥或安全配置。
- **penetration-testing 的 `startRunTitle` 未改 dispatch → 非缺陷**：该键属 penetration-testing 域，ADR-077 D2 明确不动。

## 8. 已核验通过的不变量（主会话读码，static 级）

1. **安装代理只能写自己 evaluatee 的证据**：ingest 三端点均经 `installations.resolveScope(req.installation.id)` 解析 developerId（`controllers/evidence.controller.ts:104-175`）；无绑定时 `resolveScope` 抛 NotFound，fail-closed（`developer-evaluation-installation.service.ts:101-108`）。
2. **跨成员读证据需 manager 权限且 fail-closed**：`resolveReadableEvaluatee` 无 authorizer 时按拒绝处理（`controllers/evidence.controller.ts:78-93`）。
3. **judgment 工具无法越出本 evaluatee 的证据面**：`fetchSession`/`readDocument` 均以 manifest 成员资格为前置（`developer-evaluation-judgment.tools.ts:195-202、219-223`），且有 limit 上限与截断。
4. **run admission 同步、执行分离**：`startRun` 同步 `open`（400/404/409 可同步返回），仅 execute 异步且异常被捕获记录（`developer-evaluation-run.service.ts:36-72`）；卡死 RUNNING 由骨架 stale-run reaper 兜底（`src/modules/evaluation/evaluation-runner.service.ts:111-131`，消费仓同路径）。
5. **redaction 先于 judgment 输入**：模型可见证据统一过同一 redactor（`developer-evaluation-judgment.service.ts:94-111`、遮蔽顺序 `developer-evaluation-redaction.ts:73-97`）。
6. **更名闭合**：三仓源码 `WorkEvaluation|workEvaluation|work-evaluation|WORK_EVALUATION|work_evaluation` 残留扫描（排除 CH/PG 不可变迁移）输出为空；lock `sourceCommit` = registry HEAD（`newbie-modules.lock.json:349-350`）；权限种子 `routePath`/`namespaces` 已为新名（`prisma/seeds/permission-groups.ts:209-222`）。
7. **运行时证据（executed，2026-12-08 会话，被测 HEAD 996e3bd1，与本轮 45949c41 仅差 backlog 文档提交）**：PG `migrate diff --exit-code`=0；98 个模块测试通过；`/work-evaluation/runs` 404、`/developer-evaluation/runs` 401（守卫内）；前端 build + 64 测试通过、`/developer-evaluation` 200。

## 9. 覆盖率清单

- 审了：模块 32 个 TypeScript 源文件（`find . -name '*.ts' | wc -l` = 32）中的高风险面（两个 controller、run/settings/subject/evidence/installation/judgment/redaction/session store、manifest、prisma schema、CH 迁移）、更名三仓残留、权限种子绑定、lock/装配一致性、11 个测试文件的覆盖映射（经子代理扫描 + 主会话抽核 admission/evidence.access/redaction/judgment.prompt 测试存在性）。
- 未审：通用骨架 `evaluation/` 的内部全量逻辑；`developer-evaluation-criteria.provider.ts` 深读（仅子代理片段级）；窗口计算的边界日期逐例验算（有 `developer-evaluation-window.test.ts` 行为测试兜底，未逐例复核）；前端页面交互与视觉；生产环境实际数据状态。

## 10. 修复优先级

1. R56-01：服务层作用域参数改必传（小改动，消除演进风险），可随下一次模块迭代带上。
2. R56-02：`EvaluationsTable` → `RunsTable` 纯重命名；路由段变更单独拍板。

## 11. 台账指针

- `newbie-modules/.trae/documents/findings.md` 追加 R56-01、R56-02（均 open）。
- 关联：newbie-modules ADR-077（更名决策）、nightwatch-backend backlog 2026-12-09 节（部署后权限核对与工具链修订项）。
