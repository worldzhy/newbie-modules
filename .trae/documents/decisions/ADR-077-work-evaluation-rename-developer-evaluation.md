# ADR-077: work-evaluation 更名为 developer-evaluation 与评估触发动作动词统一为 dispatch

状态：已采纳
日期：2026-12-08
归属：registry 模块契约（模块 key、路由、DTO、权限命名空间）+ 消费宿主跟随
决策记录：2026-12-08 命名评审后用户拍板三项——(1) 代码侧 work-evaluation 全量更名为 developer-evaluation，与产品语言一致；(2) 触发评估动作动词统一为 dispatch；(3) 前端 evaluations-table.tsx 更名 runs-table.tsx。

## 背景

nightwatch 的开发者评估功能存在三套命名分叉：

1. **同一产品概念两套词**：代码侧全部为 work——模块 key `work-evaluation`、路由 `/work-evaluation`、DTO 前缀 `WorkEvaluation*`、权限命名空间 `module/work-evaluation`；产品侧全部为 developer——前端页面标题 "Developer Evaluation"、路由上下文文案、权限种子注释 "developer-evaluation reporter"。排查问题与跨仓沟通需要一次脑内翻译。
2. **同一触发动作四个动词**：`start`（`StartSecurityEvaluationRunRequestDto`、UI "Start an evaluation run"）、`dispatch`（Swagger 摘要 "Dispatch a run"、dispatch-run-dialog.tsx、toast `runDispatchedTitle`）、`run`（UI 按钮 "Run evaluation"）、`open`（runner 准入方法，内部阶段名，保留）。该端点是 fire-and-forget 语义（202 Accepted + 异步执行），`dispatch` 语义最准确且已占多数派。
3. **前端文件名与内容概念不符**：`evaluations-table.tsx` 实际渲染 runs 列表（行链接 `/work-evaluation/runs/{id}`）。

另需明确：`run` 与 `evaluation` 的并存**不是**命名缺陷——evaluation 是领域名词，run 是一次执行实例（`EvaluationRun` 行），judgment 是执行内部判定阶段，三者是包含关系，本次更名不改变这一分层。

## 候选方案

- **A 维持现状**：代码与产品语言长期分叉。排除：违反「同一概念只能有一种拼法」，且每次跨仓引用都要双重表述。
- **B 产品文案改回 Work Evaluation**：只改文案，不动 wire。排除：产品面向用户的实体就是 developer（评估对象是开发者），代码应向产品语言对齐而非反向。
- **C 代码全量更名 developer-evaluation + 动词统一 dispatch + 文件改名**：选中。2026-12-08 用户拍板。

## 决策

选 **C**，范围如下：

### D1. 模块 key 与符号更名（registry + 消费宿主）

- registry：`packages/modules/work-evaluation/` → `packages/modules/developer-evaluation/`，`newbie.module.json` 的 name 同步。
- 符号：`WorkEvaluation*` → `DeveloperEvaluation*`（service、tools、DTO、module 类等全部导出符号），文件名同步。
- 路由：`/work-evaluation` → `/developer-evaluation`（含 `/runs` 等子路径），属跨仓 wire 契约变更，apits 必须重新生成，前端只经 `@/api` 消费。
- 权限命名空间：`module/work-evaluation` → `module/developer-evaluation`（宿主种子与生产存量数据同步更新，见「影响」）。
- 通用 `evaluation` 骨架模块与 `security-evaluation` 模块 key 不变；security-evaluation 仅跟随 D2 的动词统一。

### D2. 触发动作动词统一为 dispatch

- DTO：`StartSecurityEvaluationRunRequestDto` → `DispatchSecurityEvaluationRunRequestDto`；developer-evaluation 对应 DTO 同样以 `Dispatch` 命名。
- Swagger 摘要、对话框组件名、toast 文案键维持 dispatch 口径；UI 按钮与弹窗文案统一为 "Dispatch an evaluation run" 及对应中文，不再使用 "Run evaluation" / "Start an evaluation run"。
- `open()` / `run()` / `execute()` 是 runner 内部生命周期阶段名，不在本次统一范围。

### D3. 前端文件改名

- `evaluations-table.tsx` → `runs-table.tsx`（纯重命名，无行为变更）。

## 跨宿主 / 演进检验

- `developer-evaluation` 不泄漏宿主业务概念：模块评估对象就是 developer 这一 subjectKind，与 `security-evaluation`（评估 security asset）对称，任意宿主装配后语义一致。
- 路由与 DTO 更名经 apits 重新生成传导，前端无手写路径分叉；其他潜在宿主尚未装配该模块，无第三方兼容负担。
- 权限命名空间是安装身份的一部分（nightwatch-backend ADR-078 区间），更名后旧命名空间不再出现，宿主种子与存量数据必须同步，禁止新旧并存。

## 影响

- **wire 契约 breaking**：`/work-evaluation/**` 全部路径与 `WorkEvaluation*` DTO 消失，前端必须同里程碑重新生成 apits 并全部切换到 `@/api` 新符号。
- **生产数据**：nightwatch 已上线，权限组种子里的 `module/work-evaluation` 命名空间字符串在数据库有存量，发布时需随种子重放或 SQL UPDATE 同步，列入发布清单。
- **后续工作**：三仓（newbie-modules、nightwatch-backend、nightwatch-frontend）同一里程碑提交；registry 侧重命名后消费仓重新装配并 `diff` 核对，消费仓验证通过后 registry 不重复验证。
- 本次更名不夹带任何行为变更；`open/run/execute` 生命周期与 evaluation/run/judgment 分层保持不变。

## 更新记录

- 2026-12-08 范围扩展（用户拍板「全量更名（含持久层）」）：引用面摸底发现 work-evaluation 同时是持久层物理标识，一并纳入更名——PG `@@schema("module/work-evaluation")` 命名空间与 `WorkEvaluation*` 模型（生成 versioned migration）、`Installation.kind` 枚举值 `WORK_EVALUATION @map("work-evaluation")`（migration + 存量行 UPDATE）、ClickHouse `work_evaluation_session_messages` 表（新增前向 RENAME migration `V20261208120000`，旧 migration 文件不可变保持原名）、llm scope 注册字符串与历史用量行、权限命名空间存量数据。持久层与代码层同里程碑改齐，不留双拼法并存。
