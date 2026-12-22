# ADR-093: 归属验证由平台级定时任务衰减，读路径不做 I/O

状态：已采纳
日期：2026-12-21
归属：registry 模块契约（security-evaluation）+ 宿主定时任务
Supersedes: ADR-044 的“惰性重验”条款；ADR-053 的触发方式（阈值与失败计数语义不变）

## 背景

round112 R112-09 报告的机制是“项目读请求触发外部 DNS/HTTPS 与写库，GET 有副作用”。按当前代码复核，该机制**不成立**：读路径（`subjectIdsOfProject` / `projectIdsBySubject`）只读宿主行；`listActiveVerified` 的唯一调用方是 `ProjectSubjectProvider.listSubjects`，而它自 ADR-079 删除 scan job 后已无生产调用方（全仓 grep 只剩测试）。

但复核暴露了更深的问题：惰性重验**既没有调用方，也没有替代触发点**。

- `VERIFIED` 永不衰减：域名易主后仍会被 L1–L4 当作已验证目标；
- 模块声明的重验间隔（`SECURITY_EVALUATION_WEB_ORIGIN_VERIFICATION_INTERVAL_DAYS`）与失败阈值（ADR-053）成了装饰，README 与 schema 注释仍声称会重验；
- 触发点挂在“某个消费者会调用的方法”上：任何把 `listSubjects` 接回读路径的改动，都会把外部 I/O 与写库带到 GET 请求上。

共同根因：重验的触发被写成某个读方法的行为，而不是一项明确的平台职责。

## 决策

### D1. 重验是平台级定时工作，唯一入口 `reverifyDue()`

`SecurityEvaluationWebOriginService.reverifyDue(now?)` 选出 `isActive + VERIFIED` 且证明时间早于配置间隔的行，逐行走既有的 `checkVerification`；单行异常或探测失败只记一次失败并继续（ADR-053 的连续失败计数与阈值语义不变），返回 `{ checked, failed }`。端口未绑定时 fail-closed（抛接线错误），不静默跳过。

宿主以每日平台级任务 `security-evaluation.verification` 调用它（ADR-079 允许平台级每日任务，且它不枚举 subject、不派发 run）。验证仍然只经宿主绑定的 `SECURITY_EVALUATION_VERIFICATION_FETCH_ACCESS` 端口发生。

### D2. 读路径不探测、不写库

- 删除 `listActiveVerified`：它除了“顺带重验”没有别的行为，且已无消费者。
- 删除 `evaluation` 骨架里的 `resolveAssetVerificationStatusForSubmission`（惰性重验的共享实现；penetration-testing 的用法已在 R112-10 移除）。

### D3. 宿主删除死枚举器

删除 `ProjectSubjectProvider.listSubjects` 及其 web-origin 分支：ADR-079 删除 scan job 后它已无调用方，主体注册改由显式 `POST /subjects` 完成。provider 只保留归属读模型（`subjectIdsOfProject` / `projectIdsBySubject`），构造上不再持有模块服务依赖。

### D4. 准入与手动检查不变

run 创建仍按行上存储的 `verificationStatus` 判定；`POST /subjects/:subjectId/material/verification/checks` 仍由操作者显式触发。衰减只由定时任务推进。

## 影响

- `security-evaluation/assets/security-evaluation-web-origin.service.ts`：新增 `reverifyDue`，删除 `listActiveVerified` 与 `SecurityEvaluationWebOriginTarget`。
- `evaluation/evaluation-asset-verification.ts`：删除惰性重验 helper 与 `AssetVerificationRow`。
- 宿主 `src/application`：删除死枚举器；新增 `security-evaluation.verification` 任务并注册（schedule 行由声明在启动时补齐，无迁移）。
- 测试：`security-evaluation-web-origin.test.ts` 的惰性用例替换为 `reverifyDue` 四例（间隔过滤、阈值降级、单行异常不中断、端口未绑定 fail-closed）；`project-subject.provider.test.ts` 改为归属读模型契约（不再有模块调用）。
- 无端口、事件、字段或 Prisma 结构变更；`prisma/schema.prisma` 仅注释同步。