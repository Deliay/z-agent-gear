---
description: 控制器工作流最大并发限制与排队调度（Issue #882）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：Controller.maxConcurrentWorkflows 默认 2 热生效与只读并发概览、WorkflowInstance 级并发槽位与节点 QUEUED/恢复意图/返工上下文持久化、FIFO 有序队列与出队预约租约、占位/入队失败回滚、resumeFailed 温和超额与兄弟排空、ALS 脱离与系统工作区还原、controller-api/cloud-controller/admin-api/agent-controller 零改动审计、agent-web 控制器并发设置、统一状态矩阵、详情/画布/索引筛选展示、数据模型与迁移、测试矩阵、上线单与计划期裁决
type: Permanent
tags: [工作流, 控制器, 并发限制, 排队调度, QUEUED, 实现方案]
---

# 控制器工作流最大并发限制与排队调度 - 实现方案

**功能名称**：控制器工作流最大并发限制与排队调度（Issue #882）
**关联提案**：[[../proposals/20261223-feat-controller-workflow-concurrency-queue.md]]
**关联 PRD**：[[../../product/draft/20261223-controller-workflow-concurrency-queue.md]]
**关联 Issue**：[Deliay/z-agent-gear#882](https://github.com/Deliay/z-agent-gear/issues/882)
**计划版本**：v1.0
**创建日期**：2026-12-23
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261223-controller-workflow-concurrency-queue`
**主 PR**：[Deliay/z-agent-gear#884](https://github.com/Deliay/z-agent-gear/pull/884)（base: `main`；本实现方案、独立 API spec 与实现期文档小修随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/30-控制器/00-上下文概览.md`、`30-控制器/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`60-工作流/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`。本计划**不新增领域事实**；按审核待确认 1/2 在实现期对两处文字与字段摘要行做对齐（内部继承排空临时项仅不计排队计数/队列列表，实例已持槽计入活跃计数；节点字段摘要行补列 `queueReworkReason` / `queueReworkFromNodeId`），不改聚合结构、状态机语义或权限口径。

> 本计划是已评审 [[../proposals/20261223-feat-controller-workflow-concurrency-queue.md]]（技术提案 v1.0）与 [[../../product/draft/20261223-controller-workflow-concurrency-queue.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、锁序与状态机口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261223-feat-controller-workflow-concurrency-queue-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/workflow-concurrency-queue.test.ts` 与 `workflow-concurrency-queue-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下六组改动：

1. **契约与运行时 schema（contract）**：`contracts/agent-controller.graphql` 追加 `ControllerWorkflowConcurrency` / `ControllerWorkflowQueueEntry`、`Controller.maxConcurrentWorkflows: Int!`、`Controller.workflowConcurrency: ControllerWorkflowConcurrency!` 与 `setControllerMaxConcurrentWorkflows(controllerId, maxConcurrentWorkflows): Controller!`；`contracts/workflow.graphql` 的 `WorkflowNodeStatus` 追加 `QUEUED`，`WorkflowNode` 追加 `queuedAt: String` 与派生只读 `queuePosition: Int`。`servers/agent-api/src/graphql/schemas/{controller,workflow}.ts` 逐字段镜像并补双写守卫测试。
2. **配置、持久化与迁移（backend / infra）**：`controllers.maxConcurrentWorkflows` 默认 `2`、`1..100` 双重校验与读侧归一；`workflowinstances` 新增实例级槽位/队列/预约租约字段与节点 `queuedAt` / `queueIntent` / `queueTargetStatus` / `queueReworkReason` / `queueReworkFromNodeId`；新增 `workflowconcurrencystates` 集合（`controllerId` 唯一、`nextQueueSeq` 原子递增）；新增幂等迁移 `051-workflow-concurrency-indexes` 创建 slot/queue/claim expiry 与 unique 索引并登记启动迁移。
3. **并发调度核心（backend）**：`WorkflowConcurrencyScheduler` 按控制器 `KeyedMutex` 串行化容量判定、条件占位/入队、FIFO `queueSeq` 分配、出队预约（`queueClaimedAt` / `queueClaimExpiresAt` / `queueClaimToken`，默认租约 120s）、锁外实例激活、启动无条件回收 + 周期 10s 仅回收过期僵死预约、控制器离线暂停与上线恢复、异常不变量自愈；全部控制器级 DB 读写脱离请求 ALS，出队单实例按持久化归属还原系统工作区上下文；`wake(controllerId)` 只捕获 `controllerId` 且异步重新脱离上下文。
4. **工作流引擎与入口集成（backend）**：`WorkflowEngine` 在 `start` / `rework` / `resume` / `restart` 入口按实例已持槽继承或控制器锁门控获取/排队；整次级联（含 FLAG 穿透/复工/返工）完成后才释放槽位并锁外唤醒；`resumeFailed` 温和超额不排队且提交后异步排空同实例兄弟 `QUEUED` 节点；`rework` 入队持久化返工原因/来源、仅真正进入 `REWORK` 时写 `reworkCount+1`/`reworkedAt` 一次、`QUEUED(REWORK)` 二次打回仅覆盖上下文；占位/入队条件写入 DB 并同步内存文档，转移失败在实例锁内重读并条件回滚、槽位回滚后锁外 `wake`；删除队列/实例、接续换绑、归档、中断自动重试、队首启动失败（HOL）按提案 §5.3 收敛；`QUEUED` 操作边界（编辑/完成/打回/立即失败/重启拒绝）由服务层/状态机强制。
5. **读模型、投影与派生工作流边界（backend）**：`Controller.workflowConcurrency` 按请求工作区可见性只读装配（active/queued/slotsAvailable/queue，扣减在途预约；批量 loader 避免 N+1）；`WorkflowNode.queuePosition` 按控制器批量计算排位且单节点 mutation 返回可解析；`pr-check-run-sync` 显式将 `QUEUED` 投影为 `queued/排队中`；管理工具派生工作流独立计槽、同控制器已满或上限为 1 时返回可选 `concurrencyNotice` 并更新工具描述。
6. **前端与测试收口（frontend / qa）**：`apps/agent-web` 控制器配置页新增「工作流并发」设置区（按需单控制器查询 `controller(id)` 的 `maxConcurrentWorkflows` / `workflowConcurrency`、`1..100` 整数校验、保存反馈与热生效、概览+有序队列列表、轻量按需刷新）；`status-matrix.ts` 新增 `QUEUED` 视觉与 `--color-queued` 别名；节点树/画布/详情抽屉/卡片/索引筛选展示排队状态、排位与进入时间并屏蔽操作入口；PR Check Run/领域模型/迁移/单测/API 集成测试/E2E 黄金路径与上线单收口。

### 1.2 在范围

- **contract**：`contracts/agent-controller.graphql`、`contracts/workflow.graphql` 追加式增量；`servers/agent-api/src/graphql/schemas/controller.ts`、`workflow.ts` 镜像与契约守卫。
- **backend（`servers/agent-api`）**：控制器模型/服务/resolver；工作流实例模型/调度器/引擎/实例删除与接续服务/PR Check Run 同步/管理工具/GraphQL 映射与请求级 loader；新增模型、纯规则模块、调度器、运行时装配、并发只读查询模块与迁移 051；对应单测/集成测试。
- **frontend（`apps/agent-web`）**：GraphQL 文档/手写类型/codegen 生成物；`lib/status-matrix.ts`、`lib/workflow-instance-filter.ts`、`index.css` 语义别名；控制器配置页并发设置组件；节点树/详情抽屉/画布节点卡/MiniMap/实例卡片/索引页展示与测试。
- **docs / qa**：本实现方案、独立 API 集成测试 spec、领域模型实现期文字小修、`tests/api` 新独立套件与既有 API/E2E 回归。

### 1.3 不在范围

- **其它后端服务代码**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` **零改动**（审计见 §3.2.4）；不改控制器 Socket.IO 协议、资源进程域协议、会话 ACP 协议、模型网关限流。
- **前端 `apps/admin-web`**：不消费 `contracts/agent-controller.graphql` 与工作流契约，零改动。
- **高级排队能力**：不支持插队/优先级队列/人工调整队列顺序/抢占或驱逐执行中工作流；一期仅受控执行节点（当前即 AI 节点）限流，HUMAN/FLAG 不排队不占槽；不按节点粒度限流；不跨控制器共享队列/全局并发；`ResourceScope` 状态机与隔离模式口径不变。
- **数据回填**：存量 `controllers` / `workflowinstances` 字段缺失按默认值读侧解释，不强制回填；但**索引必须迁移**（生产 `autoIndex=false`），由迁移 051 幂等创建。
- **其它文档**：不修改已评审 PRD 与技术提案正文（审核待确认 3/4 可选文字同步不纳入本计划；如需可在后续文档节点处理）；不新增 L4 全栈 E2E 穷举用例（仅 1 条黄金路径/既有回归）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与守卫<br/>contracts + agent-api schemas + 双写测试先红"]
    P1["Phase 1 模型/迁移/配置<br/>controller/workflow-instance/state 模型<br/>迁移 051 + 配置 env + 单测"]
    P2["Phase 2 纯规则与调度器内核<br/>concurrency-rules / scheduler / query / runtime<br/>锁/FIFO/预约/回滚/对账/ALS 单测"]
    P3["Phase 3 引擎与入口集成<br/>engine QUEUED 门控/继承/释放/返工上下文/resumeFailed<br/>instance 删除/编辑/continuation/admin-tools/pr-check-run"]
    P4["Phase 4 GraphQL 读模型与映射<br/>Controller 字段/mutation/概览 loader<br/>WorkflowNode queuePosition/queuedAt/单节点 mutation"]
    P5["Phase 5 前端 L1/L2<br/>contracts 生成物 + types/docs + status-matrix/filter<br/>ControllerConfigPage 并发区 + 工作流组件 + 测试"]
    P6["Phase 6 QA 收口<br/>API spec 落地 + 全量回归 + E2E 黄金路径<br/>领域模型文字小修 + 上线单/验收 checklist"]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P0 --> P5
    P3 --> P5
    P4 --> P5
    P4 --> P6
    P5 --> P6
```

- **Phase 0 契约先行**：先改两份 `contracts/*.graphql`，同步 `servers/agent-api/src/graphql/schemas/{controller,workflow}.ts` 与 `*.test.ts` 双写守卫（RED→GREEN）；随后执行 `pnpm --dir apps/agent-web run graphql:codegen` 更新生成物（生成物不手改）。
- **Phase 1 数据事实**：先写模型/迁移/配置单测锁定默认值、归一、枚举、索引名/键/partial 与 env 解析（RED），再实现模型、迁移 051、`index.ts` 迁移登记与 `config/index.ts` 环境变量。
- **Phase 2 调度器内核**：纯规则与调度器先以单测/内存 Mongo 测试锁定控制器锁、FIFO 序号、容量与预约扣减、条件占位/入队与回滚、租约回收、离线暂停、ALS 脱离与系统工作区还原；依赖模型完成，尚无引擎接入。
- **Phase 3 引擎/入口集成**：按 `engine.ts` → `instance.ts`（编辑门/删除）→ `continuation.ts` → `admin-tools.ts` / `pr-check-run-sync.ts` 顺序补测试并实现；`engine.ts` 与调度器通过 `workflow-concurrency-runtime.ts` 注入激活适配器，避免静态循环依赖；`index.ts` 在 hooks 注册、Mongo 连接、迁移完成后、`app.listen` 前/后按提案顺序启动调度器对账与周期定时器。前端可并行从 Phase 0 契约生成开始 L1 准备。
- **Phase 4 GraphQL 收口**：补 controller/concurrency resolver、mutation、loader 与 workflow 映射/字段 resolver 单测后实现；确保请求工作区可见性、`queuePosition` 批量与单节点 mutation 上下文。
- **Phase 5 前端**：依赖契约/字段与后端可用；先 `graphql:codegen` + 手写 `types.ts`/文档守卫；再 `status-matrix`/filter/组件 L2 测试先红后绿；`ControllerWorkflowConcurrencySection` 新组件与页面集成。
- **Phase 6 QA**：按独立 API spec 落地 `tests/api/src/agent-api/workflow-concurrency-queue.test.ts` + support；串行跑后端单测/build、前端 L1/L2、API 回归与 E2E 精选（**API 与 E2E 禁止并行同一套服务**）；领域模型两处文字小修与上线检查。
- **发布顺序（§7.1）**：迁移 051 随 `agent-api` 启动幂等执行 → 发布 `agent-api`（契约/调度/字段）→ 发布 `agent-web`（消费新字段与新 QUEUED 枚举）；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 不变；先 `agent-api` 后前端避免旧服务端不识别新枚举/字段。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-controller.graphql` | 修改 | 新增 `type ControllerWorkflowConcurrency { maxConcurrentWorkflows: Int!, activeWorkflowCount: Int!, queuedWorkflowCount: Int!, slotsAvailable: Int!, queue: [ControllerWorkflowQueueEntry!]! }`、`type ControllerWorkflowQueueEntry { workflowInstanceId: ID!, workflowInstanceName: String!, queuedAt: String!, position: Int! }`；`extend type Controller` 追加 `maxConcurrentWorkflows: Int!`（默认/存量缺失/非法读侧归一 `2`）与 `workflowConcurrency: ControllerWorkflowConcurrency!`（只读派生不落库，附可见性/预约扣减注释）；`type Mutation` 追加 `setControllerMaxConcurrentWorkflows(controllerId: ID!, maxConcurrentWorkflows: Int!): Controller!` 及校验/只读工作区/热生效/错误文案注释（`maxConcurrentWorkflows must be an integer between 1 and 100`、`Controller not found`、`global workspace is read-only`）。 | 提案 §3.1 / §3.3；PRD 功能点 1/4 |
| `contracts/workflow.graphql` | 修改 | `enum WorkflowNodeStatus` 追加 `QUEUED`（注释：受控执行节点等待控制器并发槽位，不创建会话，不支持人工完成/打回/立即失败/重启/编辑）；`type WorkflowNode` 追加 `queuedAt: String`（本次进入 QUEUED 的 ISO 时间，非排队态 null，出队后清空）与 `queuePosition: Int`（派生只读 1-based 排位，仅 QUEUED 且有有效队列项有值；同实例多排队节点共享，不落库）。在 `updateWorkflowNode`/`restartNode` 等 mutation 注释补 QUEUED 操作边界与错误口径。 | 提案 §3.2 / §3.3；PRD 功能点 3/4 |
| `servers/agent-api/src/graphql/schemas/controller.ts` | 修改 | 与 `contracts/agent-controller.graphql` 逐字段镜像新增类型、`extend type Controller` 字段与 `extend type Mutation`；保留既有 `Controller` 基础类型字段与 `defaultMcp`/`agentGearVersion`。 | 提案 §3.1；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 修改 | `WorkflowNodeStatus` 追加 `QUEUED`、`WorkflowNode` 追加 `queuedAt`/`queuePosition` 及注释。 | 提案 §3.2 |
| `servers/agent-api/src/graphql/schemas/controller.test.ts` | 修改 | 契约双写守卫：新增类型与 `extend type Controller` 字段逐字一致（更新 `extensionFields` 期望含 `defaultMcp`/`agentGearVersion`/`maxConcurrentWorkflows`/`workflowConcurrency`）；`setControllerMaxConcurrentWorkflows` 签名/返回类型一致；既有断言不回归。 | 提案 §3.1 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | 新增守卫（T-WCQ-SCHEMA1）：两份 SDL `WorkflowNodeStatus` 均含 `QUEUED`；`WorkflowNode.queuedAt`/`queuePosition` 均为可空类型一致；既有会话行为/字段计数守卫不回归。 | 提案 §3.2 |

**契约影响声明**：全部为追加式兼容变更（新增枚举值、可空字段、新类型与 mutation）；旧客户端不读取新字段可正常工作，旧实例/控制器缺字段按默认值读侧归一；无字段重命名/移除/必填化。`contracts/admin-*.graphql`、`contracts/cloud-host.graphql`、WS/内部协议、`contracts/observability.md` **零改动**。

### 3.2 backend

#### 3.2.1 agent-api 模型、配置与迁移

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/controller.ts` | 修改 | 新增 `maxConcurrentWorkflows: { type: Number, default: 2, min: 1, max: 100 }`；导出常量 `DEFAULT_MAX_CONCURRENT_WORKFLOWS = 2`、`MIN/MAX = 1/100` 与 `normalizeMaxConcurrentWorkflows(raw: unknown): number`（仅 `Number.isInteger(raw) && raw >= 1 && raw <= 100` 返回原值，其余/缺失/null/历史非法值归一 `2`）。既有索引不变；`controller-api` 不触碰该字段。 | 提案 §4.1 / §3.3 |
| `servers/agent-api/src/models/workflow-concurrency-state.ts` | 新增 | Mongoose 模型 `WorkflowConcurrencyState`（集合 `workflowconcurrencystates`）：`controllerId: ObjectId→Controller required`、`nextQueueSeq: Number default 0`、`timestamps: true`；声明 `{controllerId:1}` unique 固定名 `workflow_concurrency_state_controller_unique`（与迁移 051 同名同键；`autoIndex=false` 部署由迁移兜底）。 | 提案 §4.1 / §4.2 |
| `servers/agent-api/src/models/workflow-instance.ts` | 修改 | ① `WORKFLOW_NODE_STATUSES` 追加 `QUEUED`；导出 `WORKFLOW_NODE_QUEUE_INTENTS = ['START','REWORK','RESUME','RESTART']`、`WORKFLOW_NODE_QUEUE_TARGET_STATUSES = ['RUNNING','REWORK']`。② `instanceNodeSchema` 追加 `queuedAt: Date default null`、`queueIntent: String enum ... default null`、`queueTargetStatus: String enum ... default null`、`queueReworkReason: String default null`、`queueReworkFromNodeId: String default null`。③ `workflowInstanceSchema` 追加 `concurrencySlotHeld: Boolean default false`、`concurrencySlotAcquiredAt: Date default null`、`queueControllerId: ObjectId→Controller default null`、`queueSeq: Number default null`、`queueQueuedAt: Date default null`、`queueClaimedAt: Date default null`、`queueClaimExpiresAt: Date default null`、`queueClaimToken: String default null`。④ 声明新增索引（与迁移同名同键）：`workflow_instance_controller_slot` `{controllerId:1, concurrencySlotHeld:1, deletedAt:1}`、`workflow_instance_controller_queue` `{queueControllerId:1, queueSeq:1}` partial `{queueSeq:{$type:'number'}}`、`workflow_instance_controller_claim_expiry` `{queueClaimExpiresAt:1}` partial `{queueClaimExpiresAt:{$type:'date'}}`。保持 tenant/workspace 插件挂载。 | 提案 §4.1 / §4.2 |
| `servers/agent-api/src/migrations/051-workflow-concurrency-indexes.ts` | 新增 | 导出 `name = '051-workflow-concurrency-indexes'` 与索引常量；`run()` 使用 `ensureIndex` 幂等创建：`workflowinstances` 三条索引（同上名字/键/partial）与 `workflowconcurrencystates` `{controllerId:1}` unique；使用 `logger.child({ component: 'migration/051-workflow-concurrency-indexes' })`，无 console、无存量数据回填/改写（字段缺失由模型/读侧归一）。 | 提案 §4.1 迁移说明；`common-rules.md` migrations 口径 |
| `servers/agent-api/src/migrations/051-workflow-concurrency-indexes.test.ts` | 新增 | MongoMemoryServer 测试：导出名一致；首次创建全部索引且键/partial/unique 精确匹配；重复执行索引集合不变；不改写既有 `workflowinstances` 文档；集合 `workflowconcurrencystates` 可被创建；兼容默认名索引场景（按 `index-utils.ensureIndex` 惯例）。 | 迁移 045/050 测试同构 |
| `servers/agent-api/src/index.ts` | 修改 | 导入 `migration051WorkflowConcurrencyIndexes` 并加入 `runMigrations(selectStartupMigrations([...]))` 列表（置于 050 后）；注册并发调度运行时：在 `workflowOrchestrator.register()` / PR 注销 / resource-scope hooks / pr-check-run hooks 与 Mongo 连接、迁移完成之后启动 `startWorkflowConcurrencyRuntime()`（执行启动对账 + 补调度 + 周期对账定时器，timer 可配置/`unref`）；确保在 `app.listen` 前完成启动对账（或按提案「开始对外服务前」）。 | 提案 §5.3.3；`index.ts` 启动顺序 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 `workflowDequeueClaimLeaseMs: toPositiveIntStrict(process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS, 'WORKFLOW_DEQUEUE_CLAIM_LEASE_MS', 120_000)`、`workflowConcurrencyReconcileIntervalMs: toPositiveIntStrict(process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS, 'WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS', 10_000)`。 | 提案 §4.1 / §5.3.3；env 清单 §7.4 |
| `servers/agent-api/src/models/controller.test.ts` | 新增 | 默认 `2`、显式 `1`/`100` 合法、`0`/`101`/小数/非数被 Mongoose/归一处理；`normalizeMaxConcurrentWorkflows` 对缺失/null/历史非法值归一 `2`；既有字段不受影响。 | 提案 §3.3.1 / §4.1 |
| `servers/agent-api/src/models/workflow-instance.test.ts` | 新增或修改 | 断言 `QUEUED` 合法、节点排队字段默认 null、实例槽位/队列字段默认值、三条索引名/键/partial 与迁移常量一致；既有字段/索引回归。 | 提案 §4.1 |

#### 3.2.2 agent-api 调度器与纯规则

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/concurrency-rules.ts` | 新增 | 纯函数（无 DB/ALS）：① `isControlledNode(node)`（当前 `type === 'AI'`）；② `hasActiveControlledNode(nodes)`（存在 `RUNNING`/`REWORK` 受控节点）；③ `hasQueuedNode(nodes)`；④ `resolveRestartTargetStatus(instance, node)`（按直接/穿透 FLAG 的 REJECT 下游返回 `REWORK`/`RUNNING`，与现有 `restoreRunningStatus` 同口径，供入队固化 `queueTargetStatus` 与出队恢复共用）；⑤ `normalizeQueueContext` / `hasValidQueueItem(instance)`（`queueSeq` 数字且 `queueControllerId` 非空）与 `isWaitingQueueItem(instance)`（`queueSeq!=null && queueClaimedAt==null && concurrencySlotHeld=false`）；⑥ `computeSlotsAvailable(max, active, claims) = Math.max(0, max - active - claims)`；⑦ `isQueueEligibleNode(instance, node)`（`QUEUED` 且直接上游全 `DONE`，同实例多排队节点共用队列项）。集中受控节点/排队口径，禁止组件散落状态列表。 | 提案 §3.3 / §4.2 / §5.1 / §5.2 |
| `servers/agent-api/src/services/workflow/workflow-concurrency-scheduler.ts` | 新增 | 控制器维度调度核心（不静态 import `workflowEngine`，通过 `WorkflowConcurrencyActivationAdapter` 依赖注入避免循环依赖）：① `KeyedMutex` 按 `controllerId` 串行化「容量判定 + 占位/入队 + 预约」临界区；锁顺序遵守 `实例锁 → 控制器锁`，出队预约后**先释放控制器锁**再由适配器获取实例锁激活；任何异步 `wake` 只捕获 `controllerId` 并 `runWithWorkspace(undefined, ...)` 重新脱离请求 ALS。② `gateControlledActivation({instance,node,intent,targetStatus,reworkContext})`：已持槽返回 `INHERIT`；否则控制器锁内读 `Controller`（系统上下文按 `_id`）、校验 `status==='online'`、上限归一、`active = count({controllerId, concurrencySlotHeld:true, deletedAt:null})`、`claims = count({controllerId, deletedAt:null, concurrencySlotHeld:false, queueClaimedAt:{$ne:null}})`、查更早等待队首（`queueControllerId, queueSeq:$type number, queueClaimedAt:null, concurrencySlotHeld:false, deletedAt:null`）；满足在线、`active+claims<max` 且无更早等待 → 条件 `updateOne({_id, deletedAt:null, concurrencySlotHeld:{$ne:true}, queueSeq:null}, {$set:{concurrencySlotHeld:true, concurrencySlotAcquiredAt:now}})` 并返回字段 patch（内存同步由引擎负责）；否则 `WorkflowConcurrencyState.findOneAndUpdate({controllerId}, {$inc:{nextQueueSeq:1}}, {upsert:true, returnDocument:'after', setDefaultsOnInsert:true})` 分配 `queueSeq`，条件 `updateOne({_id, deletedAt:null, queueSeq:null}, {$set:{queueControllerId, queueSeq, queueQueuedAt: 已有 queueQueuedAt ?? now}})`（同实例已有队列项/同次级联入队复用现有项不重复分配序号），返回 `QUEUED` patch；所有控制器级读写显式按 `controllerId`/`queueControllerId`/`deletedAt:null`。③ `rollbackAttemptedSlot(instanceId, expectedAcquiredAt)` / `rollbackAttemptedQueue(instanceId, expectedQueueSeq)`：实例锁内重读 DB，条件校验本次新增占位/队列仍存在且未落库活跃受控节点/未落库 `QUEUED` 节点后条件清字段，不回收已分配序号；返回是否发生槽位回滚供引擎锁外 `wake`；失败 warn 交由对账自愈。④ `wake(controllerId)` 合并去抖异步 `drainController`；`drainController` 控制器锁内循环：无容量/离线/无队列停止，选 `{queueControllerId, queueSeq:$type number, queueClaimedAt:null, concurrencySlotHeld:false, deletedAt:null}` 按 `queueSeq` 升序队首，CAS 写入 `queueClaimedAt=now`、`queueClaimExpiresAt=now+lease`、随机 `queueClaimToken`（条件含 `_id`/`deletedAt:null`/`queueSeq`/`queueClaimedAt:null`/`concurrencySlotHeld:false`），释放控制器锁后调用注入的激活适配器；循环有界（容量/失败次数上限）防死循环。⑤ 启动对账 `reconcileStartup()`：无条件回收全部残留 `queueClaimedAt!=null`（实例锁内二次校验：已持槽/有活跃受控节点 → 收敛 `concurrencySlotHeld=true` 清预约/队列字段；否则仅清预约字段保留 `queueSeq` 原位；`QUEUED` 节点无队列项 → 经控制器锁分配新 `queueSeq` 入队尾）；修复异常占位（`concurrencySlotHeld=true` 无活跃受控节点且无有效预约/排空任务 → 释放并 warn）、`resumeFailed` 未完成内部排空（交适配器续排空）；对在线且有等待队列/异常控制器触发补调度。⑥ 周期对账 `reconcilePeriodic()`：默认 10s，有界扫描仅 `queueClaimExpiresAt <= now` 或 `queueClaimExpiresAt=null && queueClaimedAt+lease <= now` 的预约；先查询候选/控制器，再获取目标实例锁重读二次校验（已持槽/已有活跃节点/预约已被正常激活清理则跳过），确认僵死后按启动同口径回收并唤醒；同时修复占位泄漏、`QUEUED` 无队列项的孤儿、未完成内部排空；汇总 debug、异常 warn，不逐条打日志。⑦ `start()/stop()` 周期定时器（`unref`）；`scheduleSiblingDrain(instanceId)` 交适配器锁外执行。⑧ 结构化日志 child `component: 'workflow-concurrency-scheduler'`，事件名按提案 §5.5（`workflow.concurrency.enqueued`、`slot.acquired`、`slot.released`、`slot.rollback`、`queue.dequeued`、`queue.activation_failed`、`queue.claim_recovered`、`queue.rework_context_updated`、`controller.settings.updated`、`reconcile.anomaly_repaired`），字段含 `controllerId`/`workflowInstanceId`/`nodeId`/`queueSeq`/`activeWorkflowCount`/`maxConcurrentWorkflows`/`queueClaimToken` 摘要，不打印提示词/黑板/凭据。 | 提案 §4.2 / §5.3.1~§5.3.4 / §5.5 |
| `servers/agent-api/src/services/workflow/workflow-concurrency-runtime.ts` | 新增 | 装配调度器与引擎/工作区服务：注册 `activateClaimedInstance(instanceId, controllerId, queueSeq, claimToken)` 与 `drainSiblingQueued(instanceId)` 适配器；激活前在 `runWithWorkspace(undefined)` 读取实例/控制器，随后 `workspaceService.systemWorkspaceContext(resourceWorkspaceId)` 并 `runWithWorkspace(workspace, ...)` 还原持久化归属（团队租户 `tenantId != userId` 正确），再 `workflowEngine.withInstanceLock(instanceId, ...)` 校验 `deletedAt=null`/`queueClaimedAt`/`queueClaimExpiresAt`/`queueClaimToken`/`queueSeq`/`queueControllerId`/控制器仍在线；调用引擎新增的出队激活能力处理所有满足条件的 `QUEUED` 节点（按 `queueIntent`/`queueTargetStatus` 恢复、REWORK 读取持久化返工上下文并同次写 `reworkCount+1`/`reworkedAt` 一次、清节点排队字段与实例队列/预约字段、置 `concurrencySlotHeld=true`；单节点 hook 异常转 `FAILED` `SESSION_START_FAILED` 清队列元数据并继续其余节点；全失败则释放槽位清队列项并唤醒下一个）；`startWorkflowConcurrencyRuntime()` 在启动时执行 `reconcileStartup()` + `start()` 周期对账；导出 `stopWorkflowConcurrencyRuntime()` 供测试关闭。 | 提案 §3.3.3 / §5.3.2~§5.3.4 |
| `servers/agent-api/src/services/workflow/workflow-concurrency-query.ts` | 新增 | 请求域只读装配（不脱离 ALS，显式依赖当前请求工作区/租户插件可见性）：`loadWorkflowConcurrencyForControllers(controllerIds)` 在请求上下文内以一次批量查询（控制器可见性/归一上限由 loader 内部复用 `controllerService.findByIds` 批量取回，不逐控制器查询；也可由调用方传入同批上限 map 但入口不要求按控制器逐个调用）装配每个控制器的 `maxConcurrentWorkflows`、`activeWorkflowCount`、`queuedWorkflowCount`、`slotsAvailable`、`queue`：聚合/查询 active 数（`controllerId in ids & concurrencySlotHeld:true & deletedAt:null`）、in-flight claim 数（`deletedAt:null & concurrencySlotHeld:false & queueClaimedAt:{$ne:null}`）、等待队列（`queueControllerId in ids, queueSeq:$type number, queueClaimedAt:null, deletedAt:null, concurrencySlotHeld:false` 按 `queueSeq` 升序，排除内部排空项），计算 `slotsAvailable = computeSlotsAvailable(...)`（扣减预约并钳制 >=0）、`queuedWorkflowCount=queue.length`、`queue` 映射 `workflowInstanceId/Name/queuedAt/position`（1-based）；提供 `loadQueuePositionsByInstance(keys: Array<{controllerId,instanceId}>)` 请求内批量查询控制器等待队列并算排位（同控制器按 `queueSeq` 排序，返回 `instanceId -> position`）；查询遵守请求工作区可见性，不暴露跨工作区/租户数据；单次批量查询失败时安全空概览由 loader 统一兜底（`maxConcurrentWorkflows` 兜底 `2`，active/queued=0/slotsAvailable=2/queue=[]）并 warn。 | 提案 §3.3.1 / §3.3.3 / §5.4；`backend-rules.md` 聚合/loader 纪律 |
| `servers/agent-api/src/services/workflow/concurrency-rules.test.ts` | 新增 | 纯函数矩阵：受控节点仅 AI；active/queued 判定；`isWaitingQueueItem` 排除 claim/持槽；`computeSlotsAvailable` 钳制；`resolveRestartTargetStatus` 含 FLAG 穿透与 REJECT 下游；`isQueueEligibleNode` 上游 DONE/未完成；`normalizeMaxConcurrentWorkflows` 复用模型常量断言。 | 提案 §5.1 / §5.2 |
| `servers/agent-api/src/services/workflow/workflow-concurrency-scheduler.test.ts` | 新增 | 调度器核心单测（mock 模型或 MongoMemoryServer + fake adapter）：① 控制器锁串行化并发 gate 不超发；② 无槽/有更早队列/控制器离线 → QUEUED 分配单调 `queueSeq` 且同实例并发/多次入队复用同一队列项；③ 队列存在时即使有余量新到达不越队；④ 已持槽直接 INHERIT 不碰控制器锁/不写库；⑤ 条件更新同步字段、条件回滚只清本次新增且不回收序号、中途 save 已落库活跃/排队节点时不误清；⑥ 预约 CAS 互斥/重复 drain 幂等/租约字段与 `queueClaimToken`；⑦ `drainController` 队首激活失败清预约并继续下一个、离线/无容量/无队列停止、有界循环；⑧ 启动对账无条件回收三类残留（持槽/活跃节点收敛、仅清预约保留原位、缺队列项补队尾）；⑨ 周期对账仅回收到期/空 expiry 过期项，未过期/已持槽/已清理跳过（二次校验）；⑩ 周期异常修复占位泄漏/孤儿/内部排空；⑪ 全程 `runWithWorkspace(undefined)` 断言（请求 ALS 下调用 wake/gate/reconcile 不携带 caller context）；⑫ 日志事件字段与敏感信息不泄露。 | 提案 §5.3；测试策略 |
| `servers/agent-api/src/services/workflow/workflow-concurrency-runtime.test.ts` | 新增 | 适配器/系统工作区测试：团队租户 `tenantId != userId` 出队激活按实例 `resourceWorkspaceId` 还原 `systemWorkspaceContext` 后会话创建/保存归属正确；缺失/已删控制器不激活保留排队；claim 令牌/queueSeq/controllerId 不匹配跳过；控制器运行中变离线不误激活；激活成功清字段置槽/失败转 FAILED 与释放；`resumeFailed` 兄弟排空续跑/完成后清内部标记；`startWorkflowConcurrencyRuntime` 启动顺序与 `stop` 清定时器。 | 提案 §3.3.3 / §5.3.4 |

### 3.2.3 agent-api 引擎、GraphQL 与下游集成

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/engine.ts` | 修改 | ① 扩展 `WorkflowNodeDoc`（`queuedAt/queueIntent/queueTargetStatus/queueReworkReason/queueReworkFromNodeId`）与 `WorkflowInstanceDoc`（槽位/队列/预约字段、可选 `queueControllerId/queueSeq/queueQueuedAt/queueClaimedAt/queueClaimExpiresAt/queueClaimToken/concurrencySlotHeld/concurrencySlotAcquiredAt`）。② 新增 `WorkflowEvent` 语义输出不变：`start/rework/resume/restart` 进入受控 AI 执行态前经 `scheduler.gateControlledActivation`（已持槽继承直接执行，不重新竞争队列；未持槽按控制器锁判定获取槽位或入队并同步内存实例字段）；`FLAG` 始终自动透传 `DONE`、HUMAN 直接流转；`resumeFailed` 不排队，未持槽时同次落库 `concurrencySlotHeld=true`/`concurrencySlotAcquiredAt` 温和超额，并保留同实例 `QUEUED` 节点/队列项作为内部继承排空标记，提交后锁外触发 `scheduleSiblingDrain`。③ `start`：`maybeActivate` AI 上游全 DONE 时按门控落入 `RUNNING`/`QUEUED`（`queueIntent=START`, `queueTargetStatus=RUNNING`, `queuedAt=now`），排队时不写 `startedAt`、不调用 `onNodeStart`；同一次级联多 AI 分支首个获槽/入队后其余分支继承槽位或共享同一队列项一并 `QUEUED`。④ `rework`：受控 AI 进入前门控；直接 `REWORK` 保持 `reworkCount+1`/`reworkedAt` 与 `onNodeRework`；入队持久化 `queueReworkReason`（payload.reason ?? ''）/`queueReworkFromNodeId`（payload.fromNodeId ?? null），不递增 `reworkCount`、不写 `reworkedAt`、不触发 hook；`reject` 循环中上游为 `QUEUED && queueIntent==='REWORK'` 时保持原 `queueSeq/queueQueuedAt/queuedAt/status`，仅覆盖最新 `queueReworkReason/queueReworkFromNodeId`，不新增队列项、不计数、不触发 hook（返回 event 映射需记录）。⑤ `resume`：`REJECT` AI 经门控 `RUNNING` 或 `QUEUED(RESUME→RUNNING)`，排队不调用 `onNodeResume`。⑥ `restart`：计算 `queueTargetStatus=resolveRestartTargetStatus`，写入入参新 `agentConfig` 快照并保留旧 `sessionId`；直接执行走既有 `onNodeRestart`；排队则 `QUEUED(RESTART→targetStatus)` 不关闭旧会话、不调用 hook、不额外累计返工计数；`restart` 源状态不含 `QUEUED`。⑦ 释放评估（幂等）须在两处 save 前均执行：① `complete`/`completeRework` 中 `advanceDownstreams` 完成后、中间 `await instance.save()`（当前代码 `engine.ts` 约 L435/L513，`onNodeDone` 之前）**之前**；② `transitionUnlocked` 最终 `await instance.save()`（约 L326）之前；每次若 `concurrencySlotHeld` 且实例无 `RUNNING/REWORK` 受控节点（且不处于 `resumeFailed` 内部排空窗口）即置 `concurrencySlotHeld=false`、`concurrencySlotAcquiredAt=null` 并记录待唤醒控制器（重复执行幂等，已释放时不重复登记）。保证 `complete`/`completeRework` 首次中间持久化即满足槽位不变量（无「已无活跃 AI 但槽位仍 true」瞬窗；若外层后续失败也不会遗留占位泄漏，回滚逻辑按已落库状态保护）；释放/入队/预约唤醒在实例锁释放后统一 flush（支持 `transition`/`transitionSequence` 与外部 `withInstanceLock` 任务，新增待释放副作用队列并在锁外执行 `scheduler.wake`/`scheduleSiblingDrain`）。⑧ 转移失败补偿：`apply`/hooks/`instance.save()` 任一失败时，在实例锁内重读 DB 并调用调度器条件回滚本次新增占位/队列项（规则见提案 §5.3.3），同步清内存字段与孤儿会话；槽位回滚在锁外 `wake(controllerId)`；保留中间 save 已落库的合法占位/队列项。⑨ `resumeFailed` 不改 `reworkCount`/不写队列字段；保留既有故障恢复行为。⑩ 导出供 runtime 使用的出队激活/进程内节点激活辅助（或 `activateQueuedNodesLocked`），在同一实例锁与一次保存内处理所有满足条件 `QUEUED` 节点：按意图恢复目标态、REWORK 读取持久化上下文并写 `reworkCount+1`/`reworkedAt` 一次、RESTART 写 `queueTargetStatus` 并用新 `agentConfig` 调 `onNodeRestart`、RESUME 调 `onNodeResume`、START 调 `onNodeStart`；单节点 hook 失败转 `FAILED`（`SESSION_START_FAILED`）清其排队字段并 best-effort 清理孤儿会话，继续其余节点；全部失败/保存失败回滚 claim/清队列项并记录 wake。⑪ 维持 `currentNodeNames` 仅 `RUNNING`；`lastNodeStatus` 可写 `QUEUED`；`markLastNode` 覆盖排队态。⑫ 所有时机保持 `QUEUED` 不触发会话 hook、不参与 `onNodeDone`、不参与中断自动重试排期。 | 提案 §3.3 / §4.1 / §4.2 / §5.1~§5.3.4 |
| `servers/agent-api/src/services/workflow/engine.test.ts` | 修改+新增 | 更新既有 `WorkflowInstanceDoc` mock 补齐新字段/default；新增 T-WCQ-ENG*：门控矩阵（已持槽继承/空槽获取/无槽入队/离线入队/队列优先）、同次级联多分支共享队列项、`AI1→FLAG→AI2` 不释放不插队、整次级联后释放（流转 HUMAN/全部 DONE/FAIL/retryExhausted/驳回 HUMAN）、故障恢复 `resumeFailed` 不排队且置槽+保留内部标记/不写队列字段、重启目标态固化与 `stop` 不关闭旧会话、返工入队计数时机/二次打回覆盖上下文不计数、restart 不累计返工、占位/入队转移失败回滚（活节点保护、中间 save 保护、wake）、出队激活意图映射/单节点失败隔离/多节点共享槽、`resumeFailed` 兄弟排空、`QUEUED` 操作错误文案与 `restart` 源状态排除、所有唤醒锁外触发。 | 提案 §5.1~§5.3 |
| `servers/agent-api/src/services/workflow/orchestrator.ts` | 零改动（审计） | 既有 `onNodeStart/onNodeRework/onNodeResume/onNodeRestart/onNodeDone` 仅在引擎实际进入执行态时被调用；`handleSessionIdled/Ended/Removed` 已按 `RUNNING/REWORK` 过滤，`QUEUED` 无会话不会命中；重启 hook 会关闭旧会话并用属性快照最新 `agentConfig` 拉起新会话；无需新 hook。补回归测试验证 `QUEUED` 无 hook/无中断排期。 | 提案 §2.3 / §5.1 |
| `servers/agent-api/src/services/workflow/interrupt-retry.ts`、`interrupt-retry-scheduler.ts` | 零改动（审计+回归） | 既有扫描/排期仅针对 `status in ['RUNNING','REWORK']` 且有 sessionId，`QUEUED` 无会话天然不排期；重试期间槽位保持、`RETRY_FAILED` 落库后由引擎释放评估唤醒队列；补回归断言（不修改查询条件）。 | 提案 §5.2.2 / §5.3.4 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | ① `updateNode`：查到节点后若 `status==='QUEUED'` 立即抛 `节点「${node.name}」排队中，不可修改（仅从未开始过的节点可编辑）`（零副作用）；CAS 失败后的二次查询若 `curNode.status==='QUEUED'` 同样抛该文案（区分既有「已开始」）；`$elemMatch` 继续仅允许 `INITIALIZING/READY` 且 `startedAt:null`。② `deleteInstance`：实例锁内将 `deletedAt`、清空槽位/队列/预约租约字段（`concurrencySlotHeld:false`/`concurrencySlotAcquiredAt:null`/`queueControllerId:null`/`queueSeq:null`/`queueQueuedAt:null`/`queueClaimedAt:null`/`queueClaimExpiresAt:null`/`queueClaimToken:null`）及节点排队/返工上下文字段一次性持久化，记录原 `controllerId`；持久化后立即异步 `scheduler.wake(oldControllerId)`（不等待会话/Worktree 清理，清理失败不阻塞释放）；`withInstanceLock` 释放后不重复唤醒；保持既有 `unregisterPrHandlers`、资源进程域释放、会话/Worktree best-effort 清理顺序。③ `instantiate` 不显式写新字段（由模型默认 `false/null` 兜底），保持既有创建逻辑；`completeHumanNode/rejectNode/restartNode/failNode` 无需新增状态判断（引擎状态机/Payload 校验拒绝 QUEUED，`failNode` 仅 AI 且引擎从状态不含 QUEUED；保持错误文案透传）。④ 新增/修改 `instance.test.ts`：QUEUED 编辑拒绝（首次读与并发二次查询）、删除执行中/排队实例清字段+唤醒+后续项前移、既有删除/编辑回归。 | 提案 §3.3.1 / §5.2.2 / §5.3.4 |
| `servers/agent-api/src/services/workflow/continuation.ts` | 修改 | ① 实例锁内记录旧 `controllerId` 与旧 `queueControllerId`；CAS 换绑更新同时清理旧控制器槽位/队列/预约租约字段（`concurrencySlotHeld:false` 等），保留节点 `status=QUEUED` 与 `queueIntent/queueTargetStatus/queueReworkReason/queueReworkFromNodeId`；CAS 失败时旧调度状态保持原样（原有回滚逻辑）。② 换绑成功后锁外/实例锁内按提案：唤醒旧控制器释放队首；既有 `RUNNING/REWORK` 经 `ctx.transition('fail', CONTROLLER_UNAVAILABLE)` 收敛（失败评估释放）；剩余 `QUEUED` 节点在目标控制器按规则重新获取槽位或分配新 `queueSeq` 入队尾（经调度器控制器锁/条件更新；`queueControllerId=新控制器`，`queueQueuedAt` 与节点 `queuedAt` 刷新为重挂时间，保留恢复意图与返工上下文，不重复累计返工计数；目标控制器离线/满则入队尾），记录目标控制器唤醒；换绑期间任何校验失败在写 CAS 前拒绝保持零改动。③ 新增/修改 `continuation.test.ts`（前置：换绑须控制器不可用，测试先置旧控制器 offline；旧控制器离线期间不立即唤醒队首，恢复 online 后周期补调度）：旧控制器释放与唤醒、queued 迁移保留意图/上下文不重复计数、目标控制器容量直接激活或队尾重排、RUNNING/REWORK 收敛 FAILED 后释放、换绑失败回滚原调度状态不变。 | 提案 §3.3.1 / §5.2.2 / §5.3.4 |
| `servers/agent-api/src/services/workflow/pr-check-run-sync.ts` | 修改 | `mapNodeStatusToCheckRun` 显式新增 `case 'QUEUED': return { status: 'queued', label: '排队中' }`（不误报 `failure`/`action_required`；`RUNNING/REWORK` 仍 `in_progress`，完成后正常收敛）；补 `pr-check-run-sync.test.ts` 断言 `QUEUED` 投影与 `INITIALIZING/READY` 区分、既有映射回归。 | 提案 §5.4 / PRD 功能点 4 |
| `servers/agent-api/src/services/control-plane-mcp/tools.ts` | 零改动（审计确认） | `instanceStatus(nodes)` 对仅含 `QUEUED` 节点的实例因无 FAILED/RUNNING/REJECT/REWORK 且非全 DONE 回退 `PENDING`；`mapWorkflowNode` 原样透出 `status: 'QUEUED'`，不误报失败；维持既有 PAT 外部控制面 `PENDING` 投影与契约不变，不新增工具/字段。 | 提案 §5.4；PRD 兼容性要求 |
| `servers/agent-api/src/services/workflow/admin-tools.ts` | 修改 | ① 更新工具描述两处事实源：`toolDescription(name)`（`getAdminToolDefinitions()` 与 MCP `tools/list` 的 description 来源）中 `instantiateWorkflowFromTemplate` / `instantiateWorkflowFromConfigured` / `instantiateWorkflowFromContent` 三条描述均追加提示「子工作流独立排队计入目标控制器并发，父工作流不得同步等待子工作流完成」；同时更新 `ADMIN_TOOL_SCHEMAS` 中三者顶层 `description`（`getWorkflowToolInputSchema` 返回的 schema 描述；补齐 Template/Configured 缺失的顶层 description、更新 Content 已有 description），保持工具名/入参兼容；② `instantiateFromSource` 返回对象追加可选 `concurrencyNotice?: string`：当 `creationOrigin='SESSION'` 且能从调用 `sessionId` 解析父会话所属工作流实例、父实例控制器与目标 `controllerId` 相同，且目标控制器当前并发已满/上限为 `1`（用调度器/只读统计在系统或调用上下文计算）时返回提示文案（说明子工作流将独立排队、父不得同步等待），不阻塞立即返回；其余场景不返回该字段（兼容旧调用）；③ 保持实例化本身独立计槽（调度器对所有工作流实例一视同仁，不继承父槽）；④ `admin-tools.test.ts` 覆盖：同控制器满/上限 1 返回 notice、不同控制器/空闲不返回、`getAdminToolDefinitions()` 三条 description 与 `getWorkflowToolInputSchema`/`tools/list` 均含独立排队/不得同步等待提示、既有返回字段/工具名入参兼容。 | 提案 §5.3.4 派生子工作流 / §6.1；PRD 功能点 3 边界 |
| `servers/agent-api/src/services/controller.ts` | 修改 | ① `mapController` 输出 `maxConcurrentWorkflows: normalizeMaxConcurrentWorkflows(controller.maxConcurrentWorkflows)`，所有既有返回路径（`findAllByUser`/`findById`/`findByIds`/`createCloudHostController`/rename/setWorktreeDir/setDefaultMcp）自动带出归一值。② 新增 `setMaxConcurrentWorkflows(userId, controllerId, value)`：先 `assertWorkspaceWritable(getWorkspaceContext())`（只读工作区抛 `global workspace is read-only`，零副作用；该检查先于任何 DB 写）；校验 `Number.isInteger(value) && value>=1 && value<=100`，否则抛 `maxConcurrentWorkflows must be an integer between 1 and 100`（先于写库）；`Controller.findOne({_id: controllerId, ...actorFilter(userId)})` 不存在返回 null（resolver 转 `Controller not found`）；写入 `maxConcurrentWorkflows` 并保存；保存后调用 `workflowConcurrencyScheduler.wake(controllerId)`（异步不阻塞响应，调大立即唤醒、调小仅不新增占用，不中断任何执行中实例）；返回最新映射对象。③ 控制器 register/heartbeat/disconnect 逻辑不变，`createCloudHostController` 新控制器由 schema 默认 `2`。④ 补 `controller.test.ts` 单测：校验边界（0/负数/小数/101/非整数拒绝且零写）、只读工作区最前拒绝零副作用、不存在/不可见返回 null、保存后 wake 调用、map 归一默认/非法、其他控制器不受影响、既有方法回归。 | 提案 §3.3.1~§3.3.3；PRD 功能点 1 |
| `servers/agent-api/src/graphql/resolvers/controller.ts` | 修改 | ① `Controller.maxConcurrentWorkflows` 字段 resolver 使用 `normalizeMaxConcurrentWorkflows(parent.maxConcurrentWorkflows)`（保证任意父对象非空）。② `Controller.workflowConcurrency` resolver：取 `parent.id` 与 `context.currentUser.id`，请求级 loader（`context.loaders.controllerWorkflowConcurrency`，缺失时回退 `workflow-concurrency-query` 直接批量单控制器）装配只读概览，返回 `{ maxConcurrentWorkflows, activeWorkflowCount, queuedWorkflowCount, slotsAvailable, queue }`；`queuedAt` 输出 ISO 字符串；权限依赖控制器父对象已可见，统计按当前请求 ALS 工作区可见性口径。③ `Mutation.setControllerMaxConcurrentWorkflows`：先 `requireUser`（未认证 `Not authenticated`），调 `controllerService.setMaxConcurrentWorkflows`；错误 `global workspace is read-only` / `maxConcurrentWorkflows must be an integer between 1 and 100` 用 `GraphQLError` 原样透传（可加入错误白名单），返回 null 抛 `Controller not found`；返回更新控制器对象。④ 更新 `controller.test.ts`：字段归一、概览 loader/回退与空队列、mutation 鉴权/错误文案/不存在/透传/wake 委托、mock 新增 `setMaxConcurrentWorkflows`。 | 提案 §3.1 / §3.3；PRD 功能点 1/4 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | ① `mapInstanceNode(node, instanceContext?)` 输出 `queuedAt: toIso(node.queuedAt)`；附加非 schema 内部上下文（如 `__queueContext`）供 `WorkflowNode.queuePosition` 解析（`instanceId`、`queueControllerId`、`queueSeq`、`queueClaimedAt`、`concurrencySlotHeld`、`queueQueuedAt`），不暴露到 GraphQL 响应。② `WorkflowNode.queuePosition` 字段 resolver：仅 `parent.status==='QUEUED'` 且有有效等待队列项（`queueSeq` 数字、`queueControllerId` 非空、`queueClaimedAt==null`、`concurrencySlotHeld!==true`）时，经请求级 loader `queuePositionByInstance`（key `controllerId:instanceId`）批量计算 1-based 排位返回；无上下文/非排队/内部排空/已预约返回 null；不落库。③ 所有返回 `WorkflowNode!` 的单节点 mutation（`updateWorkflowNode`、`completeHumanNode`、`rejectNode`、`restartNode`、`failNode`）经实例上下文透传：能从服务返回实例取得上下文的直接用；`restartNode` 等仅返回节点的，若结果节点 `status==='QUEUED'` 则单次查询该实例队列字段补充上下文，保证 `queuePosition` 可解析且不引入列表 N+1；`mapInstance` 为所有 nodes 注入实例队列上下文（无需额外查询）。④ 更新 `workflow.test.ts`：`mapInstanceNode` queuedAt/新增内部字段、`queuePosition` resolver（QUEUED 有效位/排位、非 QUEUED null、内部排空/claim null、批量 loader 调用、无 loader 回退 null）、`restartNode` 返回 QUEUED 节点排位可解析、列表/详情节点 queuedAt 输出与旧节点字段缺失归一。 | 提案 §3.2 / §3.3.1 / §5.4 |
| `servers/agent-api/src/graphql/loaders/workflow-instance-loaders.ts` | 修改 | 扩展 `WorkflowInstanceLoaders`：新增 `controllerWorkflowConcurrency: DataLoader<string, ControllerWorkflowConcurrencyData>`（批处理函数先以 `controllerService.findByIds(ids, userId)` 一次批量取可见控制器归一上限，再调用 `loadWorkflowConcurrencyForControllers(ids)` 批量装配，不产生逐控制器 N+1；加载失败降级安全空概览并 warn：`{ maxConcurrentWorkflows: 2, activeWorkflowCount: 0, queuedWorkflowCount: 0, slotsAvailable: 2, queue: [] }`，不阻断主查询/非空字段不崩）与 `queuePositionByInstance: DataLoader<string, number | null>`（key `${controllerId}:${instanceId}`，批量按控制器查询等待队列计算排位，失败降级 null 并 warn）；均每请求新建绑定 userId，随请求 ALS 工作区可见性。更新 `workflow-instance-loaders.test.ts` 覆盖批量去重/上限归一、降级空概览兜底 `maxConcurrentWorkflows=2`、不同请求隔离、排位前移与排除 claim/内部项。 | 提案 §3.3.1 / §5.4；`backend-rules.md` 聚合/loader 纪律 |
| `servers/agent-api/src/graphql/resolvers/controller.test.ts` / `workflow.test.ts` / `schemas/*.test.ts` | 修改 | 见 §3.1/§3.2.3 各行；确保新增 resolver 合并键/类型级字段 resolver 已登记（`resolvers/index.ts` 已有 `Controller`/`WorkflowNode` 合并，无需新增类型键但需在现有对象内添加字段）。 | `backend-rules.md` resolver 合并清单 |

#### 3.2.4 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 不消费 `Controller.maxConcurrentWorkflows`/工作流并发概览/工作流节点 QUEUED；管理后台无工作流实例执行界面；不改管理端契约或内部 REST。 |
| `servers/controller-api` | 零改动 | 仅维护 `controllers` 的连接态/register/heartbeat/disconnect 与能力快照，不触碰 `maxConcurrentWorkflows`；调度器直接读取 `controllers.status`，不新增跨服务事件/频道/协议；`controllers` 模型由 agent-api 写新字段不要求 controller-api 镜像（其 upsert 不覆盖未知字段；如发现 `controllers` 模型 strict 影响 `status` 写入，仅断言审计不改）。 |
| `servers/cloud-controller` | 零改动 | 云容器生命周期/worker `/worker`/内部 REST 与工作流并发调度无交集；不改容器模型、路由、定时任务。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 不感知工作流排队状态；控制器 WS 协议/ACP/资源进程域命令零变更；派生工作流提示由 agent-api MCP 工具描述与返回提供，CLI 无需升级。 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | ① `WorkflowNodeStatus` 联合类型追加 `'QUEUED'`（注释：排队中，不创建会话、无人工操作）。② `WorkflowNodeData` 追加 `queuedAt: string \| null` 与 `queuePosition: number \| null`；`WorkflowNodeSummaryData` 按需追加可选 `queuedAt?: string \| null`、`queuePosition?: number \| null`（保持向后兼容）。③ `GET_WORKFLOW_INSTANCE` 的 `nodes` 选择集追加 `queuedAt`、`queuePosition`；`UPDATE_WORKFLOW_NODE` / `RESTART_NODE` / `FAIL_WORKFLOW_NODE` 等返回节点选择按需追加 `queuedAt`/`queuePosition`（确保 `restartNode` 入队返回可展示排位），列表 fragment `WORKFLOW_INSTANCE_LIST_FIELDS` 保持轻量（`nodes { id type status }` 足够筛选；不强制回填黑板/重型字段），`HOME_WORKFLOW_INSTANCE_FIELDS` 保持现有轻量节点选择（`lastNodeStatus` 支持卡片排队态）。 | 提案 §3.2 / §5.4；PRD 功能点 4 |
| `apps/agent-web/src/graphql/queries.ts` / `mutations.ts` | 修改 | 新增 `GET_CONTROLLER_WORKFLOW_CONCURRENCY`（单控制器查询 `controller(id) { id maxConcurrentWorkflows workflowConcurrency { maxConcurrentWorkflows activeWorkflowCount queuedWorkflowCount slotsAvailable queue { workflowInstanceId workflowInstanceName queuedAt position } } }`）与 `SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS`（mutation 返回相同选择集，或复用标准 fragment `CONTROLLER_WORKFLOW_CONCURRENCY_FIELDS`；使用标准 GraphQL `fragment`，禁止字符串拼接字段）；**不向 `GET_CONTROLLERS`/`HOME_OVERVIEW` 注入并发聚合字段**（避免多页面共用列表查询 N+1/重字段）。 | 提案 §5.4 控制器设置页；PRD 功能点 1 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 新增 `ControllerWorkflowConcurrencyData`、`ControllerWorkflowQueueEntryData`；`ControllerData` 追加可选 `maxConcurrentWorkflows?: number` 与 `workflowConcurrency?: ControllerWorkflowConcurrencyData`（兼容既有 `GET_CONTROLLERS` 未选择字段的夹具/旧响应）；新增 `GetControllerWorkflowConcurrencyQuery` 与 `SetControllerMaxConcurrentWorkflowsMutation` 结果类型。 | 提案 §3.1；`frontend-rules.md` L1 |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 重新生成 | `pnpm --dir apps/agent-web run graphql:codegen` 从更新后的契约与操作文档生成；禁止手改生成物；`graphql:check` + `build` 作为门禁。 | `frontend-rules.md` L1；`frontend-testing-architecture.md` §3 |
| `apps/agent-web/src/index.css` | 修改 | 在 `@theme inline` 中新增 `--color-queued: var(--queued, var(--color-info))`（或等价由 `--color-info` 派生的语义别名，亮/暗主题均可解析；若新增 `--queued` 则在 `:root` 与 `.dark` 明确定义由 `--info` 派生的浅/低饱和度值，确保与实心 `RUNNING` 区分）；供 Canvas/MiniMap 消费，不在组件硬编码色值。 | 提案 §5.4 / `ui-ux-standards.md` §3.2~3.3 |
| `apps/agent-web/src/lib/status-matrix.ts` | 修改 | `WORKFLOW_NODE_STATUS_MATRIX` 新增 `QUEUED`：`label: '排队中'`，静态 `info` 圆点 `dot: 'bg-info'`（无 `animate-pulse`）、中性卡片底 + `info` 虚线描边徽标 `badge: 'bg-card text-info-text border border-dashed border-info/60'`、静态浅色色脊 `spine: 'bg-info/40'`、`tint: 'bg-card'`；`WORKFLOW_NODE_COLOR_VAR` 新增 `QUEUED: 'var(--color-queued)'`；更新注释「工作流节点 9 态」并保持 `READY` 类型感知逻辑不变；所有组件继续只消费该单一来源。 | 提案 §5.4；`ui-ux-standards.md` §3.3；PRD 功能点 4 |
| `apps/agent-web/src/lib/status-tokens.ts` | 修改 | `WorkflowNodeStatusKey` 追加 `'QUEUED'`；`WORKFLOW_NODE_STATUS` 追加 `QUEUED: { key: 'info', label: '排队中' }`（静态 `info`、无 `pulse`，区别于 `RUNNING` 的 `active` 脉冲）；`resolveStatus('workflowNode','QUEUED')` 返回 `info` token 与「排队中」文案，不再回落 `UNKNOWN_ENTRY`「未知」；首页 `HomePage.tsx` 的 `<StatusDot domain="workflowNode" />` 自动命中排队中（无代码改动，回归覆盖）。 | 提案 §2.1 / §5.4；`ui-ux-standards.md`；PRD 功能点 4 |
| `apps/agent-web/src/lib/workflow-instance-filter.ts` | 修改 | `WORKFLOW_INSTANCE_FILTERS` 中 `running.description` 更新为包含排队中节点；`instanceFilterBucket`：异常（不可用/FAILED/RETRY_FAILED）与待审批优先顺序不变，执行中桶追加 `nodes.some(status==='QUEUED')` 与旧数据缺 nodes 时 `lastNodeStatus === 'QUEUED'`；不把 QUEUED 归入异常或其他。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/workflow/WorkflowNodeTreeConstants.ts` | 修改 | `NODE_STATUS_LABELS`/`NODE_STATUS_VISUAL`/`NODE_STATUS_COLOR_VAR` 自动从矩阵派生（新增 QUEUED 后完整）；新增纯函数 `workflowNodeQueueText(node)`（返回 `排队中 · 第 N 位` 或 `排队中`，仅 QUEUED；非 QUEUED 回退状态文案）与 `formatQueuedAt(iso)`（复用 `lib/format` 的 `formatShortDateTime` 或等价），供节点树/抽屉/卡片/画布共用，避免第二套排位文案；`instanceStatusText` 对 `lastNodeStatus==='QUEUED'` 输出 `节点名 · 排队中`（可附排位如摘要节点含 queuePosition）。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/workflow/WorkflowNodeTree.tsx` | 修改 | 节点卡片在 QUEUED 时展示「排队中」徽标 + 排位（`workflowNodeQueueText`）与进入排队时间（`queuedAt` 格式化，`tabular-nums`）；`DEFAULT_COLLAPSED_STATUSES` 保持 `DONE/INITIALIZING` 不折叠 QUEUED（排队节点默认可见）；确认 QUEUED 不渲染编辑/重启/立即失败/人工完成/打回入口（既有条件已按状态限定，补测试锁定）；出队后随数据刷新展示 RUNNING/REWORK 并清除排位/时间。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/workflow/NodeDetailDrawer.tsx` | 修改 | QUEUED 节点顶部状态徽标展示「排队中」（可附 `· 第 N 位`）；新增排队信息区块/网格项：当前排位、进入排队时间、等待原因说明「等待控制器并发名额」；`actionable`/`canRestart`/`nodeNotStarted`/`failAction.canFail` 条件天然排除 QUEUED（确认 fail 按钮不出现，编辑/重启不出现）；出队后区块消失并恢复执行/返工展示。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/workflow/graph/graph-layout.ts` | 修改 | `NodeCardViewModel` 追加 `queuedAt: string \| null`、`queuePosition: number \| null`；`toNodeCardViewModel` 从 `node.queuedAt/queuePosition` 映射；资源归属/布局/edges 逻辑不变（QUEUED 节点无会话/产物，不误判运行中；`ACTIVE_STATUSES` 保持 RUNNING/REWORK，排队节点不归属追加提示词）。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/workflow/graph/WorkflowNodeCard.tsx` | 修改 | QUEUED 节点使用矩阵静态虚线徽标/色脊，展示「排队中 · 第 N 位」与进入排队时间（或至少排位；时间可在元信息行/提示中展示，窄屏 `min-w-0`/`truncate`）；不开启耗时/实时活动连接（`isAiRunning` 仅 RUNNING/REWORK），不显示审批/去审批入口；与 RUNNING 实底/脉冲明显区分。 | 提案 §5.4；`ui-ux-standards.md` §3.3 |
| `apps/agent-web/src/components/workflow/WorkflowGraphView.tsx` | 修改 | MiniMap `nodeColor` 经 `nodeStatusColorVar` 自动使用 `var(--color-queued)`（无新分支）；按需为 Canvas 节点容器保留 `data-status=QUEUED`（卡片已带）供样式/测试断言；确认自动定位执行中节点不把 QUEUED 当 RUNNING（`ACTIVE_STATUSES` 仍未含 QUEUED）。 | 提案 §5.4；PRD 功能点 4 |
| `apps/agent-web/src/components/workflow/WorkflowInstanceCard.tsx` | 修改 | 状态推导改为：`currentNodeNames.length>0` → `RUNNING`；否则 `lastNodeStatus ?? 'INITIALIZING'`（`QUEUED` 时显示排队中徽标/文案 `节点名 · 排队中`，`data-status=QUEUED`）；不误报异常/其他；兼容 `instanceStatusText` 类型感知。 | PRD 功能点 4；提案 §5.4 |
| `apps/agent-web/src/pages/WorkflowsIndexPage.tsx` | 修改（小） | 状态徽标/筛选已通过 `instanceStatusText`/`nodeStatusVisual`/`instanceFilterBucket` 生效；仅更新筛选说明（若硬编码在页面）与卡片摘要传参，无新增轮询；`WorkflowInstanceSummaryData.nodes` 含 QUEUED 时正确归桶。 | PRD 功能点 4 |
| `apps/agent-web/src/components/settings/ControllerWorkflowConcurrencySection.tsx` | 新增 | 控制器并发设置组件（本地控制器与云容器共用）：① 通过 `useQuery(GET_CONTROLLER_WORKFLOW_CONCURRENCY, { variables:{controllerId}, fetchPolicy:'cache-and-network', notifyOnNetworkStatusChange:false, pollInterval: 可见时 5000/否则 0 })` 按需单控制器拉取 `maxConcurrentWorkflows` 与 `workflowConcurrency`（不修改全局 `GET_CONTROLLERS`）；加载分支写 `loading && !data`，轮询不卸载输入/不打断焦点；通过 `document.visibilityState`/监听可见性控制刷新，或仅在页签挂载时轻量轮询。② 展示「单个控制器最大同时执行工作流数」数字输入、范围说明（1~100 整数）、默认/存量 `2` 回显、保存按钮/保存中禁用；客户端校验非空/仅整数/1~100（拒绝小数、非数字、0、负数、超 100，展示可读中文提示并保留用户输入）；服务端错误透传（`global workspace is read-only`、`Controller not found`、`maxConcurrentWorkflows must be an integer between 1 and 100`）。③ 保存调用 `SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS`，成功 toast + 刷新概览/配置回显，失败保留输入并展示原因；保存后立即刷新（无需刷新整页）。④ 展示并发概览：上限、当前活跃工作流数、排队中工作流数（`tabular-nums`）、剩余可用槽位可展示；有序队列列表展示位次 `第 N 位`、实例名称（链接 `/workflows/{id}`）、进入排队时间（本地格式化）；空态「暂无排队工作流」；错误态保留最近数据+内联重试，不阻塞其余页面。⑤ 遵循 `ui-ux-standards.md`（`text-sm`/`text-xs`、语义 token、无 Emoji、`min-w-0`/`wrap-anywhere`、窄屏无溢出）；`data-testid` 命名清晰。 | 提案 §5.4 控制器设置页；PRD 功能点 1/4；`ui-ux-standards.md` |
| `apps/agent-web/src/pages/ControllerConfigPage.tsx` | 修改 | ① 新增页签 `concurrency`（文案「工作流并发」，`data-testid="config-tab-concurrency"`；本地与云容器类型均展示，`github`/其它类型不展示或按 `supportsRepoFeatures` 同口径 `type==='local'||'cloud'`）；默认仍为既有 `working-directory`，仅在选中页签时挂载 `ControllerWorkflowConcurrencySection`（按需查询）。② 移动端与桌面端 Tab/内容区均支持新页签；控制器不存在/加载中保持既有行为；不改变既有面板/其它 tabs 逻辑与测试夹具。③ 更新 `apps/agent-web/src/pages/__tests__/ControllerConfigPage.test.tsx`：本地/云容器展示并发页签、切换后渲染组件（可 mock 组件）、其他类型不展示；既有控制器/云容器/工作流页签测试回归。 | 提案 §5.4；PRD 功能点 1/4 |

#### 3.3.2 admin-web

零改动。理由：`apps/admin-web` 不消费 `contracts/agent-controller.graphql` 与 `contracts/workflow.graphql`，无工作流实例/控制器设置页，代码生成只覆盖 `admin-*.graphql`；无需 codegen 或测试更新。

#### 3.3.3 前端测试文件

| 文件 | 改动 | 覆盖点 |
|---|---|---|
| `apps/agent-web/src/lib/__tests__/status-matrix.test.ts` | 修改 | 工作流节点 9 态齐全；`QUEUED` label「排队中」、静态 `bg-info`（无 `animate-pulse`）、虚线徽标/`info` 文字、`bg-info/40` 色脊；`WORKFLOW_NODE_COLOR_VAR.QUEUED==='var(--color-queued)'`；与 RUNNING（脉冲/实底/实心色脊）区分；全部类名仅语义 token。 |
| `apps/agent-web/src/lib/__tests__/status-tokens.test.ts` | 新增 | `WORKFLOW_NODE_STATUS.QUEUED` 存在且 `{key:'info', label:'排队中'}`、无 pulse；`resolveStatus('workflowNode','QUEUED')` 返回 label「排队中」/info 视觉（不是「未知」）；`RUNNING` 仍 active/脉冲；`HomePage` 工作流动态排队状态渲染回归（若使用组件测试则断言 `StatusDot`/labels 不出现「未知」）。 | PRD 功能点 4 |
| `apps/agent-web/src/lib/__tests__/workflow-instance-filter.test.ts` | 修改 | `QUEUED` 节点/旧数据 `lastNodeStatus=QUEUED` 归入「执行中」；异常/待审批优先级不变；QUEUED 不归入异常/其他；`currentNodeNames` 空时不误判 RUNNING。 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowNodeTreeConstants.test.ts` | 修改 | `workflowNodeQueueText` 排队中/第 N 位/非排队回退；`formatQueuedAt` 空值/非法容错；`instanceStatusText` QUEUED 文案。 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowNodeTree.test.tsx` | 修改 | QUEUED 节点展示排队中/排位/进入时间且默认未折叠；不展示编辑/重启/完成/打回/立即失败按钮；出队后 RUNNING 展示正常。 |
| `apps/agent-web/src/components/workflow/__tests__/NodeDetailDrawer.test.tsx`、`NodeDetailDrawer.ux.test.tsx` | 修改 | QUEUED 抽屉展示状态/排位/进入时间/等待原因、无人工操作/重启/立即失败/编辑入口；非 QUEUED 不展示排队区块；既有审批/失败入口回归。 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.test.tsx`、`WorkflowGraphView.browser.test.tsx`、`graph/__tests__/WorkflowNodeCard.test.tsx` | 修改 | 画布节点 QUEUED 状态/排位/时间/静态视觉与 RUNNING 区分；MiniMap 使用 `--color-queued`；卡片不开启活动连接/无审批入口；窄视口无横向溢出。 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowInstanceCard.test.tsx` | 修改 | `lastNodeStatus=QUEUED` 卡片展示排队中徽标与摘要；`currentNodeNames` 优先执行中；不展示异常/已完成。 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx`、`WorkflowsIndexPage.browser.test.tsx`、`WorkflowInstancePage.test.tsx` | 修改 | 索引筛选「执行中」包含 QUEUED 实例、不是异常/其他；卡片摘要排队中；实例页节点树/画布/抽屉数据联动；既有回归。 |
| `apps/agent-web/src/components/settings/__tests__/ControllerWorkflowConcurrencySection.test.tsx` | 新增 | 查询/默认值展示/空队列；输入校验 0/负/小数/非数字/101 拒绝且原配置不动并保留输入；合法保存调用 mutation、成功刷新回显、服务端错误透传；概览活跃/排队/队列条目/位次/时间/链接；加载态 `loading && !data` 轮询不卸载输入；错误态保留最近数据+重试；保存中禁用。 |
| `apps/agent-web/src/components/settings/__tests__/ControllerWorkflowConcurrencySection.browser.test.tsx` | 新增 | 真实 Chromium：窄视口/长实例名/长队列列表无横向溢出（`expectNoHorizontalOverflow`），表单/概览/空态/错误态布局与焦点保留。 |
| `apps/agent-web/src/graphql/__tests__/workflow.test.ts` | 修改 | 文档选择集断言：GET_WORKFLOW_INSTANCE 节点含 `queuedAt/queuePosition`；GET_CONTROLLERS/HOME_OVERVIEW 不包含并发聚合字段；新增 controller 并发 query/mutation 文档字段校验（如既有文档守卫风格）。 |
| `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 回归 | 确保新组件无 `<12px` 微字/无硬编码色值/无原生 Emoji（如需要补充守卫扫描路径；不改规则口径）。 |

#### 3.3.4 前端命令参考

```bash
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
```

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/migrations/051-workflow-concurrency-indexes.ts` 与 `index.ts` | 新增/修改 | 幂等迁移创建 3 条 `workflowinstances` 索引 + `workflowconcurrencystates.controllerId` unique；随服务启动 runner 执行并写入迁移账本；不依赖 `autoIndex`、不做数据回填/集合重建。 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 `WORKFLOW_DEQUEUE_CLAIM_LEASE_MS`（默认 `120000`）与 `WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS`（默认 `10000`）严格正整数解析；缺省取默认、非法 fail-fast（与服务其它严格 env 解析一致）。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Volume/镜像参数/依赖包；不新增必填配置即可启动（新 env 均有默认值）；无需重新 `aspire publish`。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增字段字典/脱敏规则/指标/span 通道；调度器沿用既有 pino 原生签名与 `logger.child({ component })`；不手改 vendor 副本。 |
| `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md` | 修改（文字微调） | 按审核待确认 1/2 修正：内部继承排空过渡态仅不计入排队计数/队列列表/排位（实例已持槽计入活跃槽位）；节点字段摘要行补列 `queueReworkReason` / `queueReworkFromNodeId`。不改领域事实/状态机/口径陷阱编号。 |
| `docs/engineering/plan/20261223-feat-controller-workflow-concurrency-queue.md`、`-api-spec.md` | 新增 | 本实现方案与独立 API 集成测试 spec；随本 PR 提交。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261223-feat-controller-workflow-concurrency-queue.md` | 新增（本文件） | 实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261223-feat-controller-workflow-concurrency-queue-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/agent-api/workflow-concurrency-queue-support.ts` | 新增 | 本套件夹具/helper：复用 `workflow-resource-scope-support.ts`（`createUser/registerFakeController/createWorkspace/simpleWorkflowNodes/workflowInstantiateInput/instantiateWorkflow/queryWorkflowInstance/completeHumanNode/rejectNode/restartNode/failNode/deleteWorkflowInstance/continueWorkflowInstance/callWorkflowTool/callAdminTool/waitSessionIdling/readWorkflowDoc/readControllerDoc/setWorkflowFields/setControllerStatus/createTeamWorkspaceFixture/addTeamMember/getDb/oid/waitFor/gql/gqlError/sessionToken`）及 `support/front-users.ts`；新增 `createTemplateWorkflowWithNodes`（含 HUMAN→AI→FLAG→AI 链/并行 DAG/多下游人类节点）、`queryControllerConcurrency`/`setControllerMaxConcurrentWorkflows`/`queryWorkflowNode`、`readIndexes`、`waitNodeStatus`、`expireQueueClaim`、`setNodeFields`（仅夹具/模拟故障白名单）、`getWorkflowQueueDoc`、`cleanupWorkflowConcurrencyFixtures`；不新增第二套协议 mock。 |
| `tests/api/src/agent-api/workflow-concurrency-queue.test.ts` | 新增 | 按独立 API spec 落地 `API-WCQ1~22`；不得以修改既有用例替代。 |
| 后端单元测试 | 运行 | `servers/agent-api` 全部单测（新增模型/迁移/规则/调度器/runtime/engine/instance/continuation/controller/resolver/loader/pr-check-run-sync/admin-tools 测试）+ `pnpm --dir servers/agent-api run build`；`no-console` 守卫覆盖新迁移/源码（含 `src/migrations/051-*`）。 |
| 既有 API 回归 | 运行（串行） | `tests/api/src/agent-api/workflow*.test.ts`、`workflow-resource-scope.test.ts`、`workflow-manual-fail.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`repo-workflow.test.ts`、`workflow-blackboard.test.ts`、`workflow-continuation.test.ts`、`workflow-check-runs.test.ts`、`session-*.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts`、`home.test.ts` 等；确保既有工作流/资源进程域/多租户断言不回归；新增索引不破坏既有 index 测试。 |
| 前端回归 | 运行 | `apps/agent-web` `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`；`apps/admin-web` 既有 build/test 回归（零改动确认）。 |
| 既有 E2E 回归 | 运行（与 API 串行，不并行） | `tests/e2e/src/workflow.spec.ts`、`workflow-continuation.spec.ts`、`workflow-manual-fail.spec.ts`、`workflow-session-behavior.spec.ts` 及相关黄金路径；新增 ≤1 条「控制器并发上限=1 → 两工作流一执行一排队 → 完成后排队项转执行」黄金路径（优先扩展现有 workflow spec 或独立 isolated spec，按 `tests/e2e/AGENTS.md` 登记/运行；不新增 UI 穷举）。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **契约守卫切片**：先改 `schemas/{controller,workflow}.test.ts` 加双写断言（RED）→ 改两份 `contracts/*.graphql` 与运行时 schema（GREEN）→ 跑 `graphql:codegen`（前端后续同步）。验证枚举/字段/错误注释一致；不动 `extension` 既有字段。
2. **模型/迁移/配置切片**：先写 `models/{controller,workflow-instance}.test.ts`、`migrations/051-*.test.ts`、config 解析测试（RED）→ 实现字段/常量/归一/索引/迁移登记/env（GREEN）→ 重跑既有 `schema-index-invariants`/迁移测试确保幂等与兼容。先锁定索引名/键/partial 与 `queueControllerId` 查询键一致。
3. **纯规则切片**：先写 `concurrency-rules.test.ts` 覆盖受控判定/active/queued/restart target/flags/release 谓词（RED）→ 实现纯函数（GREEN）；无 DB 依赖、毫秒级。
4. **调度器内核切片**：按「控制器锁容量与队列优先 → 条件占位/入队与字段同步 → 回滚条件保护 → 预约租约/claim CAS → drain 循环/HOL → 启动对账 → 周期对账 → ALS 脱离与系统工作区还原」逐条写测试（RED→GREEN）；使用 MongoMemoryServer + 可注入 adapter/时钟或 fake timers 验证租约与周期；不提前实现引擎接入。
5. **引擎门控切片**：先扩展 `engine.test.ts` mock 字段与矩阵用例（RED）→ 实现 gate 接入/继承/释放评估/返工上下文与二次打回/restart 目标态/resumeFailed 内部标记/回滚/锁外 wake（GREEN）；逐个矩阵断言，一次只推进一个行为；确保既有 E1~E* 全绿。`resumeFailed` 兄弟排空与 runtime 激活切片同步补测试。
6. **实例/接续/投影/管理工具切片**：先写 `instance.test.ts`（QUEUED 编辑错误/删除清理+唤醒）、`continuation.test.ts`（旧队列释放与目标控制器重排）、`pr-check-run-sync.test.ts`（QUEUED→queued/排队中）、`admin-tools.test.ts`（派生 notice/schema 描述）→ 再实现对应服务改动（GREEN）；保持既有错误文案与权限检查顺序。
7. **Controller 服务与 GraphQL 切片**：先写 `controller.test.ts`（校验/只读/不存在/保存触发 wake/映射归一）、`resolvers/controller.test.ts`（字段/概览/mutation/错误文案）、`workflow.test.ts`（queuedAt/queuePosition/单节点 mutation 上下文）、`loaders/workflow-instance-loaders.test.ts`（批量概览/排位/降级）→ 实现服务/resolver/loader/query 模块（GREEN）；验证 resolver 合并清单与核心报错原样透传。
8. **前端 L1→纯函数→组件切片**：契约变更后 `graphql:codegen`；先更新 `status-matrix.test.ts`、`workflow-instance-filter.test.ts`、`WorkflowNodeTreeConstants.test.ts`（RED）→ 实现 `status-matrix.ts`/filter/constants/index.css（GREEN）；再按 `ControllerWorkflowConcurrencySection` → `ControllerConfigPage` → `NodeDetailDrawer`/`WorkflowNodeTree` → `WorkflowGraphView`/`WorkflowNodeCard` → `WorkflowInstanceCard`/索引页顺序先写/更新组件测试（RED）→ 实现组件（GREEN）；补 browser 溢出用例；最后跑 `graphql:check`+`build`+`lint`。
9. **L3 API 切片**：按独立 API spec 编写 `workflow-concurrency-queue.test.ts` + support（可先写 RED 对未实现接口失败，禁止放宽断言）；启动 Aspire 后逐组修复实现；最后串行跑新增 + 既有 API 回归（禁止与 E2E 并行）。
10. **L4 收口与领域模型小修**：更新/扩展 E2E 黄金路径并串行执行；按 `common-rules.md` Domain Model Sync 复核领域模型文字小修，确保与代码事实一致（无新增领域事实）；完成上线单与验收 checklist。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `30-控制器`（`Controller` 聚合 + 设置应用服务） | `Controller` 新增 `maxConcurrentWorkflows` 配置字段（聚合内不变量：整数 `1..100`、默认 `2`、读侧归一）；`setControllerMaxConcurrentWorkflows` 在 `ControllerService` 应用服务完成只读工作区断言、归属/可见性查询、校验与保存，并触发调度器 `wake`；`Controller.workflowConcurrency` 为只读派生读模型（不落库、不改变聚合状态），按调用请求工作区可见性装配，与调度器系统上下文容量统计分离。 | 写入口在服务层拒绝非法值/只读工作区且零副作用；不新增权限点；控制器聚合不持有队列主体；`controller-api` 仅写连接态，不参与该配置写权。 |
| `60-工作流`（`WorkflowInstance` 聚合与节点状态机） | `WorkflowInstance` 聚合扩展并发槽位/队列/预约字段与节点 `QUEUED` 状态/恢复意图/返工上下文；`WorkflowEngine` 仍是唯一状态转移入口，受控节点门控、同工作流优先继承、整次级联释放、返工上下文与计数时机、`resumeFailed` 温和超额/兄弟排空、转移失败补偿回滚均收敛在引擎/调度器边界内；`WorkflowConcurrencyScheduler` 是控制器维度调度应用服务（控制器锁 + 持久化字段/原子序号 + 预约租约 + 对账），不绕过实例锁/集合归属。 | `QUEUED` 是受控节点合法持久状态而非内存标记；队列/槽位事实源为 MongoDB；同实例多 AI 共享 1 槽/1 等待位；槽位不变量/排队不变量/容量不变量（提案 §4.2）在服务层强制；状态机拒绝非法事件并保留可读文案；`resumeFailed` 内部排空标记不得作为等待队首被再次出队。 |
| `60-工作流`（读写投影与下游集成） | GraphQL `WorkflowNode.queuedAt/queuePosition`、`Controller.workflowConcurrency` 为派生读模型（不落库）；`pr-check-run-sync` 将 `QUEUED` 投影为 `queued/排队中`；管理工具派生工作流独立计槽并返回可选提示（不新增同步等待工具/不继承父槽）。 | 读模型遵循请求工作区/租户可见性；调度器内部容量读取在脱离请求 ALS 的系统上下文按显式 `controllerId/queueControllerId/deletedAt:null` 全量未删实例计算，两者差异不泄露越权信息；出队激活单实例按持久化归属还原系统工作区上下文，校验不绕过归属/隔离。 |
| `20-工作区` / 租户隔离 | 设置 mutation 先 `assertWorkspaceWritable`；概览/排位读模型受工作区可见性裁剪；调度器控制器级读写脱离请求 ALS（`runWithWorkspace(undefined)`），单实例激活按 `resourceWorkspaceId` 还原系统工作区上下文（团队租户 `tenantId != userId` 不错配）。 | 不改 `WorkspaceContext`/`actorFilter`/插件规则；不新增跨租户/跨工作区可见性；出队激活不绕过实例归属。 |
| `E0-资源进程域` / 会话 / 交付 | 不修改 `ResourceScope` 状态机/协议、会话 ACP 协议、控制器 WS 协议、隔离模式；`QUEUED` 节点不创建会话、不参与中断重试/会话停滞检测/工作流钩子；`ResourceScope` 释放收敛继续只处理既有运行态节点。 | 领域事件不新增；`admin-api`/`controller-api`/`cloud-controller`/`agent-gear` 边界不变；归档仅影响展示分组，不改槽位/队列。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:codegen` + `graphql:check` + `tsc -b`/build）、L2 前端 unit/browser（Vitest）、L3 后端 API 集成（独立 spec `20261223-feat-controller-workflow-concurrency-queue-api-spec.md`，落地 `tests/api/src/agent-api/workflow-concurrency-queue.test.ts`）、L4 精简 E2E（黄金路径/既有回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 契约双写守卫 | `ControllerWorkflowConcurrency`/`ControllerWorkflowQueueEntry`/extend 字段/mutation 双写一致；`WorkflowNodeStatus.QUEUED`、`queuedAt`/`queuePosition` 可空类型一致；既有守卫不回归 | `servers/agent-api/src/graphql/schemas/controller.test.ts`、`workflow.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas/controller.test.ts src/graphql/schemas/workflow.test.ts` |
| 后端 unit | 模型与归一/索引 | `Controller.maxConcurrentWorkflows` 默认/校验/归一及模型常量；`WorkflowInstance` QUEUED 枚举/节点排队字段/槽位队列字段默认与索引声明与迁移一致；`WorkflowConcurrencyState` 唯一索引 | `servers/agent-api/src/models/controller.test.ts`、`workflow-instance.test.ts`、`workflow-concurrency-state.test.ts`（新增） | `pnpm --dir servers/agent-api test -- run src/models/controller.test.ts src/models/workflow-instance.test.ts src/models/workflow-concurrency-state.test.ts` |
| 后端 unit | 迁移 051 | 索引名/键/partial/unique 幂等创建；重复执行不变；无数据回填/文档不变；兼容默认名索引 | `servers/agent-api/src/migrations/051-workflow-concurrency-indexes.test.ts` | `pnpm --dir servers/agent-api test -- run src/migrations/051-workflow-concurrency-indexes.test.ts` |
| 后端 unit | 纯规则 | `isControlledNode`、active/queued、restart target（含 FLAG 穿透）、release 谓词、eligible 节点、slotsAvailable 钳制、queue item 有效性 | `servers/agent-api/src/services/workflow/concurrency-rules.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/concurrency-rules.test.ts` |
| 后端 unit/集成 | 调度器内核 | 控制器锁串行/不越队/继承不锁；FIFO `queueSeq` 原子递增与同实例复用；条件占位/入队与字段同步；条件回滚（活节点/中间 save 保护、不回收序号、wake）；预约 CAS/幂等/租约；drain 有界/HOL；启动无条件回收 vs 周期仅过期回收+二次校验；异常自愈；离线暂停/上线补调度；ALS 脱离；日志字段/脱敏 | `servers/agent-api/src/services/workflow/workflow-concurrency-scheduler.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/workflow-concurrency-scheduler.test.ts` |
| 后端 unit/集成 | 调度运行时 | 团队租户系统工作区还原；claim 校验/控制器离线跳过；出队激活意图映射/REWORK 上下文/计数一次/RESTART agentConfig；单节点 hook 失败 `FAILED(SESSION_START_FAILED)` 继续其余；全失败释放；`resumeFailed` 兄弟排空/内部标记清理；启动顺序/stop | `servers/agent-api/src/services/workflow/workflow-concurrency-runtime.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/workflow-concurrency-runtime.test.ts` |
| 后端 unit | 引擎状态机 | T-WCQ-ENG*：门控矩阵/继承/并行共享/FLAG 穿透；整次级联后释放；返工入队上下文/计数时机/二次打回覆盖；restart 目标态/旧会话保留/不累计返工；resumeFailed 温和超额/内部标记/兄弟排空；占位入队失败回滚/wake；出队激活单节点失败隔离；QUEUED 操作错误/`restart` 源状态；锁外唤醒；既有 E* 全部回归 | `servers/agent-api/src/services/workflow/engine.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/engine.test.ts` |
| 后端 unit | 实例编辑/删除 | QUEUED `updateNode` 逐字拒绝（首次读与并发二次查询）且零副作用；删除执行中/排队实例清理槽位/队列/节点上下文、记录原控制器并唤醒、不等待清理；既有删除/编辑/归档回归 | `servers/agent-api/src/services/workflow/instance.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/instance.test.ts` |
| 后端 unit | 接续换绑 | 排队实例清理旧控制器队列并保留意图/返工上下文重排目标控制器队尾（刷新时间、不重复返工计数）；执行中释放旧槽位唤醒+收敛 RUNNING/REWORK 后释放；换绑失败回滚旧调度状态；既有接续回归 | `servers/agent-api/src/services/workflow/continuation.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/continuation.test.ts` |
| 后端 unit | Controller 服务/GraphQL/loader | 设置校验/只读/不存在/保存后 wake/映射归一；Controller 字段/概览/mutation 错误文案/权限；WorkflowNode `queuedAt/queuePosition` 批量/单节点上下文；概览/排位 loader 批量/降级/请求隔离；PR Check Run `QUEUED→queued/排队中`；admin-tools notice/schema 描述 | `servers/agent-api/src/services/controller.test.ts`、`graphql/resolvers/{controller,workflow}.test.ts`、`graphql/loaders/workflow-instance-loaders.test.ts`、`services/workflow/{pr-check-run-sync,admin-tools}.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/controller.test.ts src/graphql/resolvers/controller.test.ts src/graphql/resolvers/workflow.test.ts src/graphql/loaders/workflow-instance-loaders.test.ts src/services/workflow/pr-check-run-sync.test.ts src/services/workflow/admin-tools.test.ts` |
| 后端 build/守卫 | 编译与日志守卫 | `tsc` 严格编译通过；`no-console` 守卫覆盖新增源码/迁移/测试通过；无未登记 resolver 合并键 | 各服务 `npm run build` / `test` | `pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test` |
| 前端 L1 | 契约与生成物 | `graphql:codegen` 后生成物无漂移；`graphql:check` + `build`（`tsc -b`）通过；`WorkflowNodeStatus` 含 `QUEUED`、`queuedAt/queuePosition`、Controller 并发字段与 mutation 类型可用 | `apps/agent-web/src/graphql/generated/*`、手写 `types.ts`/`workflow.ts`/`queries.ts`/`mutations.ts` | `pnpm --dir apps/agent-web run graphql:codegen && pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 unit | 状态矩阵与筛选/文案 | 9 态矩阵 `QUEUED` 静态 info/虚线/浅色脊与 RUNNING 区分、color var 别名；`status-tokens` `WORKFLOW_NODE_STATUS.QUEUED` 映射 info「排队中」、首页动态不显示「未知」；过滤桶 QUEUED→执行中且异常/待审批优先；`workflowNodeQueueText`/时间/摘要文案；无硬编码色值/微字 | `apps/agent-web/src/lib/__tests__/{status-matrix,status-tokens,workflow-instance-filter}.test.ts`、`components/workflow/__tests__/WorkflowNodeTreeConstants.test.ts`、`src/__tests__/ui-ux-standards.test.ts` | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 unit/browser | 控制器并发设置区 | 默认 2/范围校验/非法拒绝保留输入/保存成功刷新/服务端错误透传/队列概览与空态/加载刷新不卸载输入/错误重试；窄屏与长文本无溢出 | `components/settings/__tests__/ControllerWorkflowConcurrencySection{,.browser}.test.tsx`、`pages/__tests__/ControllerConfigPage.test.tsx` | `pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser` |
| 前端 L2 unit/browser | 工作流排队可视化与操作边界 | 节点树 QUEUED 排位/时间默认展开/无操作入口；抽屉排队详情/无人工操作；画布/MiniMap 静态视觉/无活动连接；卡片摘要；索引筛选；窄屏无溢出；既有用例回归 | `components/workflow/__tests__/{WorkflowNodeTree,NodeDetailDrawer,WorkflowGraphView,WorkflowInstanceCard,WorkflowNodeTreeConstants}.test.tsx`、`graph/__tests__/WorkflowNodeCard.test.tsx`、`pages/__tests__/{WorkflowsIndexPage,WorkflowInstancePage}.test.tsx` 等 | `pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | 端到端可观察行为 | 独立 spec `API-WCQ1~22`：设置/校验/只读工作区/权限与概览；默认/归一；双工作流上限 1 排队与 FIFO；继承（含 FLAG）；释放与唤醒；DAG 扇出共享槽；返工上下文/计数/二次打回覆盖；QUEUED 操作拒绝/删除/归档/接续迁移；热扩容/温和缩容；离线暂停/上线恢复；并行失败/释放；`resumeFailed` 温和超额；HOL 队首异常隔离；过期预约对账回收；控制器隔离；派生工作流独立排队与提示；团队租户工作区还原；索引存在与队列查询键 | `tests/api/src/agent-api/workflow-concurrency-queue.test.ts` + `workflow-concurrency-queue-support.ts` | `pnpm --dir tests/api test -- run src/agent-api/workflow-concurrency-queue.test.ts` |
| L3 API 回归 | 既有套件 | 既有工作流/资源进程域/手动失败/接续/Check Run/配置编辑/multi-tenant/schema-index 等全部通过（串行；禁止与 E2E 并行） | `tests/api/src/agent-api/workflow*.test.ts`、`workflow-resource-scope.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts` 等 | `pnpm --dir tests/api test`（串行；禁止与 E2E 并行） |
| L4 E2E 回归 | 跨服务黄金路径 | 既有 `workflow*.spec.ts` 通过；新增 ≤1 条「并发上限 1 → 两工作流依次 HUMAN 后一执行一排队 → 完成后排队项自动执行」黄金路径（isolated，若含共享状态按规则登记/说明）；不新增 UI 穷举 | `tests/e2e/src/workflow*.spec.ts`（或新增 isolated spec） | 与 API 串行执行；`pnpm --dir tests/e2e run test:smoke` + 相关 spec |

**回归底线**：既有 `workflow.test.ts`、`workflow-resource-scope.test.ts`、`workflow-manual-fail.test.ts`、`workflow-continuation.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`workflow-check-runs.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts`、`engine.test.ts`/`instance.test.ts`/`continuation.test.ts`、前端状态矩阵/工作流/控制器配置测试必须全部通过；不得弱化权限/隔离/错误文案/不变量断言。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射

| 集合 | 字段 / 类型 | 本次变动 | 约束/默认 | 写入/读取口径 | 索引 |
|---|---|---|---|---|---|
| `controllers` | `maxConcurrentWorkflows: Number` | 修改（模型 + 服务层） | 默认 `2`；整数 `1..100`；读侧缺失/非法归一 `2`；Mongoose `min/max` + 服务层双重校验 | `agent-api` 设置 mutation 写入；`controller-api` register/heartbeat/disconnect 不触碰；`mapController`/resolver 读归一；列表/详情/概览按需读取 | 既有索引不变（`keyId` unique、`{userId,status}`） |
| `workflowinstances` 实例字段 | `concurrencySlotHeld: Boolean`（默认 false）、`concurrencySlotAcquiredAt: Date`（默认 null）、`queueControllerId: ObjectId→Controller`（默认 null）、`queueSeq: Number`（默认 null）、`queueQueuedAt: Date`（默认 null）、`queueClaimedAt: Date`（默认 null）、`queueClaimExpiresAt: Date`（默认 null）、`queueClaimToken: String`（默认 null） | 修改（模型字段，零回填） | 缺省按 `false/null` 解释；`queueSeq` 同一控制器内由 `nextQueueSeq` 原子分配单调递增；`queueClaimExpiresAt = queueClaimedAt + lease`（默认 120s） | `WorkflowInstance` 唯一写方经 `WorkflowEngine`/`WorkflowConcurrencyScheduler`；调度器系统上下文显式按 `controllerId/queueControllerId/deletedAt:null` 读写；请求域读模型受工作区可见性裁剪；`queueClaimToken` 随机 token 幂等校验、不对外返回 | 新增 `workflow_instance_controller_slot` `{controllerId:1, concurrencySlotHeld:1, deletedAt:1}`；`workflow_instance_controller_queue` `{queueControllerId:1, queueSeq:1}` partial `{queueSeq:{$type:'number'}}`；`workflow_instance_controller_claim_expiry` `{queueClaimExpiresAt:1}` partial `{queueClaimExpiresAt:{$type:'date'}}`；既有索引不变 |
| `workflowinstances.nodes` | `status` 枚举追加 `QUEUED`；`queuedAt: Date`（默认 null）；`queueIntent: String`（默认 null，枚举 `START/REWORK/RESUME/RESTART`）；`queueTargetStatus: String`（默认 null，枚举 `RUNNING/REWORK`）；`queueReworkReason: String`（默认 null）；`queueReworkFromNodeId: String`（默认 null） | 修改（模型字段，零回填） | 仅受控 AI 节点进入 `QUEUED`；出队/失败/删除/换绑清空；`REWORK` 入队持久化 reason/fromNodeId，进入 `REWORK` 时写一次计数并清空；二次打回仅覆盖上下文 | 引擎唯一状态机写入；GraphQL `queuedAt` 投影、`queuePosition` 派生不落库；`queueReworkReason`/`FromNodeId` 持久化供出队/重启恢复；列表默认拦截重型字段不变 | 既有 `nodes.nextRetryAt` partial 等索引不变 |
| `workflowconcurrencystates`（新增） | `controllerId: ObjectId→Controller`（required）、`nextQueueSeq: Number`（默认 0）、`createdAt/updatedAt` | 新增集合 | `controllerId` 唯一；游标原子 `$inc`，跨重启不回退/不重复；控制器离线/删除不删游标 | 写方唯一 `agent-api` `WorkflowConcurrencyScheduler`；首次入队 upsert；队列主体不存本集合，仅序号游标 | `{controllerId:1}` unique 名 `workflow_concurrency_state_controller_unique`（迁移 051 创建；生产 `autoIndex=false`） |

### 6.2 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 契约与运行时 schema<br/>contracts + schemas 追加字段/枚举"] --> B["2. 模型声明<br/>controller / workflow-instance / workflow-concurrency-state"]
    B --> C["3. 启动迁移 051<br/>幂等创建 workflowinstances 3 索引 + states unique<br/>不写业务数据"]
    C --> D["4. 启动工作流 hooks + 调度器 runtime<br/>启动对账（无条件回收残留预约/修复占位/孤儿/内部排空）<br/>再启动周期对账（10s，仅回收过期预约）"]
    D --> E["5. 对外服务与运行期<br/>gate/入队/出队预约/锁外激活/释放唤醒<br/>设置 mutation 热生效；控制器离线暂停/上线恢复"]
    E --> F["6. 验收核对<br/>索引存在且查询命中；重启后队列/恢复意图/返工上下文不丢"]
```

1. **零字段回填迁移**：`051-workflow-concurrency-indexes` 只做幂等 `ensureIndex`，不修改任何业务文档；存量控制器缺失 `maxConcurrentWorkflows` 与存量实例缺失 `slot/queue*` 字段由模型默认值/读取归一兼容。控制器 `controller-api` 不需要迁移/镜像字段（其 upsert 不覆盖未知字段）。
2. **启动顺序**：`index.ts` 先注册工作流 hooks（orchestrator/pr lifecycle/resource-scope/pr-check-run），Mongo 连接后执行 `seedBuiltinWorkflowTemplate()`、`runMigrations([... , migration051])`，再启动 `startWorkflowConcurrencyRuntime()` 执行启动对账与补调度（在开始对外服务前；`issuesTriggerRunner`/`interruptRetryScheduler` 等既有启动不冲突），最后 `app.listen` 与既有对账定时器启动；周期对账 timer `unref`，`stopWorkflowConcurrencyRuntime` 供测试清理。
3. **索引一致性**：模型声明的三条 workflowinstances 索引与 `workflowconcurrencystates` unique 必须与迁移 051 同名同键同 partial；调度器/查询按 `queueControllerId + queueSeq` 排序/过滤命中 `workflow_instance_controller_queue`；slot 计数命中 `workflow_instance_controller_slot`；过期扫描命中 `workflow_instance_controller_claim_expiry`；`workflowconcurrencystates.controllerId` unique 由迁移创建。
4. **发布顺序**：先发布 `agent-api`（迁移 051 幂等执行、契约/字段/调度器就绪）→ 再发布 `agent-web`（消费 `QUEUED` 与并发设置字段）；其它服务保持原版本；无数据回滚脚本，回滚应用镜像即可（新字段/新集合保留不破坏旧版本；旧版本不读写新字段/集合）。
5. **重启恢复**：进程重启后启动对账无条件回收所有残留 `queueClaimedAt`（持槽/活跃节点收敛、否则清预约保留 `queueSeq` 原位/缺队列项补队尾），对在线控制器有等待队列/异常占位触发补调度；周期对账只回收到期租约避免误伤慢启动。
6. **命令参考**：`aspire start && aspire wait agent-api controller-api`；`pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test`；`pnpm --dir apps/agent-web run graphql:codegen && pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test`；`tests/api` 与 `tests/e2e` 串行执行。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：契约双写守卫、`agent-api` `build` + 全部单测（含新增调度器/引擎/迁移/Controller/loader/admin-tools/pr-check-run-sync）通过；`agent-web` `graphql:codegen` 后 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 通过；`tests/api` 新增 `API-WCQ1~22` 与全部既有回归串行通过；`tests/e2e` 既有工作流黄金路径与新增/扩展 1 条并发排队路径串行通过（**API 与 E2E 不并行同一套服务**）。
   - 发布前备份/确认 MongoDB `controllers`、`workflowinstances` 集合可写，记录当前 `workflowinstances` 索引清单；确认 `MONGODB_URI`/`REDIS_URL` 等既有配置正常；新环境变量均有默认值（可缺省），如需调整并发预约租约/对账周期再显式配置（见 §7.4）。
2. **发布 `agent-api`（含迁移 051）**
   - 部署镜像；启动时 `runMigrations` 幂等创建 `workflowinstances` 三条索引与 `workflowconcurrencystates.controllerId` unique，随后 `startWorkflowConcurrencyRuntime` 执行启动对账（清理历史残留预约/异常占位/排队孤儿）并注册在线控制器补调度，再对外提供服务。
   - 确认迁移日志包含 `051-workflow-concurrency-indexes`、索引创建无 `IndexOptionsConflict` / duplicate key 错误；确认调度器启动日志（`workflow-concurrency-scheduler`）无异常；观察启动期间未出现大量 `slot.released`/`queue.claim_recovered` 异常告警（历史数据正常时为空）。
   - 验证 `controller(id)` 返回 `maxConcurrentWorkflows: 2`（存量归一）、`workflowConcurrency` 空队列/按实际活跃统计；`setControllerMaxConcurrentWorkflows` 对本地/云容器可用、非法值（`0`/`101`）逐字错误、只读工作区拒绝。
3. **发布 `agent-web`**
   - 部署新前端静态资源；确认控制器配置页出现「工作流并发」页签，展示默认 `2`、校验、保存热生效、并发概览与空/错误态；工作流详情/节点树/画布/抽屉/索引筛选正确显示排队中与排位/时间、不展示排队节点人工操作入口；旧数据与旧实例正常打开。
   - 观察前端 L1 生成物版本与后端契约一致，无 GraphQL `Cannot query field ...`、非空字段报错。
4. **发布后验证（只读/低成本验证，不制造脏数据）**
   - 在测试/试点控制器设并发上限 `1`：并行触发两个工作流到达 AI 节点；确认仅 1 个 `RUNNING` 并持槽、另一个 `QUEUED` 且 `queuedAt`/`queuePosition=1` 正常；首个完成流转至人类节点/完成释放后，排队项按 FIFO 自动执行（`activeWorkflowCount`/`queuedWorkflowCount`/`queue` 与节点状态一致）。
   - 控制台日志检索 `workflow-concurrency-scheduler`：无未预期 `queue.activation_failed`、`slot.rollback`、`reconcile.anomaly_repaired` 持续增长；无提示词/黑板/凭据泄露。
   - 重启一次 `agent-api`（非生产高峰）验证持久化：存在的 `QUEUED` 节点/队列顺序/恢复意图与返工上下文不丢，在线控制器自动补调度，不出现遗留 `queueClaimedAt` 或永久占位。
   - 观察监控一个周期（至少 1 个 10s 对账周期）：活跃数仍守上限（除温和缩容/`resumeFailed` 合法超额外不超发）。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| `agent-web` 异常（布局/字段报错/无法保存） | 回滚 `agent-web` 静态资源到上一版本 | 新 `agent-api` 仍可运行；旧前端不请求 `QUEUED`/并发字段/新 mutation，不展示排队态但队列调度继续生效（工作流可能显示为旧状态或缺失排队提示，不丢数据、不破坏流转）。若需完全回退功能，先回滚 `agent-api` 再回滚前端；**不要**在未回滚 `agent-api` 前删除新字段/索引。 |
| `agent-api`（调度器/引擎/GraphQL）严重异常 | 回滚 `agent-api` 镜像到上一版本，保留 `workflowconcurrencystates` 集合与 `workflowinstances` 新增字段/索引 | 回滚前尽量在维护窗口停止新工作流触发；旧版本忽略新增字段/枚举/集合，不识别 `QUEUED` 状态：已处于 `QUEUED` 的节点旧版本无法推进/展示，需人工处理或恢复新版本完成排空；`concurrencySlotHeld`/队列字段保留不影响旧引擎（旧引擎仅读写既有节点字段），但旧版本可能仍按旧规则运行活性；恢复新版本后启动对账修复残留预约/占位/孤儿。索引无需回滚，新增索引对旧版本无害（可保留避免二次建索引窗口）。 |
| 迁移 051 失败/索引冲突（如手工旧索引同名异键） | 修复冲突索引名后重跑服务（迁移幂等）或手动按 §3.2.2 常量重建；不回滚数据 | 迁移不修改业务数据；若 `ensureIndex` 报 `IndexOptionsConflict`，按 `index-utils.ensureIndex` 兼容逻辑确认是否旧默认名同键索引，人工删除冲突旧名后重跑；队列键统一 `{queueControllerId:1, queueSeq:1}` 不得与 `{controllerId,...}` 混用。 |
| 新环境变量配置错误（fail-fast 启动失败） | 移除非法 env 或改为正整数/使用默认值后重启 | `WORKFLOW_DEQUEUE_CLAIM_LEASE_MS` 须正整数，`WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS` 须正整数；缺省自动取 `120000`/`10000`；回滚 env 后恢复。 |
| 队列积压/恶意大任务 | 运营适当调大并发上限（1~100）；必要时人工接续/删除排队实例 | 不支持抢占/驱逐执行中；删除排队实例只清队列项并唤醒后续，不丢其它数据。 |

### 7.3 监控告警

- **日志事件（pino JSON，`component: 'workflow-concurrency-scheduler'`）**：`workflow.concurrency.enqueued`、`slot.acquired`、`slot.released`、`slot.rollback`、`queue.dequeued`、`queue.activation_failed`、`queue.claim_recovered`、`queue.rework_context_updated`、`controller.settings.updated`、`reconcile.anomaly_repaired`；字段含 `controllerId`/`workflowInstanceId`/`nodeId`/`queueSeq`/`activeWorkflowCount`/`maxConcurrentWorkflows`/`queueClaimToken` 摘要；不打印提示词/黑板内容/凭据。
- **建议告警（基于既有日志/指标管道，不新增高基数指标通道）**：
  - `warn/error` 级别 `queue.activation_failed` 短时间连续出现（队首启动失败/HOL）> 阈值，附 `controllerId`/`workflowInstanceId`。
  - `reconcile.anomaly_repaired` 持续增长（槽位泄漏/幽灵队列项/重复预约回收），需排查是否进程异常退出或并发竞态。
  - `slot.rollback` 异常升高（转移 hooks/save 失败导致回滚），关注上游会话创建/DB 错误。
  - 控制器维度队列长度持续增长且 `activeWorkflowCount` 长期满上限（积压），提示调大上限或排查卡死节点。
  - 启动迁移日志出现失败/冲突、`controllers`/`workflowinstances` 启动对账异常。
- **排障面**：GraphQL `Controller.workflowConcurrency`（`activeWorkflowCount`/`queuedWorkflowCount`/`slotsAvailable`/`queue` 有序清单）、`WorkflowNode.queuedAt`/`queuePosition`、节点 `status=QUEUED`；调度器系统上下文查询 DB 字段 `queueControllerId/queueSeq/queueClaimedAt/queueClaimExpiresAt/queueClaimToken/concurrencySlotHeld` 判断预约/占位是否异常。

### 7.4 环境变量清单

| 变量 | 默认值 | 作用域 | 说明 |
|---|---|---|---|
| `WORKFLOW_DEQUEUE_CLAIM_LEASE_MS` | `120000`（120s） | `servers/agent-api` | 出队预约租约时长（ms）；`queueClaimExpiresAt = queueClaimedAt + 该值`；周期对账仅回收过期预约；严格正整数，非法启动 fail-fast；留空取默认。 |
| `WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS` | `10000`（10s） | `servers/agent-api` | 周期对账扫描周期（ms）；启动对账独立在服务开始前无条件执行；严格正整数，非法 fail-fast；留空取默认。 |
| 既有变量（无需新增） | — | — | `MONGODB_URI`、`REDIS_URL`、`INTERNAL_API_TOKEN` 等既有配置不变；不新增 Secret/端口/频道/依赖/Redis key。 |

> 上线检查确认生产未将既有 `MONGODB_URI`/认证配置改动；如需调短测试租约仅限测试显式配置，生产保持默认 `120s` 防止正常慢启动被误回收。新增变量均带默认值，Aspire/Compose manifest 无需强制修改（可按需在部署参数声明以便运维调整）。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前主分支代码为准）

- **F1 现有状态机**：`servers/agent-api/src/services/workflow/engine.ts` 的 `TRANSITIONS` 当前不含 `QUEUED`；`start` 源 `INITIALIZING/READY` 目标 `READY`，`rework` 源 `READY/RUNNING/DONE`，`resume` 源 `REJECT`，`restart` 源 `RUNNING/REWORK/FAILED/RETRY_FAILED`，`fail` 源 `RUNNING/REWORK`，`resumeFailed` 源 `FAILED/RETRY_FAILED`；`restartNode` 服务通过 `workflowEngine.transition(...,'restart')`，`failNode` 先引擎后关会话；新增 `QUEUED` 不改变既有正/反向源集合，仅受控 AI 目标态分支落入 `QUEUED`。`restoreRunningStatus` 已实现穿透 FLAG 查 REJECT 下游，可提取复用为 `resolveRestartTargetStatus`。
- **F2 现有模型索引**：`models/workflow-instance.ts` 最后索引为 `nodes.nextRetryAt` partial（021 迁移兜底）；生产 `autoIndex=false` 由迁移显式建索引（041/045 先例）；`models/controller.ts` 无 `maxConcurrentWorkflows`，`controller-api` 只写连接态/能力；当前无 `workflowconcurrencystates` 模型/迁移，最高迁移编号 `050`，故新增 `051` 合法且需在 `index.ts` 导入/注册。
- **F3 ALS/系统上下文事实**：`services/workspace-context.ts` 提供 `runWithWorkspace`/`getWorkspaceContext`/`assertWorkspaceWritable`/`actorFilter`；`workspace-scope.ts`/`tenant-scope.ts` 挂载于 `WorkflowInstance`/`Controller`；`pr-event-handler.ts` 已以 `workspaceService.systemWorkspaceContext(resourceWorkspaceId)` + `runWithWorkspace` 还原系统上下文（团队租户 `tenantId != userId` 已有先例）；`KeyedMutex` 不可重入且 `runDetached` 用于锁内延迟任务（`engine.runOutsideTransitionLock` 既有）。调度器必须使用独立 `KeyedMutex` 实例与控制器 key，不与实例转移锁嵌套循环；唤醒在锁外/提交后执行。
- **F4 GraphQL/loader 事实**：`resolvers/index.ts` 合并 `Controller`（controller + home + cloudHost resolvers）与 `WorkflowNode`（workflowResolvers），新增字段 resolver 必须放现有对象内才生效；`context.loaders` 每请求创建 `createWorkflowInstanceLoaders({userId})`，`workflow-instance-projection.ts` 列表默认排除五项重型字段但保留 `nodes`；`resolvers/workflow.ts` `mapInstance`/`mapInstanceNode` 目前不输出 `queuedAt`/`queuePosition`，`updateNode` 二次查询只区分「已开始」；`ControllerService.mapController` 是控制器响应唯一映射点，`Controller.maxConcurrentWorkflows`/`workflowConcurrency` 需在此/字段 resolver 补齐；`homeOverview` 复用 `controllerService.findAllByUser`/`workflowInstanceService.list`，不要向全局 `GET_CONTROLLERS` 注入聚合字段。
- **F5 错误与编辑门事实**：`updateNode` 现有过滤 `status in [INITIALIZING,READY] && startedAt:null`，失败后二次查询抛 `节点「<name>」已开始，不可修改（仅从未开始过的节点可编辑）`；新增 QUEUED 分支需在首次读/二次读均优先匹配并逐字输出审核文案。`workflowEngine.apply` 拒绝文案格式固定 `节点「<name>」当前状态为 <status>，不允许执行「<label>」（<event>）`，`QUEUED` 源集合排除即可复用。`createWorkflowTool`/`tool-handlers.ts` 通过 `loadScopeContext` 需要当前节点会话 token；`QUEUED` 无会话无工具调用，测试需用 GraphQL 操作拒绝 + 对已入队节点的外部写操作验证。
- **F6 前端事实**：`status-matrix.ts` 是工作流节点唯一视觉来源（`WORKFLOW_NODE_STATUS_MATRIX`/`WORKFLOW_NODE_COLOR_VAR`），`WorkflowNodeTreeConstants`/`NodeDetailDrawer`/`WorkflowNodeCard`/`WorkflowInstanceCard` 均消费它；`WorkflowNodeTree` 默认折叠仅 `DONE/INITIALIZING`，编辑/重启/人工完成/失败按钮均按状态集合过滤，QUEUED 默认不显示；`WorkflowGraphView` MiniMap 通过 `nodeStatusColorVar` 使用 CSS var；`ControllerConfigPage` 当前基于 `GET_CONTROLLERS` + 按 `cloudHost` 状态条件轮询，新增单控制器并发查询应独立于 `GET_CONTROLLERS`，只在并发页签挂载时请求以避免拖慢共享列表。
- **F7 测试底座事实**：`tests/api/src/agent-api/workflow-resource-scope-support.ts` 提供完整 fake controller（真实 controller-api 握手，`acp:start`/`resume`/`scope:*` 自动回执、`sessionToken(sessionId)`）、`setupActiveWorkflow`/`callWorkflowTool`/`callAdminTool`/`completeHumanNode`/`rejectNode`/`restartNode`/`failNode`/`continueWorkflowInstance`/`readWorkflowDoc`/`setWorkflowFields`/`setControllerStatus`/`createTeamWorkspaceFixture` 等；`createWorkflowTool` 调用需经 `mcpEndpoint.token`（不是用户 JWT）；`tests/api` 强制串行且禁止与 `tests/e2e` 并行。`tests/api/src/agent-api/schema-index-invariants.test.ts` 已用直读 `listIndexes` 做 DB 索引回归，可复用/按新索引补充。

### 8.2 计划期裁决

| 编号 | 问题/差异 | 裁决 | 理由 |
|---|---|---|---|
| C1 | 审核待确认 1（领域模型两处内部继承排空「活跃/排队计数」字面歧义）与待确认 2（节点字段摘要行缺 `queueReworkReason`/`FromNodeId`） | **实现期顺手修正两处领域模型文字**：`60-工作流/00-上下文概览.md` 口径陷阱与 `60-工作流/01-聚合与实体.md` 过渡态不变量改为「仅不计入排队计数/队列列表/排位（已持槽计入活跃槽位）」；节点字段摘要行补列两字段。不改语义/编号。 | 与提案 §3.1/§3.3.1 及只读 `workflowConcurrency` 口径一致，防止实现者误将内部排空项排除活跃计数；仅文字对齐，不新增领域事实。 |
| C2 | 审核待确认 3/4（技术提案 §5.1 Mermaid 图补注、PRD 验收/异常表措辞微调与「归档工作流实例」合并） | **不纳入本次实现分支**；保留上游 PRD/提案评审版原文，若后续人类审核要求可另开文档修订。 | 本节点只做实现方案拆解，不修改已评审产品/技术方案正文；相关语义已在计划/契约注释中准确覆盖（`restart` 含 `resumeFailed` 口径、异常表归档不释放槽位），不影响实现与验收。 |
| C3 | 契约 `maxConcurrentWorkflows: Int!` 对小数/非数字的校验层 | **保持 `Int!` 不改为 Float/String**：GraphQL SDL 在变量/字面量层先拒绝非整数（返回 GraphQL validation error，可读且零副作用）；整数越界（`0`/`-1`/`101` 等）进入 resolver/service 按契约逐字 `maxConcurrentWorkflows must be an integer between 1 and 100`；前端在提交前对非数字/小数做客户端校验。 | 契约已评审且类型是 GraphQL 原生整数约束；避免放宽 schema 破坏类型安全；单元测试直接调用 service 覆盖非整数逐字文案，API 集成测试对非整数断言「无写入 + 可读错误」而对整数越界断言逐字文案。 |
| C4 | 索引具体形态（slot 是否 partial、`workflowconcurrencystates` 索引名） | **统一采用**：`workflow_instance_controller_slot` `{controllerId:1, concurrencySlotHeld:1, deletedAt:1}`（不 partial）；`workflow_instance_controller_queue` `{queueControllerId:1, queueSeq:1}` partial `{queueSeq:{$type:'number'}}`；`workflow_instance_controller_claim_expiry` `{queueClaimExpiresAt:1}` partial `{queueClaimExpiresAt:{$type:'date'}}`；`workflow_concurrency_state_controller_unique` `{controllerId:1}` unique。模型与迁移 051 同名同键同 partial。 | 与提案 §4.1 允许的等价口径一致；slot 保留全量 `concurrencySlotHeld` 键支持统计时同时过滤 true/false，queue partial 精确命中等待队列查询；固定名字与既有迁移惯例（045/050）一致，便于 `listIndexes` 断言与重启幂等。 |
| C5 | 调度器/引擎循环依赖与启动顺序 | **拆分为 `concurrency-rules`（纯函数）+ `workflow-concurrency-scheduler`（控制器锁/队列/对账，不 static import engine）+ `workflow-concurrency-runtime`（注入激活适配器与系统工作区还原）+ `workflow-concurrency-query`（请求域只读装配）**；启动对账/补调度在 hooks 注册与 `runMigrations` 完成后、`app.listen` 前执行；`stop` 接口用于测试与优雅关闭。 | 避免 ESM 循环依赖与锁重入；保持 worker 单实例部署假设（与 `KeyedMutex` 同口径）；确保启动对账发生于对外服务前，符合提案 §5.3.3。 |
| C6 | 返工上下文与 `reworkCount` 写入点 | **入队（`QUEUED`）不增计数、不写 `reworkedAt`、不调 hook；出队激活或直接进入 `REWORK` 时同次保存写一次；`QUEUED(REWORK)` 二次打回只覆盖 `queueReworkReason/queueReworkFromNodeId`，保持原 `queueSeq/queueQueuedAt/queuedAt` 与排位，不新增队列项/不计数/不调 hook**；`restart` 不累计返工计数。 | 与提案 §4.1 / §5.2.1 / §5.3.3 及 PRD 功能点 3 一致；计划测试矩阵专职锁定时序。 |
| C7 | 前端并发设置区入口形态 | **新增独立「工作流并发」页签组件**（本地/云容器显示，默认仍「工作目录」页签以保持既有页面行为），仅挂载页签时按需查询单控制器 `controller(id)`，不修改 `GET_CONTROLLERS`/`HOME_OVERVIEW` 字段；轮询采用页签可见时轻量刷新（5s/仅可见）且遵循 `loading && !data` 不卸载输入。 | 满足提案 §5.4「按需单控制器查询、多页面复用列表不注入聚合」；降低共享轮询负载与回归面，同时保证设置/概览可见。 |
| C8 | API 测试中重启服务/真实时钟等待不可行部分 | **真实进程重启、系统工作区/引擎矩阵以单元/内存集成测试锁定**；API 集成重点覆盖可观察 HTTP/DB 行为（默认/校验/概览/排队/继承/释放/删除/换绑/热生效/离线/预约回收/HOL/派生/索引），启动对账用单测/内存 Mongo 测试；`WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS` 默认 10s 的周期回收用例使用 `waitFor` 有界等待（≤30s），不固定短 sleep。 | 与 `tests/api/AGENTS.md` 串行约束一致，避免重启共享服务造成其它用例污染；租约/对账时间通过直接过期夹具或测试 env 注入（仅测试进程）确定性验证。 |

## 9. 验收 checklist

- [ ] **契约与领域模型**：`contracts/agent-controller.graphql` / `contracts/workflow.graphql` 与运行时 schema 双写守卫通过；`QUEUED` 枚举/`queuedAt`/`queuePosition`/Controller 字段与 mutation 对齐；领域模型 7 篇已同步且实现期文字小修落地（C1）。
- [ ] **配置与校验**：`maxConcurrentWorkflows` 默认/存量归一 `2`，`1..100` 整数；非法值（0/负/101/非整数）拒绝且零副作用、错误文案可读；只读工作区先 `assertWorkspaceWritable` 返回 `global workspace is read-only`；保存后热生效（调大立即 FIFO 唤醒、调小温和缩容不中断），修改某控制器不影响其它控制器。
- [ ] **持久化模型与迁移**：`workflowinstances` 槽位/队列/预约租约字段与节点排队/返工上下文字段默认值/枚举/索引正确；`workflowconcurrencystates` 唯一索引与 `nextQueueSeq` 原子递增可用；迁移 051 幂等且已登记启动 runner，生产 `autoIndex=false` 下索引存在、无数据回填、重复执行不变。
- [ ] **槽位/排队核心**：仅受控 AI 节点占槽/排队，HUMAN/FLAG 不受限；实例级 1 槽，同实例 DAG 扇出共享；同工作流连续受控节点（含 FLAG 穿透）直接继承不重新排队/不被插队；整次转移/级联完成后无活跃受控节点才释放并唤醒队首；队列严格以 `queueSeq` FIFO、同实例多排队节点共享一项/排位。
- [ ] **入口与恢复语义**：`start`/`rework`/`resume`/`restart` 超限进入 `QUEUED` 并持久化 `queueIntent/queueTargetStatus`；`rework` 入队保留返工上下文、计数仅进入 `REWORK` 写一次、二次打回保留原位覆盖上下文不重复计数；`restart` 保存新 `agentConfig` 与固化目标态、出队关闭旧会话并拉起新会话；`resumeFailed` 不排队温和超额、不阻塞 MCP 回执、内部继承排空兄弟 `QUEUED` 并在启动/周期续排空；`QUEUED` 不创建会话/不触发停滞检测/中断重试，并拒绝人工完成/打回/立即失败/重启/编辑（服务端文案逐字）。
- [ ] **释放/异常/可靠性**：流转 HUMAN、全部 DONE、FAILED/RETRY_FAILED、打回 HUMAN、删除执行中/排队实例、接续换绑、归档（不改槽位队列）行为符合口径；中断重试期间保持槽位、用尽释放；占位/入队条件落库同步内存，转移失败条件回滚（保护已落库活跃/排队、不回收序号、槽位回滚 `wake`）；预约固定租约 120s（可配）、启动无条件回收、周期 10s（可配）仅回收过期且实例锁二次校验；控制器离线暂停/上线自动唤醒；队首启动失败 `FAILED(SESSION_START_FAILED)` 并继续下一项不阻塞；槽位/排位/队列不残留幽灵项。
- [ ] **ALS 与多租户**：调度器控制器级 DB 读写脱离请求 ALS（`runWithWorkspace(undefined)`），异步 `wake` 只捕获 `controllerId`；出队激活单实例按持久化 `resourceWorkspaceId`/`tenantId`/`userId` 还原系统工作区上下文（团队租户 `tenantId != userId` 不错配）；`Controller.workflowConcurrency` 按请求工作区可见性只读装配、批量 loader 无 N+1、扣减在途预约且 `slotsAvailable>=0`；`WorkflowNode.queuePosition` 批量派生且单节点 mutation（`restartNode` 等）返回可解析。
- [ ] **派生工作流边界**：会话内派生工作流独立计槽不共享父槽；派生产出立即返回不新增同步等待工具，满额/上限 1 时返回可选 `concurrencyNotice` 并更新管理工具描述提示不得同步等待；父子互等死锁场景测试通过。
- [ ] **前端展示与交互**：控制器配置页本地/云容器均有并发设置区（默认 2、校验/保存/错误反馈、概览、有序队列列表、空/错误/刷新态，按需单控制器查询不影响共享 `GET_CONTROLLERS`）；`status-matrix` 9 态 `QUEUED` 静态 info/虚线/浅色脊与 RUNNING 明确区分；节点树/画布/MiniMap/详情抽屉展示排队中、排位、进入时间且默认可见、无人工操作入口；工作流卡片/索引筛选 `QUEUED` 归执行中非异常非其他；PR Check Run `QUEUED` 投影 `queued/排队中`。
- [ ] **投影与文档**：`pr-check-run-sync` 显式映射 `QUEUED`；管理工具 notice/schema 更新；领域模型文字小修与实现一致；本计划与独立 API spec 已随分支提交；`AGENTS.md` 未追加功能细目。
- [ ] **测试与发布**：后端 `build` + 单测全绿（含迁移 051/test、调度器/runtime/引擎/实例/接续/Controller/resolver/loader/pr-check/admin-tools）；前端 `graphql:codegen`/`graphql:check`/`build`/`lint`/`test:unit`/`test:browser` 全绿；`tests/api` 新增 `API-WCQ1~22` + 既有回归串行通过；E2E 既有工作流黄金路径 + 1 条并发排队黄金路径串行通过；上线单步骤/回滚/监控/环境变量清单确认完毕，无新增未登记依赖/服务/端口。
- [ ] **上线检查**：迁移 051 启动日志正常（无索引冲突/重复键）；发布后试点控制器并发限制/排队/释放/自动唤醒验证通过；重启恢复验证通过；监控告警项配置/观察无异常；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动确认。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261223-controller-workflow-concurrency-queue.md]]
- 关联技术提案：[[../proposals/20261223-feat-controller-workflow-concurrency-queue.md]]
- 关联独立 API 集成测试 Spec：[[20261223-feat-controller-workflow-concurrency-queue-api-spec.md]]
- 关联 Implemented 计划参考：[[20261219-feat-workflow-config-edit-and-isolation-preference.md]]、[[20261222-feat-cloud-container-purpose-schema-alignment.md]]
- 契约：`contracts/agent-controller.graphql`、`contracts/workflow.graphql`、`contracts/observability.md`
- 领域模型：[[../../knowledges/domain/30-控制器/00-上下文概览.md]]、[[../../knowledges/domain/30-控制器/01-聚合与实体.md]]、[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/02-上下文地图.md]]、[[../../knowledges/domain/00-领域模型库-索引.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]、[[AGENTS.md]]
