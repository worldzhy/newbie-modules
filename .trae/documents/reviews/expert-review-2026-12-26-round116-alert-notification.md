# 专家评审 round116 — 告警通知模块（alert-center + notification-center）

scope=`modules: [alert-center, notification-center]`，模式：reviewer-only（不改代码、不建迁移、不动 backlog；只产出报告与 findings 台账）。

## 1. 锚点

| 仓 | branch | HEAD | 工作树 | 说明 |
| --- | --- | --- | --- | --- |
| newbie-modules | dev | `15505dd1` | 0 dirty | 模块真源（评审对象） |
| nightwatch-backend | dev | `5d0729f3` | 0 dirty | 装配面 + 端口适配器消费点 |

- 时间：2026-12-26 08:38–08:52 CST（Asia/Shanghai）。
- 分支合规：两仓均在 `dev`，无 main。
- 装配一致性：`diff -rq packages/modules/{alert-center,notification-center} src/modules/{...}` 两条退出码均为 0（模块目录含测试文件逐字节一致）。
- 并行会话：两仓工作树均 0 dirty，无在途改动 → 本轮结论**非 provisional**。
- 宿主 pin：`nightwatch-backend/newbie-modules.json` 含 `alert-center` 与 `notification-center` 两条 key，装配面无缺口。

## 2. 范围与方法

### 2.1 解析出的范围

- 真源：`newbie-modules/packages/modules/alert-center/**`（13 文件）与 `packages/modules/notification-center/**`（16 文件）。
- 装配面：`nightwatch-backend/src/modules/alert-center/**`、`src/modules/notification-center/**`（`diff -rq` 零差异）。
- 消费点（仅在 findings 触及时引用，不扩审）：`nightwatch-backend/src/application/alerts/notification/alert-notification.adapter.ts`（`AlertNotificationPort` 实现）、`src/application/project/visibility/project-visibility.adapter.ts`（`AlertScopeVisibilityPort` / `NotificationVisibilityPort` 实现）、`src/application/notifications/project-notification-push.service.ts`。
- 决策对照：newbie-modules `ADR-062`（投递规则与 severity 契约）、`ADR-063`（运行时拦截原因）、`ADR-065`（告警域独立成模块）、`ADR-084`（配置写审计）、`ADR-101`（routingLabels 契约，2026-12-26 已落地 `944af855`）。
- 明确排除：nightwatch-frontend 告警/通知页面与 i18n；fewbie-modules 同名 `notification-center`（另一注册表、另一载荷，不在本次模块 scope 内）；backend-monitor 的 ingest/concern 实现；迁移执行与运行时数据库行为。

### 2.2 方法

- 两个模块的非测试 TS 源码（alert-center 1447 行 / notification-center 2379 行）与测试（alert-center 692 行 / notification-center 764 行）逐文件通读；manifest、两份 README、两份 prisma schema 全读。
- 焦点项：ADR-101 新增的 `routingLabels` 链路（`RaiseAlertDto.labels` → 宿主 `extractRoutingLabels` → `NotifyInput.routingLabels` → `validateRoutingLabels` → 条件匹配/落库/模拟器）、2026-12-25 的 notification-center 拆分提交 `87a150e7` 的行为等价性（`git show 87a150e7` 逐段对读）、alert-center 的并发与暂停/禁用分支。
- 历史台账对照：`findings.md` 中 alert-center（round50/53/54）与 notification-center（round39/41/47）的 open 条目逐条定位到当前代码行。
- 执行证据与环境约束（`nightwatch-backend`，`HEAD=5d0729f3`、`dirty=0` 时）：
  - `node --import tsx --test src/modules/{alert-center,notification-center}/*.test.ts` → 4 个文件均 `test failed`，根因 `esbuild` 平台不符（`node_modules` 内为 `@esbuild/linux-arm64`，本机需 `@esbuild/darwin-arm64`）；在 `newbie-modules` 下同样失败。**测试门禁本轮无法产出 executed 证据**（与 R114-13 记录的环境约束同因）。
  - `./node_modules/.bin/tsc --noEmit 2>&1 | grep -E 'src/modules/(alert-center|notification-center)'` → 0 行（两模块类型检查无报错）；全仓报错仅剩既有 `prisma/seeds/initial-admin.ts`（bcrypt 缺类型声明）与 `src/modules/account/helpers/ui-avatar.ts`（randomcolor 缺类型声明）。
  - 计数命令：`grep -cE '@(Get|Post|Put|Delete)\(' alert-center/alert-center.controller.ts` = 7；`notification-center/notification-center.controller.ts` = 18；`grep -n 'push-failures\|/close' alert-center/README.md notification-center/README.md` → 0 命中（exit 1）。
- 结论等级：本轮全部为 `static`（逐文件 Read 定位）；测试为 `executed 受限`（环境阻断，见上）。本轮无 P0/P1，不启用反驳代理。

### 2.3 非目标清单（候选落入即撤回）

1. ADR-065「非目标」：不做 TTL / 自动 resolved / 抑制 / 分组 / 多通道；不内置调度器；不做告警列表与来源设置前端页面 → 不记 finding。
2. ADR-062「非目标」：不做 route 树、规则集复用、多通道、历史回填；规则表条件 JSON 读取宽容解析 → 不记 finding。
3. ADR-101「更难 / 后续工作」：源级设置共享（单关注点静音由投递规则承担）、通知总开关粒度粗、无明细存储 → 不记 finding。
4. R39-02 用户裁决（2026-11-14）：信任默认 MEMBER，全局控制面不拆组 → 平台广播 / 设置面开放类候选直接撤回。
5. ADR-047 取消项目成员制：当前宿主 `visibleScopeIds` / `visibleProjectIds` 恒返回全部项目 → 写/读 scope 校验类候选按不可达处理。
6. R61-01 已撤回并留有前瞻注记（`close` 若恢复成员制需补 `assertScopeWritable`）→ 不重复立项。
7. newbie-modules backlog 2026-12-25 已登记的「>650 行声明式 DTO 按需再评估」→ 不记 finding。

### 2.4 需求出处表

| ID | 需求出处 |
| --- | --- |
| R116-01 | 两份模块 README 的「Endpoints」清单作为模块 HTTP 契约的自述文档；controller 实际路由声明（alert-center 7 条 / notification-center 18 条）；先例 R29-06、R50-05（文档缺口定 P2/P3） |
| R116-02 | `RaiseAlertDto.labels?: Record<string, string>`（alert-center.dto.ts:39-42）与 `AlertDto.labels!: Record<string, string>`（:116-117）声明的值类型；`validateRoutingLabels` 要求非空字符串（notification-center.constants.ts:238-247）；ADR-101 D3 的 labels → routingLabels 契约；先例 R39-05（DTO 类型/长度未在入口校验导致下游 500） |
| R116-03 | ADR-062:135「最后一条规则不允许删除，因此"空表"只存在于首次 seed 之前」；`remove()` 自述注释（notification-delivery-rule.service.ts:187-192）；先例 R39-10 / R41-01（先查后写并发兜底） |

## 3. 结论摘要与维度评分

**候选 11 条 → 撤回 8 条（无需求出处 2、已声明不做 1、加固建议 5）/ 定级 3 条（P0 0、P1 0、P2 3）**。

| 维度 | 评分 | 说明 |
| --- | --- | --- |
| 安全 | 良好 | 写入口顺序正确（severity → project 可见性 → link scheme → routingLabels 校验均早于 setting 读取）；`close`/读列表的 scope 缺口在现行宿主下不可达（R61-01 已撤回）；无凭据、无用户可控外发 |
| 架构 | 良好 | ADR-065 的域边界（告警→端口→通知）无反向依赖；`notification-center` 2026-12-25 拆分（settings / records / failures / runtime / push types）逐段对读无行为漂移 |
| 契约 | 中 | ADR-101 的 `routingLabels` 全链路（DTO/条件/落库/模拟器/评测）已对齐；扣分项：`labels` 值类型在入口未强校验（R116-02）、两份 README 端点清单滞后（R116-01） |
| 测试 | 良好（本轮未能执行） | 两模块 4 个测试文件覆盖 raise/resolve/reopen/暂停/禁用/提醒认领与回滚/并发首报/读写可见性/规则增删改排/审计事件/模拟器；缺口：`updateSource` 多数分支、`close` 审计断言、并发规则删除；本轮因 esbuild 平台不符无法跑出 executed 结果 |
| 门禁 | 良好 | 装配 `diff -rq` 零差异、模块 tsc 无报错；`format:check` 未在评审中执行（reviewer-only） |
| 治理 | 中 | 台账仍有 12 条 registry 侧 open P2（carry-over 见 §11）；R116-01/03 为长期未收口的同一主题 |

## 4. P0

无。

## 5. P1

无。

## 6. P2

| ID | 仓 | 标题 | 证据 | 可达性 | 暴露面 | 修复方向 |
| --- | --- | --- | --- | --- | --- | --- |
| R116-01 | newbie-modules | 两份模块 README 的 `Endpoints` 清单漏列已上线端点 | alert-center：controller 7 条路由含 `POST /alerts/:id/close`（alert-center.controller.ts:74-80），README:40-44 只列 6 条且 grep `/close` 0 命中；notification-center：controller 18 条含 `GET /notification-center/push-failures`（notification-center.controller.ts:255-261），README:27-34 列 17 条且 grep `push-failures` 0 命中 | 文档读者 / 接入方按 README 发现端点 | docs | 补两行端点，并在 alert-center README 标明 `close` 当前是否受 `AlertScopeVisibilityPort` 约束（与 R61-01 前瞻注记一致） |
| R116-02 | newbie-modules + nightwatch-backend | `POST /alerts` 的 `labels` 只做 `@IsObject()`，非字符串值会穿透宿主适配器，到通知域才抛 400 并被 `deliver()` 吞掉 → 该告警通知整条静默丢失 | `RaiseAlertDto.labels` 仅 `@IsObject()`（alert-center.dto.ts:39-42），service 直接 cast（alert-center.service.ts:170-171、232）；宿主 `extractRoutingLabels` 对值只判 `value.length`（alert-notification.adapter.ts:50-57），number/对象 `.length` 为 undefined 视为通过，写入 `routingLabels`（:59、:103）；`validateRoutingLabels` 要求非空字符串（notification-center.constants.ts:238-247）→ `notify()` 抛 `BadRequestException`（notification-center.service.ts:229-234）→ 宿主 `ProjectNotificationPushService.notify` 不捕获（project-notification-push.service.ts:38）→ `AlertCenterService.deliver` catch 记 ERROR 返回 false（alert-center.service.ts:585-603），`raise()` 忽略返回值（:193、:221） | 持 `Alert:Create`（当前宿主默认 MEMBER 组持有 `module/alert-center` 全动作，见 R50-02 证据）；仅能影响自己的告警写入 | live | 入口二选一：(a) `RaiseAlertDto.labels` 加「值必须为字符串」校验（返回 400）；(b) 宿主 `extractRoutingLabels` 对非字符串值 `continue` 丢弃。推荐两者都做（纵深），并在 alert-center 补一条非字符串 label 的 400 用例 |
| R116-03 | newbie-modules | 并发删除最后两条投递规则可把规则表删空，空的规则表在运行期不会再 seed，此后所有投递落 `no-rule-matched`（全站不推送） | `remove()` 先 `count()` 判 `<=1` 再 `delete`（notification-delivery-rule.service.ts:193-199），两步间无事务/锁定/DB 约束；两个并发 DELETE 各自读到 count=2 后各删一行 → 0 行；`onApplicationBootstrap` 只在启动且 count=0 时 seed（:78-99） | 持 `NotificationDeliveryRule:Delete` 的操作者（双标签页/并发脚本） | live | 用事务内 `SELECT ... FOR UPDATE` / 条件删除（`deleteMany where id` 后复查 count，为 0 则抛错回滚）或应用层互斥；补一条「并发删除后仍至少保留一条」的单测 |

## 7. 误报与撤回

| 候选 | 撤回类别 | 理由与需求出处 |
| --- | --- | --- |
| `POST /alerts/:id/close` 缺 `assertScopeWritable` | 已声明不做（前提不成立） | R61-01 已撤回：ADR-047 取消项目成员制，宿主 `PrismaProjectVisibilityAdapter.visibleScopeIds` 恒返回全部项目，校验为 no-op；前瞻注记已留，不重复立项 |
| `GET /alerts`、`GET /alerts/:id` 无项目范围过滤 | 无需求出处 | ADR-065 只把 `AlertScopeVisibilityPort` 定为写端口；现行宿主无项目级读隔离（`visibleScopeIds = 全部项目`），找不到被违反的条文 |
| `closeRow` 的 `void auditLog?.record(...)` 未 await | 加固建议 | 与 `notification-delivery-rule.service.ts:136`、`notification-center-settings.ts:52`、`notification-setting.service.ts:107` 同一 fail-open 写法；ADR-065 / README 未要求审计落库失败必须阻断或同步落定 |
| `raise()` / `resolve()` 首条与恢复外发失败后不重试（`deliver` 返回值被忽略） | 加固建议 | ADR-065 §3 只定义状态迁移与外发有无，未定义重试语义；提醒路径的重试（R47-02）已实现；标记为加固建议（H1） |
| reopen 不清空 `Alert.lastNotificationAt` | 加固建议 | ADR-065 §3 的重开行只列 `state/resolvedAt/occurrences/firstSeenAt/nextNotificationAt`，未要求清空；仅影响 DTO 展示（H2） |
| `validateDeliveryCondition` 不校验 `routingLabels` 键语法/保留键/条数上限 | 加固建议 | ADR-101 的「非法返回 400」条文只约束 `NotifyInput.routingLabels`；规则条件侧按值字符串校验即可，且条件键不匹配时规则只是不命中（H3） |
| ADR-065 §2 Prisma 片段写 `@default(60)`，实际 schema 与常量是 `1440` | 无需求出处 | §2 片段是设计示意，行为由 `alert-source-registry.service.test.ts:21-25` 固定为 1440；无条文要求 ADR 片段与实现逐字一致 |
| `buildAlertFingerprint` 以 `:` 连接，scope/alertKey 含冒号时理论上可跨 scope 拼出同一指纹 | 加固建议 | ADR-065 §2 明确 `scopeId + source + alertKey` 连接体；现行宿主 scopeId 为 UUID、ADR-101 关注点 key 不允许冒号，实际不可达（H4） |

加固建议 H1–H4 见 §10，不入台账。撤回率：11 候选 → 8 撤回（无需求出处 2 / 已声明不做 1 / 加固建议 5）/ 3 定级。

## 8. 已核验通过的不变量

1. `raise()` 入口先 `sources.require()`（未注册抛 400）再校验 severity 词表（alert-center.service.ts:143-146）；`resolve()` 同样先校验来源（:246）。
2. 首报并发仲裁：`Alert.fingerprint @unique`（prisma/schema.prisma:17）；`raise()` 捕获 P2002 后重读 winner 行继续推进（:178-190），有单测「two concurrent first raises settle on the winner row」。
3. 提醒幂等：`dispatchDueReminders` 先条件 `updateMany` 认领再调用端口（:365-375），认领失败直接跳过；适配器抛错时按 `reminderCount` 守卫回滚（:392-399），有单测。
4. 暂停/禁用只停外发不停记录：`deliver` 在 `enabled === false` 与 `isNotificationPaused` 两条短路（:575-580），`dispatchDueReminders` 在取页前用 `notIn` 排除被抑制来源（:336-345），有「不饿死其他来源」单测。
5. 状态机幂等：`resolve` 对已 resolved 行不改数据、`close`/`closeByKey` 幂等且不发恢复通知（:253-265、:304-311），有单测。
6. `notify()` 校验顺序：未注册 key 404 → severity → project 可见性 → link scheme → routingLabels → 读 setting（notification-center.service.ts:204-239）；`notification-center.service.test.ts:33-98` 断言前几类失败时 `settingQueried === false`。
7. 投递规则：`evaluate` 仅取 enabled、按 priority 升序首命中、无命中回落 suppress（notification-delivery-rule.service.ts:248-260）；`matchesDeliveryCondition` 缺省字段不参与、空集合永不命中（notification-center.constants.ts:125-160），有单测。
8. 读侧可见性一致：`list` / `unreadCount` / `markRead` / `markAllRead` / `getDeliveryAttempt` 都带 `createdAt >= user.createdAt` 与 project 可见性（notification-record-query.ts:31-180），缺失用户按 `new Date()` fail-closed（:177-180）。
9. 审计覆盖：中心开关、per-key 开关、规则增改删排各写一条事件且不带条件载荷（notification-center-settings.ts:52-59、notification-setting.service.ts:107-117、notification-delivery-rule.service.ts:136-143/173-183/200-207/235-240），有单测。
10. 2026-12-25 拆分行为等价：`git show 87a150e7` 对读，`resolveRuntime` → `resolveRuntimeReason`、`readCenterSetting` / `markAllRead` / `recordFailure` 等调用点参数一致，无丢失分支。
11. ADR-101 routing 链路：`NotifyInput.routingLabels` 入口校验（keys/values/条数/保留键）、条件精确匹配、`NotificationRecord.routingLabels` 落库、模拟器手动与回放两模式、`tags` 旧键被拒——全部有单测（notification-center.service.test.ts:86-112、382-435、581-624）。

## 9. 覆盖率清单

| 审了 | 没审（明确排除） |
| --- | --- |
| alert-center 全部 13 文件、notification-center 全部 16 文件（源码 + 测试 + schema + manifest + README） | 迁移 SQL 执行与运行期数据库行为 |
| 宿主 `AlertNotificationAdapter`、`PrismaProjectVisibilityAdapter`、`ProjectNotificationPushService`（仅消费点） | 宿主 `src/application` 其余告警生产者（url-check/heartbeat/backend-monitor 等）实现 |
| 历史台账 round39/41/47/50/53/54 与本轮相关条目的代码定位 | nightwatch-frontend 告警/通知 UI 与 i18n |
| ADR-062/063/065/084/101 条文对照 | fewbie-modules `notification-center`（另一注册表） |
| 装配一致性与 typescript 模块范围检查 | prettier / eslint（评审中未执行） |

## 10. 修复优先级（只列 finding）

1. R116-02（入口类型校验，live 行为缺口，改动小）
2. R116-03（并发删除规则的不变量，改动小）
3. R116-01（文档补齐）

### 加固建议（不入台账）

- H1：`raise()` / `resolve()` 的外发失败可记录待重试状态或回写一次重试窗口（当前仅日志）。
- H2：reopen 时清空 `lastNotificationAt`，避免 DTO 展示跨生命周期脏时间。
- H3：`validateDeliveryCondition` 对条件里的 `routingLabels` 复用 `validateRoutingLabels` 的键/值/条数约束，阻止永不命中的规则落库。
- H4：`buildAlertFingerprint` 用不可出现在合法 key 中的分隔符，或对任意字段转义，消除理论拼接碰撞。
- H5：`close` 审计断言补测；`updateSource` 的 repeatMinutes / pausedUntil / 非法值分支补测；并发规则删除补测（随 R116-03）。

## 11. 台账指针

- 新增：R116-01、R116-02、R116-03（`open`），已追加到 `newbie-modules/.trae/documents/findings.md` 的 round116 段。
- carry-over（registry 侧仍 open 的 P2，本轮未改变其状态）：R50-01（definitions 与 producer alertKey 无绑定）、R50-02（pinned repeatMinutes 可被请求值覆盖）、R53-01（`updateSource` 现仅覆盖 disabled/delete 一条分支，其余分支仍无测）、R53-02、R53-03、R53-04、R53-05、R53-06、R54-01、R54-02、R54-03、R54-04、R54-06。
- 上轮复审：本轮 scope 内无上轮 open 的 P0/P1，不适用不变量重验。
