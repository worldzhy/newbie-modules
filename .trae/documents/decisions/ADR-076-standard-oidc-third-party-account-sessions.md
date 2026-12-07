# ADR-076: 标准 OIDC 协议边界与第三方账户的宿主自有会话

状态：已采纳
日期：2026-12-07
关系：落实 nightwatch-backend ADR-086；配套 fewbie-modules ADR-003、jdy-backend ADR-002、jdy-frontend ADR-020、ledger ADR-041；部分取代 nightwatch-backend ADR-081 的 OIDC 排除项与 ledger ADR-039 的 wire 决策

## 背景

newbie 已具备两类相关能力：`oauth` / `security` 能让宿主成为 OAuth 2.0 / OIDC Provider，`account` 能把 Google、Lark、Nightwatch 等上游身份映射为宿主自己的 `AccountExternalIdentity` / `User` 并签发 Session。但当前协议与消费方式仍有三处不一致：

1. `POST /oauth/token` 使用 camelCase 表单和业务 `{code,error,data}` 信封，`POST /oauth/revoke` 依赖额外 Bearer access token，标准 OIDC client 无法直接消费。
2. Nightwatch 登录适配器手写 discovery、PKCE、code exchange 和 userinfo 请求，未完整校验 ID Token 的签名、issuer、audience 与 nonce；已有邮箱账号的自动绑定也没有以上游 `email_verified` 为门禁。
3. 不同消费方对“上游 token 是否能直接作为本站业务 Session”采用了不同答案，导致网站登录无法复用同一条账户、TOTP、审计与 refresh rotation 链路。

必须在继续增加消费方之前统一协议边界和账户边界。

## 候选方案

| 方案 | 做法 | 结论 |
| --- | --- | --- |
| A | 保留 camelCase/业务信封，并为每个消费方维护专用解析器 | 拒绝。协议适配成本随消费方增加，且不能解决上游 token 与宿主 Session 混用 |
| B | 同时保留新旧 wire 和两种网站会话模式，逐消费方迁移 | 拒绝。双读扩大安全边界，旧模式会继续成为新宿主的错误示例 |
| C | Provider 一次性切换标准 OIDC wire；网站统一映射到宿主账户并签发宿主 Session；桌面 RP 仅切换 transport | 采纳。协议由标准库处理，账户与授权仍归宿主，消费方只承担各自必要的改动 |
| D | 不改动 | 拒绝。现有标准 client 接入、账号绑定安全和跨宿主复用问题都会保留 |

## 决策

### 1. OAuth/OIDC 协议端点使用标准 wire

`POST /oauth/token` 只接受 `application/x-www-form-urlencoded` 的 snake_case 字段：

- authorization code grant：`grant_type`、`client_id`、`code`、`redirect_uri`、`code_verifier`；
- refresh token grant：`grant_type`、`client_id`、`refresh_token`。

成功响应为顶层 `access_token`、`refresh_token`、`token_type`、`expires_in`、`scope`、`id_token`；错误为顶层 `error`、`error_description`。响应带 `Cache-Control: no-store` 与 `Pragma: no-cache`。service 内部可继续使用 camelCase 类型，但 wire 映射只能集中在协议边界，不保留旧字段或业务信封双读。

`POST /oauth/revoke` 按 RFC 7009 接受 form `token`、`token_type_hint`、`client_id`，成功及未知/已吊销 token 均返回空 HTTP 200。public client 不再提供 Bearer access token；服务端必须验证 refresh token 对应 Session 的 `oauthClientId` 与 `client_id` 一致，归属不匹配不得撤销其他 client 的 Session。审计 actor 从被撤销 Session 解析。

discovery 增加 `subject_types_supported: ["public"]`、`revocation_endpoint_auth_methods_supported: ["none"]`，`claims_supported` 增加 `email_verified`。userinfo 根据宿主 `UserEmail.isVerified` 返回 `email_verified`。

仅协议端点绕过业务信封：在 `oauth` 模块内使用 `@Res()` 与专用协议异常过滤器，不修改 devbie 全局 interceptor/filter。authorize/consent、IAM 管理 API 和其他业务 API 保持现有信封。

### 2. 网站第三方登录统一落到宿主自有账户会话

网站消费方的固定链路为：

```text
upstream OIDC
  -> state + PKCE + ID Token signature/issuer/audience/nonce validation
  -> userinfo sub consistency validation
  -> AccountExternalIdentity / User
  -> AuthService.issueLoginSession()
  -> host access token + HttpOnly refresh cookie
```

Nightwatch 与 Google、Lark 一样只证明上游身份。Nightwatch token 不写入宿主数据库、不作为宿主业务 API 的凭证；宿主账户状态、TOTP、审计、权限和 refresh rotation 继续由 `account` 模块负责。第三方 API 授权是独立能力，只有确需调用上游业务 API 时才另行保存上游 token，本次网站登录不引入该能力。

Nightwatch 适配器使用 `openid-client` 接管 discovery、PKCE、authorization code grant、ID Token 与 userinfo，不继续手写协议。`login-by-nightwatch` 的路由、transaction cookie 和宿主 hash 回调保持宿主账户契约，不把 OIDC wire 暴露给浏览器。

### 3. 账号绑定以 `sub` 为身份，以已验证邮箱为首次链接门禁

- 已存在 ExternalIdentity 时始终按 `(provider, sub)` 登录，后续邮箱变化不改变绑定身份。
- 首次绑定到已存在的同邮箱宿主账号时，userinfo 必须返回 `email_verified=true`。
- 邮箱缺失或未验证且同邮箱宿主账号已存在时 fail closed：返回明确的 account-linking-required 错误，不创建 Session，也不创建重复用户。
- 不存在同邮箱宿主用户时，可按现有规则创建 PENDING 用户，邮箱保持未验证。

### 4. 消费方按应用形态接入，不复制第二套账户框架

- crewbie、jdy 等 Web 宿主装配 `account`，使用宿主自有 Session 和 fewbie `account-access`。
- ledger 仍是直接 OIDC Relying Party，只切换标准 transport；不引入 newbie account、宿主 Session 或桌面 BFF。
- Nightwatch 第一方登录与 consent 继续走现有链路，不为了协议统一改成第三方 authorize 流程。

## 跨宿主 / 演进检验

- registry 只出现 provider、client、account、session 等通用概念，不出现 crewbie、jdy、ledger 或其业务路由。
- 任一 newbie Web 宿主都可通过配置新增 Nightwatch 登录，并复用同一 ExternalIdentity、TOTP、审计和 Session 出口；宿主只提供业务授权策略。
- 任一标准 OIDC RP 都能通过 discovery 和公开元数据消费 Provider，不需要学习 newbie 的业务信封。
- `email_verified` 来自上游明确断言而非邮箱字符串推断；换成不支持该 claim 的 provider 时必须 fail closed，不能自动接管已有账号。

## 影响

- `oauth`：token/revoke wire、协议异常映射、client 归属校验及真实 HTTP 契约测试。
- `security`：discovery 与 userinfo 元数据、`email_verified`。
- `account`：引入 `openid-client`，补齐 Nightwatch ID Token/nonce/sub 校验和安全账号绑定测试。
- 消费方必须与 Provider 同期切换：nightwatch-backend 装配更新，crewbie-console-backend 验证统一登录，ledger 按 ADR-041 修改 transport，jdy 按 ADR-002/020 直接接入最终形态。
- 旧 camelCase/信封请求会明确失败；不设置兼容窗口。关键路径必须覆盖标准错误、跨 client revoke、未验证邮箱链接拒绝及现有第一方业务 API 回归。
