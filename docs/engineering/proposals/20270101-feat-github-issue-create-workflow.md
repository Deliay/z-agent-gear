---
description: 站内浏览 GitHub Issue 直接创建工作流技术提案（Issue #948）：新增 createWorkflowFromIssue GraphQL mutation 与 WorkflowNode.prefilledInput 字段，复用既有工作流实例化与 GitHub Tracker 只读读取，Issue 标题派生默认实例名，创建后由前端跳转详情页并预填首个人类节点输入，无新集合与迁移
type: Permanent
---

# 站内浏览 Issue 支持直接创建工作流 - 技术提案

**功能名称**: 站内浏览 GitHub Issue 创建工作流
**关联 PRD**: [[../../product/draft/20270101-github-issue-create-workflow.md]]
**关联 Issue**: [Deliay/z-agent-gear#948](https://github.com/Deliay/z-agent-gear/issues/948)
**技术提案版本**: v1.0
**创建日期**: 2027-01-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270101-github-issue-create-workflow`
**领域模型影响**: 更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一分支、同一 PR 提交）

> **节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 核心机制 / 决策 / 非功能），不写实现步骤、任务拆解、测试矩阵、上线单与代码级文件改动；这些由下游「实现方案」节点负责。§3 为下游更新 `contracts/` 与 GraphQL 类型生成的唯一输入口径。

## 1. 概述

### 1.1 背景

站内 GitHub Tracker（Issue #892 / #515 方案）已支持在 `/github` 视图浏览已授权仓库的 Issue/PR 详情，并在 Issue 详情页通过 `createSessionFromIssue` 一键创建带独立 Worktree 与结构化 Issue 初始任务的会话。工作流侧已有统一实例化能力 `instantiateWorkflow`（`CONFIGURED` / `TEMPLATE` / `BLANK` 三来源、控制器/工作目录/Agent 配置校验、节点图快照、独立 Worktree、资源进程域、隔离模式解析与并发排队），以及 GitHub Issue 标签触发的自动实例化链路（`IssuesTriggerRunner` + `completeHumanNode(buildIssueNodeInput(...))`）与 Issue 标题派生实例名规则（Issue #947）。

当前缺口（按代码事实）：

| 层级 | 现状 | 缺口 |
|---|---|---|
| 契约 | `contracts/workflow.graphql` 仅有通用 `instantiateWorkflow(input: InstantiateWorkflowInput!)` 与 `WorkflowInstance` / `WorkflowNode`；`contracts/github.graphql` / `contracts/agent-session.graphql` 有 Issue 读取与 `createSessionFromIssue` | 无「从 Issue 创建工作流」入口；`WorkflowNode` 无首个人类节点预填输入字段 |
| `servers/agent-api` | `workflowInstanceService.instantiate` 统一处理三来源校验与落库；`githubTrackerService.repoIssueDetail` 提供带授权的 Issue 读取；`buildIssueNodeInput` 生成 Issue 触发首个人类节点输入；`buildTriggerInstanceName` 承载 Issue 标题命名口径 | 无读取 Issue → 生成预填上下文 → 实例化并原子写入首节点预填输入的编排；通用 `instantiateWorkflow` 不感知 GitHub Issue 读取与预填 |
| `apps/agent-web` | `GitHubIssueDetail` 操作栏仅有刷新、外链与「创建会话处理此 Issue」；`InstantiateWorkflowDialog` 依赖外部传入 `controllerId`，无 Issue 来源上下文与控制器选择 | 无「创建工作流」入口与面向 Issue 的实例化确认；首个人类节点输入区不读取服务端预填内容 |
| 领域模型 | 60-工作流记录三段式、节点状态机与 Issue 标签触发；A0-GitHub集成记录 Issue 联动与 Issue 一键建会话 | 未记录站内 Issue 手动创建工作流与首个人类节点 `prefilledInput` 语义 |

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 新增从 Issue 创建工作流契约 | `contracts/workflow.graphql` 新增 `createWorkflowFromIssue(input: CreateWorkflowFromIssueInput!): WorkflowInstance!` 与 `WorkflowNode.prefilledInput: String`；无新集合、无迁移、无新外部错误码枚举 |
| G2 | 授权与只读前置、零副作用失败 | 先校验工作区可写与 Issue 可读（走既有 Tracker 授权与错误归一），再执行既有实例化校验；任一校验失败不产生工作流实例、Worktree、资源域或触发记录残留 |
| G3 | 默认名称与 Issue 上下文自动化 | 服务端按 Issue #947 同名规则由 Issue 标题派生默认实例名（可被显式名称覆盖）；复用 `buildIssueNodeInput` 生成结构化 Issue 上下文并写入首个 HUMAN 节点的 `prefilledInput`（同一文档原子落库） |
| G4 | 首个人类节点人工确认语义 | 首节点保持既有 `READY` 待处理状态，不自动完成、不提前写入黑板产物、不影响下游提示词；用户完成时以提交输入写入「输入」产物，并清理 `prefilledInput`；清空输入提交时不残留旧预填产物 |
| G5 | 前端复用实例化体验并直达详情 | Issue 详情操作栏新增「创建工作流」；扩展 `InstantiateWorkflowDialog` 支持 Issue 来源默认值、可选控制器选择与名称/执行器/目录/执行模式/Worktree 配置；创建成功后刷新首页聚合并跳转 `/workflows/{id}`；首个人类节点输入框一次性水合 `prefilledInput` 且不覆盖本地草稿 |
| G6 | 既有链路零回归 | 既有 `createSessionFromIssue`、`instantiateWorkflow`、Issue 标签触发（幂等/回评/命名）、模板/自动化创建、工作流节点状态机与并发调度语义不变；不向 GitHub 写入 |

### 1.3 范围

**在范围**

- 契约增量：`contracts/workflow.graphql` 新增 `CreateWorkflowFromIssueInput`、`Mutation.createWorkflowFromIssue`、`WorkflowNode.prefilledInput`；前端 GraphQL 操作与生成类型随契约更新。
- `servers/agent-api`：
  - 新增「从 Issue 创建工作流」编排服务：工作区可写校验 → 入参归一（仓库/编号/名称默认派生）→ 经既有 GitHub Tracker 读取 Issue 详情（沿用授权、来源回退、缓存与错误归一）→ 构造结构化 Issue 预填上下文 → 调用既有 `workflowInstanceService.instantiate` 完成全部实例化校验与原子落库。
  - `WorkflowInstanceService.instantiate` 支持仅内部使用（不暴露 GraphQL `InstantiateWorkflowInput`）的首个人类节点预填输入参数，并在同一次文档创建中写入首个 HUMAN 节点 `prefilledInput`；`completeHumanNode` 完成节点时清理该预填字段。
  - 模型与读模型：`WorkflowInstance.nodes[].prefilledInput` 可选字段（默认 `null`，零迁移）；GraphQL `WorkflowNode.prefilledInput` 投影（仅在人类节点待处理态返回，否则 null）。
  - GraphQL schema / resolver 接线与错误映射（复用 `GitHubTrackerErrorCode` 与既有实例化错误消息）。
- `apps/agent-web`：
  - `GitHubIssueDetail` / `GitHubTrackerPanel` / `GitHubTrackerPage` 增加「创建工作流」入口、弹窗状态管理与创建成功跳转。
  - 复用并扩展 `InstantiateWorkflowDialog`：支持 Issue 来源上下文（默认名称、Issue 展示）、可选控制器选择（全局 `/github` 无控制器上下文时）与 Issue 模式提交 `CREATE_WORKFLOW_FROM_ISSUE`；保持既有调用方（工作流列表/侧边栏/命令面板/工作区入口）行为不变。
  - 首个人类节点输入区（`useHumanNodeActions` 与共享草稿 store）支持从 `node.prefilledInput` 一次性水合，且本地草稿优先、轮询不覆盖用户输入；提交完成/打回成功后清理。
  - 错误文案映射（复用 GitHub Tracker 错误解析与授权管理链接解析）与加载/禁用/空态/异常态。
- 领域模型文档同步（见头部「领域模型影响」）。

**不在范围**

- 向 GitHub 写回任何内容（评论、标签、Issue 状态、指派人）；不创建/修改 `IssueWorkflowTrigger`、`CloudHostIssuesLinkage` 或标签联动配置。
- 自动完成首个 HUMAN 节点或自动启动下游 AI 节点；不提供「创建即开跑」开关。
- 变更既有 `createSessionFromIssue` 与「创建会话处理此 Issue」链路；变更通用 `instantiateWorkflow` 的 GraphQL 入参/行为；变更 Issue 标签触发命名、幂等或回评。
- 在 Issue 详情页或工作流详情页新增持久化「来源 Issue」关联/反查面板、Issue 回评链接或工作流完成状态回写 Issue。
- 新增集合、索引、迁移、缓存键、SSE/WebSocket 事件、通知事件类型或 OpenAPI 端点；修改节点状态机、并发排队、隔离模式或资源进程域语义。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["apps/agent-web"]
        Detail["GitHubIssueDetail<br/>操作栏「创建工作流」"]
        Page["GitHubTrackerPage<br/>弹窗状态 / 成功跳转 / toast"]
        Panel["GitHubTrackerPanel<br/>透传 onCreateWorkflow 与禁用原因"]
        Dialog["InstantiateWorkflowDialog（扩展）<br/>Issue 默认值 · 可选控制器选择 · 三来源配置"]
        Human["HumanNodeActions / useHumanNodeActions<br/>本地草稿 ↔ prefilledInput 一次性水合"]
        Detail --> Page --> Dialog
        Panel --> Detail
        Dialog -->|CREATE_WORKFLOW_FROM_ISSUE| GQL
        Human -->|COMPLETE_HUMAN_NODE| GQL
    end

    subgraph API["servers/agent-api"]
        GQL["GraphQL schema / resolvers<br/>workflow.graphql"]
        Orch["WorkflowFromIssueService<br/>入参归一 · Issue 读取 · 预填构造 · 编排"]
        Tracker["GitHubTrackerService.repoIssueDetail<br/>授权解析 · 60s 缓存 · 错误归一"]
        Prompt["Issue 预填构造<br/>buildIssueNodeInput · 命名规则"]
        Inst["WorkflowInstanceService.instantiate<br/>图校验 · Worktree · 隔离模式 · 原子落库"]
        Engine["WorkflowEngine / completeHumanNode<br/>人工完成写入产物并清预填"]
        GQL --> Orch
        Orch --> Tracker
        Orch --> Prompt
        Orch --> Inst
        GQL --> Engine
    end

    subgraph Data["数据与外部"]
        Mongo[("MongoDB<br/>workflowinstances.nodes.prefilledInput<br/>（新可选字段，无新集合/迁移）")]
        Redis[("Redis<br/>既有 github:tracker:* 缓存<br/>（无新增键）")]
        GH["GitHub API / 本地只读 gh<br/>（仅读取 Issue 详情）"]
        Tracker <--> Redis
        Tracker --> GH
        Inst --> Mongo
        Engine --> Mongo
    end

    Dialog -.->|工作流实例| Page
    Page -->|跳转 /workflows/{id} + 刷新 HOME_OVERVIEW| Page
```

### 2.2 技术栈

| 层级 | 技术选型 | 本次使用说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/workflow.graphql`） | 追加 `CreateWorkflowFromIssueInput`、`createWorkflowFromIssue` 与 `WorkflowNode.prefilledInput`；错误通过 `GraphQLError.extensions.code` 与既有消息表达；前端经 GraphQL Codegen 生成类型 |
| 后端 | Node.js 24+、TypeScript strict、Express v5、GraphQL-Yoga、Mongoose | 新增编排服务落在 service 层；resolver 保持薄层；新增可选节点字段零迁移；不新增依赖 |
| Issue 读取 | 既有 `GitHubTrackerService.repoIssueDetail` | 复用 App 只读 token / 本地 `gh` 只读回退、来源隔离缓存（详情 60s）、授权先于缓存与 `GitHubTrackerErrorCode` 归一；不新增读取通道 |
| 工作流实例化 | 既有 `WorkflowInstanceService.instantiate` + `WorkflowEngine` | 复用三来源校验、节点图/Agent 配置校验、Worktree、隔离模式与资源进程域解析、并发排队与人类节点待审批通知；仅增加内部首 HUMAN 预填参数 |
| 前端 | React 19 + TypeScript strict、Apollo Client v4、React Router v7、Tailwind v4、既有 UI 组件与 Dialog/Select | 复用 `InstantiateWorkflowDialog`、`Dialog`、`Select`、`toast`、`extractGitHubTrackerError`；遵循 UI/UX 规范与前端测试基线 |
| 测试 | Vitest（后端单测/API 集成、前端 unit/browser） | 覆盖原则见 §9；不新增测试框架或依赖 |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph 前端模块
        A1[GitHubTrackerPage<br/>入口编排与跳转] --> A2[GitHubIssueDetail<br/>操作栏按钮]
        A1 --> A3[InstantiateWorkflowDialog 扩展<br/>Issue 模式默认值/控制器选择]
        A4[HumanNodeActions / draft store<br/>prefill 水合与草稿优先]
    end
    subgraph 平台服务模块
        B1[WorkflowFromIssueService<br/>从 Issue 创建工作流编排]
        B2[GitHubTrackerService<br/>Issue 只读读取与授权]
        B3[IssuePrefillBuilder<br/>命名规则 + buildIssueNodeInput + 截断]
        B4[WorkflowInstanceService<br/>实例化与节点状态流转]
    end
    A1 -->|CREATE_WORKFLOW_FROM_ISSUE| B1
    A3 -->|mutation| B1
    A4 -->|completeHumanNode / instance detail| B4
    B1 --> B2
    B1 --> B3
    B1 --> B4
    B2 -.->|既有 App / gh 只读通道| GH[GitHub / 本地 gh]
    B4 --> DB[(MongoDB workflowinstances)]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层 | 从 Issue 创建工作流的输入/返回与首人类节点预填字段 | 新增 mutation 与输入类型；`name == null`（省略或显式 `null`）由服务端基于 Issue 标题派生，显式字符串（含 `""`/纯空白）按 `normalizeWorkflowName` 校验拒绝；内部预填参数不进入 GraphQL `InstantiateWorkflowInput`；错误码复用 `GitHubTrackerErrorCode` |
| `WorkflowFromIssueService`（agent-api 逻辑模块） | 编排「写权限/入参校验 → 控制器与工作目录前置校验 → 读 Issue → 派生名称与预填 → 实例化」 | 先 `assertWorkspaceWritable` 与入参归一（显式 `name` 校验）；在调用 `repoIssueDetail` **之前**显式校验控制器可见且 `status==='online'`、云控制器对应 `CloudHost` 未删除且 `status==='RUNNING'`（不依赖 `acp:capability` 缓存）、`WorkingDirectory` 归属且 `isEnabled !== false`（`source=CONFIGURED` 预校验已配置工作流归属）；再调用 `githubTrackerService.repoIssueDetail`（带 `controllerId`/`workingDirectoryId` 上下文，支持 App 与本地 gh 只读回退）；Issue 读取失败早于实例化返回且零副作用；以 `creationOrigin='USER'` 调用 `workflowInstanceService.instantiate` |
| `IssuePrefillBuilder`（逻辑模块） | 生成默认实例名与首个人类节点预填文本 | 复用 Issue #947 命名规则（`trim`、64 字符截断、空白兜底 `repoFullName#issueNumber`）；复用 `buildIssueNodeInput` 格式（来源/标题/链接/提交人/正文）；正文按 UTF-8 字节（≤64,000 字节）经 `truncateUtf8HeadWithMarker` 截断并追加 `…（Issue 正文已截断）`；不拼入客户端入参 |
| `WorkflowInstanceService` | 实例化与人类节点流转 | `instantiate` 增加内部可选参数 `firstHumanPrefilledInput`，在已校验节点图中定位入度为 0 的首 HUMAN 节点并随同一次 `WorkflowInstance.create` 写入 `prefilledInput`；`completeHumanNode` 完成节点时清理预填字段；其余校验/Worktree/资源域/排队语义不变 |
| `GitHubTrackerService` | Issue 详情只读读取与授权 | 完全复用既有 `repoIssueDetail` 授权、缓存、App/gh 来源与错误归一；不写 GitHub、不新增命令或缓存键 |
| 前端 Issue 详情与页面 | 入口展示、弹窗状态、成功跳转 | 操作栏新增按钮与禁用原因（复用既有 `readOnly` / `createDisabledReason` 口径）；弹窗关闭/提交忙碌防重；成功后 `refetchQueries` 刷新首页聚合并 `navigate('/workflows/{id}')` |
| 前端实例化弹窗扩展 | Issue 模式配置与既有模式兼容 | 新增可选 Issue 上下文与可选控制器选择；默认名称/目录取自 Issue 与页面上下文；切换控制器刷新已配置工作流、工作目录与 Harness 能力；非 Issue 调用方行为不变 |
| 前端人类节点输入 | 预填水合与人工编辑 | `prefilledInput` 只作为未提交的输入初值；本地草稿优先且仅初始化一次，轮询/重取不覆盖用户编辑；提交成功后清草稿；节点非待处理态不展示 |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/workflow.graphql` 增量）

#### 3.1.1 输入与 Mutation

```graphql
# 输入：从当前站内浏览的 Issue 创建工作流
# - repoFullName + issueNumber 指定当前 Issue；服务端按当前用户与控制器/工作目录上下文重新读取 Issue 详情，
#   不接受客户端传入的 Issue 正文/标题/链接/提交人，避免伪造内容绕过读取授权。
# - 实例化相关字段与 InstantiateWorkflowInput 同构（三来源、控制器、工作目录、节点图、Worktree、隔离模式）。
# - name 语义严格区分「未提供」与「提供空串」：
#   * name == null（省略或显式 null）：由服务端在读取 Issue 详情后按 Issue #947 命名规则从 Issue 标题派生；
#   * name != null（显式字符串，含 "" 或纯空白）：不派生，必须经 normalizeWorkflowName 校验
#     （trim 后 1..64 字符），空白或超长一律抛 invalid workflow name 拒绝创建。
input CreateWorkflowFromIssueInput {
  repoFullName: String!
  issueNumber: Int!
  source: InstantiateSource!
  configuredWorkflowId: ID
  templateId: ID
  controllerId: ID!
  workingDirectoryId: ID!
  name: String
  nodes: [ConfiguredWorkflowNodeInput!]!
  createWorkflowWorktree: Boolean
  isolationMode: ResourceScopeIsolationMode
}

# 既有 type Mutation 中追加字段：
type Mutation {
  # 从 Issue 手动创建工作流（creationOrigin=USER）：
  # - 预校验失败（未登录/工作区只读/Issue 不可读/仓库未授权/授权不足/限流/控制器或工作目录/节点图或
  #   Harness 配置非法/名称非法）抛错且零副作用，不产生实例、Worktree 或资源进程域残留；
  # - 成功：返回新建 WorkflowInstance，首个人类节点 status=READY 且 prefilledInput 为结构化 Issue 上下文；
  #   不自动完成首节点、不写 Issue 标签触发记录、不向 GitHub 写入任何内容；
  # - 允许同一 Issue 重复调用创建多个独立实例（无唯一性约束）。
  createWorkflowFromIssue(input: CreateWorkflowFromIssueInput!): WorkflowInstance!
}
```

#### 3.1.2 `WorkflowNode` 字段增量

```graphql
type WorkflowNode {
  # ...既有字段...
  # 首个人类节点 Issue 上下文预填（Issue 上下文，非已完成产物）：
  # - 仅 createWorkflowFromIssue 创建的首个 HUMAN 节点会写入；其余场景/旧实例为 null；
  # - 只在该 HUMAN 节点处于待处理状态（READY/RUNNING/REWORK）时返回，节点完成后读取侧归一为 null；
  # - 不写入黑板、不进入下游提示词，仅作为人类节点完成输入框的默认内容；
  # - 用户完成节点时以提交的 input 生成「输入」产物并清理预填。
  prefilledInput: String
}
```

- 返回类型沿用既有 `WorkflowInstance`（含 `nodes`、`blackboard`、`status`、`unavailableReason` 等）；不新增 payload 包装类型，不改变既有字段与查询。
- 首个人类节点识别口径与既有模板校验/实例不变量一致：`dependsOn.length === 0` 且 `type === 'HUMAN'`（由 `validateTemplateGraph` 保证唯一且为 HUMAN）。
- 名称派生与校验口径复用 Issue #947 命名规则：`title = issueTitle.trim()`；为空时 `title = `${repoFullName}#${issueNumber}`.trim()`；`length > 64` 取前 64 个 UTF-16 码元，不追加省略号；输出保证 1..64 字符且非空。**仅当 `input.name == null`（省略或显式 `null`）时采用派生结果**；`input.name != null` 时按 `normalizeWorkflowName` 校验（trim、1..64），`""` / 纯空白 / 超长均报既有 `invalid workflow name` 语义且不派生。
- `workingDirectoryId` 仅提供必填主口径；不复刻 `instantiateWorkflow` 的 deprecated `workspaceId` 兼容别名（新契约不新增旧别名）。

#### 3.1.3 错误码与错误映射

不新增错误码枚举；`GitHubTrackerErrorCode` 与既有工作流错误文案直接复用：

| 场景 | 错误表达（`GraphQLError.extensions.code` / message） |
|---|---|
| 未登录 | 既有 `Not authenticated` |
| 当前工作区只读 / 全局工作区 developer | 既有 `assertWorkspaceWritable` 拒绝语义（`global workspace is read-only` 等，零副作用） |
| 输入参数非法（`repoFullName` 格式、`issueNumber` 非正整数、缺失控制器/工作目录） | `GITHUB_VALIDATION_ERROR`（`invalid input`）或既有 `BAD_USER_INPUT` 语义 |
| 仓库未授权 / 跨工作区 / Issue 不可见 | `GITHUB_REPO_NOT_AUTHORIZED`（不区分不存在与无权限，无 `GITHUB_REPO_NOT_FOUND`） |
| Issue 不存在 | `GITHUB_ISSUE_NOT_FOUND`（来自既有 Tracker 归一） |
| GitHub 授权范围不足 | `GITHUB_SCOPE_INSUFFICIENT`（可附 `extensions.managementUrl`） |
| GitHub 限流 | `GITHUB_RATE_LIMITED`（可附 `extensions.retryAfterSeconds`） |
| 未绑定 GitHub / 本地 gh 不可用 / 上游异常 | 既有 `GITHUB_NOT_BOUND` / `GITHUB_GH_UNAVAILABLE` / `GITHUB_UPSTREAM_ERROR` |
| 控制器不可用 / 离线 | 前置校验（不依赖 `acp:capability` 缓存）对控制器不存在/无权限、`status !== 'online'` 或云控制器对应 `CloudHost` 不存在/已删除/`status !== 'RUNNING'` 统一抛 `GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline')`（映射为 `extensions.code='CONTROLLER_UNAVAILABLE'`）；不满足不发起 Issue 读取与实例化 |
| 工作目录不存在、无权限、不属于控制器或已禁用（`isEnabled === false`） | 前置校验统一按既有实例化错误消息拒绝（`工作目录不存在、无权限或不属于该控制器`），不发起 Issue 读取与实例化；已禁用目录视为不可用，不降级不忽略 |
| 已配置工作流不存在或无权限（`source=CONFIGURED`） | 前置校验按既有 `instantiate` 同口径错误拒绝（`已配置工作流不存在或无权限`），不发起 Issue 读取 |
| 模板/节点图校验失败、Harness 不在能力内、非 Git 目录却要求 Worktree | 既有 `instantiateWorkflow` 同源校验错误消息与 `BAD_USER_INPUT` 语义 |
| `name == null` | 服务端在 Issue 详情读取成功后按 Issue #947 规则派生，不报错 |
| 显式名称（`name != null`）为空串、纯空白或超过 64 字符 | `invalid workflow name`（与改名入口同口径，不回落派生） |

- Tracker 错误统一经既有 `toGitHubTrackerGraphQLError` 映射为 `GraphQLError`（携带 `extensions.code` 及可选 `managementUrl` / `retryAfterSeconds`），不泄露上游响应体、请求头、token 或本地路径。
- 不新增 OpenAPI/HTTP 端点、不新增 Redis 频道/SSE 事件/通知事件类型；既有 `workflow.human.pending` 待审批通知在实例化成功后按既有 best-effort 行为自然触发，不新增字段或规则。

### 3.2 鉴权、多租户与可见性边界

- **认证**：mutation 要求已登录用户（`requireUser`），未登录拒绝。
- **写权限**：先调用 `assertWorkspaceWritable(getWorkspaceContext())`，只读工作区（全局工作区 + developer 角色）以既有文案拒绝且在任何 GitHub 读取、Worktree/资源域/数据库写入之前零副作用返回；`workflowInstanceService.instantiate` 内部仍保留同一道防线。
- **控制器与工作目录可用性前置（独立于能力缓存）**：`WorkflowFromIssueService` 在调用 Tracker 读取前显式校验：
  - 控制器：按 `actorFilter(userId)` 查询当前用户可见控制器；`status === 'online'`；若 `controller.type === 'cloud'`，查询当前控制器对应 `CloudHost`（`controllerId` + `actorFilter` + `deletedAt: null`）并要求 `status === 'RUNNING'`；不满足统一按 `GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline')` 拒绝。**不得仅依赖 `getAvailableServerTypes` / Redis `acp:capability:{controllerId}` 缓存**（命中缓存时不会检查控制器在线态与云容器运行态）；
  - 工作目录：查询当前用户可见 `WorkingDirectory` 并校验 `controllerId` 一致且 `isEnabled !== false`；已禁用目录按不可用拒绝（沿用既有工作目录校验错误口径），不进入 GitHub 读取与 `instantiate`；
  - 来源预校验：`source === 'CONFIGURED'` 时按既有 `instantiate` 同一口径校验 `configuredWorkflowId` 存在且归属当前 actor（`已配置工作流不存在或无权限` 拒绝）；不新增控制器匹配约束（维持既有 `instantiate` 校验边界）。
  前置校验失败同样零副作用且不发出无效 GitHub 请求；`instantiate` 内部仍保留原有归属/在线/能力/图校验作为第二道防线。
- **Issue 读取授权**：由 `githubTrackerService.repoIssueDetail(userId, { repoFullName, number, controllerId, workingDirectoryId })` 统一裁决：
  - App 通道：当前工作区 ∪ 本租户全局工作区可见 `GitHubAccount` + `GitHubInstallation.repos` 大小写不敏感匹配 + `permissions.read`，只读 token 档案；
  - 本地 `gh` 只读回退：仅当仓库未被 App 授权且上下文工作目录归属当前用户可见控制器、工作目录 origin（`github.com`）或 `CloudHostGithubBinding` 归一仓库与请求 `repoFullName` 一致时启用；
  - 授权先于缓存读取；App 键 `github:tracker:app:{tenantId}:{workspaceId}:...` 与 gh 键 `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:...` 保持隔离，不新增/不共享；
  - 未授权/不存在/跨工作区统一拒绝，不泄露存在性；详情 60s 缓存与错误归一沿用既有口径。
- **实例归属与隔离**：实例化使用当前请求的 `userId` / `WorkspaceContext`（`tenantId`、`resourceWorkspaceId`）；控制器与工作目录可见性沿用 `actorFilter` 与既有 `WorkingDirectory` 查询；实例 `creationOrigin='USER'`（用户手动触发），沿用 `USER + CONFIGURED` 的 `preferredIsolationMode` 与控制器 `resourceScopeCapabilities` 解析、`OWNED` 根资源进程域、创建者 Worktree 提交身份解析与既有并发排队；不赋予 `ISSUE_TRIGGER` / `AUTOMATION` 语义。
- **跨上下文边界**：GitHub 上下文只负责 Issue 只读读取与授权归一；工作流上下文负责任务图校验、实例落库与状态机；不新增反向依赖写回 GitHub。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

**不新增集合、索引或迁移脚本。** 仅 `workflowinstances` 的节点子文档增加一个可选字段：

#### 集合：`workflowinstances`（`WorkflowInstance.nodes[]`）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `nodes[].prefilledInput` | String | 可空，默认 `null` | 首个 HUMAN 节点的 Issue 上下文预填文本（纯文本，非黑板产物）。仅 `createWorkflowFromIssue` 成功创建时写入首个 HUMAN 节点；旧文档/其他创建入口缺失按 `null` 读取（无需回填/迁移）。节点完成（`completeHumanNode` 的 `complete` / `completeRework`）后清理；读取侧仅对 HUMAN 且状态为 `READY`/`RUNNING`/`REWORK` 的节点返回该字段，其余归一为 `null` |

- 原子性：`prefilledInput` 由 `workflowInstanceService.instantiate` 内部可选参数在**同一次** `WorkflowInstance.create` 中写入目标节点；Issue 读取失败或校验失败不会进入创建路径，因此不存在「先建实例后补写预填」的半成品状态。
- 体积约束：预填文本为结构化 Issue 上下文，正文按 **UTF-8 字节**计量上限 64,000 字节（`Buffer.byteLength(text, 'utf8')`），超限使用既有 `truncateUtf8HeadWithMarker` 在 UTF-8 码点边界头部截断并追加固定标注 `…（Issue 正文已截断）`；标题沿用 Issue 侧既有 ≤256 字符约束；整体预填文本有界，避免无限制放大实例文档。
- 列表投影（与既有重型字段排除口径对齐）：
  - `workflowInstances` 分页列表的重型字段排除投影 `DEFAULT_EXCLUSIONS` 新增 `'nodes.prefilledInput': 0`，仅当客户端显式选择该字段时才取消排除（`nodes.prefilledInput` 大数据默认不读不传）；
  - `homeOverview.workflowInstances` 仍为非分页轻量数组（不适用游标分页），但其读取 `workflowInstanceService.list` 的 DB 查询投影同样排除 `nodes.prefilledInput`（在当前 `list` 读取路径按 `nodes.prefilledInput` 投影排除实现，避免 15s 首页轮询从 MongoDB 完整读出 64KB 级预填文本；GraphQL 未选择时也不下发）；
  - `workflowInstance(id)` 详情查询按 GraphQL 选择集读取，仅当显式选择 `nodes.prefilledInput` 时返回；`workflowInstances` 列表查询显式选择该字段时同样可返回（排除投影按选择集取消），列表默认不选则不传输。
- 数据清理：节点完成时清空 `prefilledInput`（与写入产物同一次流转处理，失败由实例锁/状态机保证不产生新不一致）；删除实例沿用软删；历史数据无需处理。
- 不写入的既有模型：`IssueWorkflowTrigger`、`CloudHostIssuesLinkage`、`WorkflowTemplate`、`ConfiguredWorkflow`、`WorkflowConcurrencyState`、`ResourceScope` 均无字段变更；`WorkflowInstance` 其他字段（`name`、`nodes` 快照、`blackboard`、`blackboardTrash`、`additionalPrompts` 等）结构与语义不变。

### 4.2 缓存设计

| 缓存层 | 键 / 策略 | 本次口径 |
|---|---|---|
| Redis GitHub Tracker | 既有 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:issue:{number}` 与 `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:issue:{number}`，60s | 完全复用，不新增键、不改变 TTL/隔离规则；授权先于缓存；不因创建工作流绕过缓存或写新缓存 |
| Redis 其他 | 无新增 | 不新增频道、结果键或锁；实例创建/流转沿用既有缓存失效（如 `workflow:instance:*` 既有行为） |
| Apollo Client | 既有 `HOME_OVERVIEW`、`GET_WORKFLOW_INSTANCE`、列表查询缓存 | 创建成功后按既有 `refetchQueries: [{ query: HOME_OVERVIEW }]` 刷新侧边栏/首页，并随跳转加载实例详情；不新增缓存字段或手写持久化状态（首节点本地草稿沿用既有 `workflow-node-draft:{instanceId}:{nodeId}` 键） |
| 进程内 | 无新增 | 不引入新内存队列/定时器状态 |

## 5. 技术设计

### 5.1 核心流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web（GitHubTrackerPage / 弹窗）
    participant GQL as agent-api GraphQL
    participant SVC as WorkflowFromIssueService
    participant TR as GitHubTrackerService
    participant WF as WorkflowInstanceService
    participant DB as MongoDB

    U->>FE: Issue 详情点击「创建工作流」
    FE->>FE: 打开实例化确认弹窗（Issue 默认名称/上下文，可选控制器）
    U->>FE: 配置来源/控制器/目录/执行器/模式并确认
    FE->>GQL: createWorkflowFromIssue(input)
    GQL->>SVC: createWorkflowFromIssue(userId, input)
    SVC->>SVC: assertWorkspaceWritable + 入参归一 + 名称派生
    SVC->>TR: repoIssueDetail(repoFullName, issueNumber, controllerId, workingDirectoryId)
    TR-->>SVC: RepoIssueDetail（授权通过；App 或本地 gh 只读）
    SVC->>SVC: 构造预填文本（buildIssueNodeInput + 截断）
    SVC->>WF: instantiate(..., creationOrigin='USER', firstHumanPrefilledInput)
    WF->>WF: 既有校验（控制器/目录/图/AgentConfig/Worktree/隔离模式/资源域）
    WF->>DB: WorkflowInstance.create（首 HUMAN 节点 READY + prefilledInput）
    DB-->>WF: 实例文档
    WF-->>SVC: WorkflowInstance
    SVC-->>GQL: WorkflowInstance（含 prefilledInput）
    GQL-->>FE: 成功
    FE->>FE: toast 成功 + 刷新 HOME_OVERVIEW + 跳转 /workflows/{id}
    U->>FE: 详情页首个人类节点查看/编辑预填内容并点击完成
    FE->>GQL: completeHumanNode(instanceId, nodeId, input)
    GQL->>WF: 既有流转（输入写入黑板产物 + 清理 prefilledInput）
```

### 5.2 名称与 Issue 上下文预填规则

#### 5.2.1 默认实例名称

- 默认名称与 Issue #947 标签触发口径保持同一规则（唯一事实源复用既有 Issue 命名规则模块，不另起第二套规则）：
  1. `title = issueTitle.trim()`；
  2. 若 `title` 为空，回退 `title = `${repoFullName}#${issueNumber}`.trim()`；
  3. 若 `title.length > 64`，取 `title.slice(0, 64)`，不追加省略号；
  4. 输出 1..64 字符作为默认实例名。
- 服务端为最终权威：**`CreateWorkflowFromIssueInput.name == null`（省略或显式 `null`）时采用上述派生结果（派生发生在 Issue 详情读取成功之后）**；**`name != null` 时（显式传入字符串，含 `""` 或纯空白）不派生，按 `normalizeWorkflowName` 校验（trim 后 1..64，否则 `invalid workflow name` 拒绝创建）**。
- 前端弹窗默认把按同口径处理后的 Issue 标题填入名称输入框，用户可编辑；前端校验与既有 `validateWorkflowName` 同口径，服务端再次校验。Issue 模式下切换工作流来源或选定已配置工作流/模板不覆盖该默认名称（详见 §5.3.2）。

#### 5.2.2 Issue 预填上下文

- 复用 `buildIssueNodeInput` 格式（与 Issue 标签触发首人类节点输入一致，来源为服务端读取到的 Issue 详情）：

```text
来源：GitHub Issue {repoFullName}#{issueNumber}
标题：{issueTitle}
链接：{issueUrl}
提交人：{issueAuthor ?? 未知}

{issueBody}
```

- **不信任客户端传入内容**：Issue 的标题、正文、链接、提交人、仓库与编号均由服务端读取 `repoIssueDetail` 详情获得；客户端的 `repoFullName` / `issueNumber` 只作为查询键并经受 `validateRepoFullName` / `validatePositiveNumber` 校验。
- **空值与长度边界**：正文为空/纯空白时仍输出来源、标题、链接与提交人，正文位置为空（或保持空串）；标题沿用 Issue 侧既有 ≤256 字符约束（不二次截断）；**正文统一按 UTF-8 字节计量，上限 64,000 字节（`Buffer.byteLength(text, 'utf8')`），超限使用既有 `truncateUtf8HeadWithMarker` 在 UTF-8 码点边界头部截断并追加固定标注 `…（Issue 正文已截断）`**（不按 UTF-16 字符数/码元混算）；整体预填文本为固定页眉 + ≤64,000 UTF-8 字节正文，保证有界且不阻断创建。
- **不使用客户端模板/指令解析**：Issue 正文按纯文本处理，不解析为平台指令、模板片段或 Markdown 执行内容；前端在人类节点输入框（textarea）与 Markdown 展示区沿用既有安全渲染。
- **不提前成为产物**：预填只写 `nodes[].prefilledInput`，不写 `blackboard`；首 HUMAN 节点保持 `READY`，下游节点维持 `INITIALIZING`；实例创建后既有人类节点待审批通知按既有行为触发。

#### 5.2.3 预填输入的读取与消费生命周期

```mermaid
stateDiagram-v2
    [*] --> PREFILLED: createWorkflowFromIssue 原子写入首 HUMAN 节点
    PREFILLED --> PREFILLED: 节点 READY/RUNNING，前端展示 prefilledInput（无本地草稿且无已水合/已清空标记时）
    PREFILLED --> COLLECTED: completeHumanNode(input) 成功写入「输入」产物
    PREFILLED --> CLEARED_EMPTY: completeHumanNode(空 input) 成功，无产物且清理预填
    COLLECTED --> [*]: prefilledInput=null（节点 DONE）
    CLEARED_EMPTY --> [*]: prefilledInput=null（节点 DONE）
```

- GraphQL 读取归一：`mapInstanceNode` 仅当节点 `type === 'HUMAN'` 且 `status ∈ {READY, RUNNING, REWORK}` 时投影 `prefilledInput`（缺失归一 `null`），其他情况一律 `null`，防止旧值或已流转节点泄漏到完成输入框。
- 完成语义：`completeHumanNode` 的 `complete` / `completeRework` 在写入提交的 `artifacts`（`title='输入'`，仅当 input 非空）同时清空该节点 `prefilledInput`。用户清空输入后提交不会生成旧产物，也不会让旧 Issue 上下文进入下游提示词；黑板产物区在节点完成前不出现该节点产物。
- 前端水合：`useHumanNodeActions` 以 `node.prefilledInput` 作为初始输入内容，但满足：
  - 本地已保存草稿（`workflow-node-draft:{instanceId}:{nodeId}`）优先，不被预填覆盖；
  - 仅在该节点首次进入可操作视图且无本地草稿时水合一次；后续实例详情轮询/重新拉取不重置用户正在编辑的文本；
  - **已水合/主动清空状态持久化**：除既有草稿键外，使用持久化本地标记（如 `workflow-node-prefill-seen:{instanceId}:{nodeId}`，由 draft store 统一管理）记录「已水合或用户已主动清空」；既有 `setDraft('')` 会移除草稿 localStorage 键，仅靠内存标记无法承受刷新，因此标记需落 localStorage：存在标记且无草稿时不再用 `prefilledInput` 回填（用户主动清空后未提交即刷新仍保持为空）；标记仅在首次看到该节点预填时不存在，用户完成/打回成功或 `prefilledInput` 变为 `null` 后与草稿键一并清理；
  - 用户完成/打回成功后清除本地草稿与标记；节点完成或 `prefilledInput` 变为 `null` 后输入框随既有逻辑收敛；
  - 列表与详情抽屉共用同一 draft store，挂载在多处时保持同步，行为与既有人类节点输入一致。
- 失败回滚：预填与实例创建同一文档原子落库；不存在「实例已创建但预填缺失」的部分失败路径。

#### 5.2.4 编排顺序与失败语义

1. **认证与写权限**：未登录 → 拒绝；`assertWorkspaceWritable` 失败 → 零副作用拒绝（在任何外部请求与数据库写入前）。
2. **入参归一与显式名称校验**：校验 `repoFullName`、`issueNumber`、`controllerId`、`workingDirectoryId` 非空并规范格式；解析 `source` 与对应必填 `configuredWorkflowId` / `templateId`（与 `instantiateWorkflow` 同口径）；**若 `name != null`，按 `normalizeWorkflowName` 校验（`""`/纯空白/超 64 字符直接报 `invalid workflow name` 拒绝）；`name == null` 在此阶段不派生名称**。此阶段失败不发 GitHub 请求、不写库。
3. **控制器/工作目录/来源前置校验（先于 Issue 读取）**：
   - 控制器：按 `actorFilter(userId)` 查询控制器并校验 `status === 'online'`；若 `controller.type === 'cloud'`，查询 `CloudHost`（`controllerId` + `actorFilter(userId)` + `deletedAt: null`）并校验 `status === 'RUNNING'`；不满足抛 `GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline')`（**不依赖 `getAvailableServerTypes` / Redis `acp:capability:{controllerId}` 缓存**，命中缓存不会检查控制器在线态与云容器运行态）；
   - 工作目录：查询当前用户可见 `WorkingDirectory`，校验归属所选 `controllerId` 且 `isEnabled !== false`；已禁用目录按不可用拒绝，沿用既有工作目录校验错误消息；
   - `source === 'CONFIGURED'`：预校验 `configuredWorkflowId` 存在且归属当前 actor（与既有 `instantiate` 同口径），不存在/无权限报 `已配置工作流不存在或无权限`；不新增控制器匹配约束。
   此阶段失败零副作用、不发 GitHub 请求、不写库。
4. **Issue 只读读取**：调用 `githubTrackerService.repoIssueDetail`（带所选 `controllerId` + `workingDirectoryId` 上下文；沿用 App 优先/本地 gh 只读回退、缓存 TTL 与错误归一）。读取失败：
   - 未授权/不可读/不存在/授权不足/限流等按 §3.1.3 映射返回；
   - 不进入实例化，零副作用（无实例、Worktree、资源域、触发记录）。
5. **默认名称派生与预填构造**：
   - 名称：`name == null` 时使用 Issue 详情标题按 §5.2.1 规则派生；`name != null` 时沿用步骤 2 校验通过的显式名称；
   - 预填：由 Issue 详情构造结构化上下文并按 §5.2.2 做有界截断（正文 ≤64,000 UTF-8 字节）。
6. **实例化**：调用既有 `workflowInstanceService.instantiate`，传入三来源参数、确定后的 `name`、`creationOrigin: 'USER'`、`callerSessionId: null`（或省略）、既有 `isolationMode` 留空由既有偏好/环境解析、`firstHumanPrefilledInput` 内部参数。`instantiate` 内部完成既有全部校验作为第二道防线：
   - 控制器/工作目录归属与可见性；已配置工作流/模板归属；
   - `validateTemplateGraph` 节点图校验（含首节点唯一且 HUMAN）；
   - `validateAgentConfigs` 与控制器可用 Harness 列表校验；
   - Worktree/默认分支探测与创建（失败回滚）；
   - 隔离模式解析与 `ResourceScope` 根创建（失败回滚）；
   - 节点 ID 映射与全量快照、首 HUMAN 节点 `READY`、`prefilledInput` 写入、实例落库。
   任一失败沿用既有错误语义并保持零残留（既有 Worktree/资源域回滚逻辑复用）。
7. **成功返回**：返回落库后的 `WorkflowInstance`（经既有 `mapInstance` 投影，含节点 `prefilledInput`）；既有首 HUMAN 节点待审批通知（best-effort）照常触发。

### 5.3 前端设计

#### 5.3.1 Issue 详情入口与页面编排

- `GitHubIssueDetail` 操作栏新增「创建工作流」按钮（与「创建会话处理此 Issue」并列）：接受 `onCreateWorkflow?`、`creatingWorkflow?` 等可选属性；禁用条件与原因沿用既有 `readOnly` / `createDisabledReason` 口径（文案区分创建会话/创建工作流的只读提示），并与创建会话的忙碌状态互不阻塞；所有交互文案简体中文、最小字号/图标遵循 UI/UX 规范。
- `GitHubTrackerPanel` 透传 `onCreateWorkflow`、`creatingWorkflow` 与只读/禁用原因；不引入独立轮询或新数据请求。
- `GitHubTrackerPage` 管理创建弹窗状态（与 `createDetail` 同级，可复用同一 Issue 详情状态机）；弹窗关闭清空；创建成功后：
  - toast 成功提示；
  - 刷新 `HOME_OVERVIEW`（使侧边栏/首页聚合工作流列表立即出现新实例）；
  - 导航至 `/workflows/{instanceId}`；
  - 错误响应留在弹窗内展示，不导航、不关闭弹窗以保留用户填写内容。

#### 5.3.2 实例化确认弹窗扩展（复用既有组件）

- 以既有 `InstantiateWorkflowDialog` 为基础扩展，而非复制第二套弹窗，保持非 Issue 调用方（工作流列表/侧边栏/命令面板/工作区入口）行为完全不变：
  - 新增可选 Issue 上下文（仓库/编号/标题/是否只读来源提示），当处于 Issue 模式时：
    - 名称输入框默认取 Issue 标题按 §5.2.1 派生结果，空/超长处理与后端一致，可修改；
    - **Issue 模式下名称默认值绑定 Issue 标题，不参与既有 `autoFilledNameRef` 的来源名称自动填充逻辑**：切换工作流来源（例如从已配置切到模板/空白）或选定已配置工作流/模板时，不得清空或覆盖该默认名称；仅在用户主动修改名称输入框后才以用户输入值为准（用户手动清空后提交按显式空串被服务端拒绝，不回落派生）；
    - 提交调用 `CREATE_WORKFLOW_FROM_ISSUE` 而非 `INSTANTIATE_WORKFLOW`，`workingDirectoryId` 使用必填主字段；Issue 模式默认名称未由用户修改时，若需显式提交可用派生值或省略 `name`（服务端均得到同一结果）；
    - 顶部说明当前来源 Issue，便于确认；
  - 控制器选择：既有组件依赖外部传入 `controllerId`；扩展为在 Issue 模式下允许从可见且在线（云容器运行中）控制器中选择，默认优先页面上下文 `controllerId`（若可见且可选），否则由用户选择（无可用控制器时展示原因并禁用提交）。切换控制器时重新校验并刷新已配置工作流列表、工作目录、Harness 能力与执行模式解析；旧的不兼容选择不作为可提交值；
  - 工作目录默认：优先页面上下文 `workingDirectoryId`（必须属于所选控制器且已启用），否则选该控制器下首个已启用可见目录；仅展示已启用可用目录；无可用目录时禁用提交并提示；
  - 数据加载：复用既有 `useHomeOverview`、`GET_VISIBLE_WORKING_DIRECTORIES`（或所选控制器的可见目录查询）、`DETECT_GIT_REPO`、`GET_ACP_CAPABILITIES`；复用既有 `WorkflowGraphEditor`、`BatchAgentConfigToolbar`、`validateConfiguredNodes`、`validateWorkflowName`、执行模式解析与降级提示；
  - 弹窗提交期间禁用重复提交（提交中状态）；失败时保留所有已选/已填内容并内联展示错误；错误消息通过 `extractGitHubTrackerError` / `githubTrackerErrorMessage`（授权管理链接 `resolveGitHubManagementUrl`）映射，不泄露原始上游错误。
- 刷新来源列表失败处理沿用既有"失败保留旧列表并提示"口径；来源/控制器切换时草稿重建规则沿用既有 `draftKey` 机制，不覆盖用户已修改的节点配置（除非来源/控制器变化导致重建）。

#### 5.3.3 人类节点输入区预填水合

- `useHumanNodeActions` 扩展以接收节点 `prefilledInput`（由 `WorkflowInstance` 详情映射传入）：
  - 草稿优先级：已有本地草稿（用户在编辑/刷新后保留）> `prefilledInput` > 空字符串；但存在持久化「已水合/已主动清空」标记且无草稿时，视为用户已主动清空，不重新回填预填；
  - 水合时机：仅在组件看到节点可操作、本地草稿不存在且无已水合标记时把 `prefilledInput` 写入共享 draft store 并写入持久化标记；后续 5s 轮询/详情重取不覆盖用户编辑（遵循「轮询刷新 + 条件渲染 = 输入必丢」规范）。标记存 localStorage（与既有 `workflow-node-draft:{instanceId}:{nodeId}` 同生命周期），解决既有 `setDraft('')` 删除草稿键后刷新会误重新回填的问题；
  - 完成提交：沿用既有 `completeHumanNode(input: input.trim() || null)`；成功后清草稿与已水合/已清空标记；
  - 节点是否展示输入区仍按既有规则（HUMAN 且 `READY`/`RUNNING`/`REWORK`）；`prefilledInput` 在完成后读取为 `null`，同步清理标记，无额外清空 UI 逻辑。
- `WorkflowNodeTree`、`NodeDetailDrawer`、`WorkflowGraphView` 等既有挂载点经共享 draft store 自动保持一致，不新增第二套草稿存储。

### 5.4 错误与降级（前端映射）

| 错误来源/码 | 界面行为 |
|---|---|
| 只读工作区 / 无写权限 | 入口禁用并展示原因；弹窗提交被拒绝时展示可读错误 |
| `GITHUB_REPO_NOT_AUTHORIZED` / `GITHUB_ISSUE_NOT_FOUND` | 提示仓库未授权或 Issue 不存在/不可访问，不暴露存在性 |
| `GITHUB_SCOPE_INSUFFICIENT` | 展示授权不足原因；存在 `managementUrl` 时提供「前往更新 GitHub 授权」链接 |
| `GITHUB_RATE_LIMITED` | 提示限流并可展示等待秒数提示；保留弹窗配置 |
| `GITHUB_GH_UNAVAILABLE` / `GITHUB_NOT_BOUND` | 提示本地 gh 不可用或 GitHub 未绑定及可操作指引 |
| `CONTROLLER_UNAVAILABLE` / 工作目录或 Harness 校验错误 | 内联展示原因，保留配置，允许切换控制器/目录或修改节点配置后重试 |
| 名称/图/执行器校验错误 | 内联展示服务端可读文案，停留在弹窗当前步骤 |

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 可选方案 | 最终选择与理由 |
|---|---|---|---|
| D1 | 入口契约形态 | A. 复用 `instantiateWorkflow` 增加可选 Issue 字段；B. 新增 `createWorkflowFromIssue` mutation 并复用内部实例化服务 | **选 B**：GitHub Issue 读取授权、错误归一与「先读后建、零副作用」是 Issue 上下文专有职责，独立 mutation 避免污染通用/ MCP 使用的 `InstantiateWorkflowInput`；内部复用 `workflowInstanceService.instantiate` 不复制校验逻辑 |
| D2 | 首 HUMAN 预填承载方式 | A. 直接把 Issue 上下文写入黑板产物并记为完成；B. 自动完成首 HUMAN 节点；C. 节点可选字段 `prefilledInput`，由用户确认后转为产物 | **选 C**：保留 HUMAN 人工检查点语义（不自动推进下游）；不伪造已完成产物，避免用户清空输入后旧产物残留进下游提示词；单文档原子写入零迁移；字段仅首 HUMAN 节点使用且可读侧归一 |
| D3 | 预填文本格式 | A. 复用 Issue 标签触发 `buildIssueNodeInput`；B. 新写带评论的长上下文；C. 仅标题+链接 | **选 A**：与标签触发首人类节点输入格式一致（来源/标题/链接/提交人/正文），有界且复用既有截断规则，不引入评论大文本；长上下文仍可由用户在节点输入中补充 |
| D4 | 默认名称规则 | A. 复用 Issue #947 命名规则（标题 trim/64 截断/空白兜底 `repo#number`）；B. `repo#number 标题`；C. 仅 `Issue #number` | **选 A**：与最新工作流命名口径一致，名称聚焦 Issue 主题；`name == null` 时由服务端派生并在前端同口径预填，`name != null` 时显式名称须通过 `normalizeWorkflowName` 校验后覆盖（空串/纯空白不派生） |
| D5 | 创建来源与幂等语义 | A. `creationOrigin='USER'`，无幂等键；B. 复用 `ISSUE_TRIGGER` + `IssueWorkflowTrigger`；C. 新增来源枚举 | **选 A**：这是用户手动操作，不是外部事件触发；不写联动触发记录/不自动回评、允许同 Issue 多次创建；沿用 `USER` 的隔离模式偏好、资源域根所有者与并发排队语义，不新增枚举与索引 |
| D6 | 前端弹窗实现 | A. 复制新弹窗；B. 扩展现有 `InstantiateWorkflowDialog` | **选 B**：三来源、节点图、执行器配置与校验、执行模式、Worktree 等能力已在既有弹窗维护，扩展可避免规则分叉；非 Issue 调用方保持默认行为零回归 |
| D7 | Issue 上下文读取来源 | A. 客户端传详情；B. 服务端重新读取 Tracker 详情 | **选 B**：不信任客户端正文，统一复用 Tracker 授权、来源隔离缓存与错误归一，避免越权读取伪造与内容不一致；不改缓存键/TTL |
| D8 | 完成时预填清理 | A. 仅读取侧隐藏；B. 完成流转时落库清理 + 读取侧归一 | **选 B**：双保险；读取侧归一保证旧数据/异常状态不展示，落库清理避免数据长期膨胀，且用户在完成时清空输入不会保留旧产物 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `GitHubTrackerService.repoIssueDetail` 与 `GitHubTrackerErrorCode` / `toGitHubTrackerGraphQLError` | 复用授权、缓存、来源回退与错误映射，不改读取通道与命令族 |
| 依赖 | 既有 `workflowInstanceService.instantiate` 校验、Worktree、资源进程域、隔离模式、并发排队与待审批通知 | 仅增加内部可选预填参数；`creationOrigin='USER'` 既有语义不变 |
| 依赖 | 既有 Issue 命名规则模块（Issue #947）与 `buildIssueNodeInput`（Issue 标签触发） | 复用同一事实源，避免手动/标签两条命名与上下文格式分叉 |
| 依赖 | 既有前端 GraphQL Codegen 契约流程与首页 `HOME_OVERVIEW` 聚合缓存 | 契约更新后生成类型；成功创建刷新首页聚合并跳转 |
| 约束 | 首 HUMAN 节点必须人工确认 | 不自动调用 `completeHumanNode`；预填不写黑板、不提前启动下游 |
| 约束 | 不向 GitHub 写入 | 仅调用只读 Tracker；无评论/标签/状态变更，不产生 `IssueWorkflowTrigger` 记录 |
| 约束 | 只读工作区与多租户边界不可放宽 | `assertWorkspaceWritable` 与 Tracker 授权均前置；不新增跨工作区可见性 |
| 约束 | 生产者 `autoIndex=false` 与零迁移 | 仅新增可选字段，无索引、无迁移脚本、无新集合 |
| 约束 | 文档与日志规范 | 遵循 `common-rules.md`（结构化日志、Domain Model Sync）、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`；日志不打印 Issue 正文/凭据/上游响应体 |

## 7. 非功能需求

### 7.1 性能

- 单次创建新增一次 Issue 详情读取（命中 Tracker 60s 缓存时无外部请求）与既有实例化流程；无新增后台任务、定时扫描或队列。
- 预填文本大小有界（正文 ≤64,000 UTF-8 字节，`truncateUtf8HeadWithMarker` 截断标注），单文档写入与详情返回开销可控；`workflowInstances` 分页列表 `DEFAULT_EXCLUSIONS` 新增 `'nodes.prefilledInput': 0`，`homeOverview.workflowInstances` 的 DB 读取投影同样排除 `nodes.prefilledInput`（15s 轮询不读取 64KB 级大文本；GraphQL 未选择不传输），仅详情/显式选择时读取，避免列表放大。
- 创建成功后的首页刷新与跳转复用既有查询与路由，不新增额外轮询；`HOME_OVERVIEW` 仍为 15s 唯一轮询源。

### 7.2 安全

- **授权前置**：未登录、只读工作区在读取 GitHub/写库前拒绝；Issue 读取完全由 Tracker 授权裁决（App 授权快照或匹配工作目录/控制器的本地 gh 只读回退），未授权/跨工作区统一拒绝且不泄露存在性。
- **不可信输入处理**：Issue 标题/正文/作者仅作为纯文本预填内容与实例名称（经命名截断/slug 化）使用，不参与模板求值、指令解析、路径拼接或代码执行；前端渲染沿用既有安全 Markdown/纯文本组件，不引入 `dangerouslySetInnerHTML`。
- **防越权与防伪造**：不接受客户端提供的 Issue 正文/标题/链接/提交人；不接受客户端覆盖 `creationOrigin`、`callerSessionId` 或内部预填参数（不暴露于 GraphQL 输入）。
- **凭据与错误脱敏**：GitHub token、本地 gh 输出、上游响应体与请求头永不进入日志、错误文案或前端；沿用 `GitHubTrackerError` 安全文案与 `managementUrl` 白名单。
- **无 GitHub 写副作用**：不调用任何 GitHub 写 API/命令，不修改 Issue/PR，不创建标签或回评。

### 7.3 可观测性

- 遵循 `contracts/observability.md` 与 `common-rules.md`：使用 pino 结构化单行日志，变量进字段、`msg` 为固定短语；错误对象进 `err` 字段；禁止 `console.*`。
- 新增创建流程单次结果日志（`info`，一次操作至多一条），字段含 `event`、`userId`、`tenantId`/`workspaceId`、`workflowInstanceId`、`controllerId`、`workingDirectoryId`、`repoFullName`、`issueNumber`、`source`、`prefilledBytes`、`durationMs`（失败时可加安全错误码/错误对象；**不记录 Issue 标题/正文/评论全文、token、请求头或上游响应体**）。
- 复用 HTTP/GraphQL 既有请求 span；不新增高频 span、指标或告警规则；不新增通知事件类型（首 HUMAN 待审批通知沿用既有 `workflow.human.pending` best-effort 链路，失败仅告警不回滚）。
- 排查可通过既有 `workflowInstanceId` 日志上下文、Tracker 既有读取日志与实例文档节点字段定位问题。

## 8. 项目结构（影响面）

本次变更跨契约、`agent-api`、`agent-web` 与领域模型文档（不展开文件级改动清单，由下游实现方案节点细化）：

```text
contracts/
└── workflow.graphql                         # 新增 CreateWorkflowFromIssueInput / createWorkflowFromIssue / WorkflowNode.prefilledInput
servers/agent-api/
└── src/
    ├── graphql/                             # workflow schema/resolver 接线、错误映射
    ├── models/                              # workflow-instance 节点可选 prefilledInput 字段
    └── services/
        ├── workflow-from-issue*             # 从 Issue 创建工作流编排服务（新增逻辑模块）
        ├── workflow/                         # 实例化内部预填参数、首 HUMAN 节点写入/清理、Issue 预填与命名复用
        └── github-tracker*                   # 复用既有只读 Issue 详情与授权，无结构性改造
apps/agent-web/
└── src/
    ├── components/github/                   # Issue 详情入口、面板透传、弹窗状态
    ├── components/workflow/                  # InstantiateWorkflowDialog 扩展、HumanNodeActions 水合
    ├── pages/                               # GitHubTrackerPage 弹窗与跳转
    ├── hooks/ / stores/                     # useHumanNodeActions 与共享草稿 store 的 prefill 水合
    └── graphql/                             # CREATE_WORKFLOW_FROM_ISSUE 操作与生成类型
docs/
├── product/draft/                           # 本需求 PRD
├── engineering/proposals/                   # 本技术提案
└── knowledges/domain/                       # 60-工作流 / A0-GitHub集成 / 术语表 / 上下文地图 / 索引同步
```

- 无新增后端服务、无新集合/索引/迁移、无新增依赖、无 `controller-api` / `cloud-controller` / `admin-api` / packages 改动、无 OpenAPI/新 HTTP 路由/新 WebSocket 或 SSE 频道。

## 9. 测试策略（原则）

- **契约层**：校验 `contracts/workflow.graphql` 新增类型/字段/操作可被 schema 组合并通过既有契约一致性测试；确认未向 `InstantiateWorkflowInput` 暴露内部预填参数；GraphQL Codegen 产物与前端操作一致。
- **后端服务层（单元）**：名称派生（正常/首尾空白/超长 64 与 65 边界/空白兜底/显式名称覆盖与非法）；Issue 预填文本格式、空正文与截断上限；首 HUMAN 节点定位与同文档写入；`completeHumanNode` 清空预填（有输入/空输入）与读取侧归一（非 HUMAN/已 DONE 返回 null）；只读工作区与 Tracker 各类错误映射且不调用实例化（零副作用）；实例化内部校验失败不回退/不残留；Issue 读取上下文参数为 `controllerId + workingDirectoryId`。
- **后端 API 集成**：真实 GraphQL 调用成功返回实例与 `prefilledInput`、后续完成节点产生「输入」产物且预填清空；未授权/跨工作区/只读工作区/控制器离线/云容器非 RUNNING/工作目录禁用（含能力缓存命中的反例）均在读取 Issue 前拒绝且无实例/无 Worktree/无资源域/无触发记录残留；`name == null` 派生与显式空白/超长拒绝、`GET_WORKFLOW_INSTANCE` 详情与列表/首页投影口径；重复调用允许生成多个独立实例。
- **前端 L2（unit/browser）**：Issue 详情按钮展示/禁用原因/忙碌态；弹窗默认名称与超长/空白处理、控制器与目录过滤/切换、三来源步骤与校验、失败保留输入；创建成功刷新/跳转调用；人类节点输入区预填水合、本地草稿优先、轮询不覆盖输入、完成提交与清空；窄视口无横向溢出与错误提示/授权链接；真实浏览器测试覆盖交互与可访问性。
- **前端 L4（精简 E2E）**：单条黄金路径（站内 Issue 详情 → 创建工作流 → 跳转详情 → 首个待处理人类节点已预填 → 完成节点推进）与必要的失败路径（只读工作区入口禁用）；具体用例清单、分层落点与验收执行由下游「实现方案」节点负责。

## 10. 验收标准

- [ ] `contracts/workflow.graphql` 新增 `createWorkflowFromIssue`、`CreateWorkflowFromIssueInput` 与 `WorkflowNode.prefilledInput`，既有字段与行为无破坏性变更。
- [ ] Issue 详情操作栏提供「创建工作流」入口，禁用/忙碌态与只读口径正确；弹窗支持控制器、来源（已配置/模板/空白）、定义/模板、名称、工作目录、执行器节点配置、执行模式与独立 Worktree，并复用既有校验与能力过滤。
- [ ] 默认实例名称在 `input.name == null` 时按 Issue 标题口径生成（trim、64 截断、空白标题兜底 `repoFullName#issueNumber`）；Issue 标题超长/空白不阻断创建；`input.name != null`（含空串/纯空白/超长）按 `invalid workflow name` 拒绝且不回落派生；合法显式名称可覆盖。
- [ ] 创建成功后跳转 `/workflows/{id}`、刷新首页聚合，首个待处理 HUMAN 节点输入框预填结构化 Issue 上下文；首节点保持待处理、不自动完成、不提前写入黑板产物。
- [ ] 用户编辑/清空预填内容并完成节点后，以最终输入写入「输入」产物且 `prefilledInput` 被清理；轮询/刷新不覆盖本地草稿，本地草稿优先。
- [ ] 只读工作区、未授权、Issue 不存在、授权不足、限流、控制器/工作目录不可用、图/执行器配置非法、名称非法等均拒绝且零副作用；错误映射与提示可理解、保留弹窗输入。
- [ ] 不向 GitHub 写入、不创建 `IssueWorkflowTrigger`、不做标签联动幂等/回评；既有 `createSessionFromIssue`、`instantiateWorkflow` 与标签联动行为零回归。
- [ ] 无新集合/索引/迁移/缓存键/事件；领域模型文档（`docs/knowledges/domain`）已同步更新。
- [ ] 测试策略覆盖契约、服务单元、API 集成、浏览器交互与黄金路径 E2E，日志符合结构化与脱敏规范。

## 11. 相关文档

- [[../../product/draft/20270101-github-issue-create-workflow.md]] — 产品方案（PRD）
- [[20261224-feat-in-app-github-issue-pr-panel.md]] — 应用内 Issue/PR 面板与 `createSessionFromIssue` 技术提案
- [[20270101-feat-github-issue-workflow-title.md]] — Issue 标签触发工作流名称使用 Issue 标题口径
- [[../../knowledges/domain/60-工作流/00-上下文概览.md]] — 工作流上下文概览
- [[../../knowledges/domain/60-工作流/01-聚合与实体.md]] — WorkflowInstance / WorkflowNode 字段明细
- [[../../knowledges/domain/A0-GitHub集成/00-上下文概览.md]] — GitHub 集成上下文概览
- [[../../knowledges/domain/A0-GitHub集成/01-聚合与实体.md]] — GitHub 集成聚合与派生读模型
- [[../../knowledges/domain/01-通用语言-术语表.md]] — 统一术语
- [[../../knowledges/domain/02-上下文地图.md]] — 上下文地图与跨上下文链路
- [docs/engineering/common-rules.md](../common-rules.md) — 通用开发规范与领域模型同步
- [docs/engineering/backend-rules.md](../backend-rules.md) — 后端开发规范
- [docs/engineering/frontend-rules.md](../frontend-rules.md) — 前端开发规范
- [docs/engineering/ui-ux-standards.md](../ui-ux-standards.md) — UI/UX 设计规范
- [Deliay/z-agent-gear#948](https://github.com/Deliay/z-agent-gear/issues/948) — 原始需求 Issue
