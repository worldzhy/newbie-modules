# ADR-081: 发现编号由资产代号与资产内序号构成

状态：已采纳
日期：2026-12-14
更新：2026-12-14 — 用户批准实施；代号可变（等同另一种 displayName），编号读时拼接
归属：registry 模块契约（evaluation）；宿主实现分别落在 nightwatch-backend `src/modules/security-evaluation`、`src/modules/penetration-testing` 与 nightwatch-frontend 两个 feature 页面
Supersedes：无。关联 ADR-020 D2（finding 身份）、ADR-069（主体按 feature 隔离）、ADR-068 D6（不存 actor）

## 背景

finding 是跨 run 存续的持久结论，身份为 `(subjectId, standardKey, fingerprint)`。当前没有任何人类可引用的编号：

- `id` 是 uuid，无法口头或工单引用；
- `criterionKey` 是"规则类型"（如 `web-posture.hsts`），同类规则的多个实例共享，不指向单条发现；
- `fingerprint` 是 sha256，只服务身份判定。

两个宿主 feature 都会把 finding 渲染成列表：安全评估的发现页签（平台级与资产级共用同一表格）、渗透测试运行详情中的发现表，两者读同一张 `EvaluationFinding` 表。使用者描述问题的句式是"哪个资产、什么问题"，编号需要承担"唯一指向一条发现"的职责。

## 候选方案

- A. 保持现状：继续用 uuid 与 `criterionKey` 指代。引用成本高，跨资产时无法区分同类发现。
- B. 读取时推导编号：按 `firstSeenAt` 在所属分组内排序生成序号，不落库。无需迁移，但新增、删除、规则集切换都会让已发出去的编号重排，编号不能进入工单。
- C. 评估键码 + 全局序号（`WEB-2`）：前缀取标准类别，序号在该类别内全局递增。编号唯一，但只回答"某类别的第几条"，资产信息仍需另查，与"哪个资产"的判据不符。
- D. 资产代号 + 资产内序号（`XYZ-2`），创建时分配并持久化（选定）。

## 决策

### D1. 主体新增人类可读代号

`EvaluationSubject` 新增 `code String? @db.VarChar(16)`，全局唯一（`@@unique([code])`，Postgres 允许多个 NULL 并存）。

- 代号由宿主提交，骨架只做结构性校验与存储，不解析含义、不参与主体身份。主体身份始终是 `id` 与 `(subjectType, kind, subjectKey)`。
- 结构约束：`^[A-Z0-9]{2,4}$`，在模块内校验，保证所有宿主产生同一种形状。
- 生命周期：**可变**，与 `displayName` 同级——代号是"引用用的展示名"，不是标识符。更新走普通写路径，撞上唯一键返回 409；不需要 compare-and-set 守卫。
- 编号随代号变化：`CODE-sequence` 只由 `code` 与 `sequence` 构成，读时拼接，代号改写后所有 finding 编号立刻呈现新前缀，无需重写 finding 行、无需迁移。编号是展示层引用，不承担身份职责；需要永久不变的引用时使用 finding 的 `id`。
- 存量主体允许 `code = null`：表示"尚未分配"，由宿主界面补录。空值不是非法状态，而是迁移期的真实状态，编号渲染时退化为仅序号。

### D2. 发现新增资产内序号

`EvaluationFinding` 新增 `sequence Int`（非空），唯一键 `@@unique([subjectId, sequence])`。

- 序号是**该主体内**跨 standardKey、跨 run 的统一流水：一个资产的问题就是一条连续序列，不按类别分段。
- 分配在创建 finding 的同一事务内完成：`COALESCE(MAX(sequence), 0) + 1`，唯一键作为并发兜底；命中 `(subjectId, sequence)` 冲突时重新取号重试，命中 `(subjectId, standardKey, fingerprint)` 冲突时仍走既有的"并发创建已存在"回退路径（两个约束必须分开判定，不能把序号冲突误当成发现已存在）。
- 分配开销：一次 `recordFindings` 调用只读取一次起始值，其后在内存中递增写入，避免为每条 finding 追加一次聚合查询；并发写入命中序号唯一键时重新读取并重试。
- 序号只在创建时写入一次：重新观测、解决、抑制、恢复都不改写它（`firstSeenAt` 不变的语义延伸到编号）。

### D3. 读取契约暴露序号与代号，不拼展示串

finding 列表与详情多返回两个字段：`sequence`（数字）与 `subjectCode`（主体代号，未分配时为 null）。展示格式 `CODE-sequence` 由宿主前端拼接，骨架不生产展示字符串——编号格式属于产品表现，不属于 registry 契约。

### D4. 存量数据回填

迁移在同一事务内按 `firstSeenAt, id` 排序为主体内历史 finding 分配序号；存量主体的 `code` 保持 null，由宿主界面按资产逐个补录（补录后同样不可改）。回填完成后 `sequence` 才收紧为非空。

### D5. 展示范围

- 安全评估发现列表（平台级与资产级）第一列、渗透测试运行详情发现表第一列，展示 `CODE-sequence`（代号未分配时只显示序号）。
- 发现详情面板标题旁展示同一编号。
- 资产录入/编辑对话框与渗透测试靶标注册对话框接受代号输入，并展示按 naturalKey 推导的建议值供采纳；代号与 displayName 一样随时可编辑，保存后编号立即跟随。

## 跨宿主 / 演进检验（registry 模块设计必填）

| 维度 | 检验 |
| --- | --- |
| 词汇中立性 | `code` 与 `sequence` 是通用词汇，不含任何厂商、项目或宿主实体名；前缀由宿主提交，模块不内置任何类别码表。 |
| 两个宿主 feature 并存 | 安全评估与渗透测试共用同一张 finding 表，编号规则由骨架统一分配，两个 feature 无需各自实现。 |
| 主体隔离（ADR-069） | 同一物理对象被两个 feature 各自注册时会产生两个主体、两个代号。这是主体按 feature 隔离的直接后果；合并主体身份会推翻 ADR-069，不在本决策范围内。 |
| 新宿主接入 | 另一个宿主装配本模块时，只需在注册主体时提交 `code`，无需迁移或新增字段。 |
| 编号唯一性 | 代号全局唯一 + 序号主体内唯一，`CODE-sequence` 因此全局唯一；删除主体后代号释放属已接受的边界。 |
| 编号语义 | 编号是展示层引用而非身份：代号可变意味着已发出的编号可能失效，永久引用以 finding `id` 为准。宿主在文档与界面中不得把编号宣传为不可变标识。 |

## 影响

- 需要 PG 迁移（生产已上线，走 `prisma migrate dev` 生成并提交 `prisma/migrations/**`）。
- 宿主两个 feature 的 subject 与 finding 响应 DTO 各增字段，前端需重新生成 apits 产物。
- 两份资产录入界面各增代号输入与建议值推导；存量资产需要一次补录。
- 行为级测试需覆盖：序号单调且唯一、并发运行不产生重号、重新观测/抑制/恢复不重编号、代号变更后编号跟随且 finding 身份不变、代号撞唯一键返回 409、编号在没有代号时退化为仅序号。
- 编号不进入 finding 的身份判定，`(subjectId, standardKey, fingerprint)` 与生命周期语义不变。
- 代号变更不保留别名：改名后旧编号不再解析。这是"代号等同另一种 displayName"的直接后果；需要长期可追溯的引用请使用 finding `id`。
