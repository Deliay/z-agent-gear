---
description: 平台控制面 MCP 开放（PAT 认证 + Streamable HTTP）与会话语音输入提案——PersonalAccessToken 聚合（SHA-256 哈希 + 前缀预览 + workspaceIds/scopes 显式授权）、agent-api /mcp/control-plane Streamable HTTP MCP 端点（官方 SDK 协议栈、6 查询 + 4 调度工具、per-PAT 限流与脱敏审计）、设置页 PAT 管理与接入配置一键复制、InputBox 浏览器原生语音流式转写（光标插入 + 录音态 + 静默降级）的技术设计（不含实施步骤）
type: Permanent
---

# 平台控制面 MCP 开放（PAT 认证）与会话语音输入 - 技术提案

**功能名称**: 平台控制面 MCP 开放（PAT 认证）与会话语音输入
**关联 PRD**: `docs/product/draft/20261209-control-plane-mcp-dictation.md`
**关联 Issue**: Deliay/z-agent-gear#728（父方案 #718 Phase 3 / P2-8，参考调研 #616）
**技术提案版本**: v1.1（v1.0 → v1.1 按 PR #740 评审修订：GraphQL 时间字段统一 `String`/ISO 8601（本仓库无 `DateTime` scalar）；`create_session` 入参对齐 `CreateSessionInput`（`controllerId`/`projectWorkspaceId`/`acpServerType`）并明确租户工作区与项目工作区分界、`initialPrompt` 经 `SessionQueuedPrompt` 队列投递；补 `PersonalAccessToken` 鉴权前置点查的 `tenant-scope` 豁免口径；`list_workspaces` 放开为任意有效 PAT；撤销幂等收敛与错误白名单补 `personal access token limit reached`）
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-control-plane-mcp-dictation`
**领域模型影响**: `docs/knowledges/domain/10-身份与租户/00-上下文概览.md`（聚合清单 + `PersonalAccessToken`、核心不变量「PAT 原文零外泄 / 不提权」、状态与枚举、对外契约 `contracts/pat.graphql`、跨上下文关系）+ `10-身份与租户/01-聚合与实体.md`（`PersonalAccessToken` 字段级明细与索引、错误文案白名单）+ `01-通用语言-术语表.md`（个人访问令牌（PAT）/ 控制面 MCP / 令牌作用域（scope）术语 + 「PAT vs 登录 JWT vs McpSessionEndpoint tokenHash vs BillingApiKey vs McpProxyKey」易混淆辨析）+ `02-上下文地图.md`（身份与租户职责补 PAT、集成方式新增「对外控制面 MCP（PAT 鉴权）」、新增 3.9 外部客户端跨上下文协作（合入 main 后与 PTY 3.8 编号对齐））+ `90-密钥与工具/00-上下文概览.md`（口径陷阱：MCP 令牌三分与「对外 / 对内」方向辨析）+ `00-领域模型库-索引.md`（10/01 文档清单内容列补 PersonalAccessToken）；语音输入（8b）为纯交互层能力（消息 parts 已支持 `audio` 内容块），不新增领域概念、状态机或权限，无领域模型变更。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#728](https://github.com/Deliay/z-agent-gear/issues/728)（Phase 3 / P2-8，父方案 #718）要求两项能力（可拆为两个独立交付单元）：

1. **8a 平台控制面 MCP 开放**：把 `z-agent-gear` 的会话、工作流、Workgroup 调度能力封装为标准 Streamable HTTP MCP Server，让开发者在本地 Claude Code / Cursor / Codex / Antigravity 中通过**个人访问令牌（Personal Access Token，PAT）**反向调度云端/远程控制器任务。硬性安全口径：令牌仅存哈希 + 前缀预览、创建时仅展示一次；令牌绑定 userId / tenantId / workspaceIds / scopes / expiresAt / revokedAt；越权（未授权工作区、无写 scope）明确拒绝；按 PAT 限流并记录调用审计日志（不含提示词正文与令牌明文）。
2. **8b 会话语音输入（Dictation）**：`InputBox` 接入语音转文字（一期浏览器原生 Web Speech API，零后端成本），支持中英文实时流式转写、录音状态与取消、权限被拒友好引导、不支持浏览器静默隐藏；服务端 STT 代理（`/api/speech/transcribe`）为二期预留，不在本期范围。

现状基线（代码事实）：agent-api 已有成熟的多租户/工作区上下文体系（`runWithRequestAuth` + `WorkspaceContext` + `tenant-scope`/`workspace-scope` 插件 + 全局工作区只读写拦截），已有多种密钥形态（`ControllerKey`/`McpProxyKey` bcrypt + prefix、`McpSessionEndpoint` JWT + bcrypt hash、`ValutEntry` AES-256-GCM），但**无 PAT、无对外 MCP 端点、无限流中间件、无持久化审计集合**；既有 MCP JSON-RPC 全部为受控内部链路（进程内 dispatch / 本地 loopback / Redis 转发）的手写实现，仓库无任何 MCP SDK 依赖；`InputBox` 无任何语音/光标管理代码。

### 1.2 目标

1. 新增 `PersonalAccessToken` 聚合与设置页管理面（创建 / 列表 / 撤销 / 接入配置复制），令牌原文仅创建时可见，任何出参与日志不含原文。
2. 在 agent-api 挂载标准 **Streamable HTTP** MCP 端点 `POST/GET/DELETE /mcp/control-plane`，以 PAT 鉴权，第一版暴露 6 个查询工具 + 4 个调度工具，授权裁决 = scopes ∩ workspaceIds allowlist ∩ 用户实时权限（不提权）。
3. 复用现有多租户与全局工作区只读策略，外部接入不新增任何越权路径；per-PAT 限流与脱敏审计日志。
4. `InputBox` 增加浏览器原生语音转文字（流式插入光标位置、录音态与取消、静默降级），零后端改动。
5. 契约先行：新增 `contracts/pat.graphql` 与 `contracts/control-plane-mcp.md`，`contracts/settings.graphql` 增量；前端 L1 codegen 全绿。

### 1.3 范围

**在范围内**：

- `PersonalAccessToken` 数据模型、签发/校验/撤销/过期语义（agent-api）。
- PAT 管理 GraphQL 契约与设置页「账号与安全 · 访问令牌」界面（创建弹窗、一次性原文展示、列表、撤销、MCP 接入配置一键复制）。
- `/mcp/control-plane` Streamable HTTP MCP 端点：鉴权、10 个工具、错误码、per-PAT 限流、审计日志。
- `InputBox` 语音输入（浏览器原生 Web Speech API）：麦克风入口、流式转写插入、录音态/停止/取消、权限引导、不支持静默隐藏。
- 领域模型同步（见头部「领域模型影响」）。

**不在范围内**：

- 服务端语音转写代理（`/api/speech/transcribe` STT 模型网关代理，二期预留，不设计不实现）。
- PAT 的 OAuth-style 授权码流程、组织级/团队级令牌、令牌代理转发到第三方服务。
- 控制面 MCP 的 MCP resources / prompts 能力面（第一版仅 tools；平台内置工具集既有 `resources` 机制不在本端点暴露）。
- 控制面 MCP 工具增量（如知识库、云主机、网关工具）——按后续需求独立扩展。
- 持久化审计查询界面（审计仅落结构化日志，本期不做 UI）。
- admin-web 侧任何界面（PAT 是前台用户能力）。
- 独立部署的 MCP 网关服务（端点挂载于 agent-api 进程内）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart LR
    subgraph Local["开发者本地"]
        CC["MCP 客户端<br/>Claude Code / Cursor / Codex / Antigravity"]
        BR["浏览器（agent-web）"]
    end
    subgraph Platform["z-agent-gear 平台"]
        subgraph AgentAPI["agent-api（单进程）"]
            MCP["/mcp/control-plane<br/>Streamable HTTP MCP Server"]
            PAT["PAT 签发/校验<br/>PersonalAccessToken"]
            RL["per-PAT 限流"]
            AUDIT["审计日志<br/>component: control-plane-mcp"]
            SVC["既有服务层<br/>Session / Workflow / Workgroup / Workspace"]
            GQL["GraphQL<br/>pat + settings 增量"]
        end
        DB[("MongoDB")]
        RD[("Redis")]
    end
    CC -->|"Authorization: Bearer zag_pat_…"| MCP
    MCP --> PAT
    PAT --> DB
    MCP --> RL --> RD
    MCP --> SVC
    SVC --> DB
    MCP --> AUDIT
    BR --> GQL --> PAT
    BR -->|语音转写| BR
```

语音输入（8b）完全发生在浏览器内（浏览器内置语音识别服务由浏览器厂商承载），不触达平台服务端：

```mermaid
flowchart LR
    U[用户语音] --> SR["浏览器语音识别<br/>SpeechRecognition"]
    SR -->|interim / final 结果| IB["InputBox 输入框<br/>光标位置流式插入"]
    IB -->|用户发送| API[agent-api 会话消息]
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 后端 | Node.js 24+ / Express v5 / GraphQL-Yoga / TypeScript strict | agent-api 既有栈，端点进程内挂载，不新增服务 |
| MCP 协议栈 | `@modelcontextprotocol/sdk`（Streamable HTTP server transport） | 新增依赖（仓库首个 MCP SDK，见 D1）；工具 handler 复用既有服务层 |
| 鉴权 | PAT（`zag_pat_1_<48hex>`，SHA-256 哈希索引） | 与登录 JWT 完全隔离，按凭据形态分流（D8） |
| 数据库 | MongoDB / Mongoose（`tenant-scope` + 必要的显式归属过滤） | 新增 `personalaccesstokens` 集合 |
| 缓存 | Redis（限流固定窗口计数器） | PAT 校验不缓存（D9） |
| 前端 | React 19 / Apollo Client v4 / Tailwind v4 / sonner | 设置页 PAT 分区 + `InputBox` 语音入口 |
| 语音 | 浏览器原生 `SpeechRecognition`（`window.SpeechRecognition \|\| window.webkitSpeechRecognition`） | 一期零后端（D14） |
| 可观测 | pino 结构化日志 + OTel（既有 vendored observability） | 审计走 `logger` 事件，`REDACT_PATHS` 扩展令牌字段 |

### 2.3 模块划分

```mermaid
graph LR
    subgraph AgentAPI["agent-api"]
        TRANSPORT["MCP transport 层<br/>Streamable HTTP 挂载 + 鉴权/限流中间层"]
        TOOLS["控制面工具层<br/>10 tools（参数校验 + 授权裁决 + 审计）"]
        PATSVC["PAT 服务层<br/>签发 / 校验 / 撤销 / 列表"]
        EXIST["既有服务层<br/>SessionService / WorkflowInstanceService /<br/>WorkgroupService / workspace-context"]
    end
    subgraph Web["agent-web"]
        PATUI["设置页 · 访问令牌<br/>列表 / 创建 / 一次性展示 / 接入配置"]
        VOICE["InputBox 语音输入<br/>能力探测 / 转写插入 / 录音态"]
    end
    TRANSPORT --> TOOLS --> EXIST
    TRANSPORT --> PATSVC
    PATUI -->|GraphQL pat| PATSVC
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| MCP transport 层 | `/mcp/control-plane` Streamable HTTP 端点、Bearer PAT 解析、per-PAT 限流、协议会话管理 | 官方 SDK transport；HTTP 401/429 语义；`Mcp-Session-Id` 会话态（D7/D10） |
| 控制面工具层 | 10 个工具的 schema、授权裁决（scope × workspace × 只读）、服务层编排、错误码、审计 | 复用 `actorFilter`/`resolveWorkspaceContext` 语义；错误 `isError` + `{code,message}`（D12） |
| PAT 服务层 | 令牌生成（`zag_pat_1_<48hex>`）、SHA-256 落库、校验（过期/撤销）、撤销、列表装配（白名单出参） | 原文仅创建响应返回一次；`lastUsedAt` 节流更新（D2/D9） |
| GraphQL 层 | `contracts/pat.graphql` Query/Mutation、`settingsOverview.personalAccessTokens` 分支 | per-branch degrade 既有模式；错误文案白名单 |
| 设置页 PAT 分区 | 令牌列表、创建弹窗（名称/工作区多选/权限预设/有效期）、一次性原文展示、接入配置复制 | `SettingsOverviewContext` 聚合复用、不新增轮询、`ConfirmDialog` 撤销确认 |
| InputBox 语音输入 | 麦克风入口（移动端优先露出）、流式转写光标插入、录音态/停止/取消、权限 Toast、不支持静默隐藏 | 能力探测渲染；受控 textarea 的 selection 插入通道（D15/D16） |

## 3. API 契约设计

### 3.1 GraphQL 契约（新增 `contracts/pat.graphql` + `contracts/settings.graphql` 增量）

#### 3.1.1 新增类型与枚举

```graphql
# 令牌作用域（细粒度授权单位；产品面收敛为「查看 / 调度」两档预设）
# 注意：list_workspaces 无 scope 门控（任意有效 PAT 可查自己的 allowlist ∩ 可见工作区，
# 否则仅授 WORKFLOWS_* / WORKGROUPS_DISPATCH 的 PAT 将无法获得可用 workspaceId）
enum PatScope {
  SESSIONS_READ        # list_controllers / list_sessions / get_session_summary
  SESSIONS_WRITE       # create_session / send_session_message
  WORKFLOWS_READ       # list_workflows / get_workflow_run
  WORKFLOWS_TRIGGER    # trigger_workflow
  WORKGROUPS_DISPATCH  # dispatch_workgroup_task
}

# 令牌状态（派生自 expiresAt / revokedAt，无状态字段）
enum PatStatus {
  ACTIVE
  EXPIRED
  REVOKED
}

# 个人访问令牌（外部 MCP 客户端访问平台控制面的授权凭证）
# 红线：出参与日志永不包含令牌原文，仅 tokenPrefix 前缀预览
# 时间字段统一 String（ISO 8601；本仓库无 DateTime scalar，对齐 contracts/workflow.graphql 口径）
type PersonalAccessToken {
  id: ID!
  name: String!
  tokenPrefix: String!          # 前缀预览（zag_pat_1_ + 前若干字符 + …），仅用于识别
  workspaceIds: [ID!]!          # 显式 allowlist，非空
  scopes: [PatScope!]!          # 非空
  status: PatStatus!
  expiresAt: String!            # ISO 8601
  revokedAt: String             # ISO 8601；未撤销为 null
  lastUsedAt: String            # ISO 8601；未使用为 null
  createdAt: String!            # ISO 8601
}

input CreatePersonalAccessTokenInput {
  name: String!                 # 1..64
  workspaceIds: [ID!]!          # 至少一个；必须属于当前用户可见工作区
  scopes: [PatScope!]!          # 至少一个
  expiresAt: String!            # ISO 8601，必须晚于当前时间（产品面映射 7/30/90 天/自定义日期）
}

# 创建成功响应：rawToken 仅此一次返回（响应不缓存）
type CreatePersonalAccessTokenPayload {
  token: PersonalAccessToken!
  rawToken: String!
}
```

#### 3.1.2 新增 Query / Mutation

```graphql
extend type Query {
  # 当前用户的 PAT 列表（不含原文；按创建时间倒序）
  personalAccessTokens: [PersonalAccessToken!]!
}

extend type Mutation {
  # 创建 PAT；rawToken 仅此一次返回
  createPersonalAccessToken(input: CreatePersonalAccessTokenInput!): CreatePersonalAccessTokenPayload!
  # 撤销（幂等：已撤销的令牌再次撤销直接返回当前态，不报错、不重复写 revokedAt）
  revokePersonalAccessToken(id: ID!): PersonalAccessToken!
}
```

#### 3.1.3 `contracts/settings.graphql` 增量

`SettingsOverview` 新增分支 `personalAccessTokens: [PersonalAccessToken!]`（可空，沿用 per-branch `degrade()` 降级模式；设置页「账号与安全 · 访问令牌」区块经既有单次聚合请求加载，不新增轮询）。

#### 3.1.4 错误文案白名单（`contracts/pat.graphql` 顶部声明，逐字）

- `at least one workspace is required`
- `at least one scope is required`
- `expiry must be in the future`
- `personal access token not found`
- `personal access token limit reached`（每用户令牌数上限，§5.1）
- `workspace not found`（沿用既有不泄露存在性口径；越界/不可见统一此文案）

> 撤销操作**幂等**（§3.1.2）：已撤销的令牌再次撤销返回当前态，不产生错误文案；白名单不含 `personal access token already revoked`。

### 3.2 MCP 端点契约（新增 `contracts/control-plane-mcp.md`）

#### 3.2.1 传输与协议

- **端点**：`/mcp/control-plane`，**Streamable HTTP** 传输：`POST`（客户端 JSON-RPC 消息）、`GET`（服务端 SSE 流）、`DELETE`（会话终止）。
- **协议版本**：MCP 协议层由 `@modelcontextprotocol/sdk` 承载（initialize 握手 / `notifications/initialized` / `tools/list` / `tools/call` / `ping`）；服务器声明 `tools` 能力，不声明 `resources` / `prompts`。
- **会话**：SDK 管理 `Mcp-Session-Id` 会话头；会话状态存进程内存（多副本部署约束见 §6.2）。
- **鉴权**：每个请求携带 `Authorization: Bearer zag_pat_1_<…>`；不接受 query/cookie 传递令牌（防日志与 Referer 泄漏）。

#### 3.2.2 工具清单（第一版 10 个）

| 工具 | scope | 输入（要点） | 输出（要点） | 服务层映射 |
|---|---|---|---|---|
| `list_workspaces` | 无（任意有效 PAT） | — | 工作区（id/name/type/myRole/readOnly），范围 = PAT allowlist ∩ 用户可见集 | 既有可见集助手 |
| `list_controllers` | SESSIONS_READ | `workspaceId?` | 控制器（id/name/type/online） | 既有控制器查询 |
| `list_sessions` | SESSIONS_READ | `workspaceId?`、`status?`、`limit`、`cursor?` | 会话元数据列表（id/title/status/workspaceId/时间戳） | `SessionService` |
| `get_session_summary` | SESSIONS_READ | `sessionId` | 元数据 + 状态 + 最近消息摘录（逐条截断，不含附件正文） | `SessionService` + 消息查询 |
| `list_workflows` | WORKFLOWS_READ | `workspaceId?`、`limit` | 已配置工作流列表 | 既有工作流查询 |
| `get_workflow_run` | WORKFLOWS_READ | `workflowInstanceId` | 实例元数据 + 节点状态与最近事件 | `WorkflowInstanceService` |
| `create_session` | SESSIONS_WRITE | `workspaceId`（租户工作区）、`controllerId`、`projectWorkspaceId`（ControllerWorkspace）、`acpServerType?`（缺省 `opencode`）、`enableWorktree?`、`worktreeBranchSuffix?`、`existingWorktreePath?`、`modeId?`、`modelId?`、`systemPrompt?`、`additionalDirectories?`、`mcpServerIds?`/`customMcpServerIds?`、`initialPrompt?` | 新会话 id 与初始状态（`creating`）+ `initialPrompt` 入队受理结果（如有） | `SessionService.create`（`CreateSessionInput` 投影）+ `SessionQueuedPrompt` 入队 |
| `send_session_message` | SESSIONS_WRITE | `sessionId`、`text` | 受理结果（消息 id） | `SessionService.addMessage` |
| `trigger_workflow` | WORKFLOWS_TRIGGER | `configuredWorkflowId`、`workspaceId`、`input?` | 实例 id 与初始节点状态 | `WorkflowInstanceService.instantiate` |
| `dispatch_workgroup_task` | WORKGROUPS_DISPATCH | `workgroupId`、`task` | 消息 id 与受理结果 | `WorkgroupService.sendMessageByHuman` 语义 |

约束：

- **两套「工作区」显式区分**（对齐 `contracts/agent-session.graphql` `CreateSessionInput` 口径）：工具参数 `workspaceId` 一律指**租户工作区（Workspace）**，即 PAT allowlist 裁决对象与请求作用域上下文（镜像 GraphQL 的 `x-workspace-id`）；`projectWorkspaceId` 指**项目工作区（ControllerWorkspace）**，映射 `CreateSessionInput.workspaceId`，随 `controllerId` 定位、由服务层校验归属，**不参与 PAT allowlist 裁决**（allowlist 只含租户工作区）。
- `create_session` 为 `CreateSessionInput` 的忠实投影（必填 `controllerId` + `projectWorkspaceId`，`acpServerType` 缺省 `opencode`）；**可选 `initialPrompt` 不直接 `addMessage`**——`acp:start` 为异步创建期，首条提示词经 `SessionQueuedPrompt` 入队（#720 队列语义），会话就绪后按既有派发链（trigger `enqueue`）自动执行；返回 `queuedPromptId` 与受理态。
- 所有工具的资源定位参数必须落在 PAT allowlist ∩ 用户可见工作区内（`projectWorkspaceId`/`sessionId` 等经服务层归属校验）；所有工具结果为结构化 JSON（不回传令牌/凭据类字段）。

#### 3.2.3 错误模型

- **HTTP 层**（鉴权/限流，先于 JSON-RPC）：`401` 缺失/无效/已过期/已撤销 PAT（响应体 `{error, code}` 区分 `PAT_INVALID` / `PAT_EXPIRED` / `PAT_REVOKED`）；`429` 限流 `RATE_LIMITED`（带 `Retry-After`）；`400` 非法请求。
- **工具层**（JSON-RPC 正常响应内）：授权/校验失败不抛 JSON-RPC error，返回 `isError: true` + JSON `{code, message}`（与既有平台 MCP 工具口径一致，错误可编程处理）：

| code | 触发场景 | message（逐字口径） |
|---|---|---|
| `SCOPE_DENIED` | 工具所需 scope 未授予 | `scope not granted` |
| `WORKSPACE_NOT_FOUND` | workspace 越界/不可见/不存在（统一，不泄露存在性） | `workspace not found` |
| `VALIDATION_ERROR` | 参数缺失/类型错误/越界（如 limit 超限） | `invalid parameters` |
| `SESSION_NOT_FOUND` | 会话越界/不可见/不存在 | `session not found` |
| `RESOURCE_NOT_FOUND` | 工作流实例/工作组等资源越界或不存在 | `resource not found` |
| `READ_ONLY_WORKSPACE` | 全局工作区写入被只读策略拦截 | `global workspace is read-only` |
| `INTERNAL_ERROR` | 服务层异常 | `internal error` |

### 3.3 鉴权与多租户边界

```mermaid
sequenceDiagram
    participant C as MCP 客户端
    participant T as /mcp/control-plane
    participant P as PAT 服务层
    participant A as 工具层
    participant S as 既有服务层

    C->>T: POST（Authorization: Bearer zag_pat_…）
    T->>P: SHA-256(raw) 唯一索引校验
    alt 无效 / 已撤销 / 已过期
        T-->>C: 401（PAT_INVALID / PAT_REVOKED / PAT_EXPIRED）
    end
    T->>T: per-PAT 限流（Redis 固定窗口）
    alt 超限
        T-->>C: 429 RATE_LIMITED
    end
    T->>A: 解析请求（工具名 + 参数）
    A->>A: scope 校验 → workspace allowlist ∩ 可见集解析
    alt 越权
        A-->>C: isError + SCOPE_DENIED / WORKSPACE_NOT_FOUND
    end
    A->>S: 以 PAT.userId 注入请求上下文调用（actorFilter + 作用域插件）
    S-->>A: 结果
    A->>T: 审计日志（无正文/无原文）+ 工具结果
    T-->>C: JSON-RPC result
```

边界口径：

1. **身份等价**：PAT 是其签发用户（`userId`）的代理凭据，鉴权后以该用户身份进入既有 `runWithRequestAuth` 语义；`WorkspaceContext`（含 `readOnly = type==='global' && role==='developer'`）与既有完全一致，全局工作区只读由 `workspace-scope` 插件统一拦截（`global workspace is read-only`）。
2. **不提权**：有效授权 = PAT `scopes` ∩ PAT `workspaceIds` allowlist ∩ 用户实时权限（TenantMember 角色、WorkspaceMember 成员、只读态）。用户被移出工作区/降级后，PAT 在该工作区的访问**即时自然失效**（无缓存，逐请求实时裁决）。
3. **多租户**：所有服务层调用沿用 `applyTenantScope` / `applyWorkspaceScope` / `actorFilter` / `userOwnedFilter`；PAT 不新增任何绕过过滤的查询通道；PAT 不可跨租户使用。
4. **凭据隔离**：PAT 与登录 JWT、MCP 会话 token、BillingApiKey、McpProxyKey 互不通用；Bearer 凭据按形态前缀（`zag_pat_1_`）分流到独立校验器，MCP 端点不接受登录 JWT。
5. **不泄露存在性**：越界资源与不存在资源统一 `not found` 口径（与 `resolveWorkspaceContext` 既有纪律一致）。

### 3.4 事件与错误码汇总

- 本需求**不新增** Redis Pub/Sub 频道、SSE 事件与 RabbitMQ 事件；MCP 端点内部的会话态不属领域事件面。
- GraphQL 错误走 §3.1.4 文案白名单；MCP 工具错误走 §3.2.3 错误码表；审计事件见 §5.3。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### personalaccesstokens（PersonalAccessToken）— 新增聚合

| 字段 | 类型 | 必填/默认 | 约束 | 说明 |
|---|---|---|---|---|
| userId | ObjectId → User | 必填 | 归属主体 | 签发用户；PAT 仅对其本人权限生效 |
| tenantId | ObjectId → Tenant | 必填 | `applyTenantScope` 注入 | 租户隔离 |
| name | String | 必填 | 1..64 | 用户可读名称（不要求唯一） |
| tokenHash | String | 必填 | unique，SHA-256 hex | 原文零外泄（仅此一个不可逆派生物参与鉴权查询） |
| tokenPrefix | String | 必填 | — | 前缀预览（`zag_pat_1_` + 前若干字符 + `…`），仅用于界面识别 |
| workspaceIds | [ObjectId → Workspace] | 必填非空 | 显式 allowlist | 允许访问的工作区；不设「空 = 全部」语义 |
| scopes | [String] | 必填非空 | 取值 `sessions:read` / `sessions:write` / `workflows:read` / `workflows:trigger` / `workgroups:dispatch`（GraphQL 映射为 `PatScope` 枚举） | 细粒度授权 |
| expiresAt | Date | 必填 | > createdAt | 过期即失效 |
| revokedAt | Date | 默认 null | — | 非 null 即失效（撤销即时生效，无撤销宽限期） |
| lastUsedAt | Date | 默认 null | — | 最近一次成功鉴权时间（节流写入，60s 内至多一次） |
| createdAt / updatedAt | Date | timestamps | — | — |

- **索引**：`tokenHash` 唯一（全局 unique，鉴权点查主键）；`{userId, createdAt}`（列表）；`{tenantId}`（租户隔离测试注册）。
- **鉴权前置点查豁免口径**：MCP 请求进入 `/mcp/control-plane` 时 `tenantId` 尚未知，鉴权点查 `PersonalAccessToken.findOne({ tokenHash })` **不带 `userId`**——`tenant-scope` 插件仅在 filter 含 `userId` 时注入 `tenantId`（显式传 `tenantId` 则不覆盖），该点查因此天然免于空上下文拦截，属既有插件豁免面，**不新增 bypass API**；命中后以文档 `userId`/`tenantId` 构造 `runWithRequestAuth` 上下文，此后一切查询/写入照常走 `applyTenantScope`。此豁免须在 `tenant-isolation` 测试矩阵登记为「鉴权前置点查」断言（点查仅凭 192-bit 随机哈希全局 unique 索引命中，不可枚举）。
- **状态派生**：`REVOKED`（revokedAt 非 null）> `EXPIRED`（expiresAt ≤ now）> `ACTIVE`；无状态字段、无状态机迁移（避免 CAS 面）。
- **写方**：agent-api（设置页 GraphQL 创建/撤销）；无其它写方、无只读镜像需求（admin-api 不展示）。
- **作用域插件**：`applyTenantScope`；工作区维度为显式 allowlist 字段（非 `workspace-scope` 资源），删除保护清单不纳入（见 §5.1 惰性失效口径）。

### 4.2 缓存与内存状态（Redis / 进程内）

| 状态 | 载体 | 口径 |
|---|---|---|
| 限流计数 | Redis 固定窗口 `ratelimit:control-plane-mcp:{patId}:{yyyyMMddHHmm}` | `INCR` + `EXPIRE 120s`；默认 60 次/分钟/PAT（env `CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN` 可调）；超限 429 |
| PAT 校验 | **不缓存**（逐请求读库） | 撤销/过期/权限变化即时生效（D9）；QPS 低，唯一索引点查成本可忽略 |
| MCP 会话态 | 进程内存（SDK transport 会话表） | 多副本部署需入口粘性路由或单副本（§6.2 约束）；无领域持久化 |
| `lastUsedAt` 更新 | 进程内节流表 | 60s 内至多一次写库，避免每请求写放大 |

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 PAT 签发与校验

- **令牌形态**：`zag_pat_1_<48hex>`（`crypto.randomBytes(24)` 随机，192-bit 熵；`1` 为版本段，便于未来轮换算法）。前缀可识别、可检索，随机段不可预测。
- **签发**：`tokenHash = sha256(raw).hex` 落库（unique），`tokenPrefix` 截取预览；**rawToken 仅创建响应返回一次**（响应 `Cache-Control: no-store`，前端不持久化、不进任何日志/监控字段，`REDACT_PATHS` 扩展 `*.rawToken` 与 `token`）。
- **校验流水线**（每个 MCP 请求）：形态前缀识别 → `sha256(raw)` 点查（`findOne({ tokenHash })` 不带 `userId`，按 §4.1 鉴权前置点查豁免口径执行）→ `revokedAt`/`expiresAt` 判定 → 载荷 `{userId, tenantId, workspaceIds, scopes}` → 节流更新 `lastUsedAt`。任一失败即 401（区分码见 §3.2.3），不区分「不存在」与「哈希不匹配」。
- **撤销/过期语义**：撤销即时生效（无缓存）；过期由时间派生（无 TTL 索引扫除需求，历史行保留供审计追溯）。
- **工作区惰性失效**：allowlist 中的工作区被删除时不做级联清理，裁决时「allowlist ∩ 当前可见集」自然过滤；PAT 不纳入工作区删除保护清单（不阻塞删除）。
- **上限**：每用户 PAT 数量软上限（默认 20）防止滥用，超限报 `personal access token limit reached`（已列入 §3.1.4 权威白名单）。

### 5.2 工具调用的授权裁决

裁决流水线（固定顺序，任一步失败即短路返回对应错误码）：

1. **鉴权**（transport 层）：PAT 有效，得 `{userId, tenantId, workspaceIds, scopes}`。
2. **限流**（transport 层）：per-PAT 固定窗口。
3. **scope 裁决**（工具层）：工具所需 scope（§3.2.2 映射表）⊆ PAT scopes，否则 `SCOPE_DENIED`；`list_workspaces` 无 scope 门控（任意有效 PAT 可查自己的 allowlist ∩ 可见工作区，否则仅授 `WORKFLOWS_*` / `WORKGROUPS_DISPATCH` 的 PAT 拿不到可用 workspaceId）。
4. **工作区裁决**（工具层）：显式 `workspaceId` 参数或资源反查出的工作区 ∈ allowlist ∩ 用户可见集；资源定位一律经既有归属查询（`actorFilter`/`findById(id,userId)` 语义），越界与不存在统一 not found。
5. **只读继承**：`WorkspaceContext.readOnly` 沿用既有判定，全局工作区写入由 `workspace-scope` 插件拦截（`READ_ONLY_WORKSPACE`）。
6. **服务层调用**：以 PAT 用户身份进入既有服务层（`SessionService.create/addMessage`、`WorkflowInstanceService.instantiate`、`WorkgroupService.sendMessageByHuman` 语义、工作区/控制器/会话查询），复用全部多租户过滤与状态机纪律（含「落库后推送」「组合操作幂等」等既有口径）。
7. **审计**：见 §5.3。

### 5.3 限流与审计

- **限流**：Redis 固定窗口（§4.2），读写工具同限（第一版不区分额度，避免误配）；超限返回 429 + `Retry-After`，不影响平台界面与其它 PAT。
- **审计日志**：每次工具调用（含鉴权失败）打一条结构化日志，`logger.child({ component: 'control-plane-mcp' })`，字段：`patId`、`userId`、`tenantId`、`toolName`、`workspaceId?`、`result`（ok / 错误码）、`durationMs`；失败走 `logger.error({ err }, ...)` 或 `warn`（限流/越权）。**红线**：不含令牌原文、不含工具入参中的提示词/任务正文（`text`/`prompt`/`task` 字段不落日志）、不含响应正文；Pino 调用签名遵守 `logger.<level>(obj, msg)`，禁 `console` 与 variadic 形态（`no-console` 守卫覆盖）。
- **链路**：MCP 请求入口开一个 span（每请求一次，低频链路，不逐条细分）；`runWithLogContext({ userId, tenantId, workspaceId, ... })` 包裹工具执行（AsyncLocalStorage 延续纪律同 backend-rules 口径）。

### 5.4 语音输入交互模型（设计口径，8b）

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> requesting: 点击麦克风
    requesting --> recording: 权限已授予
    requesting --> denied: 权限被拒绝
    denied --> idle: Toast 引导后
    recording --> recording: interim/final 流式插入
    recording --> idle: 停止（保留转写）
    recording --> idle: 取消（丢弃本次新增）
    recording --> idle: 组件卸载/切会话（自动停止）
    recording --> error: 识别服务异常/无结果
    error --> idle: 提示后恢复
```

- **能力探测**：渲染前探测 `window.SpeechRecognition || window.webkitSpeechRecognition`；不支持则**不渲染**麦克风入口（其余输入能力零影响）。
- **插入语义**：识别结果以 `isFinal` 区分——interim 结果在**插入锚点**原位预览替换，final 结果定稿并推进锚点；锚点随用户手动编辑/移动光标重定位（插入点 = 当前 `selectionStart`）。停止保留全部已定稿文字，取消仅回退「本次录音新增」的差量（录音前已有内容不受损）。
- **录音态**：录音中操作栏呈现明确状态（脉冲动效 + 「停止录音 / 取消」中文标识，状态色服从 `ui-ux-standards` 语义 token 映射）；麦克风按钮不可重复触发。
- **权限被拒**：sonner Toast 引导（应用内提示，不使用 `window.alert`），不阻塞手动输入。
- **生命周期**：组件卸载、切换会话、页面隐藏时自动停止并释放识别器，避免悬挂录音；识别服务断流/无结果提示「未识别到内容」，保留输入框既有内容。
- **隐私面**：不录制/上传音频到平台服务端；识别服务由浏览器厂商承载；转写文字仅进入输入框草稿（沿用既有 localStorage 草稿持久化口径）。

### 5.5 前端界面模型（设计口径）

- **设置页 · 账号与安全 · 访问令牌**：新增 PAT 卡片（列表 + 「创建令牌」主操作），数据取 `settingsOverview.personalAccessTokens` 分支（per-branch 降级：分支失败 degrade 为空数组，前端呈现空态；GraphQL 无 per-branch 错误信号，仅整查询失败时本卡片内联错误 + 重试，不阻塞其余分区）；遵守「轮询零卸载 / `loading && !data`」与移动端设置分类收敛口径。
- **创建弹窗**（`Dialog`，`rounded-lg`、字号底线 `text-xs`）：名称输入、工作区多选（仅列可见工作区）、权限预设「查看 / 调度」（映射 §3.1.1 scopes 组合）、有效期（7/30/90 天/自定义日期）；确认前展示授权摘要（工作区 + 权限 + 到期时间）。
- **一次性原文展示**：创建成功弹窗展示 `rawToken` + 复制按钮 + 「仅此一次展示」警示 + 「接入配置」入口；关闭后仅剩 `tokenPrefix`，无任何找回路径（丢失即撤销重建）。
- **接入配置**：弹窗/浮层提供 Claude Code / Cursor / Codex 通用 MCP JSON 配置片段（`mcpServers` 结构，`url` 指向 `/mcp/control-plane`，`headers.Authorization` 为 `Bearer <你的令牌>` 占位说明）一键复制 + 三步接入说明；复制成功 Toast。
- **撤销**：列表行 `ConfirmDialog` 二次确认（destructive 语义），成功后行内状态即时置 `已撤销`。
- **InputBox 语音入口**：底栏右侧操作区新增麦克风按钮（`sm:` 断点口径下移动端优先露出，桌面端同排显示）；转写状态与停止/取消控件浮于输入浮岛内，遵守「输入区一体化浮岛」既有形态与「≤2 层嵌套卡片」约束；L1 codegen / L2 unit + browser 测试落点见 §9。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | MCP 协议栈 | 官方 `@modelcontextprotocol/sdk`（Streamable HTTP transport） | 沿用仓库手写 JSON-RPC（`mcp-dispatch` 风格） | **A** | 对外协议面要与 Claude Code / Cursor / Codex 等第三方客户端长期互通（initialize 握手、会话头、SSE 流、协议版本演进），手写会积累兼容债；仓库手写 JSON-RPC 仅用于受控内部链路（进程内 dispatch / loopback / Redis 转发），两端可控，不适用对外面 |
| D2 | 令牌哈希 | SHA-256（确定性，unique 索引点查） | bcrypt + prefix 候选扫描（ControllerKey/McpProxyKey 模式） | **A**（Issue 口径） | 令牌为 192-bit 高熵随机串，无字典攻击面，bcrypt 的抗爆破价值不抵「候选集扫描 + 不可索引」成本；SHA-256 可 unique 索引直查，且与 Issue「仅存 SHA-256 hash + 前缀预览」一致 |
| D3 | scope 模型 | 细粒度 5 scopes（契约） + 产品面「查看/调度」两档预设 | 仅两档布尔 | **A** | 契约留细粒度演进空间（后续知识库/云主机工具可独立授权），产品面保持简单；Issue 给的 scopes 为「如…」示例口径 |
| D4 | workspaceIds 语义 | 显式 allowlist（非空，至少一个） | 空数组 = 全部可见工作区 | **A** | 「空 = 全部」是隐式提权陷阱（用户以为没勾就没有权限）；显式勾选符合最小授权，PRD 创建表单即勾选工作区 |
| D5 | 权限交集 | PAT 授权 ∩ 用户实时权限（逐请求裁决） | 签发时快照权限 | **A** | 快照权限会在成员被移除/降级后残留越权窗口；交集口径天然「不提权」，用户侧权限即最终边界 |
| D6 | 端点位置 | agent-api 进程内挂载 `/mcp/control-plane` | 独立 MCP 网关服务 | **A** | 工具实现深度依赖 agent-api 服务层与多租户上下文（ALS/插件），跨服务复制授权面风险大且无收益；低频外部流量不需独立扩缩容 |
| D7 | 传输形态 | Streamable HTTP（POST + GET SSE + DELETE） | 无状态 HTTP POST（JSON-RPC 单发单回） | **A** | Streamable HTTP 是 MCP 标准传输且为各客户端默认配置形态；无状态形态无法承载服务端消息与标准会话管理，客户端兼容面反而更差 |
| D8 | 凭据分流 | PAT 按形态前缀独立校验器 | 复用登录 JWT 通道混签 | **A** | 混签会让 JWT 泄漏面波及外部接入、撤销语义纠缠（JWT 无即时撤销）；前缀分流使两者互不通用、审计可区分 |
| D9 | PAT 校验缓存 | 无缓存（逐请求读库） | Redis 短 TTL 缓存 | **A** | 「撤销即时生效」是硬验收口径；外部接入 QPS 低（限流上限即 60/min/PAT），unique 索引点查成本可忽略；后续如需缓存必须配撤销主动失效 |
| D10 | 限流实现 | Redis 固定窗口 per-PAT | 进程内 token bucket | **A** | 多副本部署下进程内计数可被均摊绕过；Redis 固定窗口实现面小、可跨副本一致；限流上限经 env 可调 |
| D11 | 审计载体 | 结构化日志（`component: 'control-plane-mcp'`） | 新建持久化审计集合 + 查询界面 | **A**（Issue 口径） | Issue 要求「记录调用审计日志」；与既有 workspace/tenant `audit()` 日志模式一致，零新增存储面；持久化审计与查询界面留待有合规需求时独立立项 |
| D12 | 工具错误形态 | `isError: true` + JSON `{code,message}` | JSON-RPC error 对象 | **A** | 与既有平台 MCP 工具口径一致（错误码可编程处理）；JSON-RPC error 语义保留给协议层异常（解析/方法不存在） |
| D13 | `get_session_summary` 边界 | 元数据 + 状态 + 截断的消息摘录 | 仅元数据无正文 | **A** | 调用方即令牌签发人（本人会话），摘录才具备「查进度」实用价值；截断与无附件约束控制载荷；正文只进响应不进审计（§5.3） |
| D14 | 语音引擎 | 浏览器原生 SpeechRecognition（一期） | 服务端 STT 代理（`/api/speech/transcribe`） | **A**（Issue 一期口径） | 零后端成本、零音频出域（隐私面最小）；不支持浏览器静默降级可接受，服务端 STT 为二期预留（不在本期范围） |
| D15 | 转写插入 | 光标位置插入（interim 原位替换、锚点随编辑迁移） | 固定追加到文本末尾 | **A** | PRD 验收口径为「插入光标位置」；`InputBox` 现无 selection 管理，新增轻量插入通道即可，不做受控化重构（避免波及草稿持久化与 IME 处理） |
| D16 | 入口可见性 | 能力探测决定渲染 + 既有 `sm:` 断点布局 | JS 视口判断 + `useIsMobile` | **A** | 不支持即不渲染是零成本降级；布局优先级属于纯样式问题，沿用 InputBox 既有 CSS 断点纪律，不引入 JS 视口分支 |
| D17 | 取消语义 | 差量回退（仅丢弃本次录音新增） | 整框清空 / 不支持取消 | **A** | PRD 明确「取消不破坏录音前已有文字」；以录音起点快照做差量回退语义清晰、实现面小 |
| D18 | 工作区删除联动 | allowlist 惰性失效（裁决时过滤），不纳入删除保护清单 | 级联清理 / 阻塞删除 | **A** | PAT 是用户级凭据而非工作区资源；惰性失效即无悬挂授权（交集裁决天然过滤），也避免把个人凭据塞进工作区删除保护面 |
| D19 | 鉴权点查的租户隔离口径 | `findOne({ tokenHash })` 不带 `userId`，利用 `tenant-scope`「filter 含 userId 才注入」的既有豁免面 + 测试登记 | 新增插件 bypass API / 显式跨租户查询开关 | **A**（评审修正 3） | 点查时 `tenantId` 未知、无法显式传入；插件注入条件天然不触发（非「绕过」而是「不适用」），无需为鉴权面开 bypass 后门；哈希全局 unique 索引命中不可枚举，豁免面以 `tenant-isolation` 断言显式登记（§4.1） |
| D20 | 撤销幂等语义 | 幂等：已撤销再撤销返回当前态，白名单不收 `already revoked` | 已撤销再撤销报错 | **A**（评审修正 4） | 撤销是止血操作，重试/重复点击不应失败；错误文案与幂等语义二选一，白名单随之收敛（`personal access token limit reached` 补入 §3.1.4） |
| D21 | `create_session` 首条提示词投递 | `initialPrompt` 经 `SessionQueuedPrompt` 入队，就绪后按既有派发链执行 | 创建后直接 `addMessage` | **A**（评审修正 2） | `acp:start` 为异步创建期，`creating` 态直接发消息不可靠；复用 #720 队列语义天然覆盖「start 完成前消息排队补发」既有纪律 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `@modelcontextprotocol/sdk`（新增） | 仅 agent-api 使用；协议层唯一新增依赖（D1） |
| 依赖 | 既有服务层与上下文体系：`workspace-context.ts`（`runWithRequestAuth`/`actorFilter`/`assertWorkspaceWritable`）、`tenant-scope`/`workspace-scope` 插件、`SessionService` / `WorkflowInstanceService` / `WorkgroupService`、`settingsOverview` 聚合模式、`ConfirmDialog`/sonner | 全部复用，不改既有语义 |
| 依赖 | `contracts/pat.graphql` / `contracts/control-plane-mcp.md` 新增、`contracts/settings.graphql` 增量（§3） | 契约先行；前端 L1 codegen 依赖契约落地 |
| 约束 | **MCP 会话态存进程内存**：多副本部署需入口粘性路由（或第一版单副本部署）；扩副本前须评估 SDK 会话迁移方案 | D7/D10 部署口径 |
| 约束 | **明文零外泄红线**：rawToken 不入日志/监控/错误信息；`REDACT_PATHS` 扩展 `*.rawToken`/`token`；工具结果出参白名单装配（不回显任何凭据字段） | 02-上下文地图 §五.6 |
| 约束 | PAT 不新增越权路径：所有调用经既有归属过滤与只读拦截；GraphQL 与 MCP 双入口对同一资源的授权口径逐字一致 | §3.3 |
| 约束 | 新增含 userId 集合必须在 tenant-isolation / workspace-isolation 双测试注册（`personalaccesstokens` 登记） | 20-工作区作用域测试矩阵约定 |
| 约束 | 语音输入零后端改动；不支持浏览器不得影响 InputBox 既有能力（图片/片段/命令/队列/纠偏/草稿/IME） | Issue 一期口径 |
| 约束 | OTel SDK 入口 import 纪律、pino 签名与 `no-console` 守卫、migrations 结构化口径全部沿用 | `common-rules.md` 日志与可观测性规范 |
| 约束 | 提案/领域模型与实现同分支同 PR；实现阶段发现不一致以代码为准回写领域模型 | `common-rules.md` Domain Model Sync |

## 7. 非功能需求

### 7.1 性能

| 指标 | 口径 |
|---|---|
| PAT 校验 | 单请求 ≤ 5ms（unique 索引点查 + SHA-256），不引入可感知延迟 |
| 查询类工具 | P95 ≤ 1s（列表类 ≤ 500ms），`limit` 默认 20 / 上限 100，禁止无界列表 |
| 调度类工具 | 受理返回 P95 ≤ 1.5s（含服务层落库与事件发布；异步执行进度经查询类工具跟踪） |
| 限流开销 | Redis 固定窗口单次往返，不阻塞主链路（失败策略：限流计数失败时放行并告警，不因限流设施故障拒绝全部调用） |
| 语音转写 | interim 结果按识别回调频率更新，输入框渲染不掉帧（无逐字节重排；文本插入 O(插入点)） |
| 存储 | `personalaccesstokens` 行数 = 用户数 × 少量令牌，无增长性载荷 |

### 7.2 安全

- **最小授权**：scopes ∩ workspaceIds ∩ 用户实时权限三重交集（§3.3）；创建表单强制非空 allowlist 与非空 scopes。
- **原文零外泄**：rawToken 仅创建响应一次（`no-store`），仅存 SHA-256 哈希与前缀预览；日志/错误/审计/工具结果均不含原文与凭据字段（`REDACT_PATHS` + 出参白名单）。
- **即时止血**：撤销与过期即时生效（无缓存，D9）；令牌泄露处置路径 = 撤销（优于改密码，PRD 引导口径）。
- **传输与注入面**：仅 `Authorization` Bearer 头传递令牌（不接受 query/cookie）；工具参数经 schema 校验（类型/长度/limit 上限），资源定位一律走归属查询防越权枚举；限流压制枚举与滥用。
- **隐私面**：审计不含提示词正文；语音音频不出浏览器（无平台侧录音/上传）；MCP 客户端配置片段中令牌为占位符（不回填真实令牌）。
- **既有红线不放松**：全局工作区只读、租户隔离、不泄露存在性、`console` 禁用全部继承。

### 7.3 可观测性

- **日志**（pino 契约口径）：`component: 'control-plane-mcp'` 每次工具调用与鉴权失败各至多一条（`info` 成功 / `warn` 限流与越权 / `error` 异常 + `err` 字段）；PAT 创建/撤销各一条 `info`（`component: 'pat'`，含 `patId`/`userId`，无原文）；高频细节（限流计数）不逐条打日志。
- **链路**：MCP 请求入口一个 span（低频链路）；工具执行经 `runWithLogContext({ userId, tenantId, workspaceId, ... })` 保上下文延续（ALS 边界纪律同 backend-rules）；不为每条语音事件开 span（纯前端）。
- **指标口径**（埋点位置设计）：工具调用次数与成功率（按 `toolName`/`result`）、鉴权失败计数（按错误码）、限流命中数、PAT 撤销数、工具耗时分布；语音识别前端埋点（启动/成功/失败/拒绝）留待观测需求确认后接入，不阻塞本期。
- **脱敏验证**：新增日志字段须过 `REDACT_PATHS` 审视（`*.rawToken`、`token`、`text`/`prompt`/`task` 正文不落日志）。

## 8. 项目结构（模块落位）

> 仅模块落位（设计口径）；文件级改动清单与任务拆解由下游「实现方案」负责。

| 位置 | 落位内容 |
|---|---|
| `contracts/` | `pat.graphql`（新增，§3.1）、`control-plane-mcp.md`（新增，§3.2/§3.3）、`settings.graphql`（`personalAccessTokens` 分支增量） |
| `servers/agent-api/src/models/` | `PersonalAccessToken` Mongoose 模型（§4.1，`applyTenantScope`，tenant/workspace-isolation 测试登记） |
| `servers/agent-api/src/services/` | PAT 服务层（签发 / SHA-256 校验 / 撤销 / 列表装配 / `lastUsedAt` 节流）；控制面 MCP 工具层（10 工具 handler + 授权裁决 + 审计 + 限流） |
| `servers/agent-api/src/`（transport 挂载点） | `/mcp/control-plane` Streamable HTTP 挂载（SDK transport + Bearer PAT 分流中间层），进程内挂载于既有 Express 应用 |
| `servers/agent-api/src/graphql/` | PAT schema / resolver、`settingsOverview` 增量分支（per-branch degrade）、错误文案白名单 |
| `servers/agent-api/src/observability/` | `REDACT_PATHS` 增量（`*.rawToken`/`token`，经共享观测模块单写方流程同步） |
| `apps/agent-web/src/components/settings/` | 访问令牌分区（列表 / 创建弹窗 / 一次性原文展示 / 接入配置复制 / 撤销确认） |
| `apps/agent-web/src/components/session/` | `InputBox` 语音入口、转写插入通道、录音态与停止/取消控件、权限 Toast |
| `apps/agent-web/src/graphql/` | PAT Query/Mutation 文档与 codegen 生成物（`graphql:codegen`） |
| `docs/knowledges/domain/` | 领域模型同步（见头部「领域模型影响」） |

## 9. 测试策略（设计维度）

> 仅测试设计维度（覆盖面策略），逐用例矩阵由下游「实现方案」按 TDD（红-绿-重构）展开。

- **L3 API 集成（`tests/api/src/agent-api/`）**：PAT 创建/列表/撤销/过期语义；原文仅返回一次与出参无原文断言；鉴权矩阵（无效/过期/撤销/缺头）；scope × workspace 越权拒绝（含全局工作区只读拦截）；MCP 端点 JSON-RPC 级 smoke（initialize 握手 / `tools/list` / `tools/call` 真实 HTTP 往返）；per-PAT 限流 429；审计日志脱敏断言（无原文、无正文）；多租户互访不可见。
- **模型隔离回归**：`personalaccesstokens` 登记 tenant-isolation / workspace-isolation 双测试（20-工作区约定），含「鉴权前置点查（`tokenHash` 不带 `userId`）豁免」断言（§4.1）。
- **L1 静态契约**：`graphql:codegen` + `graphql:check` + `tsc -b` 全绿（PAT 类型与设置页聚合分支）。
- **L2 前端**：unit（jsdom）覆盖 PAT 表单校验、一次性展示关闭不可恢复、撤销确认流、接入配置复制；语音能力探测（支持/不支持两态）、流式插入锚点、停止/取消差量、权限拒绝 Toast；browser（真实 Chromium）覆盖输入浮岛布局与窄视口无横向溢出、录音态可见性。
- **L4 E2E（克制）**：跨服务黄金路径 ≤ 1~2 条（外部 MCP 客户端形态经 HTTP 直连 `/mcp/control-plane` 完成「查询 + 创建会话」闭环；语音路径不进 E2E，由 L2 browser 承接）。

## 10. 验收标准

- [ ] 技术方案评审通过、Contract（`pat.graphql` / `control-plane-mcp.md` / `settings.graphql` 增量）评审通过
- [ ] 领域模型已同步更新（`docs/knowledges/domain`，见头部「领域模型影响」）
- [ ] PAT 创建/列表/撤销/过期全链路可用，令牌原文仅创建时可见且不入日志（脱敏断言过）
- [ ] 标准 MCP 客户端经 PAT 连接 `/mcp/control-plane` 可完成查询与调度（创建会话 / 触发工作流）
- [ ] 越权（未授权工作区 / 无写 scope）被明确拒绝；全局工作区只读拦截生效；多租户互不可见
- [ ] per-PAT 限流与审计日志生效（无正文、无原文）
- [ ] InputBox 语音转写（中英文、光标插入、停止/取消差量、权限引导、不支持静默隐藏）通过 L2 测试
- [ ] 单元测试覆盖达标（≥ 80%）、API 测试通过、E2E 测试通过、lint / tsc 全绿

## 11. 相关文档

- [关联 PRD] `docs/product/draft/20261209-control-plane-mcp-dictation.md`
- [关联 Issue] [Deliay/z-agent-gear#728](https://github.com/Deliay/z-agent-gear/issues/728)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718) Phase 3 / P2-8，参考调研 [#616](https://github.com/Deliay/z-agent-gear/issues/616)）
- [Contract] `contracts/pat.graphql`、`contracts/control-plane-mcp.md`（本提案 §3 为唯一输入口径）、`contracts/settings.graphql`
- 开发规范：`docs/engineering/AGENTS.md`、`common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`、`frontend-testing-architecture.md`
- 领域模型：`/10-身份与租户/00-上下文概览.md`、`/10-身份与租户/01-聚合与实体.md`、`/01-通用语言-术语表.md`、`/02-上下文地图.md`、`/90-密钥与工具/00-上下文概览.md`
- 既有机制参照：`contracts/mcp-proxy.graphql`（密钥形态先例）、`contracts/observability.md`（日志与脱敏口径）、`contracts/mcp-forward-redis.md` / `mcp-proxy-websocket.md`（既有 MCP 内部链路，方向相反：对内）
