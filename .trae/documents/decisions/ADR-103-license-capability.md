# ADR-103: license —— 通用许可签发 capability 模块

状态：已采纳
日期：2026-12-29
归属：newbie-modules（`packages/modules/license` 的模块契约）。宿主装配、产品级密钥部署与 Verdatis 专属资产发布见 nightwatch-backend ADR-103（待写）；客户端契约见 ledger ADR-096 / ADR-121 / ADR-127。
关联：newbie-modules ADR-020（capability 骨架）、ADR-033（env/config 双向一致）、ADR-073（严格 RESTful）；nightwatch-backend ADR-081 / ADR-086（OAuth / OIDC 身份提供者，作为模块装配与权限审计的先例）。

## 背景

要决定什么：为桌面应用签发离线可验的许可令牌这件事，应落在一个具体宿主产品内，还是沉淀为 newbie-modules 的通用模块。

现状：

- 第一个消费方是 Verdatis 桌面端（ledger 仓）：客户端已实现 Ed25519 离线验签、机器指纹绑定、时钟回拨检测、门控与密封 Playbook 资产加载（ledger ADR-096 / ADR-121）；服务端尚无任何实现。
- 许可签发是跨产品可复用的能力：许可证、席位、机器绑定、按产品隔离的签名密钥、可插拔 token codec 与签发/续期/吊销管理面，不依赖某一个宿主的具体业务表；消费方只通过 `ownerUserId` 与宿主用户体系弱关联。
- 用户明确否定“产品养框架”的路径：不在第一个宿主产品内先写一版宿主自有实现再等待未来抽取，而是现在就按通用能力建模。
- 若做成通用模块，必须避免把第一个消费方的产品名、wire 字段解释或密封资产语义写进模块；这些属于消费方契约。

## 候选方案

- **A. 留在 nightwatch-backend 宿主 `src/application/license/`**：只有第一个消费方时改动面最小，但多产品/多宿主需要重复实现许可与席位生命周期，后续再抽模块必须拆表拆 API；违背“现在就提炼通用能力”的取向。
- **B. 新建 newbie-modules `license` capability 模块（选定）**：通用模型、签发/续期/吊销、席位、按产品密钥与 token codec、管理 API 一次成型；nightwatch-backend 用 `newbie modules add license` 装配，只保留产品专属的宿主胶水。Verdatis 的 v1 token 契约作为首个通用 codec 落地。
- **C. 每个宿主各自实现许可服务**：重复实现密码学验签/签发、席位与密钥管理，产品之间无法共用一条签发服务；不可接受。
- **D. 引入独立外部许可云服务**：当前没有第二个部署单元与运维预算依据，且会引入跨服务依赖；与现有模块装配和宿主一体部署形态不一致。

## 决策

### D1 模块边界与依赖

- 模块 key `license`，`layer: capability`，目录 `packages/modules/license/`，manifest 声明 `wiring.file: "license.module"`、`wiring.className: "LicenseModule"`、`wiring.prismaSchema: "prisma/schema.prisma"`。
- `requires.modules` 至少 `["security", "audit"]`（认证/权限与审计）。**不硬依赖 `account`**；`ownerUserId` 是宿主用户标识的 scalar 字段（参考 `order` 的 `userId` 无 FK 写法）。
- 模块内不得出现 `ledger`、`verdatis` 或其他宿主/产品名；资产密封 AAD、Playbook manifest 规则或其它消费方业务语义留在宿主侧，不进模块契约。`LicenseToken.keyWrap` 在模块中只作为 opaque claim 存储与下发。

### D2 通用数据模型（`@@schema("module/license")`）

- `LicenseProduct`：`id`、`productKey`（唯一、不可变）、`displayName`、`tokenFormat`（枚举，首个值 `ED25519_JSON_V1`）、`isActive`、`createdAt`、`updatedAt`。
- `License`：`id`、`licenseId`（唯一、对外不可猜）、`productId`（必填 FK → `LicenseProduct`）、`ownerUserId`（可选 scalar）、`expiresAt`、`tokenTtlHours`、`minAppVersion`、`entitlements`（string[]）、`maxSeats`、`revokedAt`、`createdAt`、`updatedAt`。
- `LicenseSeat`：`id`、`seatId`（唯一）、`licenseId`（必填 FK → `License`）、`fingerprint`、`label`（可选）、`boundAt`、`revokedAt`、`createdAt`、`updatedAt`。同一 license 下活跃席位的 `fingerprint` 唯一。
- `LicenseSigningKey`：`id`、`productId`（必填 FK → `LicenseProduct`）、`publicKey`、`privateKeyCipher`、`status`（`ACTIVE` / `RETIRED`）、`createdAt`、`retiredAt`。同一 product 同时最多一个 `ACTIVE` 密钥；签发只取该 active 密钥。
- 到期与吊销是字段派生事实：不存冗余 `EXPIRED` 状态列；`revokedAt` 非空即吊销。所有关系必填并由 schema 约束，避免出现无产品许可证、无许可证席位或跨产品密钥引用。

### D3 签名密钥与令牌签发

- 签名算法 Ed25519；私钥用 AES-256-GCM 加密后存 `LicenseSigningKey.privateKeyCipher`，模块只声明一个主密钥环境变量（`requires.env` 显式声明，生产必须给出，代码无默认值）；`newbie license` CLI 负责生成密钥对并打印 raw 32 字节公钥。
- 模块抽出 `TokenCodec` / 签发 adapter；`LicenseProduct.tokenFormat` 选择 codec。首个实现 `Ed25519JsonTokenCodec` 支持 `ED25519_JSON_V1`：camelCase payload JSON → Ed25519 对原始字节签名 → `v1.<base64url-no-pad payload>.<base64url-no-pad signature>`。模块内命名保持通用，不出现消费方产品名。
- 签发入口只接收 `seatId`（及可选签发/续期参数），由 `LicenseSeat → License → LicenseProduct` 推导产品、active 签名密钥、`tokenFormat` 与 codec；不暴露独立的 `productKey`/codec 参数。签名前校验时间与字段约束（`expiresAt > issuedAt`、`tokenTtlHours > 0`、`minAppVersion` 仅点分数字、`entitlements` 为字符串数组、`keyWrap` 为空或 32 字节密钥的 base64url）。
- 缺失、非法或解密失败的密钥一律 fail-closed；私钥与令牌明文不得进入日志、审计或 API 响应。

### D4 API、权限与审计

- 严格 RESTful（ADR-073）：资源集合复数，`/license-products`、`/licenses`、`/licenses/:licenseId/seats`、`/license-tokens` 等；续期与自助签发端点由 spec 定稿，不在 ADR 固化逐条路径。
- **权限只在调用层**：controller / guard 用 `@RequirePermission(PermissionAction.*, Prisma.ModelName.License*)` 完成管理端授权，自助入口在 controller 解析当前用户；service / datasource 不读请求用户或角色、不抛 `ForbiddenException`，只接收已解析的范围参数（如 `ownerUserId`、`licenseId`），范围缺失时 controller fail-closed。
- 审计经 `audit` 模块依赖写入：`AuditAction` 有限动词与 `license.*` 事件名（如 `license.created`、`license.seat_bound`、`license.issued`、`license.seat_revoked`、`license.refreshed`），行内只记 `licenseId`/`seatId`/操作者，不记令牌与密钥。

### D5 多产品与演进

- 所有许可证、席位、吊销与签名密钥按 `LicenseProduct` 隔离；API/模型以 `productId` 为上下文，保证 A 产品的令牌不可能被 B 产品验过。
- 新产品接入 = 新建 `LicenseProduct` + 生成该产品 `ACTIVE` 密钥 → 交付公钥给消费方客户端 → 消费方按 `tokenFormat` 选择 codec。产品令牌格式变化通过新增 `tokenFormat` 枚举值与 codec 实现，不改变既有 codec 语义。
- 不预留兼容层；token 契约的演进由消费方与模块共同升级 schema 版本处理。

## 跨宿主 / 演进检验（registry 模块设计必填）

- 换一个没有 `account` 模块的宿主：`ownerUserId` 是 scalar，模块只依赖 `security` 与 `audit`，可正常装配。
- 换一个没有 Verdatis 的宿主：不出现 `ledger`/`verdatis` 字样，`LicenseProduct` 与 `TokenCodec` 都是通用概念；消费方专属的资产密封与 manifest 语义留在宿主。
- 多产品共存：产品维度的密钥、codec 与席位隔离由 schema 关系与签发入口派生规则保证。
- 多部署环境：签名密钥由 `LicenseSigningKey` 按产品存放，密文由单一主密钥环境变量保护；staging/production 不复用密钥值。
- 不把消费方业务（订单、计费、用户资料）搬进模块：需要时由宿主通过 scalar 引用与 `order` 等既有模块组合。

## 影响

- newbie-modules 新增 `packages/modules/license/`：通用 Prisma 模型、`TokenCodec` 与 `ED25519_JSON_V1` 实现、密钥加密与 `newbie license` CLI、管理 API、权限与审计接入、单测。
- nightwatch-backend：`NEWBIE_MODULES_REF=origin/dev npx newbie modules add license` 装配；配置主密钥环境变量并生成 Verdatis 的 staging/production 密钥；生成并提交 `module/license` schema 的 Prisma migration；出宿主装配 ADR-103；保留 `src/application/license/` 仅做产品自身 UI/订单/资产发布胶水。
- ledger：从模块交付的公钥填入 `LICENSE_PUBLIC_KEY`；另开任务补机器指纹展示与 `license_token_refresh`；后续按模块续期契约消费，不改令牌 schema。
- 测试：模块单测需覆盖签名 fixture、密钥加密/解密、非法状态拒绝、权限分层（service 不接受身份参数）、审计事件覆盖；注册表 manifest 需通过 CLI 严格 whitelist 与 env/config 双向校验。

## 补记（2026-12-29，落地口径）

- `LicenseSeat` 增加 `lastTokenIssuedAt` 可空列：续期必须返回一枚**字符串不同**的令牌（消费方以「令牌字符串变化」判定新签发并重置离线窗口），而 v1 payload 只有固定十字段。签发时 `issuedAt` 取 `max(now, lastTokenIssuedAt + 1 秒)` 并回写该列，保证同一秒内连续签发也得到不同令牌。
- `LicenseSeat.licenseId` 外键指向 `License.licenseId`（对外唯一、不可猜的公开标识），不是内部 `License.id`；API 路径 `/licenses/:licenseId`、审计 `resourceId` 与令牌 `licenseId` 因此是同一个值。
- 活跃席位「同 license 同 fingerprint 唯一」与「同 product 至多一个 ACTIVE 密钥」均由 service 在事务内检查（Prisma schema 无法表达 partial unique index），schema 注释已写明。
- 自助签发/续期入口定为 `POST /license-tokens/self`（`@RequireOwner()`，按 `ownerUserId` 收窄）；管理端签发为 `POST /license-tokens`（`Create License` 权限点）。两者共用同一 `LicenseTokenSigner` 派生链。

## 补记（2026-12-29，概念改名 seat → device）

系统尚未上线，无兼容层；模块内「席位 / seat」概念整体改名为「设备 / device」，语义不变（一个 device 仍是一条机器绑定：fingerprint + label）：

- 模型 `LicenseSeat` → `LicenseDevice`，字段 `seatId` → `deviceId`、`maxSeats` → `maxDevices`，`License` 关系 `seats` → `devices`；`boundAt`、`label` 不变。
- API `/licenses/:licenseId/seats[/:seatId]` → `/licenses/:licenseId/devices[/:deviceId]`，`POST /license-tokens` body `seatId` → `deviceId`，响应字段 `seatId` → `deviceId`。
- 审计事件 `license.seat_bound` / `license.seat_revoked` → `license.device_bound` / `license.device_revoked`（`LicenseAuditEvent.DEVICE_BOUND` / `DEVICE_REVOKED`）。
- 令牌 payload `seatId` → `deviceId`；`schemaVersion` 保持 `1`（未上线直接改字段，不升版本）。
- 文案口径：`label` 中文「设备名称」、`maxDevices` 中文「设备上限」。
- 同步范围：模块 README、DTO/Swagger 描述、service/controller 方法名（`listDevices` / `bindDevice` / `getDevice` / `revokeDevice` / `signForDevice`）、测试夹具；消费方同批改名（nightwatch-backend 装配与 migration、ledger 客户端 `device_id` / `DeviceMismatch`），见各自 ADR 补记。

## 补记（2026-12-29，主密钥环境变量改名）

`LICENSE_KEY_ENCRYPTION_KEY` 与客户端用户粘贴的 license key（签名令牌）撞词，且它实际加密的对象是 `LicenseSigningKey.privateKeyCipher`（Ed25519 签名私钥）。系统未上线、staging / production secret 尚未写入，直接改名、无兼容层：

- 环境变量 `LICENSE_KEY_ENCRYPTION_KEY` → `LICENSE_SIGNING_KEY_ENCRYPTION_KEY`；`requires.config` 路径 `license.keyEncryptionKey` → `license.signingKeyEncryptionKey`。
- 模块常量 `LICENSE_KEY_ENCRYPTION_ENV` / `LICENSE_KEY_ENCRYPTION_CONFIG_PATH` → `LICENSE_SIGNING_KEY_ENCRYPTION_ENV` / `LICENSE_SIGNING_KEY_ENCRYPTION_CONFIG_PATH`；解析函数 `parseLicenseKeyEncryptionKey` → `parseLicenseSigningKeyEncryptionKey`。
- 同步：manifest、README、CLI 注释与测试；nightwatch-backend 重新装配并更新 `.env.example` / `deploy/stack.yml` / `modules.config.ts` 与宿主 ADR-103 补记；ledger 无引用。

## 补记（2026-12-29，P1：自助许可证列表与状态筛选）

- 新增自助只读端点 `GET /licenses/self`（`@RequireOwner()`，按 `ownerUserId` 收窄）：返回调用者名下许可证（按创建时间倒序），字段 `licenseId`、`productKey`、`displayName`、派生 `status`（`active` / `expired` / `revoked`）、`expiresAt`、`revokedAt`、`maxDevices`、`activeDevices` 与活跃设备摘要（`deviceId`、`label`、`fingerprintPrefix`、`boundAt`、`lastTokenIssuedAt`）；别人的许可证与不存在的同样不可见。
- `GET /licenses` 增加可选 `status` query 筛选：`revoked`（`revokedAt` 非空）优先于 `expired`（`revokedAt` 为空且 `expiresAt <= now`），其余为 `active`；未知值返回 400。状态始终派生，不落库。
- 无 schema / migration 变更；管理端路由权限点不变（自助路由只挂 `@RequireOwner`）。

## 补记（2026-12-29，验签公钥常量改名）

ledger 客户端验签公钥常量由 `LICENSE_PUBLIC_KEY` 改名为 `LICENSE_SIGNING_PUBLIC_KEY`，与服务端 `LicenseSigningKey` / `LICENSE_SIGNING_KEY_ENCRYPTION_KEY` 对齐；公钥交付 ledger 时填入新常量（模块侧无代码改动）。

## 补记（2026-12-29，自助开通：term 选择即开通）

- `POST /license-tokens/self` 新增可选 `term`（`month` / `quarter` / `year`，`@IsIn` 校验）：携带时先为调用者开通或延长许可证，再绑定/复用设备并签发令牌；不带时保持原语义（必须已有有效许可证）。返回仍为 `LicenseTokenResponseDto`。
- 开通语义：调用者在该产品下按 `createdAt` 取最新一张非吊销许可证——未过期则在其 `expiresAt` 上叠加 1 / 3 / 12 个日历月（UTC，月末截断：`1-31 + 1 月 = 2-28/29`），已过期则从 `now` 重新起算；没有任何许可证则按自助默认值新建（`tokenTtlHours` 72、`minAppVersion` `0.1.0`、`maxDevices` 1、`entitlements` `[]`），之后仍可由管理端调整。吊销的许可证不可被自助开通重新打开：显式 `licenseId` 吊销直接 400；隐式查询只要该用户名下该产品存在已吊销许可证（且没有非吊销许可证）即 400，避免吊销被申请入口绕过。
- 签名能力预检：`LicenseTokenSigner.assertProductCanSign` 在新建/延长写入之前校验存在 `ACTIVE` 密钥、私钥可解密且 `tokenFormat` 受支持；缺密钥材料返回 503 且不产生任何写入。
- 审计：新建发 `license.created`，延长发 `license.updated`（detail 含 `expiresAt` / `term`），随后照常 `license.device_bound` 与 `license.issued` / `license.refreshed`。
- 日期计算独立在 `license-terms.ts`（`addCalendarMonths` / `expiryForTerm`），`license-terms.test.ts` 锁定月末截断、叠加与过期重算；常量 `LICENSE_TERMS` / `LICENSE_TERM_MONTHS` / `LICENSE_SELF_PROVISION_DEFAULTS` 在 `license.constants.ts`。
