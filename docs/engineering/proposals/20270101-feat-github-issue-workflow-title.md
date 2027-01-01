---
description: GitHub Issue 联动创建工作流实例名称直接使用 Issue 标题技术提案（Issue #947）：调整 Issue 触发命名规则为 trim 后标题、64 字符截断、空标题回退仓库名#序号，无契约/数据模型/权限变更
type: Permanent
---

# GitHub 联动创建工作流时名称直接使用 Issue 标题 - 技术提案

**功能名称**: GitHub Issue 联动工作流名称优化
**关联 PRD**: [[../../product/draft/20270101-github-issue-workflow-title.md]]
**关联 Issue**: [Deliay/z-agent-gear#947](https://github.com/Deliay/z-agent-gear/issues/947)
**技术提案版本**: v1.0
**创建日期**: 2027-01-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270101-github-issue-workflow-title`
**领域模型影响**: `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md` 同步补充 Issue 标签触发实例命名口径；无新增/修改聚合、字段、索引、状态机、领域事件、权限或集合结构，索引与上下文地图无变化

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约结论是下游确认无需更新 `contracts/` 与契约测试的输入口径。

## 1. 概述

### 1.1 背景

GitHub Issue 标签联动触发创建工作流实例时，`agent-api` 的工作流 Issue 触发链路通过实例名称格式化函数 `buildTriggerInstanceName(repoFullName, issueNumber, issueTitle, maxLength = 64)` 生成名称，当前实现为：

```text
raw = `${repoFullName}#${issueNumber} ${issueTitle}`.trim()
name = raw.length <= maxLength ? raw : raw.slice(0, maxLength)
```

该格式将仓库名与 Issue 序号置于名称最前部，而工作流侧边栏、列表、详情顶栏等位置以单行展示实例名，前缀占用大量可见宽度，导致核心 Issue 标题被截断或遮挡。Issue 来源信息已在首个人类节点输入上下文（`buildIssueNodeInput`）与 Issue 回评链接中保留，无需在实例名称中重复。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 名称以 Issue 标题为唯一主体 | 新触发实例名称为 `issueTitle.trim()`，不包含仓库名与 `#序号` 前缀 |
| G2 | 保持 64 字符命名约束 | 超长名称截断至 64 字符，沿用既有截断口径；不改变实例名统一上限 |
| G3 | 空标题确定性兜底 | `issueTitle.trim()` 为空时回退为 `${repoFullName}#${issueNumber}`，同样受 64 字符上限约束，不抛错、不阻断实例化 |
| G4 | 变更收敛在命名规则 | 触发幂等、工作目录准备、首节点输入、回评、隔离模式解析、并发排队与流程推进不发生语义变化 |
| G5 | 零契约/存储/权限变更 | GraphQL/OpenAPI/事件/错误码无变更；数据库无 schema/索引/迁移变更；历史实例不回填 |

### 1.3 范围

**在范围**

- GitHub Issue 标签联动触发创建工作流实例时的实例名称生成规则：
  - 取 `issueTitle.trim()` 作为名称主体；
  - 名称长度超过 `maxLength`（默认 64）时按既有 `slice` 口径截断；
  - `issueTitle.trim()` 为空时使用 `${repoFullName}#${issueNumber}` 兜底后再按同一口径截断。
- 复用该名称的既有下游自动生效且无需独立改造，包括工作流实例持久化字段 `WorkflowInstance.name`、实例级 Worktree 名称派生（slug 化）、资源进程域 `rootName`、列表/详情/通知等读取展示，以及 PR 检查项摘要中的工作流名称。
- 既有单元测试与集成测试对实例名称格式断言的更新（具体测试矩阵由下游实现方案展开）。
- 领域模型文档中 Issue 标签触发实例命名口径的同步更新。

**不在范围**

- `buildIssueNodeInput` 首个人类节点输入产物格式（仍保留来源、标题、链接、提交人与正文）。
- GitHub webhook 载荷解析与校验（`issue.title` 既有非空且 ≤256 字符校验保持不变）、触发幂等键、Issue 回评文案与重试、工作目录准备与本地/云端分支逻辑。
- 工作流实例名称重命名（`renameWorkflowInstance`）、手动实例化、平台/项目模板实例化、定时/通用 Webhook 自动化、会话内派生工作流等其他创建入口的名称规则。
- 历史工作流实例名称回填、重命名或数据迁移。
- `WorkflowInstance.name` 长度上限、唯一性约束或前端单行截断/布局样式调整。
- GraphQL schema、OpenAPI、Redis/Socket.IO/SSE 事件、通知事件、错误码、鉴权与多租户边界、数据库集合/字段/索引、缓存键与失效策略。
- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart LR
    subgraph GH["GitHub"]
        ISSUE["Issue 打标签事件<br/>issue.title 非空且 ≤256 字符"]
    end

    subgraph API["agent-api（既有架构，无新增服务/依赖）"]
        HOOK["GitHub Webhook 入口<br/>原始字节验签 + 载荷解析"]
        HANDLER["Issue 联动事件处理<br/>匹配 linkage + 幂等写 IssueWorkflowTrigger"]
        RUNNER["IssuesTriggerRunner<br/>工作目录准备 → 实例化 → 等待首人类节点"]
        NAME["Issue 触发实例命名规则<br/>trim → 空标题兜底 → 64 字符截断"]
        SVC["WorkflowInstanceService.instantiate<br/>节点快照 / Worktree / 隔离模式 / 落库"]
    end

    DB[("MongoDB<br/>issue_workflow_triggers · workflowinstances<br/>（schema/index 无变更）")]
    OUT["名称消费方（自动生效）<br/>实例列表/详情/侧边栏/通知/待办<br/>实例级 Worktree slug · ResourceScope.rootName<br/>PR check-run 摘要"]

    ISSUE -->|labeled 事件| HOOK
    HOOK --> HANDLER
    HANDLER -->|写触发记录（含 issueTitle 快照）| DB
    HANDLER --> RUNNER
    RUNNER -->|读取触发记录快照| NAME
    NAME -->|name: string（1..64）| SVC
    SVC -->|WorkflowInstance.name| DB
    DB --> OUT
```

### 2.2 技术栈

| 层级 | 技术选型 | 本次使用说明 |
|---|---|---|
| 运行时 / 语言 | Node.js 24+、TypeScript（strict、ESM） | 既有技术栈，无新增依赖 |
| 服务框架 | Express v5 + GraphQL-Yoga | 入口与解析不变，无新增路由/字段 |
| 数据层 | Mongoose + MongoDB、Redis（ioredis） | 仅沿用既有读取触发记录与写入实例；无 schema/索引/缓存变更 |
| 观测 | pino 结构化日志 + OpenTelemetry | 沿用既有日志与追踪，不新增字段或事件类型 |
| 测试 | Vitest | 更新既有命名规则与触发实例化相关测试断言 |

### 2.3 模块划分

```mermaid
flowchart TB
    TRIGGER["Issue 触发编排模块<br/>（IssuesTriggerRunner）"]
    NAMING["Issue 触发命名规则模块<br/>（buildTriggerInstanceName）<br/>命名唯一事实源"]
    INSTANCE["工作流实例领域服务<br/>（WorkflowInstanceService）"]
    WORKTREE["实例级 Worktree 命名派生<br/>（既有 slug 化 + 随机后缀）"]
    SCOPE["资源进程域根创建<br/>（既有 rootName 使用实例名）"]
    READ["读写与展示消费方<br/>（GraphQL 读模型 / 通知 / 待办 / PR 检查项）"]

    TRIGGER -->|调用并传递 name| NAMING
    NAMING -->|纯函数返回 1..64 字符串| INSTANCE
    INSTANCE --> WORKTREE
    INSTANCE --> SCOPE
    INSTANCE --> READ
```

| 模块 | 职责 | 本次设计要点 |
|---|---|---|
| Issue 触发编排模块 | 从种子触发记录推进工作目录准备与实例化；调用命名规则生成 `name` 并传入实例化服务 | 不自行拼接名称，不在编排层重复实现 trim/截断/兜底 |
| Issue 触发命名规则模块 | 承载 GitHub Issue 联动实例名称的唯一规则：`trim`、空标题兜底、按 `maxLength` 截断 | 纯函数、无 I/O、无状态，不抛出异常；保持既有函数入参与默认 `maxLength=64`，不再使用 `repoFullName`/`issueNumber` 拼接正常标题名称 |
| 工作流实例领域服务 | 校验/装配节点、创建实例级 Worktree、解析隔离模式、落库 `WorkflowInstance.name` | 不新增名称校验逻辑；继续将 `name` 作为既有 1..64 实例名称使用，并结合 `creationOrigin=ISSUE_TRIGGER` 既有行为运行 |
| 名称派生与消费方 | Worktree slug、`ResourceScope.rootName`、读模型与通知展示等 | 自动消费新的 `WorkflowInstance.name`，无需改动；Worktree 随机后缀与 slug 既有兜底保证名称变化不引入路径冲突 |

## 3. API 契约设计

### 3.1 GraphQL 契约

**结论：无变更。** 不新增、不修改、不删除任何 GraphQL 类型、字段、输入、枚举或操作。

| 契约对象 | 既有定义 | 本次口径 |
|---|---|---|
| `WorkflowInstance.name` | `String!`，1~64 字符 | 字段含义与类型不变；GitHub Issue 联动新建实例时其值按 §5.1 规则生成 |
| `IssueWorkflowTrigger` / 联动触发记录 | 内部模型，不作为 GraphQL 对外写入口 | `issueTitle` 快照与触发状态机不变，仍作为名称生成输入来源 |
| `instantiateWorkflow` 及既有工作流查询/变更 | `contracts/workflow.graphql` | 不改变任何入参、校验、返回结构与权限校验 |

外部 GraphQL 调用方与 `agent-web` 无需调整字段选择、操作文档或 codegen 结果。

### 3.2 OpenAPI / HTTP 契约

**结论：无变更。** 不新增或修改 REST/HTTP 端点。GitHub Issues webhook 入站载荷解析契约不变：`issue.title` 继续要求非空且 ≤256 字符，非法载荷仍按既有 400 语义拒绝；不在 webhook 层做实例名称生成或截断。

### 3.3 事件与错误码

**结论：无变更。**

- 不新增或修改 Redis Pub/Sub 频道、Socket.IO 事件、SSE 事件、通知事件类型（如 `workflow.human.pending`）与 Webhook 载荷。
- 不新增错误码或错误文案。命名规则为纯函数：标题空白走兜底，超长走截断，均不会产生新错误；若 `repoFullName` 与 `issueNumber` 缺失导致兜底仍无法生成非空名称（正常触发记录受 Mongoose 必填与 webhook 校验保护，`repoFullName`、`issueNumber`、`issueTitle` 均必填），沿用既有实例化失败与触发记录 `FAILED` 处理语义。
- 名称变化仅影响其作为数据被写入 `WorkflowInstance.name` 后的既有展示与日志字段值，不改变任何事件驱动流程。

### 3.4 鉴权与多租户边界

**结论：无变更。**

- 不新增查询或写入口；GitHub 事件验签、联动配置匹配、触发记录写入、实例化均沿用既有服务链路与 `tenantId` / `resourceWorkspaceId` / `userId` 归属与过滤。
- `ISSUE_TRIGGER` 来源的实例创建权限、隔离模式解析（`SUB_WORKER_PREFERRED` / `SHARED`）与资源域归属不变；仅 `name` 值变化。
- 前端列表/详情/通知只读取服务端返回的实例名称，不改变可见性、租户/工作区隔离与分页口径。

## 4. 数据模型

### 4.1 数据库

**无集合、字段、类型、约束、索引或迁移变更。**

| 集合 / 字段 | 类型 / 约束 | 本次关系 |
|---|---|---|
| `issue_workflow_triggers.issueTitle` | `String`，必填，触发时 Issue 标题快照（webhook 入口校验 ≤256） | 名称生成输入源，只读不改 |
| `issue_workflow_triggers.repoFullName` / `issueNumber` | `String` / `Number`，必填 | 仅在标题空白兜底时作为命名输入，不改变存储 |
| `workflowinstances.name` | `String`，必填，实例名 1..64 | 写入按 §5.1 生成的新名称；字段定义、长度约束与读写投影不变 |
| `workflowinstances` 关联派生字段 | 实例级 Worktree 路径/分支、`ResourceScope.rootName` 等 | 名称变更会自然反映到新实例的 slug/展示值；不新增字段、不迁移历史数据 |

- 历史实例保持原 `name`，不做回填或批量修改；无索引/`autoIndex` 变更。
- 名称长度在命名规则内截断到 64 字符，满足既有字段约束，不新增数据库校验。

### 4.2 缓存

| 缓存层 | 键 / 策略 | 说明 |
|---|---|---|
| Redis | 无变更 | 不新增键、频道或 TTL；触发幂等唯一索引与事件流不变 |
| Apollo Client 缓存 | 既有 `WorkflowInstance:<id>`、列表/首页查询缓存 | 新实例创建后按既有查询结果渲染新名称；无新增缓存键或失效逻辑 |
| 进程内状态 | 无新增 | 命名规则为无状态纯函数，不缓存结果 |

## 5. 技术设计

### 5.1 实例命名规则（唯一事实源）

GitHub Issue 联动触发的实例名称按以下确定性规则生成：

| 步骤 | 规则 | 示例 |
|---|---|---|
| 1. 标题归一 | `title = issueTitle.trim()`（仅去除首尾空白，不改写内部字符与空白） | `"  修复登录跳转  "` → `"修复登录跳转"` |
| 2. 空标题兜底 | 若 `title` 为空字符串，则 `title = `${repoFullName}#${issueNumber}`.trim()` | `""` → `"owner/repo#123"` |
| 3. 截断 | 若 `title.length > maxLength`（默认 64），取 `title.slice(0, maxLength)`；不追加省略号、不按字素重写截断口径 | 65 字符标题 → 前 64 字符 |
| 4. 输出 | 返回最终字符串作为实例 `name` | 保证 1..64 字符且非空 |

- 规则继续由既有命名规则模块唯一承载，调用方只传 `repoFullName`、`issueNumber`、`issueTitle`（保持函数兼容签名），默认 `maxLength = 64` 不变。
- 正常路径不再使用 `repoFullName` / `issueNumber` 参与拼接；二者仅作为空标题兜底输入保留，避免签名破坏与调用方重复逻辑。
- 名称与触发记录快照绑定：触发后 GitHub Issue 标题被编辑，不改变已创建实例名称；人工重命名实例按既有 `renameWorkflowInstance` 行为处理，不回写触发记录或首节点输入。

### 5.2 与既有下游的协作口径

| 下游 | 与名称的关系 | 本次影响 |
|---|---|---|
| 实例级 Worktree | 由 `name` 经既有 slug 化生成分支与路径前缀，并追加随机后缀去重 | 新实例标题中的中文/特殊字符按既有 slug 兜底处理；无新增逻辑，随机后缀继续保证唯一性 |
| 资源进程域 | `rootName` 取自实例名称 | 新实例展示新名称，无结构变化 |
| 列表/详情/侧边栏/通知/待办 | 读取 `WorkflowInstance.name` 展示并沿用既有单行截断与溢出样式 | 自动展示新名称；不改查询与布局 |
| PR 检查项摘要 | 使用实例名称拼接摘要 | 新名称自然生效，无契约变化 |
| 首个人类节点输入 | 由 `buildIssueNodeInput` 独立生成，包含来源、标题、链接、提交人、正文 | 完全不受实例命名规则影响 |

## 6. 技术决策与依赖约束

| 编号 | 决策 | 理由 / 取舍 |
|---|---|---|
| D1 | 名称主体只使用 Issue 标题，移除 `repo#number` 前缀 | 直接解决列表单行展示被长前缀遮挡的问题；Issue 来源信息在首节点输入与 Issue 回评链接中已有保留 |
| D2 | 超长标题沿用现有 `slice(0, maxLength)` 截断且不加省略号 | 与平台 64 字符命名上限及既有实现口径一致，避免引入额外的截断/字素处理复杂度；完整标题保留于 Issue 原文与首节点输入 |
| D3 | 空标题兜底为 `${repoFullName}#${issueNumber}` | 正常 webhook 载荷已校验标题非空，兜底用于异常/历史触发记录；兜底复用既有可用字段，保证非空可追溯且不抛错；仍受 64 字符上限约束 |
| D4 | 命名规则继续集中在 Issue 触发命名纯函数，编排层不重复拼接 | 单一事实源，避免调用方分叉；纯函数无 I/O，易单测且无副作用 |
| D5 | 不处理历史实例、不新增唯一性校验 | 实例以 ID 区分，同名 Issue 标题允许并存；历史名称语义不改，避免数据迁移与用户困惑 |
| D6 | 不修改 Worktree slug 与随机后缀、不修改实例名称校验上限 | 名称变化自动进入既有安全 slug 化与去重流程，保持路径/分支安全与长度约束，无需额外约束 |

**依赖与约束**：

- 依赖既有 `IssueWorkflowTrigger` 快照字段（`issueTitle`、`repoFullName`、`issueNumber`）在实例化前已落库并可供读取。
- 依赖 `WorkflowInstance.name` 既有 1..64 字符约束与 MongoDB 落库无额外名称白名单校验；不引入新的配置项或特性开关。
- 依赖 GitHub webhook 入口对 `issue.title` 的非空与 ≤256 字符校验；本次不扩大或放宽外部输入契约。
- 遵循 `docs/engineering/common-rules.md`（日志与可观测性、领域模型同步）与 `backend-rules.md`；不修改前端代码，前端遵循 `ui-ux-standards.md` 的既有文本溢出与纯文本展示约束。

## 7. 非功能需求

### 7.1 性能

- 命名规则仅执行 `trim`、判空与一次 `slice`，时间复杂度 O(n)，无额外 I/O、数据库查询或网络调用；对触发实例化延迟无影响。
- 最终名称上限 64 字符，不增加列表、详情、通知与 Worktree slug 处理的文本开销。
- 不新增定时扫描、队列项或后台任务。

### 7.2 安全

- Issue 标题仍按不可信外部输入处理：名称只作为纯文本展示与 slug 化输入，不参与指令解析、模板求值、路径拼接原样透传或代码执行；Worktree 路径继续经既有 slug 化与随机后缀生成。
- 不改变 GitHub 事件验签、幂等键、租户/工作区隔离及工作流操作权限；不扩大 GraphQL/HTTP 返回面。
- 兜底路径不读取或拼接额外敏感信息，仅使用触发记录既有 `repoFullName` 与 `issueNumber`。
- 不改动错误文案与失败路径，不因异常标题泄露内部实现细节。

### 7.3 可观测性

- 遵循 `contracts/observability.md` 与 `common-rules.md` 日志规范：不新增日志事件、日志字段或等级变化；既有日志中出现的实例名称字段自然反映新名称。
- 不新增指标、追踪 span 或告警规则；不将完整 Issue 标题额外写入日志或错误信息（沿用既有仅记录必要实例标识/名称字段的口径）。
- 排查时可通过既有触发记录与工作流实例关联定位名称来源，不新增审计或事件记录。

## 8. 项目结构（影响面）

本次为 `agent-api` 工作流 Issue 触发链路内的命名规则调整，涉及模块边界如下（不展开文件级改动清单）：

```text
servers/agent-api/
└── src/services/workflow/
    ├── Issue 触发命名规则模块     # 名称生成规则（trim / 兜底 / 截断）
    ├── Issue 触发编排模块         # 传递生成的 name 到实例化服务（不重复拼接）
    └── 工作流实例与读模型          # 既有消费方自动生效，无需结构变更
docs/
├── product/draft/                # 本需求 PRD
├── engineering/proposals/        # 本技术提案
└── knowledges/domain/60-工作流/  # 领域模型命名口径同步
```

- 前端 `apps/agent-web`、其他后端服务（`admin-api` / `controller-api` / `cloud-controller`）、`contracts/` 与 packages 无结构性改动。
- 不新增依赖、Cron、迁移脚本或配置项。

## 9. 测试策略（原则）

- 以命名规则纯函数的行为为单元测试核心：覆盖标题正常（含首尾空白）、纯中文/特殊字符、超长截断（含边界 64/65）、空标题与纯空白兜底、兜底超长截断、以及 `maxLength` 参数默认值保持。
- 触发实例化链路测试补充断言：传入 `workflowInstanceService.instantiate` 的 `name` 为 Issue 标题口径，而非仓库名与序号前缀；同时确认首个人类节点输入上下文、触发幂等与回评断言不回归。
- 检查既有测试中对旧名称格式（`repoFullName#number`）的断言并同步更新；详细测试矩阵、分层落点与验收执行由下游「实现方案」节点负责。

## 10. 验收标准

- [ ] 正常 Issue 标题触发实例化时，`WorkflowInstance.name` 等于 `issueTitle.trim()`，不包含仓库名与 Issue 序号前缀。
- [ ] 去除首尾空白后长度超过 64 的标题，实例名称长度为 64 且为标题前 64 字符，无省略号、不阻断实例化。
- [ ] 标题为空或仅含空白时，实例名称回退为 `${repoFullName}#${issueNumber}`（超长同样截断至 64），实例化成功。
- [ ] 首个人类节点输入仍包含来源、标题、链接、提交人与正文，格式不变。
- [ ] 触发幂等、回评文案与链接、工作目录准备、隔离模式解析、人工节点流程等既定行为无回归。
- [ ] 手动实例化、模板、自动化、会话内派生等其他入口的实例名称口径保持不变；历史实例名称不回填。
- [ ] GraphQL/OpenAPI/事件/错误码/鉴权与数据库 schema、索引、缓存无变更；领域模型文档已同步更新。

## 11. 相关文档

- [[../../product/draft/20270101-github-issue-workflow-title.md]] — 产品方案（PRD）
- [[../../knowledges/domain/60-工作流/00-上下文概览.md]] — 工作流上下文概览（Issue 标签触发）
- [[../../knowledges/domain/60-工作流/01-聚合与实体.md]] — WorkflowInstance / IssueWorkflowTrigger 字段明细
- [docs/engineering/common-rules.md](../common-rules.md) — 通用开发规范与领域模型同步
- [docs/engineering/backend-rules.md](../backend-rules.md) — 后端开发规范
- [docs/engineering/ui-ux-standards.md](../ui-ux-standards.md) — UI/UX 展示与长文本防御规范
- [Deliay/z-agent-gear#947](https://github.com/Deliay/z-agent-gear/issues/947) — 原始需求 Issue
