# ADR-088: penetration-testing 每个 standardKey 独立版本

状态：已采纳
日期：2026-12-20
归属：registry 模块契约（penetration-testing）
Supersedes: ADR-085 影响段中"规则集版本 v1 → v2"对四个键的连带作用（v2 只属于 `vulnerability-scan`）

## 背景

ADR-085 为 L2 新增 `unrestricted-upload` criterion，把模块里的单一常量 `PENETRATION_TESTING_RULE_SET_VERSION` 从 `v1` 升到 `v2`。该常量被四个 standardKey 的种子共用，于是 L1/L3/L4 的版本号也一起变成 v2，而它们的内容逐字未变。

后果是"版本号标识该键的内容"这一 ADR-037 契约被稀释：版本号不再说明内容，只说明模块发过版；历史 run 的 `ruleSetVersionId` 仍然正确，但审计时无法从版本号判断某键的内容是否变过。

## 决策

### D1. 每键一张版本表

```ts
export const PENETRATION_TESTING_RULE_SET_VERSIONS: Readonly<Record<PenetrationTestingKey, string>> = {
  "attack-surface": "v1",
  "vulnerability-scan": "v2",
  "exploit-verification": "v1",
  "destructive-testing": "v1",
};
```

criteria 种子与 criteria provider 都按键取值，删除共用常量。内容变化只推进该键的版本。

### D2. 历史不改写

已发布的 v2 行（L1/L3/L4）保持原样，历史 run 继续指向它；新 run 回到内容相同的 v1 行。版本行不可变，回退只影响"新 run 选哪个版本"。

## 影响

- 模块：`penetration-testing.constants.ts`、criteria 种子与 provider、provider 单测。
- 行为变化：新发起的 L1/L3/L4 run 版本号为 v1（内容与 v2 相同）；L2 保持 v2。
- 无数据库迁移：`EvaluationRuleSetVersion` 行按 `(standardKey, version)` 幂等发布。