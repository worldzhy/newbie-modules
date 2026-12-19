# ADR-084: notification-center 写路由的审计事件

状态：已采纳
日期：2026-12-20
归属：registry 模块契约

## 背景

`notification-center` 的写路由（`PUT /notification-center-setting`、`PUT /notification-settings/:key`、delivery rules 的增删改与排序）在宿主侧会触发审计门禁的 coverage gap 告警：这些路由改变平台行为（推送总开关决定告警发不发、投递规则决定发给谁），却没有任何业务审计事件。

缺口的原因不是技术上做不到，而是这些写路径从未发过事件：`audit` 本身就是 registry 模块（`requires.modules: ["security"]`），registry 里的 `oauth`、`account`、`module-hub`、`health`、`heartbeat`、`aws-secrets-manager`、`developer-evaluation`、`backend-monitor`、`frontend-monitor` 都直接注入 `AuditLogService` 发事件。`notification-center` 只是漏了。

`POST /notification-center-setting/test-push` 不在范围内：固定文案、不落库、收件人由已有绑定决定，已由宿主标注 `@NoAuditNeeded`（newbie-modules `d545b38`）。

## 候选方案

1. **宿主在 application 层重建设置路由**：不改模块，宿主自己写一套 `/notification-center-setting` 控制器并在其中审计。否决——同一 HTTP surface 两份实现，模块升级必然分叉。
2. **新增宿主注入的审计端口（可选注入 + 启动 warn，或必需注入 + Noop 适配器）**：否决——仓内无任何 `Noop*` 适配器先例，且十多个模块已经直接注入 `AuditLogService`；在既有共享基础模块之上再包一层端口，只会多出一个宿主必须手写的适配器和一条隐式默认，收益为零。
3. **模块直接依赖 `audit` 模块并注入 `AuditLogService`**：与其余模块同一做法，事件名沿用 `domain.action` 约定。采纳。

## 决策

采纳方案 3。

### 1. 依赖声明

`packages/modules/notification-center/newbie.module.json` 的 `requires.modules` 从 `["security"]` 改为 `["security", "audit"]`。依赖方向无环：`notification-center → audit → security`，`notification-center → security`。

### 2. 事件词汇

沿用 `AuditEvent` 的开放约定（`domain.action`），在 audit 模块的 `AuditEvent` 里登记本模块的事件名，供宿主检索与前端展示复用：

| 路由 | event | action | detail |
| --- | --- | --- | --- |
| `PUT /notification-center-setting` | `notification-center-setting.updated` | `UPDATE` | `{ isPushEnabled, previousIsPushEnabled }` |
| `PUT /notification-settings/:key` | `notification-setting.updated` | `UPDATE` | `{ key, changedFields }`（字段名数组） |
| `POST /notification-delivery-rules` | `notification-delivery-rule.created` | `CREATE` | `{ ruleId }` |
| `PUT /notification-delivery-rules/:id` | `notification-delivery-rule.updated` | `UPDATE` | `{ ruleId, changedFields }` |
| `DELETE /notification-delivery-rules/:id` | `notification-delivery-rule.deleted` | `DELETE` | `{ ruleId }` |
| `PUT /notification-delivery-rules/reorder` | `notification-delivery-rule.reordered` | `UPDATE` | `{ ruleIds }` |

`resourceType` 用 `Prisma.ModelName.NotificationCenterSetting` / `NotificationSetting` / `NotificationDeliveryRule`，单行写入带 `resourceId`，排序这类多行变更只在 `detail` 列 id。

`actorId` 取控制器已解析的 `req.user.userId`（模块已有 `AuthenticatedRequest` 形状）。

### 3. 失败语义

不额外包 try/catch：`AuditLogService.record` 自身就是 fail-open（写失败只记日志、不抛），且会 `noteBusinessEvent()` 标记覆盖。这条语义靠单向依赖继承，模块侧不复制一份。

### 4. 覆盖边界

不在范围内：全部读路由；`POST /notification-center-setting/test-push`（已豁免）；`POST /notifications`（投递本身即业务事实，安全语义由调用方模块与告警链路承担，且它是高频路径）。

## Cross-host check

| 维度 | 框架层（本 ADR 新增的契约） | 宿主层（nightwatch-backend 实施） |
| --- | --- | --- |
| 依赖 | `notification-center` 的 `requires.modules` 增加 `audit` | 无需改装配代码：宿主已安装 audit，`AuditModule` 已导出 `AuditLogService` |
| 接口 | 复用 `AuditLogService.record(event, params)`，无新签名 | 不变 |
| 词汇 | 事件名登记进 audit 模块的 `AuditEvent`（跨模块共享） | `Prisma.ModelName`、业务审计检索关键词、IP 归属解析均为宿主特有 |
| 失败语义 | 继承 `record` 的 fail-open | 不变 |
| 可移植性 | 任何安装 `notification-center` 的宿主自动获得 audit 模块与审计写入 | audit 表结构、审计页展示为宿主特有 |

## 影响

- **registry**：`notification-center` 的 `requires.modules` 增加 `audit`；三个 service 的写路径发事件；audit 模块 `AuditEvent` 增加六个事件名；README 契约章节补审计说明；单测覆盖「事件名与 detail 形状」。
- **宿主**：`chat-binding` 写入面按既有 `chat-directory.read` 风格补审计——`ChatPlatformAccount` 增删改、通知绑定与 Copilot 绑定的写入（`chat-platform-account.created/updated/deleted`、`notification-chat-binding.upserted/removed`、`copilot-chat-binding.updated/removed`）。凭证原文与个人数据不得进 `detail`。这部分是宿主既有约定的落地，不引入契约变化。
- **验收**：dev 环境把这些路由各跑一遍，`Audit coverage gap` 告警消失；`test-push` 保持豁免不回归。
- **backlog**：落地后删除 nightwatch-backend backlog 里「chat 写入面缺业务审计（P2）」条目。

## 落地记录（2026-12-20）

- 实现随 registry `71dca6b` 落地：`requires.modules` 已是 `["security", "audit"]`，三个 service 以可选注入复用 `AuditLogService`（仓内 `alert-center` 同一写法：装配后必有 audit，单独拷贝仍可编译），控制器把 `req.user.userId` 作为 `actorId` 下传。
- 排序路由的**实际路径是 `PUT /notification-delivery-rules/order`**（上文词汇表写作 `/reorder`，以代码与 README 为准）。
- 宿主侧随之落地：`chat-platform-account.created/updated/deleted`、`notification-chat-binding.upserted/removed`、`copilot-chat-binding.updated/removed`，`detail` 只带行标识与字段名。
- 验收取证（dev）：六条写路由与三条 chat 写入全部产出预期事件（表内 `event` / `detail` 逐条核对），日志内 `Audit coverage gap` 无新增；`test-push` 关闭状态返回 400 时也不报 gap（豁免未回归）。