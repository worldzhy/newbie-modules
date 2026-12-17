# ADR-080: finding 拥有自己的证据

状态：已采纳
日期：2026-12-11
归属：registry 模块契约（evaluation、security-evaluation）；宿主实现见 nightwatch-backend `.trae/documents/specs/security-evaluation-evidence-and-intel/spec.md`
Supersedes: finding 详情“从最近成功 run 的 result manifest 与 excerpt 存储拼装证据”的读取契约；ADR-054 D7（manifest 不保存源码）继续生效

## 背景

finding 是跨 run 的持久结论：身份为 `(subjectId, standardKey, fingerprint)`，带 `status`（OPEN / RESOLVED / SUPPRESSED）、抑制说明、首次与最近观测时间，以及可选的 `firstSeenRunId` / `lastSeenRunId`（`onDelete: SetNull`）。run 与 result 是一次判定的归档，可以被删除，finding 继续存在。

但当前证据的所有权在 run 一侧：

```text
EvaluationFinding
  ├─ lastSeenRunId ──> EvaluationRun ──1:1──> EvaluationResult.evidenceManifest
  └─ metadata.path ──读取时按 summary 相等匹配──> manifest item ──contentHash──> CodeScanFileExcerpt（90 天删除）
```

由此产生四个问题：

1. run 或 result 缺失时，finding 详情静默退化为空证据；
2. finding 到证据的关联在读取时用 `metadata.path` 与 manifest `summary` 做字符串匹配，路径变化或规则调整会让证据凭空消失，且“没有证据”与“没匹配上”不可区分；
3. code-scan 的源码摘录存在第三个存储里，按 `(subjectId, contentHash)` 共享并按 TTL 删除，证据寿命由缓存窗口决定；
4. run 产物被迫承担 finding 的审计职责，finding 与 run 的生命周期被耦合。

## 候选方案

- A. 保持现状：证据留在 run result manifest，源码摘录继续作为共享缓存。结构不变，但上述四个问题全部保留。
- B. 证据写进 `EvaluationFinding.metadata` 的 JSON 字段：随 finding 行删除，但证据没有独立身份与索引，无法用数据库表达完整性约束。
- C. 新增 finding 证据表，外键指向 finding 并级联删除，采用当前快照语义（选定）。

## 决策

### D1. 新增 `EvaluationFindingEvidence`

落在 `module/evaluation` schema，与 `EvaluationFinding` 同 schema：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `Uuid` | 主键 |
| `findingId` | `Uuid` | 外键 → `EvaluationFinding`，`onDelete: Cascade` |
| `itemId` | `VarChar(255)` | 产生该 finding 的 manifest item 标识 |
| `layer` | `VarChar(64)` | 证据层，与 manifest item 一致 |
| `source` | `VarChar(128)` | 证据来源，与 manifest item 一致 |
| `summary` | `Text` | 证据摘要，与 manifest item 一致 |
| `observedAt` | `DateTime` | 该证据的观测时间 |
| `refs` | `Json?` | 证据引用，与 manifest item 一致 |
| `payload` | `Json?` | 证据内容原样保存；CODE_SCAN 含 `contentHash`、`excerpt`、`truncated` |
| `runId` | `Uuid?` | 观测来源 run，跨模块标量，无外键 |

唯一键 `(findingId, itemId)`，索引 `findingId`。字段集合与 evaluation 已定义的 manifest item shape 相同，不引入任何宿主词汇。

### D2. 证据是 finding 的数据资产

删除 finding 级联删除证据，不需要旁路扫描或引用计数。证据只随 finding 删除，不因缓存 TTL、run 删除或 result 缺失而消失。

### D3. 当前快照语义

finding 被观测时写入证据快照；同一 `(findingId, itemId)` 在重复观测时覆盖。历史观测由 run result 的不可变归档承担，证据表只回答“这条 finding 现在凭什么成立”，不追加版本。

### D4. 同一事务写入

`recordFindings` 增加证据参数：调用方提供被引用条目的完整证据内容（CODE_SCAN 在调用前从摘录缓存读出源码放入 payload），骨架在同一事务内写 finding 与证据行。manifest 本身仍不保存源码（ADR-054 D7 不变），摘录缓存只是判定输入。

### D5. 读取只走证据表

finding 详情只读 `EvaluationFindingEvidence`；删除 `matchEvidence` 与 `attachRetainedExcerpts`，删除 `metadata.path`（它只服务读取时匹配，前端只消费 `metadata.rationale` 与 `metadata.urgency`）。

### D6. 摘录缓存降级

`SecurityEvaluationCodeScanFileExcerpt` 成为纯判定输入缓存，retention 继续按窗口清理；清理只影响下一次判定是否需要重新读取文件，不再影响任何 finding 的证据展示。

### D7. 表结构变更直接重建，不做旧数据迁移

本决定引入的表直接创建；若实施中出现既有表结构变化，采用重建表而不是数据搬迁。DDL 仍以迁移文件表达以满足 CI 的 `migrate diff` 检查，但迁移内容只有新增或重建，不包含数据回填与历史证据搬迁。历史 finding 保持原状，不回填。

## 跨宿主 / 演进检验

- 证据是框架概念，不是某个特性的概念：任何 feature 的 finding 都需要自己的证据，字段与 evaluation 已定义的 manifest item shape 一致，不泄漏厂商或宿主实体。
- 新宿主接入不需要实现证据持久化：只要按 manifest item shape 提交证据条目，骨架负责写入、读取与级联删除。
- 外键位于同一 schema（`module/evaluation`），不跨越模块边界；`runId` 保持跨模块标量，无外键。
- 容量可控：单条 finding 通常引用 1 个证据条目，单条源码摘录上限 12,000 字符；同一文件的多条 finding 各自持有一份，这是“各自的数据资产”的既定代价。
- 删除路径只有一条：删除 finding（或级联删除 subject）时数据库完成清理，不存在需要人工维护的孤儿数据。

## 影响

- evaluation 模块：新增模型与 finding 反向关系，finding 持久化端口扩展证据参数，读取契约以证据表为准。
- security-evaluation 模块：finding 持久化时组装证据；CODE_SCAN 附带源码；详情接口简化；`metadata.path` 删除。
- 宿主：模块装配同步，新增表按重建策略落地；前端详情 DTO 形状不变，无需业务改动。
- 不再依赖 `lastSeenRunId` 的 result 是否存在；run 可以独立清理而不破坏 finding。
- 摘录缓存获得清晰的单一职责；retention 的语义从“删除证据”变为“清理判定缓存”。
