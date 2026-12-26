# Findings 台账（newbie-modules）

评审报告：`.trae/documents/reviews/expert-review-2026-10-31-round4.md`（scope=`modules: [security-evaluation]`）。

字段：ID / 仓 / 标题 / severity / 暴露面 / 可达性 / 状态 / 回归指针。

| ID    | 仓                                  | 标题                                                                                                 | 严重度 | 暴露面                              | 可达性                                      | 状态                                                                                                                                                                                                                                                             |
| ----- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- | ------ | ----------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4-01 | newbie-modules                      | `newbie.module.json` 未声明 `llm`，与物理 import 矛盾；`newbie modules lint` 报错                    | P1     | artifact（已发布模块）              | 新宿主装配 security-evaluation 时           | fixed：manifest 补 `llm`；registry CI 新增 `modules lint`（同批补 aws-cloudformation/tencent-cos 的 `security` 声明）                                                                                                                                            |
| R4-02 | newbie-modules + nightwatch-backend | security-evaluation 读面 `scopeType/scopeId/subjectId` 完全由客户端决定，OPERATOR 可跨项目读         | P1     | live                                | OPERATOR（持有 Security Evaluation 权限组） | fixed：重判为架构改造（2026-11-02 用户决定 SE 为平台级模块，见 nightwatch-backend ADR-039）；registry 落地平台坐标 + ingest 契约 + `SecurityEvaluationAssetSource` 溯源，读接口 scope 降为筛选（registry `33c56e4`），消费仓装配、存量迁移与前端顶层入口同批落地 |
| R4-03 | newbie-modules                      | `mergeJudgments` 的 skipped 去重 items 与累加 total 不一致，多机制同跳一条时违反骨架 coverage 不变量 | P2     | source（当前每 key 单机制，不可达） | 启用多机制组合后                            | fixed：`total` 改取去重条目数，补重叠 skipped 用例；ADR-046 合并契约同步                                                                                                                                                                                         |
| R4-04 | newbie-modules                      | 负缓存键仅 `(knowledgeItemId, scopeKey)`，无实体集/模型版本维度，且采集层在硬召回之前过滤            | P2     | live                                | OPERATOR 变更项目实体后触发 INTEL 运行      | **partial（重开为 R6-09，2026-11-04）**：`16930cf` 的 TTL 与预算排序已装配生效；负缓存唯一键仍缺实体集/模型版本维度。「host 未装配」描述作废（宿主已零差异）                                                                                                     |
| R4-05 | newbie-modules                      | LLM 返回输入外实体（含大小写差异）被判 `not-relevant` 并永久负缓存，应视为 `unavailable` 重试        | P2     | live                                | 需 LLM 输出异常/注入链条                    | fixed：非法实体输出改判 `unavailable`（不缓存）；实体标签比较大小写不敏感；补用例                                                                                                                                                                                |
| R4-06 | newbie-modules                      | INTEL 在 scope provider 未绑定或 scope 缺失时静默返回空证据，运行 SUCCEEDED 且 coverage 全零         | P2     | source（宿主已绑定）                | 新宿主未绑定 / subject 的 scope 已消失      | fixed：端口未绑定抛错，scope 未知抛 `BadRequestException`；补用例                                                                                                                                                                                                |
| R4-07 | newbie-modules                      | 知识条目的 `summary` 被查询后丢弃，INTEL 硬召回与 LLM 只看到 title                                   | P2     | live                                | 任意 INTEL 运行                             | fixed：`summary` 进入 evidence payload，判定侧候选恢复该字段；补用例                                                                                                                                                                                             |
| R4-08 | newbie-modules                      | ADR-045 声称的静态契约测试在 registry CI 不执行（CI 仅 format/lint）                                 | P2     | source                              | 任何 registry PR                            | fixed（部分）：registry CI 接入 `modules lint`；模块测试仍受限于 registry 无 Nest 依赖，由消费仓 CI 承担                                                                                                                                                         |
| R4-09 | newbie-modules                      | INTEL 证据预算按 `fetchedAt` 升序截断，硬命中永不负缓存，候选 >200 时固定头部长期占用预算            | P2     | live                                | 7 日窗口内未缓存候选 > 200                  | **verified（2026-11-04）**：`fetchedAt desc` 排序与预算逻辑在宿主副本存在；「host 未装配」描述作废（已零差异）                                                                                                                                                   |

已撤销/误报：见报告 §7。

## round5（2026-11-03，scope=`workspace`，报告在 `devbie/.trae/documents/reviews/expert-review-2026-11-03-round5.md`）

只登记 registry 模块级条目；跨仓与宿主条目见 `devbie/.trae/documents/findings.md`。

| ID       | 仓                                  | 标题                                                                                                                                                | 严重度 | 暴露面             | 可达性                         | 状态                                                                                                                                              |
| -------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| R5-P2-01 | newbie-modules                      | notification `markRead` 不校验可见性（任意 notification id 可写回执 + 存在性 oracle）                                                               | P2     | artifact           | 任意登录用户                   | fixed（`51821c4`，`findFirst` + 项目可见性条件）                                                                                                  |
| R5-P2-02 | newbie-modules                      | notification `notify` 平台级写入口不校验 `projectId` 归属；读写 DTO 契约不对称（`projectId` 读侧 `@IsUUID`、写侧仅 `@IsString`，`link` 无协议约束） | P2     | artifact           | OPERATOR/ADMIN                 | fixed（`51821c4`，`assertProjectVisible` + `isSafeNotificationLink`；控制器注入 `actorUserId`）                                                   |
| R5-P2-03 | newbie-modules                      | `api-key.verifier` 从不执行 `ipRestrictions`/`referrerRestrictions`，也不校验 owner 状态（宿主暂未启用该通道）                                      | P2     | artifact           | API key 持有者（启用后）       | **fixed（2026-11-09，`c88ea94`）**：`api-key-restrictions.ts` 强制 IP/referrer 校验并接进 `api-key.verifier`/`api-key.strategy`，58 行测试；owner ACTIVE 校验沿用 `59ff47c` |
| R5-P2-04 | newbie-modules                      | webhook 模块无权限/团队归属校验，`isSafeUrl` 不解析 DNS、不复检重定向，出站无 timeout（未装配）                                                     | P2     | source             | 任意登录用户（装配后）         | removed（2026-11-09，`3ef7089`）：模块已从 registry 删除。依据：宿主 `newbie-modules.json` 无该 key、`src/modules/webhook` 与 Prisma 模型均不存在、registry 内零调用方（`triggerWebhook` 无调用方、无模块依赖它），且其遗留安全债（无 guard、`teamId` 取自路径、无投递日志）在保留模块期间无法收口 |
| R5-P2-05 | newbie-modules                      | web-monitor `systemName` 直接编译为正则（项目范围已收敛，仅 ReDoS）                                                                                 | P2     | artifact           | MEMBER/OPERATOR                | fixed（`51821c4`，`func.escapeRegExp`；同一提交覆盖 custom/page/resource/site 四处）                                                              |
| R5-P2-06 | newbie-modules                      | security-evaluation 报告 `latestResultsBySubject` 无界查询（全量载入再按 key 去重）                                                                 | P2     | artifact           | OPERATOR/ADMIN                 | fixed（`51821c4`，`count × 2 + aggregate(_max lastSeenAt)`；结果集加 `distinct`）                                                                 |
| R5-P2-07 | newbie-modules                      | notification push-failures 无分页，随累积行数无界返回                                                                                               | P2     | artifact           | OPERATOR/ADMIN                 | fixed（`51821c4`，`take: 200` 上限）                                                                                                              |
| R5-13    | newbie-modules ↔ nightwatch-backend | ClickHouse 标识符注入：registry 已加 `quoteIdentifier/quoteTable`，宿主副本仍裸插值；web-monitor `appId` 无校验（详见 devbie 台账同名条目）         | P1     | live（宿主旧副本） | MEMBER/OPERATOR 且项目 EDITOR+ | **fixed（2026-11-04）**：`5adec55` 的 `assertAppId` 已在 Mongo/ClickHouse 工厂、`saveSiteData` 与 ingest 生效；宿主 `diff -rq` 与 registry 零差异 |

复核轮（2026-11-03）：R5-P2-02 的 `link` 条款降为契约不对称；R5-P2-03 的「owner 状态」修正为「verifier 端口未做该校验，且通道无调用方」（与 devbie 台账 N-1 同源）；新增 R5-13。详见 `devbie/.trae/documents/reviews/expert-review-2026-11-03-round5.md` §12。

W1 落地（2026-11-03）：`d78bf84` security 拒绝公开/过短签名密钥（启动、签名、验签三处 fail-closed）；`0891fcb` clickhouse 配置改为纯 `process.env`。根因是 manifest 中 `process.env.X || 'fallback'` 含内层引号，CLI 正则不解包、原样写成字符串字面量；devbie CLI 已补装配期告警（`5ccd7c9`），其余同类 manifest 仍待逐模块收敛。

## round6 复核（2026-11-04，scope=`workspace`，报告在 `devbie/.trae/documents/reviews/expert-review-2026-11-04-round6.md`）

状态更正（历史行保留，以本节为准）：

- **R5-13 → fixed**：宿主 `diff -rq` 与 registry 零差异，`assertAppId` 已在 Mongo/ClickHouse 工厂、`saveSiteData` 与 ingest 生效；原「待 W2」已由 `5adec55` 完成。
- **R4-04 → partial（重开为 R6-09）**：`16930cf` 的 TTL/预算排序已装配且生效，但负缓存唯一键仍只有 `(knowledgeItemId, scopeKey)`，实体集/模型版本维度未加入；`host 未装配` 描述作废（现为零差异）。
- **R4-09 → verified**：`fetchedAt desc` 排序与预算逻辑在宿主副本存在；“host 未装配”作废。
- **R5-P2-03 → partial**：owner ACTIVE 校验已进入 `AccountApiKeyVerifier.verify`（`59ff47c`）；仍缺 `ipRestrictions`/`referrerRestrictions` 执行。
- **R5-P2-04/05/06/07 → 维持 open**（本轮未装配、未改动）。

本轮新增 registry 侧条目（编号延续 devbie 台账）：

| ID    | 仓                                  | 标题                                                                                   | 严重度 | 暴露面          | 可达性                         | 状态                                                                                                                                                                                                     |
| ----- | ----------------------------------- | -------------------------------------------------------------------------------------- | ------ | --------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R6-09 | newbie-modules                      | verdict cache 缺实体集/模型版本维度，`not-relevant` 仅靠 7 天 TTL 失效                 | P2     | live            | OPERATOR 变更实体后 INTEL 运行 | fixed（2026-11-04 W10）：内容寻址单签名；`e3bdc11` + `3008b10` + `597ba64`，宿主 `5252e38` |                                                                                                                                                                                                   |
| R6-10 | newbie-modules / nightwatch-backend | shortcut 更新 DTO 的 `ValidateIf` 可跳过 http(s) 白名单，危险 scheme 可落库            | P2     | artifact / live | 项目 EDITOR                    | fixed（2026-11-04）：`26247a3`+`ca2ba33`；update 校验合并后的有效 type/content，非法 scheme 400、缺行 404，自带 8 例                                                                                     |
| R6-11 | newbie-modules                      | event-emitter 保留期配置用 `config.env` 形状，`apply` 未渲染到宿主 env；单条无上限清理 | P2     | artifact        | 运维                           | fixed（2026-11-04）：`0f191c0`；env 提升到 manifest 顶层，宿主 `.env`/`.env.example` 实测命中；无上限清理按既有注释的摊还设计保留                                                                        |
| R6-12 | newbie-modules / nightwatch-backend | account 组织键分支 schema 不可达、测试用非法数据；`CACHE_APIKEY_LRU_SIZE` 死配置残留   | P2     | artifact / ops  | 文档与测试                     | fixed（初段，2026-11-04）：`66fa30d`；注释/测试与 schema 对齐，`deploy/env.template` 死键删除；组织专属键去留待决策。复核更正（2026-11-04）：宿主 `.env` 两行死键曾被误装配（main 快照）重新渲染，仍待删 |
| R6-13 | newbie-modules / nightwatch-backend | web-monitor 历史 appId 被新白名单击穿（存量读 400、ingest 整批丢弃）                   | P2     | live            | 已认证 WebMonitor 用户         | fixed（2026-11-06）：管理端 appId 请求边界整体移除；registry `77e2922` + `d38d56c` + `da995d4`，backend `d34d537` + `663cc38` + `fba94cf`，frontend `de3f60e` + `8a000bb`（盘点：本地 1 行、Mongo 17 分区键合规，0 行需 backfill） |
| R6-14 | newbie-modules                      | registry CI `modules lint` 仍钉 1.14.5，落后已发布 1.15.0                              | P2     | source / CI     | 所有 registry PR               | fixed（2026-11-04）：`2d9ea7b` 钉到 `@devbie/newbie-cli@1.15.0`                                                                                                                                          |

复核取证：registry 与宿主 34 个模块 `diff -rq` 零差异；registry 模块单测无法在 registry 仓独立运行（`tsx` 未声明为 devDependency，`ERR_MODULE_NOT_FOUND`），相关用例改由宿主副本执行并通过。

## round7 裁决（2026-11-04，scope=`workspace`，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-04-round7.md`）

状态更正（历史行保留，以本节为准）：

- **R6-09 → fixed**：方案由「两层签名」收敛为**内容寻址单签名**。`security-evaluation-intel-request.ts` 以 `sha256(modelId + SYSTEM_PROMPT 原文 + user payload JSON + responseFormat + temperature)` 生成签名，装配即哈希，prompt/context/采样参数变化自动失效，无需人工 bump 版本常量。registry `e3bdc11`+`3008b10`+`597ba64`；宿主持有副本 `5252e38`（`inputSignature` 列走 `db push`，无 migration）。`SecurityEvaluationThreatVerdictCache.inputSignature` 为 `String? @db.VarChar(64)`，读写两侧签名不等（含 legacy null）即 miss 重判；hard-hit 行仍仅审计不过滤。
- **R6-12 → fixed（2026-11-04）**：按用户输入「organization 以后不会使用」彻底删除 organizationId 全链。registry `34cd698`：`ApiKey.organizationId` 列、`ApiKeyOwner` 联合类型、5 个 `*ForOrganization` 方法、`createApiKey` 的 organization 参数与过期 `Omit`、响应 DTO 字段、verifier 的恒真 `if (apiKey.userId)` 一并删除，`listApiKeys` 直接按 `user.id` 过滤。宿主 `8e729cd`（`db push` 删列，`ApiKey` 0 行无数据风险），前端 apits 重生成 `c96e9a7`（仅少 `organizationId` 一行，无消费方）。取证：`ApiKey` 表 0 行；organization 模块在 registry 存在但**未装配**（backend 模块键无 organization）；列无 relation、organization schema 无反向引用，即从未存在契约。archived：`organization` 模块定义本身仍在 registry，未装配，另行处理。
- **R6-13 → 裁定（待执行）**：fail-closed 保留，但异常语义分层——请求边界（`site.controller.ts` query 与 upsert body）非法 `appId` 返回 400 并指明字段；存储侧读取/聚合出现非法 `appId` 属内部不变量破坏，记内部错误 + 告警，不向调用方伪装成 400。理由：appId 来源混合（服务端 `func.randomString(7)`、客户端 query、库内 ingest），不能统一改 5xx。

回归证据（宿主副本）：`security-evaluation-intel.test.ts` + `security-evaluation-evidence.provider.test.ts` 共 15 例全过，含「签名按模型看到的确切字节内容寻址」「缓存只复用当前签名下的行（changed/legacy/missing 均 miss）」「hard-hit 仅审计」。

## round9 元评审（2026-11-04，scope=`modules: [web-monitor]`，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-04-round9.md`）

round9 是对 round8 结论的元评审；R9-02..R9-08 为方案/报告缺陷，正文保留在 round9 报告（快照规则），此处只登记代码级 finding：

| ID    | 仓             | 标题                                                                                                                               | 严重度 | 暴露面 | 可达性                                 | 状态                                                                                                                                                                                           |
| ----- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R9-01 | newbie-modules | drain 毒丸：payload `time` 不可解析 → `func.toDate` 铸成 `Invalid Date` → store 写确定性失败 → raw 永久 `lpush` 重入队（绕过限流） | P1     | live   | anonymous（持公开 installation token） | **fixed（2026-11-05，待提交）**：4 处客户端时间写入点改 `toDateOrNow`（非法值回落采集时刻）；回归指针 `report-task.service.test.ts` 4 例；round10 复核通过（未修复代码 3/4 红、修复后 4/4 绿） |
| R9-04 | newbie-modules | drain per-item catch 吞错丢弃无记账（R8-04 只覆盖 flush 层）                                                                       | P2     | live   | 同 R9-01 触发面                        | fixed（`51821c4`：drain 逐项失败记账，tick 汇总 warn `dropped N … out of M`）                                                                                                                   |
| R9-07 | newbie-modules | 重入队无重试计数/退避/死信；分类法无法覆盖全部永久失败（R9-01 即反例）                                                             | P2     | live   | 同 R9-01 触发面                        | fixed（`51821c4`：`MAX_REPORT_ATTEMPTS=3` + `nextAttemptPayload`，超限入 `WEB_REPORT_DEAD_LETTERS` 并 `ltrim` 保留 1000 条）                                                                    |

- **R6-13 修订注记**（2026-11-04）：round8 裁决方向成立；round9 修订——毒丸等级上调 P1（R9-01，仅对 appId 向量的 P2 结论撤回）；切片顺序改为 C 层先行、A 批次与 B 同批或用模块级异常过滤器；计数与清单按 R9-03 修正（site 8 端点、custom 4、controllers 11、`assertAppId` 7 调用点、补 analysis 与 49 处 `throw new Error`）。
- R9-02（切片顺序矛盾）/R9-03（计数不实）/R9-05（R8-02 确认）/R9-06（R8-07 未定级）/R9-08（R8-03 措辞收窄）：方案与报告层结论，见 round9 报告 §5/§10，不占用代码 finding 状态位。

## round10 复核（2026-11-05，scope=`modules: [web-monitor]` 的 R9-01 变更集，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-05-round10.md`）

| ID     | 仓             | 标题                                                                                                                         | 严重度 | 暴露面 | 可达性                  | 状态                                                                                                                           |
| ------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------ | ------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| R10-01 | newbie-modules | R9-01 测试覆盖缺口：4 处修复点仅 L375/L426 有真实覆盖，test3 名实不符（走 saveAjaxs 而非 collectResource）；L196/L470 无哨兵 | P2     | source | 后续回归                | fixed（2026-11-05：test3 更名标注 saveAjaxs 分支；新增 collectResource（img+duration 5000）与 collectErrors 两例哨兵，6/6 过） |
| R10-02 | newbie-modules | `toDateOrNow` 对数字字符串 epoch（如 `"1700000000000"`）回落 now 而非按 epoch 解析；非回归（旧行为为毒丸），精度改进建议     | P2     | source | SDK 字符串上送 epoch 时 | fixed（`51821c4`：纯数字串按 epoch 解析，新增单测）                                                                             |

- 误报剔除：「合法但越界 Date 构成同类毒丸」被 CH 探针否决——`DateTime` 列对 1966/3000 年插入静默截断为 `[1970-01-01, 2106-02-07]`，写不失败，不构成重入队（round10 §7）。
- R9-01 状态更新见上表；backend 装配与提交待用户确认后按 registry-first 流程执行。

## round12（2026-11-05，scope=`plan`：round9 §10 C 层切片草案，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-05-round12.md`）

C 层草案判定：现状主张 C1–C4 与支撑论证 P4 成立；方案主张 P1/P2/P3 与隐含充分性 P5 均「证据不足/待细化」（dropped 粒度与行级识别、分类表须覆盖 drain+flush 两段、重试计数载体、与限流绕过关系四问未定）。新发现：

| ID     | 仓             | 标题                                                                                                                                                                                      | 严重度 | 暴露面 | 可达性                                 | 状态                                                              |
| ------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ | -------------------------------------- | ----------------------------------------------------------------- |
| R12-01 | newbie-modules | Mongo 数字/字符串路径毒丸向量簇：`screenWidth`/`performance.*` 原样入 Number 路径、`customContent` 对象入 String 路径、`bodySize` NaN → CastError → 整批失败重入队（R9-01 修复后仍 live） | P1     | live   | anonymous（持公开 installation token） | fixed（`a760491` + `51821c4`：数值走 `func.toNumberOrUndefined`、字符串走 `toStringOrUndefined`，p/resourceList/customs 全覆盖） |
| R12-02 | newbie-modules | CH `bodySize` NaN → null → 静默落 0，数据质量非可用性                                                                                                                                     | P2     | live   | 同上                                   | fixed（`51821c4`：CH `bodySize` 改 `Nullable(Int32)`，类型层补 `Nullable()` 助手）                                                 |

- 误报剔除：「CH bodySize NaN 构成写失败毒丸」被探针否决（null → Int32 落 0）；「round11 编号可用」否决（他会话已占用）。
- R9-04/R9-07 现为 fixed（2026-11-06，`51821c4`）：实际落地的是「逐项记账 + 重入队上限 + 死信」，round12 §9 四问中「重试计数载体」按 Redis payload 字段 `__reportAttempts` 作答；分类法仍按 R9-07 原结论不引入（归一化 + 上限已覆盖已知向量）。

## round15（2026-11-06，scope=`workspace`，报告在 `devbie/.trae/documents/reviews/expert-review-2026-11-06-round15.md`）

锚点：newbie-modules `a3ab33c`。registry 4 个新提交全为 ADR-034 manifest 迁移，模块源码未动，故 round12 及之前条目结论维持。

| ID     | 仓                                  | 标题                                                                                                                                                                                                                               | 严重度 | 暴露面          | 可达性                          | 状态                                                          |
| ------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------- | ------------------------------- | ------------------------------------------------------------- |
| R15-01 | newbie-modules ↔ nightwatch-backend | web-monitor ingest Mongo 毒丸第二向量簇：`customs[].customName={}`、`resourceList[].method/type/name/nextHopProtocol={}`、`p={}` 经 `decryptPhone` 透传 → CastError → 整批失败永久重入队；CH 向量经探针反驳（对象 stringify 落库） | P1     | live            | anonymous（installation token） | fixed（`51821c4` + 宿主 `5ec2821`；真实 Mongo 红/绿对照，归一化后落 string；重入队上限 3 + 死信） |
| R15-02 | newbie-modules                      | web-monitor `modules/web/services/custom.service.ts:60,73` 客户端 `customName`/`customFilter` key/value 直拼 `$regex` 未转义，Mongo 服务端 ReDoS                                                                                   | P2     | artifact        | 已认证 + WebMonitorSite Get     | fixed（`51821c4`：`func.escapeRegExp`，custom/page/resource/site 四处）                       |
| R15-05 | newbie-modules                      | aws-cloudformation `stack/stack.controller.ts:63`、`environment/environment.controller.ts:36` 以 `Prisma.*UncheckedCreateInput` 作 `@Body`（role-gated）                                                                           | P2     | artifact        | 具 Create 权限                  | fixed（`51821c4`：三个显式 DTO，删手写必填检查）                                              |
| R13-03 | newbie-modules                      | 模块代码直读 `process.env` 且 manifest 未声明：tencent-cos `STORE_PATH`（未装配，同时违反准入标准）、account `ENVIRONMENT`（live）；`modules apply` 永不渲染进 `.env.example`                                                      | P2     | artifact / live | 部署时缺键                      | fixed（`51821c4` + 设计更正 `7974ac6`：`ENVIRONMENT` 保持框架级键、account 按宿主键读取，不再占 `account.*` 命名空间；tencent-cos 仅补声明） |

carry-over 更新（2026-11-09）：R12-01 / R12-02 / R9-04 / R9-07 / R10-02 转 fixed（见各轮表）；R5-P2-01/02/03/05/06/07 转 fixed；R6-13 转 fixed。round30 复核订正（2026-11-09）：R5-P2-04 已随模块删除记 removed（`3ef7089`，见 `:30`），不再 open；R3-25 open 引用失真——前端测试现况 12 文件/109 用例全绿，按 round30 裁决关闭该引用。本注记自此无 open 项。

误报剔除：R12-01 CH 侧毒丸向量（探针反驳）；registry CI pin 滞后（已升 1.18.0）。详见 devbie round15 报告 §7。

## round18（2026-11-06，scope=`plan`：ADR-050 错误来源分级，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-06-round18.md`）

锚点：newbie-modules `971721e`（0 dirty）/ devbie `4df0a04c`（3 untracked，均不在 SDK 区）。结论摘要：ADR 的"复用 `api` 作来源真源、不改 schema"方向成立；两条 high 信号的来源边界未闭合。

| ID     | 仓             | 标题                                                                                                                                          | 严重度 | 暴露面         | 可达性    | 状态 |
| ------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------- | --------- | ---- |
| R18-01 | newbie-modules | `js-error-spike`（high，阈值 10）对错误表全窗口计数、无 `type`/`api` 过滤；5B 下降级入库的 console 事件仍可触发 high 告警，ADR 验收标准"console 不产生 high 告警"不可达（jobs.service.ts L253-L288、L77） | P1     | artifact + live | anonymous | fixed |
| R18-02 | devbie (SDK)   | `api=onerror` 同时用于资源加载失败（core.ts L473）与 JS 未捕获异常（L491/L497），决策 4 的 `api ∈ {onerror, unhandled-rejection}` 无法只保留运行时异常，资源噪音仍进 high 首现告警 | P1     | artifact       | anonymous | fixed |
| R18-03 | devbie (SDK)   | `ERRORAPIS` 为发布包导出符号（`dist/common/utils.d.ts` L15-L18），ADR 决策 2 未声明导出面/消费方校验（当前跨仓外部引用 0）                    | P2     | artifact       | 构建期    | fixed |
| R18-04 | newbie-modules | 枚举改值 + 不迁移：历史 `api='reject'` 行退出新基线，已见运行时错误会重新首现；ADR 未写"验证前清表"前置。本机 CH 实例当前无 web 错误表，无实际影响 | P2     | docs           | N/A       | fixed |
| R18-05 | newbie-modules | 背景取证措辞/路径：`name = Error` 实为 `error.name`；分组发生在告警任务而非 ClickHouse 模型；`models/clickhouse/web/error.ts` 缺 `packages/modules/web-monitor/` 前缀 | P2     | docs           | N/A       | fixed |
| R18-06 | newbie-modules | 决策 3 的可观察影响未记录：`type=script → log` 改变前端错误列表聚合口径（error.service.ts L72-L77），ADR 却称前端不涉及改动             | P2     | docs           | N/A       | fixed |

- 误报剔除：反驳代理将 console 分支概括为"一律 type=log"，与 core.ts L528→L49 不符，按读码裁决不采信；"基线占指纹使真崩溃永不告警"仅在 name/resourceUrl/line 重合时成立，并入 A7 结论、不单列。
- 评审时点状态：ADR-050 当时为「提议中」（决策 5 待拍板）；R18-01/R18-02 需先补决策 4 再实施。
- 2026-11-06 裁决：ADR-050 已定稿（状态改为已采纳）——5B；首现白名单 + 尖峰黑名单；新增 `resource-error` 取值。R18-01/R18-02 保持 **open**，待 SDK 与 registry 实现落地后按不变量重验关闭（不是按"ADR 已改"关闭）。
- 2026-11-06 关闭（实现 + 四向取证）：
  - R18-01 fixed：`packages/modules/web-monitor/modules/jobs/error-source.ts` 新增 `SPIKE_SOURCE_FILTER`（`api NOT IN ('console-error')`），`jobs.service.ts` 的 spike 计数与 topItems 两条查询均引用；registry `1218851`，宿主装配 `6422537`。
  - R18-02 fixed：SDK `ERROR_APIS` 取值规范化并新增 `resourceError`，资源加载失败分支改用 `resource-error`（`devbie 6837c2ee`，`@devbie/web-monitor-sdk@1.6.0` 已发布）；registry 首现分组与基线两条查询引用 `FIRST_SEEN_SOURCE_FILTER`（`api IN ('onerror','unhandled-rejection')`）。
  - 契约测试：`packages/modules/web-monitor/modules/jobs/error-source.test.ts`（4 断言，含接线计数）；未修复版本的阴性对照在 `jobs.service.ts` 旧接线副本下红于接线断言。
  - 端到端（清表后 4 向）：console → `log/console-error` 入库、13 行零告警；资源 → `resource/resource-error` 入库、零告警；运行时 → `script/onerror` 触发 1 条 `js-error-first-seen`（11:57:00）；ajax（`api=""`）→ 12 行触发 `js-error-spike`「12 JS errors in 60s」（计 12 而非 25，证明 console 未计入）。
  - R18-03 fixed：`ERRORAPIS` 改名后跨仓外部引用为 0，按 1.6.0 minor 发布并通过。
  - R18-04 fixed：ADR-050「验证（registry-first）」已写明"清表"前置。
  - R18-05/R18-06 fixed：ADR-050 已按评审订正措辞（`error.name`、分组在告警任务、`models/clickhouse/web/error.ts` 全路径），并在影响节记录 `type=script → log` 改变前端错误列表聚合口径（`error.service.ts` L72-L77）。

## round19（2026-11-06，scope=`plan`：ADR-051 告警冷却与恢复落地，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-06-round19.md`）

锚点：newbie-modules `066cac8`（0 dirty）/ nightwatch-backend `6a48981`（1 untracked，不在被审域）/ nightwatch-frontend `025caed`（0 dirty）。结论摘要：状态机接线、schema、宿主/前端链路与装配一致性成立；P1 fail-open 注释失实、E2E 勾选无持久证据。

| ID     | 仓                        | 标题                                                                                                                                 | 严重度 | 暴露面         | 可达性    | 状态 |
| ------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------------- | --------- | ---- |
| R19-01 | newbie-modules            | fail-open 注释失实：Redis 断连时 `shouldFire`/`resolveIfClean` 异常上抛、`redisLock` 无守卫，整个评估周期静默失败                    | P1     | artifact+live  | 需链条    | fixed：`ead62ef`（锁守卫 + 两方法 try/catch fail-open，`resolveIfClean` fail-closed；注释与实现对齐；宿主装配 `1f06d3a`） |
| R19-02 | newbie-modules            | ADR 伪代码"冷却期内刷新 lastFiredAt"使"已过冷却期→重燃"恒不可达，重燃分支为死代码                                                     | P2     | docs           | N/A       | fixed：`ead62ef`（ADR 修订记录明确持续突破只 firing/resolved 各一次，仅评估中断 ≥1h 且 key 未过期时重发） |
| R19-03 | nightwatch-frontend       | ADR 正文"firing/resolved 配对展示"未实现；/notifications 行内无徽章；bell 徽章硬编码英文                                              | P2     | artifact+live  | anonymous | fixed：`8e01d56`（列表行 + bell 统一本地化徽章）；ADR 口径同步修订为"resolved 徽章"（分组键含标题，配对合并会误并 first-seen 指纹） |
| R19-04 | newbie-modules + 宿主     | resolved 通知与 firing 同模板：标题渲染"0 slow page load(s) in 60s"、detail 尾部空 Top 列表                                            | P2     | live           | anonymous | fixed：registry `ead62ef`（声明支持 `resolvedTitleTemplate`/`resolvedDetailTemplate`）+ 宿主 `1f06d3a`（5 个电平信号补"…recovered"文案）；E2E 实测标题「slow JavaScript resources recovered」 |
| R19-05 | newbie-modules            | 契约测试浅于 checklist 声称；registry 无 test script，裸 `node --test` 因 ESM `__dirname` 失败                                         | P2     | source         | N/A       | fixed：`alert-lifecycle.test.ts` 补 fail-open/fail-closed 与锁守卫断言；registry 增 `test:web-monitor`（`node --import tsx --test`，10/10 通过）并声明 `tsx` devDependency |
| R19-06 | newbie-modules + 宿主     | E2E checklist 勾选但零持久证据（26 行全 firing、0 resolved、无 alert-state key）                                                        | P2     | docs           | N/A       | fixed：本会话重做生命周期 E2E，executed 证据见下方「round19 E2E 证据」 |
| R19-07 | newbie-modules            | ADR 迁移行文（`prisma migrate dev`）与项目实际（无 migrations、`db push`）矛盾                                                          | P2     | docs           | N/A       | fixed：`ead62ef`（ADR 正文更正为 `db push`） |
| R19-08 | newbie-modules            | js-error-first-seen 每指纹一个 Redis key，高基数应用下的 key 数量待审视                                                                | 观察   | live           | 需规模    | open（已入 backlog，并入"阈值配置化"ADR 审视） |
| R19-09 | nightwatch-backend        | E2E 新发现：所有 web 通知模板用 `{{appId}}`，宿主上下文只给 `appKey` → detail 恒渲染 `System: <name> ()`                              | P2     | live           | anonymous | fixed：`ae3aa34`（7 个模板占位符改为 `{{appKey}}`） |
| R19-10 | nightwatch-backend        | E2E 新发现：seed 以 `appId` 写 Mongo `systems` 文档，模型按 `appKey` 查询 → seed 出来的安装被 `/web-monitor/report` 以 "appKey does not exist" 拒绝 | P2     | live           | N/A       | fixed：`ae3aa34`（convergence 接口/查询/日志改 `appKey`） |

### round19 E2E 证据（2026-11-06 22:26-22:40 +0800，executed）

- **前置**：`module/notification-center.NotificationCenterSetting.minimumSeverity` 临时调为 `medium`（默认 `high` 会把 medium 电平信号整条丢弃，无法观察），结束后已恢复 `high`；`systems` 集合补 converge `fsQNmFK` 文档（见 R19-10）。
- **基线**：`NotificationRecord` 26 firing / 0 resolved；`web-monitor:alert-state:*` 无 key。
- **触发**：向 `/web-monitor/report`（token=自观测安装）投递 3 条 `type=script`、duration 3000-4500ms 的慢资源（采集落 `webresources_fsqnmfks`）。
- **firing**：14:32:00Z 生成 1 行 `web.slow-resource`，`status=firing`，标题「3 slow JavaScript resource(s) in 60s」，Redis key `{"status":"firing","cleanWindows":0}`。
- **resolved**：干净窗口 14:33、14:34 → 14:34:00Z 生成 1 行 `status=resolved`，`resolvedAt=14:34:00.082Z`，标题「slow JavaScript resources recovered」（无空 Top 列表）；alert-state key 已删除。
- **冷却抑制**：第二段持续突破 → 14:36:00 仅 1 行 firing；14:37 窗口再次突破（22:37:09 投递）→ 状态 `lastFiredAt` 刷新为 14:38:00、`cleanWindows` 归零，**未新增通知行**；停止后 14:40:00 生成 1 行 resolved。速率符合 ADR「持续告警只 firing/resolved 各一次」。
- **旁证**：宿主进程以 `node dist/src/main.js` 运行（非 watch），模板/seed 的 `appKey` 修复只做了 tsc/format/lint 静态验证，运行态渲染未复测——需重塑/重启后复核，标记为遗留验证项。
- **清理**：删除 12 行 e2e 探针资源文档；保留 4 行通知记录（14:32 firing、14:34 resolved、14:36 firing、14:40 resolved）作为证据锚点。

## round20（workspace scope）模块级条目指针

round20 为 `workspace` scope，报告与全量台账落 `devbie`（`.trae/documents/reviews/expert-review-2026-11-06-round20.md`、`devbie/.trae/documents/findings.md` R20-01..R20-41）。本仓相关条目（按不复制正文规则仅留指针）：

- `R20-01` / `R20-02`（P1，fixed 2026-11-07）：web-monitor `/system/update` 与 `/remove/customDeleteData` 鉴权按 body `projectId` 解析、写入/删除按 body `appKey` 执行，二者无绑定 → 跨租户改写/删除。修复：controller 取参与 guard 同源，appKey 由安装注册表派生（`5c47402` + 宿主 `b54062d`）；宿主另加 appKey scope resolver 纵深。E2E 探针：body 他人 appKey → 403，受害文档/时间窗数据未变。
- `R20-04`（P1，live）：ajax `duration` 无上限，`1e21` → ClickHouse `Code: 27`，整批失败后按 app 全量重排 → 死信（executed 探针，Memory 表已 DROP）。
- `R20-08` / `R20-09` / `R20-10` / `R20-11` / `R20-31`..`R20-33` / `R20-41`：模块层 P2/P3（message-tracker 不可装配、alert-lifecycle 文本断言、API Key 限制不校验、refreshTokenNext 明文、ioredis 超时、CH 时间语义、Approved Subnet 审计）。
- `R20-03`（P1）：本仓 `lark.service.ts` 12 处 raw error 入日志，与宿主金蝶同根因；executed 序列化探针证明 token 会被打印。


## round21（2026-11-07，scope=`plan`：alert-lifecycle resolved→recovered 改动集，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-07-round21.md`）

锚点：newbie-modules `2513d4c`（0 dirty）/ nightwatch-backend `0a6d7a6`（0 dirty）/ nightwatch-frontend `fd25aca`（1 dirty=next-env.d.ts 生成噪音，不在被审域）。结论摘要：9 条主张全部成立（四层契约一致、E2E 证据独立复核为真）；方案外新发现 4 条均 P2。

| ID     | 仓                  | 标题                                                                                                                            | 严重度 | 暴露面 | 可达性       | 状态 |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ | ------ | ---- |
| R21-01 | nightwatch-frontend | 契约改名 commit 12228d7 的 api.ts 1582 行 diff 中仅 6 行契约相关，其余为 apits 生成器升级 churn，稀释可审性                      | P2     | source | N/A    | fixed |
| R21-02 | nightwatch-backend  | 2 条历史 NotificationRecord 的 deduplicationKey 残留 `:resolved:` 段（status 已迁移为 recovered；分钟桶保证唯一性，未上线数据）    | P2     | live   | 仅管理员 | withdrawn |
| R21-03 | newbie-modules      | notification-center.service.ts:184-186 低于 minimumSeverity 的通知静默丢弃（`dropped:true`，无日志无指标），排障盲区               | P2     | live   | 仅管理员 | fixed |
| R21-04 | nightwatch-backend  | url-check/heartbeat 恢复通知 notify 未传 `status`，落库默认 firing、recoveredAt=null，与 dedup key `:recovered:` 段不一致           | P2     | live   | 任意登录用户 | fixed |

处置（2026-11-07，用户拍板「修 R21-03+04」）：

- R21-01 fixed：约定固化进 worldzhy-knowledge `skills/apigen-refactor/SKILL.md` 收尾节（`30dfe62`）——apits 重生成产生的契约外 churn 必须单独一笔提交，不得与功能契约改动混合。
- R21-02 withdrawn：未上线环境数据；分钟桶保证 dedup key 唯一性不受 `:resolved:` 残留影响；数据随下次清库消失，不做迁移。
- R21-03 fixed：registry `d469238`（drop 分支补 debug 日志）+ 宿主装配 `f930bce`。报告中行号引用 `:181-184` 系凭记忆重构所致偏差，实际 drop 分支在 `:184-186`，此处已更正。
- R21-04 fixed：宿主 `9961dc8`（url-check/heartbeat 恢复通知补 `status:"recovered"` + `recoveredAt`）。验证边界：tsc+eslint 绿、build 绿、重启健康检查正常；两调用点复用既有 center 落库路径（其 recovered 相位已由 round21 E2E 证据覆盖），R21-03 的 debug 日志行无独立运行时探针。

## round26（2026-11-08，scope=`modules: [url-check]`：功能测试与验证，报告在本仓 `.trae/documents/reviews/expert-review-2026-11-08-round26.md`）

锚点：newbie-modules `93a4797`（3 新增测试文件）/ nightwatch-backend `bbb0b34`（4 新增测试文件）/ nightwatch-frontend `ae6b3e1`（5 dirty，均在 url-check 域外）。结论摘要：新增 38 用例全绿（url-check 相关 52/52，全仓 759/759），tsc/eslint/prettier 绿；SSRF 双层防线与状态机事务性均有 executed 证据；发现 1 个 P1（时间显示偏移）与 2 个 P2。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R26-01 | newbie-modules + nightwatch-frontend | `checkedAt` 以 ClickHouse UTC 原样串（无 `T`/`Z`）下发，前端 dayjs 按本地时区解析 → 检查时间早显 8 小时 | P1 | live | 任意登录项目查看者 | fixed |
| R26-02 | nightwatch-backend | 恢复通知在 `downSince=""` 时 `minuteBucket` 抛 RangeError 被 catch 吞掉，通知永久丢失（脏数据前置） | P2 | live | 需脏数据 | fixed |
| R26-03 | newbie-modules | IPv4-mapped 公网地址（如 `[::ffff:8.8.8.8]`）归一后按未知地址拦截，与注释"由内嵌 IPv4 判定"不符（fail-closed） | P2 | live | 任意登录用户 | fixed |
| R26-04 | newbie-modules | 观察：`Number.parseInt("12abc")` 容错为 12，进入 limit 计算 | P2 | live | 任意登录用户 | open（不单独立项） |
| R26-05 | newbie-modules | 域外新发现：`npm run format:check` 在 dev 已红（`message-tracker/sst/` 5 个 tracked 文件未格式化），CI `ci.yml:26` 即该命令，格式门禁失效 | P2 | source | N/A | fixed |

处置（2026-11-08，用户授权「执行吧」）：

- R26-01 fixed：registry `ca83ab1` / 宿主 `ed0b920`（`listCheckResults` 把 `YYYY-MM-DD HH:MM:SS.mmm` 归一为 ISO-8601 UTC，DTO `checkedAt` 改为 `string`）；前端 `682be56` 同步 apits 注释。运行时取证：真实 ClickHouse 行经接口返回 `2026-11-08T12:08:00.079Z`。
- R26-02 fixed：`ed0b920`（`minuteBucket` 对缺失/非法时间戳回落固定桶 `unknown`），新增断言 `downSince=""` 时 recovery 通知仍投递一次。
- R26-03 fixed：`ca83ab1` / `ed0b920`（`isBlockedAddress` 对 `::ffff:<hex>` 重建内嵌 IPv4 后再判私网），新增 `public-url.test.ts` 两组正反例。
- R26-05 fixed：`ca83ab1`（`.prettierignore` 增加 `**/.sst`），registry `npm run format:check` 转绿。
- 验证边界：backend `npm test` 762/762、`tsc --noEmit`、改动文件 eslint、`format:check` 全绿；模块 registry↔宿主 `diff -rq` 为空；后端 build + 重启后 `/` 200、Swagger `checkedAt` 描述已更新；宿主 `newbie-modules.json` 已 re-pin 到 `ca83ab1`（`0a78ae1`）。

## round29（2026-11-09，scope=`workspace`，报告在 devbie `.trae/documents/reviews/expert-review-2026-11-09-round29.md`）

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R29-02 | newbie-modules | `RateLimiter.spend` 把配额拒绝（rate-limiter-flexible 以 `RateLimiterRes` reject，非 Error）误判为 Redis 故障进 `degradedTo`，误报 "backend unavailable" 且 30s 降级窗口内本地空桶重置配额（verification-code 以 spend 作配额判定，无需并发即触发） | P1 | live | 任意登录用户 | fixed（2026-11-09，registry `93035fb` / 宿主装配 `67eee17`）：catch 内判别配额形状（`'remainingPoints' in error`）按配额语义返回剩余点数、不进降级，fallback 桶同样处理；补 2 例回归测试（修复前红 2/绿 5、修复后绿 7），运行时探针 10×400 后 429 且日志零 "backend unavailable" |
| R29-04 | newbie-modules | web-monitor `ip-task.service.ts:133` `getErrorMessage` 收敛漏网：`err instanceof Error ? err.message : err`（fallback 非 `String()`） | P3 | live | — | fixed（2026-11-09，registry `ef00afb` / 宿主装配 `47a9e82`）：改走 `getErrorMessage(err)`（同文件已 import） |
| R29-05 | newbie-modules | 权限分层新规的严格读法：service 层基于已解析范围抛 403（web-monitor-access.service.ts:28、notification-center assertProjectVisible）属 fail-closed 合规，但与 site.controller getSites "静默忽略 projectId" 语义不统一，建议拒绝路径统一上移 controller | P3 | live | — | fixed（2026-11-09，`e44088c` + `2eab430`）：web-monitor 改为按可见 appKeys 授权，`getSysForUserId` 显式传无权 appKey 直接 403（不再静默忽略），`projectId` 过滤路径整体移除；service 层检查保留为纵深（用户裁定方案 A）。运行时冒烟：无权 appKey 403、不带 appKey 200；notification-center 交付接口传他人 projectId 403 |
| R29-06 | newbie-modules | notification-center README 只写 `NOTIFICATION_PUSH_PORT`，9634316 后 `NOTIFICATION_VISIBILITY_PORT` 变为必需（不绑定启动失败），文档缺口 | P3 | docs | — | fixed（2026-11-09，registry `ef00afb`）：Concepts 增 `NotificationVisibilityPort`（required，无 `@Optional`），Configuration 段说明两端口必需/可选差异 |
| R29-07 | newbie-modules | approved-subnet.service.ts:57/59、api-key.service.ts:100/101 存在性探测残留：不存在 404、他人资源 403，可区分行存在性（数字 ID 可枚举），与 20bf920 统一 403 目标矛盾 | P3 | live | — | fixed（2026-11-09，registry `ef00afb` / 宿主装配 `47a9e82`）：改 `findFirst({ id, userId })`，缺失与他人资源同为 403 同文案；运行时冒烟 api-keys/approved-subnets 不存在 id 均 403 |
| R29-08 | newbie-modules | llm `base-url-guard.ts:37` SSRF 谓词小缺口：裸 IPv4-compatible `::7f00:1` 不在 BLOCKED；NAT64 `64:ff9b::/96` 未列（现代栈不路由，可利用性低） | P3 | live | — | fixed（2026-11-09，registry `ef00afb` / 宿主装配 `47a9e82`）：BLOCKED 增 `::/96` 与 `64:ff9b::/96`；dist 实测 `::7f00:1`、`64:ff9b::7f00:1`、`::ffff:127.0.0.1` 全拒、公网域名放行 |

## round30（2026-11-09，scope=`workspace`，报告在 devbie `.trae/documents/reviews/expert-review-2026-11-09-round30.md`）

本轮无涉及 registry 源码的 finding。台账订正项 R30-01（P2，docs）登记于 devbie findings.md round30 节，涉及本仓两点：①本文件 `:30`（R5-P2-04 removed）与 `:119`（carry-over 注记仍称 open）自相矛盾，需订正；②R3-25 open 引用失真（正文条目已不在本台账，前端测试缺口已被后续轮次覆盖）。装配一致性 34/34 diff 空、模块分层新规则零违规（9 处 ForbiddenException 逐点判定合规）。

R30-01 订正已落地（2026-11-09）：① `:119` carry-over 注记已与 `:30` 口径统一（R5-P2-04 removed，不再 open）；② R3-25 open 引用按 round30 裁决关闭（前端 12 文件/109 用例全绿）。devbie 侧同步关闭 R28-06/R28-08 并删除 backlog R3-25 引用。

## round31（2026-11-10，scope=`modules: [security-evaluation]`，报告 `reviews/expert-review-2026-11-10-round31.md`）

评审对象：ADR-054 code-scan 全链路（registry `21e4ef8`）+ 宿主装配整合（nightwatch-backend `743c24b`）。装配 `diff -rq` 零差异。全部状态 `open`（评审会话只读）。2026-11-10 修复会话关闭 R31-01/R31-02（commit 见行内）。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R31-01 | newbie-modules + nightwatch-backend | LLM scope 不可解析时全量文件记 unavailable skip，run 仍 SUCCEEDED（evaluated=0），骨架 resolveAbsentFindings 随即关闭该 subject 全部 OPEN code-scan findings（executed：解绑后 2 条 finding 18s 内 RESOLVED，重绑后缓存重放恢复） | P1 | live | 管理员解绑/连接不可用，含 daily 无人值守 | fixed（registry `cbd3f4f` + host `3f585b1`；判定层 fail-closed，回归 `security-evaluation-code-scan.test.ts` 的 "fails the run when…" 两例 + E2E 解绑 run FAILED/findings 保持 OPEN） |
| R31-02 | nightwatch-backend | code-scan 未登记项目安全分类表 R1（`security-evaluation-read-model.service.ts:51-56`）→ `unknown` → 空 buckets，findings 在项目安全总览/风险快照被静默丢弃（executed 纯函数探针：threat-intel 落 unclassified，code-scan 无桶） | P1 | live | 任意登录项目查看者 | fixed（host `3f585b1`；R1 登记为空桶 → unclassified，回归 `security-evaluation-read-model.test.ts` 的 code-scan 归属例） |
| R31-03 | nightwatch-frontend | security-evaluation 页的标签表/筛选/手动触发三处均无 code-scan，新能力只能靠 API 或 daily 任务触发 | P2 | live | 任意登录用户 | open |
| R31-04 | nightwatch-backend | 快照适配器扩展名判定用整条 path 的 lastIndexOf(".")（`docs/v1.2/README` 误判 non-source；无点号文件被当源码）；EXCLUDED_PREFIXES 只匹配根级 | P2 | live | — | fixed（host `7f10ee5`；basename 扩展名判定 + prefix 匹配路径任意段） |
| R31-05 | nightwatch-backend | GitHub tree 截断仅 warn，不折进 skipped/manifest，违反全量记账契约（静默欠覆盖） | P2 | live | 超大仓库 | fixed（host `7f10ee5`；tree 截断以聚合 skipped entry 记账，含 count 字段） |
| R31-06 | newbie-modules | 缓存身份以模型名 modelId 为准，跨连接同名模型共享判决；temperature 只进 signature 不进身份 | P2 | live | — | fixed（registry `df43cbf`；ChatModelPort.connectionId + prisma 唯一键 + 端口/仓储全链路，db push 已执行） |
| R31-07 | newbie-modules | 仅"丢弃条目"而无文件跳过时 skipped 为 undefined，丢弃说明不进 coverage，只留 metadata 计数 | P2 | live | — | fixed（registry `19aa090`；skipped 只要有 note 就有定义，含专门回归用例） |
| R31-08 | newbie-modules | 超 maxFiles 的每个源码文件逐条写 skipped items，随仓库规模线性膨胀 result 体积 | P2 | live | 大仓库 | fixed（host `7f10ee5`；端口加 count 字段，适配器聚合 budget/tree 截断条目为单 entry） |
| R31-09 | newbie-modules | `MAX_FILES=200` 与 `LLM_CALL_BUDGET=200` 相等且缓存不耗预算 → budgetCut 分支不可达；ADR-054 条款 6 的"缓存救预算跳过文件"表述不成立 | P2 | source | — | fixed（registry `19aa090`；BUDGET 从 200 降到 180，测试用 182 文件触发验证） |
| R31-10 | newbie-modules + nightwatch-backend | 源码摘录（≤12000 字符/文件×200）随 manifest 持久化，secret-exposure finding 可能把密钥原文写入 findings 与缓存表；ADR 只声明"出境"，未覆盖二次落库与保留期 | P2 | live | — | superseded → R33-01（2026-11-10 round33 反驳轮 CONFIRMED 并升 P1：摘录原文切片零掩码、manifest 整体落 JsonB 与 schema:220 注释不符、单 finding API 原样返回、VerdictCache 行永不删除） |

## round33（2026-11-10，scope=`workspace` 中的 registry 相关条目）

报告（主仓 devbie）：`devbie/.trae/documents/reviews/expert-review-2026-11-10-round33.md`。装配一致性：34/34 模块 `diff -rq` 零内容差异（含 security-evaluation、account 全量）。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R33-01 | newbie-modules + nightwatch-backend | code-scan 源码摘录无掩码永久落库：`evidence/security-evaluation-evidence.provider.ts:316` 原文切片（全模块 mask/redact 零命中）→ `evaluation/evaluation-result.service.ts:98` 整体落 JsonB → `security-evaluation.controller.ts:277` 原样返回（仅 List 权限）；VerdictCache 无删除路径（`persistence/security-evaluation-code-scan-verdict-cache.repository.ts:40` 仅 lookup+upsert，TTL 只是读取 cutoff） | P1 | live | 持 security-evaluation 读权限者（需被扫仓库含硬编码密钥） | fixed（`734541b` + `19531cd`；宿主 `4106b87`）：manifest 只留 path/language/bytes/revision/contentHash/truncated；摘录入 `SecurityEvaluationCodeScanFileExcerpt`，键 `(subjectId, contentHash)`（collect 无 runId，内容寻址使同内容跨 run 复用、旧 run 详情仍读到其所判内容）；判定从该表读，缺失 fail-closed；详情读行存在时回填 excerpt，过期回落 hash + truncated；`SecurityEvaluationRetentionService.pruneExpired()` 物理删除 90 天前摘录与到期 VerdictCache 行，宿主每日扫描任务先调用。ADR-054 条款 6/7 已修订；PG migration `20261110010000_security_evaluation_code_scan_file_excerpt` |
| R33-04 | newbie-modules | TOTP `twoFactorSecret` 明文存储（`account/prisma/schema.prisma:39`，`two-factor.service.ts:255` 直读），未获 R20-11 同等 seal 待遇；DB 读即全员 2FA 失效 | P2 | live | DB 读取者 | fixed（`c1bb87b`；宿主 `0cfa154`）：`security/token/token.service.ts` 增 `SealedDomain`（`refresh-token`/`totp-secret`），`sealTotpSecret/openTotpSecret` 与 `sealToken/openSealedToken` 共用 GCM 封装但密钥域分离、密文互不可开；`two-factor.service.ts` 四个读写点（setup 重绑校验、enable 提升、disable、consumeMfaChallenge）改为先开再验，`enable` 直接把已封缄 pending 值原样提升；未封缄/损坏值 fail-closed（抛错，不回落明文）。宿主新增一次回填 `npm run seal:totp-secrets`（幂等，v1 四段判定跳过）。token 测试 +5（往返、不可互换、篡改/错钥/畸形拒绝），two-factor 测试 5 pass |
| R33-05 | newbie-modules | 登录审计契约测试弱化：`account/auth/login-audit-coverage.test.ts:61` `SUCCESS_SESSION_PATTERN=/sessionService\.generate\(/` 匹配不到现行 `auth.service.ts:164` 的 `generateWithTransaction`（检查空转）；`login-by-totp.controller.ts` 不在 `LOGIN_ENTRY_FILES`（其拒绝分支已人工核实逐条审计，但未被契约钉住） | P2 | source | 关键路径门禁 | fixed（`734541b`）：正则改 `generate(?:WithTransaction)?\(`，TOTP 入口纳入 `LOGIN_ENTRY_FILES`；29 pass |
| R33-09 | newbie-modules | `membership/membership.service.ts:13-15` 卡号 Math.random（约 10k 空间仅查重）；registry 独有，未装配 | P3 | source | 采用该模块者 | open |

**2026-11-10 订正（R33-01 读面口径）**：`security-evaluation.controller.ts:198-282` 复核——详情接口只返回与 finding 匹配的 manifest 条目（`matchEvidence`：`item.summary === metadata.path` 或 id ∈ `evidenceRefs`），`:278` 原样下发 `payload.excerpt`，权限 `List EvaluationFinding`（`:199`）；不是「全部 200 个文件原样返回」。留存面与判定输入面不变：`evidence/security-evaluation-evidence.provider.ts:316` 为每个扫描文件写摘录 → `evaluation/evaluation-result.service.ts:98` 整体落库；`judgment/code-scan/security-evaluation-code-scan.mechanism.ts:204-215,298` 以该摘录构造 LLM 请求；`security-evaluation.dto.ts:390` 公开 payload 形状。故「只为命中文件留存摘录」需在判定完成后裁剪（判定前 findings 尚不存在），会损失判定输入的完整归档；替代形态是摘录独立表 + 保留期。

反驳轮误报剔除（registry 相关）：「frontend-monitor appKey 用 Math.random 生成致 ingest 凭证可预测」REFUTED——appKey 是公开分区键（`shared/utils.ts:3-7` 注释明示），ingest 由 `@InstallationAuth` 校验 token（`installation.guard.ts:72-83`），真凭证为 `installation-credential.ts:17-19` `crypto.randomUUID()` 存 SHA-256 哈希。分层规则复核：round30 对 9 处 ForbiddenException 的合规裁决维持（防枚举/执行层设计）；`organization/membership.service.ts` role 检查属字面违反但该模块未装配，记观察。

## round34（2026-11-10，scope=`workspace` 中的 registry 相关条目）

报告（主仓 devbie）：`devbie/.trae/documents/reviews/expert-review-2026-11-10-round34.md`。收工锚点：本仓 `bd9e22a`，工作树干净；装配面 nightwatch-backend `0cfa154`，34/34 模块 `diff -rq` 零内容差异（唯一差异为 `aws-secrets-manager` 的 registry 独有 `prisma/`、`sst/`）。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R34-02 | newbie-modules | R33-01 部分闭合：LLM 产出 `title`/`detail` 原样入库（`packages/modules/evaluation/evaluation-finding.service.ts:257-258`，同写面 `:300-301`；来源 `judgment/code-scan/security-evaluation-code-scan.mechanism.ts:112-129`，提示词 `:301-311` 携带源码摘录）；`grep evaluationFinding.delete` 零处；`security-evaluation-retention.service.ts:30-35` 只清 verdict cache 与 excerpts | P2 | live | 持 `List EvaluationFinding` 者 | fixed（2026-11-19：round60 复核订正——模块早有 `suppressFinding`/`reopenFinding`（强制 note、写 `suppressedAt`/`suppressedBy`，软忽略可恢复），此前"无删除/忽略路径"不成立；缺口在前端未暴露。本轮在 `security-evaluation/page.tsx` 发现表接入"忽略/恢复"操作与强制原因弹窗，SUPPRESSED 行保留可审计、可恢复） |
| R34-03 | newbie-modules | TOTP 封缄密钥无 keyId/轮换：`security/token/token.service.ts:255-260`（派生行 `:257`）取 `userRefresh.secret \|\| defaultSecret`，信封固定 `v1` 四段（`:213-224`、`:239-242`）；`account/modules/two-factor/two-factor.service.ts:119`（`setup` `:55` 同型）解封为实参求值、早于 `:145-161` 密码比对，解封失败即 401，用户无法凭密码关闭 TOTP；env 默认全空（`security/newbie.module.json:27-29`） | P2 | live | 运维轮换 secret → 全体 TOTP 用户 | open |
| R34-05 | newbie-modules | 登录审计契约测试仍可静默空转：`account/auth/login-audit-coverage.test.ts:104/:113` 均 `if (!SUCCESS_SESSION_PATTERN.test(content)) return;`；逐文件实测 9 个 `LOGIN_ENTRY_FILES` 仅 `auth.service.ts` 命中 1 次；`:106` 全文匹配不保证审计早于 mint | P2 | source | 关键路径门禁 | fixed（`login-audit-coverage.test.ts` 新增 `DIRECT_MINT_FILES` 显式点名 + mint 状态双向断言：声明必命 mint、未声明不得 mint；审计断言改为「mint 后 60 行内」、TOTP gate 断言「mint 前 60 行内」——审计本就在签发之后，故以邻近性+方向表达原意） |
| R34-11 | newbie-modules | `evidence/security-evaluation-code-scan-excerpt.service.ts:45-53` `load` 无读侧 cutoff，保留语义仅靠每日 cron；宿主 `src/modules/job-scheduler/scheduler/scheduled-job.ts:28-38` 在 `onModuleInit` 把 `isEnabled` 交给 DB 声明，可停用 | P3 | live | — | open |
| R34-18 | newbie-modules | `.trae/documents/expert-review-2026-11-10-round31.md` 为根部残留旧副本（与 `reviews/` 同名文件 `diff` 不一致） | P3 | docs | 任何人引档 | fixed（复核发现根部文件并非旧副本，而是同日 15:16–16:30 另一份评审的唯一副本；已移入 `reviews/expert-review-2026-11-10-security-evaluation-filters.md` 保留内容，round31 台账指针改为 `reviews/` 路径） |
| R34-19 | newbie-modules | `.github/workflows/ci.yml:36` 钉 `@devbie/newbie-cli@1.18.0`，源码已 1.20.0，门禁实际跑旧规则 | P3 | source | 门禁 | fixed（ci.yml 钉版本改 1.20.0，与 devbie `packages/newbie-cli` 源码一致） |
| R33-09 | newbie-modules | `membership/membership.service.ts:13-16` 卡号 `"9"+a+a+b` Math.random（10⁴ 空间仅查重）；registry 独有，未装配 | P3 | source | 采用该模块者 | open（重验仍存在） |

反驳轮（本轮）：C2（封缄密钥无轮换 + disable 解封早于密码校验）CONFIRMED；C4（finding 文本无掩码无保留期）CONFIRMED；C3（历史 manifest 明文可读，属宿主+registry 同源，登记在 devbie R34-01）CONFIRMED。R33-04 封缄实现本身重验通过：四个读写点全部经解封、序列化层删除秘密字段、域分离密文互不可开、fail-closed 无明文回落。


round34 复核（2026-11-10 23:58–00:05，主仓报告 `devbie/.trae/documents/reviews/expert-review-2026-11-10-round34-verify.md`）：registry 侧 open 条目（R34-02/03/05/11/18/19、R33-09）逐条按最新树重新取证，全部成立、维持 open，无升降级；R33-07 仍 open（curl 再查 `0.0.0-stage` deprecated=None，另 `style-guide@0.0.0-stage` 同型未 deprecated）；本仓装配面复核 34/34、`diff -rq` 仍仅 `aws-secrets-manager` 的 registry 独有 `prisma/`+`sst/`（预期排除项）。

## round36（2026-11-11，scope=`modules: [copilot]`）

报告：`newbie-modules/.trae/documents/reviews/expert-review-2026-11-11-round36.md`。锚点：newbie-modules `8cbc60f`（干净）、nightwatch-backend `2c4212a`（干净）、nightwatch-frontend `4c25111`（dirty 4 文件均在 iam 域，非被审域）；copilot 装配 `diff -rq` 零差异。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R36-01 | newbie-modules + nightwatch-backend | copilot 工具级动作不入平台审计库：`grep AuditService src/application/copilot` 与 `grep -ri audit src/modules/task-management` 均 0 命中；audit 模块仅 HTTP 信封级拦截器（`audit/http-access.interceptor.ts`）；kernel 审计缝只写 stdout JSON（`copilot/observability/copilot-audit.logger.ts:14-16`），audit-logs 页查不到 create/update/delete_task 及确认决策 | P1 | live | 任意登录用户 | fixed（2026-11-11 nightwatch-backend `dec9b31`：CopilotAuditLogger 桥接 AuditLogService，event 域 `copilot.*`，detail 带 conversationId/requestId/transport；kernel 增 transport 字段 + ipAddress/userAgent，registry `17329b3` 同步 kernel 4 文件。**不是所有交流内容都入库**——只存结构化执行事件（model_call / skill_call / confirmation.required / confirmation.resolved），聊天原文和密钥永不入审计库；脱敏由 kernel 已有的 redaction + length-bounded summary 保障） |
| R36-02 | nightwatch-backend | `/security-evaluation` 推荐提示词引用不存在的 project 上下文（`transports/web/chat-recommended-prompts.ts:91-98` 两条「for this project」；`route-context.ts:19-21` 明示该页无 project 段） | P2 | live | 该页访客 | fixed（nightwatch-backend `69c2011`：提示词改「across all projects」+ `chat-recommended-prompts.test.ts` 回归 pin） |
| R36-03 | nightwatch-backend | 读覆盖缺口：14 个 dashboard 页面中 11 个无路由上下文（fallback General）；17 个 skill 仅覆盖 7 域，security-evaluation 本体/work-evaluation/audit 查询/backups/job-scheduler/event-emitter/iam/jdy/llm-models/lark-bindings 等域无查询 skill | P2 | live | 全体用户 | fixed（11 页路由上下文：nightwatch-frontend `4b8584a` + nightwatch-backend `69c2011`；只读 skill 十域：security-evaluation `377a05f`、audit-logs `2e0cae8`、llm-models `5b71c84`、job-scheduler `e31befb`、backups `4fdd54d`、work-evaluation `2cc074d`、event-emitter `2bbc3d3`、iam `e6ce03b`、lark-bindings `e890b05`、jdy `635fdea`） |
| R36-04 | nightwatch-backend | 写覆盖缺口：`access: "write"` 仅 3 个且全在 task 域；项目 CRUD、应用绑定、通知规则、调度启停、LLM scope 绑定、评估触发、lark 绑定管理等平台写面 copilot 均不可执行 | P2 | live | 全体用户 | open |
| R36-05 | newbie-modules + nightwatch-frontend | 会话不持久：内存 30min TTL（`kernel/conversation-store.ts:15-27`）+ 前端 `useState` 仅存 conversationId（`use-copilot-chat.ts:99`），刷新/重启即丢；无会话列表/历史 UI、无反馈按钮 | P2 | live | 全体用户 | open |
| R36-06 | nightwatch-backend | 双 AI 管线并存不互通：`application/analysis/analysis.controller.ts` `/analysis/chat` 独立 SSE 协议/model scope/提示词体系 vs copilot kernel；合并与否需 ADR | P2 | live | 架构层 | resolved（2026-11-11 架构层拍板：**暂不合并**。analysis/chat 是 ClickHouse 双提示词数据分析师管线（`prompt-builder.ts`：SQL 生成 + 后置洞察），严格 project-scope + 专用 SSE 事件（text-token/block/analysis-token），与 copilot kernel 定位（通用运维+平台只读/有限写 + 多 transport）不同。未来 copilot 自行发展监控/分析类读技能（监控查询、错误聚合等）**允许**，但不复用 analysis 管线；如需统一入口或复用其 SQL 生成能力，另开 ADR 再议 |
| R36-07 | nightwatch-backend | prompt-sections 仅 backend/frontend monitoring 两域（`ls prompt-sections/` 2 文件），其余功能域无领域知识注入 | P2 | live | 全体用户 | fixed（随 R36-03 各域 skill 同提交落地 10 个领域 prompt-section（security-evaluation/audit-log/llm/job-scheduler/backups/event-emitter/iam/lark-bindings/jdy/work-evaluation），均注册进 AgentRunner 工厂数组；现 prompt-sections 共 12  providers） |

反驳轮（本轮）：「@RequireOwner 等于无鉴权」REFUTED（self-by-token 构造成立，逐技能授权在 skill 内）；「task 写技能无权限检查」REFUTED（项目可见性过滤 + 服务层 forbidden + 全量确认门）；「/security-evaluation 页完全无 skill」REFUTED（aws/dependency 4 个 skill 声明该页路由）。本轮为静态评审，未跑 tsc/测试。

## round39（2026-11-13，scope=`modules: [notification-center]`）

报告：`newbie-modules/.trae/documents/reviews/expert-review-2026-11-13-round39.md`。锚点：newbie-modules `60b2a20`（干净）、nightwatch-backend `8d67da2`（干净）、nightwatch-frontend `b271eb6`（dirty 8 文件均在 3D 全景域，非被审域）；装配面 `diff -rq` 零差异；门禁 20/20 单测、backend `tsc`、三端 prettier 全绿。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R39-01 | newbie-modules + nightwatch-backend | ADR-062 的 firing/recovered 配对在真实调用方失效：Alert 键为 `(notificationKey, fingerprint)`（`prisma/schema.prisma:189`、`notification-center.service.ts:232-238`），而 url-check/heartbeat 的恢复用不同 notificationKey 与 dedupKey（`url-check-alerts.notifications.service.ts:38-55`/`:73-92`、`heartbeat-offline.notification.ts:16`/`heartbeat-recovered.notification.ts:21`）→ 恢复新建 Alert 并命中默认恢复规则，被 suppress 的 firing 其恢复仍推送，违背 ADR-062 `:86`/`:135` | P1 | live | 常规事件触发 | fixed（ADR-064：fingerprint 单列唯一 + `alertKey` 显式配对；url-check/heartbeat 两侧已传同值，见 `expert-review-2026-11-14-round40.md`） |
| R39-02 | newbie-modules + nightwatch-backend | 全局告警控制面（静默/投递规则/中心开关/广播）对默认 MEMBER 全量开放：`Notifications` 组命名空间派生全部模型动作（`prisma/seeds/permission-groups.ts:210-216`），MEMBER 继承该组（`:429-441`）；任一成员可开匹配一切的静默、删规则（`notification-center.controller.ts:216-218`/`:234-236`）、关推送（`:157-158`）、`POST /notifications` 向全员广播任意模板上下文（`:57-58`） | P1 | live | MEMBER（默认组织成员） | withdrawn（2026-11-14 用户确认信任 MEMBER：运维面整体保留给默认成员，不拆组、不写 ADR-044） |
| R39-03 | newbie-modules | Alert 唯一键不含 projectId：`@@unique([notificationKey, fingerprint])`（`prisma/schema.prisma:189`）+ fingerprint 默认 notificationKey（`notification-center.service.ts:234`），不传 dedupKey 的调用方（`task-status-changed.notifications.service.ts:45-55` 传 projectId）让所有项目共用一行 Alert，projectId/severity 被覆盖、裁决永久冻结，带 projectIds 条件的规则跨项目误用 | P1 | live | 常规事件触发 | fixed（fingerprint 带 projectId 前缀，唯一键收窄为 `@@unique([fingerprint])`，ADR-064） |
| R39-04 | newbie-modules | `NotificationDeliveryAttempt.silenceId` 无外键（`prisma/schema.prisma:210`/`:225-236`），`notification-silence.service.ts:105-107` 直接删除 → 已抑制的投递审计指向不存在的静默行 | P2 | live | 持 Delete 权限者 | fixed（`silenceId` 加 relation + `onDelete: Restrict`，删除路由整体移除，只能 end；迁移 `20261114003000_alert_fingerprint_unique_silence_restrict`） |
| R39-05 | newbie-modules | `comment` 仅 Swagger `maxLength: 512`，无 `@MaxLength`（`notification-center.dto.ts:491-494`/`:513-516`），列 `VarChar(512)`（schema `:230`）→ 超长 500 而非 400 | P2 | live | 持 Create/Update 权限者 | fixed（`@MaxLength(512)`） |
| R39-06 | newbie-modules | `simulate({recordId})` 的 `labelsFromRecord` 无项目可见性校验（`notification-delivery-rule.service.ts:234-241`），与 `getDeliveryAttempt`（`notification-center.service.ts:678-685`）不一致 | P2 | live | 持 List 权限者 + 已知 record UUID | fixed（`labelsFromRecord` 增加 visibleProjectIds 校验） |
| R39-07 | nightwatch-frontend | 静默卡只能从现在开始（`silence-card.tsx:107` 仅传 endsAt；服务端 `notification-silence.service.ts:52` 支持 startsAt），列表却渲染 `scheduled`（`:154-158`） | P2 | live | 设置页访客 | fixed（表单补 `startsAt` 输入，默认当前时间） |
| R39-08 | newbie-modules + nightwatch-frontend | 后端允许绝对 http(s) 链接（`notification-center.service.ts:53-66`），前端谓词仅站内路径（`use-open-notification.ts:23-24`）→ 按钮可见但点击无跳转 | P2 | live | 全体用户 | fixed（`openNotificationLink` 统一内外部跳转） |
| R39-09 | newbie-modules | dedup 竞态兜底 `recordId = existing?.id ?? ""`（`notification-center.service.ts:293`）返回空 id + `deduplicated: true` | P2 | live | 并发投递 | fixed（P2002 后重查；竞态行已被删改抛 `ConflictException`，不再返回空 id） |
| R39-10 | newbie-modules | `getOrCreateCenterSetting` 先查后建无 P2002 兜底（`notification-center.service.ts:567-580`），首次并发投递可能 500 | P2 | live | 首次并发 | fixed（`create` 捕获 `PG_UNIQUE_VIOLATION` 后重查单例行，非唯一冲突继续抛出） |
| R39-11 | newbie-modules | `NotificationAlert` 无 TTL/自动 resolved（schema `:164-190`、`upsertAlert` `:402`），永久 firing 的告警裁决永不重算——inhibition 暂缓的同一前置（`devbie/.trae/documents/backlog.md:84`） | P2 | live | 常规事件 | fixed（2026-11-19 工作树：新增 `POST /alert-center/alerts/:id/close` → `AlertCenterService.close`（原因 + actor 入审计，静默关闭、不发"已恢复"），并加 `closeByKey` 供 producer 删除场景；不做 TTL 自动 resolve——触发方不再上报不能证明问题消失，用户裁决） |
| R39-12 | newbie-modules | 模拟器 `runtimeReason` 只判静默（`notification-delivery-rule.service.ts:217-229`），忽略 channel-off/subscription-off/no-port，可能给出「会推送」的错误结论 | P2 | live | 设置页访客 | fixed（2026-11-19 工作树：`NotificationCenterService.simulateDelivery` 在规则判定后补运行时闸门（subscription-off / channel-off / no-port，且 channel-off 仅 system 域），`delivered` 改为"规则放行且无运行时拦截"；controller 改走 center；`notification-center.service.test.ts` 两例） |

反驳轮（本轮）：「恢复永远新建 Alert」原句被收窄（同键场景复合唯一键确实复用，单测 `:227-233`；生产调用方全部不同键，故结论按真实调用方成立）；「静默拦截站内记录」「项目轨道忽略 channel-off 是缺陷」「`//`/`/\\` 链接绕过」「设置端点缺鉴权」「前端直接渲染 link href」均 REFUTED，理由见报告 §7。

## round40（2026-11-14，plan scope：R39-01/R39-02 方案 vs ADR-062/063）

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R40-01 | newbie-modules | `prisma/schema.prisma:167-169` 注释仍称 fingerprint 缺省为 notificationKey，与 R39-03 已落地的 `projectId:dedupKey` 漂移；`alertKey` 落地后需再次更新 | P2 | live | 文档 | fixed（注释改为 `projectId:alertKey ?? dedupKey ?? notificationKey` 全回退链，含长值 sha256 截断说明；ADR-064 同口径） |
| R40-02 | newbie-modules | ADR-063:90「新增静默 CRUD」与 R39-04 的「被引用静默删除返回 409」有字面偏差，需增补删除语义 | P2 | live | 文档 | fixed（ADR-063:90 改为「创建 / 查询 / 结束接口（不提供删除：已产生投递记录的窗口只能提前结束）」） |

方案判定（详见 `reviews/expert-review-2026-11-14-round40.md`）：C2 与 ADR-062:86「由数据模型保证」矛盾（`findFirst` 方案下唯一键不再承担配对）；C6 与 ADR-043:19/42 的 MEMBER 绑定规则矛盾；C8 不成立（用现有 `useCanSee` 精确匹配即可，无需新 hook）；C10 不成立（需 newbie-modules ADR-064 + nightwatch-backend ADR-044 两份）。

落地结论（2026-11-14）：C2 以「唯一键收窄为 `@@unique([fingerprint])` + `alertKey` 显式配对」消解（ADR-064），ADR-062:86 字面不变；C6/C8/C10 随 R39-02 withdrawn 整体作废（用户确认信任 MEMBER，不拆权限组、不写 ADR-044、前端不加门禁）。

## round41（2026-11-14，module scope：`notification-center`）

报告：`newbie-modules/.trae/documents/reviews/expert-review-2026-11-14-round41.md`。锚点：newbie-modules `0b7c416`（干净）、nightwatch-backend `d723247`（干净）、nightwatch-frontend `09e74e6`（dirty 9 文件均在 3D 全景/docs 域，非被审域）；装配面与 `prisma/models` `diff` 零差异；门禁 24/24 单测、backend `tsc` exit 0、22 个端点和 controller 一致。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R41-01 | newbie-modules | `upsertAlert` 先查后建无 P2002 兜底（`notification-center.service.ts:424-437`）：同 fingerprint 首次并发投递一路 500；与 R39-10 同类 | P2 | live | 首次并发 | fixed（`create` 捕获 P2002 后重读 winner 行并沿该行 update；单测「a delivery that loses the first-alert insert race...」） |
| R41-02 | newbie-modules + nightwatch-frontend | `cancel()` 对 `startsAt` 在未来的窗口写 `endsAt=now`（`notification-silence.service.ts:91-102`，不重跑 `assertWindow`），产生 `endsAt<startsAt`；startsAt 前列表显示 scheduled、重复 cancel 空转却提示成功；无错误静默、可经 PUT 自愈 | P2 | live | MEMBER/ADMIN | fixed（未开始窗口的 `startsAt` 一并压到 `now`，不再写出反向窗口；scheduled/active 两条单测） |
| R41-03 | newbie-modules | `update()` 可改写已被 `NotificationDeliveryAttempt.silenceId` 引用的窗口（`notification-silence.service.ts:67-85`，attempt 无窗口快照），绕过 ADR-063:90「已产生投递记录的窗口只能提前结束」；Restrict 只封删除不封改写 | P2 | live | MEMBER/ADMIN | fixed（存在 attempt 时冻结 condition/startsAt，`endsAt` 仅可前移；四条单测） |
| R41-04 | newbie-modules | HTTP `NotifyDto` 未暴露 `alertKey`（及 `status`/`recoveredAt`）（`notification-center.dto.ts:75-105`），HTTP 投递无法配对或产生 recovery；当前无 HTTP 消费者，属契约悬空 | P2 | artifact | 持 Create 权限者（无现存调用方） | fixed（DTO 增 `alertKey`/`status`/`recoveredAt`，controller 将 ISO 串转 Date；apits 重新生成 api.ts +12 行；README 同步） |
| R41-05 | newbie-modules | README:10 的 fingerprint 构造仍写「project id + deduplication key，回退 notification key」，漏 `alertKey`，与 ADR-064/schema/实现漂移 | P2 | docs | 文档 | fixed（README 改为 project id + alertKey → dedupKey → notificationKey 全回退链） |
| R41-06 | newbie-modules | ADR-064 背景把复合唯一键归因给 ADR-062，但 ADR-062 全文无 fingerprint（`grep` 取证），复合键实际来自 schema | P2 | docs | 文档 | fixed（背景改为「上一轮落地时 schema 用复合键」，并注明 ADR-062 §4 只声明配对保证） |
| R41-07 | newbie-modules | `NotifyDto` 的 `link`/`deduplicationKey`/`notificationKey` 无长度上界，DB VarChar 溢出触发 P2000 → 500（宿主无 Prisma 异常过滤器） | P2 | live | 持 Create 权限者 | fixed（`notificationKey` 100 / `link` 512 / `deduplicationKey` 255，与 VarChar 对齐） |
| R41-08 | newbie-modules | fingerprint 唯一索引迁移无去重前置步骤（`20261114003000.../migration.sql`），其它消费仓若已有重复 fingerprint 会迁移失败；本宿主已成功应用 | P2 | ops | 其它消费仓 | fixed（迁移已应用，改文件会触发 Prisma checksum 不符，故走文档：README「Upgrading」要求升级前清空 `NotificationAlert`，说明 `alertId` 为 `SetNull`） |

反驳轮（本轮）：R41-02 初判「永久卡死、完全不可编辑、会产生错误静默」被推翻，保留不变量破坏与 scheduled 显示，降为 P2；R41-03/R41-04 结论成立，R41-04 定性收窄为「契约悬空、无现存消费者」。已核验通过：装配零差异、fingerprint 含 projectId 前缀、宿主 url-check/heartbeat 两侧 alertKey 一致、删除链彻底移除、Restrict 生效、读面可见性、写面归属、并发兜底（R39-09/10）、链接安全第二向量、端点计数一致。R39-11/R39-12 仍 open；R40-03/04 withdrawn。

## round46（2026-11-14，plan scope：ADR-066 / ADR-044 采纳后复评）

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R46-01 | newbie-modules | 路径角色词汇表未进入契约与影响清单：ADR-066 §1:40 只举例 `auth.login` / `auth.otp-request` / `api.session`，无导出常量、无入口校验、§影响（`:160-168`）自称穷举也未列；`Grep 'auth\.login|otp-request|api\.session|PATH_ROLE|pathRole'` 在 `packages/modules` 仅 4 条命中且全属 audit 模块 | P1 | docs | 读者/实现者 | open |
| R46-02 | newbie-modules | OTP 占位邮箱与「禁止向非受控地址发信」互斥：ADR-066 §2:56-60 允许「占位值（如一次性邮箱格式的字符串）」又禁止「向非受控地址发信」，`web-behavior` 的 OTP 场景（§6:134）必然触发生信，实现者只能违反其一 | P1 | docs | 读者/实现者 | open |
| R46-04 | newbie-modules | fingerprint 主张两处失实：字段名应为 `criterionKey`（非 `criteriaId`）；「三份 helper 均为 `sha256(parts.join("\u0000"))`」不成立——`judgment/dependency/security-evaluation-dependency.identity.ts:26-28` 返回 `${npm}:${name}:${vulnId}`、`judgment/aws-config/security-evaluation-aws-config.identity.ts:18-20` 返回 `aws:${criterionKey}:${resourceKey}`，仅 `judgment/code-scan/security-evaluation-code-scan.identity.ts:25-29` 为 sha256 | P2 | docs | 读者 | open |
| R46-05 | newbie-modules / nightwatch-backend | origin 归一化「在写入前执行」未指定执行侧（registry `ingest()` 还是宿主入库），跨宿主归一化可能不一致 | P2 | docs | 读者 | open |
| R46-06 | newbie-modules | 缺路径角色时「记为未配置目标并跳过」未指向 skeleton 的 `EvidenceCollection.skipped` 契约（要求 note + item ids），实现者可静默过滤 criteria | P2 | docs | 读者 | open |
| R46-07 | newbie-modules / nightwatch-backend | 「模块只定义观测数据形状与预算上限」与 §3 接口、§影响第 2 项不符（无预算常量），ADR-044 §3 又给了宿主预算 → 两个权威源 | P2 | docs | 读者 | open |
| R46-11 | newbie-modules | §2:53 判定对象列出 cookie 标志、证书链、`Server` 头，但 §4 规则表 11 行无对应规则，`:112` 只把证书过期/链不完整列为待定举例，cookie 与 `Server` 完全未提 | P2 | docs | 读者 | open |
| R46-12 | newbie-modules / nightwatch-backend | 跨仓 `file:line` 仍不可定位（R45-08 残留）：ADR-066 的 `evaluation.prisma:56-64` 未标仓（实为 `nightwatch-backend/prisma/models/evaluation.prisma`）；ADR-044 的 `job.ts:20-25` 文件不存在（实为 `security-evaluation.scan.job.ts`） | P2 | docs | 读者 | open |

结论：ADR-066 **有条件通过**——消掉 R46-01 / R46-02，并改准 R46-04 后可进入 P0；其余 P2 随对应阶段落地。
主张判定与命令出处见 `nightwatch-backend/.trae/documents/reviews/expert-review-2026-11-14-round46-adr066-adr044.md`。

## round47（2026-11-14，module scope：notification-center / alert-center / job-scheduler / event-emitter）

报告：`.trae/documents/reviews/expert-review-2026-11-14-round47-alert-notification-job-event.md`。锚点：newbie-modules `100b13a`（dirty 1：本台账）、nightwatch-backend `6f91e0f`（4 个未跟踪项均非被审域）；四模块装配 `diff -rq` 零差异；59/59 单测通过。宿主侧条目（R47-07..11）见 `nightwatch-backend/.trae/documents/findings.md`。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R47-01 | newbie-modules + nightwatch-backend | `resolve()` 只按含 scope 的 fingerprint 命中，producer 被迫用 `listFiringAlerts`（上限 500、`createdAt asc`）全源扫描恢复；某源 firing 超 500 后最新告警永不 resolve、提醒无限重复。宿主 job 成功侧每事件扫一次（≈8,524 次/天），而 job 源专用、`alertKey` 已知，扫描本可省略（`alert-center.service.ts:236-243,332-345`；`job-failure-notifications.service.ts:63-78`） | P2 | live / latent | 自动路径 | fixed |
| R47-02 | newbie-modules | `dispatchDueReminders` 先条件 claim 后 deliver，`deliver` 内部吞异常；投递失败仍消耗本次提醒（`nextNotificationAt` 前移、`reminderCount+1`）并把 `dispatched` 计为成功（`:297-317,471-487`；探针：notify 抛错返回 `{dispatched:1}`） | P2 | live | 任意投递失败 | fixed |
| R47-03 | newbie-modules | 重入守卫的 `skipped` 不 emit 事件，全仓无 stale `running` reconcile；handler 永久挂起后每次触发只写 skipped，告警链永不触发（`job-scheduler.service.ts:281-294`） | P2 | live | handler 卡死 | fixed |
| R47-04 | newbie-modules | `JobRun` 无保留期（≈8,524 行/天、≈311 万/年），`NotificationRecord` / `NotificationDeliveryAttempt` 亦无清理；仅 `eventEmission` 有 30 天摊还清理，同一条「运行→事件→通知」链三表寿命不一致 | P2 | live | 运行时长线性 | fixed |
| R47-05 | newbie-modules | `EventEmission` 全量保存 payload（无脱敏/无大小上限）并保留 30 天；`module/event-emitter` 缺省授予全部动词、MEMBER 被绑定，任一成员可读 job error、url-check 目标 URL 等上下文（`event-emitter.service.ts:125-145`；`permission-groups.ts:229-236,457-459`） | P2 | live | 任意 MEMBER | partial (payload capped; read access kept by decision) |
| R47-06 | newbie-modules + nightwatch-backend | notification severity 词表派生自 `evaluation`（`notification-center.constants.ts:1-8`），alert 域另立 union（`alert-center.constants.ts:9`）；宿主 adapter 无校验 cast（`alert-notification.adapter.ts:60`），词表漂移时 `notify()` 抛 400 又被 `deliver` 吞掉 → 通知静默丢失 | P2 | artifact | 词表演化 | fixed |
| R47-12 | newbie-modules | 启动回收 `failStuckRuns` 挂在 `onApplicationBootstrap`，而 Nest 按模块注册顺序 await 各钩子、`@nestjs/event-emitter` 在自己的钩子里才挂载 `@OnEvent`；job-scheduler 模块排在 event-emitter 之前，emit 落到零监听器且不报错 → 重启时被收敛的卡死 run 只标 `failed`，无告警、无通知（运行时冒烟实测：`Alert` 表为空且日志无错） | P2 | live | 进程重启 | fixed |

修复：R47-01/02/03/04/06 已修复，提交 `94f8d6b`（R47-01 / R47-06 的宿主半边随 nightwatch-backend `f97f92e`）。R47-05 按决策只做 payload 上限与截断，`EventEmission` 的 MEMBER 读权限保留。三张审计表的保留期默认值统一为 90 天。

R47-12 为 2026-11-14 运行时冒烟新发现，随 `46624cf` 修复（宿主半边 `4942942`）：回收改到启动后首个 `reconcile` tick 执行，同时保证下游通知声明已就绪；ADR-067 增补已同步改写。宿主机实测重启后 30s 内 `Marked stuck run … as failed`、告警 `firing`、通知 `🟠 Job failed: …`，下一秒调度成功即 `resolved` 并追加 `🟢 Job recovered`。

误报剔除：`raise()` 重入分支不写 `lastSeenAt` —— 被 `Alert.lastSeenAt @updatedAt`（`alert-center/prisma/schema.prisma:45`）反驳，撤销；`evaluation.run-failed` 无监听方 —— 已被 `security-evaluation-notifications.service.ts` 的 `events.on(...)` 推翻，撤销。正面不变量与命令出处见报告 §2/§8。


## round48（2026-11-14，plan scope：本会话改动批次）

报告：`.trae/documents/reviews/expert-review-2026-11-14-round48-session-changes.md`。锚点：newbie-modules `ec91dc6`（0 dirty）、nightwatch-backend `4942942`（3 个未跟踪项均非被审域）；四模块装配 `diff -rq` 零差异；consumer 全量 1386/1386 单测；两仓 format / eslint / `modules lint` 全绿。宿主侧部署条目（R48-03）见 `nightwatch-backend/.trae/documents/findings.md`。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R48-01 | newbie-modules | 启动回收是一次性的（`startupRecoveryDone`），且只收 `startedAt` 已超阈值的行；重启时低于阈值的孤儿 `running` 行在**本次生命周期内**不再被扫描（重入守卫的 `failStuckRuns(scheduleId)` 只在同进程 key 在飞时命中），只能等下一次进程重启（届时已超阈值）兜住，或 90 天后被 `pruneExpiredRuns` 静默删除。ADR-067:108-110 的「本次生命周期内被标为 failed」与 README 第 7 条 "once at boot for rows a previous process left behind" 只对首个 tick 时已超阈值的行成立（`job-scheduler.service.ts:101-129,334-358,449-516`；探针复现：5 分钟行过首个 tick 后改为 45 分钟，后续触发与二次 sweep 均不改状态） | P2 | live | 进程重启 + 阈值窗口 | fixed |
| R48-02 | newbie-modules | `pruneExpiredRuns` 按 `startedAt < cutoff` 删除，但 `JobRun` 只有 `@@index([scheduleId, startedAt])`，非前导列 range 无法索引扫描；90 天保留期下峰值约 76 万行，每小时一次全表/全索引扫描（`job-scheduler.service.ts:501-516`；`job-scheduler/prisma/schema.prisma:48`） | P2 | source | 运行时长线性 | accepted（决策见 ADR-067 增补 §2：表体积被保留期钉住，顺序扫描代价可忽略；日运行量约 8 万条/天时随下一次表结构变更补索引） |
| R48-04 | newbie-modules | 本轮修复缺回归测试指针：`pruneExpiredRuns`、「标 failed 后 handler 迟到返回改写成 success」、宿主 adapter 的非法 severity 降级分支均无用例（`job-scheduler.service.test.ts` 3 条；`alert-notification.adapter.test.ts` 无 unknown/invalid 断言），台账 R47-04 状态列无回归指针（`job-scheduler.service.test.ts:109-141`；ADR-067:115-117） | P2 | source | 维护期 | fixed |

修复（同一提交）：R48-01 删掉 `startupRecoveryDone`，回收改为每个 `reconcile` tick 执行（`sweepStuckRuns`），ADR-067 增补段与 README 第 7 条同步改写；回归指针——`job-scheduler.service.test.ts` 的 "the sweep closes an orphan once it crosses the threshold on a later tick"（R48-01）、"runs older than the retention window are pruned"（R47-04/保留期）、"a run closed as stuck is rewritten to success when its handler finally returns"（ADR-067 迟到完成）、`alert-notification.adapter.test.ts` 的 "an unknown severity is kept in-app…"（R47-06 降级分支）。

## round50（2026-11-15，module scope：`alert-center`，source definitions 批次）

报告：`.trae/documents/reviews/expert-review-2026-11-15-round50-alert-center-definitions.md`。锚点：newbie-modules `64f2c3f`（0 dirty）、nightwatch-backend `554379a`（20 dirty，全为并行会话 security-evaluation 在途）、nightwatch-frontend `045b696`（5 dirty，同上）；装配 `diff -rq` 零差异；后端 tsc/eslint/22 单测、前端 tsc 全绿。本轮无 P0/P1，全部为 static 级 P2。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R50-01 | newbie-modules + nightwatch-backend | `definitions` 与 producer 的 alertKey 无任何运行时/编译期绑定：registry 只校验结构（`alert-source-registry.service.ts:56-87`），`raise()` 不查 definitions（`alert-center.service.ts:136-150`），而 README 宣称列出“真正发出的生命周期”（`README.md:9`）；9 个 producer 的 alertKey 形态与声明键无对应关系，source key 另有两处裸字面量重复（`url-check.alert.ts:32,59`；`heartbeat-offline.alert.ts:43,70,92`） | P2 | source / live | 自动路径 | open |
| R50-02 | newbie-modules + nightwatch-backend | definition 的 pinned `repeatMinutes` 只约束来源覆盖，不约束写入 API：优先级为 requested > override > default（`alert-center.service.ts:144-148,528-538`），`POST /alerts` 透传 `repeatIntervalMinutes`（`alert-center.controller.ts:43-51`；`alert-center.dto.ts:40-43`），reopen 按请求值重置节奏（`:196-214`），使 settings 面 “Fixed {minutes} min”（`alert-source-settings-card.tsx:71-73`）可被同权限调用者改写；MEMBER 组经 Projects/Alert Center 两组持有 `module/alert-center` 全动作（`permission-groups.ts:104-105,211-217`；`roles.ts:6-8`） | P2 | live | MEMBER（登录用户） | open |
| R50-03 | nightwatch-backend | job-scheduler 的 `run-failed` 与 `dispatch-watchdog` 实际是同一生命周期：看门狗复用 `ALERT_DISPATCH_REMINDERS_JOB_KEY` 作为 alertKey，与普通失败共用 alertKey 空间和 `JOB_RUN_FAILED_NOTIFICATION_KEY`（`job-run-failure.alert.ts:17-30,57-82`；`alert.watch-reminder-dispatch.job.ts:62`），但 registrar 列为两个 lifecycle family（`alert-source.registrar.ts:61-68`） | P2 | live | 自动路径 | fixed：`2e6910a` 合并为单一 `run-failed` definition，看门狗改为触发原因注释 |
| R50-04 | newbie-modules | 新增 4 条启动期校验分支零测试：重复 source / 非法 default rhythm / 非法 definition rhythm / 重复 definition key（`alert-source-registry.service.ts:57-79`），`grep -rn "Duplicate alert definition\|Invalid repeatMinutes\|Invalid defaultRepeatMinutes" src/**/*.test.ts` 0 命中；现有 22 用例只覆盖 definitions 映射（`alert-center.service.test.ts:410-437`） | P2 | source | 维护期 | fixed：`71b6106` 新增 `alert-source-registry.service.test.ts`（4 条校验分支 + 归一化，全套 27/27） |
| R50-05 | newbie-modules | 契约文档滞后：ADR-065 仍写 `key / displayName / defaultRepeatMinutes` 三元组、无 definitions（ADR-065:72-73,89-90），模块 schema 注释示例仍含未注册的 `cloudwatch`（`alert-center/prisma/schema.prisma:17`） | P2 | template / docs | 维护期与新宿主接入期 | fixed：`71b6106` 增补 ADR-065 §2 的 definitions 语义锚点并去掉 cloudwatch 示例；装配副本随 `2e6910a` 同步 |

## round51（2026-11-15，module scope：`security-evaluation`）

报告：`.trae/documents/reviews/expert-review-2026-11-15-round51-security-evaluation.md`。锚点：newbie-modules `392bdff`（评审期间由 `64f2c3f` 前进，SE 目录无变化）、nightwatch-backend `2e6910a`（同上，SE 路径无变化）、nightwatch-frontend `f4c6482`；装配 `diff -rq` 零差异；backend build/format、registry format、frontend lint/format 全绿，SE 套件 9 suites / 120 用例、含宿主 provider 单测 128 全绿。本轮 P1 在宿主仓，模块仓 3 条 P2。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R51-02 | newbie-modules | `ingest` 不校验 `kind` 白名单：未知 kind 直接建 subject（`assets/security-evaluation-asset.service.ts:267-320`），常量白名单已存在（`security-evaluation.constants.ts:9-13`）；前端 add-asset 可选 `web-origin`，经 ingest 创建时无 `SecurityEvaluationWebOrigin` 行、绕过验证，目录与报告资产计数出现"幽灵资产" | P2 | live | MEMBER / ADMIN（`Create EvaluationSubject`） | open |
| R51-03 | newbie-modules | `aws-account` 重放 ingest 清空 `defaultRegion`：`prepareSubmission` 恒归一为 `string \| null`（`:302`），update 守卫 `defaultRegion !== undefined`（`:136`）恒真是死代码；`regions` 却是未提供则保留（`:137`） | P2 | live | 自动路径（scan job 重放缺字段时） | open |
| R51-04 | newbie-modules | http origin 的 `WELL_KNOWN` 验证恒失败：`normalizeWebOrigin` 接受 `http:`（`assets/security-evaluation-web-origin.service.ts:363-364`），挑战与抓取硬编码 `https://${host}`（`:337`、`:428`） | P2 | live | 注册 http origin 的运维操作 | open |

裁决（2026-11-15，用户）：R51-01（宿主 web-origin 注册缺归属校验）**withdrawn / closed-by-design**——「平台级的资产不做防护，哪个项目使用都可以」；共享 `environment`/`targetPaths` 被任一项目 EDITOR 覆盖按设计接受，不再作为 finding。R51-02/03/04/05/06 维持 open。

## round53（2026-11-16，module scope：`alert-center`，Alert source settings 面）

报告：`.trae/documents/reviews/expert-review-2026-11-16-round53-alert-source-settings.md`。锚点：newbie-modules `d628aa0`（2 dirty，均非代码）、nightwatch-backend `5cf9ab3`（5 dirty；seeds 为 round52 并行会话在途）、nightwatch-frontend `2a51b47`（0 dirty）；装配 `diff -rq` 零差异；后端 tsc/eslint/27 单测、前端 tsc 全绿。本轮无 P0/P1，全部为 static 级 P2。授权面条目（R53-04）标 provisional（seeds 在途，但 diff 未触碰 alert-center 授权）。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R53-01 | newbie-modules | 设置写入路径 `updateSource` 零测试：`alert-center.service.test.ts` 无调用，只有 mock（`:90`）；keep/clear/delete/非法值四条分支（`alert-center.service.ts:433-462`）无回归门禁 | P2 | source / live | 维护期 | open |
| R53-02 | newbie-modules + nightwatch-frontend | 节奏覆盖只在 raise/reopen 时快照进 `Alert.repeatIntervalMinutes`（`alert-center.service.ts:136-148,194-214`），提醒扫描读行快照（`:298-305`），`updateSource` 不回写 Alert（`:433-462`）；UI 未说明“仅新建/重开生效”，而同一卡片的暂停是即时生效（`:267-283`） | P2 | live | MEMBER 改设置后所有在运行告警 | open |
| R53-03 | newbie-modules + nightwatch-backend | 设置变更无审计、DTO 无 `updatedAt`：表有 `updatedAt`（`prisma/schema.prisma:68-69`）但 `AlertSourceDto`（`alert-center.dto.ts:191-216`）与 `toSourceDto`（`alert-center.service.ts:467-484`）均未暴露；`grep -rn "audit" src/modules/alert-center src/application/alerts` → 0 | P2 | live | MEMBER | open |
| R53-04 | newbie-modules + nightwatch-backend | 平台级设置由项目成员继承的权限修改：`module/alert-center` 全动作同时授予 Projects 组（`prisma/seeds/permission-groups.ts:104-107`）与 Alert Center 组（`:209-217`），MEMBER 绑定除 IAM/JDY 外全部内置组（`prisma/seeds/roles.ts:5-8`），任一成员可暂停所有项目的投递 | P2 | live | MEMBER（provisional） | open |
| R53-05 | newbie-modules | 未注册来源的覆盖行不清理且不可见：`listSources` 只映射 registry 内来源（`alert-center.service.ts:422-426`），无 prune；同 key 重新注册后旧节奏/暂停静默恢复 | P2 | source / live | 来源下线再上线 | open |
| R53-06 | newbie-modules | 未知来源 key 返回 400 而非 404：`require()` 抛 `BadRequestException`（`alert-source-registry.service.ts:90-96`）被 `updateSource` 复用（`alert-center.service.ts:434`） | P2 | source | 调用 PUT 的客户端 | open |
| R53-07 | nightwatch-frontend | 设置表单陈旧快照 + 无冲突检测：state 只在挂载初始化（`alert-source-settings-card.tsx:23-26`），成功后只 invalidate（`:35-38`），保存总提交两字段（`:28-34`），并发编辑静默覆盖；DTO 无 `updatedAt` 无法 409 | P2 | live | 双操作者双标签页 | open |
| R53-08 | nightwatch-frontend | 无效节奏无错误文案，保存静默禁用：仅 `aria-invalid` + `disabled`（`alert-source-settings-card.tsx:42,57,89`），`type=number` 接受小数/科学计数法 | P2 | live | 输入非正整数 | open |
| R53-09 | nightwatch-frontend + newbie-modules | 暂停面缺状态与影响面提示：不区分生效中/已过期、无一键恢复（需进 popover Clear，`date-picker.tsx:175-186`）、未说明抑制站内记录且跨项目生效（`README.md:36` 有、UI 无）；分钟精度截断丢失秒（`alert-source-settings-card.tsx:25,33`） | P2 | live | MEMBER | open |
| R53-10 | nightwatch-frontend | 页面标题/描述重复：PageShell（`settings/page.tsx:16-19`）与卡片 `CardHeader`（`alert-source-settings-card.tsx:131-135`）使用同一组 i18n key | P2 | live | 所有访问者 | open |

carry-over 复验：R50-01（definitions 与 producer alertKey 无绑定）仍 open——registry 仍只做结构校验（`alert-source-registry.service.ts:56-87`）；R50-02（“Fixed” 可被请求值覆盖）仍 open——优先级 requested > override > default 未变（`alert-center.service.ts:528-538`）。R50-03/04/05 复验 fixed（registrar 仅剩单一 `run-failed`；`alert-source-registry.service.test.ts` 5 例；ADR-065 已补 definitions）。

## round54（2026-11-16，plan scope：提醒默认语义“首条即时 + 默认不 repeat / 只做来源级设置”）

报告：`.trae/documents/reviews/expert-review-2026-11-16-round54-alert-repeat-default.md`。锚点：newbie-modules `d628aa0`、nightwatch-backend `c0cadae`（alert-center 相关目录自 round53 无改动）、nightwatch-frontend `2a51b47`（8 dirty，含 alert-center page 与 i18n，相关结论 provisional）。判定：C1 前半成立（暂停/无端口/适配器异常三前提）；C1 后半作为现状不成立（模块缺省 60、宿主 Threat Intel 1440，另三来源继承 60），作为目标需补契约；C2 成立（来源级两列已够，若含 `enabled` 则与 ADR-065 冲突）。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R54-01 | newbie-modules | 暂停 × 无重复：`deliver` 暂停时直接返回（`alert-center.service.ts:500-502`），默认无 repeat 后暂停期间 raise 的告警既无首条也无补发（现有补发依赖 `nextNotificationAt`，`alert-center.constants.ts:66-74`）；需三选一：首条不受暂停 / 暂停推迟首条 / 明确丢弃 | P2 | live | MEMBER | open |
| R54-02 | newbie-modules + nightwatch-backend | 存量 firing 行不跟随新默认：`repeatIntervalMinutes` 为开局快照（`alert-center.service.ts:165,209`），dispatch 读行值（`:302`）；切换默认后仅新告警静默，需定义一次性收敛策略 | P2 | live | 自动路径 | open |
| R54-03 | newbie-modules | 注册表无法表达“缺省 = 不提醒”：`defaultRepeatMinutes` 缺省即落 60（`alert-source-registry.service.ts:27,60`），DTO 必填 number（`alert-center.dto.ts:199`）；实施 C1-b 的阻塞点 | P2 | source / live | 实施期 | open |
| R54-04 | newbie-modules | ADR-065 宣称的“一天后再提醒”无任何载体：`ADR-065:135-141` 映射到移动 `nextNotificationAt`，但端点只有 `POST /alerts`、`POST /alerts/resolve`、GET、`GET/PUT /alert-sources`（`README.md:42-44`）；只做来源级设置后该意图彻底无载体 | P2 | live | 任意登录用户 | open |
| R54-05 | newbie-modules | 若“来源级设置”含 `enabled`，与 ADR-065 §2 裁决冲突（`ADR-065:92`：不设 enabled，拒收 raise 会让 resolve 找不到行）；需先确认范围并视情况新 ADR | P2 | source | 设计期 | resolved（用户 2026-11-16 拍板做来源级 Enable；实现为“只关外发、不拒收 raise”，与暂停共用投递门禁，ADR-065 §2/§5 已同步修订） |
| R54-06 | newbie-modules | C1-b 属跨宿主契约语义变更（registry 默认、宿主 registrar、DTO、前端文案、ADR-065），方案未提 ADR；按设计前置规则应先出 ADR / 修订 ADR-065 对应节 | P2 | docs / template | 设计期 | open |

收尾（2026-11-16）：最终决策改为“保留重复提醒，仅把默认节奏从 60 分钟改为 24 小时（1440）”，未采用“首条后默认不 repeat”。

- R54-01、R54-03：随“不 repeat”方案一并作废（`superseded`）。重复提醒保留，故暂停期“既无首条也无补发”的前提消失；注册表也不需要再表达“缺省 = 不提醒”。
- R54-04：`resolved`。模块缺省改为 1440 后，ADR-065 宣称的“一天后再提醒”首次有了载体（新生命周期按 24h 重复）。
- R54-06：`addressed`。默认值语义变更已在 registry 与 nightwatch-backend 同步落地（常量、schema default、CLI 托管 models、migration），ADR-065 文本口径与实现一致，未另立新 ADR。
- R54-02：`resolved`。存量 firing 行的 `repeatIntervalMinutes` 是开局快照；本次按用户决定清空历史数据，无存量行需要收敛，切换后所有告警按 24h 节奏。
- R54-05：`resolved`（2026-11-16 追加）。用户要求补来源级 Enable 开关；实现取“无限期暂停”语义——`enabled=false` 只短路投递，`raise`/`resolve`/记录照旧，因此不触发 ADR-065 §2 担心的闭合窗口。`AlertSource` 增列、DTO/服务/测试/宿主 migration 与前端开关同步落地，ADR-065 §2/§5 文本已改。

## round61（2026-11-19，scope=round60 修复复核的 registry 条目）

报告：`nightwatch-backend/.trae/documents/reviews/expert-review-2026-11-19-round61-round60-fix-verification.md`（宿主会话产出，锚点见该报告）。本仓只登记涉及模块真源的条目。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R61-01 | newbie-modules + nightwatch-backend | （撤回）`POST /alert-center/alerts/:id/close` 缺 scope 校验。前提不成立：ADR-047 取消项目成员制后 `AlertScopeVisibilityPort.visibleScopeIds` 恒返回全部项目，scope 校验为 no-op | — | — | — | withdrawn（2026-11-19 用户质询后撤回；保留前瞻：若恢复项目成员制，`close` 需与 `raise`/`resolve` 同步补 `assertScopeWritable`） |
| R61-02 | newbie-modules + nightwatch-backend | R49-02 的 pause 与 installation 吊销两半未闭合，alert 永久 firing | P2 | live | 可暂停/吊销者 | fixed（2026-11-19 工作树：`url-check.target-deleted` 泛化为 `url-check.target-closed`（`cause: "paused" | "deleted"`），pause/delete 双路 emit；host 孤儿清扫覆盖 heartbeat 吊销；registry 已回写） |
| R61-03 | newbie-modules | `CloseAlertDto.reason` 允许空串，「必填原因」在 API 层不成立 | P2 | live | 持 Alert:Update 者 | fixed（2026-11-19 工作树：`@Matches(/\S/)`；registry 已回写） |
| R61-04 | newbie-modules | `simulateDelivery` 首调写 center setting；`delivered` 语义过强 | P2 | live | 运维配置 | fixed（2026-11-19 工作树：只读 `readCenterSetting`，缺行用 `DEFAULT_PUSH_ENABLED`；`delivered`/`runtimeReason` 描述限定为中心侧判定；registry 已回写） |

## round72（2026-11-20，scope=workspace）

报告与命令出处：`devbie/.trae/documents/reviews/expert-review-2026-11-20-round72.md`。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R72-02 | newbie-modules | registry 模块内嵌宿主专有名词，违反 `AGENTS.md` 模块准入标准：copilot 提示词硬编码 Nightwatch 身份，task-management 的 API 描述写「Nightwatch project」 | P2 | source | 读者/API 消费方 | fixed（2026-11-20 工作树：提示词改为「operations copilot embedded in this platform's dashboard」；task-management 的 DTO 描述与四个 `@ApiOperation` summary 去宿主名；nightwatch-backend 装配副本与 `_gen/api.ts` 注释同步，`diff -rq` 为空） |

注：`security-evaluation.constants.ts:45-47` 的 `_nightwatch-verify` 等属对外协议命名空间（类比 `google-site-verification`）且改动为破坏性契约，本轮不计入 finding。
| R56-01 | newbie-modules | developer-evaluation `getDocument(id, developerId?)` 作用域参数可选，跨成员隔离靠 controller 行作用域与 judgment manifest 两套前置防护，服务层默认形态可裸读 | P2 | source + live | 当前不可达（两调用点均有前置守卫） | fixed | newbie-modules e84bbe8 + nightwatch-backend 2297876b | `developer-evaluation-evidence.access.test.ts`（77 模块测试绿） |
| R56-02 | nightwatch-frontend | 更名尾巴：`[subjectId]/evaluations` 路由段与 `EvaluationsTable` 导出符号未跟随 runs-table 改名，同页 runs/evaluations 两种拼法 | P2 | live | 全部用户（仅命名层面） | fixed | nightwatch-frontend 185f7fcb | 路由探针 `/runs` 200、旧 `/evaluations` 404 + 前端 build |

## round112（2026-12-11，scope=`modules: [evaluation, security-evaluation, penetration-testing]`）

报告：`.trae/documents/reviews/expert-review-2026-12-11-round112-evaluation-se-pt.md`。锚点：newbie-modules `9614099`（0 dirty）、nightwatch-backend `5294ea36`（0 dirty）、nightwatch-frontend `f8bf2a8d`（0 dirty）、devbie `df797d8d`（1 dirty，非被审域）；装配 `diff -rq` 零内容差异（PT 仅未跟踪空目录 `authorization/`）；`modules lint` 1 error / 28 warnings（见 R111-01）。本轮只读，P1 两条新发现 + 一条 carry-over。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R112-01 | newbie-modules + nightwatch-backend | evaluation 并发不变量无数据库约束：消费仓迁移不存在部分唯一索引 `EvaluationRun_one_active_per_subject_version`（只活在注释与测试 fake 里），`startRun` 的 409 防线与 `isUniqueViolation` 均为死路径 | P1 | live | 任一可触发 run 的登录用户 | fixed：宿主新增 raw-SQL 迁移 `20261221090000_evaluation_run_single_active`（先收敛竞态产生的重复活跃行——保留最早一行、其余置 FAILED 并写明原因，再建部分唯一索引），本地 `migrate deploy` 已应用；回滚事务内实测第二条活跃行被拒（`duplicate key ... EvaluationRun_one_active_per_subject_version`）、终态行释放名额、重复行收敛后索引可建（ADR-089 D3） |
| R112-02 | newbie-modules + nightwatch-backend | PT 门禁可被 `POST /security-evaluation/runs` 绕过：任意 subjectId + ruleSetVersionId + judgmentConfig 可注入 PT 快照，跳过 `requireForRun`、L4 清理失败暂停与跨级互斥 | P1 | live | 持 `EvaluationRun.Create`（MEMBER 继承）；不构成提权 | fixed：经 R114-06/ADR-090——执行侧复验被绕过的两处行读取类门禁（跨级互斥按 `auditId` 排除自己、L4 清扫恢复按范围行保存时间判定），不再依赖"曾准入门禁"这一前提 |
| R112-03 | newbie-modules | INTEL 零实体/零候选返回空判定，run SUCCEEDED 且关闭该 subject 全部 threat-intel OPEN finding（R31-01 同类 fail-open，剩空集分支） | P2 | live | 持 `EvaluationRun.Create` 手动触发 | fixed：ADR-091 D1/D2——采集零 scope 实体改抛 400（`emptyCollection` 删除）；判定在零候选、re-rank 预算截断、模型 unavailable 时 `conclusive=false`，采集被证据预算截断同样 `false`，runner 据此不解析缺席 finding；旧实现下新用例红（`security-evaluation-intel.test.ts` 5 例、`evaluation-runner-events.test.ts` 1 例） |
| R112-04 | newbie-modules | OSV querybatch 不校验 results 长度，缺项包被当作无漏洞，coverage 仍声称已判定 | P2 | live | 被动 | fixed：ADR-091 D5——`results` 必须与查询等长且逐项为对象，短/缺/畸形整块按失败记账（`failedPackageKeys` + note）并因此进 skipped、judgment `conclusive=false`；新增 `security-evaluation-osv-client.test.ts` 3 例 |
| R112-05 | newbie-modules | knowledge 抓取无响应体上限；RSS 正则对未闭合 `<item>` 二次方回溯（400KB 实测 7.1s，API 进程事件循环阻塞） | P2 | live | 被动（daily intel job） | fixed：ADR-092——`fetchText` 改流式读取并在 8 MiB 处 `cancel` + 抛错（`fetchJson` 复用同一路径），`parseRssItems` 改单次前向扫描器（item 边界与字段均 O(n)，行为与旧实现逐字段一致，四个线上 feed 对照无差异）；新增 `security-evaluation-knowledge-fetch.test.ts` 7 例，旧实现下响应体上限两例不拒绝、400KB 未闭合 flood 容器内 13.9s 超时，新实现 26ms |
| R112-06 | newbie-modules + nightwatch-backend | `markCancelled` 后 runner catch 无差别广播 FAILED：行是 CANCELLED、事件与 PT 告警是“运行失败” | P2 | live | PT 停止操作者 | fixed：失败分支改为 `settleFailure`——终态发布读行不读代码路径，`CANCELLED` 行不发布任何终态事件也不通知 observer，`FAILED` 行仍以行内 reason 为准；旧实现下新用例红（ADR-089 D2） |
| R112-07 | newbie-modules | `lastSeenAt` 非单调 + CAS 失败后无守卫 updateMany，可让同 standardKey 双版本并发时被另一 run 观测的 finding 被解析为 RESOLVED | P2 | live | 双版本并发 | fixed：ADR-091 D4——观测写入取 `max(现有, 本次)`，CAS 键扩为 `(id,status,lastSeenAt)`，落败即重读重试（并发抑制仍胜出、被并发解析的行会被重开），重试有界；`evaluation-finding-lifecycle.test.ts` 两条新用例旧实现下红 |
| R112-08 | newbie-modules | coverage 校验可绕过：evaluated 省略 items 即跳过 manifest 归属校验；skipped.items 不校验归属；同一 id 可同计两桶（探针返回 `[]`） | P2 | source | 直接调用 `createResult` 的 feature 代码 | fixed：ADR-091 D3——evaluated 必须有 ids 且与 total 一致、同桶 id 唯一、evaluated∩skipped=∅、给出 manifest 时 unconsumed 必须等于 manifest−evaluated−skipped；`evaluation-invariants.test.ts` 4 条新用例旧实现下红 |
| R112-09 | nightwatch-backend + newbie-modules | web-origin 重验只剩读模型副作用：项目读请求触发外部 I/O 与写库（GET 有副作用），ADR-079 后无周期触发 | P2 | live | 任一项目读路径 | fixed（前提更正后）：ADR-093——复核确认“读路径触发外部 I/O”当前**不成立**（`listActiveVerified` 的唯一调用方 `ProjectSubjectProvider.listSubjects` 自 ADR-079 后已无生产调用方，读路径只读宿主行）；真实缺口是惰性重验无调用方、`VERIFIED` 永不衰减。修法：模块新增 `reverifyDue()` 由宿主每日 `security-evaluation.verification` 任务驱动（单行失败不中断、阈值语义不变），删除 `listActiveVerified` 与惰性 helper、删除宿主死枚举器；新增 4 例重验测试 + 2 例归属读模型测试 |
| R112-10 | newbie-modules | ADR-079 删 weekly 派发后 PT 惰性重验与 deactivate 无消费方，`VERIFIED` 目标不再过期 | P2 | live/source | 无人调用即永不重验 | fixed：经 R114-09（删除无消费方的惰性重验与 `deactivate`；目标不再声称会过期） |
| R112-11 | newbie-modules | L4 执行审计以占位 `outcome=FAILED` 建行，runner 超时/崩溃时清理门禁读不到 `CLEANUP_FAILED`，下次 L4 直接放行 | P2 | live | L4 触发者（时序） | fixed：经 R114-01/ADR-087（L4 在动作前写占位行，门禁把 `outcome=CLEANUP_FAILED` 或 `finishedAt=null` 都算未确认完成；执行器抛错与进程被硬杀两种情况都留痕） |
| R112-12 | nightwatch-backend | ADR-079 要求删除的两个 JobSchedule 行只有 spec 散文，无迁移/脚本；缺 handler 的启用行持续写 failed JobRun | P2 | ops/source | 部署期 | fixed：宿主迁移 `20261221150000_drop_retired_scan_job_schedules` 删除 `security-evaluation.scan` / `penetration-testing.scan` 两行（`JobRun` 按 `scheduleId` 级联，运行历史一并退役）；本地实测：先插入两行 + 各一条 failed 运行，`migrate deploy` 后 0 行、0 孤立运行，`migrate diff --exit-code` 无差异；schedule 行由声明在启动时补齐，故不会重建 |
| R112-13 | newbie-modules | 报告 `latestResultsBySubject` 的 `findMany({distinct})` 无 take，distinct 在引擎侧去重、行仍全量取回 | P3 | live | 报告读取者 | open（inferred，需 `prisma:query` 复核） |
| R112-14 | newbie-modules | ADR-080 已采纳且用现在时描述删除 matchEvidence/证据只随 finding 删除，但代码仍执行旧契约，无“阶段 1 待实施”状态标注 | P3 | docs | 读者/实现者 | open |
| R112-15 | newbie-modules | finding 详情 `observedAt` 被伪造成请求时刻（JsonB 读回 ISO 字符串，`instanceof Date` 恒 false） | P3 | live | 详情读取者 | open |
| R112-16 | newbie-modules | reaper 与存活 runner 可能各发一次同文本终态事件；README“exactly once”只覆盖多副本 reaper 之间 | P3 | live | 进程卡顿/DB 抖动 | open |
| R112-17 | newbie-modules | fencing 是每阶段一次而非“before every write”；finding 循环与逐条 resolve 通知可在 run 被 reap 后继续写入 | P3 | source/live | 并发 reap | open |
| R112-18 | newbie-modules | 抑制/重开无状态守卫（重复通知）；checkpoint.status 为自由字符串 | P3 | live | 决策面调用者 | open |
| R112-19 | newbie-modules | 报告聚合静默偏差：未知 severity 使 open ≠ Σ bySeverity；缺失/非法 urgency 记 P4 并参与 topOpen | P3 | live | 报告读取者 | open |
| R112-20 | newbie-modules | `GET /executions/:auditId` 的 auditId 只做 `@IsString`（列 Uuid，非 UUID 500）；executions offset/limit 反推 page 在 pageSize>200 或负值时错位 | P3 | live | API 调用者 | fixed：经 R114-08（`auditId` 改 `@IsUUID()`；分页改为框架 0 基并回显上限后的 pageSize） |
| R112-21 | newbie-modules | L1–L3 未知引擎规则兜底到首个允许判据；L1 无 unclassified，未知规则被报成具体高危判据（换引擎即成真） | P3 | source | 换扫描引擎 | fixed：经 R114-07（未知规则无 `unclassified` 时拒绝，不再兜底首个允许判据） |
| R112-22 | newbie-modules | 文档-实现漂移：README 并发验证承诺、Tables/Ports 未收录 asset-verification、决策 DTO 三桶 vs 四桶 | P3 | docs | 读者 | open |
| R112-23 | newbie-modules | `evaluation-asset-verification.ts` 携带 origin 核验词汇且仅 PT 使用，按准入标准更适合宿主 `src/application/` | P3 | source | 维护期 | open |
| R112-24 | nightwatch-backend + newbie-modules | ADR-079 未把 ADR-088 D2 标为 superseded；宿主注释仍写 daily scan / scheduler 派发 | P3 | docs | 读者 | open |

收尾（2026-12-21）：R112-03/04/07/08 同批收口，见 `ADR-091-examination-facts.md`。四条共享同一根因——"没检查过"被写成"不存在"——因此修复落在两个契约事实（`conclusive` 由采集与判定各声明一次、覆盖由 manifest 派生）而不是四处补丁；R112-07 的并发正确性另由 `lastSeenAt` 单调 + CAS 重试保证。

收尾（2026-12-21，第二批）：R112-05 单独收口，见 `ADR-092-bounded-knowledge-fetch-and-linear-rss-parse.md`。两条子缺陷同属"采集边界无界"（字节无上限、扫描可能二次方），因此收敛到 `http.util` 一条读取路径 + `rss.util` 一个前向扫描器，而不是给每个 adapter 各加一层守卫；计时证据：旧正则 400KB 未闭合 `<item>` 宿主机 6.8s / 容器 13.9s，新扫描器 26ms。

收尾（2026-12-21，第三批）：R112-09 收口，见 `ADR-093-scheduled-web-origin-reverification.md`。报告前提经复核不成立（读路径不触发外部 I/O，惰性重验的唯一调用方是 ADR-079 已删任务留下的死代码），真实缺口是“验证永不衰减”；修复把重验立为平台级每日任务（`reverifyDue`），并删除惰性实现与宿主死枚举器，使读路径在结构上不再持有模块依赖。

carry-over 复验：R31-03 **fixed**（前端筛选与运行菜单已含 code-scan）；R34-11 **fixed**（excerpt 读侧 cutoff）；R46-01 **fixed**（导出 `SECURITY_EVALUATION_WEB_ORIGIN_PATH_ROLES` 且 ingest 校验）；R46-02 **resolved**（占位值改为占位账号名/口令，OTP 规则停止）；R51-02 **仍 open**（前端绕过子句失效，剩直连 API 未知 kind）；R51-03 **仍 open，降 P3**（scan job 删除后无自动重放路径）；R51-04 **仍 open，范围扩大**（http 与非 443 https 均恒失败）；R51-05/R51-06 未复验（需连库）；R111-01 **仍 open（P1）**，本轮 lint 在 CLI 1.23.0 与 CI pin 1.20.0 上均报错。

## round113 — chat 通道多组织化（2026-12-19）

报告：`.trae/documents/reviews/expert-review-2026-12-19-round113-chat-channel-accounts.md`（scope=`modules: [lark, slack]` + 宿主 chat 通道）。锚点：newbie-modules `5a8dc50`、nightwatch-backend `4b5e54a3`。

| ID | 仓 | 标题 | 严重度 | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R113-01 | nightwatch-backend | MEMBER 可注册自控 chat 组织并把任意项目通知改道 | P1 | source | MEMBER（除 All/IAM 外全组） | **withdrawn（2026-12-19，用户裁决）**：MEMBER 按 ADR-043 拥有除 IAM 外全部平台权限，组织注册与绑定写入均在其授权范围内；同一主体本就能读取被投递的项目数据，故不构成提权或跨组织外泄。误判根因记 R113-21 |
| R113-02 | newbie-modules | LarkWebSocketService socket 台账自毁：每次 configure 新开连接、旧连接永不关闭、onModuleDestroy 空转；卡片回调重复处理 | P2 | source | 管理员每次账号写 | fixed：socket 按「appId + appSecret 指纹」登记，只在移除账号、轮换密钥或模块销毁时关闭；`start()` resolve 不再删表项（SDK 立刻 resolve 是常态）；卡片重复点击由 pending 状态机与二次点击提示吸收（registry 071ed09） |
| R113-03 | newbie-modules | 加密回调解密后仍强制 verificationToken，encryptKey-only 配置全部回调 503 | P2 | source | 管理员只填 Encrypt Key | fixed：解密成功即视为已认证，密文回调不再要求 token；类型与 README 写清两条独立通道（registry 071ed09） |
| R113-04 | newbie-modules | 多 app 共用 verification token 时静默取首个匹配，明文卡片回调可归属错 app | P2 | source | token 相同的多 app 部署 | fixed：token 命中多个 app 时记 error 列出 appId 并丢弃回调，不再静默取首个（registry 071ed09） |
| R113-05 | nightwatch-backend | chat_type 非 "group" 时绕过 @ 门禁并按群查绑定（群内成员不 @ 也触发模型运行） | P2 | source | 群内任意成员 | fixed：门禁改为「非 p2p 即需 @」，未知 chat_type 同样过门禁；transport 注释同步（registry 071ed09，宿主 a9813999） |
| R113-06 | nightwatch-backend | 通知绑定 upsert 无唯一约束，P2002 分支为死代码；并发双击产生永久重复行 | P2 | source | 持 NotificationChatBinding:Create | fixed：新增 dedupeKey 唯一列（迁移回填并折叠历史重复行，系统行以 `system` 代替 null），upsert 改为单条键控语句（宿主 a9813999） |
| R113-07 | nightwatch-backend | reload() 快照整体替换导致并发写丢更新；启动期 reload 失败后镜像永久为空 | P2 | source | 并发管理写 / DB 未就绪 | fixed：reload 串行化（失败也不堵队列），启动失败按 60s 退避重试直到成功（宿主 a9813999） |
| R113-08 | nightwatch-backend | 解密失败把 crypto/JSON 原始错误拼进 503；缺密钥异常被包装成「解密失败」 | P2 | source | 持 List 原子的调用方 | fixed：缺密钥报配置错误；解密密文、JSON 反序列化各自固定文案，不再引用库错误（避免回显明文） （宿主 a9813999） |
| R113-09 | nightwatch-backend | recipientKey 缺 accountId，跨组织同 id 的推送失败记录互相自愈 | P2 | source | 同名 recipient id 的两组织 | fixed：recipientKey 改为 `platform:accountId:recipientType:recipientId`（宿主 a9813999） |
| R113-10 | nightwatch-backend | chat-recipients/users 可枚举所有已连接组织的员工姓名与邮箱（ChatDirectory:List） | P2 | source | MEMBER | fixed：目录读取（groups/users）写审计事件 `chat-directory.read`（含 accountId、查询与结果数），并在控制器注明「平台级授权 + 可追责」的口径（宿主 a9813999） |
| R113-11 | nightwatch-backend | identity.datasource 仍按两段切 lark: 键，多 app 下身份映射恒 unmapped（该 datasource 当前未注入技能） | P2 | source | 接上该 datasource 后 | fixed：actor 键取最后一段 open_id，兼容旧的 `lark:<openId>`；注释写明跨 app open_id 不可命中的 fail-closed 语义（宿主 a9813999） |
| R113-12 | nightwatch-backend | 确认卡落库失败后二次点击把已执行渲染成「操作未执行」；卡片 store 无 accountId、无 TTL | P2 | source | 卡片 store 写失败 | fixed：卡片行加 accountId（迁移，随组织 CASCADE 删除）、7 天保留期清理；落库失败时进程内记住决策，二次点击回放已决卡（宿主 a9813999） |
| R113-13 | newbie-modules | v2 卡片回调（header.event_type=card.action.trigger）在 webhook 路径被静默丢弃 | P2 | source | 使用 v2 卡片回调的 app | fixed：识别 v2 信封并从 event.operator / event.context 取点击者与卡片 id，与 legacy 根级 action 一并分派（registry 071ed09） |
| R113-14 | newbie-modules | 处理失败被吞 + dedupe 前置导致消息永久丢失；WS 路径无去重 | P2 | source | handler 抛错 | fixed：去重下沉到 dispatchMessage（按 message_id，覆盖两条投递路径）；handler 失败释放去重项并让 webhook 返回非 2xx，Lark 重投可真正重试（registry 071ed09） |
| R113-15 | newbie-modules | README 漂移：Slack 限流语义、Lark 长连接 reconcile 与「只用 webhook 的宿主不开连接」 | P2 | docs | 读者 | fixed：Slack 限流改为「SDK 等待 Retry-After 后重试」；Lark 长连接改为「每个已配置 app 都建连接，随账号集 reconcile」，并补去重/歧义/加密回调语义（registry 071ed09） |
| R113-16 | newbie-modules | 缺 botOpenId 时任意 @ 都算 bot @，群聊门禁失效；docstring 承诺的告警不存在 | P2 | source | 未配 botOpenId 的 app | fixed：无 mention.id 不再算 bot @（无法归因即排除），缺 botOpenId 时首次告警一次并说明启发式边界（registry 071ed09） |
| R113-17 | newbie-modules | /lark/send-text 与 /lark/history 只校验平台级 LarkMessage 原子，appId 来自请求体 | P2 | source | 持 LarkMessage 权限者 | fixed（口径收敛）：确认平台没有 app 级授权维度（chat 账号为平台级，ADR-043 下运营角色持全量平台面），因此在控制器与 README 明确写出契约：仅要求「appId 属于已注册 app」+ 历史读取限 bot 已入群；不引入虚假的按 app 授权（registry 3c7df44） |
| R113-18 | nightwatch-backend | chat 通道域零单测（27 文件 0 个 test/spec） | P2 | source | 维护期 | fixed：新增 22 个单测，覆盖凭证加解密与错误脱敏、绑定键控 upsert、推送按账号 fan-out 与 recipientKey、actor 键解析、卡片 store 保留与兜底、lark 入站分派（门禁/去重/v2 卡片/token）（宿主 a9813999） |
| R113-19 | nightwatch-backend | Copilot lark-bindings 读模型合并各组织且无 accountId 过滤 | P3 | source | 技能读取者 | open |
| R113-20 | nightwatch-backend | 处理中卡片无重启恢复；run 冲突静默无反馈 | P3 | source | 并发/重启 | open |
| R113-21 | newbie-modules + nightwatch-backend | ADR-091 未写明授权前提（MEMBER 拥有除 IAM 外全部权限、组织注册属其范围），导致评审把设计误判为提权 | P3 | docs | 评审者/读者 | open |

裁决记录：R113-02 由 P1 降 P2（重复投递被 transport requestId 吸收，泄漏只随管理端写入线性增长）；R113-01 先由 P0 降 P1（`origin/main` 不含 `chat-platform-account.*` 与迁移 20261219090000），随后经用户裁决**撤回**（MEMBER 全权模型，见该行理由）。撤销项见报告 §7。

## round114（2026-12-20，scope=`modules: [penetration-testing]`）

报告：`.trae/documents/reviews/expert-review-2026-12-20-round114-penetration-testing.md`。锚点：newbie-modules `1bd330e3`（0 dirty）、nightwatch-backend `986c93cd` → `9ff2eb5d`（评审期间并行会话提交 chat/notification 域，未触及 PT；两仓 `diff -rq` 收工时仍为空）。**本轮无 executed 证据**：registry 侧模块测试缺 `@generated/prisma/client`、宿主侧 `node_modules` 为 linux-arm64 安装，6 个 PT 测试文件两条路径都跑不起来 → 全部结论为 static，按 §5 不判 P0/P1。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| R114-01 | newbie-modules | L4 清扫恢复门禁用「最新 L4 行的 startedAt」比较 `scopeUpdatedAt`，且在途保存 scope 或后续成功 run 都会遮蔽失败 | P2 | live | L4 操作者（L4 今日不可达：镜像未接） | fixed：门禁输入改为 `l4RecoveryPendingAt`（`outcome=CLEANUP_FAILED` 或 `finishedAt=null` 的最近 L4 行，取 `finishedAt ?? startedAt`），并补时间基准与遮蔽两个用例（ADR-087 D3） |
| R114-02 | newbie-modules | `stopRun` 与执行审计写回竞态：KILLED 可被 `finish` 覆盖，或把真实 SUCCEEDED 改写成 KILLED；破坏性动作无中止信号 | P2 | live | 持 EvaluationRun:Update | fixed：`stopRun` 只改骨架 run 行，`finish` 是执行 outcome 的唯一写入者；删除 `markKilled`/`linkRun`；旧实现下 run.service 单测因 `updateMany` 被调用而红（ADR-087 D1） |
| R114-03 | newbie-modules | 并发同级 run 时 `resolveRunId` 取错 run 或触发 `runId` 唯一冲突，执行快照归属错误（根因 R112-01 缺部分唯一索引） | P2 | live | 并发/双次点击 | fixed：`resolveRunId` 改为按 `judgmentConfig.auditId` 精确定位并补单测；根因 R112-01（缺部分唯一索引）仍 open（ADR-087 D2） |
| R114-04 | newbie-modules + nightwatch-backend | 畸形引擎 finding 被静默丢弃仍计入 evaluated，run SUCCEEDED；宿主 `readFindings` 直接 cast 违规于自述的逐字段读取口径 | P2 | live | 被动（runner payload 漂移） | fixed：判定侧对 `layer=finding` 的畸形 payload 抛错，宿主 `readEngineFindings` 逐字段读取；旧实现下两条判定单测红 |
| R114-05 | newbie-modules | L3 可验证类别目录（4 类）远大于执行能力（仅 sql-injection/GET），准入通过后运行必失败；能力端口无 attack-class 维度 | P2 | live | L3 操作者（L3 今日不可达） | fixed：能力端口增 `attackClasses()`，门禁增 `L3_ATTACK_CLASS_NOT_SUPPORTED`（就绪要求至少一类），宿主读 `/healthz.capabilities.attackClasses` 并按模块目录校验，runner 由已配置引擎推导（ADR-086） |
| R114-06 | newbie-modules + nightwatch-backend | R112-02 复验：执行侧会重跑 target/verification/level/environment/window 五项，被绕过的只剩 L4 跨级互斥与清扫恢复；不构成提权 → **建议由 P1 降 P2** | P2 | live | 持 EvaluationRun:Create | fixed：两处行读取类门禁进执行侧（`assertSnapshotForExecution` 增 `auditId`、复验互斥并排除自己、读范围行 `updatedAt` 为清扫恢复基线、不再有调用方能关掉恢复检查）；互斥收敛到 `requireForRun` 一处，run service 去掉 prisma 依赖；旧实现下两条新用例红（ADR-090） |
| R114-07 | newbie-modules | R112-21 复验：L1 无 `unclassified`；L3 允许集只有 confirmed-exploit，未匹配 finding 被兜底成 confirmed-exploit 并 E2 提级（今日 runner 只产出该 ruleId，不可达） | P3 | source | L3 引擎扩充后成真 | fixed：未知规则不再兜底到第一个允许判据，无 `unclassified` 时拒绝；旧实现下该用例红 |
| R114-08 | newbie-modules | R112-20 复验：`executions/:auditId` 只 `@IsString`（列 Uuid → 500）；executions 分页 `pageSize>200` 时 page 与服务端 200 上限错位 | P3 | live | API 调用者 | fixed：`auditId` 改 `@IsUUID()`；executions 分页改为框架 0 基 `page/pageSize`（上限 200 并回显），响应改回 `CommonListResponseDto` 信封 |
| R114-09 | newbie-modules | R112-10 复验：PT 惰性重验与 `deactivate` 零消费方，30 天重验策略与失败阈值永不生效 | P3 | live/source | 无人调用 | fixed：删除无消费方的 `listActiveVerified`/`deactivate`/`PenetrationTestingActiveTarget` 与惰性重验字段 |
| R114-10 | newbie-modules | 四个标准键共用同一 `PENETRATION_TESTING_RULE_SET_VERSION`，L2 内容变更连带把 L1/L3/L4 推到 v2；ADR-085 未记录该代价 | P3 | source | 维护期 | fixed：改为每键独立版本（L2=v2，其余=v1），种子与 provider 按键取值（ADR-088） |
| R114-11 | newbie-modules | L3 落点模块侧只校验 http(s) 形状，不校验落在 target.origin/allowedCidrs 内（宿主 runner `assertInsideSnapshot` 有兜底） | P3 | source | 需同时绕过 runner | fixed：门禁校验冻结落点的 host 等于目标 origin、端口属于声明端口，新增 `L3_FINDING_OUTSIDE_TARGET`（ADR-086 D3） |
| R114-12 | newbie-modules | ADR-085 D5 写「执行侧不回查当前 finding 行」，代码在 `assertSnapshotForExecution` 按 findingId 重读并可能否决已准入 run | P3 | docs/source | 影响面窄 | fixed：执行侧不再回查 finding 行（`findingProvedAtAdmission`），单测断言 finding 读取次数为 0；旧实现下该用例红（ADR-085 D5） |
| R114-13 | newbie-modules + 环境 | 6 个 PT 测试文件在 registry（缺 `@generated/prisma/client`）与宿主（esbuild 平台不符）两条路径上都不可执行，本地无法产出红绿证据 | P3 | source | 维护/评审期 | fixed（文档）：README 写明模块测试只能在装配后的宿主跑；本地 registry 缺 `@generated/prisma/client` 的环境约束不变 |
| R114-14 | newbie-modules | 模块无 README、`authorization/` 为空目录；R112-22 的「README 漂移」已不可复验 | P3 | docs | 读者 | fixed：新增模块 README；删除空目录 `authorization/` |
| R114-15 | newbie-modules | L4「一次性对象」由调用方自述（`disposable` 布尔、`locator` 自由 JSON），唯一真实约束是 playbook 的 testObjectKind | P3 | source | L4 未启用前不可达 | withdrawn（2026-12-21 复核：`findUsable` 已强制"属于该目标 + kind 匹配 playbook + `disposable=true` + 未过期"四项，描述低估了现状；`locator` 形状只有宿主动作端口懂，模块校验等于发明宿主契约，"操作者给自己的真实记录打 disposable"不是软件不变量。作为登记即信任的边界写入 ADR-090「非目标」段） |
| R114-16 | newbie-modules | 骨架 `execute` 在 `collect` 前不校验 run 是否已被停止：停止一个 QUEUED run 后仍会执行一次扫描/破坏性动作，结果随后被 `assertActive` 丢弃 | P2 | live | 持 EvaluationRun:Update 的停止操作者 | fixed：`execute` 在 `try` 首行、任何 provider 调用之前 fence；旧实现下新用例红（collect 计数 1、并发布 FAILED）。同批修掉 R112-06（ADR-089 D1） |

裁决记录：本轮无 P0/P1（全部 static）；R114-06 建议把 carry-over R112-02 由 P1 降 P2，理由与反证见报告 §6；R114-11 的 SSRF 变体经 runner 侧 `assertInsideSnapshot` 反向证伪后只保留"模块契约缺不变量"的 P3。误报剔除见报告 §7（`_nightwatch-verify` 命名、快照 allowedCidrs、token 出口、`skipVerification` 开关）。

修复记录（2026-12-20，registry `1bd330e3` 之上）：R114-01/02/03/04/05/07/08/09/10/11/12/13/14 已修，新增 ADR-086（L3 能力声明与落点归属）、ADR-087（执行审计与判定只写事实）、ADR-088（每键独立规则集版本）；R114-06 按建议降 P2 且本轮无代码（真闭合需要"PT 只能经自身准入入口发起"的设计），R114-15 与 R114-16 留 open。验证：宿主容器内 `npx tsc --noEmit` 通过、PT 模块与适配器 77 测试全绿、runner 62 测试全绿、两仓 `format:check` 与 PT 域 eslint 通过；判定与执行侧各做过一次"旧实现下测试红"的阴性对照。R112-10/11/20/21 随 R114-09/01/08/07 一并 fixed；R112-01（缺部分唯一索引）与 R112-02 仍 open。

收口记录（2026-12-21，registry `4e558357` 之上）：四条 open 全部落定——R114-16 与 R112-06 按 ADR-089 修（前置 fence + 终态读行）；R112-01 按 ADR-089 D3 由宿主迁移补上部分唯一索引并验过约束行为；R114-06 与 R112-02 按 ADR-090 修（行读取类门禁进执行侧）；R114-15 复核后 **withdrawn**（现有 `findUsable` 已强制四项约束，剩余部分是登记即信任的边界，写进 ADR-090「非目标」段）。验证：宿主容器 `npx tsc --noEmit` 通过、PT 77 测试全绿、evaluation 骨架 13 用例全绿、迁移 `migrate deploy` 应用成功且"约束拒绝第二条活跃行 / 终态行释放名额 / 重复行收敛后索引可建"各有一次回滚事务实测；R114-16+R112-06 与 R114-06 各做过一次"旧实现下新用例红"的阴性对照（分别 2 红、2 红）。

## round115（2026-12-26，scope=`modules: [backend-monitor]`，结构口径：整洁 / 拆分清晰 / 命名精准）

报告：`.trae/documents/reviews/expert-review-2026-12-26-round115-backend-monitor-structure.md`。锚点：newbie-modules `ff487f17`（0 dirty）、nightwatch-backend `293d833a` → `a59b6f06`（评审期间并行会话只提交 PT/runner；收工 `diff -rq` backend-monitor 仍 exit 0）→ 非 provisional。executed：容器内 prettier `--check` + eslint exit 0、宿主容器模块测试 5/5 pass。**候选 17 条 → 撤回 8 条（无需求出处 5、已声明不做 1、加固建议 2）/ 定级 9 条（P0 0、P1 0、P2 9）**；reviewer-only，未改代码。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | basis | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R115-01 | newbie-modules | 模块内同层文件分布分裂：主 controller/service/test 在根，installation controller/service/test 在子目录，DTO 两个文件两种前缀 | P2 | source | 维护/评审期 | 用户本轮「整洁、拆分清晰」+ health/heartbeat/module-hub 同构布局 | fixed：registry `3be1d2a1` — controllers/ + services/ 分层、DTO 合并进 `backend-monitor.dto.ts` |
| R115-02 | newbie-modules + nightwatch-backend | 跨模块可见符号双前缀（`BackendMonitorService` vs `MonitorInstallationService` / `MonitorInstallationView` / `Monitor*Dto` / `MonitorTokenResolver` / `MonitorApplicationRefResolver`），`@ApiTags` 两种写法（`"Backend Monitor"` vs `"backend-monitor"`） | P2 | source / live（Swagger 分组） | 维护/读者 | 用户本轮「命名精准」+ user_profile 命名条文 + 兄弟采集器完整模块前缀 | fixed：registry `3be1d2a1` + host `f2c73804` — `BackendMonitor*` 前缀、`@ApiTags("Backend Monitor")` 统一（Swagger 实测单 tag）、宿主属性 `backendMonitorInstallations` |
| R115-03 | newbie-modules | `MonitorTokenResolver` 名不符实：token 校验在共享 guard，此类只解析宿主 application 身份并节流事实写入，返回类型 `ResolvedMonitorToken` 进一步误导 | P2 | source | 读者/维护 | user_profile「含义模糊、表述别扭的标识符必须重构」+ 类注释自述 | fixed：registry `3be1d2a1` — 改名 `services/backend-monitor-ingest-identity.resolver.ts` / `BackendMonitorIngestIdentityResolver` / `BackendMonitorIngestIdentity` |
| R115-04 | newbie-modules + nightwatch-backend | 同一概念 `runtime` 在 host integration API 仍叫 `kind`（`CreateMonitorInstallationDto.kind`、`MonitorInstallationView.kind` 实际读写 `BackendMonitorAgentState.runtime`） | P2 | live（API 契约） | 维护/调用方 | nightwatch-backend ADR-078 §1 与「影响」（不保留旧字段，不做兼容层） | fixed：registry `3be1d2a1` + host `f2c73804` + frontend `99d994d8` — `runtime` 贯通，apits 重新生成，Swagger `CreateBackendMonitorInstallationDto` 属性 env/externalRef/label/runtime |
| R115-05 | newbie-modules | `RequestLogRow` / `ErrorLogRow` 声明 `installation_id`（SQL select 从未选出）且缺 `ingested_at`（select 有、响应 DTO 有）；响应 DTO 无 `installation_id` | P2 | live | API 调用方按类型读行字段 | 类型诚实性 + `backend-monitor.service.ts:57-60` 注释声明的契约 | fixed：registry `3be1d2a1` — 查询行接口移入 log-query 服务并去掉 `installation_id`、补 `ingested_at`；写行类型独立；测试断言 select 含 `ingested_at` 且不含 `installation_id` |
| R115-06 | newbie-modules | README、module docstring 与注释停留在旧架构：`@NoGuard`、自建 `BackendMonitorInstallation` token 表、`@newbie/core`、宿主手动 CH DDL，并引用不存在的 `20260930_add_installation_id_to_backend_monitor.sql` | P2 | docs | 读者 | ADR-008 / ADR-009 / ADR-097、nightwatch-backend ADR-078 | fixed：registry `3be1d2a1` — README 与 module/controller docstring 按共享 Installation、Bearer/legacy header、SDK、模块自带 CH migrations 重写 |
| R115-07 | newbie-modules | `BackendMonitorService` 混合 ingest 写入路径与日志查询路径两类职责（常量/函数交错排列），读写 API 面后续变更轴不同 | P2 | source | 维护 | 用户本轮「拆分清晰」 | fixed：registry `3be1d2a1` — 写入留在 `services/backend-monitor.service.ts`，查询拆至 `services/backend-monitor-log-query.service.ts`，controller 注入两服务 |
| R115-08 | newbie-modules | 源码内 ADR 引用在本仓编号序列下解析错误或缺仓前缀：`ADR-016`（本仓是 notification 失败框架，应为 ADR-009）、`ADR-078`（本仓是 penetration-testing，应写 `nightwatch-backend ADR-078`）、`ADR-014 baseline`（应为 ADR-008）、测试注释 `ADR-019`（本仓是凭证原语收敛，180s 窗口无对应 ADR） | P2 | docs/source | 读者 | nightwatch-backend AGENTS「跨仓引用一律写 `<repo> ADR-<n>`」+ ADR 存在性 grep | fixed（部分）：registry `3be1d2a1` — TS 引用全部修正（016→009、078 加 `nightwatch-backend` 前缀、测试移除 ADR-019 改指 `security/installation/installation-presence`）；已应用的 `V20261016000000` 第 1/9 行注释按 ADR-008 已应用迁移不可变（本机 history checksum `f05d3c72…` 与文件一致）不改 |
| R115-09 | newbie-modules | 同一形状多份声明：Facts 三份（`BackendMonitorFacts` / `touchOnIngest` 内联 / `IngestFacts`）；`create`/`list` 入参内联类型复制 DTO；分页返回匿名类型写三遍而 DTO 层已有 `CommonListResponseDto` | P2 | source | 维护 | 用户本轮「整洁、拆分清晰」+ user_profile「同一层只能有一种拼法」 | fixed：registry `3be1d2a1` — Facts 单一导出 `BackendMonitorFacts`；create/list 直接用 DTO 类型；`BackendMonitorLogPage<T>` 复用 `CommonListResponseDto` 形状 |

撤回（§7）：`InstallationController` 类名（无需求出处，三兄弟同名）、根扁平布局本身（无需求出处，已并入 R115-01）、源码字符串断言测试（无需求出处，health 同型模式）、snake_case 响应字段（无需求出处，controller 注释声明 legacy 契约）、DTO 406 行未拆（已声明不做，backlog 明写声明式 DTO 按需再评估）、`getOrThrow` 公开（加固建议 H3）、指纹 util 无独立测试（加固建议 H4）、注释提及 nightwatch（无需求出处，44 个模块文件同样提及且非业务词汇）。加固建议 H1–H6 见报告 §10，不入台账。修复优先级：R115-05 → R115-04 → R115-01/02/03/07/09（结构整改提案待用户确认）→ R115-06/08。

修复记录（2026-12-26，用户确认整改提案后执行）：R115-01..09 全部落地（R115-08 的已应用迁移注释按 ADR-008 不可变保留）。registry `3be1d2a1`（结构整改，prettier `--check` + eslint 通过），宿主 `newbie modules update backend-monitor` 重新装配并手改 8 个 application 文件，host `f2c73804`（`diff -rq` 模块与 registry 为空；`npx nest build` exit 0；宿主容器模块测试 5/5 绿），frontend `99d994d8`（apits 重新生成，`npm run lint` 0 error、`npm run build` 通过）。运行态冒烟：backend boot `Nest application successfully started` 无 DI 报错；`POST /backend-monitor/ingest` 无 token → 401 `Missing installation token: present it as Authorization: Bearer <token>.`；`GET /backend-monitor/request-logs` 无 JWT → 401；`/api-json` 含 6 条 backend-monitor 路径、单 tag `Backend Monitor`、`CreateBackendMonitorInstallationDto` 属性 env/externalRef/label/runtime（无 kind）；启动时应用待执行 CH 迁移 `20261226000000_add_cause_to_backend_monitor_error_logs`（cause 列已存在）。H1（批量上限描述模板化）、H2（select 列断言）、H5（合并同包 import）随同落地。加固建议收口（2026-12-26，registry `07de30f5` + host `166ba9ed`）：H3（`getOrThrow` 改私有）、H4（新增 `error-fingerprint.util.test.ts` 4 例，模块测试 9/9 绿）、H6（移除 exports 注释里的宿主示例名）已落地。

## round116（2026-12-26，scope=`modules: [alert-center, notification-center]`）

报告：`.trae/documents/reviews/expert-review-2026-12-26-round116-alert-notification.md`。锚点：newbie-modules `15505dd1`（0 dirty）、nightwatch-backend `5d0729f3`（0 dirty）；装配 `diff -rq` 两模块退出码均 0。executed：两模块测试因 esbuild 平台不符（linux-arm64 vs darwin-arm64）无法执行（同 R114-13 环境约束）；宿主 `tsc --noEmit` 两模块范围 0 报错。**候选 11 条 → 撤回 8 条（无需求出处 2、已声明不做 1、加固建议 5）/ 定级 3 条（P0 0、P1 0、P2 3）**；reviewer-only，未改代码。

| ID | 仓 | 标题 | severity | 暴露面 | 可达性 | basis | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R116-01 | newbie-modules | 两份模块 README「Endpoints」清单漏列已上线端点：alert-center 缺 `POST /alerts/:id/close`（controller 7 路由 vs README 6 条），notification-center 缺 `GET /notification-center/push-failures`（controller 18 路由 vs README 17 条） | P2 | docs | 文档读者/接入方 | 两份 README §Endpoints 自述契约 + controller 路由声明；先例 R29-06/R50-05 | fixed（2026-12-26 `93d7cdc0` + 宿主 `f07ccac3`：alert-center README 补 `POST /alerts/:id/close` 及其 scope 说明，notification-center README 补 `GET /notification-center/push-failures`；宿主装配副本同步） |
| R116-02 | newbie-modules + nightwatch-backend | `POST /alerts` 的 `labels` 仅 `@IsObject()`，非字符串值穿透宿主 `extractRoutingLabels`（只判 `value.length`）后在 `validateRoutingLabels` 抛 400，被 `deliver()` 吞掉且 `raise()` 忽略返回值 → 该告警通知整条静默丢失而非入口 400 | P2 | live | 持 `Alert:Create`（默认 MEMBER 组全动作，见 R50-02 证据） | `RaiseAlertDto.labels?: Record<string,string>`（alert-center.dto.ts:39-42）+ `validateRoutingLabels` 字符串要求（notification-center.constants.ts:238-247）+ ADR-101 D3；先例 R39-05 | fixed（2026-12-26 `93d7cdc0` + 宿主 `f07ccac3`：`AlertCenterService.raise()` 入口校验 labels 值类型，非字符串抛 400 + 单测；宿主 `extractRoutingLabels` 增 `typeof value !== "string"` 丢弃 + 适配器测试补非字符串标签用例） |
| R116-03 | newbie-modules | `remove()` 先 `count()` 再 `delete` 判「最后一条规则不可删」，并发删除最后两条时两请求都读到 count=2 各删一行 → 规则表空；运行期不再 seed，此后全部投递 `no-rule-matched` | P2 | live | 持 `NotificationDeliveryRule:Delete` 的操作者（并发双删） | ADR-062:135 空表不变量 + notification-delivery-rule.service.ts:193-199；先例 R39-10/R41-01 | fixed（2026-12-26 `93d7cdc0` + 宿主 `f07ccac3`：`remove()` 改为单事务内 `SELECT id ... FOR UPDATE` 锁定全部规则后判数/判存在再删；测试 mock 支持回调事务与 `$queryRaw`，新增「删至最后一条被拒」「未知 id 404」两例；宿主装配副本同步） |

撤回（§7）：`close` 缺 scope 校验（已声明不做，R61-01 已撤回且现行宿主可见性为全量项目）、`GET /alerts` 读侧无 scope 过滤（无需求出处，ADR-065 只定写端口）、`void auditLog.record` 未 await（加固建议）、首条外发失败不重试（加固建议）、reopen 不清空 `lastNotificationAt`（加固建议）、条件 `routingLabels` 无键校验（加固建议）、`buildAlertFingerprint` 冒号拼接理论碰撞（加固建议）、ADR-065 §2 `@default(60)` 与实现 1440（无需求出处，示意片段）。加固建议 H1–H5 见报告 §10，不入台账。carry-over 仍 open：R50-01、R50-02、R53-01（现仅覆盖 disabled/delete 分支）、R53-02..06、R54-01..04、R54-06。

修复记录（2026-12-26）：R116-01/02/03 全部落地，registry 提交 `93d7cdc0`，宿主 `newbie modules update --force` 收养并提交 `f07ccac3`（`newbie-modules.json` / `newbie-modules.lock.json` 随行，装配 `diff -rq` exit 0）。验证：两仓改动文件 prettier `--check` 通过；registry `eslint packages/modules/{alert-center,notification-center}` exit 0；宿主 `tsc --noEmit` 两模块范围与 `src/application/alerts/notification` 0 报错；容器 `nightwatch-shell` 内 `node --import tsx --test` 五文件 87/87 pass（含新增用例：alert-center 非字符串 labels 400；notification-center 删至最后一条被拒 / 未知 id 404；宿主适配器非字符串 routing 标签丢弃）。
