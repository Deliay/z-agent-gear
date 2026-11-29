---
description: Workgroup 技术提案 —— 新增 C0-工作群组 限界上下文（workgroups/workgroupmembers/workgroupmessages/workgroupmessagereads 四集合）；三组平台 MCP（agent-workgroup-tools 拉起工作组、agent-workgroup-member-tools 成员收发消息、agent-workgroup-orchestrator-tools 创建/销毁角色）经 mcp-dispatch 本地 handler + WorkgroupScope 会话签发；agent-web 新增 /workgroups/:id 三 tab Dashboard（成员状态 / Messages / Graph 消息依赖图）
type: Permanent
---

# Workgroup（工作组） - 技术提案

**功能名称**: Workgroup 工作组编排模式
**关联 PRD**: [[../../product/draft/20261128-workgroup.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-11-28
**作者**: ZeroAsh Agent
**feat-branch**: `feat/workgroup`
**领域模型影响**: 新增 `docs/knowledges/domain/C0-工作群组/`（00-上下文概览、01-聚合与实体）；同步更新 `00-领域模型库-索引.md`、`02-上下文地图.md`、`01-通用语言-术语表.md`、`50-会话与交互`（Session 内部标记扩展）

## 1. 概述

### 1.1 背景

PRD [[../../product/draft/20261128-workgroup.md]] 定义了与「工作流」对等的第二种 Agent 编排模式 **Workgroup**：以群聊消息空间（GroupMessage）为共享工作空间，角色化多 Agent 协作，`@orchestrator` 动态创建/销毁角色，前端以 Dashboard / Messages / Graph 三视图呈现。

现状代码事实（与本提案相关的既有基建）：

- **平台 MCP 注入范式**：`servers/agent-api/src/services/session.ts` `sessionService.create` 在公共路径以 `ensure*Server` 助手装配平台 MCP（cloud-host / preview / valut / custom-tools / knowledge-base / gateway），经 `services/mcp-dispatch.ts` `dispatch()` 将平台名路由到本地 handler（如 `services/workflow/tool-handlers.ts` 的 `agent-workflow-tools`，`PLATFORM_SERVER_NAME` 常量、节点作用域）。
- **会话签发作用域**：`services/mcp-endpoint.ts` `McpEndpointService.createEndpoint` 的 JWT payload 已有 `WorkflowScope {instanceId, nodeId}` 先例，可扩展 Workgroup 作用域。
- **节点会话拉起范式**：`services/workflow/orchestrator.ts` `startNodeSessionInner` 经 `sessionService.create` 以内部标记（`workflowInstanceId`/`workflowNodeId`，不进 GraphQL input）+ `extraPromptSections` 注入节点提示词；`endNodeSession` 经 `sessionService.close(..., {suppressFallback:true, reason:...})` 关闭会话。
- **前端可复用组件**：`apps/agent-web/src/components/workflow/WorkflowGraphView.tsx`（React Flow + dagre 有向图）、`src/components/session/SessionView.tsx`（会话视图）、`src/App.tsx` 路由（`/workflows/:id` → `WorkflowInstancePage.tsx` 两栏布局先例）。
- **契约双写纪律**：`contracts/*.graphql` 与 `servers/agent-api/src/graphql/schemas|resolvers` 手写 schema 双写（见 `docs/engineering/backend-rules.md`）。

### 1.2 目标

1. 新增 **C0-工作群组** 限界上下文：Workgroup / WorkgroupMember / WorkgroupMessage / 消息已读四类聚合，承载"工作组—角色—消息"的编排语义。
2. 三组**平台 MCP**：`agent-workgroup-tools`（拉起 Workgroup）、`agent-workgroup-member-tools`（成员收发消息/状态/未读）、`agent-workgroup-orchestrator-tools`（创建/销毁角色），按角色严格装配。
3. **成员会话编排**：`@orchestrator` 与成员均以会话形态运行，复用 `sessionService.create/close` 与提示词分段注入；提示词强制"及时更新状态"纪律。
4. **契约与前端**：新增 `contracts/workgroup.graphql`（查询为主，写入口收敛在 MCP）；agent-web 新增 `/workgroups/:id` 三 tab 页面（Dashboard / Messages / Graph），左侧复用会话视图。

### 1.3 范围

**做**：上述 1~4；消息元数据与正文分离读取；未读语义；角色销毁立即停工会话；消息依赖图。
**不做（一期）**：消息编辑/删除、跨 Workgroup 互通、角色自动扩缩容、成员会话中断自动重试（区别于工作流的 interrupt-retry）、SSE 实时推送（用轮询替代）、Workgroup 模板化。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TD
    subgraph 前端
        WUI[agent-web /workgroups/:id<br/>Dashboard / Messages / Graph]
    end
    subgraph agent-api
        GQL[GraphQL workgroup 查询]
        WGS[workgroup-service<br/>工作组/角色/消息/已读]
        MCPD[mcp-dispatch 平台名路由]
        T1[agent-workgroup-tools]
        T2[agent-workgroup-member-tools]
        T3[agent-workgroup-orchestrator-tools]
        SS[sessionService<br/>会话拉起/关闭]
        MEP[McpEndpointService<br/>WorkgroupScope 签发]
    end
    subgraph 运行侧
        CAPI[controller-api]
        H[harness 会话]
    end
    DB[(MongoDB<br/>workgroups 等四集合)]

    WUI -->|GraphQL 轮询| GQL --> WGS
    H -->|MCP tools/call| MEP --> MCPD
    MCPD --> T1 & T2 & T3
    T1 & T2 & T3 --> WGS
    T1 & T3 --> SS
    SS --> CAPI --> H
    WGS --> DB
    T2 & T3 --> SS
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React + TypeScript + Vite（apps/agent-web） | 复用 SessionView / React Flow（dagre 布局） |
| 后端 | Node.js + Express + GraphQL + Mongoose（servers/agent-api） | 复用平台 MCP dispatch 与 sessionService |
| 数据库 | MongoDB | 新增 4 个集合，agent-api 唯一写方 |
| 缓存 | Redis | 沿用会话事件通道；一期不新增缓存键 |
| 其他 | MCP（平台内建服务） | 三组工具经 mcp-dispatch 本地 handler，无独立进程 |

### 2.3 模块划分

```mermaid
flowchart LR
    A[workgroup-service<br/>聚合与状态机] --> B[sessionService<br/>成员会话生命周期]
    A --> C[workgroup-tools ×3<br/>MCP 工具面]
    A --> D[GraphQL resolvers<br/>只读查询 + 归档/删除]
    B --> E[mcp-endpoint<br/>WorkgroupScope 签发]
    F[workgroup-prompts<br/>提示词分段] --> B
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| workgroup-service | 四聚合 CRUD、状态机 CAS、未读判定 | KeyedMutex 串行化同工作组写、唯一索引兜底 |
| workgroup-tools ×3 | MCP 工具面，按角色装配 | dispatch 平台名路由、scope 校验成员归属 |
| session 编排 | @orchestrator / 成员会话拉起与销毁 | 复用 `sessionService.create/close`、`extraPromptSections` |
| workgroup-prompts | 编排者/成员提示词模板 | 状态纪律（及时更新状态）单一来源 |
| agent-web 页面 | 三 tab 展示与会话切换 | 5s 轮询、React Flow 依赖图 |

## 3. API 设计

### 3.1 API 契约

新增 `contracts/workgroup.graphql`（与 `servers/agent-api/src/graphql/schemas/workflow.ts` 同口径双写）。**写入口收敛在 MCP 工具**（Agent 侧），GraphQL 以只读查询为主：

```graphql
enum WorkgroupStatus { ACTIVE ARCHIVED }
enum WorkgroupMemberKind { ORCHESTRATOR MEMBER }
enum WorkgroupMemberState { CREATING ACTIVE DESTROYED FAILED }

type Workgroup {
  id: ID!
  name: String!
  status: WorkgroupStatus!
  controllerId: ID!
  workspaceId: ID!
  createdAt: String!
  members: [WorkgroupMember!]!          # 含 orchestrator
  messages: [WorkgroupMessage!]!        # 元数据（不含正文）
}

type WorkgroupMember {
  id: ID!
  slug: String!                         # 工作组内唯一，orchestrator 恒为 "orchestrator"
  kind: WorkgroupMemberKind!
  subject: String!                      # 角色主题
  statusSubject: String                 # 当前状态·主题
  statusDescription: String             # 当前状态·描述
  state: WorkgroupMemberState!
  sessionId: ID                         # 当前会话（销毁后保留供只读回看）
  createdAt: String!
  destroyedAt: String
}

type WorkgroupMessage {
  id: ID!
  slug: String!                         # 工作组内唯一
  subject: String!
  description: String!
  sender: String!                       # 发送者角色 slug
  receivers: [String!]!                 # 接收者角色 slug；空数组 = 全员广播
  createdAt: String!
}

type WorkgroupMessageBody { id: ID!, body: String! }

extend type Query {
  workgroups: [Workgroup!]!                    # 当前用户可见
  workgroup(id: ID!): Workgroup
  workgroupMessageBody(id: ID!): WorkgroupMessageBody   # 正文按需单独取
}

extend type Mutation {
  archiveWorkgroup(id: ID!): Workgroup!        # 归档：结束全部成员会话
  deleteWorkgroup(id: ID!): Boolean!           # 软删
}
```

沿用 `contracts/agent-session.graphql` 的内部标记口径：`Session` 新增 `workgroupInstanceId` / `workgroupMemberId` 内部标记（服务层读写，**不进 GraphQL input/output**，同 `workflowInstanceId`/`workflowNodeId` 先例）。

### 3.2 内部接口（MCP 工具契约）

三组平台 MCP，命名与装配口径对齐既有平台服务（`agent-workflow-tools` 等）：

#### agent-workgroup-tools（Workgroup MCP）

装配范围：**全部会话**（公共装配，同 `agent-cloud-host-tools`）。

| 工具 | 参数 | 返回 | 语义 |
|------|------|------|------|
| `workgroup_create` | name, goal | `{workgroupId, name}` | 拉起 Workgroup：建工作组 + 默认角色 `@orchestrator`（initial_prompt=goal）并拉起其会话 |
| `workgroup_list` | — | `[{workgroupId, name, status, memberCount}]` | 列出当前用户的工作组 |

#### agent-workgroup-member-tools（WorkgroupMember MCP）

装配范围：**Workgroup 内全部会话**（orchestrator + member，经 `WorkgroupScope {workgroupId, memberSlug}` 鉴权）。

| 工具 | 参数 | 返回 | 语义 |
|------|------|------|------|
| `messages_list` | — | `[{messageId, slug, sender, subject, description, receivers}]` | 查看所有消息（仅元数据，不含正文） |
| `message_body` | messageId | `{body}` | 查看指定消息正文（仅正文），并计入已读 |
| `message_send` | slug, subject, description, body, receivers? | `{messageId, slug}` | 发送消息；receivers 空 = 全员广播；slug 工作组内唯一 |
| `status_update` | subject, description | `{ok}` | 更新自身（调用方成员）状态 |
| `messages_unread` | — | 同 `messages_list` 结构 | 获得未读消息（接收者含我或广播、且未读），返回即标记已读 |

#### agent-workgroup-orchestrator-tools（WorkgroupOrchestrator MCP）

装配范围：**仅 `@orchestrator` 会话**（`WorkgroupScope.memberSlug === 'orchestrator'` 时追加）。

| 工具 | 参数 | 返回 | 语义 |
|------|------|------|------|
| `role_create` | slug, subject, initial_prompt | `{slug}` | 创建角色并拉起其会话（initial_prompt 为首个任务）；slug 唯一 |
| `role_destroy` | slug | `{ok}` | 立即停止该角色工作并销毁其会话（会话 ended 只读回看、成员置 DESTROYED） |

## 4. 数据模型

### 4.1 数据库设计

agent-api 唯一写方；均挂租户作用域（tenantId + actorFilter 口径，见 `docs/engineering/common-rules.md`）。

#### 集合: workgroups

| 字段 | 类型 | 必填/默认 | 说明 |
|------|------|-----------|------|
| _id | ObjectId | 必填 | |
| name | String | 必填 | 名称不要求唯一 |
| tenantId / workspaceId | ObjectId | 快照 | 归属与可见性口径 |
| controllerId | ObjectId | 快照 | 成员会话运行位置 |
| agentConfig | {acpServerType, modeId, modelId, initNewWorktree} | 快照 | 成员会话统一 Agent 配置（同 AgentNodeConfig 口径） |
| status | String | ACTIVE | ACTIVE / ARCHIVED |
| orchestratorMemberId | ObjectId | 快照 | 默认角色引用 |
| createdBy | ObjectId | 快照 | 创建人 userId |
| createdAt / archivedAt / deletedAt | Date | -/-/null | 归档=结束全部会话；删除=软删 |

索引：`(tenantId, createdAt)`。

#### 集合: workgroupmembers

| 字段 | 类型 | 必填/默认 | 说明 |
|------|------|-----------|------|
| _id | ObjectId | 必填 | |
| workgroupId | ObjectId | 必填 | |
| slug | String | 必填 | 工作组内唯一；orchestrator 恒为 `orchestrator` |
| kind | String | MEMBER | ORCHESTRATOR / MEMBER |
| subject | String | 必填 | 角色主题 |
| initialPrompt | String | 必填 | 初始提示词（销毁后保留供追溯） |
| state | String | CREATING | CREATING / ACTIVE / DESTROYED / FAILED |
| sessionId | ObjectId | 可空 | 当前会话；销毁后保留只读回看 |
| statusSubject / statusDescription | String | 可空 | 当前状态（status_update 写入） |
| statusUpdatedAt | Date | 可空 | |
| createdAt / destroyedAt / failReason | Date / Date / String | -/null/null | |

索引：`unique(workgroupId, slug)`、`(workgroupId, state)`。

状态机：

```mermaid
stateDiagram-v2
    [*] --> CREATING: role_create / workgroup_create
    CREATING --> ACTIVE: 会话拉起成功
    CREATING --> FAILED: 会话拉起失败
    ACTIVE --> DESTROYED: role_destroy（关会话）
    FAILED --> DESTROYED: role_destroy
    DESTROYED --> [*]
```

#### 集合: workgroupmessages

| 字段 | 类型 | 必填/默认 | 说明 |
|------|------|-----------|------|
| _id | ObjectId | 必填 | |
| workgroupId | ObjectId | 必填 | |
| slug | String | 必填 | 工作组内唯一，消息标识 |
| subject / description / body | String | 必填 | 主题 / 描述 / 正文 |
| senderSlug | String | 快照 | 发送者角色 slug |
| receiverSlugs | [String] | 默认 [] | 空 = 全员广播 |
| createdAt | Date | 必填 | 追加式，不可变 |

索引：`unique(workgroupId, slug)`、`(workgroupId, createdAt)`。

#### 集合: workgroupmessagereads

| 字段 | 类型 | 必填/默认 | 说明 |
|------|------|-----------|------|
| _id | ObjectId | 必填 | |
| workgroupId / messageId / memberSlug | ObjectId / ObjectId / String | 必填 | |
| readAt | Date | 必填 | |

索引：`unique(messageId, memberSlug)`。

### 4.2 缓存设计

一期无新增缓存键；前端以 5s 轮询刷新（复用既有轮询模式，如 `homeOverview`）。消息正文单独取数，不进列表查询。

## 5. 技术实现方案

### 5.1 核心流程

#### 拉起 Workgroup 与创建/销毁角色

```mermaid
sequenceDiagram
    participant H as harness(任意会话)
    participant T as agent-workgroup-tools
    participant W as workgroup-service
    participant S as sessionService
    participant O as @orchestrator 会话

    H->>T: workgroup_create(name, goal)
    T->>W: 建 workgroups + orchestrator 成员(CREATING)
    W->>S: create(...extraPromptSections=编排者提示词)
    S-->>W: orchestrator sessionId
    W-->>T: 成员 ACTIVE
    T-->>H: {workgroupId, name}

    O->>T2: role_create(slug, subject, initial_prompt)
    T2->>W: 成员(CREATING, slug 唯一校验)
    W->>S: create(...extraPromptSections=成员提示词)
    alt 会话拉起成功
        W-->>T2: ACTIVE → {slug}
    else 失败
        W-->>T2: FAILED（保留成员行供排查）
    end

    O->>T3: role_destroy(slug)
    T3->>W: CAS ACTIVE→DESTROYED
    W->>S: close(sessionId, suppressFallback, reason=workgroup_role_destroy)
    W-->>T3: {ok}
```

#### 消息发送与未读

```mermaid
sequenceDiagram
    participant A as 成员 A 会话
    participant M as agent-workgroup-member-tools
    participant W as workgroup-service
    participant B as 成员 B 会话

    A->>M: message_send(slug, subject, description, body, receivers)
    M->>W: 校验 slug 唯一 → 写 workgroupmessages
    W-->>M: {messageId, slug}
    B->>M: messages_unread()
    M->>W: 查 receiverSlugs 含 B 或广播 且无已读记录
    W-->>M: 元数据列表 + 写 workgroupmessagereads
    B->>M: message_body(messageId)
    M->>W: 读 body + 记已读
    W-->>M: {body}
```

### 5.2 关键实现点

#### 实现点 1: 三组 MCP 的装配与鉴权

- **描述**：`services/mcp-dispatch.ts` 注册三个平台名 handler（对齐 `workflow/tool-handlers.ts` 的 `PLATFORM_SERVER_NAME` 范式）；`sessionService.create` 在公共路径 `ensureWorkgroupTools`（全部会话），当会话带 `workgroupMemberId` 标记时追加 `agent-workgroup-member-tools`，且仅 `memberSlug==='orchestrator'` 追加 `agent-workgroup-orchestrator-tools`。
- **技术细节**：`mcp-endpoint.ts` JWT payload 扩展 `WorkgroupScope {workgroupId, memberSlug}`（与 `WorkflowScope` 并列）；handler 内先校验 scope 归属（消息/角色操作限定本工作组、`status_update` 仅能改自己、`role_*` 仅 orchestrator），再调 workgroup-service。
- **风险点**：平台名注册与 `ensure*Server` 去重清单（`$nin` 排除可选列表）需同步，避免出现在用户可选 MCP 列表。

#### 实现点 2: 成员会话编排与提示词纪律

- **描述**：`@orchestrator` / 成员会话复用 `sessionService.create`（同 `orchestrator.ts` `startNodeSessionInner` 范式）：内部标记 `workgroupInstanceId`/`workgroupMemberId`、agentConfig 快照、`extraPromptSections` 注入提示词分段。
- **技术细节**：新增 `services/workgroup/workgroup-prompts.ts` 单一来源：编排者提示词（目标、`role_create/role_destroy` 使用指引、**及时更新状态**要求、消息协作纪律）与成员提示词（角色主题、initial_prompt、`WorkgroupMember` 五能力使用指引、**及时更新状态**要求、未读轮询纪律）。`role_destroy` 走 `sessionService.close(..., {suppressFallback:true, reason:'workgroup_role_destroy'})`，会话 ended 保留只读回看。
- **风险点**：成员会话拉起失败置 `FAILED` 并保留行（不静默删除），提示词中引导 orchestrator 观察 Dashboard 后重建。

#### 实现点 3: 未读语义与消息不可变

- **描述**：未读 = `receiverSlugs` 含本人 slug（或空数组广播）且 `workgroupmessagereads` 无 `(messageId, memberSlug)` 记录；`messages_unread` 返回即批量写已读，`message_body` 记单条已读。消息追加式不可变（无 update/delete 服务入口）。
- **风险点**：广播消息对全员各记一条已读行，消息量大时写放大；一期量级（数百条）可接受，不做聚合优化。

#### 实现点 4: 前端三 tab 页面

- **描述**：`src/pages/WorkgroupPage.tsx`（路由 `/workgroups/:id`）：左栏复用 `SessionView`（默认 `@orchestrator` 会话，点击成员切换 `sessionId`）；右栏 `WorkgroupDashboardTab`（成员列表含状态，行点击切换会话）、`WorkgroupMessagesTab`（元数据列表 + 展开取正文）、`WorkgroupGraphTab`（React Flow：节点=角色，消息 Sender→Receiver 画有向边，广播对每个接收者各一条边，边标注主题）。
- **技术细节**：GraphQL hooks `src/graphql/workgroup.ts`，`useQuery` `pollInterval: 5000`；侧边栏新增「工作组」分组（列表点击进入）；布局对齐 `WorkflowInstancePage` 的两栏网格。
- **风险点**：Graph 边数 = Σ(消息 × 接收者)，数百消息量级需聚合同向边（计数徽标）防视觉过载。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 发送消息参数中 slug 的语义 | 消息标识（工作组内唯一） | 发送者标识 | **A，消息标识** | 需求同时存在 Sender/接收者模型；接收者（Receivers）是 Graph 依赖边的唯一来源，发送时以 `receivers` 参数补齐（空=广播）——需求原文参数未列 receivers，此处显式补齐，**列为评审点** |
| 销毁角色的会话处置 | close（ended 只读回看） | delete 物理删除 | **A** | PRD 3.5 要求历史会话可回看；与工作流 `endNodeSession` 口径一致 |
| 未读转已读时机 | 拉取未读即批量已读 + 看正文记单条 | 仅显式确认 | **A** | 与 IM 直觉一致，实现最小；"未读"服务 orchestrator 的增量感知而非待办队列 |
| 实时性方案 | 5s 轮询 | 新增 SSE 通道 | **A** | 一期消息/状态量级小；复用既有轮询模式，零新推送基建（SSE 列为二期） |
| 领域归属 | 新增 C0-工作群组 限界上下文 | 并入 60-工作流 | **A** | Workgroup 与工作流是对等编排模式（PRD 明示），聚合/状态机完全不同，混入会污染 60 的节点图语义 |
| MCP 装配 | 三个独立平台服务 | 单服务多工具 | **A** | 与需求三组能力（Workgroup/Member/Orchestrator）一一对应，装配边界（全员/成员/orchestrator）天然清晰 |
| 成员会话工作区 | 沿用工作组绑定的 controller+agentConfig 快照 | 每角色独立配置 | **A** | 需求未要求角色异构；`initNewWorktree` 沿用 agentConfig 语义，二期再考虑逐角色配置 |
| 消息可变性 | 追加式不可变 | 可编辑删除 | **A** | PRD 一期约束；追溯性与 Graph 稳定性 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `sessionService.create/close`、`mcp-dispatch`、`mcp-endpoint` | 既有基建，零协议改动 |
| 依赖 | React Flow + dagre（agent-web 已有） | Graph tab 复用 |
| 约束 | 集合唯一写方 = agent-api | 见 common-rules 跨上下文口径 |
| 约束 | 状态迁移一律 CAS | `role_destroy`/归档 |
| 约束 | Session 内部标记不进 GraphQL | 同 workflow 标记口径 |
| 约束 | 平台 MCP 不出现在用户可选 MCP 列表 | `$nin` 排除清单同步 |

## 7. 项目结构

```
contracts/
  workgroup.graphql                          # 新增：查询/归档契约
servers/agent-api/
  src/models/workgroup.ts                    # 新增：workgroups
  src/models/workgroup-member.ts             # 新增：workgroupmembers
  src/models/workgroup-message.ts            # 新增：workgroupmessages + reads
  src/services/workgroup/
    service.ts                               # 新增：聚合与状态机（CAS、唯一校验、未读）
    tool-handlers.ts                         # 新增：agent-workgroup-tools
    member-tools.ts                          # 新增：agent-workgroup-member-tools
    orchestrator-tools.ts                    # 新增：agent-workgroup-orchestrator-tools
    workgroup-prompts.ts                     # 新增：编排者/成员提示词（状态纪律）
  src/services/session.ts                    # 修改：装配三个平台服务 + 内部标记
  src/services/mcp-endpoint.ts               # 修改：WorkgroupScope
  src/services/mcp-dispatch.ts               # 修改：平台名路由
  src/graphql/schemas/workgroup.ts           # 新增（与契约双写）
  src/graphql/resolvers/workgroup.ts         # 新增
apps/agent-web/
  src/pages/WorkgroupPage.tsx                # 新增：两栏 + 三 tab
  src/components/workgroup/
    WorkgroupDashboardTab.tsx                # 新增：成员与状态
    WorkgroupMessagesTab.tsx                 # 新增：消息元数据 + 正文展开
    WorkgroupGraphTab.tsx                    # 新增：消息依赖图（React Flow）
  src/graphql/workgroup.ts                   # 新增：hooks
  src/App.tsx / 侧边栏                       # 修改：路由 + 「工作组」分组
docs/knowledges/domain/C0-工作群组/           # 新增：领域模型上下文
```

## 8. 测试策略

### 8.1 测试覆盖要求

- 单元测试：workgroup-service 状态机与未读语义分支覆盖 ≥ 80%。
- API 测试覆盖：`workgroups` / `workgroup` / `workgroupMessageBody` 查询，`archiveWorkgroup` / `deleteWorkgroup` 变更；三组 MCP 工具 handler（含越权/唯一冲突分支）。

### 8.2 测试类型

| 类型 | 工具 | 覆盖范围 |
|------|------|---------|
| 单元测试 | vitest | 状态机 CAS、slug 唯一校验、未读判定与已读写入、广播 receivers 语义 |
| API 测试 | tests/api（GraphQL） | 查询/归档/删除、正文分离读取、权限归属（跨租户不可见） |
| MCP 工具测试 | handler 直测 | workgroup_create 全流程、role_create 失败置 FAILED、role_destroy 关会话、role_* 非 orchestrator 拒绝 |
| E2E | tests/e2e | 拉起 Workgroup→Dashboard 三 tab→创建角色→收发消息→Graph 出边→销毁角色→会话只读回看 |

用例矩阵（编号 T-WG*）随实现计划细化，覆盖：正常链路、slug 冲突、销毁不存在角色、广播消息、未读转已读、归档后会话结束。

## 9. 部署方案

### 9.1 环境规划

| 环境 | 用途 | 部署方式 |
|------|------|---------|
| 单环境 | 与现网一致 | 无新部署单元：仅 agent-api + agent-web 发布；Mongo 新集合自动建（无存量迁移） |

### 9.2 配置管理

无新增配置项/密钥；平台 MCP 名称注册为常量。回滚 = 回退两服务版本，数据保留无副作用。

## 10. 验收标准

- [ ] 技术方案评审通过（含 6.1 中「发送消息 receivers 参数补齐」评审点）
- [ ] Contract 评审通过（`contracts/workgroup.graphql`）
- [ ] 领域模型已同步更新（`docs/knowledges/domain/C0-工作群组/` 等）
- [ ] 代码实现完成（三组 MCP + 服务 + GraphQL + 三 tab 页面）
- [ ] 单元测试覆盖达标
- [ ] API 测试通过
- [ ] E2E 测试通过（PRD 1.3 成功标准逐条可验）

## 11. 相关文档

- [[../../product/draft/20261128-workgroup.md]] — Workgroup 产品文档
- [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]] — 工作群组领域模型
- [[../../knowledges/domain/60-工作流/00-上下文概览.md]] — 对等编排模式：工作流
- [[20261103-feat-workflow-iteration.md]] / [[20261030-feat-ui-optimization-phase4.md]] — 工作流视图与图布局先例
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync、跨上下文口径）
