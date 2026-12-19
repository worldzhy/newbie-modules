# ADR-084: notification-center 的宿主注入审计端口

状态：提议中
日期：2026-12-20
归属：registry 模块契约

## 背景

`notification-center` 的写路由（`PUT /notification-center-setting`、`PUT /notification-settings/:key`、delivery rules 的增删改与排序）在宿主侧会触发审计门禁的「coverage gap」告警：这些路由改变了平台行为（推送总开关决定告警发不发、投递规则决定发给谁），却没有对应的业务审计事件。

模块无法自行解决：`packages/modules/**` 不得 import 宿主的 `@modules/audit`，registry 模块必须与宿主审计实现无耦合。因此模块内只能「发出事实」，由宿主决定「记成什么」。

本次不是空白起步：模块已有两个宿主注入端口的先例——`NOTIFICATION_PUSH_PORT`（可选注入的推送适配器）与 `NOTIFICATION_VISIBILITY_PORT`（必需注入的项目可见性适配器）。审计端口沿用同一形状。

`POST /notification-center-setting/test-push` 不在范围内：它发的是固定文案、不落库、收件人由已有绑定决定，已由宿主标注 `@NoAuditNeeded`（newbie-modules `d545b38`）。

## 候选方案

1. **宿主在 application 层重建设置路由**：不改模块，宿主自己写一套 `/notification-center-setting` 控制器并在其中审计。否决——同一 HTTP surface 出现两份实现，模块升级时必然分叉，且宿主要同步维护 DTO 与权限装饰器。
2. **模块内内置审计实现**：模块直接写 `AuditLog` 表或 import 宿主服务。否决——把宿主的审计表结构与词汇固化进 registry 契约，第三个宿主无法复用。
3. **宿主注入审计端口**：模块定义中性的端口接口，宿主把它绑定到自己的审计实现。采纳。

## 决策

采纳方案 3。

### 1. 端口形状（模块侧契约）

```ts
export const NOTIFICATION_AUDIT_PORT = "NOTIFICATION_AUDIT_PORT";

/** 模块只描述「发生了什么」，不描述宿主如何记录。 */
export interface NotificationAuditEntry {
  /** 模块固定字面量，形如 `notification-center-setting.updated`。 */
  event: string;
  actorId?: string | null;
  /** 只放标识与布尔，禁止放入模板正文、凭证明文或收件人个人数据。 */
  detail?: Record<string, unknown>;
}

export interface NotificationAuditPort {
  record(entry: NotificationAuditEntry): void;
}
```

- 必需注入（`@Inject(NOTIFICATION_AUDIT_PORT)`，不加 `@Optional()`）：审计是安全控制而不是可选增强，装配错误应当暴露在启动阶段，与 `NOTIFICATION_VISIBILITY_PORT` 同一取舍。不做「可选注入 + 启动 warn」——那只是把装配错误留给运行时日志反复提醒。
- 没有审计子系统的宿主不被堵死：模块导出 `NoopNotificationAudit`，该类本身不导出任何新契约，宿主显式绑定它即可，于是「这个部署没有审计」变成一行可 review 的代码，而不是模块替宿主默默接受。
- 端口调用一律 fail-open：模块侧用 try/catch 包住，审计失败绝不能让设置写入失败（与宿主 `AuditLogService.record` 自身「失败只记日志」的语义一致）。
- 端口是同步签名（`void`）：模块不等待审计写入，避免把宿主的 IO 延迟带进设置保存路径；宿主实现内部自行决定是否 `void` 掉 Promise。

### 2. 覆盖范围

必须发出事件的模块写路由：

| 路由 | event | detail |
| --- | --- | --- |
| `PUT /notification-center-setting` | `notification-center-setting.updated` | `{ isPushEnabled, previousIsPushEnabled }` |
| `PUT /notification-settings/:key` | `notification-setting.updated` | `{ key, changedFields }`（字段名数组） |
| `POST /notification-delivery-rules` | `notification-delivery-rule.created` | `{ ruleId }` |
| `PUT /notification-delivery-rules/:id` | `notification-delivery-rule.updated` | `{ ruleId, changedFields }` |
| `DELETE /notification-delivery-rules/:id` | `notification-delivery-rule.deleted` | `{ ruleId }` |
| `PUT /notification-delivery-rules/reorder` | `notification-delivery-rule.reordered` | `{ ruleIds }` |

不在范围内：全部读路由；`POST /notification-center-setting/test-push`（同上，已豁免）；`POST /notifications`（投递本身即业务事实，安全语义由调用方模块与告警链路承担）。

### 3. 宿主映射（宿主侧实施，不进模块契约）

宿主把端口绑到自己 `AuditLogService`：

- `event` 原样作为 audit 行的 `event` 列；
- `actorId` 来自认证上下文；
- `action` 由宿主按 event 后缀映射（`updated`→`UPDATE`、`created`→`CREATE`、`deleted`→`DELETE`）；
- `resourceType` 用宿主 `Prisma.ModelName.NotificationCenterSetting` 等模型名，`resourceId` 缺省留空（多行变更在 `detail` 里列 id）。

宿主的同一轮实施还包含 `chat-binding` 写入面的审计（`ChatPlatformAccount` 增删改、通知绑定与 Copilot 绑定的写入）。那部分是宿主既有审计约定的落地，不改变任何 registry 契约，因此不再单独出 ADR，只在本 ADR 的「影响」中登记口径一致性。

### 4. 与 ADR-016 的关系

ADR-016（推送失败通知框架）规定的是推送失败的告警路径，与审计无关；本 ADR 不取代任何既有决策。

## Cross-host check

| 维度 | 框架层（本 ADR 新增的契约） | 宿主层（nightwatch-backend 实施） |
| --- | --- | --- |
| 接口 | `NotificationAuditPort.record(entry)`，entry 只含 `event/actorId/detail` | 绑定实现，把 entry 翻译成 `AuditLogService.record(event, params)` |
| 词汇 | 模块自己的中性事件名（`notification-center-setting.updated`） | `AuditAction`/`Prisma.ModelName` 映射表，宿主特有 |
| 注入 | `@Inject(NOTIFICATION_AUDIT_PORT)`，模块附带 `NoopNotificationAudit` | `{ provide: NOTIFICATION_AUDIT_PORT, useClass: NotificationCenterAuditAdapter }`，无审计宿主 `useClass: NoopNotificationAudit` |
| 失败语义 | fail-open，绝不影响设置写入 | 实现内部吞掉写库失败，仅记日志 |
| 可移植性 | 任意宿主必须显式选择实现（真实审计或 no-op），无隐式默认 | 审计表结构、检索关键词、IP 归属解析均为宿主特有 |

## 影响

- **registry**：`notification-center` 新增常量、接口与 `NoopNotificationAudit`、模块 provider 校验、`notification-center.service.ts` 三个服务的写路径发事件、README 契约章节补齐、单测覆盖「事件字段正确」「端口抛错时设置写入照常成功（fail-open）」。
- **宿主**：新增端口适配器并绑定；`chat-binding` 侧按既有 `chat-directory.read` 风格补 `chat-platform-account.created/updated/deleted`、`notification-chat-binding.upserted/removed`、`copilot-chat-binding.updated/removed`；凭证原文、频道名以外的个人数据不得进 `detail`。
- **验收**：dev 环境把这些路由各跑一遍，`Audit coverage gap` 告警应消失；`test-push` 保持豁免不回归。
- **backlog**：本 ADR 落地后删除 nightwatch-backend backlog 里「chat 写入面缺业务审计（P2）」条目。