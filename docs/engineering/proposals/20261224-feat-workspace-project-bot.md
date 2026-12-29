---
description: 常驻 Bot（工作区 Bot + 项目 Bot）与分层长期记忆技术提案（Issue #889 / 父方案 #888 P0-1）：Bot 聚合与双运行时统一 Session（runtimeKind=HOSTED_TOOL_LOOP / ACP_CONTROLLER、botId）、服务端托管工具循环（流式模型网关 + 进程内平台工具分发 + 当前用户真实工作区权限隔离 + 按轮次计费）、工作区 Bot 独立记忆表与追加式版本事件（手工编辑/回滚/会话提炼/自动沉淀）、项目 Bot 仓库 .zag/bots/ 文件读写与知识库只读发现、云电脑按需唤醒与 CONTROLLER_OFFLINE 语义、Web 端 Bot 管理与对话闭环
type: Permanent
---

# 常驻 Bot（工作区 Bot + 项目 Bot）与分层长期记忆 - 技术提案

**功能名称**: 常驻 Bot（工作区 Bot + 项目 Bot）与分层长期记忆
**关联 PRD**: [[../../product/draft/20261224-workspace-project-bot.md]]
**关联 Issue**: [Deliay/z-agent-gear#889](https://github.com/Deliay/z-agent-gear/issues/889)（父方案 #888 Phase 1 / P0-1；参考调研 #867 §4.1）
**技术提案版本**: v1.0
**创建日期**: 2026-12-24
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261224-workspace-project-bot`
**领域模型影响**: 新增 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md` 与 `01-聚合与实体.md`；更新 `docs/knowledges/domain/00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`20-工作区/00-上下文概览.md`、`20-工作区/01-聚合与实体.md`、`30-控制器/00-上下文概览.md`、`30-控制器/01-聚合与实体.md`、`40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`80-计费与计量/00-上下文概览.md`、`90-密钥与工具/00-上下文概览.md`、`90-密钥与工具/01-聚合与实体.md`、`B0-知识库/00-上下文概览.md`、`B0-知识库/01-聚合与实体.md`（随本方案同一分支、同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

当前 `z-agent-gear` 的会话均为一次性临时对话，且全部依赖在线控制器上的 ACP 运行时：

- **无跨会话长期记忆**：偏好、团队约定、排错经验没有可审查/可编辑/可回滚的载体；工作区知识库面向团队共享文档，不适合作为单个 Bot 的独立人格记忆；项目约定也没有与仓库一起版本化的载体。
- **无控制器即无法对话**：`Session.controllerId` 为必填、所有对话经 `controller-api` 下发 ACP 命令；用户希望有一个 7×24 在线的平台管家入口，但平台缺少服务端自有的工具调用循环。
- **平台已有能力可复用但未串联**：`servers/agent-api/src/services/llm-api.ts` 已封装 OpenAI/Anthropic SDK 与平台模型网关调用（当前仅非流式文本补全）；`services/mcp-dispatch.ts` 与 `services/platform-mcp-servers.ts` 已具备进程内平台工具分发（`agent-workflow-admin-tools`、`agent-knowledge-base-tools`、`agent-workgroup-*`、`agent-cloud-host-tools`、`agent-valut-tools`、`agent-custom-tools` 等）；`services/control-plane-mcp/*` 已具备显式 `userId` + 工作区上下文裁决的 10 个平台控制面工具；`Session` / `AcpMessage` / SSE / `SessionQueuedPrompt` / `SessionInteraction` 已成熟；`B0-知识库` 已有仓库知识库只读扫描（`.zag/knowledges/` 等）。
- **权限铁律已存在**：`WorkspaceContext.readOnly = type==='global' && role==='developer'` 与 `workspace-scope` 插件是全局工作区只读写拦截的统一入口；但服务端托管工具循环必须严格以**当前对话用户**重建上下文，不能复用 Bot 创建者或 `systemWorkspaceContext`。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 平台一等公民 `Bot` 聚合 | 新增 `bots` 集合与 `contracts/bot.graphql`；支持 `WORKSPACE` / `PROJECT` 两种形态、`HOSTED` / `CONTROLLER` 两种运行方式；工作区内 `slug` 唯一；项目 Bot 强校验控制器与工作目录归属与写入确认 |
| G2 | 双运行时统一 `Session` 模型 | `Session` 扩展 `runtimeKind`（`ACP_CONTROLLER` / `HOSTED_TOOL_LOOP`）与 `botId`；托管会话无控制器依赖、复用现有消息/队列/SSE/交互/计费抽象；项目 Bot 复用 ACP 控制器会话与既有能力门控/降级链路 |
| G3 | 服务端托管工具循环 | `HostedRunner` 装配 Bot 人设 + 长期记忆（>12,000 字符截断并引导记忆读取工具）→ 平台模型网关流式补全（支持 Tool Calling）→ 进程内平台工具分发（控制面/知识库/工作流管理/工作组/云容器/Valut/自定义工具/Bot 记忆工具）→ 流式文本与 ACP 形态工具调用卡片落 `AcpMessage` 并经既有 SSE 推送；单轮最多 16 步工具循环、超时兜底、可停止；按实际 Token 经会话级 `BillingApiKey` 接入 Credits 账本 |
| G4 | 多租户与用户级权限隔离 | 每次工具调用以当前发起用户 `userId` + 会话所属工作区重新解析 `WorkspaceContext`（`runWithRequestAuth` + `runWithWorkspace`）；写类工具在 `readOnly` 上下文显式拒绝；全局工作区 developer 可只读托管对话但所有写类工具被拦截；项目 Bot 会话要求工作区可写（避免控制器 Harness 绕过只读） |
| G5 | 工作区 Bot 独立长期记忆 | 新增 `workspacebotmemories` 与 `workspacebotmemoryevents`；业务行变更（版本 CAS）+ 追加事件原子一致（事件失败回滚业务行）；支持手工编辑、历史分页、回滚（生成新版本）、会话提炼（预览 Diff → 确认应用）、自动沉淀 |
| G6 | 项目 Bot 仓库文件体系 | `.zag/bots/<slug>/{SOUL.md,MEMORY.md}` 为项目 Bot 人设与记忆唯一事实源；新增路径锁定的控制器文件读写命令；仓库知识库扫描新增 `.zag/bots/` 只读来源；不自动 Git 提交；控制器离线展示缓存快照 |
| G7 | 云电脑按需唤醒与错误语义 | `CloudHostWakeService` 复用同一 `CloudHost` 行、`controllerId` 与 `workingDirectoryId` 完成停机云电脑唤醒；`openBotSession` 返回 `CONTROLLER_OFFLINE` / `CLOUD_HOST_WAKE_IN_PROGRESS` / `CLOUD_HOST_WAKE_FAILED` 等明确状态码 |
| G8 | Web 端 Bot 管理与对话闭环 | 新增 Bot 一级入口、工作区/项目两栏管理、配置页强提示与确认、详情页记忆编辑/版本/回滚、Bot 对话视图（复用 `SessionView` + 顶栏记忆抽屉 + 沉淀预览弹窗）；预留工具组扩展挂载位 |

### 1.3 范围

**在范围**

- `contracts/bot.graphql`（新增）、`contracts/agent-session.graphql`（`Session.runtimeKind` / `botId` / 托管会话可空字段 / `openBotSession` 关联）、`contracts/knowledge-base.graphql`（仓库知识库来源新增 `.zag/bots/`）与 `contracts/agent-session-websocket.md`（控制器 Bot 文件命令与 `acp:start.context.botContext`）的契约设计。
- `agent-api`：Bot 聚合与 GraphQL 入口；工作区 Bot 独立记忆与事件；`HostedRunner` 服务端托管工具循环；工具组注册表与进程内平台工具分发；`agent-bot-memory-tools` 平台工具；记忆提炼与预览；项目 Bot 运行时装配与控制器文件同步；云电脑按需唤醒；会话/队列/SSE/计费/通知/待办等既有链路对 `HOSTED_TOOL_LOOP` 的兼容。
- `controller-api` + `agent-gear`：`bot:memory:read` / `bot:memory:write` 路径锁定命令；`acp:start.context.botContext` 能力门控与首条消息降级；仓库知识库扫描新增 `.zag/bots/` 来源。
- `agent-web`：Bot 导航与管理页、创建/配置页（含项目 Bot 强提示与确认）、详情页记忆编辑/版本历史/回滚、Bot 对话视图与记忆抽屉/沉淀弹窗；`SessionView` 对托管会话的差异展示与 Bot 顶栏扩展；仓库知识库视图展示 `.zag/bots/` 来源。
- 领域模型 `docs/knowledges/domain/**` 同步（见头部「领域模型影响」）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- IM 双向交互（`P1-7`）、Cron/Webhook 自动唤醒（`P0-2`）、移动端原生壳（`P2-10`）、`agent-browser-tools` 具体实现（`P2-8`）——仅预留工具组扩展挂载位。
- 新增云端独立 Bot 服务/进程；Bot 运行时全部落在 `agent-api` 现有进程内（单进程/多副本协调见 §5.2）。
- 工作区 Bot 多 Bot 协作、Bot 间消息总线、Bot 市场/模板共享、Bot 定时任务。
- 修改控制面 MCP 的 PAT 鉴权/HTTP 传输协议；控制面工具清单扩展（复用既有 10 个工具定义，Bot 不新增 PAT）。
- 项目 Bot 自动 `git commit` / `git push`；Bot 记忆加密存储（记忆为工作区/仓库内可审查内容，按普通业务数据隔离，不引入新加密原语）。
- 将工作区 Bot 独立记忆迁入平台知识库体系（明确解耦）。
- 新增 `CloudHostStatus` 枚举值（休眠/唤醒复用既有 `STOPPED` / `STARTING` / `RUNNING` 语义）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        UI1["Bot 管理与配置页<br/>工作区 Bot / 项目 Bot 两栏"]
        UI2["Bot 详情页<br/>SOUL / MEMORY 编辑器 / 版本历史 / 回滚"]
        UI3["Bot 对话视图<br/>复用 SessionView + 记忆抽屉 + 沉淀弹窗"]
        UI4["仓库知识库视图<br/>.zag/bots/ 只读来源"]
        UI1 --> UI2
        UI2 --> UI3
    end

    subgraph API["agent-api"]
        GQL["GraphQL<br/>contracts/bot.graphql + agent-session.graphql 增量"]
        BS["BotService<br/>CRUD / 归属校验 / 项目强校验"]
        WMS["WorkspaceBotMemoryService<br/>版本 CAS + 追加事件 + 回滚"]
        DIST["BotDistillService<br/>会话提炼 / Diff 预览 / 应用"]
        HR["HostedRunner<br/>服务端工具调用循环 / 流式 / 取消 / 队列"]
        TR["BotToolRegistry<br/>工具组 → 平台工具 / 权限包装 / 扩展挂载位"]
        PR["ProjectBotRuntime<br/>控制器会话 / botContext 注入 / 仓库文件同步"]
        WK["CloudHostWakeService<br/>休眠云电脑按需唤醒"]
        MCP["mcp-dispatch / platform tool handlers<br/>control-plane · knowledge-base · workflow-admin ·<br/>workgroup · cloud-host · valut · custom-tools · bot-memory"]
        LLM["llm-api 流式 Tool Calling<br/>+ BillingApiKey 按轮次计费"]
        SESS["Session / SessionMessage / SessionQueuedPrompt<br/>SessionInteraction / SessionSSE / SessionLifecycle"]
        GQL --> BS
        GQL --> WMS
        GQL --> DIST
        GQL --> HR
        GQL --> PR
        BS --> WMS
        BS --> PR
        HR --> TR
        TR --> MCP
        HR --> LLM
        HR --> SESS
        PR --> SESS
        PR --> WK
        DIST --> LLM
        DIST --> WMS
        DIST --> PR
    end

    subgraph Ctrl["controller-api + agent-gear"]
        CAPI["session:command 路由<br/>bot:memory:read/write / acp:start.context.botContext"]
        AG["agent-gear<br/>路径锁定 .zag/bots/slug 文件读写<br/>systemPrompt / first_message 降级"]
        KB["仓库知识库扫描<br/>新增 .zag/bots/ 只读来源"]
        CAPI --> AG
    end

    subgraph Data["数据与通道"]
        DB[("MongoDB<br/>bots / workspacebotmemories /<br/>workspacebotmemoryevents / sessions / acpmessages")]
        RD[("Redis<br/>session:message / session:status / SSE /<br/>bot:distill proposal / 分布式锁")]
        MG["平台模型网关<br/>OpenAI 兼容流式 + Tool Calling<br/>Credits 计费"]
        CH["CloudHost / 云控制器<br/>STOPPED → STARTING → RUNNING"]
    end

    UI1 -->|"bots / createBot / updateBot / deleteBot"| GQL
    UI2 -->|"workspaceBotMemory / events / update / revert"| GQL
    UI3 -->|"openBotSession / sendSessionMessage / distillBotMemory"| GQL
    UI4 -->|"repoKnowledgeBases(含 ZAG_BOTS)"| GQL
    SESS --> DB
    SESS --> RD
    WMS --> DB
    DIST --> RD
    BS --> DB
    TR --> RD
    LLM --> MG
    PR -->|"session:command"| CAPI
    CAPI --> RD
    WK --> CH
    KB --> CAPI
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（新增 `contracts/bot.graphql`；`contracts/agent-session.graphql`、`contracts/knowledge-base.graphql` 增量）；`contracts/agent-session-websocket.md` 控制器协议增量 | 追加式字段/枚举/mutation；既有 ACP 会话读侧默认 `runtimeKind=ACP_CONTROLLER`；托管会话 `controllerId`/`controllerName`/`acpServerType` 可空 |
| 后端 | Node.js 24+ / TypeScript strict / Express v5 / GraphQL-Yoga / Mongoose / Vitest | 全部在 `agent-api` 进程内实现；Bot 集合挂 `tenant-scope` + `workspace-scope` 插件 |
| 模型调用 | 现有 `llm-api`（OpenAI SDK）扩展流式 Chat Completions + Tool Calling；平台模型网关 OpenAI 兼容接口 | 复用 `config.cloudHostModelBaseUrl`；每轮铸造短生命周期 `BillingApiKey scope=session`（绑定托管会话 id）并在 `finally` 吊销，Token 用量由模型网关计入 Credits 账本 |
| 工具分发 | 进程内复用 `mcp-dispatch` 平台分支与各平台工具 handler；控制面复用 `control-plane-mcp/tools.ts` 的 `executeTool` 语义 | 不经过 HTTP/PAT/JWT 转发，无网络跳；统一以当前用户 `WorkspaceContext` 执行；新增 `agent-bot-memory-tools` 平台服务 |
| 数据 | MongoDB（`bots`、`workspacebotmemories`、`workspacebotmemoryevents`）；既有 `sessions` / `acpmessages` / `sessionqueuedprompts` / `sessioninteractions` 扩展 | 记忆写入采用条件更新 + 追加事件，事件失败回滚；版本唯一索引 |
| 缓存 / 协调 | Redis（既有 `session:message` / `session:status` / SSE 回环；新增 `bot:distill:{proposalId}` EX 600、`agent-api:lock:hosted-turn:{sessionId}` 等） | 托管轮次 per-session 串行；提炼预览提案短时缓存；不新增外部消息队列 |
| 控制器执行侧 | `controller-api` `session:command` 新增 `bot:memory:read` / `bot:memory:write`；`agent-gear` 新增路径锁定文件 handler 与 `botContext` 注入 | 结果键 `bot:memory:{requestId}` EX 60；`acp:start.context.botContext` 复用现有 `contextDelivery` 语义（`system_prompt` / `first_message` / `failed`） |
| 仓库知识库 | `packages/agent-controller/src/knowledge-bases.ts` 扫描来源扩展；`agent-api` 仓库知识库服务与 GraphQL 枚举扩展 | 新增来源 `ZAG_BOTS`（`.zag/bots/`），每个 Bot 子目录即一个只读知识库 |
| 前端 | React 19 / Apollo Client v4 / Tailwind v4 / lucide 图标 / 既有 `SessionView`、`status-matrix` 语义 Token | 新增 Bot 域页面与组件；遵循三层工作区外壳、字号底线、溢出防御与轮询零卸载规范 |
| 可观测 | pino 结构化日志 + OTel（vendored observability） | 新增 `component` 与 span；记忆/对话/工具参数不落日志明文 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层 | Bot 类型/枚举/查询/变更、Session 扩展、控制器 Bot 文件命令、仓库知识库来源扩展 | `contracts/bot.graphql` 独立文件；`Session` 托管字段可空且读侧归一；错误码与鉴权边界写入契约注释 |
| `BotService` | Bot CRUD、slug 校验与工作区唯一、形态/运行方式校验、项目 Bot 绑定与确认校验、删除级联（工作区记忆/会话结束/项目文件保留） | 全部写路径先 `assertWorkspaceWritable`；控制器/工作目录可见性校验；项目 Bot 写文件失败回滚配置 |
| `WorkspaceBotMemoryService` | 工作区 Bot 记忆读写、版本 CAS、追加事件、回滚、历史分页 | 业务行与事件原子一致；事件只追加；并发冲突返回 `MEMORY_VERSION_CONFLICT`；回滚生成新版本 |
| `HostedRunner` | 托管会话单轮执行：系统提示词装配、模型流式补全、工具调用循环、审批等待、取消、队列衔接、状态/消息事件发布 | 单轮最多 16 步；工具调用超时 60s、单轮超时 5min；AbortController 支持 `cancelGeneration`；per-session 串行锁；每轮短生命周期 `BillingApiKey` |
| `BotToolRegistry` | 工具组到平台工具集的映射、工具 schema 聚合、权限包装、审批元数据、扩展工具组挂载位 | 工具组 slug 可扩展；每次调用重建当前用户 `WorkspaceContext`；写类工具在 `readOnly` 上下文显式拦截；错误归一为工具结果 |
| `BotMemoryTools` | 新增平台 MCP 服务 `agent-bot-memory-tools`（`bot_memory_read` / `bot_memory_append`） | 仅工作区 Bot 托管会话暴露；写入走 `WorkspaceBotMemoryService`（事件 `APPEND`）；同样受工作区只读拦截 |
| `BotDistillService` | 会话提炼（工作区记忆与项目仓库记忆）、Markdown Diff 预览、提案缓存、确认应用、自动沉淀 | 复用平台模型网关（`ModelSummaryClient` 同型：租户账户 → 按次 Key → 调用 → 即用即销）；预览提案存 Redis 短时键，应用校验归属/版本/内容哈希 |
| `ProjectBotRuntime` | 项目 Bot 会话打开/复用、控制器状态与云电脑唤醒编排、仓库 `.zag/bots/<slug>/` 文件读取与注入、写回与提示 | 控制器离线返回 `CONTROLLER_OFFLINE`；云电脑唤醒等待上限 180s；不支持 `systemPrompt` 的 Harness 降级首条上下文消息；不自动 Git 提交 |
| `CloudHostWakeService` | 休眠云电脑唤醒编排（复用同一 CloudHost/controllerId/workingDirectoryId） | CAS `STOPPED → STARTING`；轮换同一控制器 Key；复用规格快照/存储/Harness；等待 `RUNNING` + 控制器在线；失败清理与幂等 |
| 会话与计费兼容 | `SessionMessageService` / `SessionQueueDispatcher` / `SessionSSE` / `SessionLifecycleSubscriber` / `SessionReadOnlyReason` 对 `HOSTED_TOOL_LOOP` 分支 | 托管会话无控制器：`controller-api` 忽略其 `session:message` input 转发；`session:status` 仍走 Redis 供队列/通知/计费吊销消费；会话级 Key 终态吊销沿用 |
| 控制器与扫描 | `bot:memory:read/write` 路由与 `agent-gear` 路径锁定 handler；`acp:start.context.botContext`；仓库知识库 `ZAG_BOTS` 扫描 | slug/文件名白名单；`realpath` 边界校验；原子写；文件 ≤1 MiB；扫描不要求 `knowledge-base.json`（合成 schema） |
| `agent-web` | Bot 一级导航与两栏列表、配置/详情/对话页、记忆抽屉、沉淀 Diff 弹窗、项目 Bot 强提示、仓库知识库来源展示、托管会话差异渲染 | 复用 `SessionView` / 工具卡片 / 审批卡片 / 语音输入；Apollo codegen 同步新契约；移动端在会话域内提供 Bot 入口 |

## 3. API 契约设计

### 3.1 新增 `contracts/bot.graphql`

```graphql
enum BotScope {
  WORKSPACE
  PROJECT
}

enum BotRuntimeMode {
  HOSTED
  CONTROLLER
}

enum WorkspaceBotMemoryEventAction {
  CREATE
  UPDATE
  APPEND
  REVERT
  DISTILL
}

# SessionRuntimeKind 定义于 contracts/agent-session.graphql（此处直接引用，避免跨文件重复声明）

type Bot {
  id: ID!
  workspaceId: ID!
  scope: BotScope!
  slug: String!
  name: String!
  description: String
  avatar: String
  # 工作区 Bot：独立存储的人设正文；
  # 项目 Bot：投影仓库 .zag/bots/<slug>/SOUL.md（控制器离线时为最近一次成功读取的只读快照）
  soulMarkdown: String!
  runtimeMode: BotRuntimeMode!
  controllerId: ID
  workingDirectoryId: ID
  # 只读派生：绑定项目展示信息（离线仍可展示；无绑定为 null）
  controllerName: String
  workingDirectoryName: String
  controllerOnline: Boolean
  # 只读派生：项目 Bot 最近一次成功同步仓库文件的时间（无绑定/未同步为 null）
  soulSyncedAt: String
  memorySyncedAt: String
  defaultHarnessKey: String
  defaultModelId: ID
  defaultModeId: String
  # 启用工具组 slug 列表（服务端按注册表校验；未知组拒绝保存）
  enabledToolGroups: [String!]!
  autoDistillMemory: Boolean!
  # 仅 PROJECT 形态有效；默认 false
  autoWakeCloudHost: Boolean!
  createdAt: String!
  updatedAt: String!
}

# 可选工具组元数据（驱动前端表单与扩展挂载位展示）
type BotToolGroupMeta {
  key: String!
  label: String!
  description: String!
  defaultEnabled: Boolean!
  # 预留扩展位（如 browser）为 true：可展示但当前无实际工具
  reserved: Boolean!
}

type WorkspaceBotMemory {
  botId: ID!
  contentMarkdown: String!
  version: Int!
  updatedAt: String!
}

# 项目 Bot 仓库 .zag/bots/<slug>/MEMORY.md 视图（在线读实时文件；离线回退只读快照）
type ProjectBotMemory {
  botId: ID!
  contentMarkdown: String!
  sha256: String
  syncedAt: String
  # true = 控制器离线，内容为最近一次成功读取的只读快照
  isOfflineSnapshot: Boolean!
  # 写入成功后提示：已写入仓库 .zag/bots/<slug>/MEMORY.md，请视需要自行提交 Git
  notice: String
}

type WorkspaceBotMemoryEvent {
  id: ID!
  botId: ID!
  version: Int!
  action: WorkspaceBotMemoryEventAction!
  contentMarkdown: String!
  actorName: String!
  summary: String
  # 提炼事件（手工提炼或自动沉淀）来源会话；其余动作为 null
  sourceSessionId: ID
  createdAt: String!
}

input CreateBotInput {
  scope: BotScope!
  slug: String!
  name: String!
  description: String
  avatar: String
  soulMarkdown: String
  # WORKSPACE 缺省 HOSTED；PROJECT 仅允许 CONTROLLER
  runtimeMode: BotRuntimeMode
  controllerId: ID
  workingDirectoryId: ID
  defaultHarnessKey: String
  defaultModelId: ID
  defaultModeId: String
  # 缺省 = 注册表 defaultEnabled 组（control_plane / knowledge_base / workflow_admin /
  # workgroup / cloud_host / valut / custom_tools；WORKSPACE+HOSTED 自动并入 bot_memory）
  enabledToolGroups: [String!]
  autoDistillMemory: Boolean = false
  autoWakeCloudHost: Boolean = false
  # PROJECT 形态必须为 true（写入 .zag/bots/ 强提示确认）；否则 REPO_WRITE_CONFIRMATION_REQUIRED
  repoWriteAcknowledged: Boolean = false
}

input UpdateBotInput {
  name: String
  description: String
  avatar: String
  soulMarkdown: String
  runtimeMode: BotRuntimeMode
  controllerId: ID
  workingDirectoryId: ID
  defaultHarnessKey: String
  defaultModelId: ID
  defaultModeId: String
  enabledToolGroups: [String!]
  autoDistillMemory: Boolean
  autoWakeCloudHost: Boolean
  # 修改 PROJECT 形态绑定项目/控制器/工作目录（或人设/运行方式）时必须为 true
  repoWriteAcknowledged: Boolean = false
}

enum BotOpenSessionErrorCode {
  CONTROLLER_OFFLINE
  CLOUD_HOST_WAKE_IN_PROGRESS
  CLOUD_HOST_WAKE_FAILED
  CONTROLLER_NOT_FOUND
  WORKING_DIRECTORY_NOT_FOUND
  HARNESS_NOT_AVAILABLE
  WORKSPACE_READ_ONLY
}

type OpenBotSessionPayload {
  session: Session
  reused: Boolean!
  errorCode: BotOpenSessionErrorCode
  errorMessage: String
}

type DistillBotMemoryPayload {
  # previewOnly=true 时生成提案并返回 proposalId；确认时携带 proposalId 且 previewOnly=false 精确应用同一提案
  proposalId: ID
  previewOnly: Boolean!
  applied: Boolean!
  target: BotScope!
  baseVersion: Int
  proposedContentMarkdown: String
  diff: String
  # PROJECT 应用后提示：已写入 .zag/bots/<slug>/MEMORY.md，请视需要自行提交 Git
  notice: String
}

extend type Query {
  bots(scope: BotScope, workingDirectoryId: ID): [Bot!]!
  bot(id: ID!): Bot
  botToolGroups: [BotToolGroupMeta!]!
  workspaceBotMemory(botId: ID!): WorkspaceBotMemory
  workspaceBotMemoryEvents(botId: ID!, limit: Int = 50, before: ID): [WorkspaceBotMemoryEvent!]!
  # 仅 PROJECT 形态；在线读仓库 MEMORY.md，离线返回最近成功读取的只读快照
  projectBotMemory(botId: ID!): ProjectBotMemory!
}

extend type Mutation {
  createBot(input: CreateBotInput!): Bot!
  updateBot(id: ID!, input: UpdateBotInput!): Bot!
  deleteBot(id: ID!): Boolean!
  # forceNew=false 时复用「当前用户与该 Bot」最近一个未结束（未归档）会话；true 创建新会话
  openBotSession(botId: ID!, forceNew: Boolean = false): OpenBotSessionPayload!
  updateWorkspaceBotMemory(
    botId: ID!
    contentMarkdown: String!
    summary: String
    # 乐观并发：提供时与当前版本不一致返回 MEMORY_VERSION_CONFLICT
    expectedVersion: Int
  ): WorkspaceBotMemory!
  revertWorkspaceBotMemory(botId: ID!, targetVersion: Int!): WorkspaceBotMemory!
  # 仅 PROJECT 形态；在线写仓库 .zag/bots/<slug>/MEMORY.md（expectedSha256 防覆盖）
  updateProjectBotMemory(
    botId: ID!
    contentMarkdown: String!
    expectedSha256: String
  ): ProjectBotMemory!
  # previewOnly 缺省 true；previewOnly=false 且带 proposalId 时应用已预览提案；
  # previewOnly=false 且无 proposalId 时即时提炼并应用
  distillBotMemory(
    sessionId: ID!
    botId: ID!
    previewOnly: Boolean = true
    proposalId: ID
    summary: String
  ): DistillBotMemoryPayload!
}
```

**校验规则**

| 规则 | 说明 |
|---|---|
| `slug` | 正则 `^[a-z0-9][a-z0-9-]{0,63}$`；工作区内唯一；创建后不可变（`UpdateBotInput` 不提供 `slug`，无任何改名/移动目录入口） |
| `name` | trim 后 1~64 字符；`description` ≤ 2,000 字符；`avatar` 仅允许 http/https 或内置预设标识，≤ 2,048 字符 |
| `soulMarkdown` | ≤ 200,000 字符（项目 Bot 文件同步受仓库知识库 1 MiB 单文件上限约束，超限提前拒绝） |
| `runtimeMode` | `WORKSPACE` 缺省 `HOSTED`，`HOSTED` 时 `controllerId` / `workingDirectoryId` 必须为空；`CONTROLLER` 时两者必填且归属校验通过；`PROJECT` 仅允许 `CONTROLLER` 且两者必填 |
| `defaultHarnessKey` | 仅 `CONTROLLER` 运行方式可设；格式同 Harness key；非空时须为当前工作区可见 Harness（`controller` 可用性在打开会话时再次校验） |
| `defaultModelId` | 非空时须为当前用户/工作区可见模型；为空时按确定性优先级选取：当前租户可见启用模型中 `scope=global` 优先 → `sortOrder` 升序 → `createdAt` 升序 → `_id` 升序（仍无则 `MODEL_UNAVAILABLE`） |
| `enabledToolGroups` | 去重；必须存在于 `BotToolRegistry` 注册表；缺省 = 注册表 `defaultEnabled` 组（`control_plane` / `knowledge_base` / `workflow_admin` / `workgroup` / `cloud_host` / `valut` / `custom_tools`）；`WORKSPACE + HOSTED` 自动并入 `bot_memory`（显式移除无效）；`PROJECT` 不暴露 `bot_memory` 组（按项目文件/知识库体系） |
| `repoWriteAcknowledged` | `PROJECT` 创建、更新绑定字段（`controllerId` / `workingDirectoryId` / `soulMarkdown` / 运行方式）时必须为 `true`；否则 `REPO_WRITE_CONFIRMATION_REQUIRED` |
| `contentMarkdown` | ≤ 200,000 字符；`expectedVersion` 提供时必须为正整数且等于当前版本；项目 Bot 文件内容另受 ≤1 MiB 字节上限约束 |
| `targetVersion` | 必须为已存在的历史版本号且 ≥1 |
| 项目 Bot 创建前置 | 绑定控制器须在线且（云类型）`CloudHost.status='RUNNING'` 可执行仓库文件写入；离线/休眠时拒绝创建并返回 `CONTROLLER_OFFLINE`（不在创建阶段触发唤醒/计费） |
| `workspaceBotMemory*` / `revertWorkspaceBotMemory` | 仅 `WORKSPACE` 形态；`PROJECT` 返回 `workspace bot memory not supported for project bot` |
| `projectBotMemory` / `updateProjectBotMemory` | 仅 `PROJECT` 形态；`WORKSPACE` 返回 `project bot memory not supported for workspace bot`；写入要求控制器在线（离线返回 `CONTROLLER_OFFLINE`），`expectedSha256` 不匹配返回 `MEMORY_VERSION_CONFLICT` |

**错误码 / 文案白名单（GraphQL 错误逐字透传，未命中收敛 `internal error`）**

| code / 文案 | 触发场景 |
|---|---|
| `Not authenticated` | 未登录 |
| `workspace not found` | 无工作区上下文 / 工作区不可见 |
| `global workspace is read-only` | 全局工作区 developer 执行 Bot/记忆写操作、沉淀应用 |
| `Bot not found` | Bot 不存在/不可见/已删除 |
| `Bot slug already exists` | 工作区 slug 冲突 |
| `invalid bot slug` / `invalid bot name` / `invalid bot description` / `invalid bot avatar` / `invalid bot soul` | 字段格式或长度非法 |
| `invalid tool group: <group>` | 未知工具组 |
| `project bot requires controller and working directory` | 项目 Bot 缺少绑定或尝试 HOSTED |
| `workspace bot hosted runtime must not bind controller` | 托管工作区 Bot 携带控制器/工作目录 |
| `REPO_WRITE_CONFIRMATION_REQUIRED` | 项目 Bot 未确认写入 `.zag/bots/` |
| `controller not found` / `working directory not found` | 绑定资源不可见/不属于当前工作区/不匹配 |
| `harness not available: <key>` | 默认 Harness 不可见/不可用 |
| `model not found` | 默认模型不可见/不存在 |
| `bot memory not found` | 工作区 Bot 记忆不存在/非工作区 Bot |
| `workspace bot memory not supported for project bot` | 对项目 Bot 调用工作区独立记忆接口 |
| `project bot memory not supported for workspace bot` | 对工作区 Bot 调用项目 Bot 记忆接口 |
| `MEMORY_VERSION_CONFLICT` | 手工编辑/回滚/沉淀应用版本不一致，或项目 Bot 文件 `expectedSha256` 不匹配 |
| `memory content too large` | 记忆正文超过 200,000 字符或文件超过 1 MiB |
| `memory version not found` | 回滚目标版本不存在 |
| `distill proposal expired` / `distill proposal mismatch` | 预览提案过期/归属或内容不匹配 |
| `CONTROLLER_OFFLINE` | 项目 Bot 控制器离线（含创建项目 Bot 时控制器离线/云电脑休眠；payload `errorCode` 同码） |
| `CLOUD_HOST_WAKE_IN_PROGRESS` / `CLOUD_HOST_WAKE_FAILED` | 唤醒等待超时/启动失败（payload `errorCode`） |
| `WORKSPACE_READ_ONLY` | 全局工作区 developer 发起项目 Bot 控制器会话（payload `errorCode`） |
| `session is ended` | 托管会话已结束/删除后继续发送；或项目 Bot 会话已结束需先 `openBotSession` 重建 |
| `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE` | 模型网关 402 / 不可用（写入会话错误消息并结束本轮）；无默认模型可选时同样返回 `MODEL_UNAVAILABLE` |
| `bot memory tool unavailable` | 项目 Bot 或未启用记忆工具时调用 Bot 记忆工具 |

### 3.2 `contracts/agent-session.graphql` 增量

```graphql
enum SessionRuntimeKind {
  ACP_CONTROLLER
  HOSTED_TOOL_LOOP
}

type Session {
  # ...既有字段...
  # 运行时类型；存量 ACP 会话读侧归一为 ACP_CONTROLLER
  runtimeKind: SessionRuntimeKind!
  # 归属 Bot（Bot 会话才有；普通会话为 null）
  botId: ID
  # 托管会话无控制器：controllerId / controllerName / acpServerType 对 HOSTED_TOOL_LOOP 为 null
  controllerId: ID
  controllerName: String
  acpServerType: String
}
```

**兼容口径**

- `Session.runtimeKind` 非空；旧会话与 `controller-api` 写路径不携带时读侧归一 `ACP_CONTROLLER`。
- `Session.controllerId` / `controllerName` / `acpServerType` 由非空改为可空，仅 `HOSTED_TOOL_LOOP` 会话返回 `null`；既有 ACP 会话仍恒有值。前端按 `runtimeKind` 分支渲染，不因空值崩溃。
- `sessions(controllerId, includeWorkflowSessions, archived)` 既有过滤不变；托管会话 `controllerId` 为空，`sessions(controllerId: X)` 不返回托管会话；不新增专用列表查询，会话列表按当前工作区可见性返回。
- `sendSessionMessage` / `cancelGeneration` / `updateSessionTitle` / `archiveSession` / `deleteSession` / `sessionMessages` / `sessionInteractions` / `sessionReviews` 对托管会话复用既有归属与只读判定；`sendSessionMessage` 对托管会话路由到 `HostedRunner`。
- `Session.systemPrompt` 对项目 Bot 为创建时注入的 Bot 上下文快照；托管会话为 `null`（人设与记忆每轮由 Bot 当前配置装配）。
- `openBotSession` 归入 `contracts/bot.graphql`；返回 `Session` 时遵循上述字段语义。

### 3.3 控制器协议与事件增量（`contracts/agent-session-websocket.md`）

#### 3.3.1 控制器文件命令（项目 Bot 人设与记忆）

新增 `session:command` 类型（`controller-api` 定向下发，结果写 Redis `bot:memory:{requestId}` EX 60 并发布 `session:command` 响应；沿用现有 `fs:read-file` 同型轮询口径）：

| 命令 | 载荷 | 回执 |
|---|---|---|
| `bot:memory:read` | `{ type, requestId, controllerId, workingDirectoryId, workingDirectoryPath, slug, file: 'SOUL.md' \| 'MEMORY.md' }` | `{ success, content?, sha256?, path, error? }` |
| `bot:memory:write` | `{ type, requestId, controllerId, workingDirectoryId, workingDirectoryPath, slug, file, content, expectedSha256? }` | `{ success, sha256?, path, error? }` |

**执行侧不变量（`agent-gear`）**

- `slug` 必须匹配 `^[a-z0-9][a-z0-9-]{0,63}$`；`file` 仅允许 `SOUL.md` / `MEMORY.md`；目标路径固定 `<workingDirectoryPath>/.zag/bots/<slug>/<file>`，不接受任意相对/绝对路径。
- 写入前解析目录与文件的 `realpath`，拒绝符号链接逃逸与越界；目录不存在时创建 `.zag/bots/<slug>`；原子写（临时文件 + rename）；单文件内容 ≤ 1 MiB（与仓库知识库单文件上限同源）；写入前若提供 `expectedSha256` 则比对当前文件哈希，不匹配返回 `sha256_mismatch`，不覆盖。
- 只读失败文案白名单：`invalid slug` / `invalid file` / `path out of bounds` / `file too large` / `sha256_mismatch` / `permission denied` / `not found`。

#### 3.3.2 `acp:start` / `acp:resume` 上下文注入扩展

- `session:command` `acp:start` 的 `context` 载荷扩展可选 `botContext?: string`（与 `handoffPack` 并列；项目 Bot 使用）。`agent-gear` 按既有 `contextDelivery` 语义处理：
  - Agent 声明 `session.systemPrompt` → 与 `systemPrompt` 合并（`systemPrompt` 原文在前，`botContext` 追加）并随 `session/new` 下发，`contextDelivery='system_prompt'`；
  - 未声明 → 通过 `first_message` 路径在首轮 prompt 前注入为上下文块（不落用户消息流或标记 `metadata.botContext=true`），`contextDelivery='first_message'`；
  - 两条路径均失败 → `contextDelivery='failed'`，由 `agent-api` 回退到待发队列补发首条上下文消息。
- 既有 `handoffPack` 语义零变更；`botContext` 与 `handoffPack` 同时存在时分别按各自能力注入。

#### 3.3.3 托管运行时事件契约（复用现有通道）

| 通道 | 方向 | 载荷要点 |
|---|---|---|
| `session:message` | agent-api → Redis → SSE | 复用既有 `{ sessionId, message }` 信封；托管输出写入 `AcpMessage` 后发布。助手流式文本使用稳定 `messageId`（`hosted:assistant:{turnId}`）做 upsert 合并；工具调用使用 ACP v2 同形 `type='tool_call'` 消息（`content: { sessionUpdate:'tool_call', toolCallId, title, kind, status, rawInput? }`），更新以 `messageId='hosted:tool:{toolCallId}'` + `sessionUpdate:'tool_call_update'` upsert，`rawOutput` 携带结果摘要（≤64 KiB 截断）；工具失败 `status='failed'`；用量写 `usage_update`（沿用 `type='text'` + `content={sessionUpdate:'usage_update',used,size}`）。 |
| `session:status` | agent-api → Redis → SSE/订阅者 | 托管轮次发布 `{ sessionId, status:'running'|'idling'|'ended', promptCompleted?, statusSeq?, ... }`；`idling + promptCompleted:true` 触发既有 `SessionLifecycleSubscriber`（队列派发、通知、工作流感知）与 `SessionSSE`；`statusSeq` 托管侧本地单调递增。 |
| `session:queue` | agent-api 回环 | 复用 `SessionQueuedPrompt` 队列事件；托管会话入队/派发/取消沿用既有信封；`SessionQueueDispatcher` 按 `runtimeKind` 分支（`HOSTED_TOOL_LOOP` 派发后调用 `HostedRunner.enqueueTurn` 而非发布 `acp:prompt`）。 |
| SSE（`/api/sessions/:id/stream`） | agent-api → 浏览器 | 复用 `history` / `status` / `message` / `queue:changed` / `queue:error` / `session_interaction` / `session_review_*` 事件；托管会话无终端/子会话/checkpoint 事件。 |
| `session_interaction` | agent-api → SSE | 需要审批的工具调用创建 `SessionInteraction`（`kind=PERMISSION`，复用 `respondPermission` 响应链路与 15 分钟超时），SSE 事件沿用既有载荷。 |
| Redis 跨副本控制 | agent-api 内部 | `session:hosted:cancel`（`cancelGeneration` 在任意副本发布 `{sessionId, reason}`，持有轮次锁的 `HostedRunner` 副本订阅后 Abort 当前模型流与在途工具）；`permission:response` / `elicitation:response`（复用既有交互响应频道，托管审批等待器订阅 `sessionId` 对应响应；同时以 `SessionInteraction` 状态 1s 轮询兜底防 Pub/Sub 丢失，15 分钟超时 CAS 收敛）；`agent-api:lock:hosted-turn:{sessionId}`（单轮互斥，TTL 续租）；`bot:distill:{proposalId}`（EX 600，存 `{userId,tenantId,workspaceId,botId,sessionId,target,baseVersion,baseSha256,proposedContentMarkdown,diff}`，应用后删除）。 |

#### 3.3.4 `controller-api` 对托管会话的隔离

- `controller-api` 的 `session:message` 订阅仅处理存在 `controllerId` 且 `runtimeKind='ACP_CONTROLLER'` 的会话的 `input` 转发；`HOSTED_TOOL_LOOP` 会话的 `session:message` 输入事件被忽略（避免向空控制器发布 `acp:prompt`）。
- `SessionReadOnlyReason` 托管会话新增判定：`ended`/已删除 → 写路径统一 `session is ended`；Bot 被删除且会话未结束 → 结束会话并只读回看。
- 托管会话不进入控制器状态/心跳/终端/PTY/checkpoint 等控制器专属链路。

### 3.4 仓库知识库契约增量（`contracts/knowledge-base.graphql`）

- `RepoKnowledgeBaseSource` 枚举新增 `ZAG_BOTS`（`.zag/bots/` 来源）；`repoKnowledgeBases` / `repoKnowledgeBaseDocumentChildren` / `repoKnowledgeBaseDocument` 复用既有返回结构。
- `.zag/bots/<slug>/` 下存在 `SOUL.md` 或 `MEMORY.md` 时即识别为一个只读知识库：`folder=<slug>`、`name` 取 `SOUL.md` 首个一级标题或 `Bot.name`（无则 slug）、`description` 固定说明「项目 Bot 人设与长期记忆（仓库 `.zag/bots/` 只读来源）」；`documents` 递归收集 `.md`（同既有 1 MiB 单文件 / 单文件夹 ≤1000 子项上限）。
- 该来源不进入平台知识库 MCP 工具（仓库知识库口径不变），平台无写入口；写入唯一路径为 Bot 编辑/沉淀经控制器命令落文件。

### 3.5 鉴权与多租户边界

| 边界 | 设计 |
|---|---|
| GraphQL 鉴权 | 全部 Bot Query/Mutation 需登录 + 有效 `x-workspace-id`；工作区可见性沿用 `resolveWorkspaceContext`；无上下文 → `workspace not found` |
| 工作区写权限 | Bot 创建/更新/删除、工作区记忆编辑/回滚、沉淀应用、项目 Bot 文件写入均先 `assertWorkspaceWritable`；全局工作区 developer → `global workspace is read-only`（workspace-scope 插件 + 服务层双保险） |
| Bot 数据隔离 | `bots`、`workspacebotmemories`、`workspacebotmemoryevents` 挂 `tenant-scope` + `workspace-scope`（`workspaceId`）；查询/写入走插件 + `actorFilter`；跨工作区不可见 |
| Bot 会话归属 | Bot 会话按**个人归属**隔离：`Session.userId === 当前用户 id` 才能复用/读写/取消；`openBotSession` 复用查询必须带 `{userId: 当前用户, workspaceId, botId, status:{$ne:'ended'}, archivedAt:null}`，禁止复用其他成员（含管理员）的会话；`HostedRunner` 入口再次校验 `session.userId === initiatorUserId`，不一致拒绝执行并记 `warn` |
| 项目绑定归属 | `controllerId` 必须为当前工作区可见控制器（`Controller.findOne({_id, ...actorFilter})`）；`workingDirectoryId` 必须属于该控制器且未删除/可用（打开会话时校验 `isEnabled`）；不可见统一 `controller not found` / `working directory not found`；`Bot.controllerName` / `workingDirectoryName` / `controllerOnline` 为只读派生字段（不依赖离线会被过滤的工作目录选择器，离线仍可展示绑定项目名） |
| 工具调用权限（核心铁律） | `HostedRunner` 每轮/每次工具调用使用**当前发起用户 `userId`** + 会话 `workspaceId` 调用 `resolveWorkspaceContext(user, workspaceId)` 重建 `WorkspaceContext`，在 `runWithRequestAuth({user, workspace}, () => runWithWorkspace(workspace, ...))` 中执行工具；禁止使用 Bot 创建者 `userId`、禁止 `systemWorkspaceContext`（role=admin 系统上下文）用于用户对话 |
| 写类工具拦截 | 工具注册表为每个工具声明 `write: boolean`；调用前若 `workspace.readOnly && tool.write` 直接返回 `{ code:'READ_ONLY_WORKSPACE', message:'global workspace is read-only' }`（不进入服务层）；服务层 `assertWorkspaceWritable` / 插件写拦截作为第二道防线；**知识库写工具同样在注册表层被拦截**（不沿用 B0 库级放行写，Issue #889 要求全局工作区 developer 对话时所有写类工具一律只读拦截） |
| 自动沉淀只读保护 | `autoDistillMemory` 执行前按**本轮发起用户**重建 `WorkspaceContext`；若 `workspace.readOnly===true`（全局工作区 developer）则跳过自动沉淀写入（不调用模型、不写记忆/文件、不产生事件）；手工沉淀/编辑/回滚本就要求工作区可写。项目 Bot 自动沉淀同样受此约束 |
| 托管对话准入与受控写边界 | `openBotSession`（HOSTED）允许工作区可见成员（含全局工作区 developer）创建/打开**自己**的托管会话；托管会话的 Session 行创建/状态迁移由 `SessionStoreContext` 受控写入（见 §5.1），不因全局只读拒绝创建对话载体，但该上下文仅包裹 Session 集合自身的创建/状态迁移（`creating→idling↔running→ended`）与标题/归档元数据，**绝不**包裹工具调用、消息写入之外的工作区资源写操作；消息/队列/交互集合本身不挂 workspace-scope，按会话个人归属校验写入 |
| 全局 developer 托管会话操作边界 | 仅对自己创建的 `HOSTED_TOOL_LOOP` 会话放行：`sendSessionMessage`、`cancelGeneration`、`enqueueSessionPrompt`（入队）、`updateQueuedPrompt`/`deleteQueuedPrompt`/`steerSession`/`dispatchQueuedPrompt`（自己会话队列）、`respondPermission`/`respondElicitation`（自己会话交互）、`updateSessionTitle`、`archiveSession`、`closeSession`、`deleteSession`；禁止：创建/更新/删除 Bot 与记忆、沉淀应用、`forkSession`/`handoffSession`/`resumeSession`/`revertSessionToCheckpoint`/`undoCheckpointRevert`/`createSessionPtyToken`/`cancelSessionTerminal`/`setSessionMode`/`setSessionModel`/`setSessionConfigOption`（托管会话不支持或属工作区写）以及任何工作区资源写类工具 |
| `assertSessionWritable` 双运行时口径 | `ACP_CONTROLLER`：保持既有判定（归属 `actorFilter` + 只读六场景：`WORKSPACE_MISSING`/`CONTROLLER_MISSING`/`CLOUD_HOST_DESTROYED`/`WORKGROUP_MEMBER_DESTROYED`/`WORKGROUP_MEMBER_FAILED`/`WORKGROUP_ARCHIVED`），写路径拒绝统一 `session is ended`；全局工作区 developer 的控制器会话创建仍由 `sessionService.create` 的 `assertWorkspaceWritable` 拦截。`HOSTED_TOOL_LOOP`：新增个人归属判定（`session.userId === currentUser.id`，否则 `Session not found`）+ 会话状态判定（`ended`/Bot 已删除/会话已删除 → `session is ended`）；不查控制器/工作目录/云容器（无控制器），不把 `workspace.readOnly` 作为会话对话写入的拒绝条件（写类工具另按注册表层拦截）；Bot 配置/记忆/文件写入仍走 `assertWorkspaceWritable` |
| 项目 Bot 会话准入 | `openBotSession`（PROJECT / WORKSPACE+CONTROLLER）要求 `assertWorkspaceWritable`（全局工作区 developer → `WORKSPACE_READ_ONLY`），避免控制器 ACP Harness 本地写能力绕过工作区只读；会话创建走 `sessionService.create` 既有归属与写校验；`sendSessionMessage` 对项目 Bot 会话先复核绑定控制器/云电脑状态，休眠云电脑且 `autoWakeCloudHost=true` 时触发唤醒并等待，离线本地返回 `CONTROLLER_OFFLINE`，不落消息 |
| 记忆工具权限 | `bot_memory_read` 只读；`bot_memory_append` 声明 `write:true` 并调用 `WorkspaceBotMemoryService`（内部再次 `assertWorkspaceWritable`）；仅 `WORKSPACE + HOSTED` 会话暴露该组工具；项目 Bot 不暴露 |
| 控制器文件命令权限 | `bot:memory:read/write` 由 `agent-api` 仅针对项目 Bot 绑定工作目录签发；`controller-api` 校验 `controllerId` 归属在线；`agent-gear` 再按 `workingDirectoryPath` + `slug` + 文件名白名单与 `realpath` 边界执行 |
| 模型 Key | 托管每轮铸造 `BillingApiKey scope=session`（`ownerType:'tenant'`, `ownerId: session.tenantId`, `sessionId: hostedSession._id`），仅内存持有，`finally` 即用即销；会话终态沿用 `SessionLifecycleSubscriber` 的 `revokeApiKeysBySession` 兜底 |
| 日志脱敏 | 记忆正文、人设正文、对话文本、工具参数/结果、模型 Key 一律不进日志；沿用 `REDACT_PATHS` 与日志字段白名单（仅 id、toolName、status、durationMs、tokens、error code） |

## 4. 数据模型

### 4.1 MongoDB 集合设计

#### `bots`（Bot，新增）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `userId` | ObjectId → User | 必填，index | 创建者（归属与审计；不代表工具执行身份） |
| `tenantId` | ObjectId → Tenant | 必填，index | 租户隔离 |
| `workspaceId` | ObjectId → Workspace | 必填，index | 工作区归属 |
| `scope` | String enum `WORKSPACE` / `PROJECT` | 必填 | 形态 |
| `slug` | String | 必填 | 工作区内唯一；`^[a-z0-9][a-z0-9-]{0,63}$`；创建后不可变 |
| `name` | String | 必填 | 1~64 |
| `description` | String | 默认 `''` | ≤2,000 |
| `avatar` | String | 默认 null | ≤2,048 |
| `soulMarkdown` | String | 默认 `''` | 仅 WORKSPACE 权威存储；PROJECT 恒 null（事实源为仓库 `SOUL.md`） |
| `soulMarkdownCache` | String | 默认 null | 仅 PROJECT：最近一次成功从仓库读取的 SOUL 只读快照（离线展示用，不参与写入） |
| `soulSyncedAt` | Date | 默认 null | PROJECT 最近一次成功同步 SOUL.md 的时间 |
| `memoryMarkdownCache` | String | 默认 null | 仅 PROJECT：最近一次成功从仓库读取的 MEMORY 只读快照（离线展示用，不参与写入） |
| `memorySyncedAt` | Date | 默认 null | PROJECT 最近一次成功同步 MEMORY.md 的时间 |
| `runtimeMode` | String enum `HOSTED` / `CONTROLLER` | WORKSPACE 默认 `HOSTED`；PROJECT 恒 `CONTROLLER` | 运行方式 |
| `controllerId` | ObjectId → Controller | 默认 null | CONTROLLER 必填；HOSTED 恒 null |
| `workingDirectoryId` | ObjectId → WorkingDirectory | 默认 null | CONTROLLER 必填；HOSTED 恒 null |
| `defaultHarnessKey` | String | 默认 null | 仅 CONTROLLER |
| `defaultModelId` | ObjectId → Model | 默认 null | 默认模型 |
| `defaultModeId` | String | 默认 null | 默认模式 |
| `enabledToolGroups` | [String] | 默认注册表 `defaultEnabled` 组（7 组；`WORKSPACE+HOSTED` 自动并入 `bot_memory`） | 工具组 slug 列表（注册表校验） |
| `autoDistillMemory` | Boolean | 默认 false | 自动沉淀开关 |
| `autoWakeCloudHost` | Boolean | 默认 false | 仅 PROJECT；自动唤醒云电脑 |
| `repoWriteConfirmedAt` | Date | 默认 null | PROJECT 最近一次写入 `.zag/bots/` 强提示确认时间（创建/绑定变更时刷新） |
| `createdAt` / `updatedAt` | Date | timestamps | — |

索引：`{ workspaceId: 1, slug: 1 }` **unique**（`uniq_bot_workspace_slug`）；`{ workspaceId: 1, scope: 1, updatedAt: -1 }`（列表）；`{ workspaceId: 1, controllerId: 1, workingDirectoryId: 1 }`（项目 Bot 按工作目录过滤）；`{ workspaceId: 1, botId: 1 }` 不适用（botId 为 _id）。

插件：`applyTenantScope` + `applyWorkspaceScope`（默认 `workspaceId`）。

#### `workspacebotmemories`（WorkspaceBotMemory，新增）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `userId` | ObjectId → User | 必填 | 创建者（租户插件需要；与 Bot.userId 一致） |
| `tenantId` | ObjectId → Tenant | 必填，index | 租户隔离 |
| `workspaceId` | ObjectId → Workspace | 必填，index | 工作区归属 |
| `botId` | ObjectId → Bot | 必填 | 所属工作区 Bot |
| `contentMarkdown` | String | 默认 `''` | 当前记忆正文，≤200,000 字符 |
| `version` | Number | 默认 1 | 当前版本号，单调递增 |
| `updatedBy` | ObjectId → User | 可空 | 最近更新用户（系统自动提炼为 null） |
| `createdAt` / `updatedAt` | Date | timestamps | — |

索引：`{ botId: 1 }` **unique**（`uniq_workspace_bot_memory_bot`）；`{ workspaceId: 1, updatedAt: -1 }`。
插件：`applyTenantScope` + `applyWorkspaceScope`。

#### `workspacebotmemoryevents`（WorkspaceBotMemoryEvent，新增）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `userId` | ObjectId → User | 必填 | 租户插件需要（创建者/操作者上下文） |
| `tenantId` | ObjectId → Tenant | 必填，index | 租户隔离 |
| `workspaceId` | ObjectId → Workspace | 必填，index | 工作区归属 |
| `botId` | ObjectId → Bot | 必填，index | 所属工作区 Bot |
| `version` | Number | 必填 | 对应版本号（与记忆行版本一致） |
| `action` | String enum `CREATE` / `UPDATE` / `APPEND` / `REVERT` / `DISTILL` | 必填 | 动作类型 |
| `contentMarkdown` | String | 必填 | 该版本全量快照（追加式） |
| `actorName` | String | 必填 | 操作者名称快照（用户显示名；系统自动提炼为「系统自动提炼」） |
| `actorId` | ObjectId → User | 默认 null | 操作者 id（系统自动提炼为 null） |
| `summary` | String | 默认 null | 变更摘要，≤500 字符 |
| `sourceSessionId` | ObjectId → Session | 默认 null | 提炼事件（`action=DISTILL`，含手工提炼与自动沉淀）来源会话；其余动作为 null |
| `createdAt` | Date | timestamps（无 updatedAt 语义） | 只追加、不可更新/删除 |

索引：`{ botId: 1, version: 1 }` **unique**（`uniq_workspace_bot_memory_event_version`）；`{ botId: 1, createdAt: -1, _id: -1 }`（分页）；`{ workspaceId: 1, botId: 1 }`。
插件：`applyTenantScope` + `applyWorkspaceScope`。
**无任何更新/删除入口**（仅删除 Bot 时按 botId 级联清理，属受控删除路径）。

#### `sessions`（既有集合增量）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `runtimeKind` | String enum `ACP_CONTROLLER` / `HOSTED_TOOL_LOOP` | 默认 `ACP_CONTROLLER`，index | 运行时类型；存量缺失读侧归一 `ACP_CONTROLLER` |
| `botId` | ObjectId → Bot | 默认 null | 归属 Bot；稀疏部分索引 `{botId:1, status:1}`（partialFilterExpression `botId` 为 ObjectId） |
| `controllerId` | ObjectId → Controller | 条件必填：`runtimeKind !== 'HOSTED_TOOL_LOOP'` 时必填；托管会话 null | 既有模型 `required:true` 改为按 runtimeKind 条件校验 |
| `controllerName` | String | 条件必填：ACP 会话必填；托管会话 null | 同上 |
| `acpServerType` | String | 条件必填：ACP 会话必填；托管会话 null | 同上 |

索引增量：`{ botId: 1, status: 1 }` partial（`botId` 为 ObjectId）；`{ userId: 1, workspaceId: 1, botId: 1, createdAt: -1 }`（`openBotSession` 按**当前用户**复用会话查询，必须含 `userId` 防止跨成员复用/越权）。既有索引与读写路径不变；`controller-api` 对 `runtimeKind='HOSTED_TOOL_LOOP'` 的会话不写控制器状态字段。

#### `acpmessages` / `sessionqueuedprompts` / `sessioninteractions`（既有集合，语义扩展）

- `acpmessages` 无 schema 变更：托管消息复用 `type`（`text` / `tool_call` / `tool_result` / `error` / `notice`）与 `messageId` 稳定 upsert；工具调用消息 `content` 采用 ACP v2 `tool_call` / `tool_call_update` 同形结构；`metadata` 可附 `{ hostedTurnId, toolName, toolCallId }`（不存大体积原始响应，`rawOutput` ≤64 KiB 截断）。
- `sessionqueuedprompts` 无 schema 变更：托管会话沿用 `PENDING → DISPATCHING → 删除/回退/取消` 状态机与单会话 ≤20 限制。
- `sessioninteractions` 无 schema 变更：托管工具审批复用 `kind=PERMISSION`、`status=PENDING → ACCEPTED/DECLINED/CANCELLED/EXPIRED/FAILED`、15 分钟有效期与 `respondPermission` 响应链路。

### 4.2 数据一致性与状态不变量

1. **Bot 与工作区记忆**：创建 `WORKSPACE` Bot 后确保 `workspacebotmemories` 存在（版本 1，空内容）并追加 `CREATE` 事件；若记忆初始化失败删除刚创建的 Bot（补偿），不留无记忆 Bot。
2. **记忆写入原子链**：顺序固定为「条件更新业务行（`{botId, version: expectedVersion}` CAS，`$inc version` 并写 `contentMarkdown`/`updatedBy`）→ 追加事件（`version=新版本`）→ 成功返回」；事件写入失败时按新版本条件回滚业务行到旧 `contentMarkdown`/`version`/`updatedBy`，整体抛错；并发 CAS 失败返回 `MEMORY_VERSION_CONFLICT`（不写事件）。所有写入路径（手工编辑、回滚、提炼、追加工具、自动沉淀）共用同一服务入口。
3. **版本单调与事件唯一**：`{botId, version}` 唯一索引兜底重复事件；`version` 只增不减；回滚不删除历史，生成 `version+1` 的 `REVERT` 事件（内容取目标版本全量快照）。
4. **项目 Bot 配置与文件**：创建项目 Bot 要求绑定控制器在线且云电脑 `RUNNING`（否则 `CONTROLLER_OFFLINE`，不在创建期触发唤醒）；校验确认与绑定归属后，通过控制器写入 `SOUL.md` 与空 `MEMORY.md`，成功后才保存 Bot 配置；文件写入失败不保存配置。更新绑定字段/人设时先写仓库文件成功后再保存配置；更新记忆走 `updateProjectBotMemory` 独立写 `MEMORY.md`；删除项目 Bot 只删 Bot 记录与会话绑定，不调用删除文件命令。
5. **项目 Bot 缓存快照**：`soulMarkdownCache`/`soulSyncedAt` 与 `memoryMarkdownCache`/`memorySyncedAt` 仅在成功读取对应仓库文件后分别更新；控制器离线时读取缓存并置 `isOfflineSnapshot=true`，不把缓存当权威内容写回；文件写入成功后同步更新对应缓存与时间。
6. **托管轮次状态**：`idling → running`（CAS 仅当当前 `idling` 且无活跃轮次锁）→ 写入/流式更新消息 → 结束时 `running → idling` 并发布 `promptCompleted:true`；取消/超时/异常同样收敛到 `idling` 或 `ended`，不残留 `running`；进程崩溃后启动对账将超时的托管 `running` 会话收敛回 `idling`（释放锁）并允许用户重试。
7. **会话终态**：托管会话删除/关闭 → 状态 `ended`、`endedAt` 写入、发布 `session:status ended`，触发既有会话 Key 吊销与 SSE 通知；Bot 删除时结束其未结束会话。
8. **删除与删除保护**：工作区删除保护资源清单加入 `Bot`（存在 Bot 的工作区不可删除，返回 `workspace is not empty`）；删除 Bot 级联清理 `workspacebotmemories` 与 `workspacebotmemoryevents`（按 `botId` 受控删除），不删除其他 Bot 数据。
9. **只读拦截**：Bot/Memory/Events 全部写操作先经 `assertWorkspaceWritable`；`workspace-scope` 插件作为第二道防线；托管工具调用层再加写类工具显式拦截；`autoDistillMemory` 在发起用户 `workspace.readOnly` 时跳过写入。
10. **托管会话个人归属**：`openBotSession` 复用条件含 `userId`；`Session.userId` 是 Bot 会话唯一所有者（同工作区其他成员不可复用/读取/取消），`HostedRunner` 入口二次校验发起用户与 `session.userId` 一致；Bot 会话与普通会话一样出现在会话列表但受个人归属约束。

### 4.3 缓存与临时数据（Redis）

| Key / 通道 | 类型 | TTL | 用途 |
|---|---|---|---|
| `bot:distill:{proposalId}` | String(JSON) | 600s | 提炼预览提案（归属、目标、基础版本/哈希、建议内容、Diff）；应用时读取校验并删除，防止二次应用 |
| `agent-api:lock:hosted-turn:{sessionId}` | String(token) | 轮次续租（如 30s 续租，最长 5min） | 托管会话单轮互斥（多副本/重复触发下仅一个执行者）；释放用 token 安全校验 |
| `session:message` / `session:status` / `session:queue` | Redis Pub/Sub | — | 复用既有通道，托管消息/状态/队列事件沿用信封 |
| `session:hosted:cancel` | Redis Pub/Sub | — | 托管会话跨副本取消信号：`cancelGeneration` 发布 `{sessionId, reason}`，持有轮次锁的 `HostedRunner` 订阅并 Abort 当前轮次 |
| `permission:response` / `elicitation:response` | Redis Pub/Sub（既有） | — | 托管审批/问询等待器订阅自己会话的响应；配合 `SessionInteraction` 状态 1s 轮询兜底与 15 分钟超时 |
| `repo-knowledge-bases:wd:{workingDirectoryId}` | String(JSON) | 300s（既有） | 仓库知识库扫描缓存，含新增 `ZAG_BOTS` 来源；刷新按钮沿用既有 `refresh:true` |
| `bot:memory:{requestId}` | String(JSON) | 60s | 控制器文件命令回执（同 `fs:read-file:{requestId}` 口径） |

不新增 Redis 持久化队列；不新增独立 MQ/外部服务。

## 5. 核心机制设计（技术设计，不含实现步骤）

### 5.1 双运行时与统一 `Session`

```mermaid
stateDiagram-v2
    [*] --> creating: openBotSession（HOSTED / PROJECT）
    creating --> idling: HOSTED 立即就绪 / ACP acp:start 成功
    idling --> running: sendSessionMessage（托管触发 HostedRunner / ACP 下发 prompt）
    running --> idling: 托管轮次完成或取消（promptCompleted=true） / ACP turn 结束
    idling --> disconnected: ACP 控制器断连
    disconnected --> ended: 5 分钟超时
    disconnected --> connecting: ACP resume
    idling --> ended: close / 删除 / Bot 删除 / 控制器离线
    running --> ended: close / 删除 / Bot 删除
    ended --> connecting: ACP resume（仅 ACP_CONTROLLER）
```

- `runtimeKind` 为运行时唯一分派字段：`SessionMessageService.sendUserMessage`、`SessionQueueDispatcher`、`SessionSSE`、`SessionLifecycleSubscriber`、`cancelGeneration`、`SessionReadOnlyReason` 解析均按 `runtimeKind` 分支；`ACP_CONTROLLER` 路径保持现状零回归。
- **托管会话**：`controllerId` / `controllerName` / `acpServerType` 为 null；`openBotSession` 直接创建 `creating → idling`（无控制器握手），会话列表与详情可正常读取；不触发 `acp:start` / `acp:prompt` / `acp:cancel`；不参与控制器在线统计与 Worktree/PTY/checkpoint/terminal。
- **项目/控制器 Bot 会话**：`runtimeKind='ACP_CONTROLLER'`、`botId` 设置、`controllerId`/`workingDirectoryId` 来自 Bot 绑定；`sessionService.create` 内部参数携带 `botId`、`systemPrompt`（人设+记忆摘要）与平台 MCP 装配；`openBotSession` 复用**当前用户与该 Bot** 最近未结束会话或按 `forceNew` 新建。
- **会话复用（按个人归属隔离）**：`openBotSession(botId, forceNew=false)` 必须查找 `{ userId: currentUser.id, workspaceId, botId, status: { $ne: 'ended' }, archivedAt: null }` 最近一条（对应索引 `{userId:1, workspaceId:1, botId:1, createdAt:-1}`）；命中返回 `reused:true`；否则以当前用户 `userId` 新建。严禁复用其他成员（含管理员）的会话；`HostedRunner` 入口再次校验 `session.userId === initiatorUserId`，不一致拒绝执行并记 `warn`。已结束/已删除会话不自动恢复（用户可新建）。
- **托管会话受控写边界（`SessionStoreContext`）**：`Session` 模型挂有 `applyWorkspaceScope`，在 `readOnly=true` 下会拒绝 Session 写入；为支持全局工作区 developer 只读托管对话，`BotSessionStore` 提供 `runWithSessionStoreContext(workspaceId, fn)`——内部经 `workspaceService.systemWorkspaceContext(workspaceId)` 取得仅用于 Session 集合自身创建/状态迁移（`creating→idling↔running→ended`）与标题/归档/删除元数据的窄作用域，**仅包裹 Session 行写入这一段同步/短异步操作**，函数返回前即退出上下文；工具执行、Bot/记忆/文件写入、消息与队列内容处理**绝不**在该上下文内进行（消息/队列/交互集合不挂 workspace-scope，按个人会话归属校验写入）。`assertSessionWritable` 对 `HOSTED_TOOL_LOOP` 使用个人归属（`session.userId === userId`）+ 状态判定（`ended`/Bot 已删除/会话已删除 → `session is ended`），不把 `workspace.readOnly` 作为对话载体写入拒绝条件；`ACP_CONTROLLER` 保持既有 `actorFilter` + 只读六场景判定。
- **全局 developer 托管会话操作清单**：仅对自己创建的 `HOSTED_TOOL_LOOP` 会话放行 `sendSessionMessage` / `cancelGeneration` / 队列操作（入队、更新、删除、纠偏、立即派发）/ `respondPermission` / `respondElicitation` / `updateSessionTitle` / `archiveSession` / `closeSession` / `deleteSession`；其余会话 Mutation（`forkSession`/`handoffSession`/`resumeSession`/`revertSessionToCheckpoint`/`undoCheckpointRevert`/`createSessionPtyToken`/`cancelSessionTerminal`/`setSessionMode`/`setSessionModel`/`setSessionConfigOption`）对托管会话拒绝或不可用；Bot/记忆/沉淀写入与所有工作区写类工具一律拒绝。
- **托管取消（跨副本）**：`cancelGeneration` 校验个人归属后发布 Redis `session:hosted:cancel` `{sessionId, reason}`；持有 `agent-api:lock:hosted-turn:{sessionId}` 的 `HostedRunner` 订阅该频道并 Abort 当前模型流与在途工具、取消 PENDING 的托管审批交互，随后收敛 `running → idling` 并发布 `promptCompleted:true`；未持有轮次的副本仅更新状态/记录取消意图。

### 5.2 服务端托管工具循环（HostedRunner）

```mermaid
sequenceDiagram
    participant U as 当前用户
    participant M as SessionMessageService
    participant R as HostedRunner
    participant L as 平台模型网关
    participant T as BotToolRegistry / 平台工具
    participant D as MongoDB / Redis / SSE

    U->>M: sendSessionMessage(sessionId, content)
    M->>D: 归属/可写校验 + 写 input AcpMessage + 发布 session:message
    M->>R: enqueueTurn(sessionId, inputMessageId)
    R->>R: 获取 per-session 锁；CAS idling→running；发布 session:status running
    R->>D: 读取 Bot 配置 + 人设 + 记忆（>12000 截断并附记忆读取提示）
    R->>R: 铸造本轮 BillingApiKey（scope=session）
    loop 最多 16 步工具循环（单轮超时 5min）
        R->>L: 流式 chat/completions（messages + tools）
        L-->>R: 文本增量 / tool_calls 增量 / usage
        R->>D: 按 messageId upsert 助手消息并发布 session:message
        alt 无工具调用
            R->>D: 写入 usage_update（used/size）
            break 本轮结束
        else 有工具调用
            R->>T: 逐工具调用（重建当前用户 WorkspaceContext）
            T-->>R: 结果 / isError（只读拦截、权限、参数错误）
            R->>D: 写入/更新 tool_call 卡片消息（ACP 同形）并发布
            R->>R: 结果回填 messages（≤64KiB 截断）
        end
    end
    R->>D: 吊销本轮 BillingApiKey
    R->>D: CAS running→idling + 发布 session:status idling（promptCompleted:true）
    D-->>U: SSE 增量文本 / 工具卡片 / 状态
```

**设计要点**

- **系统提示词装配**：平台安全指令（不可覆盖的权限边界、只读工作区说明、工具使用规范、禁止泄露凭据）+ Bot 身份（名称/描述）+ 人设 `SOUL` + 长期记忆。工作区 Bot 记忆超过 12,000 字符时取前 12,000 字符并在尾部追加固定提示：「当前长期记忆已截断，请调用 `bot_memory_read` 查看完整记忆后再决策」；项目 Bot 记忆摘要同口径截断并在会话中可读仓库文件。
- **模型调用与工具调用**：扩展 `llm-api` 支持 OpenAI 兼容流式 `chat.completions`（`stream:true`、`stream_options.include_usage:true`、`tools`、`tool_choice:'auto'`）与 tool_calls delta 聚合；模型解析优先 `Bot.defaultModelId`，缺省按确定性优先级取当前租户可见启用模型：`scope=global` 优先 → `sortOrder` 升序 → `createdAt` 升序 → `_id` 升序（仍无返回 `MODEL_UNAVAILABLE`）；402 返回 `INSUFFICIENT_BALANCE`。
- **默认工具组**：`enabledToolGroups` 缺省取注册表 `defaultEnabled` 组（`control_plane` / `knowledge_base` / `workflow_admin` / `workgroup` / `cloud_host` / `valut` / `custom_tools`；`WORKSPACE+HOSTED` 自动并入 `bot_memory`）；`botToolGroups` 查询返回元数据供前端渲染，用户可逐项关闭。
- **计费**：每轮开始调用 `billingClient.getOrCreateAccount('tenant', session.tenantId)` 与 `billingClient.createSessionApiKey({ accountId, ownerType:'tenant', ownerId: tenantId, name:'bot:<botId>:<sessionId>', sessionId: session._id })`；`apiKey` 仅内存持有，`finally` 调 `revokeApiKeyById`；模型网关按既有 `model_call.completed/aborted` 事件与实际 token 出账；会话结束仍由 `SessionLifecycleSubscriber` 按 `sessionId` 兜底吊销。若一轮内因 401 过期（极端长轮次）重新铸造一次并重试当前请求，不无限重试。
- **工具结果与上下文控制**：单条工具结果 JSON 序列化后 ≤64 KiB，超限截断并附 `truncated:true` 标记；错误结果以 `{ code, message, isError:true }` 回填模型，使模型可自行纠正或向用户说明；工具调用参数与结果不写日志明文。
- **工具审批（跨副本）**：`BotToolRegistry` 为工具声明 `approval: 'never' | 'required'`；平台内置工具默认 `never`（服务层权限已裁决），预留的外部/浏览器类工具默认 `required`。`required` 时 `HostedRunner` 写入 `tool_call` 卡片（status `pending`）、创建 `SessionInteraction`（`kind=PERMISSION`、`options` 为同意/拒绝、15 分钟超时）、发布 SSE，并等待 `respondPermission`；等待器订阅既有 Redis `permission:response` / `elicitation:response` 频道按 `sessionId` 唤醒，同时以 `SessionInteraction` 状态 1s 轮询兜底（Pub/Sub 丢失/跨副本均收敛），15 分钟超时 CAS 收敛为 `EXPIRED`；同意后执行工具，拒绝/超时返回 `DENIED`/`TIMEOUT` 工具结果继续循环。
- **取消与超时**：`AbortController` 贯穿模型流与工具调用；`cancelGeneration` 经 Redis `session:hosted:cancel` 通知持有轮次锁的副本中止、单轮 5 分钟超时、单步工具 60 秒超时均触发中止；已产生的 usage 按网关既有中断计费口径出账；中止后写入可读错误/提示并收敛 `idling`。
- **队列与并发**：`SessionMessageService` 对托管会话在 `status==='running'` 时与普通会话一致支持 `SessionQueuedPrompt` 入队/纠偏；`SessionQueueDispatcher` 认领后调用 `HostedRunner.enqueueTurn`（不发布 `acp:prompt`）；`HostedRunner` 用 `agent-api:lock:hosted-turn:{sessionId}` 保证同一会话同一时刻仅一个轮次执行，多副本下未获锁的触发等待/回退到队列，不并发写同一会话消息流。
- **消息与 SSE 复用**：助手流式文本按 `messageId='hosted:assistant:{turnId}'` 聚合写入（先创建再按需更新内容，发布 `session:message` 携带完整/增量消息对象，沿用前端现有去重/合并逻辑）；工具调用按 `messageId='hosted:tool:{toolCallId}'` 先写 `tool_call` 再以 `tool_call_update` 更新状态与 `rawOutput`；工具失败不抛 GraphQL 错误，转为失败卡片。
- **自动沉淀**：开启 `autoDistillMemory` 时，在轮次正常结束（`idling + promptCompleted` 且非取消/超时）后由 `BotDistillService` 异步执行提炼并应用（不阻塞本轮回复，不参与会话状态机）；执行前按**本轮发起用户**重建 `WorkspaceContext`，若 `workspace.readOnly===true` 则跳过（不调用模型、不写记忆/文件、不产生事件）；失败仅记录结构化日志与可选提示，不影响对话。自动沉淀事件统一为 `action=DISTILL`（`actorId=null`、`actorName='系统自动提炼'`、`sourceSessionId` 记录来源会话）。

### 5.3 工具组注册表与权限包装（BotToolRegistry）

| 工具组 slug | 展示名 | 挂载的平台工具来源 | 默认写类工具 | 说明 |
|---|---|---|---|---|
| `control_plane` | 平台控制面 | `control-plane-mcp/tools.ts` 的 10 个工具定义/执行语义（`list_workspaces` / `list_controllers` / `list_sessions` / `get_session_summary` / `list_workflows` / `get_workflow_run` / `create_session` / `send_session_message` / `trigger_workflow` / `dispatch_workgroup_task`） | `create_session`、`send_session_message`、`trigger_workflow`、`dispatch_workgroup_task` | 进程内调用，不经过 PAT/HTTP；显式 `userId` 取当前对话用户，工作区上下文取当前会话工作区；工具调用仍需遵守 `readOnly` |
| `knowledge_base` | 知识库 | `agent-knowledge-base-tools`（6 工具：list/create/document_list/get/update/delete） | create / document_update / document_delete | 复用 handler 的 `userId` 入参与权限矩阵；**Bot 注册表层对全局工作区 developer 的 `write:true` 工具（含知识库创建/写文档/删文档）统一拦截 `READ_ONLY_WORKSPACE`**，不沿用 B0 平台知识库库级放行写（Issue #889 要求全局工作区 developer 对话时所有写类工具一律只读拦截） |
| `workflow_admin` | 工作流管理 | `agent-workflow-admin-tools`（模板/已配置工作流/实例/控制器查询与触发等） | 创建/修改/实例化/删除类 | 复用 `handleAdminPlatformMcpRequest` 的 caller `{userId, sessionId}` |
| `workgroup` | 工作组 | `agent-workgroup-tools`（`workgroup_create` / `workgroup_list`） | `workgroup_create` | 若后续需要成员/编排能力按扩展组挂载 |
| `cloud_host` | 云容器 | `agent-cloud-host-tools`（`workload_list` / `workload_install`） | `workload_install` | 复用 `handleCloudHostToolRequest`；不新增云容器生命周期工具（不在本期范围） |
| `valut` | Valut 密钥 | `agent-valut-tools`（`valut_list`） | 无（只读） | 明文零出参，沿用既有安全模型 |
| `custom_tools` | 自定义工具 | `agent-custom-tools`（动态工具列表） | 取决于自定义工具定义（按 HTTP 方法/语义标记） | 工具名安全字符与 `ct-<id>` 规则沿用 |
| `bot_memory` | 工作区 Bot 记忆 | 新增 `agent-bot-memory-tools`：`bot_memory_read`、`bot_memory_append` | `bot_memory_append` | 仅 `WORKSPACE + HOSTED` 自动并入；`append` 走 `WorkspaceBotMemoryService`（版本递增 + `APPEND` 事件） |
| `browser`（预留） | 浏览器工具（预留） | 预留外部工具组 provider 接口（`P2-8` 挂载 `agent-browser-tools`） | 待定 | 本期不注册实际工具；`enabledToolGroups` 为字符串数组，注册后无需改契约/模型 |

**统一工具适配层**

- 每个平台 handler 经适配器转换为统一的 `{ name, description, inputSchema, write, approval, execute(userCtx, args) }`；工具名按组前缀/原名保持可辨识，避免跨组重名（冲突时以 `<group>__<tool>` 归一）。
- **每次工具调用**：`HostedRunner` 读取当前 `session.userId` 与 `session.workspaceId` → `resolveWorkspaceContext(currentUser, workspaceId)` 得到 `WorkspaceContext`（含实时 `role`/`readOnly`/`tenantId`）→ `runWithRequestAuth` + `runWithWorkspace` 包裹 handler 执行；拒绝使用 Bot 创建者的上下文或系统工作区上下文。
- **错误归一**：工具抛出 `WorkspaceContext.readOnly` 写拦截、权限不足、资源不存在、参数错误等，统一转为 `{ isError:true, code, message }` 工具结果回填模型并渲染失败卡片；未预期异常记 `error` 日志（含 `err`）并返回 `INTERNAL_ERROR` 工具结果，不使整轮崩溃。
- **写类判定**：注册表为工具显式标注 `write`；`readOnly` 上下文下先于 handler 直接拒绝 `READ_ONLY_WORKSPACE`（即使 handler 内部也已有 `assertWorkspaceWritable`）。
- **扩展挂载位**：注册表提供 `registerToolGroup(slug, provider)` 扩展点（按模块初始化注册），并暴露 `botToolGroups` 查询返回 `{key,label,description,defaultEnabled,reserved}`；未来 `P2-8` 只需注册 `browser` 组并在 Bot 配置中勾选，无需改动 Bot 模型/GraphQL/前端表单结构。

### 5.4 工作区 Bot 独立长期记忆与提炼

#### 5.4.1 写入原子性与版本模型

```mermaid
flowchart TD
    A[手工编辑 / 回滚 / 提炼应用 / 记忆追加 / 自动沉淀] --> B{assertWorkspaceWritable + Bot 归属校验}
    B -->|只读或不可见| X[拒绝：global workspace is read-only / Bot not found]
    B --> C[读取当前记忆行 version/current]
    C --> D{操作类型}
    D -->|手工编辑/追加| E[构造新内容 newContent]
    D -->|回滚| E[newContent = 目标版本 contentMarkdown]
    D -->|提炼应用| E[校验 proposal 归属/版本/内容哈希]
    E --> F{expectedVersion 是否匹配 / CAS 条件更新}
    F -->|不匹配| Y[抛 MEMORY_VERSION_CONFLICT]
    F -->|成功| G[追加 WorkspaceBotMemoryEvent version=新版本]
    G -->|失败| H[按新版本条件回滚记忆行到旧内容/旧版本]
    H --> Z[抛错，不留半提交]
    G -->|成功| I[返回新记忆视图]
```

- 初始版本（仅 WORKSPACE Bot）：创建 Bot 时写入 `version=1`、`contentMarkdown=''` 并追加 `CREATE` 事件；PROJECT Bot 不创建独立记忆行，创建时在仓库生成空 `MEMORY.md`。
- 手工编辑/自动沉淀：手工编辑 `action=UPDATE`；自动沉淀统一 `action=DISTILL`（`actorId=null`、`actorName='系统自动提炼'`、`sourceSessionId` 记录来源会话、`summary` 固定前缀，与手工提炼区分）；记忆工具追加：`action=APPEND`；回滚：`action=REVERT`（`summary` 记录目标版本，`contentMarkdown` 为新版本全量快照）；手工提炼：`action=DISTILL`（记录 `sourceSessionId`）。
- 历史分页：按 `{botId, createdAt:-1, _id:-1}` 游标分页（默认 50，上限 200）；事件出参包含全量内容快照，前端按需展示 Diff。
- 项目 Bot 记忆编辑/回滚：无平台记忆事件，`updateProjectBotMemory` 通过 `bot:memory:write` 原子写 `.zag/bots/<slug>/MEMORY.md`（`expectedSha256` 防覆盖），历史由 Git 承担；`projectBotMemory` 在线读实时文件、离线返回 `memoryMarkdownCache` 只读快照（`isOfflineSnapshot=true`）。

#### 5.4.2 提炼（`distillBotMemory`）与 Diff 预览

```mermaid
sequenceDiagram
    participant U as 用户
    participant G as GraphQL
    participant D as BotDistillService
    participant M as 平台模型网关
    participant S as 会话消息
    participant R as Redis
    participant W as 目标存储（工作区记忆 / 仓库文件）

    U->>G: distillBotMemory(sessionId, botId, previewOnly=true)
    G->>D: 校验归属/会话属于该 Bot/读取当前记忆与最近消息
    D->>M: 提炼新增偏好/项目约定/排错经验（不覆盖已有有效记忆）
    M-->>D: 建议后的完整 Markdown
    D->>D: 计算 Diff（当前 vs 建议）与基础版本/哈希
    D->>R: SET bot:distill:{proposalId} EX 600
    D-->>U: proposalId + proposedContentMarkdown + diff
    U->>G: distillBotMemory(..., previewOnly=false, proposalId, summary)
    G->>D: 读取提案并校验归属/目标/版本或哈希
    alt 工作区 Bot
        D->>W: WorkspaceBotMemoryService 更新（DISTILL 事件）
    else 项目 Bot
        D->>W: bot:memory:write（expectedSha256 校验）
    end
    W-->>D: 成功/冲突/失败
    D->>R: DEL proposalId
    D-->>U: applied=true + notice（项目 Bot 提示自行提交 Git）
```

- 会话上下文装配：取该会话最近 200 条非 `reverted` 消息（按字符预算约 60,000 字符截断，优先保留最近消息），附当前记忆全文（超过预算时截断并提示）；不把工具结果中明显敏感内容特意保留，沿用模型网关既有机密口径。
- 提炼模型调用复用 `ModelSummaryClient` 同型链路（租户账户 → 按次 `BillingApiKey`（`sessionId=来源会话`）→ `llmApiService.chatCompletion` → `finally` 吊销）；失败返回 `MODEL_UNAVAILABLE` / `INSUFFICIENT_BALANCE`，不写入任何内容。
- 预览与应用一致性：预览提案缓存于 Redis（`proposalId` 随机 UUID，绑定 `userId`、`botId`、`sessionId`、`target`、基础版本号或基础文件 `sha256`、建议内容、Diff）；应用时必须匹配当前用户/租户/工作区与 Bot；工作区 Bot 校验 `expectedVersion===baseVersion`，项目 Bot 校验当前文件 `sha256===baseSha256`；不匹配/过期返回 `MEMORY_VERSION_CONFLICT` / `distill proposal expired` / `distill proposal mismatch`。`previewOnly=false` 且无 `proposalId` 时即时提炼并应用（服务端同一事务性流程，仍生成事件）。
- 项目 Bot 应用后返回 `notice`：「已写入仓库 `.zag/bots/<slug>/MEMORY.md`，请视需要自行提交到 Git」；不调用 Git 提交命令；写入成功后更新 `memoryMarkdownCache`/`memorySyncedAt`。
- 自动沉淀（手工/自动均适用）：执行前按本轮发起用户重建 `WorkspaceContext`，若 `workspace.readOnly===true` 直接跳过（不生成提案、不写记忆/文件、不产生事件）；工作区 Bot 写 `WorkspaceBotMemoryService`（`action=DISTILL`），项目 Bot 经 `bot:memory:write` 写 `MEMORY.md`（`expectedSha256` 为读取时哈希，冲突则跳过并记日志）。

### 5.5 项目 Bot 运行时、仓库文件与云电脑唤醒

#### 5.5.1 打开 Bot 会话（项目 Bot 与工作区控制器运行分流）

**创建项目 Bot 前置**：所选控制器必须在线且（云类型）`CloudHost.status='RUNNING'` 才能通过 `bot:memory:write` 写入初始 `SOUL.md`/`MEMORY.md`；控制器离线或云电脑休眠时拒绝创建并返回 `CONTROLLER_OFFLINE`（提示先启动控制器），不在创建期触发唤醒/计费。更新项目 Bot 绑定项目/控制器/工作目录/人设同理要求在线写文件成功后才保存配置。

**分支 A：`PROJECT`（`CONTROLLER`）——仓库文件体系**

```mermaid
flowchart TD
    A[openBotSession(botId, forceNew)] --> B{Bot 存在且 scope=PROJECT?}
    B -->|否| X1[走分支 B：工作区 Bot 控制器运行]
    B --> C{当前工作区可写?}
    C -->|否| X2[WORKSPACE_READ_ONLY]
    C --> D[校验 controllerId/workingDirectoryId 归属与可见]
    D --> E{控制器在线?}
    E -->|本地离线| X3[返回 CONTROLLER_OFFLINE]
    E -->|云控制器离线/云电脑 STOPPED| F{Bot.autoWakeCloudHost?}
    F -->|否| X4[返回 CONTROLLER_OFFLINE]
    F -->|是| G[CloudHostWakeService.wake 并等待 ≤180s]
    G -->|超时| X5[返回 CLOUD_HOST_WAKE_IN_PROGRESS]
    G -->|失败| X6[返回 CLOUD_HOST_WAKE_FAILED]
    G -->|RUNNING 且控制器在线| H
    E -->|在线| H[bot:memory:read 读取仓库 .zag/bots/slug/SOUL.md 与 MEMORY.md]
    H --> I[分别更新 soulMarkdownCache/soulSyncedAt 与 memoryMarkdownCache/memorySyncedAt]
    I --> J[装配 botContext = 人设 + 记忆摘要（≤12000 字符截断）]
    J --> K[复用当前用户与该 Bot 最近未结束会话或 forceNew 新建 ACP 会话]
    K --> L[systemPrompt/botContext + 平台 MCP 装配 + 默认 Harness/模型/模式]
    L --> M[返回 session + reused]
```

- **分支 B：`WORKSPACE`（`CONTROLLER`）——平台记忆体系，不读写仓库**：不调用 `bot:memory:read/write`、不读写 `.zag/bots/`、不更新 `soulMarkdownCache`/`memoryMarkdownCache`；`botContext` 由 `Bot.soulMarkdown` + `WorkspaceBotMemory.contentMarkdown`（>12,000 字符截断并引导使用记忆工具查看完整内容）装配；`autoWakeCloudHost` 对工作区 Bot 无效（绑定云电脑休眠/本地离线一律返回 `CONTROLLER_OFFLINE`）；会话复用同样限定当前用户 `{userId, workspaceId, botId, ...}`；会话创建走 `sessionService.create` 并携带 `botId` 与 `systemPrompt`。
- **会话创建装配（两分支共用）**：通过 `sessionService.create` 内部参数携带 `botId`、`runtimeKind='ACP_CONTROLLER'`、`controllerId`、`workingDirectoryId`、`acpServerType = defaultHarnessKey ?? 可用默认 Harness`、`modeId = defaultModeId`、`modelId = defaultModelId`、`systemPrompt = botContext`；平台 MCP 自动注入沿用 `PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES`，并按 `enabledToolGroups` 追加 `agent-workflow-admin-tools`（工作流管理组）等用户级平台 MCP 工具；两类 Bot 均不注入 `agent-bot-memory-tools`（该组仅工作区 Bot 托管会话使用）。
- **`botContext` 注入**：随 `acp:start` 的 `context.botContext` 下发；`agent-gear` 按能力声明选择 `system_prompt` 或 `first_message`（§3.3.2）；`failed` 时 `agent-api` 将 `botContext` 作为首条上下文消息入 `SessionQueuedPrompt`（metadata 标记 `botContext:true`）补发，不阻塞会话创建。会话 `systemPrompt` 快照保存同一文本。
- **读取失败降级（仅 PROJECT）**：控制器在线但文件不存在（如用户手动删除 `.zag/bots/`）→ `openBotSession` 以空内容继续（不阻断对话）并提示用户；读取超时/控制器离线 → 使用对应 `*MarkdownCache`（无缓存则空内容）并记录告警，不阻塞打开会话（项目 Bot 文件编辑/沉淀/`updateProjectBotMemory` 仍要求控制器在线）。
- **发送消息时唤醒衔接（PROJECT）**：用户在当前项目 Bot 会话直接发送消息时：若会话已 `ended`，`sendSessionMessage` 返回 `session is ended`，前端在 Bot 对话页先调用 `openBotSession(botId, forceNew=true)`（触发云电脑唤醒并等待）再发送；若会话未结束但绑定云电脑进入休眠/控制器离线，`SessionMessageService.sendUserMessage` 在落库前调用 `ProjectBotRuntime.ensureControllerReady(botId)`：开启 `autoWakeCloudHost` 且云电脑 `STOPPED` 时触发唤醒并等待（≤180s，超时/失败返回 `CLOUD_HOST_WAKE_IN_PROGRESS`/`CLOUD_HOST_WAKE_FAILED` GraphQL 错误），离线本地返回 `CONTROLLER_OFFLINE`，均不写入消息。工作区 Bot（HOSTED/CONTROLLER）不触发云电脑唤醒。

#### 5.5.2 仓库文件读写与知识库发现

- **读写命令**：`bot:memory:read` / `bot:memory:write` 由 `ProjectBotRuntime` 经 `session:command` 发布（载荷含 `controllerId`、`workingDirectoryId`、`workingDirectoryPath`、`slug`、`file`）；`controller-api` 按控制器路由至在线控制器，结果写 `bot:memory:{requestId}` EX 60，`agent-api` 轮询（500ms 间隔、15s 超时，沿用 `fs:read-file` 口径）。
- **路径安全**：`agent-gear` 校验 `slug`/`file` 白名单后，以 `workingDirectoryPath` 为根拼接 `.zag/bots/<slug>/<file>`，逐级 `realpath` 校验不越界且拒绝符号链接逃逸；写入采用同目录临时文件 + `rename` 原子替换；写入前可选 `expectedSha256` 比对；文件内容 ≤1 MiB。
- **知识库发现**：`packages/agent-controller/src/knowledge-bases.ts` 新增扫描来源 `{ source:'zag-bots', subdir:'.zag/bots' }`：直接子文件夹（不递归发现）中存在常规文件 `SOUL.md` 或 `MEMORY.md` 即识别为知识库；`schema` 由扫描器合成 `{ name: <slug>, description: '项目 Bot 人设与长期记忆（.zag/bots/ 只读来源）' }`（若 `SOUL.md` 含 front matter/title 可在 agent-api 映射时优先展示）；文档收集沿用既有 `collectMarkdownFiles`（递归 `.md`、1 MiB 单文件上限、单文件夹 ≤1000 子项、`file too large` 保留不可打开节点）；`agent-api` `repo-knowledge-bases.ts` 的 `SOURCE_BY_RAW`/`RAW_BY_SOURCE`/`SOURCE_ORDER` 与 `contracts/knowledge-base.graphql` 枚举同步新增 `ZAG_BOTS`；不进入知识库 MCP 工具。
- **不自动提交**：任何项目 Bot 文件写入后仅返回路径与提示，不调用 Git 提交/推送命令；用户可经会话 Git 变更面板或本地 Git 自行提交。

#### 5.5.3 休眠云电脑按需唤醒（`CloudHostWakeService`）

- **识别休眠云电脑**：Bot 绑定控制器 `type='cloud'`，对应 `CloudHost`（`deletedAt:null`）`status='STOPPED'`；控制器离线且云电脑未删除。若云电脑已 `FAILED` / 已删除 / 控制器已软删除，不自动唤醒，返回 `CONTROLLER_OFFLINE` 或 `CLOUD_HOST_WAKE_FAILED`（按可操作提示）。仅 `PROJECT` Bot 且 `autoWakeCloudHost=true` 生效；`WORKSPACE + CONTROLLER` 不触发唤醒。
- **CloudHost 新增内部生命周期字段**（不改变 GraphQL `CloudHostStatus` 枚举）：
  - `everReady: Boolean`（默认 false；首次 `STARTING→RUNNING` 置 true；存量行读侧按 `readyAt != null` 归一）——用于区分「首次创建未就绪」与「已就绪后的唤醒」，保护首次创建费退款语义；
  - `wakeCount: Number`（默认 0；每次唤醒 CAS 成功 `$inc`）——用于幂等/跳过重复默认会话；
  - `wakeStartedAt: Date`（可空）与 `wakeStorageFrom: 'IDLE' | 'ARCHIVED' | null`（唤醒前存储状态快照，用于失败回滚到原状态）。
- **唤醒编排（保留同一 CloudHost 行与绑定）**：
  1. **CAS 占用**：`CloudHost.findOneAndUpdate({_id, status:'STOPPED', deletedAt:null}, {$set:{status:'STARTING', wakeStartedAt:now, stoppedAt:null, failureReason:null, readyAt:null, wakeStorageFrom: <storage.status>}, $inc:{wakeCount:1}})`；并发唤醒仅一个成功，其余在 `STARTING` 分支等待/复用同一唤醒结果，不重复创建容器/扣费；`STOPPING` 期间不唤醒（返回 `CLOUD_HOST_WAKE_FAILED` 或提示稍后重试）。
  2. **控制器 Key 内部受控轮换**：复用既有 `controllerId` 与 `ControllerKey` 行（`keyId` 不变），生成新 raw key 并更新 `keyHash`/`keyPrefix`，旧缓存失效、写入新 key 缓存，更新 `Controller.status='registering'`；保留控制器 `_id`、名称与工作目录行不变（Bot 绑定 `controllerId + workingDirectoryId` 保持有效）。该轮换仅由 `CloudHostWakeService` 内部调用（`controllerKeyService.rotateForCloudHostWake`），不改变公共 `regenerateControllerKey` 对云控制器仍拒绝 `cloud controller key cannot be regenerated` 的约束。
  3. **复用快照重建容器**：复用 `CloudHost` 的 `specId/specName/specCpu/specMemoryGi/specEphemeralStorageGi`、`harnessKeys`、`harnessTypes`、`workingDirectoryId`、`resourceWorkspaceId`、`userId`、`tenantId`、`githubAccountId`、`storageId`；按既有模型 Key 铸造（`createCloudHostApiKey`）与 `cloud-controller-client.startHarness` 创建容器（`hostId` 仍为同一 `CloudHost._id`、`controllerId` 不变）；挂载存储时按既有 `attachStorage`/`buildStoragePayload` 从 `IDLE`/`ARCHIVED` 重新挂载并恢复，成功后 `recordContainer`/`markAttached`。
  4. **计费与退款闭环**：
     - **不二次收取创建费**：唤醒不调用 `billingClient.createCharge`，`cloud_host.create:${cloudHostId}` 创建费仍只属于首次创建（幂等键不变且不产生新扣费）；运行期费用沿用既有 `container.ready`/`container.destroyed` 事件按新容器 `billingStartedAt` 重新开始（规格分段小时计费/旧版分钟预留口径不变；新容器 ready 事件按既有口径开启新计费段，不复用旧容器已关闭的计费段）。
     - **首次创建失败仍可退款**：`refundUnreadyHost` 判定从 `if (host.readyAt) return` 改为 `if (host.everReady) return`——首次创建（`everReady=false`）在 ready 前失败仍按 `cloud_host.create:${id}` 退款；唤醒（`everReady=true`）在 ready 前失败不触发首次创建费退款（唤醒本身未收费），也不因 `readyAt` 被重置而误退首次创建费。
     - **存储终态同步**：`syncStorageOnTerminal` 以 `everReady` 区分首次创建失败（`!everReady` → `releaseStorage`）与唤醒失败（`everReady && !readyAt` → 按 `wakeStorageFrom` 回滚：`IDLE` 调 `detachToIdle` 恢复待挂载；`ARCHIVED` 保留归档状态并释放挂载/`reconcileFromTerminal`，不误归档或误释放为 IDLE）；唤醒成功（`readyAt` 写入）后沿用既有 `confirmStorageAttached` 与归档/待挂载同步口径。
  5. **`ready` / 失败回调与默认会话**：`handleReadyLocked` 收敛 `STARTING→RUNNING` 时写入 `readyAt`、`everReady=true`、`wakeStartedAt=null`、`wakeStorageFrom=null`；当 `wakeCount > 0` 或 `defaultSessionId` 已存在时**跳过自动创建默认会话**（避免唤醒就绪重复建 `defaultSession`，项目 Bot 会话由 `openBotSession` 显式创建）。`handleTerminalLocked` 在唤醒期失败按既有口径收敛 `FAILED`（`everReady` 保持 true、`wakeStartedAt=null`、保留 `failureReason`），`refundUnreadyHost` 与存储回滚按上条执行；容器销毁后 `containerId=null`，控制器离线，Bot 重试可再次唤醒（`wakeCount` 继续递增）。
  6. **等待与返回**：`ProjectBotRuntime` 轮询/订阅 `CloudHost.status` 与 `Controller.status` 至 `RUNNING + online`（上限 180 秒，可配置 `BOT_CLOUD_HOST_WAKE_TIMEOUT_MS`）；超时返回 `CLOUD_HOST_WAKE_IN_PROGRESS`（唤醒继续在后台完成，用户重试 `openBotSession`/发送消息即可复用已 `STARTING`/`RUNNING` 的云电脑）；失败返回 `CLOUD_HOST_WAKE_FAILED` 并附可读原因（计费不足、云控制器不可用等）。
- **幂等与并发**：同一 `CloudHost` 唤醒由 CAS + 分布式锁（`agent-api:lock:cloud-host:host:{hostId}`，沿用既有云容器锁）保护；`STARTING` 状态下重复请求直接等待/返回唤醒中；唤醒成功后可复用既有 `Controller.defaultMcp`/工作目录/工作流配置。
- **不新增 CloudHostStatus**：复用 `STOPPED → STARTING → RUNNING / FAILED`（`STOPPING` 期间不唤醒）；`CloudHostWakeService` 复用 `lifecycle.ts` 的启动/存储/计费编排并抽取共享内部函数，不改变首次创建流程的外部契约。

### 5.6 Bot 记忆写入与项目文件一致性边界

- 工作区 Bot 的 `SOUL` 与独立 `MEMORY` 完全分离：`SOUL` 属于 Bot 配置（编辑即更新 Bot，不产生记忆版本事件）；`MEMORY` 走独立记忆表与版本事件。
- 项目 Bot 的 `SOUL.md` 与 `MEMORY.md` 都在仓库 `.zag/bots/<slug>/` 下，但 `SOUL` 编辑更新 Bot 配置与 `SOUL.md`（更新 `repoWriteConfirmedAt`），`MEMORY` 编辑/沉淀更新 `MEMORY.md` 且无平台记忆事件（Git 即历史）；项目 Bot 详情页的「历史版本」由 Git 历史承担，不在平台伪造版本事件。
- 项目 Bot `slug` 不可变：避免移动/重命名目录导致历史记忆与知识库引用断裂；若用户需要新标识应新建 Bot。

### 5.7 前端设计（`apps/agent-web`）

- **导航与路由**：Activity Rail 新增 `bots` 域（`ContextDomainKey` 扩展，图标使用 lucide `Bot`）；新增路由 `/bots`、`/bots/new`、`/bots/:id`、`/bots/:id/chat`（或复用 `/sessions/:sessionId` 并识别 `botId` 进入 Bot 对话视图）。移动端不新增底部导航项，在会话域 Context Panel 增加「Bot」入口。
- **Bot 列表（Context Panel）**：顶部「工作区 Bot / 项目 Bot」分段切换；列表项 2 行内展示头像/首字母、名称、短标识、形态/运行方式徽标、绑定项目副标题（项目 Bot）、更新时间；全局只读态隐藏新建按钮并展示只读提示。
- **创建/配置页**：
  - 表单使用受控组件与草稿保持（避免轮询/条件渲染丢输入）；`slug` 创建后只读且不可修改（无改名入口）；
  - 项目 Bot 顶部固定强提示横幅（`--warning` 语义色、不可折叠）+ 必选确认复选框；未勾选禁用提交；修改绑定项目/控制器/工作目录时重新确认；
  - 控制器/工作目录选择器复用既有过滤规则（仅可见且可用；离线控制器给出说明）；项目 Bot 创建要求控制器在线且云电脑运行中，离线/休眠时禁用提交并提示先启动控制器；
  - 工具组多选由 `botToolGroups` 查询返回的注册表元数据驱动（含 `defaultEnabled` 与 `reserved`），不硬编码前端第二套清单；预留 `browser` 组显示位。
- **详情页**：工作区 Bot 展示 SOUL 编辑器与 MEMORY 编辑器/版本历史/回滚（差异展示复用现有 Markdown/Diff 组件样式）；项目 Bot 通过 `projectBotMemory` 展示 `SOUL.md`/`MEMORY.md` 内容、`syncedAt`、离线快照横幅与「在知识库中查看」跳转，在线时支持编辑人设（`updateBot`）与编辑记忆（`updateProjectBotMemory`，带 `expectedSha256`），展示 `controllerName`/`workingDirectoryName`/`controllerOnline` 只读派生信息；删除确认文案区分形态。
- **Bot 对话视图**：复用 `SessionView`（消息流、队列、工具卡片、审批卡片、评审卡片、语音输入）；通过 props/slot 注入 Bot 顶栏（头像/名称/运行方式徽标、记忆抽屉按钮、沉淀按钮）；托管会话隐藏 Worktree/Git/终端/控制器配置等控制器专属区域，保留模型展示与停止生成；`SessionView` 仍以 `sessionId` 为 key，避免运行态变化重挂载；项目 Bot 会话发送消息前若会话已结束或绑定控制器离线/云电脑休眠，界面先调用 `openBotSession` 触发唤醒并展示「正在唤醒云电脑…」，就绪后再发送。
- **记忆抽屉与沉淀弹窗**：抽屉工作区 Bot 读取 `workspaceBotMemory` 并带 `expectedVersion` 保存；项目 Bot 读取 `projectBotMemory` 并带 `expectedSha256` 保存（离线只读禁用）；沉淀弹窗调用 `distillBotMemory(previewOnly:true)` 展示 `diff`（新增/删除/保留高亮）与建议摘要，确认携带 `proposalId` 与 `previewOnly:false`；冲突/过期提示重新生成预览；失败保留弹窗内容。
- **仓库知识库视图**：`KnowledgeBasePage` 来源分组新增 `ZAG_BOTS` 展示；只读徽标与提示文案；刷新沿用「重新检测」按钮。
- **UI/UX 约束**：遵循 `ui-ux-standards.md` 字号底线（≥12px）、语义 Token（不硬编码颜色）、`tabular-nums`（版本号/时间/Token）、溢出防御（`min-w-0`/`grid-cols-1`/`wrap-anywhere`）、轮询零卸载（`loading && !data`）、中英术语一致性（`Bot` / `Session` / `MCP` / `Harness` 等标准大小写，操作文案简体中文）；L1 codegen 从新增/变更契约生成类型，Mock 对齐生成类型。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 备选方案 | 选择理由 |
|---|---|---|---|
| D1 | **统一 Session 抽象 + `runtimeKind` 分派**，托管会话 `controllerId` 可空 | 为 Bot 新建独立会话模型/接口 | 需求硬约束复用 `Session` / `AcpMessage` / SSE / 队列 / 交互卡片；避免前端两套聊天流与历史数据割裂；`runtimeKind` 读侧默认保证存量零迁移 |
| D2 | **工作区 Bot 记忆独立建表 + 追加式事件**，与知识库解耦 | 复用知识库文档/事件 | 需求明确「单独建表、独立于团队知识库、可回滚」；知识库有库级权限矩阵/文档路径语义，复用会引入权限与路径耦合；独立表便于严格 CAS 与版本事件 |
| D3 | **项目 Bot 以仓库 `.zag/bots/<slug>/{SOUL.md,MEMORY.md}` 为唯一事实源**，平台不存独立记忆副本 | 平台存一份 + 双向同步 | 需求要求 Git 保留版本历史、知识库自动发现；单一事实源避免双写漂移；仅保留只读快照用于离线展示 |
| D4 | **托管工具循环在 agent-api 进程内直连平台工具 handler**，不复用 `/mcp/control-plane` HTTP/PAT | 托管运行时通过 HTTP 调控制面 MCP（内部 PAT） | 无网络跳、无需为 Bot 铸造/管理 PAT、可直接在进程内以当前用户 `WorkspaceContext` 执行；控制面 `executeTool` 的鉴权语义可复用（显式 userId + workspace allowlist 收敛为当前工作区） |
| D5 | **每轮短生命周期 `BillingApiKey scope=session`**（`finally` 吊销） | 会话级长 TTL Key 复用 | 托管会话 7×24 长期存在，24h TTL 会中途失效；按轮铸造使 Key 生命周期最短且与单轮计费/中断计费对齐；会话终态吊销保留兜底 |
| D6 | **托管对话允许全局工作区 developer 只读参与；项目 Bot 会话要求工作区可写** | 全部 Bot 对话要求工作区可写 / 全部允许 | 需求要求 developer 与 Bot 对话时写类工具被拦截而非禁止对话；项目 Bot 的控制器 ACP Harness 具备本地写能力，无法由平台 MCP 权限完全约束，故在入口要求可写以避免绕过全局只读 |
| D7 | **记忆注入 12,000 字符截断 + 记忆读取工具**；记忆正文上限 200,000 字符 | 全量注入 / 不设上限 | 控制上下文窗口与成本、避免提示词膨胀；保留读取工具使 Bot 可按需获取完整记忆；200k 字符上限防止事件快照/文档过大 |
| D8 | **提炼采用「预览提案（Redis 短时）+ 精确应用」两步** | 预览后再次调用模型生成并直接写入 | 避免预览与落库内容不一致/重复模型成本；提案绑定版本或文件哈希防止并发覆盖 |
| D9 | **项目 Bot 文件写入用专用控制器命令 `bot:memory:read/write`**，不走 ACP prompt 让模型写文件 | 向项目 Bot 会话发提示词让其写 MEMORY.md | 确定性、无模型 Token 成本、可做路径白名单与 `expectedSha256` 校验、不依赖 Harness 文件工具可用性 |
| D10 | **云电脑唤醒复用同一 CloudHost 行/controllerId/workingDirectoryId，只轮换 Key 并重建容器** | 新建 CloudHost 行并重绑 Bot | 保持 Bot 绑定与工作目录稳定、复用既有规格/存储/计费口径；避免唤醒后 Bot 配置失效；复用既有状态枚举与回调链路 |
| D11 | **仓库知识库新增 `ZAG_BOTS` 来源**，Bot 目录无需 `knowledge-base.json` 即合成知识库 | 创建项目 Bot 时额外写 `knowledge-base.json` | 需求只要求 `SOUL.md`/`MEMORY.md`；合成 schema 不污染仓库文件、兼容用户手动创建/迁移的 `.zag/bots/` 目录；只读口径不变 |
| D12 | **工具组用可扩展注册表 + 字符串 slug** | GraphQL enum 固定工具组 | 为 `P2-8` 挂载 `agent-browser-tools` 等后续工具组预留扩展位，无需修改 Bot 模型/契约/前端结构即可增加组 |
| D13 | **`botContext` 复用 `acp:start.context` 的 `contextDelivery` 能力门控** | 只依赖 `systemPrompt` / 另起新协议字段 | 复用已验证的 `system_prompt` / `first_message` / `failed` 降级链路，满足「不支持 systemPrompt 的 Harness 降级首条上下文消息」 |
| D14 | **托管会话状态事件继续发布 `session:status`**，复用既有生命周期订阅 | 另建托管专用状态通道 | 队列派发、通知、会话 Key 吊销、工作流感知等既有订阅者无需重复实现；保持事件信封一致 |
| D15 | **Bot 会话按个人归属隔离**（复用条件含 `userId`，`HostedRunner` 二次校验） | 工作区成员共享 Bot 会话 | 避免成员 B 复用成员 A（含管理员）的活跃会话导致读取越权或工具上下文错配；每个成员拥有独立 Bot 对话历史 |
| D16 | **托管会话受控写边界 `SessionStoreContext`**（仅包裹 Session 自身创建/状态迁移） | 全局只读一律禁止托管对话 / 全局放开写 | 满足「全局 developer 可只读对话」同时不放开任何工作区资源写；工具执行永远使用当前用户真实 `WorkspaceContext`，不复用系统上下文 |
| D17 | **项目 Bot 记忆独立契约 `projectBotMemory` / `updateProjectBotMemory` + `memoryMarkdownCache`** | 复用 `workspaceBotMemory` 混存项目记忆 | 项目 Bot 事实源是仓库文件，需要 sha256 并发校验与离线只读快照；与工作区独立记忆语义/存储解耦 |
| D18 | **唤醒复用 CloudHost 行：不二次收创建费、`everReady` 保护退款、`wakeCount` 跳过默认会话** | 唤醒按新建 CloudHost 重新扣创建费/新行 | 保持 Bot 绑定与存储/规格/控制器稳定；避免与 `cloud_host.create:${id}` 幂等键冲突、误退首次创建费、存储终态错乱与重复默认会话 |

### 6.2 依赖与约束

- **现有依赖**：`llm-api`（扩展流式 + tool calling，需新增 SDK 调用能力但复用现有 OpenAI SDK 依赖）；`billing-client`（`createSessionApiKey` / `revokeApiKeyById` / `getOrCreateAccount` 已有）；`mcp-dispatch` 平台工具 handler（需抽出可复用的进程内调用入口，保留现有 HTTP/代理路径零回归）；`control-plane-mcp/tools.ts`（复用工具定义与 `executeTool`，其 `ControlPlaneAuth` 允许范围为当前工作区集合）；`session-queue` / `session-sse` / `session-lifecycle-subscriber` / `session-message-service`；`cloud-host` 生命周期（抽取可复用的启动编排或提供唤醒入口，复用 `startHarness`、`attachStorage`、`handleReady`）；`repo-knowledge-bases` 与 `agent-controller/knowledge-bases.ts` 扫描器。
- **数据库约束**：新增集合必须挂 `tenant-scope` + `workspace-scope` 并在租户/工作区隔离矩阵登记；`bots` 唯一索引 `{workspaceId, slug}`；`workspacebotmemories` `{botId}` 唯一；`workspacebotmemoryevents` `{botId, version}` 唯一；`sessions` 新增 `runtimeKind` 默认、`botId` 部分索引与 `{userId, workspaceId, botId, createdAt}` 复用索引；`CloudHost` 新增内部字段 `everReady`/`wakeCount`/`wakeStartedAt`/`wakeStorageFrom`；`workspace-service` 删除保护资源清单加入 Bot。
- **控制器协议约束**：新增 `bot:memory:read/write` 与 `acp:start.context.botContext` 属于增量字段/命令，旧版本 `agent-gear` 不识别时返回明确错误（项目 Bot 打开会话/文件同步失败提示升级控制器），不破坏既有命令；控制器版本门禁沿用现有能力上报。
- **契约先行**：本提案 §3 为下游更新 `contracts/*.graphql`、`contracts/knowledge-base.graphql`、`contracts/agent-session-websocket.md` 的唯一输入；GraphQL 变更需同步 `agent-web` codegen。
- **模型网关约束**：流式 Tool Calling 依赖 OpenAI 兼容网关透传 `tools`/`stream`/`stream_options.include_usage`；若某模型不支持工具调用，返回 `MODEL_UNAVAILABLE`/可读错误并正常结束轮次；不改变网关计费事件结构（`model_call.completed/aborted` 已含 `sessionId` 与 token 用量）。
- **云电脑约束**：唤醒依赖 `cloud-controller` 现有 `POST /internal/containers` 与 `ready/terminal` 回调；不新增 K8s 资源类型；唤醒不二次收取创建费，仅产生运行期费用，沿用既有计费口径，`autoWakeCloudHost` 默认关闭。
- **安全约束**：全局工作区只读策略、多租户/工作区隔离、明文零外泄、控制器路径白名单为不可妥协边界；任何工具调用不得以 Bot 创建者或系统上下文提权。
- **兼容约束**：`Session` 既有非空字段改为可空需同步前端所有消费方（按 `runtimeKind` 判空），既有 ACP 会话读侧归一保证行为不变；`agent-api` / `controller-api` / `agent-gear` 滚动升级期间旧客户端遇托管会话字段按空值容错。

## 7. 非功能需求设计

### 7.1 性能

| 维度 | 设计目标 / 手段 |
|---|---|
| 托管首字延迟 | 模型请求启用流式；文本增量按节流批量落库/推送（沿用 SSE 合并窗口），避免每 token 一次 DB 写；工具结果截断至 ≤64 KiB 控制上下文增长 |
| 单轮资源上限 | 工具循环最多 16 步；单工具超时 60s；单轮总超时 5min；per-session 单轮互斥；超时/取消立即中止流与工具调用 |
| 记忆读写 | 记忆正文上限 200,000 字符；历史事件按游标分页（默认 50/上限 200）；事件快照索引 `{botId, version}` 唯一 + `{botId, createdAt:-1,_id:-1}`；单次写入 O(1) 行更新 + 一次事件插入 |
| 项目 Bot 文件同步 | 单文件 ≤1 MiB；`bot:memory:read/write` 经 Redis 结果键 60s TTL 与 15s 超时；仓库知识库扫描缓存 300s（既有）避免每次打开页面全量扫描 |
| 云电脑唤醒等待 | 轮询/订阅状态间隔 ≤1s；上限 180s；不阻塞其他会话请求（请求协程内等待但无全局锁） |
| 前端 | 复用 `HOME_OVERVIEW` 聚合与 `loading && !data` 轮询规范；Bot 列表/详情按需查询，记忆历史/版本内容懒加载；仓库知识库沿用逐级懒加载与缓存 |
| 数据库 | 新增集合索引覆盖列表/唯一约束/历史分页；`sessions` 复用既有索引并新增 Bot 会话部分索引；无全表扫描查询 |

### 7.2 安全

- **权限最小化**：工具调用逐次以当前用户重建 `WorkspaceContext`；`readOnly` 下写类工具在注册表层显式拒绝；服务层 `assertWorkspaceWritable`/插件二次拦截；绝不使用 Bot 创建者身份或 `systemWorkspaceContext`。
- **全局工作区只读**：Bot/Memory/Events 写路径全部受 `workspace-scope` 写拦截与 `assertWorkspaceWritable`；托管对话只读可用；项目 Bot 会话要求可写避免控制器侧绕过。
- **租户/工作区隔离**：三张新集合挂双插件；所有查询经 `actorFilter`/插件；跨工作区/跨租户资源统一不存在/不可见错误，不泄露存在性；`botId`/`sessionId` 归属校验在服务层显式执行。
- **仓库写入安全**：项目 Bot 强提示确认（前后端双校验并记录 `repoWriteConfirmedAt`）；`agent-gear` 文件 handler 路径固定 + `slug`/文件名白名单 + `realpath` 越界拒绝 + 符号链接拒绝 + 原子写 + 文件大小上限 + `expectedSha256` 防覆盖；不自动 Git 提交；提示文案明确禁止密钥/敏感信息。
- **凭据与数据保护**：模型 Key 每轮短生命周期、仅内存持有、`finally` 吊销；记忆/人设/对话/工具参数与结果不写日志、不写 trace 属性；错误返回不包含内部路径/堆栈/凭据；控制器文件命令回执只含路径/哈希/白名单错误码。
- **提示词注入与越权**：系统提示词明确权限边界与只读说明；记忆/人设视为不可信用户内容，不得覆盖平台安全指令；工具参数校验由各 handler 执行；工具调用审批机制为未来外部工具提供确认闸门。
- **资源滥用防护**：单轮步数/超时/工具超时/记忆大小/文件大小/队列上限（既有 20）/单会话锁；模型网关既有余额预检与限流；Bot 列表/历史分页上限。

### 7.3 可观测性

- **结构化日志**（pino 单行 JSON，遵循 `contracts/observability.md`）：
  - `component: 'bot'`：Bot CRUD/校验失败/删除；字段 `botId/scope/runtimeMode/workspaceId/result`（不记人设/记忆正文）。
  - `component: 'bot-hosted-runner'`：轮次开始/结束/取消/超时/工具步数/模型调用耗时与 token 用量（`sessionId/botId/turnId/step/model/toolName/durationMs/usage/result`）；错误对象进 `err`；高频流式 chunk 不逐条日志。
  - `component: 'bot-tool'`：每次工具调用一条 `info`（`sessionId/botId/toolName/result/durationMs/readOnly`；越权/只读拒绝 `warn`；不记参数/结果正文）。
  - `component: 'bot-memory'`：版本更新/回滚/提炼应用/自动沉淀（`botId/version/action/actorId/summaryLength/result`）。
  - `component: 'bot-distill'`：预览生成/过期/应用（`proposalId/botId/sessionId/result/durationMs`）。
  - `component: 'bot-project-runtime'` / `component: 'cloud-host-wake'`：打开项目 Bot 会话、离线/唤醒中/唤醒成功/失败、文件读写（`botId/controllerId/workingDirectoryId/result/errorCode/durationMs`）。
  - `component: 'bot-memory-file'`（controller-api/agent-gear）：`bot:memory:read/write` 结果与白名单错误码（不记内容）。
- **OTel span**：`bot.hosted.turn`（属性 `botId/sessionId/stepCount/usage`，子 span `bot.llm.stream`、`bot.tool.call` 每个工具一次）；`bot.memory.update` / `bot.distill` / `bot.project.open` / `cloudhost.wake`；高频 SSE chunk 不逐条开 span（沿用既有消息批次口径）。
- **审计**：Bot 创建/更新/删除、记忆手工编辑/回滚/提炼、项目 Bot 文件写入与强提示确认记录结构化审计日志（不含正文）；项目 Bot 文件变更同时由 Git 历史留痕。
- **指标口径**：通过日志聚合可统计托管轮次耗时/工具失败率/只读拦截数/唤醒成功率；不新增监控基础设施依赖。

## 8. 测试策略

> 本节仅界定分层验证分工与核心验证目标；具体测试矩阵、用例清单与文件级落点由下游「实现方案」节点展开。

| 层级 | 对应防线 | 本方案重点验证目标 |
|---|---|---|
| L1 静态契约 | GraphQL Codegen / `graphql:check` / `tsc -b` | `contracts/bot.graphql` 与 `agent-session.graphql` 合并无重复类型（`SessionRuntimeKind` 单点定义）、Session 可空字段消费方编译通过、`botToolGroups` 与项目 Bot 记忆契约类型一致、`knowledge-base.graphql` 新增 `ZAG_BOTS` 枚举一致 |
| L2 单元（agent-api / controller） | Vitest jsdom / Node 单测 | 纯函数与状态机：记忆版本 CAS/事件失败回滚/回滚生成新版本/冲突、Bot 校验与 slug 不可变、项目 Bot 文件路径白名单与 `expectedSha256`、`everReady` 退款/存储回滚/`wakeCount` 跳过默认会话、工具组注册表与 `write` 拦截、`botContext` 组装与 12,000 字符截断、默认模型确定性选择 |
| L2 组件与 Browser（agent-web） | Vitest Browser Mode（真实 Chromium + Tailwind） | 项目 Bot 强提示横幅/必选确认、Bot 列表两栏、记忆抽屉/版本历史/回滚/沉淀 Diff 弹窗、离线快照只读态、托管会话隐藏控制器专属入口、窄视口无横向溢出与 `loading && !data` 不卸载输入框 |
| L3 后端 API 集成（`tests/api`） | 真实 Mongo/Redis + fake 控制器/模型网关 | 托管对话流式与工具循环（16 步/超时/取消/队列/审批）、当前用户权限隔离（全局 developer 只读拦截含知识库写工具、自动沉淀跳过、项目 Bot `WORKSPACE_READ_ONLY`）、Bot 会话个人归属（成员 B 不复用成员 A 会话、`HostedRunner` 校验）、记忆原子一致性与并发冲突、提炼预览→应用精确匹配、项目 Bot 强确认与文件读写/知识库 `ZAG_BOTS`、云电脑唤醒计费/退款/存储/默认会话闭环、`CONTROLLER_OFFLINE` 与唤醒超时/失败状态 |
| L4 全栈 E2E（`tests/e2e`） | 精简黄金路径 | 仅覆盖 1~2 条跨服务核心闭环：无控制器时工作区 Bot 托管对话 + 记忆沉淀；项目 Bot 创建强提示 → 控制器会话 → 仓库文件写入/知识库浏览（含离线/休眠分支按需） |

**核心安全与一致性验证目标**：任何工具调用不得以 Bot 创建者/系统上下文提权；全局只读用户所有写路径（Bot/记忆/文件/知识库/工具/自动沉淀）零写副作用；跨成员/跨工作区/跨租户零泄露；记忆业务行与事件同生共死；项目 Bot 文件写入路径锁定且不自动 Git 提交；托管轮次取消/崩溃后无永久 `running` 会话。

## 9. 项目结构

> 仅描述模块/包级职责边界；文件级改动清单与实现步骤由下游「实现方案」节点负责。

```
contracts/
├── bot.graphql                       # 新增：Bot / WorkspaceBotMemory / 查询与变更 / 错误语义
├── agent-session.graphql             # 增量：Session.runtimeKind / botId / 托管可空字段
├── knowledge-base.graphql            # 增量：RepoKnowledgeBaseSource 增加 ZAG_BOTS
└── agent-session-websocket.md        # 增量：bot:memory:read/write、acp:start.context.botContext

servers/agent-api/src/
├── models/                           # Bot / WorkspaceBotMemory / WorkspaceBotMemoryEvent；Session 增量字段与条件必填
├── services/
│   ├── bot/                          # BotService / WorkspaceBotMemoryService / HostedRunner / BotToolRegistry /
│   │                                 # BotMemoryTools / BotDistillService / ProjectBotRuntime
│   ├── llm-api.ts                    # 扩展流式 Chat Completions + Tool Calling
│   ├── session*.ts / session-queue*  # runtimeKind 分派、托管会话兼容、队列衔接
│   ├── cloud-host/                   # CloudHostWakeService（复用生命周期编排）
│   ├── repo-knowledge-bases.ts       # 映射 ZAG_BOTS 来源
│   └── platform-mcp-servers.ts / mcp-dispatch.ts / control-plane-mcp/ # 进程内工具复用与 bot-memory 平台服务
├── graphql/{schemas,resolvers}/      # bot schema/resolver；session schema 增量；resolver 合并登记
└── migrations/                       # 新集合索引/会话字段兼容（如需要）

servers/controller-api/src/services/  # session:command 路由 bot:memory:read/write；结果键 bot:memory:{requestId}
packages/agent-controller/src/        # bot memory 文件 handler（路径锁定/原子写）；acp:start.context.botContext；
                                      # knowledge-bases.ts 新增 .zag/bots/ 扫描来源

apps/agent-web/src/
├── pages/                            # Bot 列表/创建/详情/对话页（复用 SessionView）
├── components/bot/                   # Bot 列表项、配置表单、强提示横幅、记忆编辑器、版本历史、沉淀 Diff 弹窗
├── components/session/               # SessionView 顶栏 slot / 托管会话差异展示
├── graphql/                          # codegen 自新契约；queries/mutations
└── lib/                              # Bot 路由/工具组展示元数据/差异展示辅助

docs/
├── product/draft/20261224-workspace-project-bot.md
├── engineering/proposals/20261224-feat-workspace-project-bot.md
└── knowledges/domain/                # F0-常驻Bot 新增 + 索引/术语/上下文地图/50/B0/20/90/80 更新
```

## 10. 验收标准

> 与 PRD 验收项对应的技术可验证口径；具体测试矩阵、用例拆分与执行计划由下游「实现方案」节点负责。

- [ ] 契约：`contracts/bot.graphql` 新增（`SessionRuntimeKind` 仅在 `agent-session.graphql` 定义、`Bot` 只读派生绑定/同步字段、`botToolGroups`、`projectBotMemory`/`updateProjectBotMemory`）、`Session` 扩展字段与托管可空语义、仓库知识库 `ZAG_BOTS` 来源、控制器 `bot:memory:*` / `botContext` 协议均落地；既有 ACP 会话读侧行为零回归。
- [ ] 工作区 Bot 托管对话在无任何在线控制器时可用：创建/复用**当前用户自己的**会话、流式回复、工具调用卡片、队列、审批（含跨副本响应唤醒）、停止生成（含跨副本取消信号）、历史刷新完整保留；不同成员不复用彼此会话。
- [ ] 托管工具循环可经进程内平台工具完成查询、创建会话、发送消息、触发工作流、派发工作组、知识库/Valut/自定义工具与 Bot 记忆读写；工具调用有 16 步上限、60s 工具超时、5min 单轮超时兜底；默认工具组与默认模型按确定性优先级生效。
- [ ] 权限隔离：每次工具调用以当前发起用户重建工作区上下文；全局工作区 developer 的写类工具（含知识库写工具）全部被 `READ_ONLY_WORKSPACE` 拦截且无写副作用；自动沉淀在只读用户轮次后跳过写入；跨工作区/跨租户不可见；Bot 创建者身份不参与工具执行上下文；托管会话受控写仅限 Session 自身且不污染工具上下文；项目 Bot 会话对全局 developer 返回 `WORKSPACE_READ_ONLY`。
- [ ] 计费：托管每轮使用 `scope=session` 的 `BillingApiKey`，轮次结束即吊销，模型网关按实际 Token 生成计费事件；402 余额不足返回可读错误且会话不残留 `running`。
- [ ] 工作区 Bot 记忆：独立集合存储；创建初始 v1；手工编辑/追加/回滚/提炼均生成唯一版本事件；事件失败回滚业务行；`MEMORY_VERSION_CONFLICT` 生效；历史不可改删；删除 Bot 级联清理；全局 developer 写入被拒。
- [ ] 提炼：`previewOnly=true` 返回提案与 Diff 并缓存；确认应用精确使用同一提案（版本/哈希不匹配时拒绝）；项目 Bot 应用写 `.zag/bots/<slug>/MEMORY.md` 并返回自行提交 Git 提示，不自动提交；自动沉淀事件为 `action=DISTILL`、`actorName='系统自动提炼'` 且带 `sourceSessionId`。
- [ ] 项目 Bot：创建/绑定变更必须确认写入 `.zag/bots/`（`slug` 创建后不可变、无改名入口）；创建要求控制器在线/云电脑 `RUNNING`，离线/休眠返回 `CONTROLLER_OFFLINE`；创建/编辑/沉淀通过 `bot:memory:read/write` 落文件，路径白名单/`realpath`/`expectedSha256`/1 MiB 上限生效；`projectBotMemory` 在线读实时文件、离线返回只读快照与 `isOfflineSnapshot=true`；`WORKSPACE + CONTROLLER` 不读写 `.zag/bots/`；不支持 `systemPrompt` 的 Harness 经 `first_message` 收到 `botContext`；仓库知识库视图只读展示 `.zag/bots/<slug>/`。
- [ ] 云电脑唤醒：`STOPPED` 云电脑在 `PROJECT + autoWakeCloudHost=true` 时按 CAS 唤醒并保留同一 `CloudHost`/`controllerId`/`workingDirectoryId`，等待 ≤180s；唤醒不二次收创建费、`everReady` 保护首次创建费退款、`wakeCount` 跳过默认会话、失败存储按 `wakeStorageFrom` 回滚；超时/失败/离线返回明确 `errorCode` 且无悬挂会话；并发唤醒幂等；本地离线返回 `CONTROLLER_OFFLINE`；发送消息与会话已结束时前端/后端按 §5.5.1 衔接唤醒。
- [ ] 前端：Bot 一级导航/两栏列表、配置页强提示与确认、详情页记忆编辑/版本/回滚（含项目 Bot `projectBotMemory`/`updateProjectBotMemory`）、对话视图顶栏记忆抽屉/沉淀弹窗、托管会话差异展示、仓库知识库来源展示均可用；遵循 UI/UX 字号/语义色/溢出/轮询规范；移动端可从会话域进入 Bot。
- [ ] 领域模型：`docs/knowledges/domain/F0-常驻Bot/**` 与索引/术语/上下文地图/20/30/40/50/80/90/B0 同步完成，与代码事实一致。
- [ ] 可观测性：关键链路有结构化日志与 span，且不包含记忆/人设/对话/工具参数/凭据明文。

## 11. 相关文档

- [[../../product/draft/20261224-workspace-project-bot.md]] — 产品方案（PRD）
- [[../../knowledges/domain/F0-常驻Bot/00-上下文概览.md]] — 领域模型：常驻 Bot 上下文概览
- [[../../knowledges/domain/F0-常驻Bot/01-聚合与实体.md]] — 领域模型：Bot / WorkspaceBotMemory / WorkspaceBotMemoryEvent 字段级明细
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话与交互上下文（`runtimeKind` / `botId` / 托管运行时）
- [[../../knowledges/domain/B0-知识库/00-上下文概览.md]] — 知识库上下文（`.zag/bots/` 只读来源）
- [[../../knowledges/domain/20-工作区/00-上下文概览.md]] — 工作区只读策略与删除保护
- [[../../knowledges/domain/30-控制器/00-上下文概览.md]] — 控制器协议与唤醒期 Key 受控轮换
- [[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]] — 云容器唤醒状态机与计费/存储/默认会话闭环
- [[../../knowledges/domain/90-密钥与工具/00-上下文概览.md]] — 平台工具服务与 `agent-bot-memory-tools`
- [[../../knowledges/domain/80-计费与计量/00-上下文概览.md]] — 会话级模型 Key 与计费口径
- [[../common-rules.md]] / [[../backend-rules.md]] / [[../frontend-rules.md]] / [[../ui-ux-standards.md]] — 工程规范
- [Issue #889](https://github.com/Deliay/z-agent-gear/issues/889) — 需求来源
