# Expert Review — chat 通道多组织化（Lark / Slack）

日期：2026-12-19（Asia/Shanghai）
轮次：round113
scope：`modules: [lark, slack]` + 宿主应用层 chat 通道（`nightwatch-backend/src/application/chat-binding/**`、`copilot/transports/lark/**`、`copilot/skills/datasource/lark-bindings.datasource.ts`）
评审对象：ADR-091（chat 组织账号）落地后的三仓改动

## 1. 锚点

| 仓 | branch | HEAD | 工作树 | 备注 |
| --- | --- | --- | --- | --- |
| newbie-modules（真源） | dev | `5a8dc50` | 0 dirty | 评审主仓，报告与台账落此处 |
| nightwatch-backend（宿主） | dev | `4b5e54a3`（feat `98c510a7`） | 0 dirty | 装配面 `src/modules/{lark,slack}` 与真源 `diff -rq` 为空 |
| nightwatch-frontend | dev | `4815efef` | — | **排除**（本评审不覆盖前端页面） |

评审时间：2026-12-19 16:40–18:10（Asia/Shanghai）。评审期间无并行会话改动被审域，结论非 provisional。

装配一致性取证：

```
$ diff -rq nightwatch-backend/src/modules/lark  newbie-modules/packages/modules/lark   → 无输出
$ diff -rq nightwatch-backend/src/modules/slack newbie-modules/packages/modules/slack  → 无输出
```

## 2. 范围与方法

- 真源 16 文件全读（lark 11 / slack 5），宿主 domain 17 + copilot 通道 5 文件全读，另读 schema、迁移、permission seed、ADR-091、SDK 实现（`@larksuiteoapi/node-sdk/lib/index.js`）。
- 三路并行（registry 域 / 宿主 chat-binding 域 / copilot 通道域），每路模式扫描 + 逻辑评审；随后对两条 P1 候选做独立反驳轮（无共享上下文的代理，只给结论 + `file:line`）。
- 可执行取证：后端 `tsc` / `npm run build` / `npm run lint` / `npm test`（1563 pass）/ `npm run verify:permissions`（349 路由覆盖）/ `prisma migrate diff --exit-code`（无漂移）；SDK 行为用 `node -e` 实测 `WSClient.start()` 21ms 即 resolve。
- 计数均附命令，见 §9。
- 本会话**未修改任何代码**；修复另起会话。

## 3. 结论摘要

**无 P0/P1，可合并。** 两仓门禁全绿；20 条台账里 1 条（`R113-01`，组织注册权）已被用户裁决**撤回**：按 ADR-043，MEMBER 拥有除 IAM 外的全部平台权限，「谁能注册聊天组织」本就不构成提权，也不存在跨组织越权（同一主体本就能读取被投递的全部数据）。余 17 条 P2 与 2 条 P3，其中 3 条是本次改动自己引入的模块生命周期缺陷：长连接注册表自毁、加密回调被追加要求 verification token、`chat_type` 未知时 @ 门禁失效。

维度评分（满分 5）：

| 维度 | 分 | 说明 |
| --- | --- | --- |
| 安全 | 4 | 凭证加密、不落日志、fail-closed 达标；组织注册权符合 ADR-043 的 MEMBER 全权模型（原判 P1 已撤回） |
| 架构 | 3.5 | 平台/账号拆分与「凭证 → 客户端」边界清晰；模块生命周期（WS）实现与注释契约不符 |
| 契约 | 3 | ADR-091 与代码基本一致；模块 README 有 3 处行为漂移 |
| 测试 | 2 | chat 通道域 27 文件 0 单测，全靠人工 + 端到端冒烟 |
| 门禁 | 4.5 | build/lint/test/权限校验/迁移漂移全绿 |
| 治理 | 3 | ADR-091 未写明「MEMBER 全权 ⇒ 组织可注册」这一授权前提，直接导致本轮把设计误判为提权（记 `R113-21`） |

## 4. P0

无。唯一跨组织外泄链路因未合并 main 而不满足「live/artifact」暴露面（见 R113-01 的反驳轮结论）。

## 5. P1

无。

原 `R113-01`（「MEMBER 可注册自控组织并把任意项目通知改道」）**已撤回**：用户裁决「MEMBER 就是有平台中的所有权限」。对照 ADR-043 的双内置角色模型（`prisma/seeds/roles.ts:10` —— MEMBER 绑定除 All/IAM 外的全部 builtin 组），组织注册与绑定写入都落在 MEMBER 的授权范围内，不构成提权；所谓「外泄」也不成立，因为同一主体本就能读取被投递的全部项目数据，把通知发到哪个组织只是投递位置的选择。台账该行保留并标 `withdrawn`（禁止静默删除）。

评审误判的根因是 ADR-091 未写明这条授权前提，据此记 `R113-21`（P3，docs）。

## 6. P2（按主题）

### 6.1 模块生命周期（registry，本次新引入）

| ID | 仓 | 问题 | 证据 |
| --- | --- | --- | --- |
| R113-02 | newbie-modules | `LarkWebSocketService` 的 socket 台账自毁：SDK `start()` 调 `reConnect(true)` 未 await 即返回，`.then` 立刻把 appId 从 `sockets` 删除 → 每次 `configure()`（宿主每次账号增改删 + 启动）为同一 app 再开一条连接、旧连接永不关闭、`onModuleDestroy` 关 0 条、被移除 app 的连接不回收；卡片回调无消重，重复投递会重复处理（消息侧被 `requestId` 吸收） | `packages/modules/lark/lark-websocket.service.ts:77-79`（错误信念注释）、`:138-141`（自删）、`:34-44`（空转关闭）；SDK `@larksuiteoapi/node-sdk/lib/index.js:103065` |
| R113-03 | newbie-modules | 加密回调解密成功后仍强制要求 `verificationToken`，只填 Encrypt Key 的配置会让该 app 全部回调 503（Lark 无限重投）；与 README/`lark-types.ts` 声明的「两字段各自独立控制一种能力」矛盾 | `packages/modules/lark/lark.client.ts:186-213`；`README.md:42-43` |
| R113-04 | newbie-modules | 多 app 共用 verification token 时按插入顺序静默取首个匹配 → 无 app_id 的明文卡片回调可能归属错 app，宿主按错账号处理点击 | `packages/modules/lark/lark.service.ts:139-144`（README 把「token 必须互不相同」写成前提，代码不检测歧义） |
| R113-14 | newbie-modules | 处理失败被吞 + dedupe 前置：handler 抛错仍返回 2xx，且 event_id 已写入去重表 → 消息永久丢失；WS 路径完全无去重（与注释「同源」不符） | `lark.client.ts:250-282`；`lark-websocket.service.ts:13-14` |
| R113-13 | newbie-modules | v2 卡片回调（`header.event_type=card.action.trigger`）在 webhook 路径被静默丢弃（只认根级 `action`） | `lark.client.ts:226-248` |
| R113-16 | newbie-modules | 缺 `botOpenId` 时把任意 @ 都当 bot @，群聊 @ 门禁失效；docstring 承诺的告警不存在 | `lark-message-parser.ts:13-15,26` |
| R113-15 | newbie-modules | 文档漂移：Slack README 称限流「返回给调用方而不抛出」，实现一律 throw；Lark README 关于长连接 reconcile 与「只用 webhook 的宿主不开连接」不成立 | `packages/modules/slack/README.md:41-43`；`packages/modules/lark/README.md:34-36,58-59` |
| R113-17 | newbie-modules | `/lark/send-text`、`/lark/history` 只校验平台级 `LarkMessage` 原子，`appId` 来自请求体 → 持该权限者可借任意已注册 app 发消息，多 app 化只做了「按 app 寻址」没做「按账号授权」 | `packages/modules/lark/lark.controller.ts:25-33`（装配副本同路径） |

### 6.2 宿主 chat-binding 域

| ID | 问题 | 证据 |
| --- | --- | --- |
| R113-06 | 通知绑定 upsert 的幂等承诺不成立：无唯一约束（索引不含 `targetId`），P2002 分支是死代码；并发双击会留下两条永久重复行，此后每次推送投递两次 | `notification-chat-binding.service.ts:105-131`；`prisma/schema.prisma:289`；`migration.sql:41` |
| R113-07 | `reload()` 读快照整体替换内存镜像 → 并发管理写丢更新（新建账号从镜像消失，回调被丢弃直到下次写）；启动期 reload 失败后镜像永久为空，注释声称的「惰性重读」未实现 | `account/chat-platform-account.service.ts:91-98,79-87,112-123` |
| R113-08 | 解密失败把 crypto/JSON 原始错误文本拼进 503（`JSON.parse` 失败会回显明文片段前缀）；缺密钥异常被二次包装成「解密失败」，掩盖真实原因 | `account/chat-account-credential.ts:44-52,81-87` |
| R113-09 | 推送结果 `recipientKey` 缺 `accountId` → 组织 A 的投递成功会把组织 B 同 id 的失败标记为已解决，运维误判健康 | `push/chat-push.service.ts:41`；`notification-center.service.ts:756-760` |
| R113-10 | `chat-recipients/users` 无账号可见集合限制：持 `ChatDirectory:List`（MEMBER 即有）可枚举所有已连接组织的员工姓名与邮箱 | `chat-binding.controller.ts:131-149`；`directory/lark-chat-directory.ts:30-41` |

### 6.3 copilot 通道域

| ID | 问题 | 证据 |
| --- | --- | --- |
| R113-05 | @ 门禁写死 `chatType === "group"`：`chat_type` 缺失或为第三值时群消息不过门禁，且 transport 把非 p2p 全按群查绑定 → 群内任意成员不 @ 也能触发模型运行（反驳轮未推翻可达性，但缺生产回调样本，故 P2） | `src/modules/lark/lark.client.ts:307`；`copilot/transports/lark/lark.transport.ts:108` |
| R113-11 | 身份映射仍按两段切 `lark:` actor 键 → `lark:<appId>:<openId>` 被当作 openId 查 `User.larkOpenId`，多 app 下恒 unmapped；该 datasource 当前未注入技能，属潜伏契约漂移（fail-closed，非越权） | `copilot/skills/datasource/identity.datasource.ts:36-38` |
| R113-12 | 确认卡落库失败后二次点击把「已执行」渲染成「操作未执行」；卡片 store 无 accountId、无 TTL，行永不清理 | `copilot/transports/lark/lark.card-actions.ts:66-76`；`lark.constants.ts:28` |
| R113-20 | 处理中卡片无重启恢复；run 冲突（同一会话并发）静默返回，用户无任何反馈 | `copilot/transports/lark/lark.transport.ts:146-150` |
| R113-19 | Copilot 读模型 `lark-bindings` 只按 `platform: "lark"` 过滤，多组织结果混在一页，技能入参无 accountId（非越权，属读模型合并） | `copilot/skills/datasource/lark-bindings.datasource.ts:128` |

### 6.4 测试

| ID | 问题 | 证据 |
| --- | --- | --- |
| R113-18 | chat 通道域零单测：`src/application/chat-binding` 17 文件 + `copilot/transports/lark` 5 文件下 0 个 `*.test.ts`/`*.spec.ts`；凭证加密、账号派生 platform、目录/推送按账号路由、迁移清空绑定全部无自动化回归 | 见 §9 计数命令 |

## 7. 误报剔除（反驳轮推翻或降级）

- 「MEMBER 注册自控组织 = 提权 / 跨组织外泄」（原 R113-01，P1）——**撤回**：MEMBER 按 ADR-043 拥有除 IAM 外全部平台权限，组织注册与绑定写入都在授权范围内；「外泄」前提是同主体无权读这些数据，而它有权读。反驳轮当时按「最小权限」直觉判 P1，未先读 ADR-043 的角色契约。
- 「WS 泄漏导致 Copilot 重复回复」——被推翻：`lark.transport.ts:103` 以 `lark:<appId>:<messageId>` 作 requestId，replayed/conflict 直接返回，重复投递不产生重复输出。R113-02 的表述据此收窄为「卡片回调会重复处理 + 连接泄漏」。
- 「R113-02 应定 P1」——降为 P2：影响只随管理端账号写入线性增长、重启即清；无跨租户与数据损坏。
- 「R113-01 已是生产 P0」——不成立：`origin/main` 不含 `chat-platform-account.*` 与迁移 20261219090000，生产不可达；改记 P1 并注明合并即升 P0。
- 「`@slack/web-api: "latest"` 属模块边界问题」——撤回：registry 全仓既有惯例（100+ 处），非本次引入。
- 「`LarkWebhookDto` 未声明字段会被 400」——撤回：宿主 `ValidationPipe` 为 `whitelist: true` 无 `forbidNonWhitelisted`，未知字段被剥离而非拒绝。

## 8. 已核验通过的不变量

1. 凭证明文/密文不越过服务边界：所有响应走 `toPublicRow`，DTO 无凭证字段；日志只含 `appId`，异常文本不含密钥。
2. 绑定写入的 `platform` 由账号行派生，调用方不能用「账号 A 的 id + 平台 B」写出不一致行（`chat-binding.controller.ts` 两处 `requireAccount`）。
3. 三条管理路由（账号、通知绑定、Copilot 绑定）逐条挂 `@RequirePermission`，资源原子齐全（`verify:permissions` 349 路由覆盖）。
4. 删除账号不留孤儿绑定：两表 FK `ON DELETE CASCADE`，迁移与 schema 一致。
5. 轮换凭证无需重启生效：`reload()` 清 Slack 客户端缓存，`hasCredentials` 比对 appSecret 而非仅 appId，凭据变更即重建客户端。
6. 入站事件的 app 归属不会跨租户污染：每 app 独立 `LarkClient`（独立 event_id 去重表、独立目录缓存）；明文回调必须过 token 常量时间比较；加密回调只有持对应 key 的 app 能解。
7. Copilot 会话/actor/request 三键均含 appId，两个 app 的同 openId/chatId/messageId 不共享会话；确认门按 `lark:<appId>:<openId>` 校验点击者，按钮 value 只放 confirmationId/decision。
8. 未绑定会话不触发模型运行（`beginRun`/`resolve(model)` 之前返回）。
9. 迁移正确性：`DELETE` 先于 `ADD COLUMN NOT NULL`，FK/索引/唯一键与 schema 逐条一致，`prisma migrate diff --exit-code` 无漂移。

## 9. 覆盖率清单

计数命令（评审时刻执行）：

```
$ find src/application/chat-binding -type f | wc -l                    → 17
$ find src/application/copilot/transports/lark -type f | wc -l         → 5
$ find src/application/chat-binding src/application/copilot/transports/lark \
      \( -name '*.test.ts' -o -name '*.spec.ts' \) | wc -l             → 0
$ find packages/modules/lark -type f | wc -l                           → 11
$ find packages/modules/slack -type f | wc -l                          → 5
$ npm test（backend）                                                   → 1563 pass / 0 fail
$ npm run verify:permissions                                           → 349 路由全覆盖
```

审了：ADL-091 全部落地面（registry 两模块 16 文件、宿主 chat-binding 17 文件、copilot 通道 5 文件、schema 三模型、迁移 SQL、permission seed Chat Bindings 组与 MEMBER 绑定、ADR-091 全文、Lark SDK `start`/`reConnect` 实现）。

没审（明确排除）：nightwatch-frontend 的 `/chat-bindings` 页面与 settings 页（本轮 scope 外）；`src/modules/lark/lark-event.util.ts` 与 `lark-message-parser.ts` 的解密/解析逻辑仅做契约面核对（未逐行推演加密算法）；通知中心 `notification-center.service.ts` 只读 `recipientKey` 消费点；多实例部署下的镜像一致性（ADR-091 假定单实例）；真实 Lark/生产回调样本（R113-03/05 的平台侧行为仍属推断）。

## 10. 修复优先级

1. **R113-02 / R113-14 / R113-03**：模块生命周期与回调语义，一起改：按 client 实例管理 socket、去重下沉到 `dispatchMessage`、解密后视为已认证。这三条是本次改动自己引入的，建议合并 main 前修掉。
2. **R113-06 / R113-07**：数据与镜像一致性（加唯一约束；`reload()` 串行化 + 启动失败后按需重读）。
3. **R113-05 / R113-11 / R113-12**：Copilot 通道的防御与身份契约。
4. **R113-21**：在 ADR-091 补一段「授权前提：MEMBER 拥有除 IAM 外全部权限，组织注册属其范围」，避免后续评审与读者重复误判。
5. 其余 P2 与 R113-18（补测试）按常规节奏。

## 11. 台账指针

- 本轮 findings 已登记：`newbie-modules/.trae/documents/findings.md`（`R113-01` … `R113-20`）。
- 未在 `nightwatch-backend/.trae/documents/findings.md` 重复登记宿主条目，沿用 R112-24 的「跨仓条目单台账」先例。
修订：§3 原写「15 条 P2」，按 §6 台账复算为 17 条 P2 + 2 条 P3（合计 20 条，见 `R113-01`…`R113-20`）；结论与定级不变。

修订（2026-12-19，用户裁决）：`R113-01` 撤回，P1 清零，§3/§5/§7/§10 与维度评分同步更新；新增 `R113-21`（ADR-091 缺授权前提说明）。

修订（2026-12-19，P2 修复）：17 条 P2（`R113-02` … `R113-18`）全部 fixed，台账已更新。

- registry（newbie-modules）：`071ed09` 代码 + `3c7df44` 文档 —— socket 生命周期、去重下沉到 `dispatchMessage`、密文回调视为已认证、token 歧义丢弃、v2 卡片回调分派、非 p2p 一律过 @ 门禁并补缺失告警、两个 README 与实现对齐、outbound 路由的平台级授权口径写明。
- 宿主（nightwatch-backend）：`a9813999` —— 绑定 `dedupeKey` 唯一列（迁移回填并折叠历史重复行）、`reload()` 串行化 + 启动失败退避重试、解密错误脱敏、`recipientKey` 加账号、目录读取审计、actor 键取 open_id 段、确认卡 `accountId` + 保留期 + 落库失败兜底，另补 22 个单测。
- 取证：`npx tsc --noEmit`、`npm run lint`、`npm test`（1585 pass）、`npm run build`、`npm run format:check`、`npm run verify:permissions`（349 路由）、`prisma migrate diff --from-config-datasource --to-schema prisma --exit-code`（无漂移）全绿；`diff -rq` 两模块装配与 registry 一致。
- 口径说明：`R113-17` 未新增「按 app 授权」，因为平台没有这个维度（chat 账号是平台级、ADR-043 下运营角色持全量平台面）；改为把真实契约写清（appId 必须属于已注册 app、历史读取限 bot 已入群），并以文档收敛代替虚假边界。
- `R113-19` / `R113-20` / `R113-21`（P3）本轮未处理。
