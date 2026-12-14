# ADR-083: penetration-testing 跳过所有权验证的旁路开关

状态：已采纳
日期：2026-12-15
归属：registry 模块契约

## 背景

penetration-testing 的目标在发起运行前必须通过所有权验证（DNS TXT 或 `.well-known` 发布 token，见 newbie-modules ADR-074）。这是 fail-closed 安全不变量：gate 准入（`evaluatePenetrationTestingGate` 的 `TARGET_NOT_VERIFIED`）与执行时二次校验（`PenetrationTestingEvidenceProvider.collect`）都要求 `verificationStatus === "VERIFIED"`，否则拒绝运行。

部分目标（内网、临时环境、无法配置 DNS/文件的资产）无法完成所有权验证，但操作者仍需对其发起扫描。需要一个显式开关，打开后运行不再把验证通过作为前置条件。

这个开关削弱的是安全闸门，必须可追溯、可复查，且不能让已吊销（`REVOKED`）或已停用（`isActive = false`）的目标绕过。

## 候选方案

1. **专用端点切换旁路（选定）**：`PenetrationTestingTarget` 加 `skipVerification Boolean @default(false)`；新增 `PATCH /penetration-testing/targets/:subjectId/verification-bypass`，body `{ skipVerification: boolean }`，只写这一列。gate 与 evidence provider 在校验前先看该列。
2. 复用 `PATCH /targets/:subjectId`：在现有 material patch DTO 上加可选 `skipVerification`，`update` 里单独处理该列。
3. 不做开关：要求所有目标都完成验证，无法验证的资产不纳入渗透测试。

## 决策

### D1. 持久化字段

`PenetrationTestingTarget` 新增：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `skipVerification` | `Boolean` | `false` | `true` 时运行准入与执行不再要求 `VERIFIED` |

肯定式布尔：`true` 与 UI 开关"打开"同向，避免反向字段（`verificationRequired` 默认 `true`）导致"开开关 = 设 false"的语义错配。

### D2. 专用写端点，不复用 material patch

新增 `PATCH /penetration-testing/targets/:subjectId/verification-bypass`：

- body：`{ skipVerification: boolean }`（`@IsBoolean` 必填）
- 权限：`Update` on `PenetrationTestingTarget`（与 material patch 同权）
- 响应：更新后的 target material（含 `skipVerification`），前端据此刷新

不复用 `PATCH /targets/:subjectId` 的决定性理由：material patch 自带"environment / declaredPorts / targetPaths 任一变更 → 重置 verification 为 `PENDING`"的不变量（`PenetrationTestingTargetService.create` 的 `materialChanged` 判定）。旁路开关是与 material 正交的另一条语义，混进同一 patch 会让 `update` 分叉（flag 不走 `create`），调用方也容易在改 material 时误带 flag。独立端点让两条写路径职责单一。

注册（`POST /targets`）不接受 `skipVerification`：新目标默认 `false`，只能在注册后显式切换，避免注册时顺手打开旁路。

### D3. 旁路覆盖范围与不覆盖项

开关 ON 时**放行**两处：

1. gate 准入：`evaluatePenetrationTestingGate` 跳过 `TARGET_NOT_VERIFIED` 检查。`readiness`、`requireForRun`、`assertSnapshotForExecution` 共用同一 gate，因此就绪投影、运行准入、执行重校验三处一致放行。
2. 执行时二次校验：`PenetrationTestingEvidenceProvider.collect` 跳过 `verificationStatus !== "VERIFIED"` 断言。

开关 ON 时**仍拒绝**：

- `verificationStatus === "REVOKED"`：已吊销的目标不可复活（`create` / `checkVerification` / `verificationChallenge` 已拦，gate 与 evidence provider 显式先判 `REVOKED`，不被旁路放过）。
- `isActive === false`：停用是另一回事，旁路只管验证，不管启停。

### D4. 验证生命周期独立于旁路

旁路开关不改变 `verificationStatus` 的流转：`checkVerification` 仍按探测结果在 `PENDING / VERIFIED / FAILED` 间迁移，`verificationFailureCount`、`verifiedAt` 照常更新。操作者打开旁路后仍可手动 Verify，状态照常显示在徽章与设置页；旁路只决定运行是否把 `VERIFIED` 当前置条件，不替操作者做验证。这样关闭旁路后，目标立即回到正常的验证要求，无需补做任何状态修复。

## 跨宿主 / 演进检验

- 字段与端点都是模块自有契约，不引入宿主概念；任何消费宿主装配后即获得旁路能力，宿主无需提供额外端口。
- 权限沿用模块既有的 `RequirePermission(Update, PenetrationTestingTarget)`，宿主 RBAC 配置不变。
- 不引入新的运行时端口（scanner / destructive-action / verification access 均不变），演进为"按等级分别配置是否需要验证"时，可在本列基础上扩展为等级维度而不破坏当前布尔语义。

## 影响

- 更容易：无法完成 DNS/文件验证的目标也能发起 L1–L3 扫描与 L4 行动。
- 更难：安全上多了一条操作者主动开启的弱化路径，因此必须可追溯——切换走专用端点、落 `updatedAt`，前端在设置页显式展示当前状态。生产目标的旁路仍受 L4 环境门禁（仅 `NON_PRODUCTION` 允许 L4）约束。
- 后续工作：nightwatch-backend 生成对应 prisma migration（已上线，schema 版本化）；前端 apits 重生成后加 Switch 控件。
