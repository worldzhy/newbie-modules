# ADR-080: penetration-testing 恢复权限组访问契约

状态：已采纳
日期：2026-12-14
归属：registry 模块契约；nightwatch 宿主导航与种子实施见 nightwatch-backend ADR-088
Supersedes: ADR-078 D4 的“仅登录、不使用 `@RequirePermission`、不维护 penetration-testing 权限组”条款及 Cross-host check 的身份行；其余当前配置、Run 快照、执行边界与调度契约继续生效

## 背景

ADR-078 在删除授权审批模型时，同时把 penetration-testing 改成所有已登录用户均可访问，并取消接口原子权限和权限组。该决定使 PT 与 security-evaluation、developer-evaluation 的访问模型分叉；nightwatch 按静态入口理解实施后，顶部导航实际没有生成 PT 入口。

2026-12-14 用户重新拍板：PT 应与 SE、DE 使用相同方式，由 PermissionGroup 驱动导航和访问权限。配置快照切换不因此回退，授权申请、审批、撤销等已删除概念也不恢复。

## 候选方案

### A. 保持仅登录访问，由宿主增加静态导航

模块接口继续只依赖全局认证，各宿主自行硬编码 PT 导航和页面可见性。该方案需要永久维护 PT 特例，且导航可见性与接口访问控制不能复用同一权限组事实。

### B. 恢复 PermissionGroup 与原子权限

模块 HTTP 面恢复 `@RequirePermission`，宿主通过权限组种子、角色绑定和既有数据驱动导航暴露 PT。该方案与 SE、DE 同构，不引入 PT 专属导航分支。

## 决策

采用 B。

- 全局登录认证仍然保留；所有 PT HTTP 端点同时声明原子权限。
- 目标与验证使用 `PenetrationTestingTarget` 的 Create / Update / List / Get；当前配置使用 `PenetrationTestingConfiguration` 的 List / Update；测试对象使用 `PenetrationTestingTestObject` 的 Create / List；执行审计使用 `PenetrationTestingExecution` 的 List / Get。
- Run 使用 `EvaluationRun` 的 Create / List / Get / Update，finding 使用 `EvaluationFinding.List`，result 使用 `EvaluationResult.List`，与 SE、DE 共用 evaluation 骨架的授权方式一致。
- playbook 目录使用 `PenetrationTestingTarget.List`，不新增只服务固定代码常量的虚拟资源。
- 权限只属于 HTTP 调用边界；服务层继续不解析用户、角色或归属关系，内部调度直接调用服务，不经过 HTTP 权限装饰器。
- 不恢复 `PenetrationTestingAuthorization`、审批端点、审批字段或 ADMIN 专属审批原子。`createdBy`、`requestedBy` 仍只承担审计职责。

## Cross-host check

| 维度 | 框架层（registry） | 宿主层（nightwatch-backend ADR-088） |
| --- | --- | --- |
| 身份 | 全局会话提供操作者身份，接口声明通用资源与动作 | 通过内置角色与 PT PermissionGroup 绑定授权 |
| 导航 | 不定义宿主导航，不保存宿主菜单数据 | 权限组种子驱动既有顶部导航，无静态 PT 特例 |
| 页面门禁 | 不依赖前端组件 | `/penetration-testing` 使用与 SE、DE 相同的 `RequirePermission` 路由门禁 |
| 资源枚举 | 仅使用模块自身模型与既有 evaluation 模型 | 按 `module/penetration-testing` 和 `module/evaluation` 命名空间派生原子 |
| 安全边界 | 目标验证、公网地址、配置快照、分级预算和清理门禁不变 | 不恢复授权审批，不改变 runner 与调度器 |
| 可移植性 | 任意宿主可用其 PermissionGroup 体系授予相同原子 | 种子与角色绑定属于宿主实施 |

## 影响

- 未持有 PT 权限组的自定义角色不再能调用 PT 接口，也不会看到对应导航；这是恢复统一访问模型的预期结果。
- 宿主必须保证 PT 路由引用的原子均可由命名权限组授予，避免只有超级用户可达。
- ADR-078 的当前配置、不可变 Run 快照及授权概念删除继续有效；本决策只改变身份与访问控制边界。
