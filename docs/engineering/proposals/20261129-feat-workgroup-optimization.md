---
description: Workgroup 优化（#614）技术提案——用户主动建组（createWorkgroup）、消息「先停后发」即时调度（KeyedMutex 保序）、@人类 角色（HUMAN kind）与人类未读呈现（unreadForHuman）
type: Permanent
---

# Workgroup 优化（用户建组 · 消息即时触达 · @人类 角色） - 技术提案

**功能名称**: Workgroup 优化（workgroup 优化）
**关联 PRD**: [[../../product/draft/20261129-workgroup-optimization.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-11-29
**作者**: ZeroAsh Agent
**feat-branch**: `feat/workgroup-optimization`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（`@人类` 实体、状态机例外、未读口径、`@all`、调度不变量、人类与 Agent 消息区分）

## 1. 概述

### 1.1 背景

来源：[GitHub Issue #614 — workgroup 优化](https://github.com/Deliay/z-agent-gear/issues/614)，对应 PRD [[../../product/draft/20261129-workgroup-optimization.md]]。一期 Workgroup（提案 [[20261128-feat-workgroup.md]]）交付了「工作组-角色-群消息」编排模式，但存在三个体验缺口（代码基线见附录 A）：

1. **创建唯一入口是平台 MCP `workgroup_create`**，且必须由某个已有会话调用：`WorkgroupService.create → loadCallerSession` 用调用会话快照推导 `controllerId / controllerWorkspaceId / agentConfig`。前端 `WorkgroupsPanel` 只有列表与空态，无任何创建入口。
2. **`message_send` 只落库**（`workgroupmessages` 追加式不可变），接收方靠提示词里「定期调用 `messages_unread`」轮询感知，触达延迟完全不可控。
3. **群内没有人类角色**：用户只能在 `/workgroups/:id` 的 Messages tab 只读看消息，无法参与消息空间。

### 1.2 目标

1. 新增 GraphQL `createWorkgroup`：用户从侧边栏显式传参建组，与 MCP 建组链路**复用同一下层私有方法**，行为逐字一致（含自动生成 `@人类`）。
2. `sendMessage` 落库成功后触发**先停后发**调度：对每个接收者先 `sessionService.cancelGeneration`（与会话页「停止」同一行为），再注入合成通知（含指引 `message_body` 取正文）；按接收者串行保序、不同接收者并行；fire-and-forget，不阻塞消息发送返回。
3. `@人类` 角色：建组自动生成、不可销毁、`sessionId` 恒 null、归档跳过；新增 GraphQL `sendWorkgroupMessage` 人类发消息入口（仅 `body` 必填、缺省兜底、默认发 `@orchestrator`）；新增 `Workgroup.unreadForHuman` / `WorkgroupMessage.unreadForHuman` 未读呈现。

### 1.3 范围

**做**：`createWorkgroup` / `sendWorkgroupMessage` 两个 GraphQL 写入口、`WorkgroupMember.kind=HUMAN`、`@all` 广播归一、落库后调度（先停后发 + 合成通知 + 保序）、人类未读纯函数与只读字段、前端新建对话框 / 发送表单 / 未读高亮与徽标 / Dashboard `@人类` 行为、提示词（`workgroup-prompts.ts`）增补、领域模型同步。

**不做**（Out of scope）：

- 不 resume 已结束的接收者会话（`messages_unread` 轮询仍为兜底通道）。
- 不做消息编辑 / 删除（追加式不可变不变）。
- 不做存量历史工作组的 `@人类` 迁移（需求未上线）。
- 不新增 SSE 实时推送（打断 + 直发本身即触达手段）。
- 不做用户侧发消息之外的人类能力（`@人类` 无会话、不占用 controller 资源）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph agent-web
        WP[WorkgroupsPanel<br/>新建入口 + 未读徽标]
        CW[CreateWorkgroupDialog]
        MT[WorkgroupMessagesTab<br/>发送表单 + 未读高亮]
        DB[Dashboard / Graph<br/>@人类 行为]
    end
    subgraph agent-api
        GQL[GraphQL<br/>createWorkgroup / sendWorkgroupMessage<br/>unreadForHuman 只读字段]
        WGS[WorkgroupService<br/>createByUser / sendMessageByHuman<br/>sendMessage + 落库后调度]
        SCH[消息调度器<br/>KeyedMutex 按接收者串行<br/>cancelGeneration → addMessage]
        PMP[workgroup-prompts.ts<br/>合成通知模板 + 提示词增补]
        SS[SessionService<br/>cancelGeneration / addMessage]
        MCP[三组工作群 MCP<br/>message_send @all 归一]
    end
    subgraph 数据与通道
        DBP[(MongoDB<br/>workgroups / workgroupmembers<br/>workgroupmessages / workgroupmessagereads)]
        RD[(Redis<br/>session:command acp:cancel<br/>session:message)]
    end
    WP & CW & MT & DB --> GQL
    GQL --> WGS
    MCP --> WGS
    WGS --> DBP
    WGS -->|落库成功后 fire-and-forget| SCH
    SCH --> SS
    SS --> RD
    SCH --> PMP
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React + TypeScript + Vite（apps/agent-web） | 复用 `NewSessionDialog` 口径的数据源与过滤逻辑 |
| 后端 | Node.js + Express + GraphQL + Mongoose（servers/agent-api） | 契约与手写 schema 双写（既有口径） |
| 数据库 | MongoDB | 既有四集合，零迁移（kind 为字符串枚举扩展） |
| 缓存/通道 | Redis Pub/Sub | `session:command`（acp:cancel）与 `session:message`（注入通知）沿用会话既有通道 |
| 并发控制 | 进程内 `KeyedMutex` | 与工作流中断重试同先例，单实例部署前提 |

### 2.3 模块划分

```mermaid
graph LR
    A[contracts/workgroup.graphql<br/>契约双写] --> B[graphql/schemas + resolvers<br/>白名单透传]
    B --> C[WorkgroupService<br/>createByUser / sendMessageByHuman / sendMessage]
    C --> D[dispatchMessage<br/>目标集合过滤 + 保序调度]
    D --> E[SessionService<br/>cancelGeneration / addMessage]
    C --> F[workgroup-prompts.ts<br/>合成通知 + 提示词单一来源]
    C --> G[human-unread 纯函数<br/>未读口径单一来源]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `contracts/workgroup.graphql` + `graphql/schemas/workgroup.ts` | 契约与手写 schema 双写 | `CreateWorkgroupInput` / `WorkgroupMessageInput` / 两个 mutation / `HUMAN` 枚举 / 两个 `unreadForHuman` 字段 |
| `services/workgroup/service.ts` | 建组双链路、人类发消息、落库后调度 | 与 MCP `create()` 复用下层私有方法；`KeyedMutex` 保序；best-effort 调度 |
| `services/workgroup/workgroup-prompts.ts` | 提示词与合成通知模板单一来源 | `@all` 语义、被打断说明、`@人类` 角色说明、通知模板 |
| `models/workgroup-member.ts` | `HUMAN` kind + `HUMAN_SLUG` | 状态机例外；无 MongoDB 迁移 |
| agent-web 工作组组件 | 新建入口、发送表单、未读呈现、Dashboard 行为 | 对齐 `NewSessionDialog` 口径；缓存同步收敛 |

## 3. API 设计

### 3.1 API 契约

契约文件 `contracts/workgroup.graphql`（与手写 schema 双写，`graphql/schemas/workgroup.ts` 同步）。

#### 3.1.1 用户主动创建（需求 1）

```graphql
input CreateWorkgroupInput {
  name: String!
  goal: String!
  controllerId: ID!
  acpServerType: String!
  controllerWorkspaceId: ID!
  modeId: String
  modelId: String
}

extend type Mutation {
  # 用户主动创建：建组 + 生成 @orchestrator 与 @人类 + 立即拉起 @orchestrator 会话
  createWorkgroup(input: CreateWorkgroupInput!): Workgroup!
}
```

#### 3.1.2 人类发消息（需求 3）

```graphql
input WorkgroupMessageInput {
  slug: String
  subject: String
  description: String
  body: String!
  receivers: [String!]
}

extend type Mutation {
  # 人类发消息：sender 恒为 @人类；缺省 slug/subject/description 自动补齐，缺省 receivers 默认 @orchestrator
  sendWorkgroupMessage(id: ID!, input: WorkgroupMessageInput!): WorkgroupMessage!
}
```

#### 3.1.3 枚举与只读字段扩展（需求 3）

```graphql
enum WorkgroupMemberKind { ORCHESTRATOR MEMBER HUMAN }

type Workgroup {
  # ...既有字段
  unreadForHuman: Int!   # 发给 @人类（含广播）且未读的消息数，随 workgroups 查询下发
}

type WorkgroupMessage {
  # ...既有字段
  unreadForHuman: Boolean!  # 该消息对 @人类 未读（含广播、排除 @人类 自己发送）
}
```

`workgroupMessageBody(id: ID!): WorkgroupMessageBody` 注释修订：该查询**不改变其他成员的未读**，但会记 `@人类` 自身已读（`(messageId, 'human')`），用于人类展开正文时收敛未读高亮与徽标。人类只读预览的既有权限口径不变。

#### 3.1.4 错误口径

resolver `wrap()` 既有机制不变（`WorkgroupError` 文案逐字透传，其余收敛 `internal error`）。写路径错误白名单沿用 `Not authenticated` / `workspace not found` / `Workspace not found` / `global workspace is read-only` + `WorkgroupError` 现有码（`INVALID_PARAMS`、`WORKGROUP_CREATE_FAILED`、`SLUG_CONFLICT` 等），不新增错误码。

### 3.2 内部接口

#### 3.2.1 `WorkgroupService.createByUser(userId, input)`

- 不走 `loadCallerSession`，显式接收 `controllerId / acpServerType / controllerWorkspaceId / modeId / modelId`；
- `workspaceId` 取当前工作区上下文（`actorFilter` / `applyWorkspaceScope` 口径）；
- `controllerWorkspaceId` 必须属于目标 controller（控制器走可见集校验，跨控制器 / 不可见 → `Workspace not found`）；
- 校验通过后与 MCP `create()` **复用同一下层私有方法**（建组 → 生成 @orchestrator + @人类 行 → `startMemberSession` → 回写 `orchestratorMemberId`，失败置 `FAILED` 保留行）。

#### 3.2.2 `WorkgroupService.sendMessageByHuman(userId, workgroupId, input)`

- 缺省兜底：`slug` 生成 `human-<ts>-<shortId>`，`subject` / `description` 从正文截取（保持消息追加式不可变）；
- `receivers` 缺省 `['orchestrator']`（默认发给 `@orchestrator`）；
- 归一后复用 `sendMessage(userId, workgroupId, HUMAN_SLUG, normalizedInput)`，同一 `requireActiveMember` 鉴权、同一落库与调度链路，**不新增第二套消息落库与调度实现**。

#### 3.2.3 `@all` 广播归一（MCP `message_send`）

- `receivers` 接受 `@all` 字符串（或空数组）= 全员广播；`@all` 归一为 `receiverSlugs: []`，**不参与成员存在性校验**；
- 工具描述与提示词同步说明「`@all` 或空数组 = 广播；广播会立即打断全部接收者」。

#### 3.2.4 合成通知模板（`workgroup-prompts.ts` 单一来源）

```
[工作组新消息] 来自 <senderSlug>：《<subject>》
摘要：<description>
消息 ID：<messageId>（slug: <slug>）
请用 message_body(messageId) 读取正文（读取即记为已读）。
```

#### 3.2.5 提示词增补（`workgroup-prompts.ts`）

- 全部成员：「收到工作组消息会打断当前回合，收到通知后请先评估优先级，必要时恢复之前未完成的工作」；「群内含 `@人类`（用户本人），向其发消息即可向用户同步/求助」。
- `@orchestrator` 专属：「收到 `@人类` 发来的消息后，负责理解用户意图，按需以规范的 `slug / subject / description / body` 整理并通过 `message_send` 拆解/转发给相关成员」。

## 4. 数据模型

### 4.1 数据库设计

零 MongoDB 迁移：四集合结构不变、索引不变（`unique(workgroupId, slug)` 等），仅语义扩展。

#### workgroupmembers（WorkgroupMember）

| 变化 | 说明 |
|------|------|
| `kind` 枚举扩展 | `ORCHESTRATOR / MEMBER / HUMAN`（`WORKGROUP_MEMBER_KINDS` 增补，字符串存储无迁移） |
| 新增常量 `HUMAN_SLUG = 'human'` | 与 `ORCHESTRATOR_SLUG` 同文件（`models/workgroup-member.ts`） |
| `@人类` 行不变量 | 建组时自动生成：`slug='human'`、`kind='HUMAN'`、`subject='@人类'`、`state` 恒 `ACTIVE`、`sessionId` 恒 `null`、`destroyedAt` 恒 `null` |
| 状态机例外 | `HUMAN` 不进入 `CREATING/FAILED/DESTROYED`，不参与 `member-status-sync`（无会话）；`archiveGroup` 显式跳过 `kind === 'HUMAN'`；`role_destroy('human')` 拒绝（`INVALID_PARAMS`，同「不能销毁编排者角色」口径）；`role_create` 拒绝保留 slug `human`（同 `orchestrator`） |
| 不变量补例外 | 「一会话一角色」对 `HUMAN` 补例外说明（`sessionId` 恒 null），领域模型同步 |

#### workgroupmessages / workgroupmessagereads

- 结构与不可变性不变；人类入口由服务端补齐缺省 `slug / subject / description` 后写入，形态与 Agent 消息一致。
- `workgroupmessagereads` 新增 `memberSlug='human'` 用法：`(messageId, 'human')` 为**工作组级共享已读**（`@人类` 是工作组级单一角色）。

#### 计算字段（非持久化）

| 字段 | 口径 |
|------|------|
| `Workgroup.unreadForHuman: Int!` | 工作组内满足「人类未读」的消息计数，查询装配 |
| `WorkgroupMessage.unreadForHuman: Boolean!` | 单条消息「人类未读」判定 |

**人类未读纯函数（单一来源）**：`receiverSlugs` 含 `human` 或为空（广播）**且** `senderSlug !== 'human'` **且** 无 `(messageId, 'human')` 已读记录。

### 4.2 缓存设计

不新增缓存。未读计数按查询实时计算（单工作组消息量级为数百条，沿用 `listUnread` 既有查询形态）。

## 5. 技术实现方案

### 5.1 核心流程

#### 5.1.1 用户建组（需求 1）

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as agent-web
    participant G as GraphQL
    participant W as WorkgroupService
    participant S as SessionService
    U->>F: 「+」新建（名称/目标/控制器/Harness/工作区/模式·模型）
    F->>G: createWorkgroup(input)
    G->>W: createByUser(userId, input)
    W->>W: assertWorkspaceWritable + 控制器可见集校验<br/>+ controllerWorkspace 归属校验
    W->>W: 下层私有建组方法（与 MCP create 共用）<br/>建组 → @orchestrator + @人类 行 → startMemberSession
    W->>S: create + addMessage(首条提示词)
    W-->>G: Workgroup（orchestratorMemberId 非空）
    G-->>F: 创建成功
    F->>F: toast + refetch GET_WORKGROUPS + navigate('/workgroups/:id')
```

#### 5.1.2 先停后发调度（需求 2）

```mermaid
sequenceDiagram
    participant A as 发送者（Agent MCP / @人类）
    participant W as WorkgroupService
    participant D as 调度器（fire-and-forget）
    participant K as KeyedMutex（按接收者）
    participant S as SessionService
    participant R as 接收者会话

    A->>W: sendMessage(senderSlug, input)
    W->>W: slug 预检 + 落库（追加式不可变）
    W-->>A: 消息已发出（不等待调度）
    W->>D: 触发调度（失败仅 warn）
    D->>D: 目标集合 = receiverSlugs 展开（空/@all = 全员）<br/>排除 sender 自身 / kind=HUMAN / state≠ACTIVE / sessionId 空<br/>轻量校验会话非 ended/removed（跳过）
    loop 每个接收者（并行）
        D->>K: runExclusive(memberSlug)
        K->>S: cancelGeneration(sessionId, userId)（best-effort）
        S->>R: acp:cancel（与会话页「停止」一致）
        K->>S: addMessage(合成通知)（best-effort）
        S->>R: 注入通知（指引 message_body 取正文）
    end
    Note over R: 投递不写已读记录（D6）<br/>同一接收者按到达序保序（D10）
```

#### 5.1.3 人类发消息与未读收敛（需求 3）

```mermaid
sequenceDiagram
    participant U as 用户（@人类）
    participant F as WorkgroupPage Messages tab
    participant G as GraphQL
    participant W as WorkgroupService
    U->>F: 发送消息（仅正文，接收者默认 @orchestrator）
    F->>G: sendWorkgroupMessage(id, input)
    G->>W: sendMessageByHuman：slug/subject/description 兜底<br/>receivers 缺省 ['orchestrator']
    W->>W: sendMessage(HUMAN_SLUG, normalized) → 落库 + 调度
    W-->>F: WorkgroupMessage（unreadForHuman=false）
    Note over U,F: 成员向 @人类/广播发消息后<br/>侧边栏徽标 + 消息行高亮出现
    U->>F: 展开正文
    F->>G: workgroupMessageBody(id)
    G->>W: getMessageBodyForUser → 记 (messageId,'human') 已读
    F->>F: 同步更新缓存/刷新查询<br/>高亮与徽标立即收敛
```

### 5.2 关键实现点

#### 实现点 1: 建组双链路复用同一下层私有方法

- **描述**: 抽取 `create` 现有建组主体为私有方法（建组 → 生成 @orchestrator + @人类 → `startMemberSession` → 回写 `orchestratorMemberId`，失败置 `FAILED` 保留行），MCP `workgroup_create` 与 `createByUser` 共用。
- **技术细节**: `createByUser` 替换 `loadCallerSession` 快照来源为显式入参；`workspaceId` 取工作区上下文；`controllerWorkspaceId` 归属校验（跨控制器 / 不可见 → `Workspace not found`）。写路径前置 `assertWorkspaceWritable`（`workspace-context.ts`，`global workspace is read-only`）。
- **风险点**: 两条链路行为漂移——以「共用私有方法 + 双链路测试」锁定；创建失败零残留口径与 MCP 一致（不落半成品组，或 orchestrator 行 `FAILED` + `failReason`）。

#### 实现点 2: 落库后调度（先停后发，best-effort）

- **描述**: `sendMessage` 落库成功后 fire-and-forget 触发调度，失败仅 `warn`，不影响消息落库与工具返回。
- **技术细节**: 目标集合过滤（排除 sender 自身、`kind=HUMAN`、`state !== ACTIVE`、`sessionId` 空；轻量校验接收者 `Session.status` 非 `ended/removed`，跳过以避免 `addMessage` 写入死消息污染历史）；每接收者动作 = `cancelGeneration` → `addMessage(合成通知)`，两步均 best-effort（失败 warn 不中断、不 resume 已结束会话）。
- **风险点**: `idling` 状态下 `acp:cancel` 为无害空命令（D4 已裁决）；调度异常不得影响 `message_send` 返回——测试锁定「调度失败不影响成功返回」。

#### 实现点 3: 按接收者串行保序（KeyedMutex）

- **描述**: 同一接收者经进程内 `KeyedMutex`（`services/keyed-mutex.ts`，`runExclusive`）串行执行 stop→send，多条消息按到达序保序；不同接收者并行。
- **技术细节**: 与工作流中断重试同先例；单实例部署前提不变。注意 `KeyedMutex` 非可重入，调度链路不得嵌套同 key。
- **风险点**: 高频广播下每接收者串行可能排队——符合 D10「保序优先」裁决，量级（数十成员）可接受。

#### 实现点 4: `@人类` 建模与生命周期例外

- **描述**: `kind=HUMAN` 建组时自动生成、不可销毁、不可占用、无会话。
- **技术细节**: `role_destroy('human')` 拒绝（`INVALID_PARAMS`）；`role_create` 拒绝保留 slug `human`；`archiveGroup` 显式跳过 `kind === 'HUMAN'`（不置 `DESTROYED`、不关会话，归档后由 `group.status === 'ARCHIVED'` 统一阻断）；`member-status-sync` 不触达 `HUMAN`。需求未上线，不做存量迁移。
- **风险点**: 现有按 `state` 收敛的遍历（归档、状态同步）需逐处显式跳过 `HUMAN`——测试矩阵锁定「归档后 `@人类` 不置 DESTROYED」。

#### 实现点 5: 人类消息缺省兜底与默认路由

- **描述**: `sendWorkgroupMessage` 仅 `body` 必填；`slug` 生成 `human-<ts>-<shortId>`、`subject` / `description` 从正文截取（服务端兜底，保持消息追加式不可变）；`receivers` 缺省 `['orchestrator']`。
- **技术细节**: 归一后复用 `sendMessage`（同一 `requireActiveMember` 鉴权、同一落库与调度）；Agent 侧 MCP `message_send` 仍强制 `slug/subject/description/body` 全必填。权限 = 工作组可见集内成员（`actorFilter`）+ `assertWorkspaceWritable`，非创建者专属。
- **风险点**: 兜底截取口径需稳定（避免 slug 冲突——`human-<ts>-<shortId>` 含时间戳与短随机段）。

#### 实现点 6: 人类未读纯函数与只读字段

- **描述**: 人类未读口径单一来源纯函数；`Workgroup.unreadForHuman`（聚合）与 `WorkgroupMessage.unreadForHuman`（单条）查询装配。
- **技术细节**: 口径 = `receiverSlugs` 含 `human` 或为空（广播）且 `senderSlug !== 'human'` 且无 `(messageId, 'human')` 已读记录；`workgroupMessageBody` 记 `@人类` 已读后前端同步更新缓存/刷新查询使高亮与徽标立即收敛（契约注释同步修订）。
- **风险点**: 「投递保持未读」（D6）与「展开正文记已读」并存——测试锁定投递后未读不变。

## 6. 技术决策

### 6.1 决策列表

| # | 决策点 | 结论 | 原因 |
|---|---|---|---|
| D1 | 创建入口与表单 | 侧边栏「+」新建对话框（名称/目标/控制器含云电脑 RUNNING 过滤/Harness/项目工作区/模式·模型可选），服务端新增 GraphQL mutation | 对齐 `NewSessionDialog` 口径，复用其数据源与过滤 |
| D2 | 创建后行为 | 立即拉起 @orchestrator 会话并发首条提示词，与 MCP `workgroup_create` 完全一致；成功后跳转详情页 | 双链路行为逐字一致 |
| D3 | 打断+直发范围 | 全部接收者（定向 + 广播）；广播补 `@all` 语义 | 消息越早触达越好 |
| D4 | 接收方状态分支 | 调度前轻量校验会话非 `ended/removed`（跳过）；其余一律先停再发（`idling` 下 `acp:cancel` 无害） | 避免写入死消息污染历史 |
| D5 | 注入内容 | 合成通知（发送者/主题/描述 + 指引 `message_body`），正文不重复进上下文 | 防上下文膨胀 |
| D6 | 未读语义 | 投递保持未读，读正文时经 `message_body` 记已读 | 未读统计零改动 |
| D7 | 人类入口与消息区分 | 一并做：新增 `@人类`；人类仅 `body` 必填（缺省服务端兜底），默认发 `@orchestrator` 由其整理转发；Agent 间仍全必填 | 降低人类参与门槛，保持 Agent 消息规范 |
| D8 | `@人类` 建模与展示 | 建组自动生成不可销毁成员行（`kind=HUMAN`，`sessionId` 恒 null，归档跳过）；Dashboard 点击切 Messages tab；成员数排除 `@人类`；无存量迁移 | 无会话角色，状态机例外 |
| D9 | 人类接收呈现 | `unreadForHuman`（单条 + 聚合）+ 展开正文即收敛；`(messageId,'human')` 工作组级共享已读 | `@人类` 为工作组级单一角色 |
| D10 | 调度并发 | 按接收者串行保序（进程内 `KeyedMutex` 先例），不同接收者并行 | 保序优先 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `sessionService.cancelGeneration` / `addMessage` | 与会话页「停止」同一行为；`AcpBridge` `cancel()` + `sendInput()` 的 `inputQueue` 支持取消在途回合后立即注入新输入 |
| 依赖 | `KeyedMutex`（`services/keyed-mutex.ts`） | 进程内锁，单实例部署前提 |
| 依赖 | `assertWorkspaceWritable` / `actorFilter` / `applyWorkspaceScope` | 既有工作区写权限与可见性口径 |
| 约束 | 消息追加式不可变 | 无 update/delete 入口，`SLUG_CONFLICT` 预检 + E11000 兜底零改动 |
| 约束 | 错误白名单零新增 | resolver `wrap()` 逐字透传机制不变 |
| 约束 | 契约与手写 schema 双写 | `T-WGSCHEMA` 双写守卫口径 |
| 约束 | 单实例部署 | `KeyedMutex` 为进程内锁（与既有先例一致） |

## 7. 项目结构

```
contracts/
└── workgroup.graphql                    # CreateWorkgroupInput / WorkgroupMessageInput / 两 mutation / HUMAN / unreadForHuman ×2
servers/agent-api/src/
├── models/workgroup-member.ts           # WORKGROUP_MEMBER_KINDS + HUMAN、HUMAN_SLUG
├── services/workgroup/
│   ├── service.ts                       # createByUser、建组下层私有方法抽取、sendMessageByHuman、
│   │                                    # sendMessage 落库后调度（KeyedMutex/过滤/合成通知）、@all 归一、
│   │                                    # role_* 保留 slug、archiveGroup 跳过 HUMAN、人类未读纯函数
│   ├── workgroup-prompts.ts             # 合成通知模板、@all/打断/@人类/整理转发 提示词增补
│   ├── platform-servers.ts              # message_send receivers 说明（@all 广播）
│   └── member-tools.ts / orchestrator-tools.ts / tool-handlers.ts   # @all 归一、保留 slug 拒绝
├── graphql/
│   ├── schemas/workgroup.ts             # 双写：input/mutation/枚举/字段
│   └── resolvers/workgroup.ts           # createWorkgroup / sendWorkgroupMessage / unreadForHuman 装配
└── services/workspace-context.ts        # assertWorkspaceWritable（复用）
apps/agent-web/src/
├── components/sidebar/WorkgroupsPanel.tsx        # 「+」新建入口、未读徽标、成员数排除 HUMAN
├── components/workgroup/CreateWorkgroupDialog.tsx # 新建对话框（对齐 NewSessionDialog 口径）
├── components/workgroup/WorkgroupMessagesTab.tsx  # 发送表单（默认 @orchestrator）、未读高亮与即刻收敛
├── pages/WorkgroupPage.tsx              # 成员数排除 HUMAN、Dashboard 点击 @人类 切 Messages tab
├── components/workgroup/*Graph*         # @人类 节点
└── graphql/workgroup.ts                 # GET_WORKGROUPS 增 unreadForHuman、新 mutation/字段查询
docs/
├── product/draft/20261129-workgroup-optimization.md
├── engineering/proposals/20261129-feat-workgroup-optimization.md
└── knowledges/domain/C0-工作群组/       # 00-上下文概览 / 01-聚合与实体 同步
```

## 8. 测试策略

### 8.1 测试覆盖要求

采用 TDD 红-绿-重构；服务层与 GraphQL 层单测覆盖全部行为分支，API/E2E 覆盖端到端链路。既有 workgroup 测试零回归。

### 8.2 测试类型

| 类型 | 工具 | 覆盖范围 |
|------|------|---------|
| 服务单测 | vitest（`service.test.ts` 扩展） | `createByUser`（成功/控制器工作区校验/acpServerType 透传/全局工作区只读拒绝/失败置 FAILED/MCP 零回归）；建组自动生成 `@人类`；`archiveGroup` 跳过 HUMAN；`sendMessageByHuman`（缺省兜底/默认 `@orchestrator`/MCP 仍全必填）；调度（定向/广播/排除 sender/排除 HUMAN/跳过 ended·removed/串行保序/先停后发/失败不阻断返回/保持未读）；`@all` 归一；`role_*` 保留 slug；人类未读计算（单条与聚合） |
| GraphQL 单测 | vitest | `graphql/schemas/workgroup.test.ts` 双写守卫；`resolvers/workgroup.test.ts` 错误白名单与登记 |
| 前端单测 | vitest + testing-library | `CreateWorkgroupDialog`（Harness 与云电脑过滤）、Messages 发送表单（默认 `@orchestrator`、仅填正文可发）、未读高亮与徽标、Dashboard `@人类` 行点击切 Messages tab 与成员数统计 |
| API 集成 | tests/api | `tests/api/src/agent-api/workgroup.test.ts` 增补「用户创建 → @人类 发消息 → 接收者被停并收到通知」链路 |
| E2E | tests/e2e | `tests/e2e/src/workgroup.spec.ts` 增补同链路端到端用例 |

## 9. 验收标准

### 需求 1（用户主动创建）

- [ ] 无任何已有会话的情况下，用户可在侧边栏完成工作组创建（含选择 Harness / 控制器 / 项目工作区）并进入详情页。
- [ ] 创建出的组：`status=ACTIVE`、`orchestratorMemberId` 非空、@orchestrator 会话已拉起且首条提示词已送达、`@人类` 成员行存在。
- [ ] 创建失败（控制器离线/云电脑非 RUNNING/工作区不可见）零残留：不落半成品组，或组已落库时 orchestrator 行为 `FAILED` 且有 `failReason`（与 MCP 同口径）。
- [ ] MCP `workgroup_create` 行为零回归。

### 需求 2（先停后发调度）

- [ ] 成员/编排者发定向消息后，接收者会话立即收到 `acp:cancel` + 合成通知，无需轮询。
- [ ] 广播（`receivers: []` 或 `['@all']`）打断全部 ACTIVE 成员会话（不含发送者自身、不含 `@人类`）。
- [ ] 接收者 `idling` 时先发 `acp:cancel` 再注入不报错；接收者会话已 `ended`/`removed`（竞态窗口）时跳过调度、不写入死消息、不 resume。
- [ ] 连续两条消息发给同一接收者，注入顺序与落库顺序一致。
- [ ] 接收者未读状态不因投递而改变；消息落库后调度失败不影响 `message_send` 成功返回。

### 需求 3（@人类 角色）

- [ ] 任意建组链路创建的工作组都自带且仅自带一个 `@人类` 成员行，不可被 `role_create` 占用、不可被 `role_destroy` 销毁、不产生会话、归档后不置 `DESTROYED`。
- [ ] 人类仅填正文即可发送消息：服务端自动补齐 `slug/subject/description`，默认发给 `@orchestrator` 并触发「先停后发」调度；Agent 侧 MCP `message_send` 仍强制 `slug/subject/description/body` 全必填。
- [ ] 成员/编排者向 `@人类` 或广播发消息后，侧边栏未读徽标（`Workgroup.unreadForHuman`）与 Messages tab 对应消息行高亮（`WorkgroupMessage.unreadForHuman`）出现；人类展开正文后立即收敛。
- [ ] `@人类` 自己发送的消息不计入自身未读（对齐「排除自己发送」不变量）。
- [ ] Dashboard 点击 `@人类` 行切换至 Messages tab（左侧会话保持不变）；侧边栏与详情页成员数均不含 `@人类`。

### 流程

- [ ] 技术方案评审通过
- [ ] Contract 评审通过
- [ ] 领域模型已同步更新（`docs/knowledges/domain`）
- [ ] 代码实现完成
- [ ] 单元测试覆盖达标
- [ ] API 测试通过
- [ ] E2E 测试通过

## 10. 相关文档

- [[../../product/draft/20261129-workgroup-optimization.md]] — Workgroup 优化 PRD
- [GitHub Issue #614 — workgroup 优化](https://github.com/Deliay/z-agent-gear/issues/614)
- [[20261128-feat-workgroup.md]] — Workgroup 一期技术提案
- `contracts/workgroup.graphql` — 工作组 GraphQL 契约
- [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]] / [[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]] — 工作群组领域模型
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync / TDD）

## 附录 A：代码事实核对（F1~F12）

| # | 事实 | 依据 |
|---|---|---|
| F1 | 创建唯一入口是 MCP `workgroup_create`，`WorkgroupService.create(userId, callerSessionId, {name, goal})` 经 `loadCallerSession` 从调用会话快照推导 `controllerId / controllerWorkspaceId / workspaceId / acpServerType / modeId / modelId` | `services/workgroup/service.ts`（`loadCallerSession` / `create`） |
| F2 | `sendMessage(userId, workgroupId, senderSlug, input)` 只落库：slug 预检 + E11000 兜底、`subject≤200 / description≤1000 / body≤200_000`、receivers 校验本组成员、空/缺省=广播；无任何调度 | 同上 `sendMessage` |
| F3 | 未读 = `receiverSlugs` 含本人或空数组（广播）且 `senderSlug ≠ 本人` 且无 `(messageId, memberSlug)` 已读；`listUnread` 返回即批量 `markRead`；`getMessageBody` 记单条已读 | 同上 `listUnread` / `markRead` / `getMessageBody` |
| F4 | `archiveGroup` 逐成员 CAS `state $in [CREATING,ACTIVE,FAILED] → DESTROYED` 后 `closeMemberSession`，再置组 `ARCHIVED`（幂等）；无 HUMAN 跳过逻辑（本期新增） | 同上 `archiveGroup` |
| F5 | `WORKGROUP_MEMBER_KINDS = ['ORCHESTRATOR','MEMBER']`、`ORCHESTRATOR_SLUG = 'orchestrator'`、`unique(workgroupId, slug)` 索引 | `models/workgroup-member.ts` |
| F6 | 「停止」= `sessionService.cancelGeneration(sessionId, userId)`（发布 `session:command acp:cancel`）；`addMessage(sessionId, {direction,type,content,metadata?,parts?})` 注入会话输入 | `services/session.ts` |
| F7 | `AcpBridge` 具备 `inputQueue` 排队（`sendInput` 在 `activePrompt` 非空时入队、完成后续发）与 `cancel()`，支持取消在途回合后立即执行新输入 | `packages/agent-controller/src/acp/bridge.ts` |
| F8 | `KeyedMutex`（`runExclusive` / `runDetached`，非可重入，进程内锁单实例前提）已有先例（cloud-host、工作流中断重试） | `services/keyed-mutex.ts` |
| F9 | `assertWorkspaceWritable(context)`（`global workspace is read-only`）、`actorFilter(userId)`、`applyWorkspaceScope` 既有 | `services/workspace-context.ts` / `services/workspace-scope.ts` |
| F10 | `message_send` 工具 `slug/subject/description/body` 均 required、`receivers` 可选（空/不传=广播）；`role_create/role_destroy` 仅编排者（`FORBIDDEN`）；编排者不可销毁（`INVALID_PARAMS`） | `services/workgroup/platform-servers.ts` / `orchestrator-tools.ts` |
| F11 | resolver `wrap()`：`GraphQLError` 原样 rethrow、`WorkgroupError` 文案逐字透传、其余 `internal error`；schema/契约双写并登记 `schemas/index.ts` / `resolvers/index.ts` | `graphql/resolvers/workgroup.ts` 等 |
| F12 | 前端：`WorkgroupsPanel` 仅列表无创建入口（`GET_WORKGROUPS`）；`WorkgroupPage` 左 `SessionView` + dashboard/messages/graph 三 tab；`NewSessionDialog` 控制器过滤 `status==='online' && (type!=='cloud' || (cloudHost.status==='RUNNING' && !cloudHost.deletedAt))`，数据源 `acpCapabilities` / `acpServerOptions(controllerId, acpServerType)` / `controllerWorkspaces` | `apps/agent-web/src/...` |
