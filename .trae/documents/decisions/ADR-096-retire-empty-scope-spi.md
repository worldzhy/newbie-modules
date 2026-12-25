# ADR-096: 退役空壳的 Scope SPI 端口

状态：提议中
日期：2026-12-25
归属：registry 模块契约（security / account）
Supersedes: 无（若采纳，需在采纳时核对 security/account SPI 的旧 ADR 并在其状态行标注 scope 章节被取代）

## 背景

框架 security/account 模块仍保留一套 scope 端口，但宿主已不绑定：

- `security/ports/scope-permission.authorizer.ts`：`SCOPE_PERMISSION_CHECKER`；
- `security/ports/scope.resolver.ts`：`SCOPE_RESOLVERS`、`HOST_SCOPED_RESOURCES`；
- `security/authorization/authorization.guard.ts` 与 `account/security-ports/permission.authorizer.ts` 均 `@Optional()` 注入；后者注释（`permission.authorizer.ts:19-24`）写明："Since ADR-047 retired project scope, this host binds no checker and no route carries a `scope` key, so that branch is defensive only."
- nightwatch-backend 全仓无绑定（`grep -rn "SCOPE_PERMISSION_CHECKER\|SCOPE_RESOLVERS\|HOST_SCOPED_RESOURCES" src` 仅命中装配产物的注释）。

要决定的是：这套端口保留（文档标注空壳）还是移除（框架契约变更）。

## 候选方案

| 方案 | 做法 | 判定 |
| --- | --- | --- |
| A | 保留端口与 guard/authorizer 分支，只在文档标注"当前无消费方" | 可接受（零风险）；SPI 表面积与文档噪音继续存在，新宿主可能误以为需要实现 |
| B | 移除三个端口与 guard/authorizer 的 scope 分支，同步删测试与装配注记 | 采纳（前提：确认工作区内无绑定、crewbie 仓无绑定） |
| C | 保留端口但改为显式扩展点（改名 + README） | 不采纳：只是改名，没有新增能力 |

## 决策（提案）

采纳 B，分两步：

1. **前置核查**：全工作区 grep 三个 Symbol 的绑定；crewbie-console-backend（不在当前工作区）确认无绑定。若有宿主在用，退回 A（保留并标注）。
2. **移除**：
   - 删除 `ports/scope-permission.authorizer.ts`、`ports/scope.resolver.ts` 及 `security.module.ts` 的注释说明；
   - `AuthorizationGuard` 去掉 `scopeResolvers` / `hostScopedResources` 注入与 `scope` 解析分支；`@RequirePermission` 的 `scope` 选项一并移除（无路由携带该键）；
   - `AccountPermissionAuthorizer` 去掉 `@Optional() scopeChecker` 与 `scope` 分支；`PermissionAuthorizer.authorize` 的 `scope?` 参数是否保留在采纳时按调用点决定（提案：一并移除，属未使用能力）；
   - 同步测试：`authorization.guard.test.ts` 的 scope 用例删除。
3. **影响面**：仅 newbie-modules（registry）+ 宿主重装（`newbie modules update security account`）；nightwatch 装配产物刷新后 tsc/lint/test 验证。

## 跨宿主 / 演进检验

- 移除后 SPI 只保留 `PERMISSION_AUTHORIZER`（system-level grant）；任何宿主按 ADR-047 的"项目范围由资源归属表表达"即可，不需要 scope 解析器。
- 若未来有宿主需要 scope，按新 ADR 重新引入，而不是保留空壳。

## 影响

- registry：security 与 account 模块的 ports/guard/authorizer 与测试；README 中 scope 段落删除或改为"已退役（ADR-047）"。
- 宿主：nightwatch-backend 重装 security/account 并验证；模板/其他宿主随 `newbie modules update` 承接。
- 风险：若 crewbie 或未在工作区的宿主实际绑定了 scope 端口，会在重装后编译失败——这是前置核查要排除的；确认不了就选 A。
