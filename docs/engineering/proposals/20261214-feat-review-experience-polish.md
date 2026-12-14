---
description: Review 触发体验与评审背景透传打磨（Issue #759）技术方案——会话内即时触达（SSE + 当前会话自动展开 + 侧边栏待审计数）、SessionReview.summary 契约全链路透传、移动端单屏评审视图、提交防呆与主动取消评审、评审展示一致性与轮询收敛
type: Permanent
---

# Review 触发体验与评审背景透传打磨 - 技术提案

**功能名称**: Review 触发体验与评审背景透传打磨（Issue #759）
**关联 PRD**: [[../../product/draft/20261214-review-experience-polish.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-14
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261214-review-experience-polish`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（随本文档同一 PR 提交；无新增上下文、无数据库迁移）

> 本文只写技术设计，不展开任务拆解、测试矩阵、上线单与代码级实现细节；这些由下游「实现方案」节点负责。本方案承接 [[20261130-feat-review-module-optimization/proposal-review-module-optimization-contract.md]]、[[20261130-feat-review-module-optimization/proposal-review-module-optimization-frontend.md]] 与 [[20261105-feat-session-interaction-content-preview.md]] 的既有设计，属于增量打磨。

## 1. 概述

### 1.1 背景

会话内建 Review 已具备「MCP `review` 工具发起 → 用户逐文件批注 → 通过/驳回/仅评论」的完整状态机与侧边栏收纳入口，但在触发、上下文透传、移动端与交互防呆上存在结构性缺口：

1. 用户级 SSE 事件 `session_review_requested` / `session_review_updated` 的 `review` 载荷实际包含 `sessionId`，但前端订阅类型只声明 `{ id, status }`；`SessionView` 收到事件后仅更新状态色，不打开评审标签，也不展示会话内提示。侧边栏 Review 收纳行又位于底部、默认收起且无待审数量，导致「当前会话正在等评审」对用户不可见。
2. Agent 通过 MCP `review` 工具传入的 `summary` 已在 `SessionReview` 模型落库，但 `SessionReviewService.mapReview()` 未映射、GraphQL 契约与 schema 未声明、前端查询未取、评审面板未展示，形成全链路断点。
3. `PreviewPane` 在移动端统一拦截整个面板并展示「桌面端专属功能」，与 PRD #649「桌面与移动双形态可用」及本需求「移动端可阅读可审批」冲突；移动端点击侧边栏 Review 深链后无可用界面。
4. 提交区缺少「空批注 + 空总体意见」的防呆，也没有批注汇总与主动取消入口；Agent 可能收到无法执行的空反馈，或只能等待 30 分钟超时。
5. 评审展示层存在多处口径分叉：`ReviewPanel` 重复定义状态徽标、直接展示英文 `cancelReason`、未向 Markdown/HTML 预览透传 `truncated`；标签栏所有评审统一命名「变更审查」；终态仍保持 15s 轮询且 PENDING 未订阅实时刷新；文件树固定宽度不可折叠且无完整路径提示。

### 1.2 目标

| 编号 | 技术目标 | 可验证结果 |
|---|---|---|
| G1 | 会话内即时触达 | 当前会话收到新 PENDING 评审时，前端在 SSE 到达后立即呈现评审入口；非当前会话通过侧边栏待审数量可见 |
| G2 | 评审背景全链路透传 | `summary` 从模型 → 服务映射 → GraphQL 契约/schema → 前端查询 → 评审面板完整展示；SSE 载荷同样携带 |
| G3 | 移动端评审闭环 | 移动端渲染专用单屏评审视图，可切换文件、只读阅读、提交总体结论；逐行批注仍仅桌面端 |
| G4 | 提交防呆与主动取消 | 空反馈被前端拦截；新增用户主动取消评审的 GraphQL 能力，CAS 保证与超时/会话关闭互斥 |
| G5 | 展示一致与刷新收敛 | 状态/取消原因单一来源；多评审标签可区分；终态停止轮询；PENDING 经事件驱动刷新；截断提示与文件树交互统一 |

### 1.3 范围

**在范围内**

- `apps/agent-web`：用户级 SSE 类型与消费、`SessionView` 触达逻辑、预览标签与移动端评审视图、`ReviewPanel` 背景/防呆/汇总/取消/终态刷新、`PreviewTabBar` 编号、`review-status` 单一来源、侧边栏待审数量徽标。
- `servers/agent-api`：`SessionReviewService.mapReview` 补齐 `summary`、新增用户取消用例、GraphQL schema/resolver、SSE 载荷补充字段。
- `contracts/`：`agent-session.graphql`（`SessionReview.summary`、`cancelSessionReview`、取消原因枚举口径）、`agent-session.openapi.yaml`（用户级 SSE 载荷说明与示例）。
- `docs/knowledges/domain/50-会话与交互/**`：评审状态机新增「用户主动取消」迁移、`summary` 对外口径、取消原因取值。

**不在范围内**

- Agent 侧 Review 生成质量、MCP 工具提示词与文件解析策略。
- Review 生命周期后端健壮性（并发、超时扫描、跨副本等待器等）由独立需求承接；本方案只新增用户取消路径。
- 评审草稿持久化（#757）与会话内评审生命周期的其他治理项（#764）。
- 通知渠道（Web Push / Webhook / 外部通知）的模板与投递策略，沿用既有 `session.review.requested` 旁路。
- 评审分享、跨用户协作、评审历史服务端检索与导出。
- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph AgentWeb[apps/agent-web]
        ML[MainLayout<br/>用户级 SSE]
        SIDEBAR[ContextPanelFooter<br/>Review 收纳行 + 待审数量]
        SV[SessionView<br/>触达编排 / 深链]
        PSTORE[PreviewStore<br/>标签状态]
        PP[PreviewPane<br/>桌面分屏]
        RP[ReviewPanel<br/>桌面评审]
        MRP[MobileReviewView<br/>移动单屏评审]
        RS[review-status<br/>状态/取消原因单一来源]
    end

    subgraph AgentAPI[servers/agent-api]
        GQL[GraphQL API<br/>sessionReview / submitSessionReview / cancelSessionReview]
        SVC[SessionReviewService<br/>状态机 / 等待器 / SSE]
        SSE[User SSE Stream<br/>session_review_requested / updated]
        MCP[MCP review 工具<br/>agent-session-preview-tools]
    end

    DB[(MongoDB<br/>sessionreviews)]
    AGENT[Agent / Harness]

    AGENT -->|MCP review(files, summary)| MCP
    MCP --> SVC
    SVC --> DB
    SVC --> SSE
    SVC -->|终态/取消结果| MCP
    MCP -->|结构化结果| AGENT
    SSE -->|review{id,sessionId,status,summary}| ML
    ML -->|refetch 聚合 + 刷新信号| SIDEBAR
    ML -->|review.sessionId / status| SV
    SV --> PSTORE
    PSTORE --> PP
    PSTORE --> MRP
    PP --> RP
    GQL --> SVC
    RP -->|GET_SESSION_REVIEW / submit / cancel| GQL
    MRP -->|GET_SESSION_REVIEW / submit / cancel| GQL
    RS -.-> RP
    RS -.-> MRP
    RS -.-> SIDEBAR
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript strict + Vite | 既有 agent-web 运行时 |
| 前端状态/数据 | Apollo Client v4 + React Router v7 + 会话级预览 store | 评审详情查询与缓存；标签状态走既有 store，不引入新全局状态库 |
| 样式与交互 | Tailwind CSS v4 + 既有语义 token / `ui-ux-standards.md` | 状态色、字号、移动断点与无障碍口径 |
| 后端 | Node.js + Express + GraphQL Yoga + Mongoose | 既有 agent-api 技术栈 |
| 数据库 | MongoDB（`sessionreviews`） | 复用既有集合与索引，无迁移 |
| 实时通道 | 用户级 SSE（`/api/user/stream`） | 服务端推送评审创建/终态；前端 15s 轮询仅作兜底 |
| 契约 | GraphQL SDL + OpenAPI 3（SSE 流说明） + graphql-codegen | 契约先行，前端生成类型禁止手改 |
| 测试 | Vitest / React Testing Library / 既有 API 集成测试 | 具体测试矩阵由下游实现方案定义 |

### 2.3 模块划分

```mermaid
graph LR
    A[触达模块<br/>SSE 消费 / 当前会话编排] --> B[入口模块<br/>会话引导条 / 侧边栏计数 / 深链]
    B --> C[呈现模块<br/>桌面评审 / 移动评审 / 标签栏]
    C --> D[状态单一来源<br/>review-status]
    C --> E[数据模块<br/>GraphQL 查询/变更]
    E --> F[服务模块<br/>SessionReviewService]
    F --> G[(MongoDB)]
    F --> H[MCP 结果回传]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 触达模块 | 解析用户级 SSE，识别 `review.sessionId` 与状态；当前会话触发入口呈现 | 事件载荷类型补齐；只对当前会话做自动呈现，避免全局抢占；断线后 15s 兜底收敛 |
| 入口模块 | 会话内引导条、侧边栏待审数量徽标、`?review=` 深链 | 徽标只统计 PENDING；深链复用既有临时分屏机制；不改变用户布局偏好 |
| 桌面呈现模块 | 评审背景、文件树、内容、批注、提交区 | `summary` 可折叠；`truncated` 三态透传；空反馈拦截；批注汇总；取消二次确认 |
| 移动呈现模块 | 单屏竖排评审视图 | 文件下拉选择；只读内容；总体意见与三动作；逐行批注提示桌面端 |
| 状态单一来源 | 状态词、状态色、取消原因中文标签 | 复用 `review-status.ts`，删除 `ReviewPanel` 本地第二套映射；未知原因回退原文 |
| 数据模块 | 评审详情查询、提交、取消、标签状态查询 | 新增 `summary` 字段与 `cancelSessionReview`；终态停止轮询；刷新信号按 reviewId 精准触发 |
| 服务模块 | 状态机 CAS、SSE 通知、MCP 等待器唤醒 | 取消沿用 `PENDING → CANCELLED` CAS；`cancelReason=user_cancelled`；与超时/会话关闭互斥 |
| MCP 回传模块 | Agent 侧 `review` 工具同步等待结果 | 取消统一返回 `{ cancelled: true, reason }`，新增原因取值向后兼容 |

## 3. API 契约设计

### 3.1 GraphQL 契约

#### 3.1.1 `SessionReview.summary`

`summary` 是 Agent 提供的评审背景说明，已在 `SessionReview` 模型落库，本次将其纳入对外契约。

```graphql
type SessionReview {
  id: ID!
  sessionId: ID!
  files: [String!]!
  sessionTitle: String
  # 评审背景说明（Agent 经 MCP review 工具传入；纯文本，仅展示）
  summary: String
  status: SessionReviewStatus!
  fileReviews: JSON
  comment: String
  # timeout | session_closed | user_cancelled
  cancelReason: String
  createdAt: String!
  resolvedAt: String
}
```

口径：

- 可空；未提供时返回 `null`，前端不渲染背景区域。
- 由 `SessionReviewService.mapReview()` 统一映射，GraphQL 查询、SSE 载荷、MCP 创建回执共用同一映射结果。
- 按纯文本渲染，不解析 HTML/Markdown。

#### 3.1.2 `cancelSessionReview` mutation

```graphql
type Mutation {
  # 用户主动取消进行中的评审（PENDING → CANCELLED，cancelReason=user_cancelled）
  cancelSessionReview(id: ID!): SessionReview!
}
```

语义：

- 仅 `PENDING` 可取消；终态或不存在统一抛既有文案 `Review not found or already resolved`（不泄露存在性）。
- 取消成功后：写 `status=CANCELLED`、`cancelReason=user_cancelled`、`resolvedAt=now`；唤醒 MCP 等待器并推送 `session_review_updated`。
- 与用户提交、30 分钟超时、会话结束批量取消竞争时，CAS 仅允许一个成功，其余返回同一错误文案。
- 幂等性：重复取消不产生第二次终态写入；前端以终态回读收敛。

#### 3.1.3 既有查询与提交

- `sessionReview(id)` / `sessionReviews(...)`：新增返回 `summary`；过滤、排序、`sessionTitle` 派生与上限口径不变。
- `submitSessionReview`：入参不变；空反馈拦截属于前端交互约束，不由契约拒绝（保留 API 兼容与自动化调用能力）。
- `SessionReviewAction`（approve/reject/comment）与 `SessionReviewStatus` 不变。

### 3.2 事件契约（用户级 SSE）

`GET /api/user/stream` 的 `session_review_requested` / `session_review_updated` 事件载荷为：

```json
{
  "type": "session_review_requested",
  "data": {
    "review": {
      "id": "rev_1",
      "sessionId": "sess_1",
      "files": ["src/app.ts", "README.md"],
      "summary": "本次修改了鉴权中间件与错误码，请重点看 token 刷新路径",
      "status": "PENDING",
      "fileReviews": null,
      "comment": null,
      "cancelReason": null,
      "createdAt": "2026-12-14T12:00:00.000Z",
      "resolvedAt": null
    }
  }
}
```

口径变更：

- 明确 `review.sessionId` 为必带字段（实际已存在），供前端判定「是否当前会话」；未声明该字段的旧客户端可忽略。
- 新增 `review.summary`（可空）；`session_review_updated` 的终态载荷同样携带。
- `cancelReason` 新增取值 `user_cancelled`；旧客户端未知原因时按原文回退展示，不报错。
- 事件仍是「用户级」通道，不新增按会话订阅的服务端过滤；前端按 `sessionId` 自行分发。

前端内部刷新信号（模块级 pub/sub，非对外契约）扩展为携带 `{ reviewId, status }`：

- 侧边栏收纳行与评审面板按 `reviewId` 判断是否刷新，避免无差别重取。
- 旧监听器不读取参数时行为不变。

### 3.3 错误码与错误语义

| 场景 | 返回 | 说明 |
|---|---|---|
| 未登录 | `Not authenticated` | 与既有 resolver 一致 |
| 评审不存在 / 非本人 / 非当前租户 | `Review not found or already resolved` | 不泄露存在性 |
| 评审已终态（提交或取消竞争失败） | `Review not found or already resolved` | 前端提示并刷新终态 |
| 非法 id | `Review not found or already resolved` | 与既有 `submit` 同口径 |
| 网络错误 / 服务异常 | GraphQL 通用错误 | 前端 toast 提示可重试，不落本地终态 |

不新增错误码枚举；取消与提交共享同一 CAS 失败语义，避免前后端引入第二套判定。

### 3.4 鉴权与多租户边界

- 所有评审读写以 `userId` 归属为主键，`tenantId` 由 `applyTenantScope` 作为隔离辅助；不放宽为同租户/同工作区成员互见。
- `cancelSessionReview` 与 `submitSessionReview` 同样以 `context.currentUser.id` + `userOwnedFilter(userId)` 约束 CAS，不信任客户端传入的 owner/tenant。
- 用户级 SSE 只推送到该用户连接；前端命中 `sessionId` 后才做会话内呈现，不改变服务端授权模型。
- `summary` 与批注内容视为用户可见文本，仅展示、不执行；日志不打印评审正文。

## 4. 数据模型

### 4.1 数据库（MongoDB）

复用既有 `sessionreviews` 集合，**无 schema 迁移、无新增索引**。

| 字段 | 类型 | 本次变化 | 说明 |
|---|---|---|---|
| userId / tenantId / sessionId / controllerId | ObjectId | 不变 | 归属 |
| files | 子文档[] | 不变 | `{path, absPath}` |
| summary | String | **对外暴露** | 模型已存在；补齐 `mapReview` 与 GraphQL 契约 |
| status | String | 不变 | PENDING / APPROVED / REJECTED / COMMENTED / CANCELLED |
| fileReviews | Mixed | 不变 | `{file: ReviewComment[]}` |
| comment | String | 不变 | 总体意见 |
| cancelReason | String | **新增取值** | `timeout` / `session_closed` / `user_cancelled` |
| resolvedAt | Date | 不变 | 终态时间 |

索引沿用迁移 023：`{userId,status,createdAt}`、`{sessionId,status}`。用户取消走 `_id + status:PENDING + userId(+tenant)` 的 CAS，既有索引足够，无需新索引。

### 4.2 缓存与前端状态

- **Apollo InMemoryCache**：评审详情按 `SessionReview.id` 归一化；提交/取消成功后通过返回值与 `refetchQueries` 双写收敛。
- **会话级预览 store**：Review 标签、激活态、标签序号均在既有 `getPreviewStore(sessionId)` 内维护，会话销毁即清理，不跨会话泄漏。
- **模块级刷新信号**：沿用 `review-refresh` pub/sub，仅扩展载荷；不引入 Redis、全局事件总线或第二套轮询。
- **轮询策略**：仅 PENDING 评审保留低频兜底轮询；终态立即停止；SSE 到达时精准引用 `reviewId` 刷新。

## 5. 技术决策与依赖约束

### 5.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 当前会话评审呈现 | 仅 toast/引导条 | 自动打开评审标签 + 引导条 | **B** | 满足「会话内立即看到评审」；临时分屏不写偏好，关闭可回退 |
| 会话内是否抢占输入焦点 | 强制切换并聚焦评审 | 呈现入口但不强制打断输入 | **B** | 避免用户正在输入时丢失上下文；引导条保证可发现性 |
| `summary` 数据来源 | 新增独立背景集合 | 复用 `SessionReview.summary` | **B（复用）** | 字段已落库，避免双写与一致性风险 |
| 移动端评审形态 | 放行桌面分屏 | 专用单屏精简视图 | **B** | 移动端无法承载 Monaco/iframe 拾取；单屏阅读 + 结论满足闭环 |
| 主动取消能力 | 复用 `submitSessionReview(comment)` | 新增专用 mutation | **B** | 取消有独立语义、原因与 MCP 结果，混入提交会污染状态与错误口径 |
| 空反馈拦截位置 | 契约层拒绝 | 前端交互拦截 | **B** | 保持 API 兼容与自动化可用；产品约束集中在用户界面 |
| 多评审标签编号 | 服务端持久化序号 | 前端按打开顺序派生 | **B** | 标签本身是会话级临时 UI 状态，无需持久化模型 |
| 评审详情刷新 | 保持 15s 轮询 | PENDING 轮询 + SSE 精准刷新 + 终态停止 | **B** | 终态空轮询无意义；SSE 已具备事件源 |
| 文件树折叠状态 | 服务端/跨端持久化 | 会话内本地状态 | **B** | 属于视图偏好，持久化收益低、契约成本高 |

### 5.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有用户级 SSE 通道与 `MainLayout` 订阅 | 不新增通道；只补齐载荷类型与消费 |
| 依赖 | 既有 `SessionReview` 模型与状态机 | `summary` 已落库；取消复用 `PENDING → CANCELLED` |
| 依赖 | 既有预览 store / 深链 / 临时分屏机制 | 标签与布局复用，不新建并行状态 |
| 约束 | 契约先行 | 先改 `contracts/agent-session.graphql` 与 SSE 说明，再生成前端类型，禁止手改生成物 |
| 约束 | 无数据库迁移 | 本次不新增字段/索引；取消原因仅扩展服务层取值 |
| 约束 | 向后兼容 | GraphQL 为新增可空字段与新 mutation；SSE 为新增可空字段与原因取值，旧客户端可忽略 |
| 约束 | 状态口径唯一 | 状态词、状态色、取消原因必须复用 `review-status.ts`，禁止第二套映射 |
| 约束 | 移动端能力边界 | 逐行批注与 DOM 元素拾取仍桌面专属；移动端只保证阅读与总体结论 |
| 约束 | 与相邻需求协同 | #757（评审草稿持久化）与 #764（后端生命周期健壮性）可能触及同一面板/服务，合并时以契约与状态机为准 |
| 约束 | UI/UX | 遵守 `ui-ux-standards.md`：≥12px 字号、语义状态色、`tabular-nums`、中文文案、无障碍标签 |

## 6. 非功能需求

### 6.1 性能

- **触达时延**：SSE 到达后仅做一次状态更新与一次标签打开，不新增全量列表请求；连接正常时 ≤1s，异常时依赖既有 15s 兜底。
- **请求收敛**：评审详情仅在打开/提交/取消/收到命中 `reviewId` 的刷新信号时请求；终态后不再轮询。
- **渲染成本**：评审文件数上限沿用既有 50 个；文件树与内容按需加载，每个文件内容沿用懒加载与骨架屏。
- **移动端**：单屏评审只渲染当前文件，不挂载 Monaco/iframe 拾取等桌面重型组件。

### 6.2 安全

- 评审归属与租户隔离沿用服务层 `userOwnedFilter` + `applyTenantScope`；取消路径不得绕过。
- `summary`、`comment`、批注正文按纯文本渲染，禁止 `dangerouslySetInnerHTML` 或富文本执行。
- SSE 仅向评审所属用户推送；前端不因收到他人 `sessionId` 事件而打开他人会话。
- 日志与错误信息不输出评审正文、批注内容、token 或 headers；取消审计只记录 `reviewId` / `sessionId` / `reason`。
- 取消操作需二次确认，避免误触结束评审。

### 6.3 可观测性

- 服务端沿用统一结构化日志：用户取消成功记 `info`（`reviewId`、`sessionId`、`reason=user_cancelled`）；CAS 未命中记 `debug`/`warn`（区分并发竞争）；SSE 推送失败沿用既有 `warn`。
- 不新增日志字段字典；不打印 `summary`/批注正文，遵守 `common-rules.md` 与 `contracts/observability.md`。
- 前端沿用 `src/lib/logger.ts` 记录 SSE 连接异常与刷新失败，生产默认静默。
- 评审状态变化继续以 `session_review_requested` / `session_review_updated` 为唯一事件事实源；通知出站沿用既有 `session.review.requested` 旁路，不因本次改动重复投递。

## 7. 验收标准

- [ ] GraphQL 契约与 SSE 说明已更新，`graphql:check` 与前端 codegen 通过；`summary` 可查询、可推送。
- [ ] `cancelSessionReview` 在 PENDING 下成功；终态/不存在/越权返回统一 CAS 失败文案；与超时、会话关闭竞争时仅一个终态写入。
- [ ] 当前会话收到新 PENDING 评审后，会话内 1 秒内出现入口；关闭后不残留临时布局，用户偏好不被改写。
- [ ] 侧边栏待审数量徽标与实际 PENDING 数一致，归零后收纳行隐藏。
- [ ] 评审背景在桌面端与移动端完整展示，空值不占位。
- [ ] 移动端可完成「打开评审 → 切换文件 → 阅读 → 填写意见 → 通过/驳回/仅评论」，无桌面端拦截死路。
- [ ] 空批注 + 空总体意见时「驳回 / 仅评论」不可提交；汇总计数准确；「通过」不受限。
- [ ] 三种文件预览均透传截断提示；取消原因中文化；多评审标签按序编号且编号稳定。
- [ ] 评审终态停止轮询；PENDING 状态变化经事件驱动刷新。
- [ ] 文件树可折叠/展开，截断路径悬浮展示完整路径。
- [ ] 领域模型已同步更新（`docs/knowledges/domain/50-会话与交互/**`），无数据库迁移。
- [ ] 技术方案与契约评审通过；实现、API 测试与 E2E 验证由下游节点完成。

## 8. 相关文档

- 关联 PRD：[[../../product/draft/20261214-review-experience-polish.md]]
- 关联 Issue：[Deliay/z-agent-gear#759](https://github.com/Deliay/z-agent-gear/issues/759)
- 既有设计：[[20261130-feat-review-module-optimization/proposal-review-module-optimization-contract.md]]、[[20261130-feat-review-module-optimization/proposal-review-module-optimization-frontend.md]]、[[20261105-feat-session-interaction-content-preview.md]]
- 关联契约：`contracts/agent-session.graphql`、`contracts/agent-session.openapi.yaml`
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 移动端规范：[[../design/20261130-mobile-minimal-core-spec.md]]
