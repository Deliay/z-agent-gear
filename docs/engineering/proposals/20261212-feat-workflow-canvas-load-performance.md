---
description: 工作流画布节点 Token 用量与实例列表查询性能优化的技术设计（消除已完成节点实时连接风暴、列表游标分页、请求级批量加载与重型字段按需投影）
type: Permanent
tags: [工作流, 性能, GraphQL, 批量加载, SSE]
---

# 工作流画布加载性能与实例列表查询优化 - 技术提案

**功能名称**：工作流画布加载性能与实例列表查询优化
**关联 PRD**：[20261212-workflow-canvas-load-performance.md](../../product/draft/20261212-workflow-canvas-load-performance.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-12
**作者**：Deliay
**feat-branch**：`feature/20261212-workflow-canvas-load-performance`
**领域模型影响**：`docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`、`docs/knowledges/domain/02-上下文地图.md`（工作流只读会话 Token 用量的跨上下文关系）；领域模型库索引无文档增删，无需变更。

## 1. 概述

### 1.1 背景

工作流画布与实例列表分别存在一处规模放大问题：

1. **画布挂载时的实时连接风暴**。节点卡片为了在已完成 AI 节点上展示 Token 用量，在首屏挂载时对每个已完成节点单独建立一条实时数据连接，拉取一次历史后立即断开。一个包含 8～12 个已完成节点的工作流，打开瞬间会占满浏览器对同一站点的并发连接名额（HTTP/1.1 同源 6 连接），导致同一页面的 GraphQL 查询、状态刷新与用户操作排队。Token 用量本身是只读摘要，不需要持续连接。
2. **实例列表的 4×N+1 查询与重型字段放大**。实例列表一次返回全部匹配实例，数据库读取包含完整的黑板、黑板垃圾桶、节点提示词等大文本；同时每个实例的 `pullRequestLinks`、`workspace`、`controller`、`pendingInteractionSessionIds` 都各自触发独立查询。50 个实例一次列表即产生 200+ 次数据库查询，响应体随黑板体积线性膨胀。

上游 Issue 已明确允许两种 Token 用量来源（实例查询时批量聚合，或节点完成时快照）。本提案选择「实例查询时按请求批量聚合」作为唯一事实来源，避免写路径与历史数据分叉；列表侧选择「游标分页 + 重型字段排除投影 + 请求级批量加载」，从接口形态上约束列表不再返回重型字段与逐条查询。

本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

### 1.2 目标

- 已完成 AI 节点的 Token 用量由实例详情数据提供，画布打开时已完成节点产生的实时连接数为 0。
- 仅运行中 / 返工中 AI 节点建立实时连接，节点结束时及时释放。
- 实例列表采用稳定游标分页，默认页大小受控；列表查询的数据库查询次数与页大小无关（常数级）。
- 列表默认不读取、不传输黑板、黑板垃圾桶、追加提示词与节点提示词等重型字段；只有显式选择时才读取。
- 所属工作区、控制器、关联 Pull Request、待处理交互与不可用原因在列表场景下按请求批量加载，同页去重。
- 不改变节点状态机、审批、打回、接续、归档、删除与权限边界。

### 1.3 范围

**在范围内**

- `contracts/workflow.graphql`：`WorkflowNode.tokenUsage`、`WorkflowInstanceConnection`、`workflowInstances` 分页参数与返回形态。
- `servers/agent-api`：实例列表分页与投影、Token 用量批量聚合、GraphQL 请求级批量加载器、关联字段解析改造、`AcpMessage` 用量事件索引。
- `apps/agent-web`：节点卡片与节点活动 Hook 的连接策略、实例列表查询与加载更多交互、已归档分组分页。
- `docs/knowledges/domain`：工作流 Token 用量派生字段、列表查询口径与 `AcpMessage` 用量事件索引同步。

**不在范围内**

- 工作流状态机、节点推进、中断重试、审批 / 打回 / 接续等业务规则。
- 工作流模板、已配置工作流、仓库模板文件格式。
- 黑板内容模型、产物生成、PR check-run 同步与 Issue 联动逻辑。
- 运行中节点的单连接多路复用（本次仅保证已完成节点不建连；运行中节点仍按节点建立连接）。
- `homeOverview` 聚合查询的分页重构与首页信息架构调整；其关联字段会复用本提案的批量加载能力，但分页与投影口径不在本次范围。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph Web["agent-web（React 19 + Apollo Client）"]
        CARD[工作流画布节点卡片]
        HOOK[节点活动 Hook]
        LIST[实例列表 / 已归档分组]
    end

    subgraph API["agent-api（Express + GraphQL Yoga）"]
        Q[workflow 查询 Resolver]
        PROJ[列表投影与游标分页]
        LOADERS[请求级批量加载器<br/>workspace / controller / PR / interaction / token]
        TOKEN[Token 用量聚合服务]
        MAP[实例映射层]
    end

    subgraph DB["MongoDB"]
        WI[(workflowinstances)]
        AM[(acpmessages)]
        CW[(controllerworkspaces)]
        CT[(controllers)]
        PR[(workflowprhandlers)]
        SI[(sessioninteractions)]
    end

    CARD -->|详情查询 nodes.tokenUsage| Q
    HOOK -->|仅 RUNNING/REWORK| SSE[(会话 SSE)]
    LIST -->|分页列表查询| Q
    Q --> PROJ
    Q --> MAP
    PROJ --> WI
    Q --> LOADERS
    LOADERS --> CW
    LOADERS --> CT
    LOADERS --> PR
    LOADERS --> SI
    LOADERS --> TOKEN
    TOKEN --> AM
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript（strict）、Apollo Client v4 | 沿用现有栈；仅调整连接策略与列表分页交互 |
| API | Express 5 + GraphQL Yoga | 沿用现有栈；新增请求级批量加载器 |
| 数据访问 | Mongoose 9 + MongoDB | 新增游标分页索引（`createdAt,_id`）与 `AcpMessage` 部分索引；不新增集合 |
| 批量加载 | `dataloader`（请求级实例） | 标准化的批处理 + 去重 + 请求内缓存；不跨请求共享 |
| 实时 | 现有会话 SSE | 仅运行中 / 返工中节点使用，不新增通道 |
| 可观测性 | pino + OpenTelemetry | 记录批量大小与耗时，不逐项打日志 |

### 2.3 模块划分

```mermaid
graph LR
    C[workflow 契约] --> R[workflow Resolver]
    R --> S[WorkflowInstanceService]
    R --> L[请求级 Loader 集合]
    R --> T[TokenUsageService]
    S --> M[(workflowinstances)]
    L --> M
    L --> CW[(controllerworkspaces)]
    L --> CT[(controllers)]
    L --> PR[(workflowprhandlers)]
    L --> SI[(sessioninteractions)]
    T --> AM[(acpmessages)]
    R --> W[agent-web 查询/类型]
    W --> UI[画布节点卡片 / 实例列表]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| workflow 契约 | 描述节点 Token 摘要与列表分页返回形态 | `WorkflowNode.tokenUsage`、`WorkflowInstanceConnection` |
| 列表分页与投影 | 解析游标、限制页大小、按选择裁剪重型字段 | 稳定排序 `createdAt DESC, _id DESC`、重型字段排除投影 |
| 请求级批量加载器 | 按请求聚合 workspace/controller/PR/interaction/token 的批量查询 | DataLoader、闭包绑定当前请求身份、单次 `$in` |
| Token 用量聚合 | 读取每个已完成节点会话的最新用量 | `usage_update` 最新值、部分索引、单次聚合 |
| 节点活动 Hook 与卡片 | 连接只跟随运行中状态，已完成节点读摘要 | 连接生命周期、已完成节点零连接、Token 回退 |
| 实例列表 UI | 首屏 + 加载更多、已归档分组分页 | 不重复追加、失败保留已加载内容 |

## 3. API 契约设计

### 3.1 GraphQL Schema 变更

#### 3.1.1 节点 Token 摘要

```graphql
type WorkflowNode {
  # ...既有字段不变

  # 节点主会话最近一次 usage_update.used；
  # 仅 AI 节点、状态为 DONE 且存在会话时有值；非 AI、未完成、无会话、无用量记录为 null。
  # 只读派生字段，不落库，不参与节点状态机。
  tokenUsage: Int
}
```

语义约定：

- 只取主会话流（`subagentId=null`）的用量，避免把子会话用量混入节点总量。
- 返回值为「最近一次用量事件的使用量」，与既有画布展示口径一致（前端仅展示该数值）。
- 仅在实例详情查询中选择该字段时解析；运行中 / 未完成节点不触发聚合（返回 null），由实时连接负责动态展示。
- 该字段不可写入，不进入任何 Input 类型。

#### 3.1.2 实例列表分页

```graphql
type WorkflowInstanceConnection {
  # 当前页实例，按 updated/created 既有口径倒序（与现状一致）
  items: [WorkflowInstance!]!
  # 下一页游标；null = 没有更多
  nextCursor: String
  # 是否还有下一页
  hasNextPage: Boolean!
}

type Query {
  # workspaceId / controllerId 均可选：都不传 = 当前用户全部实例；二者同传取交集
  # archived 缺省/false 返回活跃实例；true 返回已归档实例
  # first：页大小，缺省 20，允许 1~100；越界返回 BAD_USER_INPUT
  # after：不透明游标；缺省取第一页；非法游标返回 BAD_USER_INPUT
  workflowInstances(
    workspaceId: ID
    controllerId: ID
    archived: Boolean
    first: Int = 20
    after: String
  ): WorkflowInstanceConnection!
}
```

分页语义：

- **排序**：`createdAt DESC, _id DESC`；`_id` 作为同一时间戳的稳定次序键。游标包含 `(createdAt, _id)`，服务端反解后使用「小于游标」的条件取下一页，避免 offset 在数据插入/归档时产生重复或漏项。
- **游标**：Base64URL 编码的 JSON 结构，内容仅含实例时间与 id；游标不携带身份信息，不能作为越权凭证，所有查询仍在当前请求的可见集内执行。
- **页大小**：缺省 20，最小 1，最大 100；越界不静默截断，返回 `BAD_USER_INPUT`，避免客户端误以为已取全量。
- **`hasNextPage`**：服务端多取一条判断；`nextCursor` 取当前页最后一条。`items` 长度不会超过 `first`。
- **筛选**：`archived` 缺省 / false 仅活跃实例；true 仅已归档实例；与现状一致。`workspaceId` / `controllerId` / 租户与工作区可见性规则不变。
- **兼容性**：`workflowInstances` 由数组变为连接对象，属于契约破坏性变更；仓库内消费方包括 agent-web 的实例列表查询，以及 `tests/api/src/agent-api/` 下直接以数组形式消费该字段的 `home.test.ts`、`workflow-blackboard.test.ts`、`workflow-continuation.test.ts` 等 API 测试。需在同一变更中同步更新查询、生成类型、页面调用与测试断言。无外部公开客户端依赖该字段。

#### 3.1.3 列表重型字段投影

`WorkflowInstance` 类型保持不变，详情查询能力不变。列表解析器采用**重型字段排除投影**：默认保留实例的轻量字段与 `nodes` 子文档，只排除未选择的大文本字段；只有当客户端显式选择对应字段时才将其保留。

| 字段 | 列表默认 | 说明 |
|------|---------|------|
| `blackboard` / `blackboardTrash` / `blackboardUpdatedAt` | 排除 | 未选择时不读取、不传输 |
| `additionalPrompts` | 排除 | 列表无展示需求 |
| `nodes.prompts` | 排除 | 只排除提示词正文，节点其余轻量字段保留 |
| `nodes` 的标识、类型、名称、状态、阶段、`sessionId` 等轻量字段 | 保留 | 列表状态、派生字段与筛选需要 |
| `workspace` / `controller` / `pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason` | 按选择解析 | 批量加载，不进入实例主查询 |

**派生字段对 `nodes` 的强制依赖**（排除投影天然保留，不依赖客户端是否显式选择 `nodes`）：

| 派生字段 | 依赖的实例字段 | 缺失时的错误表现 |
|---------|---------------|-----------------|
| `pullRequestLinks` | `nodes.id`、`nodes.name`（映射 `nodeId → nodeName`） | 节点名静默为 null |
| `pendingInteractionSessionIds` | `nodes.sessionId` | 待处理集合静默为空 |
| `unavailableReason` | `controllerId` | 误判为控制器已删除 |

投影只作用于列表分页解析器；详情、实例化、变更返回等路径仍读取完整实例文档。投影为服务端策略，不接受客户端传入字段清单。排除投影的默认行为是「保留全部轻量字段 + 排除指定重型字段」，因此不会因为客户端未显式选择 `nodes` 而让上述派生字段失去输入。

### 3.2 错误码与错误语义

| 场景 | 错误 | 说明 |
|------|------|------|
| 未登录访问 | 既有 `Not authenticated` | 不变 |
| `first < 1` 或 `first > 100` | `BAD_USER_INPUT`：`first must be between 1 and 100` | 不静默截断 |
| `after` 非法 / 无法解码 / 结构不合法 | `BAD_USER_INPUT`：`invalid cursor` | 不回退为全量列表 |
| 实例不存在或无权限 | 既有详情语义 | 列表只返回可见集，不泄露存在性 |
| 单个关联批量查询失败 | 关联字段降级（null / 空数组），记录 warn 日志 | 实例主体仍返回；不因关联信息失败整页报错 |
| Token 聚合失败 | `tokenUsage` 返回 null，记录 warn 日志 | 不阻断实例详情 |

### 3.3 鉴权与多租户边界

- 列表查询继续使用既有 `actorFilter` / 租户作用域 / 工作区作用域：有请求工作区上下文时由插件注入可见集，无上下文时回退 `userId`。
- 请求级批量加载器在 GraphQL context 创建时构造，闭包绑定当前 `userId`、租户与工作区上下文；**不跨请求复用**，不放入进程级单例，避免身份与缓存串用。
- 批量查询只接收当前页实例的 id 集合；workspace / controller 的批量取数沿用既有可见性口径，返回不可见项为 null。
- `WorkflowNode.tokenUsage` 只对当前请求已授权的实例节点解析；会话 id 来自实例节点快照，不接受客户端直接传入会话 id。
- 游标仅包含排序键，不包含用户、租户或工作区标识；即使被篡改，也只会在当前请求的可见集内偏移，不会扩大权限。
- 新增的 `AcpMessage` 索引不改变访问控制；`acpmessages` 仍无 userId/tenantId，只通过会话归属鉴权。

### 3.4 事件与实时通道

- 不新增 GraphQL 订阅、Redis 通道或 SSE 事件。
- 画布减少的是「已完成节点的短连历史拉取」；运行中节点的既有 SSE 协议、事件名与鉴权不变。
- 实例列表分页为纯查询变更，不引入新的领域事件。

## 4. 数据模型

### 4.1 WorkflowInstance / WorkflowNode

**不新增持久化字段**：`WorkflowNode.tokenUsage` 为读取时派生字段，不写入 `workflowinstances`。

理由：

- 节点完成时快照需要改动引擎完成路径，并为存量实例补数；读取时聚合可以同时覆盖新老实例。
- 用量摘要是可重算的只读投影，不进入节点状态机，不参与推进判定，持久化会引入双事实源。
- 详情页 5s 轮询场景下，单个实例的聚合查询可通过部分索引收敛到少量用量文档，成本可控。

`WorkflowInstance` 字段不变；分页排序必须由含 `_id:-1` 尾部键的索引覆盖：

- 既有列表索引 `{userId, archivedAt, createdAt}`、`{userId, controllerId, archivedAt, createdAt}`、`{userId, workspaceId, createdAt}` 缺少 `_id:-1`，无法支持 `(createdAt DESC, _id DESC)`，会退化为全量扫描 + 内存 SORT；实现方案需新增分页索引与迁移。
- 需要覆盖 `tenantId+userId`（无请求工作区上下文）与 `resourceWorkspaceId`（真实用户请求由 workspace-scope 注入）两种归属前缀，并覆盖全量/归档、`workspaceId`、`controllerId` 三类筛选；归档 true 使用 `archivedAt:$type=date` partial 索引，避免范围键破坏 `createdAt,_id` 排序。具体索引清单与迁移编号见实现方案。
- 游标 `_id` 不再是纯次序键，而是索引尾部键的一部分；不新增持久化字段。

### 4.2 AcpMessage 用量事件索引

`usage_update` 以 `AcpMessage` 的 `type='text'` 落库，`content` 为对象：

```json
{
  "sessionUpdate": "usage_update",
  "used": 12345,
  "size": 200000
}
```

Token 摘要的读取口径为：**同一会话主会话流中最新一条 `usage_update` 的 `used`**。

为把这个查询从「按会话扫描全部消息」收敛为「只扫描用量事件并按会话有序取最新」，在 `acpmessages` 上新增复合部分索引：

```text
{ sessionId: 1, _id: -1 }
partialFilterExpression: {
  "content.sessionUpdate": "usage_update"
}
```

- **键序与查询对齐**：`sessionId` 前缀匹配 `$match: { sessionId: { $in: [...] } }`，`_id: -1` 提供每个会话内部的倒序；聚合按 `{ sessionId: 1, _id: -1 }` 排序后分组，可直接按索引序扫描，避免长会话下对全部用量文档做内存排序。
- **部分索引只覆盖用量事件**：索引体积远小于全量消息索引；查询的 `$match` 显式包含 `content.sessionUpdate='usage_update'` 以命中部分索引。
- **存量文档兼容**：`partialFilterExpression` 不再包含 `subagentId` 条件。`subagentId` 的过滤移动到 `$match`：`{ subagentId: null }` 同时匹配显式 `null` 与字段缺失的历史文档（#681 之前落库），避免存量主会话用量被漏索引或漏查。
- agent-api 与 controller-api 的 `AcpMessage` 模型均声明该索引以保持开发环境一致；模型声明必须显式固定名 `acp_usage_session_id_desc`，与迁移一致，避免 autoIndex 重启 IndexOptionsConflict；生产环境 `autoIndex=false`，由迁移创建索引（具体迁移编号与文件由实现方案节点给出）。
- 查询使用单次聚合：按会话集合 + 用量事件 + 主会话流过滤 → 按 `{ sessionId, _id }` 倒序 → 按 `sessionId` 分组取首条 `content.used`；无用量记录的会话返回 null。伪代码如下：

```text
$match: { sessionId: { $in: ids }, "content.sessionUpdate": "usage_update", subagentId: null }
$sort:  { sessionId: 1, _id: -1 }
$group: { _id: "$sessionId", used: { $first: "$content.used" } }
```

### 4.3 缓存设计

| 缓存 | 位置 | 生命周期 | 说明 |
|------|------|---------|------|
| DataLoader 缓存 | GraphQL 请求级 context | 单次请求 | workspace / controller / PR / interaction / token 的批内去重与请求内复用 |
| 实例列表 | 无服务端缓存 | — | 分页结果不缓存，避免归档/状态变化后的陈旧数据；前端由 Apollo 管理请求缓存 |
| Token 用量 | 无 Redis / 进程缓存 | — | 只读派生值，请求内缓存即可；避免跨租户或跨请求串用 |

不引入全局 Token 用量缓存：用量会随会话推进变化，且节点会话归属需要按请求上下文校验；部分索引 + 单次聚合已能满足详情轮询成本。

## 5. 技术实现方案（设计层）

> 本节只描述机制与设计约束，不展开任务拆解、实现步骤或文件级改动；实现顺序与验证编排由下游「实现方案」节点负责。

### 5.1 核心流程

#### 5.1.1 打开画布与已完成节点 Token

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant G as GraphQL
    participant L as 请求级 Loader
    participant M as MongoDB

    U->>W: 打开工作流实例
    W->>G: workflowInstance(id)（选择 nodes.tokenUsage）
    G->>M: 读取实例文档（含节点快照）
    G->>L: 批量请求已完成 AI 节点 sessionId 的用量
    L->>M: acpmessages 单次聚合（usage_update 部分索引）
    M-->>L: sessionId → used
    L-->>G: 节点 tokenUsage
    G-->>W: 实例 + 节点 Token 摘要
    W->>W: 已完成节点直接渲染 Token，不建立 SSE
```

#### 5.1.2 运行中节点的连接生命周期

```mermaid
stateDiagram-v2
    [*] --> NoConnection: 节点非 RUNNING/REWORK
    NoConnection --> Streaming: 状态变为 RUNNING/REWORK
    Streaming --> Streaming: 实时动态/用量事件
    Streaming --> NoConnection: 变为 DONE/REJECT/FAILED/RETRY_FAILED
    NoConnection --> Streaming: 再次进入 RUNNING/REWORK
```

- 连接条件收敛为「AI 节点 && 状态 ∈ {RUNNING, REWORK} && 有 sessionId」。
- 已完成节点不再使用「短连拉历史」模式；历史用量改由详情摘要提供。
- 节点从运行中变为已完成时，前端保留连接期间捕获的最后 Token 值作为过渡显示，随后以详情摘要为准；不出现空白闪烁。

#### 5.1.3 列表分页与批量补数

```mermaid
sequenceDiagram
    participant W as agent-web
    participant G as GraphQL
    participant S as 实例服务
    participant L as 请求级 Loader
    participant M as MongoDB

    W->>G: workflowInstances(first, after, filters)
    G->>G: 校验 first / 解码 after
    G->>S: 分页查询（投影 + first+1）
    S->>M: workflowinstances 查询
    M-->>S: 当前页实例（轻量字段）
    G->>L: 批量请求 workspace / controller / PR / interaction
    L->>M: 各类 $in 批量查询（每类最多一次）
    M-->>L: 结果按 id 分组
    L-->>G: 关联字段
    G-->>W: items + nextCursor + hasNextPage
```

### 5.2 关键设计点

#### 5.2.1 节点 Token 用量解析

- **解析时机**：`WorkflowNode.tokenUsage` 字段级解析；仅当父节点为 AI、状态为 `DONE` 且存在 `sessionId` 时进入批量队列，其余直接返回 null。
- **批量粒度**：同一请求内所有被选择的节点会话 id 合并为一次聚合；详情查询通常是单实例多节点，首页 / 列表若选择该字段也可跨实例合并。
- **数据来源**：`acpmessages` 中该会话主会话流最新一条 `usage_update.used`；不读取会话最近 25 条消息窗口，避免长会话取不到用量。聚合按 `{ sessionId: 1, _id: -1 }` 有序扫描并分组，`subagentId: null` 在 `$match` 中过滤（兼容字段缺失的存量文档）。
- **索引命中**：查询包含 `content.sessionUpdate='usage_update'`，命中 `{ sessionId: 1, _id: -1 }` 部分索引；不会对全量消息做扫描或全局排序。
- **错误处理**：聚合失败只让该字段为 null 并记录 warn 日志；详情与画布其余信息正常返回。

#### 5.2.2 前端连接策略

- 节点活动 Hook 只保留「运行中」一种连接意图：传入的会话 id 仅在 `active=true` 时生效；删除「首屏快照短连」模式及其 history / error 断开分支。
- 节点卡片不再根据「首屏是否为 DONE」创建快照连接；Token 展示来源改为「详情摘要优先、已捕获值兜底」。
- 运行时同时连接数由「已完成节点数 + 运行中节点数」降为「运行中节点数」，典型场景为 0～2 条。
- 节点状态变化由既有实例详情轮询驱动；不新增前端轮询或全局连接。

#### 5.2.3 游标分页

- 服务端将 `(createdAt, _id)` 编码为 Base64URL 游标；解码后以 `$or` 组合「createdAt 更早」或「createdAt 相同且 _id 更小」的条件。
- 查询取 `first + 1` 条，返回前 `first` 条并据多出的一条设置 `hasNextPage`；`nextCursor` 取当前页最后一条。
- `first` 越界与游标非法显式报错；不使用 offset，避免归档/新建造成跨页重复。
- 已归档与活跃列表使用同一分页实现，仅 `archived` 过滤不同；切换分组时游标重置。

#### 5.2.4 重型字段排除投影

- 列表解析器从 GraphQL `info` 递归收集被选中的字段（含 inline fragment 与命名 fragment），但**不构造白名单**，而是构造排除投影：默认保留实例全部轻量字段与 `nodes`，仅排除未选择的重型字段。
- 默认排除：`blackboard`、`blackboardTrash`、`blackboardUpdatedAt`、`additionalPrompts`、`nodes.prompts`。
- 当客户端显式选择上述字段时，投影不再排除对应路径，保证契约能力不被破坏；常规列表操作不会选择它们。
- **派生字段安全**：`nodes`（除 `nodes.prompts`）始终保留，因此 `pullRequestLinks` 可继续用 `nodes.id/name` 映射节点名、`pendingInteractionSessionIds` 可继续提取 `nodes.sessionId`、`unavailableReason` 可读取 `controllerId`；不依赖客户端是否显式选择 `nodes`，避免静默空值。
- 若某个重型字段被选择，其排除项才会移除；不会出现「轻量字段因未显式选择而丢失」的情况。
- 投影只用于实例集合查询；`workflowInstance(id)` 详情查询保持完整读取。
- `mapInstance` 继续做归一化，但列表路径拿到的文档已不含重型字段，映射成本随响应体同步下降。

#### 5.2.5 请求级批量加载

| 加载器 | 键 | 批处理方式 | 失败降级 |
|--------|----|-----------|---------|
| workspace | 项目工作区 id | 单次 `$in` + 可见性过滤，按 id 分组 | 缺失 → null |
| controller | 控制器 id | 单次 `$in` + 可见性过滤，按 id 分组 | 缺失 → null |
| PR links | 实例 id | 单次 `$in`（workflowprhandlers），按实例分组 | 失败 → 空数组 + warn |
| pending interaction | 会话 id | 单次 `findPendingBySessionIds`（会话 id 并集），按实例节点回填 | 失败 → 空数组 + warn |
| token usage | 会话 id | `acpmessages` 单次聚合，按会话分组 | 失败 → null + warn |

- DataLoader 实例在 GraphQL context 创建时构造，**每请求新建**；不放入模块级单例，避免跨用户/工作区串用缓存。
- 同一请求内相同 id 自动去重；同页多个实例共享同一控制器 / 工作区只发一次查询。
- `unavailableReason` 与 `controller` 复用同一控制器批量结果：实例可见性与控制器可见性使用同一套作用域，控制器不可见时对该请求等价于不可用；无工作区上下文时二者同样按 `userId` 过滤。这样列表最坏情况为「实例查询 + 4 类关联批量查询」共 5 次数据库查询，与页大小无关。
- 关联批量失败不阻断列表主体：加载器捕获单批错误，记录带 `component` / 批量大小的 warn 日志并返回 null / 空；实例主查询错误仍按既有错误语义返回。

#### 5.2.6 分页与关联信息的一致性

- 同页实例的关联信息在一次请求内基于同一批 id 读取，避免逐条读取时的时间差。
- 关联资源在分页过程中被删除时，字段降级为 null / 空，不影响后续页。
- 分页只保证「已加载项」稳定；实例在翻页期间被归档 / 取消归档时，允许在刷新或重新进入后归位，不承诺跨页实时重排。
- 列表响应不携带黑板内容，详情页仍从同一实例文档读取完整黑板，二者口径一致。

### 5.3 风险与应对

| 风险 | 影响 | 应对 |
|------|------|------|
| `usage_update` 聚合在长会话上变慢 | 详情页 Token 展示延迟 | `{sessionId:1,_id:-1}` 复合部分索引只覆盖用量事件，聚合按索引序分组；失败降级 null |
| 破坏性契约变更影响其他客户端 | 旧查询返回形态不兼容 | 同步更新 agent-web 与 `tests/api` 的 home / workflow 测试；无外部公开客户端 |
| 投影误伤派生字段依赖 | `pullRequestLinks` / `pendingInteractionSessionIds` 静默为空 | 采用重型字段排除投影，`nodes` 默认保留；对 `nodes.id/name/sessionId` 建依赖表并在测试中断言 |
| DataLoader 误做成全局单例 | 跨用户数据泄露 | context 内创建、闭包绑定请求身份；代码评审与单测覆盖 |
| 批量加载器失败拖垮列表 | 列表不可用 | 单类关联失败降级为空/null 并记 warn，实例主体独立 |
| 游标在并发写入下重复/漏项 | 分页体验差 | 以 `(createdAt,_id)` 稳定游标替代 offset；空闲写入不影响已加载项 |
| 前端状态切换时连接未释放 | 连接泄漏 | Hook 以 `active` 为唯一建连条件；状态离开 RUNNING/REWORK 即断连 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 已完成节点 Token 来源 | 继续短连 SSE 拉历史 | 实例查询批量聚合 / 完成时快照 | 实例查询批量聚合 | 消除连接风暴；覆盖存量与长会话；不引入第二事实源 |
| Token 是否落库 | 节点完成时写 `tokenUsage` | 读取时派生 | 读取时派生 | 不改引擎写路径；存量实例即时生效；用量可重算 |
| 列表分页方式 | offset + limit | `(createdAt,_id)` 游标 | 游标分页 | 归档/新建并发下不重复、不漏项 |
| 列表返回形态 | 继续数组、附加 limit | 连接对象 | 连接对象 | 明确 `nextCursor` / `hasNextPage`，避免客户端猜测 |
| 列表重型字段处理 | 全量读取后前端不展示 | 纯白名单投影 / 重型字段排除投影 | 重型字段排除投影 | 从数据库与网络两层消除黑板/提示词放大，同时保留 `nodes` 等派生字段依赖，避免静默空值 |
| 关联字段批处理 | 请求级 Promise Map 手工去重 | DataLoader | DataLoader | 标准批处理、去重与请求缓存；边界清晰 |
| 运行中节点连接 | 单节点多路复用 | 每节点一条 | 每节点一条 | 运行中节点通常 0～2 个；多路复用改造成本高，先解决风暴主因 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `dataloader` | 新增运行时依赖；请求级实例化，不跨请求共享 |
| 依赖 | MongoDB 部分索引 | `acpmessages` 用量事件索引；生产由迁移创建 |
| 依赖 | GraphQL Codegen | `workflowInstances` 返回形态变化需重新生成 agent-web 类型 |
| 约束 | 单仓库消费方 | `workflowInstances` 破坏性变更仅 agent-web 使用，前后端同版本发布 |
| 约束 | 现有状态机不变 | 本次不新增节点状态、不调整推进与重试逻辑 |
| 约束 | 索引双模型一致 | agent-api 与 controller-api 的 AcpMessage 索引声明需保持一致 |
| 约束 | 不新增全局缓存 | 避免 Token / 关联信息跨请求陈旧与租户串用 |

## 7. 项目结构

本次不新增业务目录，模块落位如下（具体文件与改动清单由实现方案节点给出）：

```text
contracts/                         # GraphQL 契约：节点 Token 摘要、列表连接与分页参数
servers/agent-api/src/graphql/     # schema / resolver / 请求级 loader 装配
servers/agent-api/src/services/    # 实例分页与投影、Token 用量聚合、关联批量取数
servers/agent-api/src/models/      # AcpMessage 部分索引声明
servers/agent-api/src/migrations/  # 生产环境索引迁移（编号由实现方案确定）
apps/agent-web/src/graphql/        # 列表查询与生成类型
apps/agent-web/src/hooks/          # 节点活动连接策略
apps/agent-web/src/components/     # 画布节点卡片、侧边栏已归档分组
tests/api/                         # 直接消费 workflowInstances 的 home / workflow API 测试断言同步
```

## 8. 测试策略

本节点只定义验证维度，测试矩阵、用例清单与执行编排由下游「实现方案」节点展开：

- **契约层**：`workflowInstances` 分页参数、连接返回形态、`WorkflowNode.tokenUsage` 类型与生成类型一致。
- **后端行为层**：分页边界（首/末/空/非法游标/越界页大小）、重型字段排除投影、批量加载器单次批处理与请求级隔离、Token 聚合取最新主会话用量（含 `subagentId` 缺失的存量文档）。
- **契约与测试同步层**：`tests/api` 下 `home.test.ts`、`workflow-blackboard.test.ts`、`workflow-continuation.test.ts` 等直接消费 `workflowInstances` 数组的断言改为读取 `items`，并覆盖 `nextCursor` / `hasNextPage`。
- **前端行为层**：已完成节点首屏不建连、运行中节点建连、状态结束断连、Token 回退与展示；列表加载更多、失败保留、归档分组重复展开。
- **集成层**：50 个实例列表的查询次数为常数级；含 10 个已完成节点的画布不产生额外实时连接；长会话 Token 可展示。
- **回归层**：节点状态机、审批、打回、接续、归档、删除、权限与详情黑板展示无回归。

## 9. 非功能需求

### 9.1 性能

| 指标 | 目标 |
|------|------|
| 已完成节点额外实时连接 | 0（画布首屏与后续轮询均不创建） |
| 运行中节点实时连接 | 每个 RUNNING/REWORK AI 节点最多 1 条，状态结束即释放 |
| 列表数据库查询次数 | 与页大小无关，最坏 5 次（实例查询 + 4 类关联批量） |
| 列表默认页大小 | 20，允许 1~100 |
| 列表响应体 | 不含黑板 / 黑板垃圾桶 / 追加提示词 / 节点提示词正文 |
| Token 聚合 | 详情请求内单次批量聚合，命中用量事件部分索引 |

### 9.2 安全

- 批量加载器按请求创建并绑定当前身份与工作区上下文，禁止跨请求共享。
- 列表与 Token 字段均沿用现有归属 / 租户 / 工作区校验；不新增绕过路径。
- 游标为不透明排序键，不包含身份信息，不作为授权凭证。
- Token 用量仅是数值摘要，不包含提示词、消息正文或凭据；日志只记录批量大小与耗时，不记录会话内容。

### 9.3 可观测性

- 为列表分页与 Token 聚合增加结构化 debug/warn 日志：批量大小、耗时、降级原因；禁止逐条实例或逐条消息打日志。
- 批量加载失败记录 `component`、加载器名称、批量大小与错误对象，不记录 id 列表以外的业务内容。
- 既有 OpenTelemetry 链路保持；不新增高频 span，必要时仅在批次入口记录属性（批量条数、是否降级）。
- 索引迁移与生产索引创建纳入既有迁移可观测口径。

## 10. 验收标准

- [ ] `WorkflowNode.tokenUsage` 契约落地，已完成 AI 节点可从实例详情展示 Token，长会话用量不依赖最近消息窗口。
- [ ] 画布首屏对已完成节点不建立实时连接；运行中 / 返工中节点连接与释放符合设计。
- [ ] `workflowInstances` 支持游标分页、`nextCursor`、`hasNextPage`，非法参数返回明确错误。
- [ ] 列表默认投影不读取黑板、黑板垃圾桶、追加提示词与节点提示词正文；显式选择时仍可获取。
- [ ] 列表投影保留 `nodes` 轻量字段，`pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason` 在未显式选择 `nodes` 时仍正确。
- [ ] `usage_update` 使用 `{sessionId:1,_id:-1}` 复合部分索引；`subagentId=null` 在查询侧过滤，历史缺失字段文档仍可命中。
- [ ] 50 个实例列表的关联查询收敛为常数级（最坏 5 次数据库查询），不随实例数线性增长。
- [ ] 请求级批量加载器不跨请求共享，权限与租户边界不退化。
- [ ] 关联资源缺失 / 批量查询失败时列表主体可用，并有明确降级与日志。
- [ ] 领域模型文档已同步（`docs/knowledges/domain/60-工作流`、`50-会话与交互`、`02-上下文地图`）。
- [ ] 契约评审通过；测试矩阵、任务拆解与上线单由后续「实现方案」节点补齐。

## 11. 相关文档

- [关联 PRD：工作流画布加载性能与实例列表查询优化](../../product/draft/20261212-workflow-canvas-load-performance.md)
- [关联 Issue：Deliay/z-agent-gear#774](https://github.com/Deliay/z-agent-gear/issues/774)
- [工作流上下文概览](../../knowledges/domain/60-工作流/00-上下文概览.md)
- [工作流聚合与实体](../../knowledges/domain/60-工作流/01-聚合与实体.md)
- [会话与交互上下文概览](../../knowledges/domain/50-会话与交互/00-上下文概览.md)
- [会话与交互聚合与实体](../../knowledges/domain/50-会话与交互/01-聚合与实体.md)
- [上下文地图](../../knowledges/domain/02-上下文地图.md)
- [工程文档规范](../AGENTS.md)
- [通用开发规范](../common-rules.md)
- [后端开发规范](../backend-rules.md)
- [前端开发规范](../frontend-rules.md)
- [UI/UX 设计规范](../ui-ux-standards.md)
