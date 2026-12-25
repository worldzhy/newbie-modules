# ADR-094: L3 落点携带受控请求模板，放开 POST 验证

状态：已采纳
日期：2026-12-25
归属：registry 模块契约（penetration-testing）；宿主 runner 实施见 nightwatch-backend ADR-092
Supersedes: 无（补全 ADR-085 D1 的 `PenetrationTestingFindingLocation` 形状；D1 的"落点由模块解析并冻结、只来自 finding"不变）
修订（2026-12-25 实施）：`method` 只接受 `GET` / `POST`（其它方法使落点无效）；POST 缺 `request` 或 `parameter` 不在 `fields` 里由 gate 报 `L3_FINDING_NOT_VERIFIABLE`（detail 分别为 `request-template-missing` 与 `parameter-missing:<name>`）。

## 背景

ADR-085 D1 把 L3 落点冻结为 `PenetrationTestingFindingLocation { url; method?; parameter? }`，但没有任何字段能承载请求体。runner 因此只接受 GET：

- `deploy/penetration-runner/scan.mjs:368-373`：`method` 非 GET 直接 `ScanRejectedError`（`L3 cannot verify a ${method} coordinate: the contract carries no request body, so only GET is implemented.`）；
- `deploy/penetration-runner/sqlmap.mjs`：只传 `url` 与可选 `parameter`，没有 `--data` 路径。

后果：L2 引擎（nuclei/zap）产出的 POST 表单 / JSON 注入点带 `verificationTarget.method = "POST"` 时，L3 无法验证；门禁却按 `attackClasses()` 放行（ADR-086 只看类别不看 method），操作者只能等到 run 被 runner 拒绝。

要决定的是：POST 坐标在 wire 上如何表达，才能既放开验证，又不让落点变成"任意请求下发"。

## 候选方案

| 方案 | 做法 | 判定 |
| --- | --- | --- |
| A | 维持 GET-only，POST 坐标在门禁直接拒绝 | 否决。表单/JSON 注入点是 L2 的主要产出之一，永久缺口；且门禁要新增 method 判断，等于把 runner 的限制抄进契约 |
| B | `findingLocation` 增加任意 `body?: unknown` / raw string | 否决。等于允许对任意 body 发起请求，绕过"落点来自 finding 的引擎坐标"这一审批语义；body 可携带凭据或无关字段，且无法在模块侧校验 |
| C | `findingLocation` 增加受控请求模板（方法 + content type + 字符串字段），由 finding 的 `verificationTarget` 产出、模块校验后冻结 | 采纳 |

## 决策（提案）

### D1. 落点新增 `request` 块

```ts
interface PenetrationTestingFindingLocation {
  url: string;
  /** 缺省 GET；放开后仅 GET 与 POST */
  method?: "GET" | "POST";
  /** 注入点字段名；缺省表示验证整个响应 */
  parameter?: string;
  /** 仅 POST：受控请求模板，字段值原样发送，引擎只对 parameter 字段注入 */
  request?: {
    contentType: "application/x-www-form-urlencoded" | "application/json";
    fields: Record<string, string>;
  };
}
```

- `request` 只在 `method === "POST"` 时允许出现；GET 携带 `request` 视为畸形快照（`L3_FINDING_NOT_VERIFIABLE`）。
- POST 缺少 `request`，或 `parameter` 不在 `fields` 里 → `L3_FINDING_NOT_VERIFIABLE`（detail 说明原因，不新增 issue 码）。
- `fields` 上限 16 个字段，每个值 ≤ 256 字符，仅字符串；不接受 header、Cookie 或 `Authorization` 语义（模板只描述 body）。
- 不新增 header 下发通道：需要认证的坐标不在 L3 只读验证范围内（凭据不进快照，见 ADR-085 D1 的"落点由模块解析并冻结"）。

### D2. 生产与冻结

- L2 引擎在 `metadata.verificationTarget` 里携带 `request`（nightwatch-backend ADR-092 D3 的坐标形状扩展）；模块的 finding 来源校验（ADR-085 D2）把 `verificationTarget` 原样冻结进快照。
- 落点归属校验（ADR-086 D3）不变：仍比较 URL 的 host/port 与目标声明；body 不参与归属判定。

### D3. runner 侧（nightwatch-backend 实施）

- `requireVerifiableTarget` 接受 GET / POST；POST 必须带合法 `request` 且 `parameter` 在 `fields` 内，否则同样拒绝。
- sqlmap 以 `--data` 传扁平化 body（JSON 时 `--data` 加 `Content-Type: application/json` 与注入标记）；其余字段保持原值，只对 `parameter` 注入。命令构建留在 `sqlmap.mjs` 的单测里。

## 跨宿主 / 演进检验

- 契约在 registry 模块，任何宿主实现 L3 runner 都消费同一形状；`contentType` 是 HTTP 标准概念，不含宿主或厂商词汇。
- 向后兼容：`request` 可选，旧快照（仅 GET）行为不变；旧 finding 缺 `request` 时仍按 GET 处理。

## 影响

- registry：`ports/penetration-testing.contracts.ts`、finding 来源校验与快照冻结、issue detail、单测。
- 宿主：runner `scan.mjs`/`sqlmap.mjs` 与单测；L2 引擎的 `verificationTarget` 产出；staging 取证（POST 表单与 JSON 各一例）。
- 与 nightwatch-backend ADR-098（补 attack class）同批落地时，POST 坐标是 command-injection / stored-xss 验证的前置。
