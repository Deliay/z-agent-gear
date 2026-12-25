---
description: 工作台多窗格自由分屏、全局快速跳转（Cmd+K）与移动端 Web「Needs You」聚合收件箱技术提案（Issue #894 / 父方案 #888 P1-6）：会话级多窗格工作台布局状态机与无损折叠、跨上下文只读检索 quickJumpSearch 与命令面板、跨上下文只读聚合 needsYouInbox 与卡片内一键处理、Web Push 深链聚焦约定
type: Permanent
---

# 工作台多窗格自由分屏、全局快速跳转与移动端「Needs You」打磨 - 技术提案

**功能名称**: 工作台多窗格自由分屏、全局快速跳转（Cmd+K）与移动端 Web「Needs You」打磨
**关联 PRD**: [[../../product/draft/20261225-workbench-split-quick-jump.md]]
**关联 Issue**: [Deliay/z-agent-gear#894](https://github.com/Deliay/z-agent-gear/issues/894)（父方案 #888 Phase 2 / P1-6；参考调研 #867 §4.1；协同 P0-3 #891、P0-4 #892、P1-5 #893）
**技术提案版本**: v1.0
**创建日期**: 2026-12-25
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261225-workbench-split-quick-jump`
**领域模型影响**: 更新 `docs/knowledges/domain/00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`30-控制器/00-上下文概览.md`、`50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`C0-工作群组/00-上下文概览.md`、`B0-知识库/00-上下文概览.md`、`D0-渠道集成/00-上下文概览.md`、`D0-渠道集成/01-聚合与实体.md`、`F0-常驻Bot/00-上下文概览.md`（随本方案同一分支、同一 PR 提交；无新增持久化聚合/集合/状态机；详见 §4 与各领域文档）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 与实现契约测试的唯一输入口径。

## 1. 概述

### 1.1 背景

`agent-web` 当前会话页预览区由 `stores/preview.ts` 的会话级 Tab 状态机驱动（手写 `useSyncExternalStore`，已托管 `file` / `review` / `git` / `pr` / `app` / `terminal` 六类标签），但整体仍是「对话 + 右单一 Tab 预览区」固定两栏；多标签只能串行切换，无法同时查看 Diff、应用预览、终端与 Review。`MainLayout.tsx` 已有全局 `⌘K` 入口 `QuickCreatePanel`，但仅承载「快速拉起会话 / 实例化工作流」两个动作，缺少跨实体模糊检索与更多高频动作。移动端离席收到 Web Push 后，待处理项分散在会话交互、Review、工作流实例与工作群组页，缺少统一聚合视图与一屏批复链路；`TodoItem` 的 5 分钟 TTL 只承担通知层，不能作为权威待处理来源。

平台已有的可复用基础：`home.graphql` 的 `homeOverview` 聚合查询、`sessionInteractions`/`sessionReviews` 查询与既有 mutation（`respondPermission` / `respondElicitation` / `submitSessionReview` / `completeHumanNode` / `rejectNode` / `nudgeWorkgroupMember`）、用户级 SSE、通知 Outbox 与 Web Push/Service Worker、语音听写 `useDictation`、移动评审视图 `MobileReviewView`，以及各领域既有可见性过滤（`actorFilter` / `tenant-scope` / `workspace-scope` / `knowledge-base-access`）。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 多窗格自由分屏工作台 | 会话级布局状态机支持对话 + 最多 2 个预览窗格（水平三列 / 右侧上下 / 对话与单预览块左右或上下）、标签跨窗格拖拽与右键移动/拆分、比例拖拽、预设模板（编码/前端调试/Review）、`localStorage` 版本化持久化与视口变化时的无损折叠恢复；终端/应用预览等有状态内容跨窗格移动不重建 |
| G2 | 全局快速跳转 `Cmd/Ctrl+K` | `contracts/home.graphql` 新增 `quickJumpSearch(query, limit)` 只读检索（7 类实体），`MainLayout` 挂载唯一全局 `CommandPalette` 替代原 `QuickCreatePanel` 快捷键；服务端并行分源、模糊匹配、严格可见性复用、p95 检索预算 ≤200ms；客户端防抖、过期结果丢弃、快捷键捕获优先于 Monaco/xterm、IME 安全与焦点恢复；快捷动作复用既有对话框与当前会话命令注册表 |
| G3 | 移动端 Web「Needs You」聚合收件箱 | `contracts/home.graphql` 新增 `needsYouInbox(limit)` 与 `HomeOverview.needsYouCount` 只读聚合查询；严格复用 5 个来源既有可见性/归属过滤；统一按截止时间与紧迫度排序；卡片内动作全部复用既有 GraphQL mutation（不新增写入口/持久化聚合）；成功/已处理/过期即时消解并刷新；轮询 + 既有用户 SSE + 页面可见性控制；语音听写复用现有能力 |
| G4 | Web Push 深链联动 | 保留 Outbox 既有 `deepLink` 与 Webhook 语义；`NeedsYouItem.key` 约定稳定键，待办类通知追加可选 `data.needsYouKey`；Web Push 载荷携带 `needsYouKey`（并在 `workspaceId` 非空时附带）时 Service Worker 打开 `/needs-you?focus=<key>&workspaceId=<id>`；原上下文深链继续可用；既有通知类别/事件/偏好/Webhook 白名单不新增 |
| G5 | 协同与零回归 | 兼容 P0-3 `app`、P0-4 `pr`、P1-5 TUI 标签（未知 `kind` 可扩展）；既有 Review 自动打开、文件跟踪、终端上限、移动 Review/语音、新建会话/实例化工作流、首页/侧边栏轮询与只读/多租户边界保持 |

### 1.3 范围

**在范围**

- `contracts/home.graphql` 增量：`quickJumpSearch`、`needsYouInbox`、`HomeOverview.needsYouCount` 及其 GraphQL 类型/枚举/输入边界；无新增 mutation。
- `agent-api`：`QuickJumpSearchService`（7 类实体只读检索与排序/降级）、`NeedsYouInboxService`（5 类只读聚合/排序/降级/计数）、home schema/resolver 增量、`SessionInteraction` 索引迁移；通知载荷追加 `needsYouKey` 并让 Web Push 适配器携带聚焦 URL；严格复用既有服务可见性过滤。
- `agent-web`：`stores/preview.ts` 多窗格布局状态机与持久化/折叠推导；`PreviewPane`/`SessionView` 演进为多窗格工作台（标签右键/拖拽/拆分/比例/预设）；有状态标签内容跨窗格保活；全局 `CommandPalette`（替代原 `QuickCreatePanel`，保留动作与触达入口）；最近访问本地存储；当前会话命令注册表（打开终端/应用预览）；移动端底部导航徽标与 `HomePage` Needs You 聚合入口；`/needs-you` 页面与五类卡片、倒计时、无障碍、语音听写、简化 Diff 摘要、连续消解；Service Worker 与 `/needs-you?focus=` 深链解析；既有移动 Review/语音/新建会话/实例化工作流复用。
- 领域模型 `docs/knowledges/domain/**` 同步（见头部「领域模型影响」）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 新增持久化待办集合、状态机或第二套待办事实源；Needs You 仅做跨上下文只读聚合，动作全部走既有 mutation。
- 新增通知类别、事件类型或通知偏好项；不为工作流人类节点新增独立推送事件（当前无该推送源；若后续引入推送，复用同一 `needsYouKey` 约定）。
- 移动端支持多窗格编排或 `Cmd+K` 命令面板（沿用移动端极简核心规范，移动端仍为单列 + 既有 Review 视图 + Needs You 收件箱）。
- 仓库只读知识库文档纳入 `quickJumpSearch`（仓库知识库无持久化索引、扫描依赖在线控制器，放入全局热路径会破坏 200ms 预算与离线性；继续在知识库页面内浏览）。
- 跨设备同步工作台布局/最近访问；终端连接与 PTY 令牌持久化恢复（刷新后终端需重新开启）。
- 原生 TUI 接入本身（P1-5 负责）；本方案只定义统一标签/窗格接入点与兼容约束。
- Live 拖拽撤销/重做、布局分享/团队级默认布局、Windows/macOS 以外的额外快捷键自定义。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        SW["Service Worker<br/>push / notificationclick<br/>/needs-you?focus=<key>"]
        Shell["MainLayout<br/>全局外壳 + HOME_OVERVIEW 轮询"]
        CP["CommandPalette<br/>⌘K 捕获 / 最近访问 / 快捷动作"]
        AR["当前会话命令注册表<br/>open-terminal / open-app-preview"]
        WL["WorkbenchLayout store<br/>纯 reducer + 持久化 + 折叠推导"]
        WP["Workbench 视图<br/>拖拽/右键/分割线/预设/Portal 内容宿主"]
        NY["NeedsYouPage / Cards<br/>倒计时 / 表单 / 语音听写 / Diff 摘要"]
        MH["HomePage / 移动端底部导航<br/>Needs You 入口与徽标"]
        RQ["Apollo 查询层<br/>quickJumpSearch / needsYouInbox / 既有 mutation"]
        LS[("localStorage<br/>workbench layout / recent visits")]
        SW --> Shell
        Shell --> CP
        Shell --> MH
        MH --> NY
        CP --> RQ
        NY --> RQ
        CP --> AR
        AR --> WL
        WL --> WP
        LS --> WL
        LS --> CP
        WP --> RQ
    end

    subgraph API["agent-api"]
        GQL["GraphQL<br/>contracts/home.graphql 增量 + 既有契约"]
        QJS["QuickJumpSearchService<br/>7 源并行只读检索 + 排序/降级"]
        NYS["NeedsYouInboxService<br/>5 源并行只读聚合 + 排序/计数/降级"]
        VIS["既有可见性/归属过滤<br/>actorFilter · tenant-scope · workspace-scope · KB access"]
        MUT["既有写服务<br/>permission/elicitation · review · workflow · workgroup"]
        NTF["NotificationEventPublisher<br/>+ Web Push 适配器<br/>needsYouKey / 聚焦 URL"]
        GQL --> QJS
        GQL --> NYS
        GQL --> MUT
        QJS --> VIS
        NYS --> VIS
        MUT --> NTF
    end

    subgraph Data["数据与通道"]
        DB[("MongoDB<br/>sessions · bots · controllers · workingdirectories ·<br/>workflowinstances · workgroups · knowledgebase* ·<br/>sessioninteractions · sessionreviews")]
        REDIS[("Redis<br/>既有 session:* / session SSE / 用户 SSE<br/>（无新增检索引擎或缓存键）")]
        PUSH["Web Push<br/>既有 Outbox / Worker / 订阅"]
    end

    RQ -->|"quickJumpSearch / needsYouInbox / mutations"| GQL
    QJS --> DB
    NYS --> DB
    VIS --> DB
    MUT --> DB
    MUT --> REDIS
    NTF --> DB
    NTF --> PUSH
    PUSH --> SW
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/home.graphql` 增量） | 追加式 Query 字段与类型；复用既有 `PermissionToolCall`/`PermissionOption`/`WorkflowNodeStatus`/`WorkflowInstanceUnavailableReason` 类型；无新 mutation；无破坏性字段变更 |
| 后端 | Node.js 24+ / TypeScript strict / Express v5 / GraphQL-Yoga / Mongoose / Vitest | agent-api 进程内薄聚合服务；严格复用既有 service 可见性过滤；索引经幂等迁移管理 |
| 数据 | MongoDB（既有集合，无新集合/字段） | 新增 1 个 `sessioninteractions` 复合索引支撑收件箱；其他只读复用既有索引；不引入搜索服务/缓存 |
| 实时与通知 | 既有用户 SSE + Apollo 轮询 + Redis 既有通道；既有 NotificationOutbox / Web Push / Service Worker | 不新增 SSE 频道或通知类别；Needs You 列表页 5s 轮询 + SSE 失效刷新；Push 载荷追加 `needsYouKey` |
| 前端 | React 19 / TypeScript strict / Vite / Tailwind CSS v4 / Apollo Client v4 / React Router v7 / `useSyncExternalStore` 既有 store 模式 | 不引入拖拽/状态库新依赖；原生 Pointer/Drag 事件 + 纯 reducer；内容保活用 React Portal 注册表；GraphQL Codegen 生成类型 |
| 前端测试 | Vitest `unit`（jsdom）+ `browser`（Vitest Browser Mode / Chromium） | 布局纯 reducer/持久化单测、真实浏览器拖拽/键盘/360px 溢出测试；L3/L4 分层见前端测试架构 |
| 可观测 | pino 结构化日志 + OTel（`packages/observability` 既有单源） | 新增组件日志与低基数 span；不记录会话正文、Diff 内容、语音转写文本与凭据 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层（`contracts/home.graphql`） | 声明 `QuickJumpKind` / `QuickJumpItem` / `QuickJumpResult`、`NeedsYouKind` / 5 类 payload / `NeedsYouItem` / `NeedsYouInbox`、`HomeOverview.needsYouCount` | 字段可空语义、限制（limit 范围、query 长度）、排序/降级/权限边界写入契约注释；下游据此更新生成类型 |
| `QuickJumpSearchService`（agent-api） | 按当前工作区并行检索 7 类可见实体、模糊匹配、稳定排序、截断与降级 | 每源复用既有 service 查询与可见性过滤；候选上限与单分支预算；`Promise.allSettled` 降级；`partial/truncated` 标记 |
| `NeedsYouInboxService`（agent-api） | 并行聚合 5 类待处理项、补充展示上下文、过滤过期/已消解、统一排序、计数与降级 | 复用既有 service 归属/可见性；Review 预计截止时间派生；Workflow 人类节点状态投影；Workgroup 停滞派生与既有常量同源 |
| `home` resolver 增量 | 薄封装新增 Query 字段与 `HomeOverview.needsYouCount`；不新增 mutation resolver | 鉴权 `Not authenticated` 与入参校验；各源降级不拖垮整次查询；不新增业务写入口 |
| 通知载荷增量（agent-api） | 待办类通知追加 `data.needsYouKey`；Web Push 适配器生成聚焦 URL | Outbox `deepLink` 与 Webhook 载荷保持兼容；仅 Web Push 载荷 `url` 优先指向 `/needs-you?focus=` |
| `WorkbenchLayout`（agent-web store + 纯函数） | 会话级多窗格布局状态机、标签动作扩展、比例/预设/持久化/恢复校验、响应式折叠投影 | 纯 reducer 可单测；布局状态与临时凭据分离；`tabId` 稳定；单例标签全局唯一；终端上限既有口径 |
| `Workbench` 视图（agent-web） | 渲染对话 + 1~2 预览窗格、标签栏、右键菜单、拖拽/分割线、空态/折叠提示、预设菜单 | `TabContentHost` Portal 保活已有标签实例；`aria` 分隔条可键盘调整；桌面专属，`<768px` 保持移动形态 |
| `CommandPalette`（agent-web） | 全局 `Cmd/Ctrl+K` 面板：搜索、最近访问、快捷动作、键盘导航、焦点/IME 保护、工作区切换重置 | 唯一快捷键 owner（替换 `QuickCreatePanel` 监听，保留旧自定义事件兼容）；捕获阶段拦截 Monaco/xterm；`network-only` 查询防陈旧权限 |
| 会话命令注册表（agent-web） | 由当前会话视图注册「打开终端 / 打开应用预览」可用性与执行器，供命令面板调用 | 未在会话页或能力不可用时置灰并说明原因；不复制 PTY 令牌/网关选择逻辑 |
| `NeedsYouPage` 与卡片（agent-web） | 移动端一站式聚合视图、倒计时、五类卡片、语音听写、Diff 摘要、连续消解与焦点管理 | 卡片按稳定 key 保持输入草稿；成功/冲突后本地消解 + 失效刷新；独立 `360px` 无溢出；复用既有表单/听写/评审 helper |
| 入口与徽标（`HomePage` / `MainLayout` / 底部导航） | 首页置顶 Needs You 聚集卡、移动端概览 Tab 计数徽标、`/needs-you` 路由 | 4 Tab 不变；徽标数来自 `homeOverview.needsYouCount`，SSE/轮询/动作成功同步；`focus` 深链解析 |
| PWA / Push 深链（`public/sw.js` + 前端路由） | 打开/聚焦 `/needs-you?focus=<key>`，回退既有 `url` | 只接受站内相对/同源 URL；已处理/过期焦点项提示并定位第一条 |

## 3. API 契约设计

### 3.1 `contracts/home.graphql` 增量（完整 SDL 口径）

```graphql
enum QuickJumpKind {
  SESSION
  BOT
  CONTROLLER
  WORKING_DIRECTORY
  WORKFLOW_INSTANCE
  WORKGROUP
  KNOWLEDGE_BASE_DOCUMENT
}

type QuickJumpItem {
  # kind 内唯一；KNOWLEDGE_BASE_DOCUMENT 为 `<knowledgeBaseId>:<documentPath>`
  id: ID!
  kind: QuickJumpKind!
  title: String!
  # 由服务端按 kind 拼装的展示副信息（归属目录/控制器/KB/当前节点等），仅含当前用户可见信息
  subtitle: String
  # 站内路由（以 `/` 开头，不含外链/协议）；前端跳转前仍校验仅站内相对路径
  route: String!
  # 当前请求工作区 id（用于前端丢弃切换工作区前的在途结果）。
  # 可空：有 WorkspaceContext 时返回当前工作区 id；无上下文（半迁移/无头单测）为 null，
  # 前端仅在当前未确定工作区时接受该回退响应，否则丢弃。
  workspaceId: ID
  # ISO 字符串；按实体最近更新时间（KB 文档语义见下），可能 null
  updatedAt: String
}

type QuickJumpResult {
  items: [QuickJumpItem!]!
  # 命中量超过 limit 或任一来源候选被截断时为 true（前端提示继续输入）
  truncated: Boolean!
  # 至少一个来源失败/超时并降级为空时为 true（前端内联提示结果可能不完整，可重试）
  partial: Boolean!
}

# 待处理聚合（Needs You）：五类只读项共用外层结构，按 kind 装配对应 payload
enum NeedsYouKind {
  PERMISSION
  ELICITATION
  SESSION_REVIEW
  WORKFLOW_HUMAN_NODE
  WORKGROUP_STALLED
}

type NeedsYouPermissionPayload {
  requestId: String!
  # 复用 contracts/agent-session.graphql 既有类型；Mongo Mixed 映射前必须清洗：
  # 仅当 toolCall 为对象且含非空字符串 toolCallId 时返回（字段按类型截取，缺失/畸形返回 null），
  # 否则 toolCall=null（不导致非空字段序列化崩溃）。
  toolCall: PermissionToolCall
  # 清洗后的合法选项：仅保留 optionId/name 为非空字符串且 kind ∈ PermissionOptionKind 的项，
  # 丢弃畸形/未知 kind、按 optionId 去重，兜底为 []；不伪造选项。
  options: [PermissionOption!]!
}

type NeedsYouElicitationPayload {
  requestId: String!
  # form | url（仅 elicitation）
  mode: String
  message: String
  # elicitation 表单 schema（既有契约口径）
  requestedSchema: JSON
  # url 模式安全外链（仅 http/https）
  url: String
}

type NeedsYouReviewPayload {
  reviewId: ID!
  files: [String!]!
  summary: String
}

type NeedsYouWorkflowHumanNodePayload {
  instanceId: ID!
  nodeId: ID!
  instanceName: String!
  nodeName: String!
  nodeDescription: String
  # 等待人工处理的节点状态：READY / RUNNING / REWORK（既有 WorkflowNodeStatus）
  nodeStatus: WorkflowNodeStatus!
  # 是否有上游可打回（首节点无上游不可打回）；与 rejectNode 服务端校验同口径
  canReject: Boolean!
  # 工作流实例不可用原因（控制器离线/已删除）；非空时卡片禁用完成/打回并引导接续
  unavailableReason: WorkflowInstanceUnavailableReason
}

type NeedsYouWorkgroupStalledPayload {
  workgroupId: ID!
  workgroupName: String!
  memberId: ID!
  memberSlug: String!
  memberSubject: String
  statusSubject: String
  statusDescription: String
  # 近似的最后活动时间（既有成员运行态口径，非进入空闲精确时刻）
  lastSessionActivityAt: String
  # 升级到人的时间（成员 idleActionAt）；无则 null
  idleActionAt: String
}

type NeedsYouItem {
  # 稳定键：permission:<interactionId> / elicitation:<interactionId> /
  # review:<reviewId> / workflow:<instanceId>:<nodeId> /
  # workgroup:<workgroupId>:<memberSlug>
  key: ID!
  kind: NeedsYouKind!
  # 来源实体主键：PERMISSION/ELICITATION 取 SessionInteraction._id（不是 interactionId；
  # requestId 幂等键在 payload.requestId 与 key 中使用）；SESSION_REVIEW 取 SessionReview._id；
  # WORKFLOW_HUMAN_NODE 取 WorkflowNode.nodeId（与 GraphQL WorkflowNode.id 同值）；
  # WORKGROUP_STALLED 取 WorkgroupMember._id。
  sourceId: ID!
  title: String!
  subtitle: String
  # 目标上下文页路由（以 `/` 开头）；卡片可跳转查看完整上下文
  route: String!
  # 等待开始时间（近似口径：交互/Review 为 createdAt；
  # 工作流人类节点为节点 createdAt/startedAt 的进入等待近似；工作组为升级时间）
  createdAt: String!
  # 权威/派生截止时间：权限审批/问询为 SessionInteraction.expiresAt；
  # Review 为 createdAt + 既有评审超时配置（派生，不落库）；人类节点/停滞升级为 null
  expiresAt: String
  # 通用上下文关联
  sessionId: ID
  # 按 kind 仅对应一个 payload 非空，其余为 null
  permission: NeedsYouPermissionPayload
  elicitation: NeedsYouElicitationPayload
  review: NeedsYouReviewPayload
  workflowHumanNode: NeedsYouWorkflowHumanNodePayload
  workgroupStalled: NeedsYouWorkgroupStalledPayload
}

type NeedsYouInbox {
  # 已过滤过期/已消解并统一排序；长度 <= limit
  items: [NeedsYouItem!]!
  # 所有可处理项总数（未截断前）
  totalCount: Int!
  # totalCount > items.length 时为 true（前端提示仅展示前 N 项）
  truncated: Boolean!
  # 任一来源失败/超时降级时为 true（前端提示可能不完整，可重试）
  partial: Boolean!
}

# 注意：HomeOverview 已定义于 contracts/home.graphql 同一文件，直接在其已有的 type HomeOverview
# 体内追加字段（不是 extend type），既有字段保持不变：
#   type HomeOverview {
#     ...既有字段保持不变
#     needsYouCount: Int!   # 与 needsYouInbox.totalCount 同口径（当前工作区需求待处理数）
#   }
# homeOverview resolver 将其作为并行分支接入既有 degrade<number>(() => needsYouInboxService.count(...), 0, 'needsYouCount')。

extend type Query {
  # 当前工作区可见实体的全局快速跳转只读检索。
  # - query：trim 后为空返回空 items（不扫描全量）；长度上限 100，超限 BAD_USER_INPUT；
  # - limit：缺省 20，允许 1..50，越界 BAD_USER_INPUT；
  # - 未登录：Not authenticated；
  # - 有 WorkspaceContext：按当前工作区返回，workspaceId=context.id；
  # - 无 WorkspaceContext（半迁移/单测无头场景）：按既有 actorFilter(userId) 一期回退运行，
  #   workspaceId=null；需要工作区上下文的 Bot/知识库来源安全跳过（不报 workspace not found），
  #   且 partial=true；
  # - 任何来源错误不阻断其他来源，置 partial=true 并记结构化日志。
  quickJumpSearch(query: String!, limit: Int = 20): QuickJumpResult!

  # 当前工作区 Needs You 聚合收件箱（五类待处理只读聚合）。
  # - limit：缺省 50，允许 1..100，越界 BAD_USER_INPUT；
  # - 未登录：Not authenticated；
  # - 有 WorkspaceContext：按当前工作区过滤；无上下文（半迁移/单测无头场景）沿用
  #   userOwnedFilter(userId)/actorFilter(userId) 一期回退，不涉及需要工作区上下文的 KB/Bot 服务；
  # - 任何来源错误不阻断其他来源，置 partial=true 并记结构化日志。
  needsYouInbox(limit: Int = 50): NeedsYouInbox!
}
```

#### 3.1.1 检索匹配、排序与截断语义

- **归一化**：`query` 做 `trim`、Unicode NFKC 归一化、`toLocaleLowerCase()`；空白切分为 tokens（AND：每个 token 至少命中一个可检索字段；字段内不区分大小写子串匹配；regex 特殊字符全部转义）。空查询直接返回 `items=[]`。
- **各 kind 可检索字段与展示/路由**：

| kind | 来源与可见性口径（复用既有服务） | 可检索字段 | `title` / `subtitle` | `route` |
|---|---|---|---|---|
| `SESSION` | 当前工作区、当前用户归属/可见、未归档（`archivedAt:null`），且与 `sessionService.findAllByUser(userId, { includeWorkflowSessions: false, archived: false })` **唯一口径一致**：同时满足 `workflowInstanceId: null`、`workgroupInstanceId: null`，以及 Bot 会话个人归属过滤 `$and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId }] }]`（普通会话按既有 `actorFilter(userId)` 工作区可见性，Bot 会话严格仅归属当前 `userId`，不得返回同工作区他人的 Bot 会话）；优先直接复用 `findAllByUser` | `title`、`cwd`、`worktreePath`、`worktreeBranch` | 会话标题 / 控制器名或运行目录 | `/sessions/:id` |
| `BOT` | 当前工作区可见 Bot（`bots` 挂 workspace-scope；Bot 为硬删除、无 `deletedAt` 字段，删除即 `deleteOne`，列表查询默认只返回存在行；含工作区 Bot/项目 Bot）；需 `WorkspaceContext`（`botService.list` 的 `requireContext`），无上下文安全跳过 | `name`、`slug`、`description`（不检索人设/记忆正文） | Bot 名称 / 形态与 `slug` | `/bots/:id` |
| `CONTROLLER` | 当前工作区可见且 `status === 'online'` 的控制器（复用既有控制器查询口径；离线/注册中/未绑定不返回） | `name`、`hostname` | 控制器名称 / 类型与在线 | `/settings?controllerId=<id>` |
| `WORKING_DIRECTORY` | 当前工作区可见工作目录（复用 `workingDirectoryService.findAllByUser` 既有口径：已删除/离线控制器下的目录不返回） | `name`、`path`、所属控制器名 | 目录名称 / `控制器名 · path` | `/sessions?workingDirectoryId=<id>` |
| `WORKFLOW_INSTANCE` | 当前工作区可见、未归档、未删除且未完成（`finishedAt` 为空）的运行中工作流实例（复用既有列表可见性） | `name`、当前/最后节点名 | 实例名 / 当前节点或最后节点 | `/workflows/:id` |
| `WORKGROUP` | 当前工作区可见、未软删的活跃工作群组（模型字段 `status='ACTIVE'` 且 `deletedAt: null`，对应 GraphQL `archived: false`；复用既有工作组可见性） | `name`、`goal`（轻量投影，不装配成员/消息明细） | 工作组名 / 成员规模/状态等轻量副信息 | `/workgroups/:id` |
| `KNOWLEDGE_BASE_DOCUMENT` | 可见知识库（按 `knowledge-base-access`：当前工作区 ∪ 本租户全局工作区，且 `resolveKnowledgeBaseAccess().visible && canRead`）下的平台托管文档；**不含仓库只读知识库**；需 `WorkspaceContext`（`knowledgeBaseService.listTree` 的 `requireContext`），无上下文安全跳过且不调用该服务 | `title`、`path`、`tags`、`description` | 文档标题或路径末段 / `知识库名 · path` | `/knowledge-bases/:knowledgeBaseId/:encodedPath`（按既有路由编码工具） |

- **匹配评分（每项）**：全字段精确匹配 > 前缀匹配 > token 边界匹配 > 子串匹配；多 token/多字段命中取组合分；排序固定为 score 降序 → kind 固定顺序（`SESSION`、`BOT`、`CONTROLLER`、`WORKING_DIRECTORY`、`WORKFLOW_INSTANCE`、`WORKGROUP`、`KNOWLEDGE_BASE_DOCUMENT`）→ `updatedAt` 降序（空值末尾）→ `id` 升序，保证同输入稳定可预测。
- **候选与限制**：各来源按“token 最严格字段优先 + 候选上限 `min(max(limit*3, 30), 60)`”取候选并在内存合并评分；总计取前 `limit` 条。`truncated = 任一来源达到候选上限 || 合并命中数 > limit`。各来源之间并行执行，总服务预算控制在 150ms 内（单源超过预算按失败降级为空并在 `partial` 标记），以满足端到端 200ms 目标（客户端防抖 ≤ 80ms + 渲染预算）。无结果时返回空数组而非错误。
- **降级**：单源异常/超时仅记 `warn` 结构化日志并置 `partial=true`；不返回内部错误细节。

#### 3.1.2 Needs You 排序与派生语义

- **有效项判定（全部在服务端过滤，客户端不自行拼装权威状态）**：

| kind | 来源聚合（只读） | 判定条件 | 可见性/归属边界 | 动作（复用既有 mutation） |
|---|---|---|---|---|
| `PERMISSION` | `sessioninteractions`（`kind=PERMISSION`） | `status=PENDING` 且 `expiresAt > now` | 当前用户归属的交互，且所属会话在当前工作区可见（复用 `sessionInteractions` 归属校验口径） | `respondPermission(requestId, outcome='selected'/'cancelled', optionId)` |
| `ELICITATION` | `sessioninteractions`（`kind=ELICITATION`） | `status=PENDING` 且 `expiresAt > now` | 同上 | `respondElicitation(requestId, action, values)` |
| `SESSION_REVIEW` | `sessionreviews` | `status=PENDING` 且 `createdAt + 评审超时配置 > now`（派生截止时间，不落库） | 既有 Review 归属口径：`userId` 为个人归属 + 当前租户 + 所属会话在当前工作区可见；不放宽为同工作区互见 | `submitSessionReview(id, {fileReviews:{}, comment, status})` |
| `WORKFLOW_HUMAN_NODE` | `workflowinstances.nodes` | `type=HUMAN` 且 `status ∈ {READY, RUNNING, REWORK}`；实例未删除、未归档、未完成 | 复用既有工作流实例当前工作区可见性（`actorFilter` + workspace-scope）；不可用实例仍返回但带 `unavailableReason` | `completeHumanNode(instanceId, nodeId, input)` / `rejectNode(instanceId, nodeId, reason)` |
| `WORKGROUP_STALLED` | `workgroups` + `workgroupmembers` + 成员会话状态 | 工作组 `status=ACTIVE` 且未软删；成员 `state=ACTIVE` 且 `idleActionCount >= 2` 且其会话 `sessionStatus === 'idling'`（与既有 `idleStalled` 派生同口径，常量取服务端单一来源） | 复用既有工作组当前工作区可见性 | `nudgeWorkgroupMember(id, memberId, note)`；跳转 `/workgroups/:id` |

- **统一排序（服务端返回有序）**：先按“是否有 `expiresAt`”分组——有截止时间的项在前，组内 `expiresAt` 升序（越早到期越前）；无截止时间的项在后，按紧迫度 `WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE > SESSION_REVIEW（无截止兜底时）`，同紧迫度按等待更久优先（`createdAt` 升序）→ `key` 升序。已过期/非 PENDING/已删除引用直接过滤，不返回“已过期卡片”。权限 15 分钟、提问 30 分钟与 Review 超时严格复用既有服务常量，不新增时限配置。
- **派生字段口径**：Review `expiresAt` 由既有评审超时配置（`getMcpReviewTimeoutMs` 同源）与 `createdAt` 派生，仅用于排序与展示，不落库；Workflow 人类节点不假设精确进入 READY 时间，`createdAt` 取节点可证明的等待近似（`startedAt ?? createdAt`），不伪造截止时间；Workgroup 升级时间取 `idleActionAt`；权限/问询取权威 `SessionInteraction.expiresAt`。
- **数量与分页**：`totalCount` 为全部有效项数；`items` 按排序截取前 `limit` 条；`truncated` 标记截断；不提供游标分页（待办是瞬时高优集合，处理动作使其自然收敛）。不提供缓存/轮询内快照持久化。

### 3.2 既有 mutation 复用与客户端冲突收敛（无新增 mutation）

| 卡片动作 | 复用 mutation | 权限/只读口径 | 成功/冲突处理 |
|---|---|---|---|
| 允许一次 / 始终允许 / 拒绝 | `respondPermission`（`outcome='selected'` + `optionId`；无选项/取消时沿用既有 `cancelled` 口径；选项来自 `permission.options`，不伪造） | 既有 `Todo/Interaction` 归属校验（`userId`、租户、会话可见）；CAS `PENDING→终态` | 成功：本地移除该 key + 失效刷新 + 计数收敛；抛 `Todo item not found or already handled`：按已消解移除并刷新；其他错误：保留卡片+行内错误 |
| 问询接受/拒绝 | `respondElicitation`（表单值由既有 `elicitation-form` helper 收集；链接模式先校验 http/https 并按既有行为） | 同上 | 同上 |
| Review 通过/驳回/仅评论 | `submitSessionReview`（`fileReviews={}`；驳回/仅评论的非空 `comment` 为**前端用户体验校验**，与既有 `MobileReviewView`/`ReviewPanel` 一致；服务端 `validateReviewSubmission` 只校验结构/键域/数量/文本长度 ≤10,000/类型，不强制 `reject`/`comment` 的 `comment` 非空，本方案不改变该服务行为） | 既有 `userId` 归属 + 当前租户；CAS `PENDING→终态` | 成功移除；`Review not found or already resolved` 按已消解；`BAD_USER_INPUT` 保留卡片并展示可读原因 |
| 工作流人类节点通过/打回 | `completeHumanNode(instanceId,nodeId,input)` / `rejectNode(instanceId,nodeId,reason)` | 既有实例归属 `actorFilter` + 工作区写入校验 + 实例可用性校验（控制器离线/已删除拒绝）；全局工作区只读角色（`useWorkspaceAccess().readOnly`）前端提前禁用并说明 | 成功移除并刷新；状态已变化/实例不可用按服务端错误提示（不可用卡片提前禁用提交）；成功/冲突后失效刷新 |
| 工作群组停滞成员催促 | `nudgeWorkgroupMember(id,memberId,note)` | 既有组归属/成员归属、ACTIVE/idling 校验与只读校验；全局工作区只读角色（`useWorkspaceAccess().readOnly`）前端提前禁用并说明 | 成功移除并刷新；已恢复/归档/销毁等 `INVALID_STATE`/`NOT_FOUND` 按已消解刷新；其他错误提示 |

- **无新业务错误码**：查询入参错误使用既有 `BAD_USER_INPUT`；未登录使用既有 `Not authenticated`；动作错误逐字沿用既有 mutation 错误文案/`extensions.code`。前端仅对“已处理/已消解/状态已变化”集合做“移除+刷新+提示已消解”，其他错误保留输入与卡片。
- **搜索/映射容错（防单条畸形数据拖垮整次查询）**：`NeedsYouItem` 由 Mongo `Mixed` 字段装配的 payload 必须先按契约类型清洗——权限 `toolCall` 仅当为对象且 `toolCallId` 为非空字符串时构造（否则 `null`），`options` 只保留 `optionId`/`name` 非空字符串且 `kind ∈ {allow_once,allow_always,reject_once,reject_always}` 的项（按 `optionId` 去重，兜底 `[]`）；问询 `mode` 仅 `form`/`url` 否则 `null`，`message`/`url` 非字符串则 `null`，`requestedSchema` 非 plain JSON 则 `null`；Review `files` 仅保留非空字符串路径；人类节点/工作组成员必填字符串缺失时跳过该条并 `warn` 日志（不记正文）。每条 item 装配独立容错（单条失败跳过，不影响整表）。

### 3.3 鉴权与多租户边界

- 所有查询/mutation 走既有 GraphQL 鉴权（登录态 + 请求工作区上下文 `x-workspace-id` / 既有 fallback 个人全局工作区）；**不新增接收 `userId` / `tenantId` / `workspaceId` 的入参**，归属一律取请求上下文，防止越权枚举。
- `quickJumpSearch` 每一类来源必须复用该领域既有可见性入口，不得新写更宽的条件：
  - `actorFilter(userId)` + `tenant-scope` + `workspace-scope`（会话、WorkflowInstance、Workgroup、Controller/WorkingDirectory、Bot）；
  - `SESSION` 来源必须与 `sessionService.findAllByUser(userId, { includeWorkflowSessions: false, archived: false })` 口径完全一致：`archivedAt: null`、`workflowInstanceId: null`、`workgroupInstanceId: null`，并叠加 Bot 会话个人归属过滤 `$and: [{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId }] }]`；普通会话遵循既有工作区可见性，Bot 会话严格仅当前 `userId` 可见（禁止同工作区成员互见）；若自建查询必须以该服务为唯一口径来源，不得遗漏任一条件；
  - 控制器 `online` 与工作目录“控制器在线且未删除”既有过滤；
  - 知识库唯一判定源 `resolveKnowledgeBaseAccess`（`visible && canRead`），可见集 = 当前工作区 ∪ 本租户全局工作区；仅平台托管知识库；
  - 归档/软删/已完成过滤沿用各领域既有口径。
- **无 `WorkspaceContext` 的回退边界（半迁移/无头单测场景）**：`getWorkspaceContext()` 缺失时，`quickJumpSearch` 按既有 `actorFilter(userId)` 一期回退（普通会话/控制器/工作目录/运行中工作流/活跃工作组），`workspaceId` 返回 `null`；需要请求工作区上下文的服务（Bot 的 `requireContext`、知识库 `requireContext`）**安全跳过**并返回空，不调用服务、不抛 `workspace not found`，结果置 `partial=true`；`needsYouInbox`/`needsYouCount` 在无上下文时仅走用户自有/既有 `userOwnedFilter(userId)`/`actorFilter(userId)` 回退，不涉及 KB/Bot 服务。前端对 `workspaceId === null` 的响应只在当前尚未确定工作区时接受，有明确当前工作区时丢弃。
- `needsYouInbox` / `needsYouCount` 五类来源复用既有归属：`SessionInteraction`、`SessionReview` 为用户所有（Review 不放宽为同工作区互见），并叠加“所属会话在当前工作区可见”；`WorkflowInstance`、`Workgroup` 走既有工作区资源可见性；不汇总他人私有交互/Review；不新增租户级共享可见性。
- 卡片动作全部复用既有写服务：`respondPermission`/`respondElicitation`/`submitSessionReview` 既有归属与 CAS；`completeHumanNode`/`rejectNode` 既有 `actorFilter`、只读/控制器可用性校验；`nudgeWorkgroupMember` 既有组 ACTIVE、成员 ACTIVE/idling 与写权限校验。聚合查询本身只读、不改变任何状态。
- 组装结果时只投影展示所需字段；跨工作区/无权限/不存在统一不返回，不在 `partial/truncated/totalCount` 中隐式泄露存在性（失败来源只标 `partial`）。

### 3.4 通知与 Web Push 深链增量（非新增 GraphQL 类型）

- **稳定键约定**与 `NeedsYouItem.key` 同源：`permission:<interactionId>`、`elicitation:<interactionId>`、`review:<reviewId>`、`workgroup:<workgroupId>:<memberSlug>`；工作流人类节点为 `workflow:<instanceId>:<nodeId>`（当前无独立推送事件，预留给后续推送共用）。
- **Outbox `data` 增量**：`NotificationEventEnvelope.data` 追加可选 `needsYouKey?: string`；现有 `deepLink` 不变，**Webhook 出站内容与既有字段保持完全不变**。待办类既有事件（permission/elicitation todo、`session.review.requested`、`workgroup.idle.escalated`）在入站时按已有引用 id 拼装 `needsYouKey`；`workflow_intervention`（AI 节点停滞干预）不属于 Needs You 五类，不新增该键/不改变其深链。**`WebhookChannelAdapter.buildWebhookPayload` 的显式字段白名单与 `contracts/notification-webhook.md` 保持完全不变，Webhook 出站 `data` 不携带 `needsYouKey`。**
- **Web Push 载荷增量**：`WebPushChannelAdapter` 在 `payload` 中追加 `needsYouKey`（若有）并将 `url` 设为 `${frontendOrigin}/needs-you?focus=<encodeURIComponent(needsYouKey)>`（若 `event.workspaceId` 非空追加 `&workspaceId=<encodeURIComponent(workspaceId)>`，便于多工作区自动切换聚焦）；无 `needsYouKey`（其他通知）沿用既有 `event.deepLink`。载荷总大小仍受 ≤4KB 限制（两个参数都很短，不突破）。Outbox 持久化信封保留原 `deepLink` 与原 `data` 语义 + 新增键；`needsYouKey` 仅由 WEB_PUSH 适配器消费。
- **Service Worker 行为**：`push` 将 `needsYouKey` 存入通知 `data`；`notificationclick` 优先使用同源 `needsYouUrl`/按 `needsYouKey` + `workspaceId` 构造 `/needs-you?focus=...&workspaceId=...`（仅站内相对/同源 URL），否则使用既有 `url`；已有同源窗口先 `focus()` 再 `navigate()`，无则 `openWindow()`；不增加离线缓存。
- **前端 `/needs-you` 解析**：读取 `focus` 与可选 `workspaceId`；若 `workspaceId` 存在且不同于当前工作区，先在用户可见的 `myWorkspaces`（`useWorkspaceStore`）中查找，命中则通过既有 `selectWorkspace` 切换并等待上下文同步后加载 `needsYouInbox` 再定位；不在 `myWorkspaces` 中/无权限/不存在时**不切换、不泄露存在性**，按「当前工作区未找到该待办（可能已处理、已过期或位于其他工作区）」提示并聚焦当前第一条；无 `workspaceId` 时在当前工作区匹配；命中当前列表项则滚动并高亮聚焦；未命中提示已消解并聚焦首项；`focus` 变化时重新定位；不因深链改变任何权限范围。
- **不新增**：通知类别、通知偏好开关、事件类型、Outbox 集合字段（`data` 为既有 JSON 字段的扩展键，不新增数据库列/索引）、Webhook 契约字段或 Redis 通道。

## 4. 数据模型

### 4.1 数据库（MongoDB）

**无新增集合、无新增持久化字段、无新增状态机。** Needs You 是跨上下文派生读模型；快速跳转是只读检索。以下为契约对应的读模型（不落库）：

#### `QuickJumpItem`（派生读模型，不落库）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | ID | kind 内唯一；KB 文档为 `<kbId>:<path>` |
| kind | QuickJumpKind | 7 类之一 |
| title / subtitle | String / String? | 展示标题与副信息（服务端按可见来源拼装） |
| route | String | 站内路由（由实体主键派生） |
| workspaceId | ID? | 有 `WorkspaceContext` 时为当前工作区 id；无上下文（半迁移/无头场景）为 null，供客户端丢弃陈旧响应 |
| updatedAt | String? | 实体最近更新时间（ISO） |

#### `NeedsYouItem`（派生读模型，不落库）

| 字段 | 类型 | 说明 |
|---|---|---|
| key | ID | 五类稳定键（见 §3.1/§3.4，用于列表 key、深链 focus 与本地消解匹配） |
| kind | NeedsYouKind | 5 类之一 |
| sourceId | ID | 来源实体主键：交互=`SessionInteraction._id`（请求幂等键 `interactionId` 仅用于 `key`/`payload.requestId`）；Review=`SessionReview._id`；人类节点=`nodeId`；工作组成员=`member._id` |
| title / subtitle | String / String? | 来源上下文展示 |
| route | String | 来源页面路由（会话/Review 深链、工作流实例、工作组） |
| createdAt | String | 等待开始近似时间（见 §3.1.2） |
| expiresAt | String? | 权威或派生截止时间；无截止为 null |
| sessionId | ID? | 关联会话（会话交互/Review/人类节点节点会话） |
| permission / elicitation / review / workflowHumanNode / workgroupStalled | 各自 payload? | 仅对应 kind 非空 |

### 4.2 索引与迁移

| 集合 | 变更 | 用途 |
|---|---|---|
| `sessioninteractions` | 新增复合索引 `{ tenantId: 1, userId: 1, status: 1, expiresAt: 1 }`（幂等迁移创建，生产 `autoIndex=false`） | Needs You 按当前用户/租户查 PENDING 且未过期交互，避免跨集合全表扫描；既有 `{sessionId,status,expiresAt}` 保持不变 |
| `sessionreviews` | 不新增（复用既有 `{userId,status,createdAt}`；既有 tenant 插件注入） | 收件箱直接以既有索引查询 `userOwnedFilter(userId)+status=PENDING+createdAt>cutoff` 的全部候选，不走 `listByUser` 的 20/50 条展示上限 |
| `workflowinstances` | 不新增（复用既有 `{tenantId,resourceWorkspaceId,archivedAt,createdAt,_id}` 等分页归属索引 + workspace scope 过滤活跃实例；服务层对候选实例做 `nodes` 中 HUMAN 状态筛选，候选规模受活跃实例数约束并有上限保护） | 工作流人类节点待办投影 |
| `workgroups` / `workgroupmembers` | 不新增（复用既有工作区作用域与 `deletedAt` 查询索引；先取工作区活跃组，再按 `idleActionCount >= 2` 候选与成员会话状态批量判定） | 停滞升级投影 |
| `knowledgebasedocuments` / `knowledgebases` | 不新增（复用 `{knowledgeBaseId,path}` 唯一索引前缀与库级可见集列表） | KB 文档检索按可见 KB id 范围限定，子串 regex 在限定集内候选化；无 `WorkspaceContext` 时该分支直接跳过、不调用服务 |

> 不引入外部搜索索引/Redis 缓存；权限随时可变，不做跨请求缓存，避免陈旧权限泄露。

### 4.3 本地存储（`localStorage`）

| Key | 结构（版本化） | 约束 |
|---|---|---|
| `zag:workbench-layout:v1:<userId>:<sessionId>` | `{ version: 1, layout: LayoutSnapshot, tabs: TabDescriptor[][] }`；`LayoutSnapshot` 含根方向 `chat | previewArea`、比例、预览区拆分方向/比例、窗格顺序与激活窗格、预设 id；`TabDescriptor` 仅保留可恢复字段（kind + 非临时主键/path/reviewId/git/pr/app 配置） | 按用户+会话隔离；不存 PTY 令牌/终端连接/临时 diff 正文/二进制内容；读取时做结构/版本/数量校验与回退；非法/旧版本丢弃回默认布局；`version` 升级不兼容时安全清理 |
| `zag:quick-jump-recents:v1:<userId>:<workspaceId>` | `Array<{ kind, id, title, subtitle?, route, visitedAt }>` 最多 10 条，最近在前 | 按用户+工作区隔离；只存展示元信息；不存正文；切换工作区不读取旧键、不展示旧列表；读取时校验 kind/id/route 形态，不合法丢弃 |
| `theme`（既有） | 既有明暗/跟随系统偏好 | 命令面板「切换深浅色」复用既有 `setTheme`，不新增存储键 |

> Needs You 卡片草稿（问询表单、Review 意见、人类节点产物/打回理由）在页面生命周期内按 `NeedsYouItem.key` 保留在组件状态，轮询刷新/列表重排不卸载输入组件；不持久化到 `localStorage`（不落敏感/业务正文），离开页面后丢弃。

### 4.4 缓存与临时数据

- 不新增 Redis key/TTL、不新增 SSE 频道；QuickJump 与 NeedsYou 查询均为无缓存实时读（GraphQL 层不落 Apollo cache 作为权限事实源：`network-only`/`no-cache` 拉取，仅当前页面内存态缓存列表）。
- 既有 `session:message` / `session:status` / 用户 SSE `session_interaction` / `session_review_*` 继续作为实时失效来源；无 SSE 覆盖的工作流/工作组项由 Needs You 页面 5s 轮询兜底。

## 5. 核心机制设计（技术设计，不含实现步骤）

### 5.1 多窗格工作台布局状态机

#### 5.1.1 布局模型（概念接口）

```ts
type PaneId = string; // 稳定窗格 id（会话内唯一）；对话叶固定为 'chat'

interface PreviewPaneState {
  id: PaneId;
  tabs: PreviewTab[];        // 复用既有 file/review/git/pr/app/terminal（及未来 TUI）联合
  activeTabId: string | null;
  // 显式拆分产生的空窗格保留放置区；否则空窗格在关闭/移动后自动回收
  explicitEmpty?: boolean;
}

interface WorkbenchLayoutState {
  version: 1;
  rootDirection: 'horizontal' | 'vertical'; // 对话与预览区方向（沿用并扩展既有 splitMode 语义）
  chatRatio: number;                         // 对话占根拆分比例（钳制区间）
  previewSplit: null | {                     // 仅当存在 2 个预览窗格
    direction: 'horizontal' | 'vertical';    // horizontal=三列并排；vertical=右侧上下
    ratio: number;                           // 主/次预览窗格比例（钳制区间）
    firstPaneId: PaneId;
  };
  panes: PreviewPaneState[];                 // 0 / 1 / 2 个预览窗格（最多 2）
  activePaneId: PaneId | null;
  presetId: 'coding' | 'frontend' | 'review' | 'focus' | null;
  // 既有会话级 Tab 不变量保持：nextReviewOrdinal / reviewOrdinals 会话级共享
  nextReviewOrdinal: number;
  reviewOrdinals: Record<string, number>;
  live: boolean; // 实时文件跟踪（既有，临时态不持久化）
}
```

- 预览窗格上限 2、标签上限与单例约束：`git` / `pr` / `app` 全局单例（同一会话跨窗格至多 1 个，重复 `open*` 定位到所在窗格并激活）；`review` 按 `reviewId` 幂等且序号会话级共享；`file` 保留 pinned/预览两个槽位语义（pinned 同路径就地更新；共享预览槽位仍至多 1 个——在**目标窗格内**或全局？技术设计：沿用既有“至多一个共享预览标签”收窄为**跨全工作台至多一个未固定文件预览标签**，避免多个窗格各留一个临时预览堆叠；`activate` 目标落点窗格）；`terminal` 单会话仍最多 2 个（跨窗格统一计数，关闭仍触发既有终端回收/PTY 关闭）。
- 每个窗格的 `activeTabId` 必须属于该窗格 `tabs`，空窗格为 null；`activePaneId` 必须存在于 `panes`（无预览窗格时为 null）。打开类动作默认落点为 `activePaneId`（无窗格时按上次/单一预览窗格或自动创建首个预览窗格），以保持既有 `openFile/openReview/openGit/openTerminal/openPr/openAppPreview` 调用方零行为回归（store 对外保留既有动作方法，语义映射到活动窗格；新增可选 `paneId` 参数与布局动作）。

#### 5.1.2 动作与不变量（纯 reducer）

| 动作 | 语义与约束 |
|---|---|
| 既有标签动作 `openFile/openReview/openGit/openPr/openTerminal/openAppPreview/update* /closeTab/setActive/updateTerminalPtyId` | 映射到目标窗格（默认活动窗格）；单例标签已存在时激活其所在窗格；`closeTab` 关闭激活标签回退邻近标签（右优先/左次之），并遵循空窗格回收规则 |
| `moveTab(tabId, targetPaneId, index?)` | 跨窗格移动（含拖拽/右键菜单）；保持 tab 身份与 `version`/内部状态；同窗格移动调整顺序；目标窗格已有单例冲突时拒绝或合并为激活既有单例（技术决策：拒绝并提示避免丢状态） |
| `splitTab(tabId, direction: 'right' | 'down')` | 新建第 2 个预览窗格（或按方向转换现有拆分方向）并**移动**该标签到新窗格；首个预览窗格保留其余标签（可显式空）；已有 2 个预览窗格时仅允许移动到已有窗格/切换拆分方向，不创建第 3 个；方向映射：`right` → 预览区 `horizontal`（三列），`down` → 预览区 `vertical`（右侧上下） |
| `closePane(paneId)` | 合并该窗格标签到另一窗格（保持全局单例/共享预览合并规则，不丢标签），恢复单预览窗格；若为唯一预览窗格则进入无预览/专注对话 |
| `resizeRoot(ratio)` / `resizePreviewSplit(ratio)` | 钳制到最小尺寸约束（对话最小宽度、预览窗格最小宽度/高度与容器尺寸联动）；比例驱动 CSS Grid/Flex；键盘分隔条步进调比例，双击重置默认 |
| `applyPreset(presetId)` | 见 5.1.3 映射；不静默关闭用户标签（合并窗格保留标签）；不重建终端/应用预览实例 |
| `setActivePane/pane`、`setActive` | 更新活动窗格/标签；终端/应用预览常驻挂载只切换隐藏态 |

- **撤销/回退**：不提供全量撤销栈；单步操作可逆（拆分后关窗格/拖回；预设可切回单栏/自定义布局保留至下一次预设）。预设本身是显式覆盖布局结构，但**不丢弃标签**。
- **持久化触发**：布局、比例、预设、标签描述在 reducer 结果（非临时 `live`）变化后按 100ms 合并写 `localStorage`；存储异常（配额/隐私模式）降级为纯内存并记 `warn`，不影响使用。
- **恢复校验**：解析 `version=1` 且字段类型/范围合法；`panes.length <= 2`；比例钳制；去重单例；恢复 `review`/`file`/`git`/`pr`/`app` 标签（重新查询当前数据；不恢复旧 diff 快照/旧 app 页面令牌）；**不恢复 `terminal` 标签**（终端无持久化实体、令牌内存态，忽略并提示可重新开启）；未知 kind 忽略；失败整体回退默认单选布局并清非法存储。

#### 5.1.3 预设模板映射（结构 + 标签归属，不丢标签）

| 预设 | 根方向/比例 | 预览窗格结构 | 标签分配/缺失时行为 |
|---|---|---|---|
| `coding`（编码） | `horizontal`，对话 ≈ 38%｜预览 ≈ 62% | 单预览窗格 | 优先激活/保留文件、Review、Git；若无可用标签且会话支持 Git，打开 `git` 单例（既有 `openGit` 语义）；无内容时展示空态 |
| `frontend`（前端调试） | `horizontal`，对话 ≈ 38%｜预览区 ≈ 62% | 预览区 `vertical` 上下拆分（上：应用预览；下：终端） | 将 `app` 标签归属上窗格（若不存在则按当前会话控制器打开 `app` 单例，无控制器/网关不可用时上窗格空态提示）；终端标签归属下窗格（若不存在且控制器 `ptyAvailable` 且未达 2 上限，经既有「新建终端」入口发起；不可用/达上限时下窗格空态说明原因）；其他标签保留在主窗格 |
| `review`（Review） | `horizontal`，对话 ≈ 32%｜预览 A ≈ 36%｜预览 B ≈ 32% | 预览区 `horizontal` 左右拆分 | `review` 标签归 A 窗格（若存在待处理 Review 且无已开标签，按既有自动打开入口打开首个待处理项）；`file`/`app` 标签归 B 窗格（无则空态/提示）；`git`/`pr` 保留在 A；不伪造 Review |
| `focus`（专注对话） | 保持现有方向，隐藏预览区（`panes` 状态保留在内存/存储中） | 无可见预览窗格 | 退出专注时恢复原布局与标签；等价于既有 `chat` 模式 |

- 标签不属于预设目标类型时一律留在主预览窗格/保持相对顺序，避免切换预设导致标签丢失；合并窗格时保持全局标签顺序稳定、激活原活动标签。

#### 5.1.4 有状态内容跨窗格保活

- 既有 `PreviewPane` 的终端/应用预览通过“按 tab 常驻挂载 + `hidden` 切换”保持连接/iframe 状态；多窗格移动若将子树在不同父容器间 React 重挂载会销毁连接/iframe。因此引入**单实例内容宿主注册表**：每个标签的渲染节点只创建一次（按 `tabId` 稳定键），通过 React Portal 挂载到当前所属窗格的内容槽；窗格结构/标签归属变化只更新 Portal 目标，不卸载组件实例。非激活标签/隐藏窗格内容隐藏不卸载（终端、应用预览保持会话；关闭标签时按既有逻辑释放）。
- 文件/Review/Git/PR 等无连接标签保持同样宿主机制，避免轮询刷新/拖拽时重复拉取与丢失滚动位置/输入草稿。

#### 5.1.5 响应式折叠（无损投影，不修改持久化 layout）

| 视口宽度 | 生效投影 | 状态保留 |
|---|---|---|
| `>= 1280px` | 应用完整持久化布局：最多 2 个预览窗格，支持三列 / 右侧上下 / 对话上下拆分 | 正常编辑并持久化 |
| `1024px–1279px` | 最多 1 个可见预览窗格：优先显示活动预览窗格；若持久化布局含 2 窗格，提供紧凑「窗格 A / B」切换器访问另一窗格标签；根方向可切换左右/上下 | 持久化布局/标签归属/比例保持不变，不写回折叠结果 |
| `768px–1023px` | 单栏投影：对话与当前预览内容通过既有分屏/标签切换访问；保留当前活动预览标签、不展示多窗格编排控件 | 同上；控件隐藏，恢复宽度后自动展示完整布局 |
| `< 768px`（移动端） | 既有移动端形态：会话全屏；Review 经既有 `MobileReviewView`；分屏预览保持桌面端提示；`/needs-you` 为移动主入口 | 桌面布局存储保留（若有），移动端不展示编排 |

- 通过 `matchMedia`/`resize` 订阅推导 `effectiveLayout`；规则是**纯函数** `projectEffectiveLayout(layout, viewportWidth)`；断点切换仅改变投影与可用操作，不变更已被持久化的 `WorkbenchLayoutState`；`effectiveLayout` 中隐藏窗格内容仍由内容宿主以隐藏态保持（或按需暂停非必要轮询，终端/应用预览不断流）。
- 新增会话/无存储默认值：尊重可复用当前会话布局？默认单预览窗格（沿用既有分屏默认宽屏横向/窄屏纵向）或单栏由既有 `splitMode` 默认值承接；用户选预设后保存；`focus` 不覆盖已保存多窗格结构，退出即恢复。

#### 5.1.6 交互与可访问性

- 拖拽：标签栏使用 Pointer/Drag 事件，dragover 窗格投放高亮，支持键盘替代（右键菜单/上下文菜单 + 可聚焦菜单项）实现同等移动/拆分。右键菜单不阻断既有浏览器菜单在其他区域。
- 分隔线：`role="separator"`、`aria-orientation`、`aria-valuenow/min/max`，可聚焦并用方向键微调比例（±5%）、`Home/End`（极值钳制）、`Enter` 或双击重置；比例改变不改变标签状态。
- 溢出防御：窗格内容 `min-w-0`、`overflow-hidden`/内部滚动；标签栏横向滚动；不使用 `<12px` 字号；触控/鼠标热区符合 UI/UX 规范；折叠提示使用语义信息条不覆盖内容。
- `SessionHeader` 既有分屏切换器扩展为布局/预设入口（编码/前端调试/Review/专注对话/拆分方向/关闭窗格）；保留既有 `splitMode` 概念兼容（`chat` ≡ `focus`，`horizontal/vertical` 映射根方向）。

### 5.2 全局命令面板与 quickJumpSearch

#### 5.2.1 客户端架构与快捷键隔离

- `MainLayout` 挂载唯一全局 `CommandPalette`（桌面端 `< 1024px` 不渲染交互入口？桌面窄屏可保留快捷键但不显示移动端专属；移动端 `<768px` 不绑定快捷键与入口，符合移动极简规范；平板键盘可选启用，遵循 `useIsMobile` 区分）。原 `QuickCreatePanel` 的全局快捷键监听、`agent-web:open-quick-create` 自定义事件、`ActivityRail` 快捷新建入口统一收敛到命令面板（保留旧事件名兼容 ActivityRail，打开面板并定位快捷动作区）。
- 快捷键捕获：`window` 捕获阶段监听 `keydown`，判定 `(metaKey || ctrlKey) && key.toLowerCase()==='k'` 且 `!event.isComposing && event.keyCode !== 229`；`preventDefault()` + `stopPropagation()` 阻断 Monaco/终端/浏览器本地处理；若当前已有更高优先级的阻塞模态（如未关闭的原生确认框/登录弹窗？定义：命令面板自身开合优先，其他 Dialog 打开时仍可呼出并叠层？为避免嵌套焦点混乱，若存在 `[data-command-palette-blocked]` 或 `aria-modal=true` 的既有全局弹窗则忽略快捷键；具体由 Dialog 栈标志控制）。打开前记录 `document.activeElement`（若为输入/终端/编辑器）并在关闭（Esc/遮罩/选择后）恢复焦点；选择实体跳转后由目标页决定焦点；选择动作打开既有弹窗时由弹窗承接焦点。面板内 `role="dialog"` + `aria-modal`，输入 `role="combobox"`，结果列表 `role="listbox"`/选项 `role="option"`，使用 `aria-activedescendant` 保持输入焦点；上下键选中（跨分组连续循环，含快捷动作与结果）、Enter 执行、Esc 关闭、Tab 焦点陷阱。
- 面板打开时切换为固定浮层（`bg-popover` 语义层），不改变路由；关闭后清理搜索定时器与在途请求序号。

#### 5.2.2 搜索状态机与查询策略

- 状态：`query`（受控、最大 100 字符）、`mode`（`idle` 空查询 → 最近访问 + 快捷动作；`searching` 查询实体 + 本地过滤快捷动作；`error` 可重试）、`results`、`selectedIndex`、`recent`、`actions`、`partial/truncated`。
- 输入变化：`< 80ms` 防抖后 trim；空查询不调用后端（直接展示本地最近 + 动作）；非空以 `network-only`/`no-cache` 调 `quickJumpSearch({query, limit:20})`，携带递增 `requestSeq`；响应回来若与当前 query/seq/工作区不匹配则丢弃（防陈旧覆盖）：`workspaceId` 非空时必须等于当前工作区 id，`workspaceId === null` 仅在客户端尚未确定当前工作区（无上下文初始回退）时接受，否则丢弃；支持取消订阅/组件卸载忽略（Apollo 请求不可真正 abort 时以忽略结果保证正确）。
- 本地输入 `AbortController` 仅用于组件 unmount 清理；错误展示内联重试且保留最近/动作；`partial` 展示轻提示。
- 工作区切换：订阅 `useWorkspaceStore` 当前工作区 id；变化时关闭结果/清空 query、清空本地内存 recent 并重新读取新工作区最近键（或空），若面板开启保持开启且聚焦输入框；在途响应因 `workspaceId` 不一致/seq 重置被丢弃。
- 最近访问：key 规则见 §4.3；写入时机为（a）命令面板选中实体成功导航（携带结果 `title/subtitle/kind/id/route`）；（b）MainLayout 对可识别详情路由（`/sessions/:id`、`/bots/:id`、`/workflows/:id`、`/workgroups/:id`、`/knowledge-bases/:kbId/*`）的访问在能获取到标题（Apollo 缓存/页面数据）时补记；（c）未知标题不写入，避免脏条目。最多 10 条按 `visitedAt` 降序，去重按 `kind:id`；读取时仅接受已知 kind 与站内 route 且工作区匹配。
- 结果渲染：统一列表（分组显示「快捷动作」与「搜索结果」/「最近访问」），每项含类型图标、标题、命中高亮（按 query tokens 做纯文本分段高亮，不解析 HTML）、副信息、右侧类型徽标；键盘选择跨组连续；`truncated` 时尾部提示「继续输入以缩小范围」；无结果空态展示可用快捷动作。
- 快捷动作注册表（前端本地）：
  - `new-session`：打开既有 `NewSessionDialog`（不改变既有控制器选择/创建链路）；
  - `instantiate-workflow`：沿用原 `QuickCreatePanel` 的多在线控制器选择流程，后打开既有 `InstantiateWorkflowDialog`；无在线控制器时提示；
  - `open-terminal` / `open-app-preview`：查询当前会话命令注册表（`SessionView` 注册）：仅当路由位于 `/sessions/:id` 且当前会话可用的对应能力满足时启用（终端：会话可写、`ptyAvailable`、未达上限；应用预览：会话控制器存在）；否则置灰并说明原因（未在会话页/控制器离线/终端不可用/已达上限）；执行时调用与 `SessionHeader` 按钮相同的既有逻辑（在活动预览窗格打开/新建终端或应用预览标签）；
  - `switch-workspace`：在面板内进入二级列表展示 `myWorkspaces`（按租户/角色分组，复用 `workspace.ts` 既有分组），选择后经既有 workspace store 切换并关闭面板；当前不可见工作区不出现；
  - `toggle-theme`：调用既有 `ThemeContext`；展示当前主题并提供明亮/黑暗/跟随系统直接选项（也可视为「切换深浅色」快捷动作，选中在 light↔dark 切换；系统模式切换至当前相反明确主题），写既有 `theme` 键。
- 动作匹配：动作 label/keywords 与输入 query 本地做同口径分 token 子串匹配并排序；空查询固定展示全部动作（按常用顺序），非空时匹配动作与后端结果分区展示。

#### 5.2.3 服务端 quickJumpSearch 实现设计（只读）

- 并行调用 7 类来源的既有可见性查询（见 §3.1.1 表），仅投影检索/展示必需字段（Mongo `.select()`/lean；不加载消息、记忆正文、KB 文档正文、`WorkflowInstance.blackboard`/`prompts` 等重字段；`WorkflowInstance` 轻量字段/节点名按既有投影口径避免 N+1）。
- **`SESSION` 来源唯一口径**：优先直接复用 `sessionService.findAllByUser(userId, { includeWorkflowSessions: false, archived: false })`（或抽取同一过滤构造器并保持完全一致）；其查询条件必须同时含 `actorFilter(userId)`、`archivedAt: null`、`workflowInstanceId: null`、`workgroupInstanceId: null`，并把 Bot 个人归属过滤放入 `$and`：`{ $or: [{ botId: null }, { botId: { $exists: false } }, { userId }] }`（与 `sessionService` 现有实现逐字一致，避免与 workspace-scope 顶层 `$or` 冲突；普通会话在工作区内共享可见，Bot 会话仅本人可见）。不得仅过滤 `archivedAt`/`workflowInstanceId` 而漏掉工作组角色会话或他人 Bot 会话。
- **`BOT` / `KNOWLEDGE_BASE_DOCUMENT` 无上下文边界**：读取 `const ws = getWorkspaceContext()`；`ws` 缺失时直接跳过这两个来源（不调用 `botService.list`/`knowledgeBaseService.listTree`，避免 `requireContext` 抛 `workspace not found`），该分支空结果并置 `partial=true`；`ws` 存在时 Bot 复用 `botService.list(userId)`（Bot 为硬删除，无 `deletedAt` 过滤），知识库复用 `knowledgeBaseService.listTree(userId)` + `resolveKnowledgeBaseAccess` 可见集与 `canRead`，只检索平台托管文档。
- 每类来源：先构造当前工作区/归属过滤条件，再按字段 OR regex（转义、`i` 不区分大小写）或（KB）路径/标题/标签条件匹配；多 token 在服务层对候选内存过滤/评分（避免复杂 regex 组合爆炸），候选 capped；来源内部按既有排序取候选上限；对超时/异常使用 `Promise.race`/timer 包装降级为空（`partial` 标记、结构化 `warn` 日志，不含 query 原文可选；不记录敏感字段）。
- 结果 `route` 拼装按既有前端路由规则（KB 路径编码与 `knowledgeBaseDocHref` 同口径；工作目录/控制器 query 参数在客户端路由中可解析）；`workspaceId` 取 `getWorkspaceContext()?.id ?? null`（无上下文为 null）。
- 不写 GraphQL cache 服务端转换；不新增数据库触发器或后台索引任务。
- 性能预算：并行、字段投影、候选上限、单源 150ms 预算、总 150ms 目标；在验收范围内常规数据量以端到端 `MutationObserver/Performance` 断言 200ms 目标（具体测试用例由下游实现方案展开）。

#### 5.2.4 路由落点约定（含工作目录筛选）

- `/sessions?workingDirectoryId=<id>`：会话列表/上下文面板读取该查询参数并按 `session.workingDirectoryId === id`（或目录路径快照匹配口径）筛选可见会话，顶部展示目录名与清除筛选入口；移动端 `/sessions` 同样生效。目录不存在/不可见/已删除时清空参数并回退完整列表，不报错；直接进入该路由（非从面板跳转）同样生效。
- `/settings?controllerId=<id>`：复用既有控制器设置页入口（在线控制器）；不可见/已删除控制器按既有设置页空/错误态处理。
- `/knowledge-bases/:kbId/*`：KB 文档路径按既有 `knowledgeBaseDocHref` 编码与解码；文档/库不可见时沿用既有页面「不存在」态，不泄露存在性。
- 其余路由（`/sessions/:id`、`/bots/:id`、`/workflows/:id`、`/workgroups/:id`）复用既有详情页；QuickJump 不改变详情页鉴权。

### 5.3 Needs You 聚合服务与移动端卡片链路

#### 5.3.1 后端聚合（只读）

- `NeedsYouInboxService.list(userId, context, limit)` 并行读取 5 个来源：
  1. **SessionInteraction**：复用交互查询/归属逻辑；先按 `{tenantId, userId, status:PENDING, expiresAt:{$gt:now}}`（新索引）取候选，批量加载所属 Session（workspace-scope + 可见性，与 Review 同口径）并过滤当前工作区；批量补会话标题；映射 `PERMISSION`/`ELICITATION` payload（只投影既有展示字段，`requestedSchema` 可能较大但契约上限内）。**Mongo Mixed 容错清洗（必做）**：`permission.toolCall` 仅当为对象且 `toolCallId` 为非空字符串时按白名单字段构造（`title`/`kind` 仅字符串；`rawInput`/`locations` 仅 JSON-safe 值否则 null），否则 `toolCall=null`；`permission.options` 对数组逐项过滤，仅保留 `optionId`/`name` 非空字符串且 `kind` ∈ 既有 `PermissionOptionKind` 枚举（`allow_once`/`allow_always`/`reject_once`/`reject_always`）的项，按 `optionId` 去重、兜底 `[]`；`elicitation.mode` 仅 `form`/`url` 否则 null，`message`/`url` 非字符串则 null，`requestedSchema` 非 plain JSON 则 null；每条 item 装配独立 `try/catch`，异常记录 `warn`（不含正文）并跳过该条，不得因单条畸形 Mixed 数据导致整次 `needsYouInbox` 崩溃；`sourceId = String(SessionInteraction._id)`（`interactionId` 仅用于 `key` 与 `payload.requestId`）。
  2. **SessionReview**：**不调用 `listByUser`**（其 `status=PENDING` 上限 20 / `statuses` 上限 50 且在跨工作区过滤前截断，会漏项/失真）；直接以 `userOwnedFilter(userId) + { status:'PENDING', createdAt: { $gt: new Date(now - getMcpReviewTimeoutMs()) } }` 查询 `SessionReview`（走既有 `{userId,status,createdAt}` 索引，不设展示上限截断），再批量加载所属会话按当前工作区可见性过滤（会话查询在当前工作区上下文下走 workspace-scope，不额外排除工作流/工作组节点会话；无上下文按既有 `actorFilter(userId)` 回退）并补标题；派生 `expiresAt = createdAt + getMcpReviewTimeoutMs()`；映射 `files/summary`（`files` 仅保留非空字符串路径，`summary` 非字符串为空）；`sourceId = String(SessionReview._id)`。
  3. **Workflow 人类节点**：复用既有工作流实例活跃列表/工作区过滤（未归档、未删除、未完成）；对 `nodes` 筛 `type=HUMAN` 且 `status ∈ {READY, RUNNING, REWORK}`；批量解析实例不可用原因（控制器状态/存在性，与 `WorkflowInstance.unavailableReason` 同源）；`canReject = (node.dependsOn ?? []).length > 0`；`createdAt = node.startedAt ?? node.createdAt`（作为等待开始近似）；`sourceId = node.nodeId`（与 GraphQL `WorkflowNode.id` 同值）；映射 payload。
  4. **Workgroup 停滞**：复用工作组活跃/工作区可见列表（不装配消息/未读明细）；筛选含 `state=ACTIVE && idleActionCount >= 2` 成员的组；批量加载这些成员会话的 `status`（同 `member-runtime` 既有批量 2 查询口径，避免逐成员 N+1）；仅保留 `sessionStatus === 'idling'`（与 `idleStalled` 派生一致，常量 `MEMBER_RUNTIME_MAX_IDLE_ACTIONS` 服务端单一来源）；映射 `idleActionAt/lastSessionActivityAt/status*`；`sourceId = String(member._id)`。
- 每来源使用 `Promise.allSettled` + 超时降级（单源失败仅 `partial=true` 并记录结构日志）；合并全部项、按 §3.1.2 规则排序、过滤过期/无效、计数 `totalCount`、截取 `limit`。逐条装配容错（异常项跳过 + warn），确保单条畸形数据不拖垮整表。
- `needsYouCount` 复用同一服务（只计数/不组装大 payload）或在同一加载方法提供 `countOnly` 返回总数；分支失败时按可用来源计数并记录日志。`homeOverview` resolver 将其作为并行分支接入既有 `degrade<number>(() => needsYouInboxService.count(...), 0, 'needsYouCount')`，与 `HOME_OVERVIEW` 既有 15s 轮询/SSE 刷新一致，失败不拖垮首页其他字段。
- 展示上下文补充批量进行（session 标题/工作流名称已在文档内；工作组名在组文档内），不 N+1。

#### 5.3.2 前端数据流、轮询与即时消解

- `/needs-you` 页面使用 `needsYouInbox`（`cache-and-network`/`network-only`，`pollInterval=5000` 仅在页面可见（`document.visibilityState === 'visible'`）且路由激活时生效；隐藏时暂停、恢复可见立即 refetch；遵循 Apollo v4 `loading && !data` 不卸载既有列表/输入框）。首页/导航徽标读取 `homeOverview.needsYouCount`（既有 15s 轮询 + 组件可见性），并在以下时机触发刷新/本地收敛：
  - 既有用户 SSE：MainLayout 收到 `session_interaction` 与 `session_review_*` 时 `refetch(HOME_OVERVIEW)`（当前 Review 已触发；交互补齐）+ 发布前端失效事件通知 `needsYouInbox` refetch；`NeedsYouPage` 同时订阅既有 `user-event-bus` 的 interaction/review 事件与 `subscribeSessionReviewRefresh` 局部刷新；
  - 卡片动作成功/冲突按已消解：用 Apollo `updateQuery`/本地状态从当前列表移除该 key、`totalCount-1`、高亮/焦点移到下一条，同时触发后台 `refetch` 校正（如列表为空展示空态）；同步更新 `HOME_OVERVIEW` 的 `needsYouCount`（`cache.modify` 或 `refetchQueries` 受控避免整页 loading；不卸载输入）；
  - 页面重新可见/获得焦点/路由进入 `/needs-you`：`refetch`；
  - 深链 `focus`：加载完成后按 key 匹配，命中滚动高亮；若同时带 `workspaceId` 且不同于当前工作区：仅在 `useWorkspaceStore().myWorkspaces` 命中时经既有 `selectWorkspace` 切换并等待 workspace 同步后重查、再定位（不泄露不可见工作区存在性）；未命中（已消解/过期/不可见/跨工作区无权限）提示「当前工作区未找到该待办（可能已处理、已过期或位于其他工作区）」并聚焦首项；`focus` 更新时重新定位。
- 卡片状态机（每项独立，key 稳定）：`idle → submitting（禁用按钮/展示进度，防连点）→ removed（成功后消解动画）| error（保留卡片、行内错误与重试，草稿不丢）`；服务端返回“已处理/已过期/状态变化”映射为 `already_resolved` → 与成功相同的消解流程 + toast 说明；网络错误 `error` 可重试。乐观更新只在服务端成功响应后发生（可先标记 submitting；不对未确认写做视觉消失，避免回滚闪烁）。
- 输入草稿与轮询零卸载：卡片组件以 `key` 挂载；表单值/意见/理由保存在卡片自身 state（或按 key 的页面级 draft Map）；列表刷新仅替换 props，不卸载同 key 组件；已处于 `submitting` 的卡片即使刷新后被服务端状态移除，也按已消解收敛并清理；不因 5s 轮询清空用户已输入内容。
- 连续消解动效：`removed` 卡片先折叠高度/淡出（≤180ms，`prefers-reduced-motion` 直接移除），后平滑更新列表；焦点移动到下一条卡片的主操作（或列表容器 `tabindex=-1`）并通过 `aria-live="polite"` 播报「已处理，下一条…/已全部处理」；避免焦点落在已卸载节点。
- 倒计时：卡片以服务端 `expiresAt` 为准，本地 `setTimeout` 精准对齐秒边界更新（没有 `expiresAt` 不空转定时器，沿用 `InteractionCard` 的 `useRemainingMs` 模式）；归零立即本地禁用并显示已过期，下一次刷新由服务端过滤；不在客户端重新定义 15/30 分钟常量，仅按 ISO 时间计算。
- 五类卡片内容与复用：
  - Permission：复用权限选项收敛逻辑（`allow_once` / `allow_always` / `reject*`；无选项时引导前往会话）；展示工具调用摘要（复用 `summarizeToolCall` 思路/表单）；`允许一次` `始终允许`（仅存在 `allow_always` 时）`拒绝`。
  - Elicitation：表单模式复用 `ElicitationFields` / `buildElicitationDefaults` / `collectElicitationValues` / `missingRequiredFields` 既有 helper 与 schema 种植；复杂 schema/未知字段降级为「前往会话处理」；URL 模式校验 http/https 后按既有窗口打开+accept 语义（安全 `noopener,noreferrer`）；语音听写复用 `useDictation`（与 `InputBox` 同一 hook），将识别文本填入当前聚焦/最后一个文本字段，仅追加可编辑文本、不自动提交；录音状态条复用 `DictationStatusBar`；不支持/权限失败沿用既有降级。
  - SessionReview：展示 `summary`、文件数、展开的简化 Diff 摘要（复用既有 `SessionGitStatus`/文件 diff 摘要读取能力或评审文件列表；摘要只读、按需懒加载、超长内部滚动，不加载 Monaco/逐行批注）与总体意见输入（复用语音听写）；通过/驳回/仅评论校验同既有 `MobileReviewView`；「查看完整评审」路由到既有 `MobileReviewView`（`/sessions/:id?review=...`）；提交复用 `submitSessionReview`（`fileReviews={}`）。
  - Workflow 人类节点：展示实例/节点名与描述、节点状态；产物输入可选；「通过」`completeHumanNode`；「打回」需理由二次确认（或行内理由必填，复用 `useHumanNodeActions` 校验语义）；`canReject=false` 时禁用打回并说明首节点无上游；`unavailableReason` 非空禁用提交并提示控制器离线/已删除，提供前往 `/workflows/:id`；全局工作区只读角色（`useWorkspaceAccess().readOnly=true`）提前禁用通过/打回并展示只读原因（后端写服务仍为第二道防线）。
  - Workgroup 停滞：展示组名/成员角色/状态描述/最后活动与升级时间；「催促成员」复用 `nudgeWorkgroupMember`（默认提示语或可选用户输入 note，注意长度限制沿用服务端 schema）；成功后服务端复位停滞周期，卡片消解；「前往工作组」路由 `/workgroups/:id`；全局工作区只读角色（`useWorkspaceAccess().readOnly=true`）提前禁用催促按钮并说明原因。
- 移动端入口：`MainLayout` 底部导航 4 项不变；在 `概览` 项显示 `needsYouCount` 徽标（>99 → `99+`，0 隐藏，`aria-label` 含数量）；`HomePage` 移动端置顶卡（总数、最紧迫前 2~3 条截断摘要、查看全部按钮 → `/needs-you`）；桌面端首页同步聚合卡入口（复用同一查询/count）。**最终裁决**：`/needs-you` 作为顶层聚合页在移动端显示底部 4 项导航（`showBottomNav` 路径列表加入 `/needs-you`），与列表页一致便于随时切换 Tab，不新增第 5 个 Tab；深链进入同样保留底部导航。页面顶部返回/标题 + 计数/刷新状态；空态；`360px` 单列、`min-w-0`、文本 `break-words`/长 Diff 内部 `overflow-x-auto`、触控热区 ≥44px、安全区底部 padding。
- 可观测：结构化日志组件 `quick-jump`、`needs-you-inbox`、`workbench-layout`（前端仅本地诊断日志可选）；字段含 `userId/workspaceId/branch/result/durationMs/partial/truncated/totalCount/kind`，错误进 `err`；**禁止记录**查询正文中的用户输入原文、Diff 内容、语音转写文本、令牌、Schema 表单值与待办正文；span：`quickjump.search`、`needsyou.inbox`（每个来源一个子 span 或属性 `branchCounts`，不逐条高基数）。

### 5.4 Web Push 深链联动时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant SW as Service Worker
    participant App as agent-web（/needs-you）
    participant API as agent-api
    participant OB as NotificationOutbox / Worker
    participant Src as 既有待办事件源

    Src->>OB: enqueue 既有 todo.created / review.requested / workgroup.idle.escalated（data 追加 needsYouKey，deepLink 不变；Webhook 载荷不变）
    OB->>SW: Web Push payload（needsYouKey + workspaceId → url=/needs-you?focus=key&workspaceId=wid）
    U->>SW: 点击通知
    SW->>App: focus 现有窗口 + navigate(url) 或 openWindow(url)
    App->>App: 若 workspaceId 在 myWorkspaces 且不同于当前工作区 → 经既有切换接口切换；否则不切换
    App->>API: needsYouInbox(limit=50)（当前/已切换工作区）
    API-->>App: 有序待办列表
    App->>App: 按 focus key 匹配高亮；未命中（已消解/过期/无权限/跨工作区未切换）提示并聚焦首项
    U->>App: 卡片内一键处理（复用既有 mutation）
    App->>API: respondPermission / respondElicitation / submitSessionReview / completeHumanNode / nudgeWorkgroupMember
    API-->>App: 成功 / 已处理冲突 / 可读错误
    App->>App: 成功或已处理 → 本地移除 + 平滑切下一条 + 失效刷新 + 更新 needsYouCount
    App-->>U: 聚焦下一条 / 全部处理空态
```

- 既有实体深链（`/sessions/:id#interaction-...`、`/sessions/:id?review=...`、`/workflows/:id`、`/workgroups/:id`）仍可用：详情页处理后的 mutation 通过既有 Apollo 缓存/本地事件与 `needsYouInbox` 失效刷新保持一致（返回收件箱或重新进入时不重复出现）；Push 点击优先进 `/needs-you?focus=&workspaceId=` 实现离席一屏批复，深链参数缺失/非法时安全回退 `/needs-you` 或既有 URL，不开放任意外跳；`workspaceId` 不在用户可见工作区列表时不切换、不泄露存在性。
- 不新增通知事件/类别；工作流人类节点当前无推送源，若后续新增事件按 §3.4 稳定键与 `needsYouKey` 约定接入即可（本期不实现）。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 多窗格状态承载 | 引入独立 Zustand 全局 store | 扩展会话级 `stores/preview.ts` 手写 store | 选 B（扩展会话级 store，内部拆纯 reducer + 布局持久化模块） | 沿用既有会话隔离/`useSyncExternalStore`/销毁清理与调用方 API；零新依赖；便于单测 |
| 有状态标签跨窗格保活 | 重挂载子树并让终端/应用重连 | 单实例内容宿主 + Portal 迁移目标容器 | 选 B | 终端 PTY 令牌一次性、应用预览 iframe 状态不宜重建；满足「移动/预设不打断连接」验收 |
| 布局持久化位置/粒度 | 仅全局单一布局 | 按用户+会话版本化持久化 + 视图响应式投影 | 选 B（按用户+会话，折叠不写回） | 不同会话有不同预览组合；刷新恢复与窄屏无损折叠可同时满足；用户隔离防共享浏览器串数据 |
| 快速跳转检索位置 | 前端一次性拉全量再本地过滤 | 后端只读聚合 `quickJumpSearch` | 选 B | 避免前端持有不可见实体数据，严格复用多租户/权限过滤；可按来源降级与排序；不引入外部搜索引擎 |
| Needs You 数据来源 | 新建持久化 Inbox 集合/状态机 | 跨上下文只读聚合 + 复用既有 mutation（TodoItem 保留通知层） | 选 B | 单一事实源在各原聚合；不产生双写/状态漂移；TodoItem 5min TTL 不适合作为权威待办；动作自动继承既有权限/CAS/超时语义 |
| 待办排序与时限口径 | 前端按本地规则排序/复制 15/30min 常量 | 服务端统一过滤排序并复用既有超时常量；前端只按 `expiresAt` 显示倒计时 | 选 B | 多端一致、避免常量漂移；Review 截止时间派生不落库；已过期/已消解不返回到客户端 |
| Web Push 深链改造范围 | 直接把所有通知 `deepLink` 改为 `/needs-you` | 保留 Outbox `deepLink` 与 Webhook，仅 Web Push 载荷追加 `needsYouKey`（及可选 `workspaceId`）并优先指向 `/needs-you?focus=&workspaceId=` | 选 B | 不破坏 Webhook 字段白名单/集成与既有深链契约；移动 PWA 点击直接进入一屏批复；多工作区推送可自动切到用户可见工作区且不泄露不可见工作区 |
| 移动端入口形态 | 新增第 5 个底部 Tab | 保持 4 Tab，概览 Tab 徽标 + 首页置顶卡 + `/needs-you` 路由（作为顶层页展示底部导航） | 选 B | 遵守移动端极简核心规范唯一 4 Tab；徽标突出待处理；专用页保持一屏聚合与 Tab 可切换，无需实现层再裁决 |
| 交互式拖拽实现 | 引入第三方拖拽库 | 原生 Pointer/Drag/Pointer 事件 + 可键盘访问右键菜单/分隔条 | 选 B | 不增加依赖；桌面专属；键盘/无障碍替代路径同等可达；真实浏览器测试可验证 |
| 知识库检索范围 | 含仓库只读知识库（需扫描控制器/维护索引） | 仅平台托管知识库文档（可见集 + canRead） | 选 B | 仓库知识库零持久化、扫描依赖在线控制器与 300s 缓存，不满足 200ms/离线安全；明确写入契约与领域模型边界 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `contracts/home.graphql` 与 GraphQL Codegen 流程 | 新查询类型生成 `agent-web/src/graphql/generated/*`；契约改动后先 codegen/check |
| 依赖 | 既有 `PreviewPane` / `stores/preview.ts` 及 P0-3 `app`、P0-4 `pr`、P1-5 TUI 标签接入 | 新工作台复用现有标签数据结构与渲染组件；未知/新增 kind 以可扩展 union + 默认渲染占位兼容 |
| 依赖 | 各领域既有可见性服务与查询（`sessionService` / `botService` / `controllerService` / `workingDirectoryService` / `workflowInstanceService` / `workgroupService` / `knowledge-base-access`） | 聚合不复制权限规则；若后续既有服务口径变化，聚合自动跟随 |
| 依赖 | 既有 GraphQL mutations 与 `useDictation`/`ElicitationFields`/`MobileReviewView`/会话命令入口 | 卡片与语音能力复用既有实现，不产生第二套提交/听写逻辑 |
| 依赖 | 通知 Outbox / Web Push / Service Worker / 用户 SSE / 既有 `HOME_OVERVIEW` 轮询 | 无新增通知类别；SSE 仅做失效刷新；轮询作为工作流/工作组无 SSE 的兜底 |
| 约束 | 多租户/工作区/只读边界不扩大 | 查询不接收归属参数；动作复用既有写服务校验；聚合只读且不可越权枚举 |
| 约束 | 无新运行时库/搜索服务/持久化集合 | 保持部署与迁移面最小（仅 1 个既有集合索引迁移）；不新增 Redis key/SSE 频道 |
| 约束 | 移动端极简核心与 UI/UX 规范 | 4 Tab 不变；`<768px` 不展示多窗格编排/命令面板；字号 ≥12px、触控 ≥44px、`360px` 无溢出、语义色 Token、无 Emoji 图标、支持减少动效 |
| 约束 | 性能与安全红线 | 快速跳转 p95 ≤200ms（预算拆分见 §3.1.1/§5.2.3）；日志/trace 不含正文/转写/凭据；Push 深链限站内同源路由 |

## 7. 项目结构

> 仅描述包/模块级职责边界；文件级改动清单由下游「实现方案」节点负责。

```
contracts/
└── home.graphql                     # 增量：quickJumpSearch / needsYouInbox / HomeOverview.needsYouCount（含注释边界）

servers/agent-api/src/
├── services/
│   ├── quick-jump*.ts               # 7 源只读检索、匹配评分、排序、降级
│   ├── needs-you*.ts                # 5 源只读聚合、排序、计数、降级
│   ├── notification/                # 既有 Outbox/事件信封追加 needsYouKey；WebPush 载荷聚焦 URL
│   └── session-interaction*.ts 等既有  # 复用可见性/归属与既有写服务（不新增写入口）
├── graphql/{schemas,resolvers}/     # home schema 增量（QuickJump/NeedsYou 类型与 Query）；resolver 登记
└── migrations/                      # sessioninteractions 收件箱复合索引（幂等）

apps/agent-web/src/
├── stores/                          # preview.ts 演进为多窗格布局 store；quick-jump recents 本地存储；needs-you 局部状态/失效事件
├── lib/                             # 布局纯函数/持久化/投影、模糊匹配辅助、路由构造、待办稳定键/排序展示辅助、深链解析
├── components/
│   ├── workbench/                   # 多窗格视图、标签栏/右键菜单、拖拽、分隔条、预设菜单、内容宿主 Portal
│   ├── command-palette/             # 全局命令面板、快捷动作、工作区切换子面板
│   ├── needs-you/                   # 聚合列表与五类卡片、倒计时、语音输入、简化 Diff 摘要
│   ├── layout/                      # ActivityRail 兼容事件、底部导航徽标接入
│   └── session/                     # PreviewPane/SessionView 接入多窗格与当前会话命令注册表
├── pages/                           # HomePage Needs You 置顶卡；NeedsYouPage；MainLayout 挂载/路由/SSE 失效
├── hooks/                           # 页面可见性轮询、会话命令注册、快捷键隔离等前端能力
└── graphql/                         # codegen 消费 home.graphql 新增类型/操作

apps/agent-web/public/
└── sw.js                            # notificationclick 对 needsYouKey / 聚焦 URL 的站内打开

docs/
├── product/draft/20261225-workbench-split-quick-jump.md
├── engineering/proposals/20261225-feat-workbench-split-quick-jump.md
└── knowledges/domain/               # 读模型术语/口径/契约与受影响上下文文档同步
```

## 8. 验证策略（分层职责，测试矩阵由下游实现方案展开）

> 本节仅界定分层责任与必须覆盖的行为边界；具体用例矩阵、测试文件落点与执行计划由下游「实现方案」节点负责。

| 层级 | 对应防线 | 本方案必须验证的行为边界 |
|---|---|---|
| L1 静态契约 | GraphQL Codegen / `graphql:check` / `tsc -b` | `contracts/home.graphql` 增量可合并、无重复类型；前端生成类型一致；既有契约字段零破坏 |
| L2 纯函数/单元 | Vitest（agent-web / agent-api） | 布局 reducer 全部动作与不变量（单例/上限/空窗格回收/预设/恢复校验/比例钳制/折叠投影）、最近访问存储、搜索评分/排序/查询归一化、Needs You 排序/派生截止时间/稳定键、通知深链 URL 构造、卡片冲突映射 |
| L2 真实浏览器组件 | Vitest Browser Mode（Chromium + Tailwind） | 多窗格拖拽/右键拆分/分隔条键盘与拖拽/预设/刷新持久化/窄屏无损折叠；`Cmd/Ctrl+K` 在输入框/Monaco/xterm 焦点下拦截与焦点恢复、方向键/回车/IME 安全、工作区切换清空；`/needs-you` 五类卡片动作、倒计时归零、连续消解/焦点、语音听写降级、`360px` 无横向溢出与 44px 热区、`prefers-reduced-motion` |
| L3 API 集成（`tests/api`） | 真实 Mongo/Redis + 既有 fake 服务 | `quickJumpSearch` 多租户/多工作区/角色（admin/developer、只读/知识库 NONE/READ_ONLY 等）隔离与离线控制器/工作目录/归档过滤、分源降级与截断；`needsYouInbox` 五类聚合与归属/工作区过滤、过期/终态过滤、排序/计数/`partial`；全部卡片动作复用既有 mutation 的 CAS/冲突/只读/不可用错误语义；通知 `needsYouKey` 与 Web Push 载荷兼容性 |
| L4 全栈 E2E（`tests/e2e`） | 精简黄金路径（具体数量下游定） | 仅覆盖 1~2 条跨服务核心闭环（如：会话页多窗格内处理 Review + Needs You 卡片处理与深链定位），UI 重交互优先由 L2 Browser 覆盖 |

**核心安全与一致性验证边界**：跨工作区/跨租户/无权限实体在快速跳转与 Needs You 中零出现且计数/截断不泄露存在性；只读用户/全局工作区 developer 的动作被既有写服务拒绝且聚合查询只读零副作用；切换工作区后无陈旧结果；卡片处理成功/冲突后列表与计数收敛且无重复提交；Push 深链仅站内路由；终端/应用预览跨窗格移动不重建连接。

## 9. 验收标准

- [ ] 契约：`contracts/home.graphql` 新增 `quickJumpSearch`、`needsYouInbox`、`HomeOverview.needsYouCount`（直接在既有 `type HomeOverview` 体内追加，不写 `extend`；resolver 经 `degrade(..., 0, 'needsYouCount')` 降级）及配套类型/枚举；无新增 mutation、无新增持久化集合/字段、无破坏性变更；既有 mutation 动作全部复用；`NeedsYouPermissionPayload` 对 Mixed 畸形数据清洗容错（`toolCall=null`/`options=[]` 兜底）；无 `WorkspaceContext` 时 `workspaceId=null`、Bot/KB 分支安全跳过并 `partial`。
- [ ] 多窗格工作台：桌面宽屏支持对话 + 最多 2 个预览窗格（水平三列/右侧上下）；标签拖拽与右键移动/向右向下拆分；分割线拖拽与键盘调整；编码/前端调试/Review/专注对话预设可切换且不丢标签；布局/比例/常规标签刷新后恢复；终端不恢复旧连接；窄屏/移动端自动无损折叠并在拉宽后恢复；终端/应用预览跨窗格移动不重建连接；单例标签/终端上限零回归。
- [ ] 快速跳转：`Cmd/Ctrl+K` 在任意登录页和 Monaco/xterm/输入框中可呼出并阻断本地按键，IME 组合不误触发，关闭恢复焦点；空查询展示最近访问与快捷动作；模糊检索 7 类当前工作区可见实体，性能预算 p95 ≤200ms；方向键/回车/Esc 可用；快捷动作（新建会话、实例化工作流、打开终端、打开应用预览、切换工作区、切换深浅色）复用既有链路；跨工作区/无权限零泄露、切换工作区清空旧结果；`SESSION` 检索严格排除 `workflowInstanceId != null`、`workgroupInstanceId != null` 并按 `{ $or: [{botId:null},{botId:{$exists:false}},{userId}] }` 隔离他人 Bot 会话（与 `sessionService.findAllByUser` 同口径）。
- [ ] Needs You 聚合：`needsYouInbox` 五类来源严格复用既有可见性过滤/归属与工作区边界；Review 候选直查 `userOwnedFilter(userId)+PENDING+createdAt>cutoff` 不受 `listByUser` 20/50 上限截断；单条畸形 Mixed 数据清洗容错不拖垮整表；按统一紧迫度/截止时间排序并过滤已过期/已消解；`needsYouCount` 与列表/徽标同口径；移动端 4 Tab 不变且概览徽标 + 首页置顶卡 + `/needs-you`（显示底部 4 Tab）可用；`360px` 无横向溢出、触控 ≥44px、减少动效适配。
- [ ] 卡片内处理：权限允许一次/始终允许（仅存在时）/拒绝；问询常用表单/链接 + 语音听写；Review 简化 Diff 摘要 + 通过/驳回/仅评论（前端按既有口径校验驳回/仅评论意见非空）；工作流人类节点通过/打回（不可用/首节点禁用规则/全局只读角色提前禁用）；工作组停滞催促（全局只读角色提前禁用）；成功/已处理/过期/状态变化即时消解并平滑切至下一条，失败保留可重试且不丢草稿；轮询/SSE 不卸载输入。
- [ ] Web Push 深链：Outbox `deepLink`/Webhook 字段白名单及 `contracts/notification-webhook.md` 兼容不变；既有待办类推送的 Web Push 载荷携带 `needsYouKey`（及非空 `workspaceId`）并打开 `/needs-you?focus=&workspaceId=`，目标工作区可见时自动切换并定位、不可见时不切换并通用提示，命中高亮/未命中回退首项提示；既有实体深链继续可用；跨入口处理后收件箱与徽标同步收敛。
- [ ] 领域模型：`docs/knowledges/domain/**` 已同步读模型术语/契约/归属与索引/上下文地图更新，且不新增持久化聚合/状态机；`sessioninteractions` 索引迁移与方案同 PR。
- [ ] 可观测性与安全：新增服务有结构化日志/span 且不含正文/转写/凭据；聚合查询与动作权限边界经 L3 集成测试覆盖；L1/L2/L3（及下游计划的精简 L4）验证边界达成。

## 10. 相关文档

- [[../../product/draft/20261225-workbench-split-quick-jump.md]] — 产品方案（PRD）
- [[../../knowledges/domain/02-上下文地图.md]] — 工作台聚合读模型跨上下文链路
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话交互/Review 来源与待处理收件箱口径
- [[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]] — SessionInteraction 索引与 Needs You 读模型
- [[../../knowledges/domain/60-工作流/00-上下文概览.md]] — 工作流人类节点投影
- [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]] — 工作组停滞升级投影
- [[../../knowledges/domain/B0-知识库/00-上下文概览.md]] — 知识库检索可见性边界
- [[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]] — Web Push 深链增量
- [[../../knowledges/domain/F0-常驻Bot/00-上下文概览.md]] — Bot 快速跳转检索边界
- [[../../knowledges/domain/30-控制器/00-上下文概览.md]] — 在线控制器/工作目录可见性复用
- [[../common-rules.md]] / [[../backend-rules.md]] / [[../frontend-rules.md]] / [[../ui-ux-standards.md]] — 工程规范
- [[../design/20261130-mobile-minimal-core-spec.md]] — 移动端极简核心规范
- [Issue #894](https://github.com/Deliay/z-agent-gear/issues/894) — 需求来源
- [Issue #888](https://github.com/Deliay/z-agent-gear/issues/888) — 父方案（Phase 2 / P1-6）
