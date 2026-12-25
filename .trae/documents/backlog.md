# Backlog

Unfinished engineering tasks. Completed items are deleted (git history is the archive).

来源标记：`[安全评审 round2 2026-10-30]` 指 devbie 仓 `.trae/documents/reviews/expert-review-2026-10-30-round2.md`（已入库）。

## 当前状态（2026-12-22 关闭式审计）

- **已关闭**：L3 落点与来源校验（ADR-085 已落地）、告警域拆分（ADR-065 已实施，`alert-center` 独立成模块）、severity 契约（`defaultSeverity` 已删除、`notify()` 必传 severity）。
- **等条件**：message-tracker 重构、feature 模块 AWS 资源标准（两者都需先拍板出 ADR）、微信服务端校验（等消费端）。
- **P3 文档/读模型**：ADR-091 授权前提补段、Copilot 读模型与卡片恢复、三条 web-monitor 测试缺口。

## 待办补充（2026-12-20，penetration-testing L3 输入与来源校验）

- [x] **L3 的可验证落点与 finding 来源校验** — **done（2026-12-22 审计）**：ADR-085 已落地——门控校验 finding 的 `standardKey`/`criterionKey → attackClass` 固定映射（`L3_ATTACK_CLASS_MISMATCH`）、快照冻结 `findingLocation`（含 URL/参数，缺则 `L3_FINDING_NOT_VERIFIABLE`）、引擎 finding 带 `verificationTarget`、规则集 v1 → v2 新增 `unrestricted-upload`；宿主侧已重装并运行（L3 运行期取证另记在 nightwatch-backend backlog）。

## P0（未修复）

（暂无）

## 保持现状（不承诺可用）

- [ ] `[R3-19]` workflow / stock-mgmt 空壳模块：`packages/modules/workflow/workflow.module.ts` 与 `packages/modules/stock-mgmt/stock-mgmt.module.ts` 仅为 `@Module({})`，无 controller/service。2026-11-02 用户拍板保持现状，不装配、不补实现、不移出 registry；两个模块均未列入宿主 `modules.json`，属 artifact。若后续启用需走"补实现"路径并作为新里程碑。

## 暂不做（条件触发后再启动）

- [ ] `[2026-11-05 设计讨论，未拍板]` **message-tracker 重构方向（挂起，待后续讨论拍板）**：现状为 NestJS 模块 + 完整 SST serverless app 混装（`packages/modules/message-tracker/sst/`，Lambda 裸 SQL 直写宿主库、独立 DB_* 配置，registry 根与 `sst/` 各一份 package-lock + 99 条告警均出于此），装配后不可用。已讨论的候选方向：A. worker 折进 backend 进程（发送复用 aws-ses/aws-sms，异步复用 queue 模块，SES/SMS → SNS HTTPS 验签回调写 Prisma；删除 sst/、infrastructure/cloudformation、MESSAGE_TRACKER_SQS_*）；B. 保留 Lambda 但升级为独立 service 产物 + 强制回调宿主 API 写库。关键判据：消息量是否需要独立于 API 扩缩容。附：manifest 当前 `layer: "capability"`，按 2026-11-05 用户定位应为 `feature`，落地时一并订正。配套框架契约见 devbie backlog 同日期条目。
- [ ] `[R19-08 观察项 2026-11-06]` **js-error-first-seen 每指纹一个 Redis key**：key 形态 `web-monitor:alert-state:<appKey>:js-error-first-seen:<fingerprint>`，指纹基数随错误种类增长，TTL 2h 自然过期。当前规模无风险；高基数应用下的 key 数量与内存占用应在后续"阈值配置化"ADR 中一并审视（届时可评估指纹分桶/采样）。
- [x] `[2026-11-14 ADR-065 已采纳，待实施]` **告警域独立成模块并迁出通知 schema** — **done（2026-12-22 审计）**：`packages/modules/alert-center` 已独立成模块（controller / service / dto / constants 与测试齐备）；`notification-center` 内已无 `NotificationAlert` / `NotificationSilence`，投递规则按 ADR-065 §6 以 `state`（`firing` / `resolved`）判定，`notify()` 每次投递写审计 attempt。
- [x] `[2026-11-14 severity 契约，待实施]` **移除 per-key 默认严重度兜底** — **done（2026-12-22 审计）**：registry 内已无 `defaultSeverity`；`notify()` 对缺失或未知 severity 直接 `BadRequestException`（「A missing or unknown value is a caller defect; falling back to a default would let the notification domain define severity again」），词表固定 `critical|high|medium|low|info`。
- [ ] `[2026-11-05 设计讨论，未拍板]` **feature 模块 AWS 资源统一标准（挂起，待后续讨论拍板）**：拟在 manifest 增加 `infrastructure` 字段（CFN 模板路径、参数、outputs、账号级 prerequisites 只检查不创建），模板随模块同仓存放；已拍板的边界：不为此单开新仓库，Lambda/ECS 等外部运行时不进模块（另立 service 产物）。runner 与部署链契约见 devbie backlog 同日期条目。落地前先出 ADR（本仓写 manifest 契约）。

- [ ] `[安全评审 round2 #6]` **（暂不做，待有微信消费端再启动）** account 微信登录无服务端校验：`packages/modules/account/auth/wechat/auth.service.ts` L17-38，`phone`/`openId` 取自请求体，无 code2session/getPhoneNumber 服务端校验；且漏 `UserStatus.INACTIVE` 检查。修复方案（恢复时按此执行）：改收 `code` 服务端换 openId、服务端解密手机号，补 INACTIVE 拒绝。决策：2026-10-31 用户明确在出现首个微信消费端之前不做；风险留痕——若届时已有调用方接入而未修复，属高危未修复项。

## 装配配置字面量（2026-11-06 清理：条目过时，修复已在现仓）

> 2026-11-06 取证：registry 所有 manifest 的 `requires.config` 值全为纯 `process.env.XXX` 字符串（零 fallback 表达式）；CLI `assemble/modules.ts#L77-86 assertUnwrappableExpressions` reject 含引号内 fallback 的表达式（如 `process.env.X || 'fallback'`）；渲染产物 `modules.config.ts` 中 46 处 process.env 无一处被引号包裹——全是真实 TS 表达式（2026-11-09 实测 46）。backlog 原条目描述"10 个 manifest 共 14 处 `|| '默认值'`"是 ADR-033 落地前的历史残留，现已闭环。

## 技术债（已在 ADR 登记，未落地）

（暂无）

## security-evaluation 评审 round4 未修项（2026-10-31）

报告：`.trae/documents/reviews/expert-review-2026-10-31-round4.md`；台账：同目录 `findings.md`。

（R4-04 + R4-09 已修复：NegativeCache → VerdictCache（加 verdict 枚举），record 加 verdict/matchedEntity 字段；filterUncached 加 verdict="not-relevant" + TTL 过滤（默认 7 天，NEGATIVE_CACHE_TTL_DAYS env 可覆盖）；evidence provider fetchedAt asc → desc；硬命中也写缓存（audit-only，不进 filterUncached）。commit 16930cf。）

## 安全评审 round3 P2（二次取证后 open，2026-11-02 入账）

> 来源：devbie `.trae/documents/reviews/expert-review-2026-10-31-round3.md` §P2 + §R3-G1。9 条误报与 1 条出界已剔除（见同文件 §误报剔除与本次复核记录）。

（Wave 5 最后一条 P2-08 已修复：event-emitter `record()` 前加 lazy `deleteMany({ emittedAt: < now - N days })`，默认 30 天，`EVENT_EMISSION_RETENTION_DAYS` env 可覆盖；无 @nestjs/schedule 依赖、无 migration。）




## 安全评审 round27 P3（2026-11-08，registry）

> 来源：devbie `.trae/documents/reviews/expert-review-2026-11-08-round27.md`（R25 修复批次复核）。
> R27-02 已于 `4817d10` 修复：`permission-group.dto.test.ts` 用前端同一张向量表断言 Create/Update DTO，装配进 backend 后 5/5 通过。

## security-evaluation credentialRef 评审（2026-11-08 入账）

> 来源：本会话对 credentialRef 交付（registry `c87ad2c` / backend `842e62e` / frontend `a08edde`）的评审；5 条问题经 2 个独立探针确认。问题 1、2 属宿主层，见 nightwatch-backend backlog 同日条目。

- [x] `[SE-CRED-03]` **unevaluable 桶不覆盖悬空引用（minor，建议只补文档）**：`packages/modules/security-evaluation/reporting/security-evaluation-report.service.ts` L100-105 仅判 `!subject.credentialRef`；模块对引用不透明、无法解析绑定是否存在。结论：不改代码——provider 只枚举 live binding，悬空引用属退役 subject 的瞬态，run 时会以 subject 级失败暴露。若要固化，在 ADR-039 或 report 注释写明"悬空引用 = run-time skipped，不是 unevaluable"。**fixed（2026-11-09，`b48d9bf`）**：报告注释已写明 dangling ref 与 unevaluable 的分工。


## web-monitor 疑似源码缺陷（2026-11-09 入账，同日裁决关闭）

> 来源：web-monitor 全功能行为测试补写（registry `54fb7d5` / backend `11442d6`，278 例全绿）。裁决：用户批准 spec `.trae/documents/web-monitor-defect-adjudication-spec.md`（执行清单 `web-monitor-defect-adjudication-tasks.md`）。D1-D5、D7-D9 取选项 A 修复（registry `fc330c6` / backend `34ddf32`）：消费仓 build 通过、279 例全绿、两侧 `diff -rq` 为空。

- [x] **`[D6 已清理 2026-11-09]`** 死 cfg：`analysis`/`error`/`page`/`resource`/`jobs`/`report-task`/`ajax`/`pvuvip-task` 共 9 个 service + `pvuvip.controller` 构造中 `this.cfg` 未使用（limit 走 `WEB_MONITOR_CONFIG`）。裁决 C 撤回（非缺陷但属 DI 样板噪音），构造参数 + `private cfg` 字段 + ConfigService import 一并删除；宿主装配产物与 9 个对应 .test.ts mock 同步更新；registry 与宿主 diff 为空。提交：registry `d914dbd` + host `bae7014` + controller 补漏 registry TBD / host TBD。


## web-monitor 测试覆盖已知缺口（2026-11-09 入账）

- [ ] `models/mongo/web-monitor-models.service.ts`（集合命名契约）无法单测：tsx 运行时不发 emitDecoratorMetadata，Mongoose schema 模块在测试中无法加载（`@Prop` 抛 CannotDetermineTypeError）；`import "reflect-metadata"` 与 `--tsconfig` 均无效，`mock.module` 需实验 flag 不能进 `npm test`。若未来切换测试运行时（如 ts-node/vitest 编译模式），可补回该文件测试。
- [ ] `services/web-token.resolver.ts` throttle 间隔到期后再次触达的方向未覆盖：`InstallationTouchThrottle` 实例私有且时钟取 `Date.now()`，不改源码注入时钟则不可达。
- [ ] `report.controller` consume 关闭分支（`is_web_consume_task_run`）不可测：`web-monitor-config.ts` 为代码常量不可注入。

## round30 评审入账（2026-11-09，workspace scope）

> 来源：devbie `.trae/documents/reviews/expert-review-2026-11-09-round30.md`；台账见 devbie `findings.md` round30 节与同目录 `findings.md` 引用行。

- [x] `[R30-02 已关闭 2026-11-09]` ClickHouseModel 原始插值面收敛 — **取证后判定无需动作**：find() 与 delete() 均提供 `queryParams` 占位符绑定（`{name:Type}` 语法），types.ts 已文档约束，当前所有 caller 均走安全路径；delete() 是框架公共 API（JSDoc + service.ts 文档已承诺），nightwatch-backend 零调用只是宿主暂态，其他宿主或未来 retention/cleanup 功能可能用到。标识符白名单 API 为过度设计（`select: "count() as total"`、`toStartOfHour()` 表达式非简单列名，无法白名单）。

## round31 backlog 核对入账（2026-11-09，plan scope）

> 来源：devbie `.trae/documents/reviews/expert-review-2026-11-09-round31.md`（scope = 6 份 backlog 的声明清单）。

- [x] `[R31-13]` **本文件 `:17`「registry 唯一 package-lock」计数不实（P3）**：实测 2 个（仓根 + `packages/modules/message-tracker/sst/`，`find -name package-lock.json -not -path '*/node_modules/*'`）。**fixed（2026-11-09）**：`message-tracker` 条目改为「根与 sst 各一」（round32 复核订正错名）。
- [x] `[R31-17]` **本文件 `:25`「`modules.config.ts` 49 处 process.env」计数不实（P3）**：**fixed（2026-11-09）**：实测 46（`grep -c 'process.env' nightwatch-backend/src/modules/modules.config.ts`），行内已改为 46；「无 fallback」部分成立。
- [x] `[R31-20 备注]` `:41` event-emitter「默认 30 天」表述偏松：代码为 `getOrThrow`（未配置抛错），30 仅 `.env` 与 manifest `example`，非代码默认。
- [ ] `[R113-21]` **（P3，docs）ADR-091 缺授权前提**：补一段「MEMBER 按 ADR-043 拥有除 IAM 外全部平台权限，聊天组织注册与绑定写入都在其范围内」，避免后续评审把该设计重复误判为提权（本轮 R113-01 已据此撤回）。
- [ ] `[R113-19 / R113-20]` **（P3）Copilot 读模型与卡片恢复**：`lark-bindings` 读模型仍按 platform 合并各组织（技能入参无 accountId）；处理中卡片无重启恢复、run 冲突静默无反馈。详见 `.trae/documents/findings.md`。

> 2026-12-21：`R114-16` / `R114-06` / `R114-15` 收口（registry `582e7bd4`、宿主 `498f1bd3`）——前两条 fixed（ADR-089 / ADR-090），`R114-15` 复核后 withdrawn，条目从 backlog 移除。

> 2026-12-19：`R113-02` / `R113-03` / `R113-06` / `R113-18` 及 `findings.md` 中 `R113-04…R113-17` 均已 fixed，条目从 backlog 移除（registry `071ed09`、`3c7df44`，宿主 `a9813999`）。

## registry 超大文件拆分候选（2026-12-25 测量，不单独立项）

registry 无 max-lines 门禁，下列文件均无功能缺陷；仅在触及对应模块时顺手评估拆分，不为行数单开改动。

- [ ] **行为型拆分候选**（按行数）：`lark/lark.client.ts`（861）、`notification-center/notification-center.service.ts`（849）、`aws-identity/aws-cross-account-bindings.service.ts`（772）、`task-management/task.service.ts`（762）。按职责边界拆（如 lark 的认证 / 发消息 / 群管理，notification-center 的模板解析 / 投递 / 记录查询），保持公开导出不变，并同步 manifest `files`；拆前确认宿主无直接深层导入。其余 >650 行文件（`aws-secrets-manager.service.ts` 706、`developer-evaluation.dto.ts` 701、`security-evaluation-asset.service.ts` 684、`aws-s3-file.service.ts` 678、`security-evaluation.dto.ts` 668）按需再评估。
- [ ] **不建议拆**：`security-evaluation/judgment/aws-config/security-evaluation-aws-config.rulebook.ts`（1085）是声明式规则表，按规则条目拆反而割裂数据。模块总量参考：security-evaluation 10410、account 8171、frontend-monitor 6170、penetration-testing 4464（排除 `message-tracker/sst/**` vendored 代码）。
