# ADR-095: sslyze 的证书事实独立映射为 certificate-issue

状态：已采纳
日期：2026-12-25
归属：registry 模块契约（penetration-testing）；宿主解析实施见 nightwatch-backend ADR-092 D2
Supersedes: 无（补全 RULE_TABLE 的 sslyze 条目）
修订（2026-12-25 实施）：D1 的 pattern 去掉锚点——映射对 ruleId/ruleName/title/tags 拼接后的 haystack 做匹配，`^…$` 永不命中。

## 背景

- `judgment/penetration-testing.mapping.ts:35` 的 RULE_TABLE 只有一条 sslyze 规则：`{ engine: "sslyze", pattern: /.*/, criterion: TLS_WEAKNESS }`，所有 sslyze finding 都归为 `tls-weakness`；证书类事实由 httpx 的 `(tls|certificate|cert|ssl)` 规则归 `certificate-issue`（同文件 `:36-40`）。
- runner 的 sslyze 解析器只输出协议/套件/实现缺陷，并显式把证书问题留给 L1 httpx（`deploy/penetration-runner/result.mjs:421-431`：`A certificate finding emitted here would be recorded as a TLS weakness.`）；而 sslyze 的 `--certinfo` 已在扫描参数里（`sslyze.mjs:42`），证书事实已在报告中，只是不产出 finding。
- 后果：证书过期、自签、域名不匹配、弱键只在 L1 httpx 抓到证书时报告；L2 的 TLS 扫描不会覆盖这些事实，同一目标在 L1/L2 的证书结论可能不一致。

要决定的是：L2 的 sslyze 是否独立覆盖证书类事实，以及规则如何命名与归属。

## 候选方案

| 方案 | 做法 | 判定 |
| --- | --- | --- |
| A | 维持现状，证书事实只由 L1 httpx 报 | 否决。`--certinfo` 已拉取，事实在手上不产出；L2 的 TLS 结论缺证书维度 |
| B | 在 RULE_TABLE 给 sslyze 的 `certificate-*` 规则单独映射 `certificate-issue`，runner 解析 certinfo 输出这些 ruleId | 采纳 |
| C | 把证书类也映射 `tls-weakness` | 否决。语义错位（证书问题不是协议/套件弱点），且与 httpx 的 `certificate-issue` 口径冲突 |

## 决策（提案）

### D1. RULE_TABLE 的 sslyze 条目拆成两条

在 `{ engine: "sslyze", pattern: /.*/, criterion: tls-weakness }` 之前插入证书规则，按顺序匹配：

```ts
{
  engine: "sslyze",
  pattern: /^certificate-(expired|self-signed|hostname-mismatch|weak-key)$/i,
  criterion: PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE,
},
{ engine: "sslyze", pattern: /.*/, criterion: PENETRATION_TESTING_CRITERION_TLS_WEAKNESS },
```

### D2. ruleId 命名（宿主解析器按此输出）

| ruleId | 事实 | 建议严重度 |
| --- | --- | --- |
| `certificate-expired` | `not_valid_after` 早于当前时间 | high |
| `certificate-self-signed` | 签发者与主体相同 / 自签链 | medium |
| `certificate-hostname-mismatch` | SAN/CN 不覆盖扫描主机名 | high |
| `certificate-weak-key` | 公钥算法或长度弱（如 RSA < 2048、SHA-1 签名） | medium |

`location` 仍为 `host:port`（与既有 sslyze finding 相同）。

### D3. 不跨引擎去重

L1 httpx 与 L2 sslyze 可能对同一证书各报一条 `certificate-issue`：指纹含 engine 与 ruleId（ADR-075 §6），保留两行、各自证据独立。若后续要合并，另立 ADR（不在本决策内）。

## 跨宿主 / 演进检验

- 规则表与判据是模块契约；任何宿主 runner 只要按 D2 的 ruleId 命名输出，就能得到同一映射，无宿主词汇。
- 向后兼容：现有 sslyze ruleId（协议/套件/实现缺陷）继续落 `tls-weakness`；新 ruleId 只影响新增的证书 finding。

## 影响

- registry：`penetration-testing.mapping.ts` RULE_TABLE 与 mapping 单测；规则集 v2 的判据集合已含 `certificate-issue`（ADR-085 采纳时并入），无需新版本。
- 宿主：`deploy/penetration-runner/result.mjs` 的 `buildSslyzeFindings` 解析 certinfo 并输出 D2 的四个 ruleId、单测；staging L2 复跑取证（过期/自签任一目标即可）。
