---
description: 控制器工作流最大并发限制与 FIFO 排队调度技术提案（Issue #882）：Controller.maxConcurrentWorkflows 默认 2 热生效，WorkflowInstance 级并发槽位 + 同工作流优先继承，WorkflowNodeStatus.QUEUED、返工上下文持久化与持久化有序队列、占位/入队失败回滚、出队预约租约、resumeFailed 兄弟排队排空、ALS 脱离与系统工作区还原、多入口恢复与温和超额，完整覆盖 offline/restart/deadlock/HOL/索引迁移与前端投影
type: Permanent
---

# 控制器工作流最大并发限制与排队调度 - 技术提案

**功能名称**: 控制器工作流最大并发限制与排队调度
**关联 PRD**: [[../../product/draft/20261223-controller-workflow-concurrency-queue.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-23
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261223-controller-workflow-concurrency-queue`
**领域模型影响**: 更新 `docs/knowledges/domain/30-控制器/00-上下文概览.md`、`docs/knowledges/domain/30-控制器/01-聚合与实体.md`、`docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

当前工作流实例只在实例/人工操作维度受控制器可用性与资源进程域约束，没有**控制器维度的同时执行工作流数量上限**：

- 同一控制器（`local` / `cloud`）下多个工作流可同时激活 AI 节点，拉起 ACP 会话、子进程与 Docker/Compose 服务，导致宿主资源争抢与模型网关限流，并放大中断自动重试风暴。
- 节点状态机只有 `INITIALIZING → READY → RUNNING/REWORK` 等状态，超额受控节点无合法持久状态与有序排队机制；若在节点粒度粗放限流，会打断连续 AI 节点（`AI1 → AI2`）并延长 Worktree/进程域占用周期。
- 控制器模型无并发上限配置项，前端也无排队状态与控制器并发概览。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 控制器最大并发配置与热生效 | `Controller.maxConcurrentWorkflows` 默认/存量归一为 `2`，整数范围 `1..100`；`setControllerMaxConcurrentWorkflows` 校验保存；调大立即按 FIFO 唤醒，调小温和缩容不中断在途节点 |
| G2 | 工作流实例级并发槽位与受控节点门控 | 每个控制器独立统计；仅受控节点（当前即 AI）受控，HUMAN/FLAG 不占槽；实例存在任一 `RUNNING`/`REWORK` AI 节点即占用 1 槽；同实例 DAG 扇出共享 1 槽 |
| G3 | 同工作流优先继承与整次转移后释放 | 持槽实例在 `complete`/`completeRework` 级联（含穿透 FLAG）中直接把槽位继承给下游受控节点；仅整次转移后无活跃受控节点才释放并唤醒队列 |
| G4 | `QUEUED` 状态与持久化 FIFO 有序队列 | `WorkflowNodeStatus.QUEUED` 加入契约与状态机；入队序号/时间、恢复意图与目标态持久化 MongoDB；`agent-api` 重启不丢队列，启动补调度；控制器离线暂停出队，上线自动唤醒 |
| G5 | 全入口、释放路径与可靠性 | `start`/`rework`/`resume`/`restart` 均支持排队与恢复；`rework` 返工上下文持久化且计数时机明确；`resumeFailed` 温和超额且兄弟排队闭环；覆盖删除、接续换绑、中断重试、队首启动失败（HOL）、占位/入队失败回滚、预约租约对账、ALS 脱离与系统工作区还原；按 `controllerId` 串行化且无锁死锁 |
| G6 | 派生子工作流边界明确 | 派生工作流独立计槽；无阻塞式同步等待接口，派生入口立即返回并在可能排队时提示，规避父持槽等子、子排队等父死锁 |
| G7 | 契约、前端与领域模型同步 | `contracts/agent-controller.graphql` / `contracts/workflow.graphql` 增量落地；控制器配置页、状态矩阵、工作流详情/索引筛选、PR Check Run 投影一致；`docs/knowledges/domain/**` 同 PR 更新 |

### 1.3 范围

**在范围**

- `Controller` 聚合新增 `maxConcurrentWorkflows` 配置、读取归一、设置 mutation 与只读并发概览。
- `WorkflowNodeStatus` 新增 `QUEUED`，节点/实例持久化排队元数据与恢复意图，GraphQL 透出 `queuedAt` / 派生 `queuePosition`。
- `agent-api` 内新增工作流并发调度能力：控制器维度串行化槽位判定、入队、出队、释放唤醒、启动补调度、周期对账、离线暂停/上线唤醒。
- 工作流引擎与现有入口集成：受控节点门控、同实例优先继承、完整级联后释放、`resumeFailed` 温和超额、删除、接续换绑、中断自动重试、队首异常隔离。
- 会话内派生子工作流独立计槽与同步等待约束/提示（MCP 工具描述与返回提示）。
- `agent-web` 控制器设置页配置与概览、统一状态矩阵、工作流索引筛选、节点树/画布/详情抽屉展示及操作边界。
- `pr-check-run-sync`、管理工具等下游状态投影兼容 `QUEUED`。
- 领域模型 `docs/knowledges/domain/**` 同步。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 人工调整队列顺序、插队/优先级队列、抢占/驱逐正在执行的工作流。
- 按节点粒度限流、HUMAN/FLAG 节点排队、跨控制器共享队列或全局并发上限。
- 改动资源进程域（`ResourceScope`）状态机/协议、控制器 Socket.IO 命令协议、会话 ACP 协议与模型网关限流。
- 改变 `ConfiguredWorkflow.preferredIsolationMode`、`isolationMode` 解析与 `SESSION`/`AUTOMATION` 既有隔离口径。
- 派生工作流共享父工作流槽位（一期明确采用独立计槽方案）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        UI1["ControllerConfigPage<br/>控制器并发设置 + 概览"]
        UI2["WorkflowInstancePage / 节点树 / DAG 画布 / 节点详情抽屉"]
        UI3["Workflow 索引筛选 / 工作流卡片"]
        LIB1["status-matrix / status-tokens<br/>QUEUED 视觉与文案"]
        UI1 --> LIB1
        UI2 --> LIB1
        UI3 --> LIB1
    end

    subgraph CAPI["controller-api"]
        REG["register / heartbeat / disconnect<br/>写 controllers.status"]
    end

    subgraph API["agent-api"]
        GQL["GraphQL schemas / resolvers<br/>controller.graphql · workflow.graphql"]
        CS["ControllerService<br/>配置校验 + 概览装配"]
        ENG["WorkflowEngine<br/>状态机 QUEUED / 门控 / 释放评估"]
        SCH["WorkflowConcurrencyScheduler<br/>控制器锁 · FIFO · 持久化预约 · 对账"]
        ORC["WorkflowOrchestrator<br/>会话 hooks（仅实际执行触发）"]
        INST["WorkflowInstanceService<br/>实例化 / 完成 / 拒绝 / 失败 / 重启 / 删除"]
        CONT["continueWorkflowInstance<br/>接续换绑调度清理与重挂"]
        PR["pr-check-run-sync<br/>节点状态投影"]
        ADM["agent-workflow-admin-tools<br/>派生实例化提示"]
        GQL --> CS
        GQL --> INST
        GQL --> ORC
        INST --> ENG
        ORC --> ENG
        ENG --> SCH
        ORC --> SCH
        CONT --> SCH
        SCH --> ENG
        SCH --> ORC
        ADM --> INST
        PR --> ENG
    end

    subgraph Data["MongoDB"]
        CTRL[("controllers<br/>+ maxConcurrentWorkflows")]
        WI[("workflowinstances<br/>+ 槽位/队列字段<br/>+ nodes QUEUED 元数据")]
        WCS[("workflowconcurrencystates<br/>controllerId · nextQueueSeq")]
    end

    UI1 -->|"Controller.maxConcurrentWorkflows / workflowConcurrency<br/>setControllerMaxConcurrentWorkflows"| GQL
    UI2 -->|"workflowInstance.nodes.status / queuedAt / queuePosition"| GQL
    UI3 -->|"workflowInstances(nodes status)"| GQL
    REG --> CTRL
    CS --> CTRL
    INST --> WI
    ENG --> WI
    SCH --> WI
    SCH --> WCS
    SCH --> CTRL
    CONT --> WI
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/agent-controller.graphql`、`contracts/workflow.graphql`） | 追加式字段/枚举/mutation；非空字段读侧归一；错误文案进入契约注释与领域模型 |
| 后端 | Node.js + TypeScript + Express + GraphQL-Yoga + Mongoose | 并发调度与状态机位于 `agent-api`（工作流聚合唯一写方）；控制器设置由 `agent-api` 写入 |
| 数据 | MongoDB（`controllers`、`workflowinstances`、新增 `workflowconcurrencystates`） | 槽位/队列状态持久化，不依赖纯内存队列；新增查询专用索引 |
| 协调 | 既有 `KeyedMutex`（进程内按 key 串行，与工作流 `transitionMutex` / 中断调度器同部署假设） + MongoDB 条件更新/原子 `$inc` | 控制器级调度锁只做进程内协调；持久化字段与 CAS 作为跨重启/竞态的最终事实边界 |
| 缓存 / 通道 | 不新增 Redis key/频道/内部 REST | 不引入新的跨服务依赖；控制器在线状态直接读取 `controllers.status`，周期对账补偿事件缺失 |
| 前端 | React + TypeScript + Apollo Client + Tailwind 语义 Token | 复用 `status-matrix.ts` 单一视觉来源、现有表单校验与轮询/刷新模式 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层 | `Controller.maxConcurrentWorkflows`、设置 mutation、`Controller.workflowConcurrency` 概览；`WorkflowNodeStatus.QUEUED`、`WorkflowNode.queuedAt/queuePosition` | 追加式变更；存量缺省读侧归一；`queuePosition` 派生不落库 |
| `ControllerService` + controller GraphQL | 并发上限校验（整数 `1..100`）、保存、读侧默认 `2`、概览按需装配 | 归属校验 `actorFilter`；校验先于写库；传入非法值零副作用；列表按需批量避免 N+1 |
| `WorkflowEngine` | 状态机新增 `QUEUED`；受控节点进入执行态前经并发门控；整次转移/级联后统一评估槽位释放；`resumeFailed` 温和超额；`QUEUED` 操作边界 | 现有 `transition`/`transitionSequence`/`withInstanceLock` 唯一入口不变；恢复意图与目标态持久化；不把 `QUEUED` 纳入会话 hook |
| `WorkflowConcurrencyScheduler` | 按 `controllerId` 串行化槽位判定、获取占位、入队/出队预约、FIFO 唤醒、设置热生效触发、启动补调度、周期对账、离线暂停、HOL 容错 | 控制器锁与实例锁严格分层不嵌套交错；持久化 `queueSeq`/claim；遗忘/异常状态自愈；受控并发与温和超额 |
| `WorkflowOrchestrator` | 只在节点实际进入 `RUNNING`/`REWORK` 时触发会话拉起、返工/复工、重启；`QUEUED` 不创建会话、不排期停滞检测/自动重试 | 复用既有 `onNodeStart`/`onNodeRework`/`onNodeResume`/`onNodeRestart`；出队恢复按意图调用对应 hook |
| `WorkflowInstanceService` / `continueWorkflowInstance` | 删除实例/删除排队实例的队列与槽位清理；接续换绑旧控制器释放与新控制器重挂；失败操作后置唤醒 | 在实例锁内完成字段清理，锁外触发控制器调度；删除排队实例不改写无关节点 |
| `pr-check-run-sync` / 管理工具 / 状态查询 | `QUEUED` 投影为检查项 `queued`；`resumeFailedNode` 工具链保持；派生实例化独立计槽并按条件返回排队提示 | 不把 `QUEUED` 误投影失败；节点状态集合全量补齐；不新增同步等待工具 |
| `agent-web` | 控制器配置页并发设置/概览；状态矩阵 `QUEUED`；节点树/画布/抽屉/卡片/索引筛选；排队排位展示与操作屏蔽 | `status-matrix.ts` 唯一映射；表单按整数范围校验；`instanceFilterBucket` 将 `QUEUED` 归入进行中；由 GraphQL 派生字段驱动排位展示 |
| 领域模型文档 | 同步 Controller 新字段、Workflow 聚合/节点状态机/队列字段/不变量/口径陷阱与上下文关系 | 与本提案同一分支、同一 PR |

## 3. API 契约设计

### 3.1 `contracts/agent-controller.graphql` 增量

```graphql
type ControllerWorkflowConcurrency {
  # 当前生效上限（与 Controller.maxConcurrentWorkflows 一致）
  maxConcurrentWorkflows: Int!
  # 当前占用并发槽位的工作流实例数（含调小上限/温和超额后的已持槽实例）
  activeWorkflowCount: Int!
  # 正在 FIFO 排队等待槽位的未删除工作流实例数（不含已预约出队项；
  # 排除 concurrencySlotHeld=true 的内部继承排空临时项）
  queuedWorkflowCount: Int!
  # 剩余可立即分配槽位数：max(0, maxConcurrentWorkflows - activeWorkflowCount - 出队预约占用)。
  # 注意：在途出队预约（queueClaimedAt != null 且 concurrencySlotHeld=false）暂不计入
  # activeWorkflowCount / queuedWorkflowCount，但会扣减 slotsAvailable；
  # 因此 activeWorkflowCount + slotsAvailable 不必恒等于 maxConcurrentWorkflows。
  slotsAvailable: Int!
  # 有序等待队列（按 queueSeq 升序；position 从 1 开始）；不含已预约出队项与内部继承排空临时项
  queue: [ControllerWorkflowQueueEntry!]!
}

type ControllerWorkflowQueueEntry {
  workflowInstanceId: ID!
  workflowInstanceName: String!
  # 实例进入当前控制器队列的时间（ISO 字符串）
  queuedAt: String!
  # 队列内当前排位（1-based）
  position: Int!
}

extend type Controller {
  # 单个控制器最大同时执行工作流数；默认 2，存量缺失/非法读侧归一为 2
  maxConcurrentWorkflows: Int!
  # 只读派生并发概览（按需解析，不落库）
  workflowConcurrency: ControllerWorkflowConcurrency!
}

extend type Mutation {
  # 校验：maxConcurrentWorkflows 必须为 1~100 的整数；非法拒绝且零副作用。
  # 只读工作区（global 工作区 + developer 角色）拒绝：global workspace is read-only。
  # 保存后热生效：调大立即触发该控制器 FIFO 出队至新上限；调小不中断已持槽工作流。
  setControllerMaxConcurrentWorkflows(
    controllerId: ID!
    maxConcurrentWorkflows: Int!
  ): Controller!
}
```

### 3.2 `contracts/workflow.graphql` 增量

```graphql
enum WorkflowNodeStatus {
  INITIALIZING
  READY
  # 排队中：受控执行节点等待控制器并发槽位；不创建会话，不支持人工完成/打回/立即失败/重启/编辑
  QUEUED
  RUNNING
  DONE
  REJECT
  REWORK
  FAILED
  RETRY_FAILED
}

type WorkflowNode {
  # ...既有字段不变
  # 进入 QUEUED 的时间（ISO 字符串）；非排队态为 null；出队后清空
  queuedAt: String
  # 派生只读字段：该节点所属实例在控制器 FIFO 队列中的当前排位（1-based）；
  # 仅 node.status=QUEUED 且有有效队列项时有值，否则为 null；不落库。
  # 同一实例的多个 QUEUED 节点共享同一排位。
  queuePosition: Int
}
```

> `WorkflowInstance` 既有 `currentNodeNames` 仍只包含 `RUNNING` 节点名（不把 `QUEUED` 混入执行中名称集合）；`lastNodeStatus` 可呈现 `QUEUED` 供卡片摘要展示，前端实例筛选显式兼容 `QUEUED`。

### 3.3 语义、错误与鉴权

#### 3.3.1 变更语义

| 接口 | 语义 |
|---|---|
| `Controller.maxConcurrentWorkflows` | 读取时 `null`/缺失/非法历史值归一为 `2`；新建控制器默认 `2`；写入仅通过设置 mutation |
| `Controller.workflowConcurrency` | 只读派生：`activeWorkflowCount` 统计 `concurrencySlotHeld=true` 且未软删实例；`queuedWorkflowCount` 统计有效等待队列项（`queueSeq != null && queueClaimedAt=null && concurrencySlotHeld=false`）且未软删实例；在途出队预约（`queueClaimedAt != null && concurrencySlotHeld=false`）不计入活跃数/排队数但扣减 `slotsAvailable`，调用方不得假设 `activeWorkflowCount + slotsAvailable == maxConcurrentWorkflows`；`queue` 按 `queueSeq` 升序并排除已预约项与 `concurrencySlotHeld=true` 的内部继承排空临时项；`slotsAvailable` 扣减已持槽与在途出队预约后钳制 `>=0` |
| `setControllerMaxConcurrentWorkflows` | 先执行 `assertWorkspaceWritable` 拦截只读工作区（`global workspace is read-only`，零副作用）；再按请求工作区/归属校验控制器；校验整数范围；保存 `controllers.maxConcurrentWorkflows`；保存后触发该控制器调度唤醒（异步/提交后触发均可，不阻塞设置页响应）；返回最新 `Controller`；调大/调小按当前活跃数温和处理，不主动中断任何节点会话 |
| `WorkflowNodeStatus.QUEUED` | 受控节点（当前即 AI 节点）无法立即获得槽位时的合法持久状态；与 `INITIALIZING`/`READY` 语义分离 |
| `WorkflowNode.queuedAt` | 节点本次进入 `QUEUED` 的时间；出队、失败、删除等离开排队态后清空；`QUEUED` 节点必有值 |
| `WorkflowNode.queuePosition` | 解析期按控制器统计排在当前实例之前的有效等待实例数 + 1；请求内按控制器批量计算避免逐节点 N+1；实例出队/删除后剩余排位前移；`QUEUED` 以外节点返回 `null`。返回单个 `WorkflowNode!` 的 mutation（如 `restartNode`）经实例上下文/loader 透传队列上下文，保证排位可解析且不产生额外 N+1 |
| `updateWorkflowNode` | 仅允许 `INITIALIZING`/`READY` 且 `startedAt=null`；`QUEUED` 拒绝并返回明确错误 |
| `completeHumanNode` / `rejectNode` / `restartNode` / `failNode` | 对 `QUEUED` 节点由状态机/操作门拒绝（`restart` 源状态集合不含 `QUEUED`，`fail` 仅 `RUNNING/REWORK`，人工完成/打回仅适用人类节点或运行态）；错误文案沿用引擎状态机可读文案 |
| `deleteWorkflowInstance` | 对 `QUEUED` 与持有槽位的实例均可执行；清理队列/槽位并触发唤醒；不因排队状态拒绝删除 |
| `continueWorkflowInstance` | `QUEUED` 节点保持排队意图迁移到目标控制器重新调度；原控制器槽位/队列位释放；`RUNNING/REWORK` 节点按既有口径收敛 `FAILED(CONTROLLER_UNAVAILABLE)` |

#### 3.3.2 错误文案与校验

| 场景 | 契约错误（逐字） |
|---|---|
| 并发上限非整数/越界/小于 1 | `maxConcurrentWorkflows must be an integer between 1 and 100` |
| 目标控制器不存在/不可见 | `Controller not found` |
| 未认证写操作 | `Not authenticated`（沿用既有） |
| 只读工作区（global 工作区 + developer 角色）执行设置写入 | `global workspace is read-only`（`assertWorkspaceWritable` 先于写库拒绝，零副作用） |
| 编辑 `QUEUED` 节点 | `节点「<name>」排队中，不可修改（仅从未开始过的节点可编辑）` |
| 对 `QUEUED` 节点执行状态机不允许的事件 | 既有引擎文案：`节点「<name>」当前状态为 QUEUED，不允许执行「<label>」（<event>）` |
| 控制器不存在/离线导致调度不执行 | 不是 API 错误：调度静默暂停，待控制器上线/恢复后补调度 |

#### 3.3.3 鉴权与多租户边界

- 设置 mutation 在请求 `WorkspaceContext` 下先执行 `assertWorkspaceWritable`（只读工作区 `global workspace is read-only` 拒绝且零副作用），再沿用 `Controller` 既有归属查询：`actorFilter(userId)` + tenant/workspace 插件；不可见/不存在统一 `Controller not found`，不泄露存在性；不新增权限点。
- `Controller.workflowConcurrency` 读取在执行请求的 ALS 工作区上下文下解析：控制器经 `actorFilter(userId)` + 工作区可见性门禁，统计与 `queue` 项沿用工作流列表同样的 workspace-scope/tenant-scope 可见性口径（当前工作区上下文可见的未软删实例），不暴露跨工作区/跨租户实例；控制器列表场景按需选择并用请求级 loader 批量装载，不把概览字段注入全局共享的控制器列表查询。调度器内部容量统计在脱离请求 ALS 的系统上下文按控制器全量未软删实例计算；两者差异仅来自调用方无权/跨工作区不可见数据，概览不泄露该部分数量。
- 排队中节点的写操作沿用既有工作流操作鉴权与状态门；禁止人工操作不依赖前端隐藏，服务端/状态机同样拒绝。
- **调度器 ALS 脱离（系统后台边界）**：`WorkflowInstance` / `Controller` 均挂载 `applyTenantScope` + `applyWorkspaceScope`，调度器不得在调用方请求 ALS 下执行控制器级跨实例查询或写入，否则会被插件静默注入调用方 `resourceWorkspaceId`、漏计历史/其他上下文的未软删实例，或在写其他实例时触发 `workspace not found` / `read-only`。所有控制器级调度 DB 读写（容量统计、队列队首/排位、`nextQueueSeq`、预约/释放与回滚）统一在脱离请求上下文（`runWithWorkspace(undefined)` 或等价系统运行封装）下按显式 `controllerId`/`queueControllerId`/`deletedAt=null` 执行；`wake(controllerId)` 的异步/定时回调只捕获 `controllerId`，不得继承调用方请求 ALS，进入调度临界区后同样先脱离请求上下文。
- **出队激活单实例的系统工作区还原**：脱离请求上下文后，调度器对非当前请求实例执行状态转移、回查节点配置、创建/恢复会话前，必须按目标实例持久化的归属（`resourceWorkspaceId`、`tenantId`、`userId`）还原系统工作区上下文（与既有 `pr-event-handler.ts` 的 `systemWorkspaceContext`/`runWithWorkspace` 口径一致），尤其保证团队租户 `tenantId != userId` 时不会因默认注入 `tenantId = userId` 而错配；还原后的后续引擎 hook/保存均在该实例系统上下文内完成，不绕过实例归属与工作区隔离校验。
- 不改动 `WorkflowInstance` 既有归属/可见性/团队共享工作区规则；实例换绑后调度跟随新控制器归属。

#### 3.3.4 兼容性

- 两个 GraphQL 契约均为追加式变更：新增枚举值 `QUEUED`、可空字段 `queuedAt`/`queuePosition`、非空字段 `maxConcurrentWorkflows`（读侧归一）、新类型与 mutation。
- 旧客户端不读取新字段仍可正常工作；旧实例缺新字段按默认 `false`/`null` 处理；旧控制器缺配置按默认 `2` 生效。
- 不新增 Redis 事件/频道、内部 REST 端点、MCP 工具名称；既有工具入参与返回保持兼容（派生实例化仅追加可选提示字段）。

## 4. 数据模型

### 4.1 MongoDB 数据库设计

#### 集合：`controllers`（Controller）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `maxConcurrentWorkflows` | Number | 默认 `2` | 单个控制器最大同时执行工作流数；整数 `1..100`，Mongoose/服务层双重校验；存量缺失或历史非法值读取侧归一为 `2` |

- 既有索引不变；由 `agent-api` 设置 mutation 写入；`controller-api` 的 register/heartbeat/disconnect 更新不触碰该字段。

#### 集合：`workflowinstances`（WorkflowInstance 增量字段）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `concurrencySlotHeld` | Boolean | 默认 `false` | 实例当前是否占用控制器 1 个并发槽位；存在至少 1 个 `RUNNING`/`REWORK` 受控节点（或排队出队预约激活中）时为 `true`；同实例多并行 AI 共享 |
| `concurrencySlotAcquiredAt` | Date | 默认 `null` | 最近一次获得槽位时间，释放时清空 |
| `queueControllerId` | ObjectId → Controller | 默认 `null` | 当前排队所属控制器（正常等于 `controllerId`；换绑迁移期间用于精确清理旧控制器队列项） |
| `queueSeq` | Number | 默认 `null` | 控制器内单调递增入队序号；`null` 表示无等待队列项；FIFO 比较键 |
| `queueQueuedAt` | Date | 默认 `null` | 实例进入当前控制器队列时间（同实例多个节点排队保留最早入队时间） |
| `queueClaimedAt` | Date | 默认 `null` | 调度器已预约该队首出队（在途激活）的开始时间；非空计入并发容量防止重复出队/超发，激活完成、失败或租约过期回收后清空。仅用于展示/审计与租约起点，过期判定以 `queueClaimExpiresAt` 为准 |
| `queueClaimExpiresAt` | Date | 默认 `null` | 本次出队预约的固定租约到期时间（`queueClaimedAt + WORKFLOW_DEQUEUE_CLAIM_LEASE_MS`，默认租约 120s）；周期对账仅回收 `queueClaimExpiresAt <= now` 的僵死预约；与 `queueClaimedAt` 同生命周期 |
| `queueClaimToken` | String | 默认 `null` | 本次出队预约幂等令牌（随机 token，幂等校验，防并发/重复调度误处理）；与 `queueClaimedAt`/`queueClaimExpiresAt` 同生命周期 |

- 既有字段与索引不变；新增索引：
  - `workflow_instance_controller_slot`：`{ controllerId: 1, concurrencySlotHeld: 1, deletedAt: 1 }`（或 partial `concurrencySlotHeld: true`），用于活跃槽位计数与自愈核对。
  - `workflow_instance_controller_queue`：`{ queueControllerId: 1, queueSeq: 1 }` partialFilterExpression `{ queueSeq: { $type: 'number' } }`（或等价非空过滤），与 FIFO 队首/排位/计数查询条件（按 `queueControllerId` 过滤、按 `queueSeq` 升序）一致。
  - `workflow_instance_controller_claim_expiry`（可选/推荐）：`{ queueClaimExpiresAt: 1 }` partialFilterExpression `{ queueClaimExpiresAt: { $type: 'date' } }`，供周期对账有界扫描过期预约。
- 迁移：存量文档缺省按 `false`/`null` 解释，无需强制数据字段回填；但生产环境 `autoIndex=false`，新增索引（slot/queue/claim_expiry）与 `workflowconcurrencystates.controllerId` 唯一索引必须通过迁移脚本创建，字段零回填不等于索引免迁移；索引迁移为幂等创建并随发布执行。

#### 集合：`workflowinstances.nodes`（WorkflowNode 子文档增量）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `status` | String | 既有枚举 + `QUEUED` | 受控节点排队状态 |
| `queuedAt` | Date | 默认 `null` | 本次进入 `QUEUED` 时间；出队/失败/实例删除清理路径置空 |
| `queueIntent` | String | 默认 `null` | 入队对应的恢复意图：`START` / `REWORK` / `RESUME` / `RESTART`；`resumeFailed` 不入队 |
| `queueTargetStatus` | String | 默认 `null` | 出队后应恢复的目标态：`RUNNING` / `REWORK`；`restart` 按是否存在 REJECT 下游（含穿透 FLAG）计算后固化，避免出队时环境变化导致语义漂移 |
| `queueReworkReason` | String | 默认 `null` | 仅 `queueIntent=REWORK` 使用：本次返工原因（来自打回 payload.reason，允许空串但字段非 null），用于出队/重启后仍能组装返工提示词与返工说明，跨重启不丢失 |
| `queueReworkFromNodeId` | String | 默认 `null` | 仅 `queueIntent=REWORK` 使用：发起打回/触发返工的来源节点 id（payload.fromNodeId，可空），与 `queueReworkReason` 一起作为返工上下文持久化 |

- **返工上下文与计数口径**：
  - `rework` 入队时（受控 AI 节点因无槽/存在队列进入 `QUEUED`）持久化 `queueReworkReason` 与 `queueReworkFromNodeId`，**不在入队时**递增 `reworkCount` 或写 `reworkedAt`；出队激活进入 `REWORK` 时（或直接进入 `REWORK` 时）按 `queueIntent=REWORK` 读取持久化上下文，组装 `onNodeRework` payload（`reason`/`fromNodeId`），同次保存把 `reworkCount = (reworkCount ?? 0) + 1`、`reworkedAt = now` 各写一次；随后清空 `queueReworkReason`/`queueReworkFromNodeId`（与 `queuedAt`/`queueIntent`/`queueTargetStatus` 一同清理）。出队拉起失败转 `FAILED`、删除、接续换绑迁移清理旧队列项时同样清空返工上下文与队列字段；续绑后重新入队的新排队轮次需要重新捕获/生成上下文（若仍是返工排队则保留已持久化意图与上下文并在目标控制器重新入队，不重复计数）。
  - **二次打回口径**：节点已处于 `QUEUED` 且 `queueIntent=REWORK` 时，被另一并行下游再次打回不新增队列项，保持原 `queueSeq`/`queueQueuedAt`/`queuedAt` 与排位不变；以**最新一次**打回的 `reason`/`fromNodeId` 覆盖更新 `queueReworkReason`/`queueReworkFromNodeId`，不递增 `reworkCount`、不写 `reworkedAt`、不触发会话 hook；后续出队按最新上下文进入 `REWORK` 并只计一次返工。`queueIntent` 非 `REWORK` 的 `QUEUED` 节点不作为 `rework` 目标（沿用既有状态机限制）。
  - `restart` 进入 `REWORK` 目标态不改变既有 `reworkCount`/`reworkedAt` 语义（不因重启额外累计返工计数），仅持久化 `agentConfig` 与 `queueTargetStatus`。
- `restart` 入队时同步把入参新 `agentConfig` 写入节点快照，保留旧 `sessionId` 不关闭，出队执行重启 hook 时再关闭旧会话并拉起新会话；`resumeFailed` 不写上述队列字段（其兄弟节点排空设计见 §4.2/§5.3.4）。
- `state` 新增枚举与展示字段对既有节点/实例零改写；`prompts` 等既有快照字段不变。

#### 集合：`workflowconcurrencystates`（WorkflowConcurrencyState，新增）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `controllerId` | ObjectId → Controller | 必填 | 归属控制器；唯一索引 `{controllerId:1}` unique |
| `nextQueueSeq` | Number | 默认 `0` | 该控制器单调递增队列序号游标；入队时原子 `$inc` 分配，保证跨重启不回退、不重复 |
| `createdAt` / `updatedAt` | Date | timestamps | 审计 |

- 写方唯一：`agent-api` 的 `WorkflowConcurrencyScheduler`；不是队列主体（队列项持久化于 `workflowinstances`），仅承担控制器级单调序号分配与调度元数据。
- 索引：`{ controllerId: 1 }` unique（生产 `autoIndex=false`，须由迁移脚本幂等创建，见 §4.1 迁移说明）。

### 4.2 数据一致性与状态不变量

- **槽位不变量**：非删除实例 `concurrencySlotHeld=true` 当且仅当该实例存在至少 1 个 `RUNNING`/`REWORK` 受控节点，或处于 `resumeFailed` 温和超额持槽/出队激活的合法短暂窗口（窗口结束由对账自愈）；N 个并行 AI 节点共享 1 个槽。
- **排队不变量**：实例存在至少 1 个 `QUEUED` 节点 ⇒ 该实例有队列项（`queueSeq != null && queueControllerId != null`）或被出队预约（`queueClaimedAt != null`）；`queueSeq` 在同一控制器内唯一且单调递增；同一实例多个 `QUEUED` 节点共用一项。唯一例外/过渡态：`resumeFailed` 使实例获得槽位且同实例仍有兄弟 `QUEUED` 节点待继承排空时，保留原队列项作为**内部继承排空标记**（此时 `concurrencySlotHeld=true`），直到所有兄弟 `QUEUED` 节点离开 `QUEUED` 才清队列项；该过渡态不计入等待队列计数/排位，调度器队首选择排除 `concurrencySlotHeld=true` 项，启动/周期对账补偿未完成的排空。
- **容量不变量**：控制器可用容量判定 = `maxConcurrentWorkflows > activeSlotCount + claimCount`，其中 `activeSlotCount` 统计未软删且 `concurrencySlotHeld=true` 的实例，`claimCount` 统计未软删、未持槽且 `queueClaimedAt != null` 的实例（含已过租约但尚未完成回收的预约，避免回收前瞬窗超发；`queueClaimExpiresAt` 仅决定周期对账是否可回收）；该判定与占位写库在控制器锁临界区内完成；`slotsAvailable` 按同一口径钳制 `>=0`。
- **释放后置**：整次转移（含 FLAG 穿透与下游级联/复工/返工）完成后，若实例无 `RUNNING`/`REWORK` 受控节点才把 `concurrencySlotHeld` 置 `false` 并在锁外触发队列唤醒。
- **预约租约**：`queueClaimedAt` + `queueClaimExpiresAt`（默认租约 120s）构成出队预约租约；启动对账在新进程内无在途激活，可无条件回收所有残留预约；周期对账只回收 `queueClaimExpiresAt <= now` 的僵死预约，并在获得实例锁后二次校验，避免与正常慢启动激活竞态。
- **转移失败回滚**：控制器锁内获得的槽位占位或队列项在本次转移（hooks + `instance.save()`）失败时必须条件回滚（详见 §5.3.3），回滚后槽位释放需触发 `wake(controllerId)`。

### 4.3 缓存设计

- 不新增 Redis key、频道、Stream 或内部 REST；队列顺序与槽位状态唯一事实源为 MongoDB，禁止纯内存队列作为权威。
- 控制器配置与在线状态在调度判定时按需读取 `controllers`（单文档查询），不缓存解析结果；设置修改立即生效。
- 进程内仅在调度器内部使用 `KeyedMutex` 与合并唤醒标记做并发协调；重启后状态全部从 MongoDB 恢复。
- 既有 `workflowInstance` 查询缓存/列表投影口径不变；`workflowConcurrency` 与 `queuePosition` 为按需派生，不落库、不进入持久缓存。

## 5. 技术实现方案（设计层面）

### 5.1 节点状态机扩展

```mermaid
stateDiagram-v2
    [*] --> INITIALIZING
    INITIALIZING --> READY: start（上游未全 DONE）
    INITIALIZING --> RUNNING: start + 上游全 DONE（AI，可获槽/继承）
    INITIALIZING --> QUEUED: start + 上游全 DONE（AI，无槽/有队列）
    INITIALIZING --> DONE: start + 上游全 DONE（FLAG）
    READY --> RUNNING: 上游全 DONE 激活（AI，可获槽/继承）
    READY --> QUEUED: 上游全 DONE 激活（AI，无槽/有队列）
    READY --> DONE: FLAG 透传（不受并发限制）
    QUEUED --> RUNNING: 出队恢复（START / RESUME / RESTART 目标 RUNNING）
    QUEUED --> REWORK: 出队恢复（REWORK / RESTART 目标 REWORK）
    RUNNING --> DONE: complete
    RUNNING --> REJECT: reject（下游打回）
    RUNNING --> REWORK: rework
    RUNNING --> FAILED: fail
    READY --> REWORK: rework（可获槽/继承）
    READY --> QUEUED: rework（无槽/有队列，意图 REWORK）
    DONE --> REWORK: rework（可获槽/继承）
    DONE --> QUEUED: rework（无槽/有队列，意图 REWORK）
    REWORK --> DONE: completeRework
    REJECT --> RUNNING: resume（可获槽/继承）
    REJECT --> QUEUED: resume（无槽/有队列，意图 RESUME）
    REWORK --> REJECT: reject（返工中继续打回上游）
    REWORK --> FAILED: fail
    FAILED --> RUNNING: resumeFailed（温和超额，不排队）/ restart（可获槽）
    FAILED --> REWORK: resumeFailed（存在 REJECT 下游，温和超额）/ restart（返工周期目标）
    FAILED --> QUEUED: restart（无槽/有队列，意图 RESTART）
    RETRY_FAILED --> RUNNING: resumeFailed（温和超额，不排队）/ restart（可获槽/继承）
    RETRY_FAILED --> REWORK: restart（可获槽/继承，返工周期）
    RETRY_FAILED --> QUEUED: restart（无槽/有队列，意图 RESTART）
    QUEUED --> FAILED: 出队拉起会话异常（SESSION_START_FAILED）
    RUNNING --> RETRY_FAILED: retryExhausted
    REWORK --> RETRY_FAILED: retryExhausted
    QUEUED --> [*]: 实例删除/接续换绑清理
```

关键口径：

- `QUEUED` 不调用任何会话 hook；出队激活才按 `queueIntent` 映射调用 `onNodeStart` / `onNodeRework` / `onNodeResume` / `onNodeRestart`。`queueIntent=START` 的原始 `start` 仍先经过 `READY` 语义，再在同一转移结果中落到 `QUEUED`/`RUNNING`；`FLAG` 永远自动透传 `DONE`。
- `rework` 排队时 `queueReworkReason`/`queueReworkFromNodeId` 持久化上下文；`reworkCount` 与 `reworkedAt` 仅在真正进入 `REWORK`（直接或出队激活）时各写一次；已 `QUEUED(REWORK)` 再次被打回仅覆盖最新上下文、保留排队位、不重复计数（详见 §4.1）。
- 受控节点判定集中为统一谓词（`isControlledNode(node)`，当前 `type === 'AI'`），供排队门控、活跃占用统计、释放评估与前端/投影共用，避免各处散落状态列表。
- `QUEUED` 节点不参与会话空闲停滞检测、中断自动重试排期与 `onNodeDone`；人工操作门与节点编辑门显式排除 `QUEUED`。

### 5.2 槽位获取、优先继承与释放规则矩阵

#### 5.2.1 受控节点进入执行态的裁决

| 入口事件 | 目标执行态 | 实例已持槽 | 实例未持槽且可获槽（在线、活跃+预约<上限、队列无更早等待项） | 实例未持槽且不可获槽/控制器非在线 |
|---|---|---|---|---|
| `start`（AI 上游全 DONE） | `RUNNING` | 直接继承 `RUNNING` | 获取槽位 → `RUNNING` | 写入恢复意图 `START` → `QUEUED` |
| `rework`（AI 被打回） | `REWORK` | 直接继承 `REWORK` | 获取槽位 → `REWORK` | 意图 `REWORK`、目标 `REWORK`，持久化 `queueReworkReason`/`queueReworkFromNodeId` → `QUEUED`（入队不增 `reworkCount`，出队进入 `REWORK` 时写入 `reworkCount+1`/`reworkedAt`） |
| `resume`（AI 下游被打回后上游全部完成） | `RUNNING` | 直接继承 `RUNNING` | 获取槽位 → `RUNNING` | 意图 `RESUME`、目标 `RUNNING` → `QUEUED` |
| `restart`（AI 人工重启） | `RUNNING` 或 `REWORK`（存在直接/穿透 FLAG 的 REJECT 下游） | 直接继承并执行重启 hook | 获取槽位 → 目标态 | 先固化新 `agentConfig` 与 `queueTargetStatus`，意图 `RESTART` → `QUEUED` |
| `resumeFailed`（AI 会话内恢复） | `RUNNING` 或 `REWORK`（按返工周期） | 保持持槽 | 直接标记持槽（若未持槽则温和超额占用） | **不排队、不阻塞当前 MCP 回执**：直接恢复目标态并标记持槽，按温和超额处理；若实例原在队列且存在兄弟 `QUEUED` 节点，保留队列项作为内部继承排空标记，提交后锁外异步按同实例持槽继承语义排空所有满足条件的兄弟 `QUEUED` 节点，全部离开 `QUEUED` 后清队列项（详见 §5.3.4） |

- **返工上下文与重复打回**：`rework` 入队必须持久化 `queueReworkReason`/`queueReworkFromNodeId`，保证重启/出队后返工提示词与返工说明不退回「未提供」；`reworkCount`/`reworkedAt` 仅在真正进入 `REWORK`（直接或出队激活）时写入一次。节点已在 `QUEUED(REWORK)` 时再次被并行下游打回，仅以最新打回原因/来源覆盖上述字段，保留原排队位/入队时间且不重复计数、不调用 hook；出队/失败/删除清理时统一清空。`restart` 进入 `REWORK` 不额外累计返工计数。
- **同工作流优先继承**：已持槽实例在整次转移级联内激活下游受控节点时直接继承，不重新竞争队列；`AI1 → FLAG → AI2` 同理。
- **队列优先性**：即使控制器当前有空余容量，若存在比当前实例更早的等待项，新到达实例也必须按序入队（不能越过已有队列）；由调度器唤醒队首后按 FIFO 分配容量。
- **温和缩容/温和超额**：`active + claim >= max` 时仅阻止新获取/出队，不驱逐、不中断已持槽实例；调小上限与 `resumeFailed` 可导致 `active > max`，当释放使 `active + claim < max` 时自然补位唤醒。

#### 5.2.2 槽位释放触发与唤醒

| 触发场景 | 释放判定与动作 | 队列动作 |
|---|---|---|
| 受控节点 `complete` / `completeRework` | 先完成整次下游级联（AI 直接继承、FLAG 透传、REJECT 复工）；级联结束后若无 `RUNNING`/`REWORK` 受控节点则在同一实例落库中释放槽位 | 锁外唤醒控制器调度器，按 FIFO 补位 |
| 全部节点 `DONE`（`finishedAt` 写入） | 无活跃受控节点，释放槽位 | 同上 |
| `fail` / `retryExhausted`（`FAILED`/`RETRY_FAILED`） | 清重试调度字段后评估：同实例仍有其他活跃受控节点则保留槽位，否则释放 | 同上 |
| AI `reject` 打回人类节点 | 打回方 `REJECT`、上游人类 `REWORK`，无活跃 AI 时释放 | 同上 |
| 中断自动重试排期期间 | 节点仍 `RUNNING`/`REWORK`，槽位保持；用尽转 `RETRY_FAILED` 时按失败行释放 | 同失败行 |
| 删除执行中实例 | 实例锁内置 `deletedAt`、清队列字段/预约、释放槽位；既有会话清理不阻塞释放 | 锁外唤醒原控制器，队首顺次前移/唤醒 |
| 删除排队中实例 | 标记 `deletedAt`，清 `queueSeq`/`queueControllerId`/`queueQueuedAt`/`queueClaimedAt`/`queueClaimExpiresAt`/`queueClaimToken` 及节点 `queueReworkReason`/`queueReworkFromNodeId`，节点不创建会话 | 锁外唤醒，后续项排位自动前移 |
| 接续换绑离开原控制器 | 释放原控制器槽位；清原队列项/预约/租约（按 `queueControllerId`/当前 `controllerId` 精准释放） | 唤醒原控制器；`QUEUED` 节点保持意图与返工上下文（`REWORK` 保留原因/来源）并在目标控制器重新入队/获取槽位，`RUNNING`/`REWORK` 按既有口径收敛 `FAILED(CONTROLLER_UNAVAILABLE)` |
| 归档 / 取消归档 | 不改槽位/队列 | 不触发 |
| 槽位/预约自愈 | 启动/周期对账发现 `concurrencySlotHeld=true` 但无活跃受控节点且无有效预约/排空任务 → 释放并告警；发现过期预约（超过 `queueClaimExpiresAt`）或 `QUEUED` 节点无队列项 → 按 §5.3.3 回收预约/恢复队列项或释放，并记录告警 | 对账后唤醒 |

### 5.3 调度器与锁设计

#### 5.3.1 并发与锁层级

- **控制器调度锁**：`KeyedMutex` 键为工作流并发控制器维度（`controllerId`），串行化同一控制器的「容量判定 + 槽位占位 + 入队序号分配/队列项写入 + 出队预约」临界区；沿用工作流引擎单实例部署假设（与 `transitionMutex`、`InterruptRetryScheduler` 一致），持久化字段 + 条件更新/原子 `$inc` 保证重启与重复调度幂等。
- **实例转移锁**：既有 `workflowEngine.transitionMutex`（`withInstanceLock`）继续串行化单个工作流实例全部状态转移。
- **ALS 脱离与系统工作区还原**：调度器的控制器级 DB 读写一律脱离请求 ALS（`runWithWorkspace(undefined)`/等价系统运行封装）后按显式 `controllerId`/`queueControllerId`/`deletedAt=null` 执行；`wake(controllerId)` 异步回调只捕获 `controllerId` 并重新脱离上下文；出队激活/补偿回滚到具体实例时，按实例持久化 `resourceWorkspaceId`/`tenantId`/`userId` 还原系统工作区上下文（对齐 `systemWorkspaceContext` 口径），团队租户不因 `tenantId != userId` 错配，且不绕过归属校验（详见 §3.3.3）。
- **锁顺序铁律（避免循环加锁死锁）**：
  1. 允许的顺序：`实例锁 → 控制器锁`（转移内部判定/入队/预约时短暂持有控制器锁，且仅操作当前实例与计数器，绝不在持控制器锁时访问其他实例锁或调用引擎转移）。
  2. 调度器对队首出队：`控制器锁内完成队首选择 + 持久化预约（queueClaimedAt/Token）` → **释放控制器锁** → 再获取队首实例锁执行出队激活；绝不持有控制器锁等待实例锁。
  3. 释放/入队后的队列唤醒一律在实例转移提交并释放实例锁后触发（`runOutsideTransitionLock`/提交后回调）；调度器重入通过合并标记/队列串行化，不嵌套持有多个实例锁。
  4. 任何时刻不同时持有两个实例锁；不跨控制器嵌套控制器锁。

#### 5.3.2 获取/入队与唤醒时序

```mermaid
sequenceDiagram
    participant E as WorkflowEngine
    participant M as 实例锁 transitionMutex
    participant S as WorkflowConcurrencyScheduler
    participant CL as 控制器锁 controllerId
    participant DB as MongoDB
    participant O as WorkflowOrchestrator

    E->>M: withInstanceLock(instanceId)
    E->>S: 受控节点进入执行态门控(instance,node,event)
    alt 已持槽 concurrencySlotHeld=true
        S-->>E: 允许继承（不重新竞争队列）
    else 未持槽
        S->>CL: lock(controllerId)
        CL->>DB: 读 Controller.maxConcurrentWorkflows/status + 统计 active+claim + 查队首
        alt 在线且 active+claim < max 且无更早等待项
            CL->>DB: 条件占位 (concurrencySlotHeld=true, acquiredAt) + 同步内存实例字段
            S-->>E: 允许获取槽位
        else 容量不足/存在队列/非在线
            CL->>DB: 分配 nextQueueSeq + 写 queueSeq/queueControllerId/queueQueuedAt（同步内存实例字段）
            S-->>E: 节点 QUEUED + queueIntent/queueTargetStatus（REWORK 另 Persist reason/fromNodeId）
        end
        CL-->>S: unlock
    end
    E->>DB: 落库转移（含槽位/队列与节点状态）+ hooks（仅实际执行时）
    alt 本转移 hook 或 save 失败
        E->>DB: 补偿回滚本次新增占位/队列项（条件校验无活跃/排队持久化节点）
        E->>S: 锁外 wake(controllerId)（槽位释放时）
    end
    E->>M: unlock
    E->>S: 提交后 wake(controllerId)（合并异步）
    S->>CL: lock(controllerId)
    CL->>DB: 读在线状态/上限/active+claim
    alt 有余量且存在等待队首（queueClaimedAt=null 且 concurrencySlotHeld=false）
        CL->>DB: CAS 预约队首 queueClaimedAt/queueClaimExpiresAt/Token（计入容量）
        CL-->>S: unlock
        S->>M: withInstanceLock(headInstanceId)
        M->>S: 出队激活 QUEUED 节点（按意图调用 start/rework/resume/restart；REWORK 读取已持久化返工上下文）
        S->>O: 实际执行 hook 拉起/恢复会话
        S->>DB: 置 concurrencySlotHeld=true、清队列/预约/节点排队字段、写 reworkCount/reworkedAt
        M-->>S: unlock
        S->>S: 继续尝试补位直到无容量/无队列（有界循环）
    else 离线/无容量/无队列
        CL-->>S: unlock（保持等待，启动/周期对账补偿）
    end
```

#### 5.3.3 出队、转移失败回滚、租约对账与队首异常

- **出队激活**：预约成功后，在队首实例锁内校验 `deletedAt=null`、`queueControllerId=controllerId`、`queueClaimToken` 匹配、控制器仍在线且实例仍有可出队的 `QUEUED` 节点；按节点 `queueIntent`/`queueTargetStatus` 恢复（同一实例满足条件的多个排队节点一并出队，共享该实例 1 个槽位）；`queueIntent=REWORK` 时读取已持久化的 `queueReworkReason`/`queueReworkFromNodeId` 组装返工上下文并在进入 `REWORK` 的同次保存写入 `reworkCount+1`/`reworkedAt`（只写一次）；恢复成功后清除节点 `queuedAt`/`queueIntent`/`queueTargetStatus`/`queueReworkReason`/`queueReworkFromNodeId` 与实例队列/预约/租约字段，并置 `concurrencySlotHeld=true`（同一实例保存）。
- **转移失败回滚与内存同步（修复占位泄漏与覆盖风险）**：
  - 控制器锁内直接获取槽位/入队时，先以条件更新将占位/队列字段写入 `workflowinstances`，并**同步写回当前引擎持有的内存实例文档同名字段**，确保后续 `instance.save()` 落库值与占位一致、不把库内占位覆盖回旧值；释放控制器锁后引擎才执行 hooks 与落库。
  - 若本次转移在 hooks 或 `instance.save()` 任一环节失败（与既有 `cleanupOrphanSessions` 同层级补偿，仍在实例锁内执行）：重新读取 DB 中该实例最新文档，校验本次新增占位/入队仍存在（匹配本次 acquisition/queueSeq/期望字段）且**该实例未落库任何活跃受控节点（槽位情形：无 `RUNNING`/`REWORK` AI）或未落库任何 `QUEUED` 节点（入队情形）**，条件更新回滚本次新增字段（清 `concurrencySlotHeld`/`concurrencySlotAcquiredAt` 或清 `queueSeq`/`queueControllerId`/`queueQueuedAt`；不回收已分配序号），并同步清内存字段；槽位发生回滚/释放时在实例锁外触发 `wake(controllerId)`，让其他等待者可补位。
  - 回滚只清除本次尝试新增且未被 DB 持久状态确认的占位/队列项；若失败前引擎中间保存已落库真实活跃/排队节点（例如 `complete` 中间 save 已成功但外层后置失败），则保留合法槽位/队列项，不误清。回滚条件更新失败时记录 warn 日志，交由启动/周期对账依据不变量自愈，绝不静默留下永久占位/幽灵队列项。
- **出队预约租约与对账周期**：
  - 预约写入 `queueClaimedAt=now`、`queueClaimExpiresAt=now + WORKFLOW_DEQUEUE_CLAIM_LEASE_MS`（默认固定租约 `120_000ms`，显著大于正常会话启动耗时上限）、随机 `queueClaimToken`；`queueClaimExpiresAt` 作为唯一过期判定字段（兼容历史 `queueClaimExpiresAt=null` 的预约按 `queueClaimedAt + lease` 计算）。
  - **启动对账（无条件回收）**：调度器在 DB/迁移与工作流 hooks 就绪后、开始对外服务前执行；新进程中不存在任何合法在途激活，因此对所有残留 `queueClaimedAt != null` 实例按实例锁逐个校验并恢复：若实例已有活跃受控节点/已持槽 → 收敛为 `concurrencySlotHeld=true` 并清预约/队列字段；否则清预约字段并保留原队列项/`queueSeq`（保持 FIFO 原位置）等待重新出队；若实例有 `QUEUED` 节点但队列项缺失 → 经控制器锁分配新 `queueSeq` 重新入队队尾。启动补调度同时对本轮在线且存在等待队列/异常占位的控制器触发调度。
  - **周期对账（仅回收过期僵死预约）**：轻量定时器默认每 `10_000ms`（`WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS`，可配置）扫描有界批次，仅处理 `queueClaimExpiresAt <= now` 的预约（或 `queueClaimExpiresAt=null` 且 `queueClaimedAt + lease <= now`），先按控制器锁/查询筛候选，再获取目标实例锁后**重新读取并二次校验**：若实例已持槽/已有活跃受控节点或预约已被正常激活清理，直接跳过，不误伤仍在正常启动的慢会话（正常激活全程持有实例锁，对账需等待其释放）；确认仍为过期僵死预约后按启动对账同口径回收并唤醒控制器。周期对账同时修复：`concurrencySlotHeld=true` 但无活跃受控节点且无有效预约/内部排空任务的占位泄漏；`QUEUED` 节点无队列项/预约的孤儿；`resumeFailed` 未完成的内部排空。周期扫描不逐条打日志（仅 debug 汇总 + 异常 warn）。
  - **控制器离线**：调度器在判定获取/出队前读取 `Controller`，`status !== 'online'` 或控制器不存在/已软删时暂停该控制器新获取与出队（已入队项保持持久化，不判失败、不发会话）；控制器恢复在线后由周期对账自动唤醒继续（不超过一个对账周期），不依赖额外跨服务事件契约。
- **队首异常隔离（HOL）**：出队拉起会话/恢复 hook 失败（如配置缺失、控制器瞬断、Harness 不可用）时，该节点按既有失败口径转为 `FAILED`（来源 `SESSION_START_FAILED`）并清理节点排队/返工上下文字段与预约；若该实例仍有成功激活的受控节点则保留槽位，若全部失败则清队列项并释放；调度器随后继续尝试下一队首，不因单个异常任务阻塞后续队列。失败链路复用现有 `fail`/兜底状态转换与日志告警，不把异常抛给无关任务。
- **幂等**：`queueClaimedAt/queueClaimExpiresAt/queueClaimToken` 防重复出队与重复计容；设置保存、释放、删除、换绑成功均通过 `wake(controllerId)` 合并去抖提前触发（重复触发幂等）。

#### 5.3.4 特殊路径设计

| 路径 | 设计 |
|---|---|
| `resumeFailed`（MCP） | 不进入调度器队列；引擎直接将节点从 `FAILED`/`RETRY_FAILED` 恢复为 `RUNNING`/`REWORK`（按既有返工周期判定），若实例未持槽则同次落库标记 `concurrencySlotHeld=true`（温和超额，不检查上限、不驱逐其他实例、不阻塞 MCP 回执）。**兄弟 `QUEUED` 节点闭环**：若实例已存在队列项/同实例 `QUEUED` 节点，本次保存不清队列项（保留作为内部继承排空标记，实例同时 `concurrencySlotHeld=true`）；提交并释放实例锁后立即异步（不阻塞 MCP 回执）执行同实例排空：重新获取实例锁，按持槽继承语义逐个激活所有满足条件的兄弟 `QUEUED` 节点（复用出队激活逻辑，`REWORK` 读取各节点持久化返工上下文；拉起失败按 `SESSION_START_FAILED` 转 `FAILED`），全部兄弟离开 `QUEUED` 后清除队列/预约字段；排空期间调度器队首选择与等待队列计数排除 `concurrencySlotHeld=true` 项，不阻塞其他控制器队首；若进程在排空中断，启动/周期对账按「持槽 + 存在 `QUEUED` 节点/队列项」线索自动续排空；无兄弟 `QUEUED` 节点且无队列项时无需排空，后续自然释放触发队列补位 |
| 中断自动重试 | 仍仅在 `RUNNING`/`REWORK` 且有 `sessionId` 时排期；`QUEUED` 无会话不触发 `handleSessionIdled`/`handleSessionEnded`；重试期间槽位保持；`RETRY_FAILED` 落库后按释放评估唤醒 |
| `start` 连级联 | 人类节点完成触发下游 AI 激活时，若实例未持槽先按门控获取/入队；若同次级联存在多个可激活 AI 分支，首个分支获槽后其余分支同实例直接继承；若首个分支入队，则其他分支同次转移一并 `QUEUED`（同一实例共享排队项） |
| 删除实例 | 复用 `withInstanceLock`：先置 `deletedAt` 排除引擎/查询，再清理槽位与队列字段（含 `queueClaimExpiresAt`/`queueClaimToken`）及节点排队/返工上下文字段并释放预约；锁外唤醒；既有根进程域释放/会话删除/Worktree 清理继续 best-effort，不阻塞槽位释放 |
| 接续换绑 | 现有校验与 Worktree 创建逻辑不变；CAS 换绑成功后，在实例锁内清理旧控制器槽位/队列项/预约租约，释放旧控制器名额（记录旧 `controllerId` 供锁外唤醒）；既有 `RUNNING`/`REWORK` 收敛 `FAILED(CONTROLLER_UNAVAILABLE)` 后释放；剩余 `QUEUED` 节点保留 `queueIntent/queueTargetStatus` 及 `queueReworkReason`/`queueReworkFromNodeId` 返工上下文，在目标控制器按规则重新获取槽位或分配新 `queueSeq` 入队尾（重挂新队列项时间刷新、不重复累计返工计数），并触发目标控制器唤醒；换绑失败回滚时旧调度状态保持原样 |
| 派生子工作流 | `instantiate` 的 `creationOrigin=SESSION`（会话内 MCP `instantiateWorkflowFrom*`）不继承父工作流槽位；子实例按独立实例正常获取/排队。管理工具保持 fire-and-forget 立即返回，不新增同步等待工具；当目标控制器与父会话所属工作流同控制器且目标控制器当前并发已满或上限为 `1` 时，返回追加可选提示字段（如 `concurrencyNotice`，文案说明子工作流将独立排队、父工作流不得同步等待，应先完成当前节点释放名额或提高上限/通过人工节点继续）；工具描述同步提示。父节点停留 `RUNNING` 不阻止子工作流之后独立调度，平台无阻塞等待路径，规避父子互等死锁 |
| 归档 | `archivedAt` 只影响列表分组/PR 联动既有口径，不修改槽位/队列/排队节点状态，不触发调度 |
| 全部工作流入口 | GraphQL 人工操作、MCP 工作流工具、会话事件回调、Issue 自动化、调度器出队最终都走 `workflowEngine` 唯一状态转移入口，避免第二套状态机或漏释放 |

### 5.4 前端设计

| 模块 | 设计 |
|---|---|
| 统一状态矩阵 `status-matrix.ts` | `WORKFLOW_NODE_STATUS_MATRIX` 新增 `QUEUED`：文案「排队中」，使用 `info` 语义色相但与 `RUNNING` 明确区分——**静态** `info` 圆点（`bg-info`，无 `animate-pulse`，区别于 `RUNNING` 的脉冲圆点）；徽标为中性卡片底 + `info` 虚线描边（如 `bg-card text-info-text border border-dashed border-info/60`，区别于 `RUNNING` 的 `bg-info/15` 实底徽标）；色脊为静态半透明 `bg-info/40`（区别于 `RUNNING` 实心 `bg-info`）；画布/MiniMap 使用 `info` 色相但以静态/虚线描边与浅色层级区分，可按需在 `index.css` 定义语义别名 `--color-queued`（由 `--color-info` 派生，画布消费别名）；与 `INITIALIZING`（中性「等待中」）、`READY`（待审批/待开始）、`REWORK`（warning 脉冲）区分。`WORKFLOW_NODE_COLOR_VAR` 同步；`WorkflowNodeTreeConstants`、节点卡、画布、MiniMap、抽屉均只消费该映射，不维护第二套。同步评估并更新 `docs/engineering/ui-ux-standards.md` §3.3 工作流节点状态词表新增 `QUEUED` 行与视觉区分说明 |
| 控制器设置页（`ControllerConfigPage`） | 在本地控制器与云容器设置页新增并发设置区：**按需通过单控制器查询（`controller(id)` 选择集）拉取 `maxConcurrentWorkflows` 与 `workflowConcurrency`**，不向多页面复用的 `GET_CONTROLLERS` 查询注入并发聚合字段；读取默认 `2`、整数 `1..100` 前端校验 + 服务端错误透传（含只读工作区 `global workspace is read-only`、`Controller not found`）、保存 mutation、保存成功/失败反馈；展示 `workflowConcurrency` 的活跃数/排队数/上限/队列列表（实例名、排队时间、位次、链接），沿用页面现有刷新与错误态；保存后立即刷新概览，队列变化通过页面可见时的按需轻量刷新/refetch 呈现，不新增高频全局轮询 |
| 工作流详情/画布/节点树/抽屉 | `QUEUED` 节点展示「排队中」；对 `QUEUED` 节点展示 `queuePosition`（如「排队中 · 第 N 位」）与 `queuedAt`；操作按钮按 `QUEUED` 隐藏/禁用（完成、打回、立即失败、节点编辑、重启不适用）；节点树默认折叠策略评估是否展开排队节点（排队节点应可见，不应被默认折叠隐藏）；出队后自动切换为 `RUNNING`/`REWORK` 展示 |
| 工作流索引与卡片 | `instanceFilterBucket` 将存在 `QUEUED` 节点且无异常的实例归入「执行中」桶（优先顺序仍在异常/待审批之后）；节点摘要/卡片按类型感知状态文案展示排队中；列表 GraphQL 查询按需选择 `queuedAt`/`queuePosition` 不强制全量回填黑板等重型字段 |
| 队列排位派生解析 | `WorkflowNode.queuePosition` / `queuedAt` 在 GraphQL 映射层解析；详情单实例按控制器查询排位；列表请求用请求级批处理统计各控制器等待队列位置映射，避免 N+1；出队/删除后位置按最新 `queueSeq` 实时前移；返回单个 `WorkflowNode!` 的 mutation（`restartNode` 等）返回前/字段解析时透传实例队列上下文（request loader/解析器上下文），保证该节点 `queuePosition` 可正确解析且不触发额外 N+1 |
| PR Check Run 投影 | `mapNodeStatusToCheckRun('QUEUED')` 归入 `queued`/排队中文案，不误报失败或 `action_required`；`RUNNING`/`REWORK` 仍 `in_progress`，完成后正常收敛 |

### 5.5 可观测性与排障

- 沿用 `contracts/observability.md` 结构化日志与追踪口径：调度器使用 `logger.child({ component: 'workflow-concurrency-scheduler' })`，记录事件日志（`workflow.concurrency.enqueued`、`slot.acquired`、`slot.released`、`slot.rollback`、`queue.dequeued`、`queue.activation_failed`、`queue.claim_recovered`、`queue.rework_context_updated`、`controller.settings.updated`、`reconcile.anomaly_repaired` 等），字段含 `controllerId`、`workflowInstanceId`、`nodeId`、`queueSeq`、`activeWorkflowCount`、`maxConcurrentWorkflows`、`queueClaimToken` 摘要，不打印提示词/黑板内容/凭据。
- 周期对账与扫描仅 debug 级别汇总计数；高频扫描不逐条开 span；出队激活可复用既有工作流节点推进 span/日志上下文，不新增高基数指标通道。
- 排障面：`Controller.workflowConcurrency` 提供活跃数、排队数、队列有序实例清单及剩余容量；节点 `queuedAt`/`queuePosition` 提供前端可见排位；异常/队首失败以 warn 日志与既有失败节点展示暴露。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 限流粒度 | 单节点粒度限流 | 工作流实例级槽位 | 工作流实例级槽位（1 实例至多 1 槽） | 满足连续 AI 节点不被打断、缩短 Worktree/进程域占用；与 PRD 口径一致 |
| 排队事实源 | 进程内内存队列 / Redis 列表 | MongoDB 持久化实例队列字段 + 单调序号状态集合 | MongoDB 持久化 | 满足重启不丢队列、不依赖纯内存；不新增 Redis 运维面 |
| 出队并发保护 | 仅在实例锁内判定 | 控制器级串行锁 + 持久化预约（claim）+ 锁外实例激活 | 后者 | 防止多实例同时完成 HUMAN 超发；预约计容保证锁外激活不突破上限；固定锁顺序无死锁 |
| 队列序号 | 仅时间戳排序 | 控制器内单调递增 `queueSeq` | `queueSeq`（时间戳仅展示） | 同毫秒并发入队仍严格 FIFO、可持久恢复、排位计算稳定 |
| 调小上限策略 | 抢占/驱逐超额实例 | 温和缩容不中断，新任务等待自然收敛 | 温和缩容 | 不破坏在途工作流与会话，符合用户预期；`resumeFailed` 同走温和超额 |
| 队列状态表达 | 复用 `READY`/`INITIALIZING` + 附加字段 | 独立 `QUEUED` 状态 | 独立 `QUEUED` | 语义清晰、前端与其他投影不会误报待审批/待开始；操作边界明确 |
| 恢复意图 | 出队时按当前状态重算 | 入队时固化 `queueIntent` + `queueTargetStatus` + `restart` agentConfig + `REWORK` 返工上下文 | 固化恢复意图与上下文 | 出队/重启后可确定性恢复返工/复工/重启占位与返工原因，避免上下文漂移；`reworkCount`/`reworkedAt` 统一在真正进入 `REWORK` 时写入一次 |
| 占位/入队与引擎落库一致性 | 控制器锁内只判定不落库 | 锁内条件落库占位/队列并同步内存文档 + 转移失败同层级条件回滚 | 后者 | 防止并发超发/重复出队；失败/异常时回滚本次新增占位或队列项并按需 `wake`，不泄漏槽位、不留幽灵队列项、不被 `instance.save()` 覆盖 |
| 出队预约僵死判定 | 无租约（重启才回收） | 固定租约 `queueClaimExpiresAt`（120s）+ 启动无条件回收/周期仅回收过期 | 固定租约 + 分场景对账 | 正常慢启动不被周期对账误抢（对账获实例锁后二次校验），进程未重启的僵死预约也能在租约到期后收敛 |
| 派生工作流并发 | 共享父工作流槽位（引用计数/父级上下文） | 独立计槽 + 禁止同步等待提示 | 独立计槽 + 提示约束 | 避免并发槽与进程域继承耦合、父删除/换绑/失败时槽位引用计数复杂；平台无阻塞等待工具，配合工具描述/返回提示可规避父子死锁 |
| 控制器上线唤醒 | 新增跨服务 controller 状态事件 | 持久化周期对账作为唯一可靠唤醒 + 本地写操作即时 `wake` | 周期对账 + 即时 wake，不新增契约/频道 | 不增加 controller-api 契约改动与跨服务事件面；离线/重启/上线均能被对账补偿；设置保存/释放/删除/换绑即时响应 |
| 派生入口反馈 | 新增阻塞等待工具 | 保持立即返回 + 可选 `concurrencyNotice` 提示字段 | 立即返回 + 提示 | 不引入同步等待死锁接口，兼容既有工具返回结构 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `WorkflowEngine.transition` / `withInstanceLock` / hooks 注册机制 | 所有入口复用同一状态机，不新建第二套流转；新门控/释放评估嵌入既有转移生命周期 |
| 依赖 | 既有 `KeyedMutex`、`WorkflowOrchestrator` 会话 hooks、`WorkflowInstanceService` 删除/实例化、`continueWorkflowInstance` | 无新增会话/进程域协议；锁定单实例部署假设，与现有引擎/中断调度一致 |
| 依赖 | `Controller` 模型/读取/GraphQL schema；控制器在线状态由 `controller-api` 写 `controllers.status` | 调度器直接读取 DB 状态；`controller-api` 无需新增字段/事件 |
| 依赖 | `status-matrix.ts` 单一视觉来源、`workflow-instance-filter.ts`、已有工作流详情 GraphQL fragments | 前端统一状态映射与筛选规则，不维护第二套文案/色彩 |
| 依赖 | `pr-check-run-sync`、管理工具、`AgentSession`/`WorkflowInstance` 既有状态投影 | `QUEUED` 枚举扩展后所有状态 switch/集合需补齐，避免默认误判失败 |
| 约束 | GraphQL 契约追加式变更、无 Breaking Change | `maxConcurrentWorkflows` 读侧归一默认 2；`queuedAt`/`queuePosition` 可空；新增枚举值需前端/投影同步 |
| 约束 | 队列/槽位持久化字段不进入列表默认重型投影之外的额外读取 | 列表/详情不改既有黑板排除投影口径；`queuePosition` 批量计算避免 N+1 |
| 约束 | 槽位判定与预约在控制器锁内、激活在锁外且持持久化预约 | 满足并发上限与无循环加锁；崩溃/异常由回滚、租约对账与启动/周期补调度修复；占位/队列须同步内存文档防 `instance.save()` 覆盖 |
| 约束 | 调度器脱离请求 ALS 并在激活单实例时还原系统工作区上下文 | 控制器级查询/统计不受调用方 workspace/tenant 插件裁剪；团队租户 `tenantId != userId` 会话创建与保存可正确归属；设置 mutation 受 `assertWorkspaceWritable` 只读拦截 |
| 约束 | 生产 `autoIndex=false` 下索引须迁移脚本落地 | 字段无需强制回填，但新增 slot/queue/claim_expiry 索引与 `workflowconcurrencystates.controllerId` 唯一索引必须由幂等迁移创建；队列查询按 `queueControllerId + queueSeq` 命中索引 |
| 约束 | 领域模型与方案同分支同 PR 更新 | 见 `docs/engineering/common-rules.md` Domain Model Sync；下游实现方案负责拆解实现任务与测试矩阵 |

## 7. 非功能需求设计

- **性能**：控制器容量判定/队首/排位查询依赖与查询键一致的新索引（`{controllerId, concurrencySlotHeld, deletedAt}`、`{queueControllerId, queueSeq}`、可选 `{queueClaimExpiresAt}` 过期扫描索引及 `workflowconcurrencystates.controllerId` 唯一索引）；周期对账仅按租约/等待/异常线索筛选有界批次；队列唤醒合并去抖；不因实例总量增长退化为全表扫描；设置页概览经单控制器查询按需拉取、节点排位批量解析避免 N+1。
- **安全**：设置写入口先执行 `assertWorkspaceWritable`（只读工作区 `global workspace is read-only` 零副作用），再做归属与范围校验（非法值先于写库拒绝，零副作用）；概览只统计当前可见控制器/工作区可见实例；调度器内部查询在脱离请求 ALS 的系统上下文中按 `controllerId`/`queueControllerId`/`deletedAt=null` 限定，出队单实例按持久化归属还原系统工作区上下文，不跨控制器/租户越权；`QUEUED` 操作门服务端强制，前端仅辅助隐藏；日志不输出提示词/黑板/凭据。
- **可靠性**：MongoDB 持久化队列/槽位/恢复意图/返工上下文/预约租约；控制器锁 + CAS/原子 `$inc` + `queueClaimToken` 幂等；占位/入队同步内存文档且转移失败条件回滚并触发唤醒；启动无条件回收残留预约 + 周期仅回收租约过期僵死预约（获实例锁后二次校验）+ 周期异常不变量修复；离线暂停/上线自动唤醒；HOL 队首异常立即隔离；删除/接续/归档/失败/重试/二次打回边界均无幽灵队列项、无丢失返工上下文或永久占位。
- **兼容性**：存量控制器、存量工作流实例与旧客户端零强制迁移；新增字段/枚举为追加式；生产 `autoIndex=false` 下通过幂等迁移创建新增索引（字段免回填但索引不免迁移）；旧版 SDK 忽略新字段仍可读写既有业务；既有资源进程域、隔离模式、PR 联动、自动化触发口径不变。

## 8. 项目结构

模块级结构（不展开文件级改动，文件级改动由下游「实现方案」节点负责）：

```
z-agent-gear/
├── contracts/
│   ├── agent-controller.graphql        # Controller.maxConcurrentWorkflows / workflowConcurrency / 设置 mutation
│   └── workflow.graphql               # WorkflowNodeStatus.QUEUED / queuedAt / queuePosition
├── servers/agent-api/                  # Controller 模型与设置服务；工作流引擎 QUEUED 与门控；WorkflowConcurrencyScheduler；
│                                       # 实例/接续/删除/PR 投影/管理工具集成；GraphQL schema/resolver/loader；
│                                       # 幂等迁移（workflowinstances 索引 / workflowconcurrencystates 唯一索引）
├── apps/agent-web/                     # 控制器配置页并发设置与概览（单控制器按需查询）；统一状态矩阵；工作流详情/画布/节点树/抽屉/索引筛选
├── docs/engineering/ui-ux-standards.md # §3.3 节点状态词表补充 QUEUED 视觉区分说明
├── docs/product/draft/                 # 本功能 PRD
├── docs/engineering/proposals/         # 本技术提案
└── docs/knowledges/domain/             # 控制器、工作流、术语表与上下文地图同步
```

## 9. 测试策略

仅描述质量验证维度，测试矩阵与用例清单由下游「实现方案」节点负责：

- **契约与静态检查**：GraphQL 契约与 schema 镜像一致、前端 codegen/类型检查通过；新增枚举/字段/错误文案契约测试。
- **调度与状态机单测**：受控节点门控矩阵、实例级槽位与 DAG 扇出共享、同工作流优先继承、整次级联后释放、FIFO 与 `queueSeq`、温和缩容/温和超额、`resumeFailed` 软超额与同实例兄弟 `QUEUED` 继承排空、各恢复意图出队目标态、返工上下文持久化与二次打回覆盖/计数时机、HOL 异常隔离、占位/入队转移失败回滚与 `wake`、预约租约过期回收、启动无条件回收 vs 周期仅回收过期预约、自愈对账。
- **并发与持久化集成**：真实 MongoDB 下多实例并发完成 HUMAN/同时激活 AI 不超发；服务重启后队列顺序、恢复目标与返工原因保留；启动补调度；控制器离线暂停、上线自动唤醒；删除/接续换绑/中断重试边界；设置 mutation 校验、权限隔离（含只读工作区拒绝）、团队租户系统工作区还原与热生效；迁移后索引存在且队列查询命中 `queueControllerId + queueSeq`。
- **API 与契约闭环**：Controller 字段读取默认归一、设置保存与概览一致（含在途预约扣减 `slotsAvailable` 语义）；`QUEUED` 节点拒绝人工写操作文案；`WorkflowNode.queuedAt/queuePosition` 派生值与队列变化一致、单节点 mutation 返回的 `queuePosition` 正确解析；旧客户/旧数据兼容。
- **前端与投影验证**：控制器设置页按需单控制器查询、校验/保存/概览与队列列表；统一状态矩阵 `QUEUED` 与 `RUNNING` 视觉区分；节点树/画布/抽屉排队排位与操作屏蔽；索引「执行中」筛选归桶；PR Check Run `QUEUED` 投影不误报。
- **核心场景回归**：按 PRD 的三工作流 `旗帜 → 人1 → AI1 → AI2 → 人2 → AI3 → 旗帜` 场景验证并发上限 2 下的执行/排队/继承/释放唤醒与 UI 状态一致性。

## 10. 验收标准

- [ ] 技术方案与契约评审通过；GraphQL 契约增量与领域模型同步在同一个 PR。
- [ ] `Controller.maxConcurrentWorkflows` 默认/存量归一 `2`、`1..100` 整数校验、设置 mutation 与只读并发概览按契约落地；调大立即 FIFO 唤醒、调小不中断在途工作流。
- [ ] 受控节点（AI）按实例级槽位并发；HUMAN/FLAG 不占槽；同实例 DAG 扇出共享 1 槽；同工作流连续受控节点（含穿透 FLAG）直接继承，不释放、不被队列插队。
- [ ] `WorkflowNodeStatus.QUEUED` 状态机、`queuedAt`/`queuePosition` 契约与 `start`/`rework`/`resume`/`restart` 恢复意图完整；`rework` 排队持久化返工原因/来源且出队仅计一次 `reworkCount`/`reworkedAt`，二次打回保留原位覆盖最新上下文；`resumeFailed` 温和超额不阻塞回执且同实例兄弟 `QUEUED` 节点按持槽继承排空、不留孤悬排队；`QUEUED` 操作边界生效。
- [ ] 全部释放路径（流转至 HUMAN、全部 DONE、FAILED/RETRY_FAILED、打回 HUMAN、删除、接续换绑）正确释放槽位或移出队列并唤醒队首；中断重试与 archive 口径正确。
- [ ] 队列与槽位持久化 MongoDB，重启不丢且启动补调度；控制器离线暂停、上线自动唤醒；并发竞态不超发；占位/入队转移失败可条件回滚并唤醒，无槽位泄漏/幽灵队列项/内存覆盖；出队预约有明确租约（启动无条件回收、周期仅回收过期且二次校验）；队首异常不阻塞后续队列；控制器锁与实例锁无死锁。
- [ ] 调度器脱离请求 ALS 执行控制器级读写、`wake` 异步不继承请求上下文、出队激活按实例持久化归属还原系统工作区上下文；设置 mutation 只读工作区拒绝（`global workspace is read-only`）；`Controller.workflowConcurrency` 可见性与在途预约口径明确；新增索引经幂等迁移落地且与 `queueControllerId` 查询一致。
- [ ] 派生子工作流独立计槽且派生入口立即返回并提示不可同步等待，避免父子死锁。
- [ ] 控制器设置页（按需单控制器查询）、状态矩阵（`QUEUED` 与 `RUNNING` 视觉区分）、工作流详情/画布/节点树/抽屉、索引筛选与 PR Check Run 全部正确呈现排队状态与排位。
- [ ] 领域模型 `docs/knowledges/domain/**` 已同步更新；下游实现方案与实现测试验收通过。

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261223-controller-workflow-concurrency-queue.md]]
- 关联契约：`contracts/agent-controller.graphql`、`contracts/workflow.graphql`
- 相关技术提案：[[20261214-feat-workflow-resource-scope.md]]（资源进程域与释放收敛）、[[20261219-feat-workflow-config-edit-and-isolation-preference.md]]（配置级执行模式）、[[20260808-feat-agent-workflow.md]]（工作流基础模型）
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/30-控制器/00-上下文概览.md]]、[[../../knowledges/domain/30-控制器/01-聚合与实体.md]]、[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/02-上下文地图.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
