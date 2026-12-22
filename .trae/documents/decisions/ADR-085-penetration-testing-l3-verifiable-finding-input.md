# ADR-085: penetration-testing 的 L3 可验证落点与 finding 来源校验

状态：已采纳（2026-12-20；采纳时已并入 upload 类别的修正：新增 `unrestricted-upload` criterion、规则集 v1 → v2）
日期：2026-12-20
归属：registry 模块契约；宿主引擎与能力真源见 nightwatch-backend ADR-092
Supersedes: ADR-082 D2 的 L3 快照形状与 D5 的 L3 就绪语义；ADR-082 D1（执行范围）、D3（每日窗口）、D4（等级能力端口）继续生效
Superseded by: ADR-086（D4 的 L3 就绪口径与落点归属）、ADR-088（影响段中四个键共用 v2 的部分）；D1–D3、D5 继续生效

## 背景

L3 的语义是“对一条已发现的候选做可利用性验证”，门禁因此要求 `findingId` 与 `attackClass`（ADR-082 D2）。落地后暴露出两个缺陷：

1. **契约无法表达验证对象**。扫描请求只有 `{ target, level, standardKey, configurationId, configuration, budget }`，其中 `configuration` 冻结的是 `{ allowedCidrs, findingId, attackClass }`。`findingId` 是 finding 的主键，runner 没有数据库访问，也无法从主键推出“验哪里”；ADR-049 D6 写的“目标参数与 URL 来自审批行”在 wire 上没有对应字段。今天 L3 只能在“盲打目标”和“自己再爬一遍”之间二选一，两者都不是验证。
2. **findings 与 attackClass 无关联校验**。门禁只校验 `findingId` 在本 subject 下存在、`attackClass` 属于固定 playbook 类别。于是 L1 的 `technology-disclosure` finding 配 `sql-injection` 也能通过，等于允许“用任意 finding 触发任意类别的攻击”，与“仅验证候选”的语义相反。

## 候选方案

| 方案 | 做法 | 判定 |
| --- | --- | --- |
| A | 维持现状：只带 `findingId` + `attackClass` | 否决。验证对象不可表达，L3 无法实现；且来源不校验，语义开放 |
| B | 落点由宿主解析 | 否决。finding 是模块事实，宿主没有 finding 的语义（criterion、证据形状），会产生第二份领域知识 |
| C | runner 凭 `findingId` 自行解析（回查平台 API 或库） | 否决。runner 是执行面，不给它平台读权限；且会引入第二个门禁入口 |
| D | 模块解析落点并冻结进 run 快照，同时校验 finding 来源与类别匹配 | 采纳 |

## 决策

### D1. 快照新增可验证落点

`PenetrationTestingConfigurationSnapshot` 增加一个可选块：

```ts
interface PenetrationTestingFindingLocation {
  /** 绝对 URL：已被审批行覆盖的目标地址 */
  url: string;
  method?: string;
  /** 需要验证的注入点名称；缺失表示验证整个响应 */
  parameter?: string;
}

interface PenetrationTestingConfigurationSnapshot {
  allowedCidrs: string[];
  findingId?: string;
  attackClass?: string;
  findingLocation?: PenetrationTestingFindingLocation; // 新增
  maintenanceWindow?: PenetrationTestingMaintenanceWindow;
  playbookId?: string;
  testObjectId?: string;
}
```

封闭联合按 ADR-082 D2 的既有写法扩展：L3 必填 `findingLocation`，L1/L2/L4 出现该字段即 `BadRequest`。落点是“目标坐标”，与 `target.origin`、`pathRoles` 同性质；引擎参数（sqlmap 的 `-u` / `--data` / `--technique`）仍由 runner 翻译，不进契约。

### D2. 落点来源：引擎 finding 自带坐标，判定层落到 metadata

结果方向需要一处契约扩展：`PenetrationTestingEngineFinding` 增加可选字段

```ts
verificationTarget?: { url: string; method?: string; parameter?: string };
```

引擎在产出可验证类 finding 时填写（宿主实现见 nightwatch-backend ADR-092）；模块的判定映射把它复制进 `EvaluationFinding.metadata.verificationTarget`，`requireForRun` 再从该 metadata 读取并规范化后冻结进快照。判定映射仍是确定性映射，不解释落点、不构造落点。

缺失或形状不合法时直接拒绝，issue 为 `L3_FINDING_NOT_VERIFIABLE`：模块不猜落点、不从 finding 的 `title`/`description` 反推、不把目标 origin 当作落点。

### D3. finding 来源与类别匹配

L3 门禁在既有三条判定（存在、`attackClass` 非空、`attackClass` 属于 playbook 类别）之后增加两条：

1. finding 的 `standardKey` 必须是 `vulnerability-scan`（L2）。L1 的四类 criterion 无 attackClass 映射，一律拒绝。
2. `criterionKey → attackClass` 必须命中固定映射表：

| criterionKey（L2） | 可验证 attackClass |
| --- | --- |
| `injection` | `sql-injection`、`stored-xss`、`command-injection` |
| `unrestricted-upload` | `unrestricted-file-upload` |
| 其他 criterion | 无映射（拒绝） |

映射表是模块常量，随 criteria 版本发布：新增 playbook 类别或新增 criterion 时同批更新，不允许宿主侧扩展。

`unrestricted-upload` 是本 ADR 新增的 L2 criterion。理由不是补齐 playbook 清单，而是验证链不能缺环：`upload-proof` 已在 playbook 清单里，若 L2 没有对应 criterion，文件上传这一攻击类别就永远无法在 L3 被验证，只能靠破坏性的 L4 去证明——这违背了 penetration 的核心目的（用最小影响证实可利用性）。criterion 的语义必须是引擎给出的事实（上传端点接受写入、`PUT` 生效等），不允许从 `security-misconfiguration`、`exposed-sensitive-file` 之类的 criterion 推断。

规则集版本从 `v1` 升到 `v2`：criterion 集合变化属于内容变化，旧版本行必须保持不可变，历史 run 的 `ruleSetVersionId` 才能继续指向当时真实使用的标准。

不匹配时 issue 为 `L3_ATTACK_CLASS_MISMATCH`，`detail` 携带 criterionKey 与 attackClass。两类新 issue 与既有 issue 一样映射为人话文案，前端不直出枚举。

### D4. 就绪投影不变

`GET .../configuration` 的 `levels` 仍是“能否发起”的投影：L3 的就绪只看目标状态与执行范围，不要求先选 finding（ADR-082 D5 的既有口径）。来源与落点校验发生在发起时，因为它需要调用方提供具体 finding。

### D5. 快照即事实

落点只经快照读取，执行侧不回查当前 finding 行；finding 后续被解析、抑制或删除都不改变已发生的 run。落点含目标参数，属于敏感证据：模块与宿主都不把它写进日志，run 详情只展示 URL 与参数名，不展示 payload。

## 跨宿主 / 演进检验

换一个宿主：`PenetrationTestingFindingLocation` 只有 URL、方法、参数名三个字段，不绑定任何厂商或引擎；宿主只要能把 L2 证据写成 `metadata.verificationTarget`，就满足契约。没有数据库的宿主仍然实现同一端口，因为落点由模块解析后随请求下发。

不成立的方向：把落点做成“引擎脚本”或“请求模板”（会泄漏引擎语义）；把来源校验放到前端下拉过滤（会产生第二份门禁）。两者都在候选方案里被否。

## 影响

- L3 从“无法实现”变为“可实现的验证”：runner 拿到落点后只需翻译成引擎参数。
- L1 finding 不能再冒充 L3 输入；文件上传类别由新增 criterion 解锁，L2 产出该类 finding 后即可走 L3。
- 规则集版本升到 `v2`：新 run 使用 v2，v1 行保留原内容，历史 run 的标准不被追溯改写。
- 改动集中在本模块：`penetration-testing.constants.ts`（新增 `unrestricted-upload` criterion、规则集版本 v1 → v2）、`criteria` 种子（新 criterion 行与严重度）、`judgment`（`RULE_TABLE` 增加上传类映射，并把引擎 finding 的 `verificationTarget` 写入 metadata）、`penetration-testing.contracts.ts`（快照 `findingLocation` + 引擎 finding `verificationTarget`）、`configurations`（解析与冻结）、`gate`（两条新判定 + 两个 issue）与单测。宿主扫描适配器无需改动（引擎 finding 原样透传），runner 需在 finding 上产出该字段。
- **不改 evaluation 骨架**：`EvaluationFinding.metadata` 与 run 的 `judgmentConfig` 都是自由 JSON，新增 `verificationTarget` / `findingLocation` 不需要 Prisma 迁移、不需要骨架端口或服务变更；criteria 与判定仍走模块自己的常量。
- 需要一次 registry 版本发布并重装到宿主；宿主侧对应的引擎实现见 nightwatch-backend ADR-092。

## 落地记录（2026-12-20）

- 契约与本 ADR 一致：`penetration-testing.contracts.ts` 增 `PenetrationTestingFindingLocation`、快照 `findingLocation` 与引擎 finding `verificationTarget`；`configurations` 从 `metadata.verificationTarget` 冻结落点（非 L3 出现即 `BadRequest`、形状不合法即拒绝）；`gate` 输入改为 `finding:{standardKey, criterionKey}|null`，新增 `L3_FINDING_NOT_VERIFIABLE` 与 `L3_ATTACK_CLASS_MISMATCH`；`constants` 增 `unrestricted-upload` criterion、`PENETRATION_TESTING_L3_ATTACK_CLASSES` 与规则集 `v2`，criteria 种子随 v2 重播（upload 行 HIGH）。
- 落地后补的一处映射：`RULE_TABLE` 新增显式 `confirmed[\s-]?exploit` → `confirmed-exploit` 规则（`cab091a0`）。宿主 runner 的 L3 产出 `ruleId = confirmed-exploit`，此前它只能靠“first allowed criterion”兜底落到该 criterion——结果正确但依赖兜底顺序，与本表“数据即映射”的写法不符。规则无 engine 限定，规则集不包含 `confirmed-exploit` 时会继续匹配下一条，L1/L2 行为不变；E2 提级用例改走该真实 ruleId。
- 宿主装配：nightwatch-backend `750c66d5`（ADR-085 契约）、随后 `newbie modules update` 会随 runner L3 一并重装；`npx tsc --noEmit`、`src/modules/penetration-testing` 单测（51）、`newbie modules apply --check` 全绿。
- 未覆盖：L3 的端到端取证（发起 → 落点下发 → 引擎确认）在宿主侧 staging 完成，见 nightwatch-backend backlog。