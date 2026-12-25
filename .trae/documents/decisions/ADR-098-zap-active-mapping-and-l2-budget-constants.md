# ADR-098: penetration-testing 的 ZAP 主动告警映射与 L2 预算常量

状态：已采纳（随 nightwatch-backend ADR-101 一并拍板，2026-12-26）
日期：2026-12-26
归属：registry 模块（penetration-testing）；宿主实施见 nightwatch-backend ADR-101
Supersedes: 无（补全 RULE_TABLE 的 injection 词根与 vulnerability-scan 预算常量）

## 背景

- nightwatch-backend ADR-101 在 L2 的 ZAP 固定 plan 里加入白名单安全主动规则（SQL Injection 家族、Remote OS Command Injection、反射 XSS `40012`），并要求 active 告警带 `verificationTarget`。
- 两处 registry 事实需要同步：
  1. `judgment/penetration-testing.mapping.ts` 的 injection 词根是 `sql[\s-]?injection|sqli|sqlmap|command[\s-]?injection|ssti|template[\s-]?injection`，不匹配 ZAP 主动告警名 `Cross Site Scripting (Reflected)`；该告警会落 `unclassified`，进不了 L3 门禁的 criterion → attackClass 表（ADR-085 D3）。
  2. `PENETRATION_TESTING_BUDGET_BY_KEY["vulnerability-scan"]` 是 36 000 请求 / 20 分钟（速率包封 30 req/s）；加主动扫描后墙钟不够，ADR-101 D2 定为 54 000 请求 / 30 分钟（仍 30 req/s）。

## 决策

### D1. injection 词根补 XSS

`penetration-testing.mapping.ts` 的 injection 正则加 `cross[\s-]?site[\s-]?scripting|xss`（同一条规则、顺序不变）。

- 不新增 criterion、不改 criterion 集合 → `vulnerability-scan` 的 rule set 版本仍为 `v2`（ADR-088）。
- 其它引擎带 xss 词根的 finding（nuclei 等）也从 `unclassified` 变为 `injection`，属同一语义修正。

### D2. vulnerability-scan 预算常量

`maxRequests 54_000 / timeoutMs 1_800_000 / maxRequestsPerSecond 60`（包封 30 req/s 不变，`maxConcurrency` 2 不变）。

### D3. 不改变契约面

`verificationTarget` / `findingLocation` 形状、criterion 列表、rule set 版本不变。

## 跨宿主 / 演进检验

- 映射与预算都是模块常量：换宿主只要按 ADR-101 D3 的坐标口径产出 finding，就能命中同一映射。
- 反向检查：不新增 issue 码、不动 gate 的 criterion→attackClass 表、不动 L3 playbook 清单。

## 影响

- `penetration-testing.constants.ts`（预算三值与注释）、`penetration-testing.mapping.ts`（injection 词根）、`penetration-testing-judgment.service.test.ts`（xss 期望改为 injection，补 ZAP 主动 XSS 用例与未匹配回退用例）。
- 需一次 registry 提交 + 宿主 `newbie modules update penetration-testing` 重装。
