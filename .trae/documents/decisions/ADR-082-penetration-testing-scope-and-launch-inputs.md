# ADR-082: penetration-testing 目标范围配置与发起时运行输入

状态：已采纳
日期：2026-12-14
归属：registry 模块契约；宿主迁移与 runner 能力见 nightwatch-backend ADR-089
Supersedes: ADR-078 的 D1（配置表形状与按等级行）、D2（`POST /runs` 只接收 `subjectId` 与 `level`）以及 D5 中按等级读取配置的路由；ADR-078 的目标身份、criteria、预算、互斥、清理门禁与审计契约继续生效
Superseded by: ADR-086（D4 的能力端口形状与 L3 就绪口径）；D1–D3、D5、D6 继续生效

## 背景

ADR-078 把“每目标每等级一份当前配置”作为唯一配置真源。落地后暴露出两类问题：

1. 配置表混装了两种寿命不同的状态。`allowedCidrs` 属于目标级执行范围，四份重复；`findingId` / `attackClass` / `playbookId` / `testObjectId` 属于“这一次要对什么动手”，属于单次运行的选择。把它们固定在设置里，导致同一目标的 L3 设置只能指向一条发现、L4 只能指向一个对象，换一条发现就要改设置，历史又只能靠快照还原。
2. 设置页无法被正确填写。L3 的 `findingId` 是手填 UUID 的自由文本输入框，而发现列表（含编号）在运行详情对话框里，操作者拿不到可复制的值；L4 的维护窗口是绝对时刻，写完当天之后就永远过期。

penetration-testing 尚未实际投入使用，因此本次直接重构持久层与 wire，不为旧数据保留兼容分支。

## 决策

### D1. 配置表收缩为目标执行范围

`PenetrationTestingConfiguration` 改为“每个目标一行”：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `Uuid` | 范围身份；Run 作为 `configurationId` 追踪来源 |
| `subjectId` | `Uuid` | 目标 subject；唯一键，跨 schema 标量，无 FK |
| `allowedCidrs` | `String[]` | 四个等级共享；空数组表示仅要求公网地址 |
| `maintenanceWindow` | `Json?` | 仅 L4 使用：每日窗口 `{ startTime, endTime, timezone }` |
| `createdAt` / `updatedAt` | `DateTime` | 覆盖保存时更新 |

删除 `level`、`findingId`、`attackClass`、`playbookId`、`testObjectId` 五列，唯一键由 `(subjectId, level)` 改为 `subjectId`。等级维度不再存在于持久层：四个等级共享同一份执行范围，避免“更高等级用更宽范围”这类只能靠约定维持的不一致。

同一目标的 L4 恢复语义沿用 ADR-078 D3：保存该目标的执行范围（`updatedAt` 向前）表示操作者已确认从 `CLEANUP_FAILED` 恢复。

### D2. 单次运行的选择在发起时传入

`POST /penetration-testing/runs` 的写契约扩展为：

| 等级 | 必填运行输入 | 拒绝的字段 |
| --- | --- | --- |
| L1 / L2 | 无 | `findingId`、`attackClass`、`playbookId`、`testObjectId` |
| L3 | `findingId`、`attackClass` | `playbookId`、`testObjectId` |
| L4 | `playbookId`、`testObjectId` | `findingId`、`attackClass` |

跨等级的字段一律拒绝（`BadRequest`），与 ADR-078 的封闭联合校验同一写法。快照形状不变：

- L1/L2：`{ allowedCidrs }`
- L3：`{ allowedCidrs, findingId, attackClass }`
- L4：`{ allowedCidrs, maintenanceWindow, playbookId, testObjectId }`

`allowedCidrs` 与 `maintenanceWindow` 来自执行范围，其余来自本次调用。快照仍然写入 evaluation 骨架的 `judgmentConfig`，执行侧依旧只读快照，不回读当前范围。`configurationId` 从“等级配置行”变为“目标范围行”，语义仍是来源追踪。

### D3. 维护窗口改为每日时段

`maintenanceWindow` 变为 `{ startTime: "HH:mm", endTime: "HH:mm", timezone: <IANA> }`，表示时区内的每日重复窗口；`endTime <= startTime` 表示跨零点的窗口，`endTime == startTime` 非法。时区按 IANA 名称校验（`Intl` 无法识别的名称拒绝保存）。绝对时刻窗口无法在设置页长期有效，也没有调度器可以在一次窗口内自动派发，因此不再保留。

### D4. 门禁增加“等级能力”判断

新增宿主端口 `PENETRATION_TESTING_RUNNER_CAPABILITY`：

```ts
interface PenetrationTestingRunnerCapability {
  levels(): readonly PenetrationTestingLevel[];
}
```

模块在门禁中按该端口的自述判断等级是否可执行，不可执行时给出 `LEVEL_NOT_SUPPORTED`。端口未绑定时等级集合为空，即“本部署不能执行任何等级”，fail-closed，而不是先显示就绪再在 runner 侧失败。能力是部署事实（runner 镜像里实现了哪些引擎），不是每个目标的设置，因此不进配置表、也不进快照。

### D5. HTTP 契约

- `GET /penetration-testing/targets/:subjectId/configuration` 返回 `{ configuration: 范围 | null, levels: [{ level, isReady, issue }] }`。
- `PUT /penetration-testing/targets/:subjectId/configuration` 覆盖保存范围（`allowedCidrs` 必填，`maintenanceWindow` 可选）。
- `POST /penetration-testing/runs` 接收 `{ subjectId, level }` 加 D2 的等级字段。
- 删除 `.../configurations/:level` 与四等级列表路由。

就绪投影（`levels`）只表达“这个等级能否发起”，即目标可用性、范围存在性、runner 能力与 L4 环境/窗口/恢复条件；L3 的发现与攻击类别、L4 的 playbook 与测试对象属于发起输入，由各自的入口在派发时校验，不再出现在设置就绪里。

### D6. 数据迁移

nightwatch-backend ADR-089 定义迁移：直接删除旧 `PenetrationTestingConfiguration` 行（等级行无法折叠为范围行，且模块未投入使用），删除五列，重建唯一键。迁移后操作者在设置页保存一次执行范围即可。历史 Run 的 `judgmentConfig` 不改写：`configurationId` 继续指向已删除的旧行 id，作为不透明来源标识保留。

## Cross-host check

| 维度 | 框架层（registry） | 宿主层（nightwatch-backend ADR-089） |
| --- | --- | --- |
| 执行范围 | 表结构、CIDR 校验、每日窗口解析与校验、upsert | Prisma migration 删列重建唯一键；设置页只写范围 |
| 运行输入 | startRun 按等级校验并生成快照 | 三个入口（扫描、发现验证、实验台）分别提供等级字段 |
| 等级能力 | 门禁消费 `PENETRATION_TESTING_RUNNER_CAPABILITY` | runner `/healthz` 自述能力；宿主 env 声明实际可执行等级 |
| 执行边界 | 快照只读；公网 + CIDR + 预算 + 互斥 + 清理 | runner 网络隔离与 playbook 不变 |

## 影响

- 配置语义更窄：一个目标一份范围，四个等级共享。
- 换发现或换测试对象不再需要改设置，只需要重新发起。
- L3/L4 在没有引擎或没有登记对象时不会被显示为“就绪”。
