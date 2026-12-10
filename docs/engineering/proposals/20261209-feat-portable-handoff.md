---
description: 跨 Harness 会话接力（Portable Handoff）提案——交接包装配（任务目标/执行计划/Compaction+增量摘要/最近轮次/#722 git:status 摘要，reverted 过滤、24,000 字符预算裁剪）、handoffSession 契约与 handedOffFromSessionId 血缘、同工作区复用 createSession 拉起（工作区形态保真、同类型才继承 Mode/Model）与 bridge 侧注入裁决双路径（context.handoffPack / contextDelivery 回执、降级首条消息 + 待发队列补发）、模型网关摘要（选型回退链 + BillingApiKey 即用即销 + 402 降级）、守卫矩阵与失败原子清理、前端交接弹窗与接力徽章的技术设计（不含实施步骤）
type: Permanent
---

# 跨 Harness 会话接力（Portable Handoff）- 技术提案

**功能名称**: 跨 Harness 会话接力（Portable Handoff）
**关联 PRD**: `docs/product/draft/20261209-portable-handoff.md`
**关联 Issue**: Deliay/z-agent-gear#726（父方案 #718 Phase 2 / P1-6，参考调研 #616）
**技术提案版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-portable-handoff`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（会话状态机创建入口、会话体验增强新增「跨 Harness 会话接力」、核心不变量、口径陷阱）+ `50-会话与交互/01-聚合与实体.md`（Session 新增 `handedOffFromSessionId` 字段与索引）+ `01-通用语言-术语表.md`（跨 Harness 会话接力 / 交接包 / 交接上下文策略）+ `02-上下文地图.md`（3.2 会话创建协作补接力链路）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#726](https://github.com/Deliay/z-agent-gear/issues/726)（Phase 2 / P1-6，父方案 #718）要求：不同编程 Agent（Claude Code、Codex、OpenCode、Gemini CLI 等）各有所长，#683 已支持同 Harness 原生 `forkSession`，但不支持在同一 Worktree 上把任务中途交接给**另一个 Harness**。本提案提供「交接到其他 Agent（Portable Handoff）」：从当前会话的对话历史、执行计划与 Git 变更自动装配结构化上下文包，在同一 Worktree 上以另一个 `acpServerType` 拉起新会话并记录血缘，保持工作流连续性。

复用基线（代码事实）：

| 层级 | 现状（可复用） |
|---|---|
| `servers/agent-api/src/services/checkpoint-context.ts` | #721 抽离的上下文装配原语：`assembleCheckpointContext` / `extractMessageText`（消息文本提取、轮次渲染、长度截断），本提案交接包装配直接复用其原语 |
| `servers/agent-api/src/services/session.ts` | `create`（`CreateSessionInput.existingWorktreePath`、`systemPrompt` 能力门控随 `session/new` 透传、MCP 签发、云会话 A-11 校验、失败删档）与 `fork`（归属/只读校验、MCP 快照重签发、`providersSync` 装配、失败零残留）两条完整编排可作模板 |
| `contracts/agent-session.graphql` | `Session.forkedFromSessionId`、`CreateSessionInput.systemPrompt` / `existingWorktreePath`、`AcpCapability.available`（`acpCapabilities` 查询）、`acpServerOptions`（目标 Harness 的 Mode/模型探测，5 分钟缓存） |
| `servers/agent-api/src/services/session-queue.ts`（#720） | `SessionQueuedPrompt` 持久化待发队列，可作降级首条消息的补发兜底 |
| `servers/controller-api/src/services/worktree-service.ts` + `session-command.ts` | `git:status` RPC（Redis 结果键 `git:status:{requestId}` EX 60）；**#722（已批准 PR #735）已落定 `git:status` 增强回执**（`isClean` + `currentBranch / baseBranch / ahead / behind / gitTopLevel / originUrl / staged[] / unstaged[] / untracked[]`，条目 `GitFileEntry {path, oldPath?, changeType, binary, additions?, deletions?}`）与 `sessionGitStatus` 派生读模型，交接 Git 摘要直接复用、零扩展 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 「分叉会话」菜单项（`overflow-fork`）与「分叉自 …」徽章（`session-forked-from`，源不可读降级文案）为接力入口/徽章的同构模板（分叉入口对工作流节点会话隐藏的挂载口径同款）；`NewSessionDialog.tsx` 为 Harness/Mode/Model 选择与 `session.systemPrompt` 能力门控输入的弹窗模板 |

现状缺口：`Session` 无跨 Harness 血缘字段；无 `handoffSession` 契约与交接包装配服务；`session.ts` 无跨 Harness 拉起编排（`fork` 仅同 Harness `session/fork`）；前端无交接入口/弹窗/徽章；agent-api 无「平台侧代调模型网关」补全客户端（摘要生成需新增，与 #722 共享抽象，见 §6.2）；**交接包注入形态无法由 agent-api 预判**（`AcpCapability` 不含 `session.systemPrompt` 能力位、`acp:start` 异步且 bridge 对未声明能力静默丢弃 `systemPrompt`），需 bridge 侧裁决 + 回执闭环（§5.2）。

### 1.2 目标

1. `handoffSession` 一次调用完成「装配交接包 → 同工作区拉起目标 `acpServerType` 会话 → 注入上下文 → 记录血缘」的原子编排，失败无残留；工作区形态保真（Worktree / 非 Worktree 不互串）。
2. 交接包结构化汇聚五节内容（任务目标 / 执行计划 / 历史摘要 / 最近关键对话 / Git 摘要），24,000 字符预算内按确定性优先级裁剪，不超长不报错；已回滚（`reverted`）消息不入包。
3. 上下文注入对目标 Agent 能力差异自适应：**由 bridge 在 `initialize` 后按实际能力裁决**——`session.systemPrompt` 命中随 `session/new` 注入，未命中降级为首条结构化上下文消息，并以 `contextDelivery` 回执闭环（送达失败 `idling` 边沿待发队列补发），流程不中断、不静默丢包。
4. `handedOffFromSessionId` 与 `forkedFromSessionId` 并列建模血缘，UI 支持一键回跳源会话；源会话全程只读引用。

### 1.3 范围

**在范围内**：

- 契约：`Session.handedOffFromSessionId`、`HandoffContextStrategy` 枚举、`HandoffSessionInput`、`handoffSession` Mutation（§3.1）；`acp:start` 载荷 `context.handoffPack` 与 `acp:start:result` 回执 `contextDelivery`（§3.2，additive）。
- 交接包装配服务与拉起编排（§5.1 / §5.2）、bridge 注入形态裁决与送达闭环、守卫矩阵与失败清理（§5.3 / §5.4）。
- 前端交接入口、`HandoffSessionDialog`、接力徽章与降级首条消息的折叠渲染（§5.5）。
- 领域模型同步（标题头部「领域模型影响」清单）。

**不在范围内**（与下游边界）：

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动清单（下游「实现方案」节点）。
- 反向接力（目标会话回交源 Harness）与多级接力编排（血缘自然支持逐级记录，无专门编排 UI）。
- 跨控制器 / 跨云电脑交接（接力约束为同一执行侧同一工作区；目标 Harness 须在源会话所在控制器可用）。
- 交接包持久化、diff 查看器级的变更内容浏览（Git 摘要复用 #722 `git:status` 清单粒度，只到「分支 + ahead-behind + 文件级增删计数」）。
- `git:status` / `sessionGitStatus` 能力本身的建设（属 #722，本提案仅消费、零扩展）。
- 工作流节点会话 / 工作组角色会话的编排级接力语义（产物恒为普通用户会话，见 D8）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TD
    U[用户] --> F[agent-web<br/>SessionHeader「交接到其他 Agent」<br/>HandoffSessionDialog]
    F -->|GraphQL handoffSession| A
    subgraph A[agent-api · session-handoff 编排]
        G[守卫矩阵<br/>归属 / 只读六场景 / 目标可用 / 入参] --> P[交接包装配<br/>checkpoint-context 原语复用]
        P --> S1[SessionPlan 直读]
        P --> S2[Compaction 快照 + 增量摘要]
        P --> S3[最近 N 轮关键对话]
        P --> S4[Git 状态与变更摘要]
        P --> B[24,000 字符预算裁剪]
        B --> C[createSession 同口径建档<br/>工作区形态保真 / MCP 重签发<br/>handedOffFromSessionId]
    end
    A -->|acp:start · context.handoffPack| CA[controller-api]
    CA --> AG[agent-gear bridge<br/>initialize 能力裁决 → 目标 Harness ACP 运行时]
    S2 -.->|chat completions·即用即销 Key·超时/402 降级| MG[平台模型网关]
    S4 -.->|git:status 增强回执（#722）| AG
    AG -->|contextDelivery 回执| A
    AG -->|能力命中: systemPrompt 注入| RT[目标 Harness 运行时]
    AG -.->|能力未命中: 首条上下文消息<br/>失败经 idling 边沿入待发队列补发| RT
    RT --> DB[(MongoDB<br/>sessions / acpmessages<br/>sessionqueuedprompts)]
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript + Vite + Tailwind v4 + Apollo Client | 复用 `NewSessionDialog` 选择模式与 `SessionHeader` 菜单/徽章模式 |
| 后端 | Node.js 24 + Express v5 + GraphQL-Yoga + Mongoose | `handoffSession` Resolver 薄层，编排在 `services/` |
| 数据库 | MongoDB | `sessions` 增字段（无新增集合） |
| 缓存/通道 | Redis | 复用 `git:status:{requestId}` 结果键（#722 增强回执）与 `session:command` 通道；无新增缓存 |
| 执行侧 | agent-gear（ACP 双栈）| 复用 `acp:start`（`session/new`）拉起；**bridge 按 `initialize` 实际能力裁决交接包注入形态**（`context.handoffPack` + `contextDelivery` 回执）；Git 摘要复用 #722 `git:status` 增强回执 |
| 模型 | 平台模型网关（OpenAI 兼容 chat completions） | 仅用于增量对话摘要生成；模型选型回退链 + `BillingApiKey` 即用即销；超时/402 自动降级关键轮次提取 |

### 2.3 模块划分

```mermaid
graph LR
    R[graphql/resolvers/session<br/>handoffSession 薄层] --> SH[services/session-handoff<br/>守卫 + 装配 + 编排 + 清理]
    SH --> CC[checkpoint-context<br/>消息文本提取 / 轮次渲染 / 截断原语]
    SH --> SE[services/session<br/>createSession 同口径建档与 MCP 签发]
    SH --> PL[services/session-queue<br/>idling 边沿补发兜底]
    SH --> LA[模型网关客户端（与 #722 共享）<br/>增量摘要 · 即用即销 Key]
    SH --> WS[#722 sessionGitStatus / git:status<br/>分支 + 三组 GitFileEntry]
    BR[agent-gear bridge<br/>注入形态裁决] --> RT[目标 Harness]
    F[SessionHeader / HandoffSessionDialog] --> R
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `session-handoff`（新增） | 守卫矩阵、交接包装配、拉起编排、送达闭环、失败原子清理 | 五节结构化 Markdown、24,000 预算确定性裁剪、装配各节失败静默降级、`reverted ≠ true` 过滤 |
| `checkpoint-context`（复用/轻度扩展） | 消息文本提取、轮次渲染、长度截断原语 | #721 抽离的共享装配原语，避免两处实现漂移（D10 of #721） |
| `session`（扩展） | 建档、MCP 快照重签发、`providersSync` 装配、云会话校验 | 与 `fork` 同口径复用；`handedOffFromSessionId` 落库；工作区形态保真（D15） |
| agent-gear `bridge`（扩展） | `initialize` 后按 `supportsSystemPrompt()` 裁决注入形态，回执 `contextDelivery` | 与 #721 `acp:rebuild` 双路径同构；未声明能力不再静默丢交接包 |
| `session-queue`（复用） | `contextDelivery: failed` 后的持久化补发 | `idling` 边沿 PENDING 入队 → 既有派发器 FIFO 消费 |
| 前端 `HandoffSessionDialog`（新增） | 目标 Harness/Mode/Model、策略、Git 开关、备注 | `acpCapabilities` 仅列 available；`acpServerOptions` 5 分钟缓存复用；Mode/Model 缺省按 D14 |
| 前端 `SessionHeader`（扩展） | 交接入口（与分叉并列）与「接力自 …」徽章 | 与 `session-forked-from` 同构；只读会话隐藏入口 |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/agent-session.graphql` 增量口径）

```graphql
# ---- Session 血缘增量（与 forkedFromSessionId 并列）----
type Session {
  # 接力来源会话（跨 Harness 接力会话才有，普通会话为 null）。
  # 与 forkedFromSessionId 语义区分：后者=同 Harness 原生分叉（session/fork），
  # 本字段=跨 Harness 接力（handoffSession，新会话 session/new）
  handedOffFromSessionId: ID
}

# 交接上下文策略
enum HandoffContextStrategy {
  # 仅历史摘要（Compaction 复用 + 增量摘要），不含最近轮次原文
  SUMMARY
  # 仅最近 N 轮关键对话，跳过增量摘要生成
  RECENT_TURNS
  # 摘要 + 最近轮次（默认）
  HYBRID
}

input HandoffSessionInput {
  # 源会话（交接包内容与工作区来源）
  sourceSessionId: ID!
  # 目标 Harness（须在源会话所在控制器 available=true；云会话另须在 CloudHost.harnessTypes 内）
  targetAcpServerType: AcpServerType!
  # 目标模式/模型（显式指定则用之）：
  # 缺省仅当 targetAcpServerType 与源会话 acpServerType 相同时继承源会话当前值；
  # 跨 Harness 缺省为 null（目标 Harness 默认配置）——异构命名体系不互通，禁止盲目继承
  targetModeId: ID
  targetModelId: ID
  # 上下文策略，默认 HYBRID
  strategy: HandoffContextStrategy = HYBRID
  # 最近轮次数（1..20，越界 BAD_USER_INPUT；strategy=SUMMARY 时忽略），默认 6
  recentTurnsCount: Int = 6
  # 是否附带 Git 状态与变更摘要（默认 true；非 Git 目录静默省略）
  includeGitDiff: Boolean = true
  # 用户交接备注（trim 后 ≤ 2,000 字符，空串视为未填；超长 BAD_USER_INPUT）
  customNote: String
}

type Mutation {
  # 跨 Harness 会话接力：装配交接包 → 同工作区以 targetAcpServerType 拉起新会话 →
  # 交接包随 acp:start 载荷透传、由 bridge 按 initialize 实际能力决定注入形态
  # （session/new systemPrompt 注入 / 降级首条上下文消息）→ 记录 handedOffFromSessionId。
  # 失败走启动失败口径（删档 + removed 事件），无残留；源会话全程只读引用。
  handoffSession(input: HandoffSessionInput!): CreateSessionPayload!
}
```

- **返回负载复用 `CreateSessionPayload`**（Issue 指定）：成功即新会话快照；失败以 GraphQL error 抛出（错误码见 §3.4），不产生半初始化文档。
- **OpenAPI**：无变更（无 REST 接口增删；`contracts/agent-session.openapi.yaml` 仅文件读取，不动）。
- **Query**：无新增。前端读源会话标题用既有 `session(id:)`；目标 Harness 清单用既有 `acpCapabilities(controllerId:)`（`AcpCapability.available`），Mode/Model 选项用既有 `acpServerOptions(controllerId:, acpServerType:)`。

### 3.2 WS 命令契约（`contracts/agent-session-websocket.md` 增量口径）

| 命令 | 载荷 | 说明 |
|---|---|---|
| `acp:start`（复用，载荷增量） | 与 `createSession` 同构全量运行时配置 + `systemPrompt?` + **`context: { handoffPack?: String }`（新增，形状与 #721 `acp:rebuild` 的 `context` 对齐）** | 交接拉起走 `session/new`（**不走 `session/fork`**：目标 Harness 无源 ACP 会话上下文）；`serverType` = `targetAcpServerType`；交接包以 `context.handoffPack` 随命令透传，**agent-api 不预判能力位**（`AcpCapability` 不含 `session.systemPrompt`，实际能力只有 `initialize` 后已知），由 bridge 决定注入形态（§5.2） |
| `acp:start:result`（复用，回执增量） | 既有字段 + **`contextDelivery: system_prompt \| first_message \| failed`（新增，additive）** | bridge 记录交接包实际送达形态：随 `session/new` 注入成功 / 降级首条消息发送成功 / 送达失败；缺省（非交接启动）不携带。agent-api 据 `failed` 在 `idling` 边沿走待发队列补发（§5.2） |
| `git:status`（复用，**零扩展**） | 逐字复用 #722（PR #735）落定口径：请求 `{ requestId, path, baseBranch? }` → `git:status:result` 为 `isClean + currentBranch / baseBranch / ahead / behind / gitTopLevel / originUrl / staged[] / unstaged[] / untracked[]`（条目 `GitFileEntry { path, oldPath?, changeType, binary, additions?, deletions? }`） | 交接包第 5 节来源：`currentBranch` + ahead/behind + 三组 `GitFileEntry`（`additions/deletions` 即 diff stat 口径）。**本提案不新增字段、不扩展命令族**，直接复用 #722 的 `sessionGitStatus` 派生读模型 / 增强回执服务层，彻底避免双形态漂移 |

- **摘要生成不走 WS**：agent-api 直接调用平台模型网关（§5.1 第 3 节 / §6.2），与执行侧无关。
- **降级首条消息不新增命令**：bridge 侧复用既有提示词下发链路（`session:message` input），`AcpMessage.metadata` 增加 `handoffContext: true` 标记；bridge 重试仍失败经 `contextDelivery: failed` 回流，agent-api 在 `idling` 边沿回退 `SessionQueuedPrompt`（PENDING，#720 既有派发器补发）。

### 3.3 Redis / SSE 事件契约

- **Redis**：无新增信封。复用 `session:command`（`acp:start`）、`session:message`、`session:queue`（降级补发入队）与 `git:status:{requestId}` 结果键（EX 60）。
- **SSE**：无新增事件。新会话经既有 `status` / 列表刷新呈现；降级首条消息经既有 `message` 事件推送（前端按 `metadata.handoffContext` 渲染折叠卡片）；接力留痕复用既有 `notice` 消息（`type: notice`，info）。

### 3.4 错误码

| 错误码 / 文案 | 触发 | 处理 |
|---|---|---|
| `Session not found` | 源会话不存在或非本人（`actorFilter`） | 不泄露存在性 |
| `session is ended` | 只读六场景（WORKSPACE_MISSING / CONTROLLER_MISSING / CLOUD_HOST_DESTROYED / WORKGROUP_MEMBER_DESTROYED / WORKGROUP_MEMBER_FAILED / WORKGROUP_ARCHIVED） | 逐字沿用写路径统一文案 |
| `HANDOFF_TARGET_UNAVAILABLE` | `targetAcpServerType` 不在控制器 `available: true` 清单；云会话不在 `CloudHost.harnessTypes` 内（或 CloudHost 非 RUNNING） | 前端提示目标 Agent 不可用并刷新可选列表 |
| `HANDOFF_SOURCE_UNAVAILABLE` | 源会话 `worktreePath ?? cwd` 为空（无工作目录可接力）；或源会话处于 `creating` / `connecting`（上下文未就绪） | 前端提示源会话暂不可交接 |
| `HANDOFF_SOURCE_UNSUPPORTED` | 源会话为工作流节点会话 / 工作组角色会话（编排生命周期会话不提供交接；前端入口同 fork 口径对 `isWorkflowNodeSession` 等隐藏，服务层显式拒绝防 API 直调绕过） | 前端本就不展示入口；直调给出明确文案 |
| `HANDOFF_CONTEXT_DELIVERY_FAILED` | 降级路径首条上下文消息发送失败且回退入队也失败 | 走启动失败口径清理新会话后抛出 |
| `BAD_USER_INPUT` | `recentTurnsCount` 越界（非 1..20）、`customNote` 超长、`targetAcpServerType` 非法 | 表单即时校验 + 服务端权威校验 |

- 交接包装配**单节失败不抛错**（Compaction 缺失 / 摘要降级 / Git RPC 超时 / 非 Git 目录一律静默降级该节并留内部日志），仅整体编排失败才进入错误路径。

### 3.5 鉴权与多租户边界

- **归属**：`sourceSessionId` 经 `actorFilter(userId)` 解析，非归属一律 `Session not found`；`userId` 恒取当前请求用户。
- **租户/工作区继承**：新会话 `tenantId` / `workspaceId` / `controllerWorkspaceId` / `controllerId` 与源会话**逐字一致**（不得跨租户、跨工作区、跨控制器接力）；租户隔离沿用 `applyTenantScope` 插件口径。
- **编排打标不继承**（D8）：交接产物恒为用户普通会话——`workflowInstanceId` / `workflowNodeId` / `workgroupInstanceId` / `workgroupMemberId` 不复制；携带这些打标的源会话（工作流节点会话 / 工作组角色会话）不提供交接（G3 显式拒绝，前端入口同 fork 口径隐藏）。
- **MCP 边界**：继承源会话 MCP 装配但**重新签发**会话级 endpoint token（token 与 sessionId 绑定，不复用源 token）；云会话自动并入 `agent-cloud-host-tools` 口径不变。
- **只读判定**：`resolveSessionReadOnlyReason` 六场景全量拦截（交接虽不改源会话，但失效现场的上下文不可信，与 fork 同口径拒绝）。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### `sessions`（增量字段，无新增集合）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| handedOffFromSessionId | ObjectId → Session | 默认 null | 接力来源会话（Issue #726）；与 `forkedFromSessionId` 并列、语义独立（跨 Harness 接力 ≠ 同 Harness 分叉）；稀疏部分索引同 `forkedFromSessionId` 口径（`partialFilterExpression` 为 ObjectId，避免显式 null 入索引） |

索引增量：`{handedOffFromSessionId}`（partialFilterExpression 同 `{forkedFromSessionId}` 现口径）。

- **controller-api 镜像模型不加该字段**：血缘仅 agent-api 侧消费（徽章回跳），镜像差异说明照旧维护。
- **交接包不持久化**（D10）：装配即用即弃，内容全部来自既有事实源（`sessionplans` / `acpmessages` / `compaction` 快照 / 控制器侧 Git 状态），不产生第二事实源；审计留痕 = 血缘字段 + 新会话系统 `notice`（接力事实：源会话标题、策略、注入路径）。
- **降级首条消息**：由 `acpmessages` 承载（`direction: input`，`metadata.handoffContext: true`），无新集合。

### 4.2 缓存与内存状态（Redis / 进程内）

| 项 | 口径 |
|---|---|
| `git:status:{requestId}` | 复用既有结果键（EX 60）；交接装配单次 RPC 超时 5s，超时静默跳过第 5 节 |
| `acpServerOptions` 探测缓存 | 复用既有 5 分钟缓存（按 `controllerId+type`），交接弹窗目标 Mode/Model 选项与新建会话一致 |
| 摘要调用 | 无缓存（一次性生成）；超时 15s，失败降级关键轮次提取 |
| 交接包 | 无缓存；单次装配内存预算 ≤ 24,000 字符 + 读取有界（最近 N 轮 + 单条 Compaction + 计划直读） |

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 交接包装配（结构化 Markdown）

```mermaid
flowchart TD
    A[读取源会话上下文] --> B[1 交接说明与任务目标<br/>customNote + 源会话标题]
    A --> C[2 当前执行计划<br/>SessionPlan 直读]
    A --> D[3 历史对话摘要<br/>最近 Compaction + 其后增量摘要]
    A --> E[4 最近 N 轮关键对话<br/>过滤超大工具输出]
    A --> F[5 Git 状态与变更摘要<br/>#722 git:status 增强回执]
    B & C & D & E & F --> G{合计 ≤ 24,000 字符?}
    G -->|是| H[装配完成]
    G -->|否| I[按确定性优先级裁剪]
    I --> H
```

**五节结构**（固定顺序）：

| # | 章节 | 来源 | strategy 影响 |
|---|---|---|---|
| 1 | 交接说明与任务目标 | `customNote` + 源会话标题 | 恒装配 |
| 2 | 当前执行计划 | `SessionPlan` 直读（`Session.plans` 同源；多计划按既有排序取前 2 个） | 恒装配 |
| 3 | 历史对话摘要 | 最近一次 Compaction 快照（`acpmessages` `type:'compaction'`、稳定键 `compaction:{compactionId}` upsert，无独立集合）+ 其后增量 `AcpMessage` 摘要 | `SUMMARY` / `HYBRID` 装配；`RECENT_TURNS` 跳过 |
| 4 | 最近 N 轮关键对话 | 最近 `recentTurnsCount` 轮 input/output（复用 `checkpoint-context` 轮次渲染） | `RECENT_TURNS` / `HYBRID` 装配；`SUMMARY` 跳过 |
| 5 | Git 状态与变更摘要 | #722 `git:status` 增强回执（`currentBranch` / `ahead` / `behind` + `staged[]` / `unstaged[]` / `untracked[]`，`GitFileEntry` 含 `additions/deletions`） | `includeGitDiff=true` 且 Git 可用时装配 |

**消息读取统一过滤（评审高优项）**：第 3 节增量消息与第 4 轮次查询 `acpmessages` 一律附加 **`reverted: { $ne: true }`** 过滤（与 #721 上下文装配同口径），已回滚（废弃）对话绝不带入目标 Harness；子会话消息按主会话流口径归属取数（`subagentId: null`）。

**第 3 节摘要口径**：优先复用最近一次 `Compaction` 摘要（避免全量重算），仅对其后增量消息（`reverted ≠ true`）调用平台模型网关生成精炼摘要。**模型选型回退链（与 #722 `generateSessionCommitMessage` 同口径）**：配置/环境变量指定的「摘要生成模型」→ 源会话 `currentModelId` → 会话工作区可用模型首位（`availableModels` 首个）→ 全无则降级；**`BillingApiKey`（scope=session）即用即销**：经 `billingClient.createSessionApiKey` 按次临时铸造（agent-api 不持久化 secret），`finally` 中 `billingClient.revokeApiKeyById(id)` 回收（成功/失败/超时都回收——源会话可能已 `ended`、交接可能中途失败，防 24h Key 残留泄漏）；**402 / `InsufficientBalanceError` 归入静默降级**（与 #722 交付链路的显式 `INSUFFICIENT_BALANCE` 提示不同——摘要是增强性内容，降级不阻断、不打扰）。任一降级路径（未配置模型 / 无可用模型 / 超时 / 异常 / 402）→ **关键轮次提取**（用户消息 + 回复首段拼接，不调模型），交接不中断。

**第 4 节过滤口径**：按轮次保留用户意图（input 全文）与助手结论（output 文本），**过滤超大工具原始输出**（`tool_call` / `tool_result` 只保留「工具名 + 涉及文件路径」摘要行，单条文本截断 2,000 字符）；保留关键决策标记与文件路径；读取叠加 `reverted ≠ true` 过滤。

**第 5 节口径（逐字对齐 #722 契约，零扩展）**：`currentBranch` + `ahead`/`behind` + `staged`/`unstaged`/`untracked` 三组 `GitFileEntry`（以 `additions`/`deletions` 汇总呈现 diff stat：每文件 `path`（renamed 附 `oldPath`）与 +/- 行数、`changeType`）；**非 Git 目录（`isGitRepo=false`）、RPC 超时、解析失败一律静默跳过**（不报错不占位）；条目超限时清单尾部标注「其余 N 个文件未列出」。

**裁剪（总预算 24,000 字符）**：超限按以下确定性顺序从先裁到后裁，每步后重新测量，直至落入预算：

1. 第 5 节：文件清单截断（50 → 20 条）→ 仍超限则整节移除；
2. 第 3 节：摘要文本按比例截断（保留尾部 60%，头部标注「…前文已省略」）；
3. 第 4 节：从**最旧轮次**起整轮移除（保底保留最近 1 轮）；
4. 第 2 节：计划条目截断（保留前 10 条 + 「其余 N 条已省略」）；
5. 第 1 节：`customNote` 最终兜底硬截断（任务目标标题行永不裁）。

裁断事实写入交接包尾部「（内容已按长度裁剪）」并记录内部元数据（`truncated: true` + 各节裁剪标志），供日志与 notice 摘要引用。

### 5.2 拉起与上下文注入（bridge 侧能力裁决双路径）

> **时序前提（评审阻塞项）**：`AcpCapability`（`acpCapabilities`）只含 `{type, available, version, checkedAt}`，**不含 `session.systemPrompt` 能力位**——实际能力只有 agent-gear 拉起目标进程、`initialize` 握手完成后才已知；且 `acp:start` 为 fire-and-forget 异步下发、bridge 在 Agent 未声明能力时会静默丢弃 `systemPrompt`。因此 agent-api **不得在下发前预判能力位**，注入形态的裁决点放在 bridge（同 #721 `acp:rebuild` 双路径先例），并以回执 `contextDelivery` 回流形成闭环。

```mermaid
sequenceDiagram
    participant F as agent-web
    participant A as agent-api
    participant CA as controller-api
    participant AG as agent-gear bridge

    F->>A: handoffSession(input)
    A->>A: 守卫矩阵（§5.3）
    A->>A: 交接包装配（§5.1，reverted≠true、Git 摘要复用 #722 git:status）
    A->>A: 建档（handedOffFromSessionId、标题「接力自 …」<br/>worktreePath 非空才传 existingWorktreePath（并继承 worktreeBranch）<br/>否则仅传 cwd；MCP 重签发）
    A->>CA: session:command acp:start（context.handoffPack=交接包）
    CA->>AG: 拉起目标 Harness → initialize 能力协商
    alt session.systemPrompt 能力命中
        AG->>AG: 交接包随 session/new 注入（append）
        AG-->>A: acp:start:result（contextDelivery=system_prompt）
    else 能力未命中
        AG->>AG: session/new 后发送首条结构化上下文消息<br/>（metadata.handoffContext，重试 1 次）
        AG-->>A: acp:start:result（contextDelivery=first_message / failed）
    end
    alt contextDelivery=failed（或回执超时按 failed 处理）
        A->>A: idling 边沿写入 SessionQueuedPrompt（PENDING）<br/>由 #720 派发器补发（入队也失败 → 启动失败口径清理）
    end
    A->>A: 插入系统 notice（接力留痕，含实际注入形态）
    A-->>F: CreateSessionPayload（新会话）
    F->>F: 跳转新会话（顶部「接力自 <源标题>」徽章）
```

- **建档复用 `createSession` 同口径（工作区形态保真，评审阻塞项）**：`existingWorktreePath` **仅当源 `worktreePath` 非空**时传入（并继承 `worktreeBranch`）；源为普通非 Worktree 会话时**仅传 `cwd: source.cwd`**、新会话 `worktreePath` 保持 `null`——严禁把 `cwd` 填进 `existingWorktreePath`（`createSession` 会据此写 `Session.worktreePath`，误标 Worktree 身份会破坏后续删除清理与共享仓库判定）。继承 `controllerId` / `controllerName` / `controllerWorkspaceId` / `workspaceId` / `tenantId`；MCP 装配按源会话 endpoint 快照（`mcpServerIds` / `customMcpServers`）**为新 sessionId 重新签发**；`providersSync` 装配与失败回退口径与 `create`/`fork` 一致；`acpServerType` = `targetAcpServerType`。
- **血缘与标题**：`handedOffFromSessionId` = 源会话 id；标题 `接力自 <源标题>` 截断至 200（`SESSION_TITLE_MAX_LENGTH` 同口径）。
- **Mode / Model 缺省继承按同类型门控（评审高优项）**：`targetModeId` / `targetModelId` 显式指定则用之；缺省仅当 `targetAcpServerType === source.acpServerType` 时继承源会话 `currentModeId` / `currentModelId`，**跨 Harness 缺省 `null`（目标 Harness 默认配置）**——异构 Harness 的 `modeId`/`modelId` 命名体系不互通，盲目透传异构 ID 可能导致初始化或切换报错。
- **注入形态由 bridge 裁决（路径 A / 路径 B）**：交接包以 `context.handoffPack` 随 `acp:start` 透传；bridge 在 `initialize` 后按 `supportsSystemPrompt()` 裁决——
  - **路径 A（能力命中）**：归一 `{mode:'append', content:[text 块]}` 随 `session/new` 注入（#683 既有口径），回执 `contextDelivery: system_prompt`；**不透传源会话 `systemPrompt`**（那是源 Harness 的角色设定，避免双重注入与人格串味，同 fork 的 D8 口径）；
  - **路径 B（能力未命中）**：`session/new` 成功后经既有提示词下发链路发送首条结构化上下文消息（`metadata.handoffContext: true`），bridge 内重试 1 次，回执 `contextDelivery: first_message`（重试仍失败 → `failed`）。
- **送达失败闭环**：agent-api 收到 `contextDelivery: failed`（或回执超时缺省按 failed 处理）→ 在 `idling` 边沿把交接包写入 `SessionQueuedPrompt`（PENDING）由 #720 既有派发器补发（交接包不丢、会话不清理）；入队也失败 → `HANDOFF_CONTEXT_DELIVERY_FAILED` 走启动失败口径清理。`acp:start` 本身失败（进程/协商/Agent 拒绝）→ 既有启动失败口径（删档 + `removed` + endpoint 吊销）。
- **消息呈现**：路径 B 的首条消息前端渲染为折叠「交接上下文」卡片（不按普通用户消息渲染，沿用 `metadata` 标记区分内部片段的既有先例）。
- **留痕**：新会话插入系统 `notice`（info）：「接力自 <源会话标题>（策略 / 实际注入形态 `contextDelivery`）」，与 #721 回滚留痕同形态。

### 5.3 守卫矩阵（交接前置检查）

| # | 守卫 | 条件 | 拒绝口径 |
|---|---|---|---|
| G1 | 归属 | `findById` `actorFilter(userId)` | `Session not found` |
| G2 | 只读六场景 | `resolveSessionReadOnlyReason`（六场景全量，`WORKGROUP_MEMBER_FAILED` 亦拒绝——交接不属其放行例外） | 逐字 `session is ended` |
| G3 | 源上下文就绪 | `status ∉ {creating, connecting}`、存在可接力工作目录（`worktreePath` 或 `cwd` 非空）、且非工作流节点会话 / 工作组角色会话 | `HANDOFF_SOURCE_UNAVAILABLE` / `HANDOFF_SOURCE_UNSUPPORTED` |
| G4 | 目标 Harness 可用 | 控制器 `acpCapabilities` 中 `targetAcpServerType.available = true`；云会话叠加 CloudHost `status=RUNNING ∧ targetAcpServerType ∈ harnessTypes`（允许集 = `cloudhosts.harnessTypes` ∪ 最新 `cloudcontainers.harnessTypes` 运行期补装，`HarnessType → AcpServerType` 映射，复用 createSession A-11 校验） | `HANDOFF_TARGET_UNAVAILABLE` |
| G5 | 入参边界 | `recentTurnsCount ∈ 1..20`、`customNote` ≤ 2,000 字符、枚举合法 | `BAD_USER_INPUT` |

- **允许的源会话状态**：`idling` / `running`（交接包以发起时刻上下文为准，源会话继续执行不受影响）/ `disconnected` / `ended`（历史交接）。
- **并发口径**：同一源会话多次交接天然独立（各自建档）；建档链路沿用 per-session 串行落库-推送口径，无需新增分布式锁。

### 5.4 失败清理（原子口径）

| 失败点 | 清理动作 |
|---|---|
| MCP endpoint 签发失败 | 删档 + 报错（与 fork 同口径） |
| `acp:start` 下发失败 / 超时 / 进程或协商失败 / Agent 拒绝注入 | 删档 + `removed` 事件 + 吊销 MCP endpoint（启动失败口径；controller-api `cleanupFailedSession` 既有兜底） |
| 交接包送达失败闭环穷尽（bridge 重试后 `contextDelivery: failed`，`idling` 边沿入待发队列也失败） | 同上（`HANDOFF_CONTEXT_DELIVERY_FAILED`）；入队成功则不清理（待发队列补发，交接包不丢） |

任何失败路径**不留脏会话文档**（验收硬要求）；源会话零写入（只读引用），交接中止对源会话无影响。

### 5.5 前端交互模型（设计口径）

| 交互 | 口径 |
|---|---|
| 交接入口 | `SessionHeader` 溢出菜单中与「分叉会话」（`overflow-fork`）**并列**新增「交接到其他 Agent」（`overflow-handoff`）；只读会话与工作流节点会话不挂载（fork 同款 `readOnly || isWorkflowNodeSession` 口径）；提交中禁用防重 |
| 交接弹窗 | 新增 `HandoffSessionDialog`（复用 `NewSessionDialog` 的 Harness/Mode/Model 选择模式）：目标 Harness 下拉**仅列 `available: true` 项**、Mode/Model 可选（`acpServerOptions`；缺省口径见 D14：同 Harness 才沿用当前值、跨 Harness 默认目标默认）、上下文策略单选（摘要 / 最近轮次 / 混合，默认混合）、`includeGitDiff` 开关（默认开）、`customNote` 多行输入（≤2,000 字符计数提示）；「确认交接」「取消」 |
| 提交后 | 自动跳转新会话（沿用新建会话跳转链路）；失败 Toast 呈现错误码对应文案（目标不可用时刷新可选项） |
| 接力徽章 | 新会话顶部与「分叉自 …」（`session-forked-from`）同款新增「接力自 <源标题>」（`session-handed-off-from`）；源会话不可读降级「接力自 会话」；点击回跳源会话 |
| 降级首条消息 | 时间线渲染为折叠「交接上下文」卡片（默认折叠、点击展开），不按普通用户消息渲染 |
| UI/UX 规范 | 遵循 `ui-ux-standards.md`：简体中文文案、最小字号 12px、语义 Token 配色、弹窗内容 `min-w-0` + 断行防横向溢出（L2 browser 层断言） |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 血缘建模 | 独立 `handedOffFromSessionId` | 复用 `forkedFromSessionId` + kind 字段 | **A**（Issue 明确） | 与 `forkedFromSessionId` 并列，「同 Harness 分叉」与「跨 Harness 接力」语义清晰可查、索引独立 |
| D2 | 拉起协议 | `session/new`（`acp:start`） | `session/fork` | **A** | 目标 Harness 无源 ACP 会话上下文（`session/fork` 依赖源 `externalSessionId` 与同 Harness 本地存储）；跨 Harness 必须新会话 + 上下文注入 |
| D3 | 交接包预算 | 24,000 字符 | 对齐 `systemPrompt` 32,000 上限 | **A**（Issue 硬约束） | 低于 `systemPrompt` 上限留余量（标题/包装行不挤占注入额度）；确定性裁剪优先于硬截断 |
| D4 | 上下文注入 | 能力位双路径（systemPrompt / 首条消息降级） | 强制 systemPrompt、不支持即失败 | **A**（Issue + #721 既有口径） | 能力矩阵 `session.systemPrompt` 有 unsupported 的 Harness；降级保证「任意两个可用 AcpServerType 可交接」验收 |
| D5 | 降级首条消息失败 | 回退 `SessionQueuedPrompt` 补发 | 直接失败清理会话 | **A** | 复用 #720 持久化队列与派发器，交接包不丢、会话不浪费；仅入队也失败才清理（不留半初始化现场） |
| D6 | 历史摘要 | 复用最近 `Compaction` + 增量摘要 | 全量重算 | **A**（Issue 明确） | 避免全量重算成本；Compaction 是 Agent 侧已生成的事实源 |
| D7 | 增量摘要生成 | 平台模型网关调用 + 降级关键轮次提取 | 强依赖模型网关 | **A**（Issue 明确） | 无模型网关可用时交接不中断（降级为确定性提取） |
| D8 | 编排会话边界 | 工作流节点会话 / 工作组角色会话拒绝交接（`HANDOFF_SOURCE_UNSUPPORTED`），产物恒为普通用户会话 | 与 fork 一致继承打标 / 静默允许 | **A** | fork 入口本就对工作流节点会话隐藏（`onFork` 挂载口径）；交接产物不应被工作流/工作组生命周期（连带关闭、成员失效判定）误管理；服务层显式拒绝防 API 直调绕过 |
| D9 | 标题与徽章 | 「接力自 <源标题>」 | 以目标 Harness 命名 | **A** | 与「分叉自 <源标题>」口径一致，血缘可读性优先 |
| D10 | 交接包持久化 | 不持久化（即用即弃） | 落库存档 | **A** | 内容全部来自既有事实源，落库产生第二事实源与同步负担；审计由血缘字段 + `notice` 留痕承载 |
| D11 | 同类型目标 | 允许（`targetAcpServerType` 可与源相同） | 强制跨类型 | **A** | 「同 Harness 干净上下文重启」是合理场景；入口文案仍为「交接到其他 Agent」，不制造额外限制 |
| D12 | Git 摘要来源 | **逐字复用 #722（PR #735）落定的 `git:status` 增强回执 / `sessionGitStatus`** | 自建 `git:status` 载荷扩展 / 独立 RPC | **A**（评审阻塞项修正） | #718 明确「P0-3 的 Git 状态/Diff 能力直接支撑 P1-6」；#722 契约已落定（`currentBranch` / ahead-behind / staged-unstaged-untracked 含 `GitFileEntry.additions/deletions`），同事件双形态字段会造成永久漂移，本提案**零扩展** |
| D13 | 注入形态裁决点 | **bridge 侧按 `initialize` 实际能力裁决 + `acp:start:result.contextDelivery` 回执闭环**（交接包随 `acp:start` 载荷 `context.handoffPack` 透传；送达失败由 agent-api 在 `idling` 边沿入待发队列补发） | agent-api 下发前预判能力位 / 同步等待 `idling` 后发首条消息 | **A**（评审阻塞项） | `AcpCapability` 不含 `session.systemPrompt` 能力位（实际能力只有 `initialize` 后已知）；`acp:start` fire-and-forget 且 bridge 对未声明能力静默丢弃 `systemPrompt`——预判会静默丢交接包。与 #721 `acp:rebuild` 双路径先例同构，回执字段使送达结果可观测、可兜底 |
| D14 | Mode/Model 缺省继承 | 仅 `targetAcpServerType === source.acpServerType` 时缺省继承源 `currentModeId`/`currentModelId`；跨 Harness 缺省 `null`（目标默认） | 一律缺省继承源会话当前值 | **A**（评审高优项） | 异构 Harness 的 `modeId`/`modelId` 命名体系不互通，盲目透传异构 ID 可能导致初始化或切换报错（`acp:start` 载荷会直接透传） |
| D15 | 工作区形态保真 | `existingWorktreePath` 仅源 `worktreePath` 非空时传入（继承 `worktreeBranch`）；非 Worktree 源仅传 `cwd` | `existingWorktreePath = worktreePath ?? cwd` | **A**（评审阻塞项） | `createSession` 收到 `existingWorktreePath` 即写 `Session.worktreePath`，把 `cwd` 当 worktree 传会误标 Worktree 身份，破坏删除清理与共享仓库判定 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | #683 会话体验增强 | `CreateSessionInput.systemPrompt`（能力门控注入）、`existingWorktreePath`、`Compaction` 快照、`forkSession` 编排模板（MCP 重签发 / 失败零残留） |
| 依赖 | #720 待发队列 | 降级首条消息的持久化补发兜底（`SessionQueuedPrompt` + 派发器） |
| 依赖 | #721 轮次快照与回滚 | `checkpoint-context.ts` 上下文装配原语；`acp:rebuild` 的「注入双路径」口径先例 |
| 依赖 | #718 P0-3 = Issue #722（Git 变更总览与一键交付，契约已由 PR #735 落定） | `git:status` 增强回执与 `sessionGitStatus` 派生读模型（`currentBranch` / ahead-behind / staged-unstaged-untracked 含 `additions/deletions`）；交接第 5 节**逐字复用、零扩展**（D12） |
| 依赖 | 平台模型网关 | 增量摘要生成需新增「平台侧代调模型网关」客户端（agent-api 内首个补全调用方；复用 `billing-client.createSessionApiKey` / `revokeApiKeyById` 与 `gateway-provider-assembly` 的网关 base URL / `openai-completions` 口径，鉴权/计费沿用 70-模型网关口径）；**与 #722 `generateSessionCommitMessage` 共用同一客户端抽象**（模型选型回退链 / `BillingApiKey` 即用即销 / 402 口径），落地时抽共享模块避免双实现 |
| 约束 | 交接包 24,000 字符硬预算 | 超限按 §5.1 确定性裁剪，禁止无界扫描历史消息 |
| 约束 | 源会话只读引用 | 交接全程零写入源会话（不改状态、不改消息、不关闭）；历史读取排除 `reverted: true` |
| 约束 | 同执行侧同工作区 | 不跨控制器/跨云电脑；目标 Harness 须在源会话控制器可用（云会话叠加 `CloudHost.harnessTypes`）；工作区形态保真（Worktree / 非 Worktree 不互串，§5.2） |
| 约束 | 日志红线 | 交接包内容与 `customNote` 不进日志（只记长度/截断标志）；沿用 `contracts/observability.md` 脱敏名单 |
| 约束 | 能力矩阵零扩展 | 不新增能力位（注入形态经 bridge 既有 `session.systemPrompt` 门控裁决 + `acp:start` / `acp:start:result` 载荷 additive 增量承载） |

## 7. 非功能需求

### 7.1 性能

- **读取有界**：装配仅读「最近 N 轮消息（N ≤ 20）+ 单条最近 Compaction + 计划直读 + 单次 Git RPC」，禁止全量扫描 `acpmessages`。
- **预算与截断**：交接包 ≤ 24,000 字符；单条消息文本截断 2,000 字符；diff stat 清单截断 50 条。
- **超时与降级**：Git RPC 5s、摘要生成 15s，超时一律降级不阻塞；`handoffSession` 端到端 P95 < 10s（含摘要生成），最坏受控于超时上界。
- **前端**：弹窗沿用按需懒加载（Mode/Model 选项点击拉取 + 5 分钟缓存），常驻视图零冗余轮询。

### 7.2 安全

- 归属 `actorFilter` + 只读六场景 + 租户/工作区逐字继承（§3.5）；不产生越权可见的新数据面。
- MCP endpoint 重新签发（token 与新 sessionId 绑定），不复用源会话 token；会话删除级联吊销不变。
- 摘要调用内容不出平台模型网关边界（沿用网关鉴权/计费与脱敏口径）；`customNote` 与交接包内容不进日志、不进错误消息。
- **`BillingApiKey` 即用即销**：摘要调用的会话级 Key 按次临时铸造、`finally` `revokeApiKeyById` 回收（成功/失败/超时都回收），源会话已 `ended` 或交接中途失败不残留 24h 活跃 Key（与 #722 同口径）。
- Git 摘要为只读探测（`git:status` / diff stat），不触碰暂存区 / HEAD / 工作区（与 #721 零污染口径一致）。

### 7.3 可观测性

- `logger.child({ component: 'session-handoff' })`；沿用字段字典（`sessionId` / `controllerId` / `userId` / `tenantId` / `workspaceId` 经 `runWithLogContext` 注入）。
- 关键事件（变量进字段、msg 固定短语）：
  - `info`：`handoff.created`（`sourceSessionId` / `targetAcpServerType` / `strategy` / `contextDelivery: system_prompt | first_message` / `packChars` / `truncated` / `durationMs`），一次交接至多一条；
  - `warn`：单节装配降级（`section` / `reason`）、摘要降级、降级消息回退入队；
  - `error`：编排失败（`err` 字段 + `stage`）。
- Tracing：一次交接一个根 span（`session.handoff`），装配与摘要调用为子 span；高频消息链路不逐条开 span（沿用既有口径）。

## 8. 项目结构（模块落位）

```
contracts/
├── agent-session.graphql            # §3.1 增量（Session.handedOffFromSessionId / 枚举 / 入参 / Mutation）
└── agent-session-websocket.md       # §3.2 增量（acp:start 载荷 context.handoffPack / acp:start:result 回执 contextDelivery）
servers/agent-api/src/
├── services/
│   ├── session-handoff.ts           # 交接包装配 + 编排 + 守卫 + 送达闭环 + 清理（新增）
│   ├── checkpoint-context.ts        # 装配原语复用（#721）
│   ├── session.ts                   # 建档/拉起编排复用（fork 模板；工作区形态保真）
│   ├── session-queue.ts             # idling 边沿补发兜底（#720，复用）
│   └── model-summary-client.ts      # 平台侧代调模型网关客户端（与 #722 共享抽象：选型回退链 / Key 即用即销 / 402）
├── graphql/resolvers/session.ts     # handoffSession + Session.handedOffFromSessionId
└── models/session.ts                # 字段 + 稀疏部分索引
packages/agent-controller/src/acp/   # bridge 注入形态裁决（supportsSystemPrompt 门控双路径）+ contextDelivery 回执
servers/controller-api/src/          # 零改动（git:status 增强回执直接复用 #722 落定契约与服务层）
apps/agent-web/src/
├── components/session/
│   ├── SessionHeader.tsx            # 交接入口 + 「接力自 …」徽章
│   └── HandoffSessionDialog.tsx     # 交接配置弹窗（新增）
└── graphql/{queries,mutations}.ts   # 操作定义 + codegen 重生成
docs/knowledges/domain/              # §头部「领域模型影响」清单
```

## 9. 测试策略（设计维度）

> 行为维度清单（非测试矩阵）；用例拆分、编号与实现由下游「实现方案」节点按 TDD 展开。

- **装配**：五节汇聚完整性；**消息读取过滤 `reverted: true`（#721 已回滚消息绝不入包）**；裁剪优先级顺序（先裁 Git 清单 → 历史摘要 → 最旧轮次 → 计划条目 → 备注）与保底轮次；`strategy` 三档差异（`RECENT_TURNS` 不触发模型调用）；`includeGitDiff=false` 跳过；Compaction 复用与增量摘要；摘要降级为关键轮次提取（含**模型选型回退链逐级断言**、**`BillingApiKey` `finally` 即用即销断言**、**402 静默降级不阻断**）；Git 摘要逐字对齐 #722 `git:status` 增强回执（`currentBranch` / ahead-behind / 三组 `GitFileEntry`），非 Git / RPC 超时静默跳过。
- **拉起与注入**：**注入形态由 bridge 按 `initialize` 实际能力裁决**——能力命中走 `systemPrompt`、未命中降级首条消息（`metadata.handoffContext`），回执 `contextDelivery` 三态断言；`contextDelivery: failed`（含回执超时）在 `idling` 边沿回退待发队列补发、入队也失败才清理；失败原子清理（删档 + removed + endpoint 吊销）；血缘字段、标题「接力自 …」；**工作区形态保真**（源 `worktreePath` 非空才传 `existingWorktreePath` 并继承 `worktreeBranch`，非 Worktree 源仅传 `cwd`、新会话 `worktreePath` 保持 null）；**Mode/Model 缺省按同类型门控**（同 Harness 继承、跨 Harness 缺省 null）；不透传源 `systemPrompt`。
- **守卫**：目标 Harness 不可用（控制器 `available` / 云 `harnessTypes` 双场景）、只读六场景逐字文案、源 `creating`/无目录/工作流节点会话与工作组角色会话拦截、入参边界。
- **前端**：交接弹窗（可用项过滤、策略切换、Mode/Model 缺省口径、备注计数、提交防重、失败刷新可选项）；接力徽章回跳与源不可读降级；折叠「交接上下文」卡片；L2 browser 层窄视口无横向溢出断言。
- **层级落点**：API 集成（`tests/api`，沿用 `session-fork-title-system-prompt.test.ts` 同族风格）承载装配/守卫/清理行为；agent-gear bridge 双路径与 `contextDelivery` 回执（wire 级假 harness 覆盖能力声明/未声明两形态）；前端 L2 unit + browser；E2E（`tests/e2e`）≤ 2 条黄金路径（跨 Harness 交接全链路、降级注入路径）。

## 10. 验收标准

- [ ] 任意两个可用 `AcpServerType` 可在同一工作区无缝交接（Worktree / 非 Worktree 形态各自保真），源会话保持完好只读引用；
- [ ] 交接包正确汇聚 `SessionPlan`、`Compaction` / 增量摘要、最近轮次与 Git 变更摘要（逐字对齐 #722 `git:status` 增强回执），24,000 字符预算内不超长不报错，裁剪优先级确定可测；已回滚（`reverted`）消息不入包；
- [ ] 目标 Harness 不支持 `systemPrompt` 时由 bridge 裁决自动降级为首条上下文提示词并以 `contextDelivery` 回执闭环（送达失败 `idling` 边沿待发队列补发），流程不中断、不静默丢包；
- [ ] 新会话记录 `handedOffFromSessionId`，UI「接力自 <源会话标题>」徽章一键回跳；任何失败路径无残留会话文档；
- [ ] 目标 Harness 不可用（含云 `harnessTypes`）与只读六场景被正确拦截并给出清晰提示；
- [ ] 增量摘要的模型网关调用满足模型选型回退链、`BillingApiKey` 即用即销（`finally` revoke）与 402 静默降级口径；
- [ ] 技术方案评审通过、Contract 评审通过、领域模型已同步更新（`docs/knowledges/domain`）；
- [ ] 后续由下游「实现方案」承接：任务拆解、测试矩阵、上线单与代码级实现（本节点不展开）。

## 11. 相关文档

- [Issue #726：[P1-6] 跨 Harness 会话接力（Portable Handoff）](https://github.com/Deliay/z-agent-gear/issues/726) / [父方案 #718](https://github.com/Deliay/z-agent-gear/issues/718)
- PRD：`docs/product/draft/20261209-portable-handoff.md`
- 关联提案：`docs/engineering/proposals/20261205-feat-acp-session-experience.md`（#683 Fork / systemPrompt / Compaction）、`docs/engineering/proposals/20261207-feat-prompt-queue-steering.md`（#720 待发队列）、`docs/engineering/proposals/20261208-feat-git-checkpoint-revert.md`（#721 上下文装配原语与注入双路径）、`docs/engineering/proposals/20261209-feat-git-changes-delivery.md`（#722 / PR #735：`git:status` 增强回执、`sessionGitStatus`、模型网关客户端「选型回退链 / `BillingApiKey` 即用即销 / 402」口径，本提案逐字复用）
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/observability.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/{00-上下文概览,01-聚合与实体}.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 规范：`docs/engineering/{common-rules,backend-rules,frontend-rules,ui-ux-standards}.md`
