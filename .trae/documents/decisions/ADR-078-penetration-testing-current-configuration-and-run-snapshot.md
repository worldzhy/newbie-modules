# ADR-078: penetration-testing 当前执行配置与 Run 不可变快照

状态：已采纳（D4 的权限边界与 Cross-host check 的身份行由 ADR-080 取代）
日期：2026-12-11
归属：registry 模块契约；宿主迁移与执行适配见 nightwatch-backend ADR-088
Supersedes: ADR-075 的授权申请/审批/撤销模型、授权表、测试对象审批、授权引用及其权限分离；其余目标身份、criteria、预算与执行审计契约继续生效
Superseded by: ADR-080（2026-12-14，D4 的“仅登录、不使用 `@RequirePermission`、不维护 penetration-testing 权限组”条款及 Cross-host check 的身份行；其余配置、快照与执行边界继续生效）

## 背景

ADR-075 把每次主动测试绑定到独立的书面授权记录，并引入申请人、审批人、撤销、授权文件引用和双人审批。2026-12-11 用户重新拍板：penetration-testing 对所有已登录用户开放，不设置渗透测试权限组，也不在产品、代码或持久层继续表达“授权”。目标归属验证、公网地址限制、分级副作用边界、预算、互斥、清理门禁和审计仍是执行约束，但不再被表述为授权或审批。

同时，操作者需要在目标设置页提前准备 L1–L4 配置，创建 Run 时只选择等级。设置可直接覆盖，不做配置版本中心；历史由每个 Run 的不可变快照承载。

## 决策

### D1. 每个目标、每个等级只有一份当前配置

新增 `PenetrationTestingConfiguration`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `Uuid` | 配置身份；Run 保存其引用，不用它回读历史内容 |
| `subjectId` | `Uuid` | 目标 subject；跨 schema 标量，无 FK |
| `level` | `VarChar(4)` | `L1 | L2 | L3 | L4` |
| `allowedCidrs` | `String[]` | 所有等级必填；空数组仍要求公网地址 |
| `findingId` | `Uuid?` | 仅 L3 必填 |
| `attackClass` | `VarChar(64)?` | 仅 L3 必填 |
| `maintenanceWindow` | `Json?` | 仅 L4 必填：`{ start, end, timezone }` |
| `playbookId` | `VarChar(64)?` | 仅 L4 必填 |
| `testObjectId` | `Uuid?` | 仅 L4 必填 |
| `createdAt` / `updatedAt` | `DateTime` | 覆盖保存时更新；不存 version |

唯一键为 `(subjectId, level)`。`PUT` 直接 upsert 覆盖；没有版本号、版本列表、草稿、申请或审批状态。

配置值按等级构成封闭联合：

- L1/L2：`{ allowedCidrs }`
- L3：`{ allowedCidrs, findingId, attackClass }`
- L4：`{ allowedCidrs, maintenanceWindow, playbookId, testObjectId }`

不属于当前等级的字段必须拒绝或归一化为空，不能留在行内形成第二套隐式配置。

### D2. 创建 Run 只选等级，服务端生成快照

`POST /penetration-testing/runs` 的写契约收敛为 `{ subjectId, level }`，不再接受调用方传入的 opaque `judgmentConfig`、`configurationId` 或 `configurationSnapshot`。

`PenetrationTestingRunService.startRun` 是唯一入口，执行顺序为：

1. 按 `(subjectId, level)` 读取当前配置；不存在则拒绝。
2. 重新校验目标、配置字段和该等级的引用对象。
3. 生成不可变 `configurationSnapshot`，内容为 D1 的该等级配置值，不包含 id、时间戳或其他等级字段。
4. 复用 evaluation 骨架的 `EvaluationRun.judgmentConfig` 持久化 `{ standardKey, auditId, configurationId, configurationSnapshot }`。这些值全部由服务端写入。
5. 立即派发执行。没有等待、二次提交或审批中间态。

这里复用 ADR-023 的 per-run config 通道，不新增第二张 Run 表，也不修改 evaluation 骨架。`configurationId` 用于追踪配置来源，`configurationSnapshot` 用于还原本次实际输入；只有 id 不足以防止当前设置覆盖后历史漂移。

Run 详情与列表读模型显式返回 `configurationId` 和 `configurationSnapshot`，不向调用方暴露内部 `auditId` 或要求前端解析 opaque config。

### D3. 执行与历史只读快照

- evidence provider 从当前 Run 的 `configurationSnapshot` 读取 CIDR、L3 finding/class、L4 window/playbook/testObject，不再按 configurationId 回读当前设置。
- 扫描和破坏性动作端口以 `configurationId` 作关联标识，并接收快照中的执行边界；`authorizationRef` 及所有 authorization 命名删除。
- `PenetrationTestingExecution.authorizationId` 更名为 `configurationId`。其 `snapshot` 继续表示实际解析到的 IP、端口、引擎和代理策略，与配置输入快照职责不同。
- L4 evidence 在执行前再次依据快照校验维护窗口、playbook 与测试对象；设置页的后续修改不改变已创建 Run。
- L4 清理失败后暂停后续 L4。操作者重新保存该目标的 L4 当前配置表示已确认恢复；只有 `updatedAt` 晚于最近 `CLEANUP_FAILED` 才允许新 Run，替代旧的“重新审批恢复”。

### D4. 校验与保留的安全边界

- 登录由全局认证守卫保证；模块 HTTP 面不再使用 `@RequirePermission`，不派生或维护 penetration-testing 权限组。
- 保留目标 `VERIFIED + isActive`、目标归属验证、跨 level 互斥、请求/时长/并发预算、实际触达审计与停止 Run。
- 执行适配器仍要求所有解析地址为公网，且命中快照 `allowedCidrs`（空数组表示仅要求公网）。
- L3 finding 必须属于该 subject，attack class 必须在代码常量内。
- L4 仅允许 `NON_PRODUCTION`、维护窗口内、已登记 playbook，以及 `disposable=true`、未过期、subject 与 playbook kind 匹配的测试对象。
- 测试对象删除 `approvedBy` / `approvedAt`；`createdBy` 与 Run `requestedBy` 只用于审计，不参与权限判断。

### D5. HTTP 与调度

- `GET /penetration-testing/targets/:subjectId/configurations` 返回四等级当前配置及可用性摘要。
- `PUT /penetration-testing/targets/:subjectId/configurations/:level` 覆盖保存一个等级。
- `POST /penetration-testing/runs` 只接收 `{ subjectId, level }`。
- 删除 authorizations 全部端点、test-object approve 端点及相关 DTO。
- 周期调度只保留 L1；每个周期在派发时重新读取当前 L1 配置并创建独立 Run 快照。L2/L3/L4 只手动创建。

前端设置页负责编辑四等级配置；创建 Run 对话框只显示等级、只读配置摘要、失效原因与“前往设置”，不提供第二套动态配置表单。

## 数据迁移

nightwatch-backend ADR-088 定义 versioned Prisma migration：

1. 从每个 `(subjectId, level)` 最新的有效旧记录提取可表达的执行字段，生成当前配置；没有可用旧记录时留空，要求操作者在设置页重新保存。
2. 为历史 PT Run 重写 judgmentConfig：以旧记录和原 Run 的 L4 参数生成 `configurationSnapshot`，保留来源 id 为 `configurationId`，移除旧键。
3. 将执行表的旧关联列改名为 `configurationId`，历史 id 作为不透明关联值保留。
4. 删除旧授权表与测试对象审批列。迁移 SQL 可以引用历史表名；新模型、代码、接口、注释和 UI 不保留这些概念。

## Cross-host check

| 维度 | 框架层（registry） | 宿主层（nightwatch-backend ADR-088） |
| --- | --- | --- |
| 当前配置 | 表结构、等级联合、校验与 upsert | Prisma migration 和历史数据转换 |
| Run 快照 | startRun 生成并写入 judgmentConfig；执行只读快照 | 调度器与前端只传 level，不传快照 |
| 执行边界 | 端口接收 configurationId 与快照字段 | runner 按快照解析公网地址和 CIDR，执行固定 playbook |
| 身份 | 仅依赖已登录会话，不定义角色或权限原子 | 删除 PT 权限种子和前端权限门；导航对所有登录用户可见 |
| 可移植性 | 任意宿主装配后语义一致 | 容器、代理、镜像和 runner 仍是宿主实现 |

## 影响

- 删除独立授权服务、DTO、路由、界面和权限分支；测试对象不再审批。
- 当前配置没有版本管理；历史追溯完全依赖 Run 快照。
- `judgmentConfig` 仍由骨架持久化，但 PT 的公开写面不再允许调用方直接写它。
- 旧 ADR 正文保留用于追溯；当前生效契约以本文及未被取代的 ADR-075 章节为准。
