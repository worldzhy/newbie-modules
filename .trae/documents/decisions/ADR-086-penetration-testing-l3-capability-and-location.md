# ADR-086: penetration-testing 的能力声明扩到 L3 attack class

状态：已采纳
日期：2026-12-20
归属：registry 模块契约；宿主 runner 声明见 nightwatch-backend ADR-092
Supersedes: ADR-082 D4 的端口形状（`levels()` 单方法）；ADR-085 D4 的 L3 就绪口径（就绪还需至少一个可执行类别）。ADR-082 D4 的"能力是部署事实、不进配置与快照"继续生效

## 背景

ADR-082 D4 把"本部署能执行哪些等级"做成能力端口，消除了"显示就绪、run 内失败"的不一致。落地后发现不一致只被消除了一半：

1. **维度不足**。模块的 L3 目录允许 4 个 attack class（`injection → sql-injection / stored-xss / command-injection`、`unrestricted-upload → unrestricted-file-upload`），而 runner 只实现 `sql-injection` 且只支持 GET。操作者选 `stored-xss` 时，`requireForRun` 与就绪投影都判"可发起"，run 进 RUNNING 后才被 runner 拒绝 → FAILED。这正是 ADR-082 D4 想消除的那类不一致。
2. **落点不校验归属**。ADR-085 D1 称落点是"已被审批行覆盖的目标地址"，但模块只校验它是 http(s) URL；落在 `target.origin` 之外的坐标只能由宿主 runner 的 `assertInsideSnapshot` 兜底。模块契约缺一条自己的不变量。

## 候选方案

| 方案 | 做法 | 判定 |
| --- | --- | --- |
| A | 维持 `levels()`，把 attack class 目录缩到 runner 已实现的一类 | 否决。类别目录是模块契约（随 criteria 版本发布），不能按某个部署的实现裁剪；换宿主即失真 |
| B | 就绪只报等级，类别只在发起时判断 | 否决。就绪会继续声称"可发起"，与 run 内失败矛盾 |
| C | 能力端口增加 attack class 声明，门禁用同一份声明判断；落点归属在模块侧校验 | 采纳 |

## 决策

### D1. 能力端口增加 attack class

```ts
interface PenetrationTestingRunnerCapability {
  levels(): readonly PenetrationTestingLevel[];
  /** 本部署 L3 引擎能验证的类别 */
  attackClasses(): readonly string[];
}
```

与 `levels()` 同性质：部署事实，读时取值，不进配置表、不进 run 快照；未绑定或为空即"本部署不能执行"。

### D2. 门禁的两条新判定

- 发起 L3 时，`attackClass` 除"模块目录已知"外还必须落在 `attackClasses()` 里，否则 `L3_ATTACK_CLASS_NOT_SUPPORTED`（detail 携带类别）；
- 就绪投影里，L3 只有在 `attackClasses()` 至少含一个模块目录类别时才 ready，否则同为 `L3_ATTACK_CLASS_NOT_SUPPORTED`（detail 为 `no executable attack class`）。就绪仍不要求先选 finding（ADR-085 D4）。

### D3. 落点必须落在目标上

冻结落点的 URL 主机必须等于目标 origin 的主机，端口必须属于声明的端口集合（未声明时取 origin 的 scheme 默认端口）；否则 `L3_FINDING_OUTSIDE_TARGET`。模块不做 DNS，因此只比较 URL 自身的 host/port，IP 归属仍由宿主 runner 的 `assertInsideSnapshot` 保证。

### D4. 宿主与 runner 的声明

- runner `/healthz` 的 `capabilities` 增加 `attackClasses`，由"已配置的 L3 引擎镜像"推导（当前即 `sqlmap → ["sql-injection"]`）；
- 宿主适配器把它读成字符串数组，并用模块导出的 `PENETRATION_TESTING_L3_ATTACK_CLASS_CATALOGUE` 校验词表：出现未知类别即整体刷新失败（与未知等级同一口径），任何解析失败都让两个集合都为空；
- 模块不再需要第二份"哪些类别能跑"的知识。

## 跨宿主 / 演进检验

换一个宿主：只需在 `/healthz`（或等价自述）里声明实现了哪些 L3 类别；模块的类别目录不随之变化，新增类别仍走模块发版 + 引擎实现同批落地。把类别判断放到前端下拉过滤会产生第二份门禁，已在 ADR-085 被否。

## 影响

- 模块：能力端口、门禁（两条新判定 + 落点归属）、就绪投影与单测；`PENETRATION_TESTING_L3_ATTACK_CLASS_CATALOGUE` 供宿主校验词表。
- 宿主：能力适配器读 `attackClasses`；`deploy/penetration-runner` 的 `/healthz` 与 `scan.mjs` 同批声明。
- 行为变化：L3 在"runner 有引擎但没有对应类别"时不再显示就绪；已准入的 run 不会因类别不受支持而在 runner 内失败。
- 落点归属校验在模块侧是纵深防御：它不解析 DNS，不能替代宿主 runner 的 IP/CIDR 兜底。