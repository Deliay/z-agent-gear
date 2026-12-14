---
description: Review 核心状态管理与草稿持久化（Issue #757）技术方案——批注状态提升为按 reviewId 的受控草稿模型并本地持久化、三类内容组件统一受控批注接口、终态只读回看、会话级「评审记录」入口复用既有查询；零 GraphQL schema 变更、零数据库变更
type: Permanent
---

# Review 核心状态管理与草稿持久化 - 技术提案

**功能名称**: Review 核心状态管理与草稿持久化（Issue #757）
**关联 PRD**: [[../../product/draft/20261214-review-draft-persistence.md]]
**关联 Issue**: [Deliay/z-agent-gear#757](https://github.com/Deliay/z-agent-gear/issues/757)（父 [#756](https://github.com/Deliay/z-agent-gear/issues/756)，P0）
**关联契约**: [`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)（**零 schema 变更**，仅前端 operation selection 扩展）
**技术提案版本**: v1.0
**创建日期**: 2026-12-14
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261214-review-draft-persistence`
**领域模型影响**: **无**（不新增/修改领域概念、聚合、状态机、权限与服务端持久化；草稿是纯客户端临时状态，理由见 §5.4 与 PRD §六）

> 本文只写技术设计：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

会话内评审的**批注事实**目前分裂在两层：内容组件（代码 / Markdown / HTML）各持一份本地批注列表，评审面板另持一份已合入的 `fileReviews` 与总体意见。两层之间靠「确认回传」人工同步，带来四个结构性缺口：

1. **未回传批注随卸载丢失**：内容区以文件路径为重建键，切文件即重挂载；评审面板随预览标签页切换被卸载。本地批注与其单文件总体意见不在任何持久层，切换/刷新即归零。
2. **已合入批注只写不读**：评审面板从不渲染 `fileReviews`，用户无法在提交前复核、修改或删除批注；内容组件回传的 `summary` 在合并时被直接丢弃。
3. **终态缺少回看数据路径**：评审终态由服务端保存了逐文件批注与总体意见（`SessionReview.fileReviews` / `comment`），但面板只展示结论徽标，历史批注不可见，且终态仍暴露批注交互能力。
4. **历史 Review 无稳定入口**：侧边栏 Review 收纳行在待审清零后整体隐藏，会话内除 URL 深链外没有打开历史评审的入口。

### 1.2 目标

| 编号 | 目标 | 设计落点 |
|---|---|---|
| G1 | 批注与总体意见在任何切换/刷新下不丢 | 按 `reviewId` 隔离的草稿状态 + 本地持久化 + 恢复校验（§4.2） |
| G2 | 去除二次回传，一键提交全部批注 | 三类内容组件统一受控批注接口，增删改实时上抛（§5.1 D1） |
| G3 | 评审中可查看、编辑、删除、定位任意批注 | 面板内置「本文件批注」列表 + 锚点定位协议（§5.1 D3） |
| G4 | 终态只读回看历史批注与结论 | 统一视图模型 + `editable=false` 只读模式（§5.1 D4） |
| G5 | 待审清零后历史 Review 仍可达 | 会话级「评审记录」入口 + 懒加载双分区列表（§3.2） |

### 1.3 范围

**在范围**：

- 三类内容组件（代码 / Markdown / HTML）的**受控批注接口**与 `review | preview` 模式语义；预览模式（独立文件预览）行为保持不变。
- 评审面板的**草稿状态模型**：批注、总体意见、当前文件；按 `reviewId` 隔离；本地持久化、恢复、过期与清理。
- 评审面板的**批注列表与锚点定位**（查看 / 编辑 / 删除 / 定位高亮）。
- 评审面板的**终态只读回看**（服务端历史批注 + 结论）与「未提交草稿」保护态。
- 会话内「评审记录」入口与记录弹层（待审 + 历史），复用既有会话级评审列表查询字段。
- 预览容器中 Review 标签的生命周期口径（不再依赖挂载保活，恢复由草稿层负责）。

**不在范围**：

- 评审发起后的会话内即时触达（引导条 / 自动打开 / 侧边栏待审徽标）、评审背景说明透传、移动端评审视图、空反馈提交拦截、标签命名与终态轮询收敛 —— 由 #759 负责。
- 评审生命周期后端加固（超时兜底扫描、中断联动取消、逐条 CAS）、提交载荷服务端校验、取消原因值域扩展、前端状态单条权威回写 —— 由 #764 负责。
- 新增/修改 GraphQL schema、Mongo 模型、索引、迁移、SSE 事件类型、通知行为。
- 服务端草稿、跨设备/跨浏览器同步、多人协作、历史检索与导出。

## 2. 技术架构

### 2.1 系统架构

```mermaid
flowchart LR
    subgraph Browser["agent-web（浏览器）"]
        Entry["会话「评审记录」入口<br/>入口计数 + 记录弹层"]
        Panel["评审面板<br/>状态 / 文件树 / 批注列表 / 提交区"]
        Content["受控内容组件<br/>代码 / Markdown / HTML"]
        Draft["评审草稿状态层<br/>按 reviewId 隔离 + 订阅"]
        Store["本地持久化适配<br/>写入去抖 / 校验 / 过期清理"]
        Cache["Apollo 缓存"]
        LS[("浏览器本地存储")]
    end
    API["agent-api（GraphQL）"]
    SSE["SSE 事件流<br/>session_review_requested / updated"]

    Entry --> Cache
    Panel --> Content
    Content -- "onAddComment / onUpdate / onRemove" --> Panel
    Panel <--> Draft
    Draft <--> Store
    Store <--> LS
    Panel <--> Cache
    Entry -- "openReview(reviewId)" --> Panel
    Cache <--> API
    SSE --> Panel
    SSE --> Entry
```

关键点：**评审事实的单一来源按评审状态切换**——待审时为「草稿」（服务端此时 `fileReviews` 恒为 null），终态时为「服务端历史快照」。草稿层位于 React 组件之外，组件卸载不影响数据，持久化层负责跨刷新恢复。

### 2.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 视图 | React 19 + TypeScript（strict） | 函数组件 + Hooks |
| 状态 | `useSyncExternalStore` 手写模块级 store | 与既有预览 store 同型，不引入新依赖 |
| 数据 | Apollo Client（`useQuery` / `useMutation`） | 复用既有评审查询与提交 mutation |
| 样式 | Tailwind CSS v4 | 语义色 token 复用 `review-status` 单一来源 |
| 持久化 | 浏览器本地存储（`localStorage`）+ JSON 信封 | 对齐既有文档草稿的容错与去抖模式 |
| 测试 | Vitest `unit`（jsdom）+ `browser`（真实 Chromium） | 分层与用例由下游实现方案定义 |

**零新增运行时依赖**。

### 2.3 模块划分

| 模块 | 职责 | 对外边界 |
|---|---|---|
| 评审草稿状态模块 | 按 `reviewId` 提供 `fileReviews / summary / activeFile` 读写、订阅、重置；与持久化适配解耦 | `get / patch / clear / subscribe` |
| 本地持久化适配 | 键规则、JSON 信封、去抖写入、强制落盘、读取校验、过期扫描、容量与异常降级 | 纯函数 + 存储访问，不感知 React |
| 受控批注接口层 | 三类内容组件统一的 `mode` + 受控 props 语义；非受控预览模式兼容；批注锚点的定位/高亮能力 | `ReviewAnnotationBinding` 契约（§5.1 D1） |
| 评审面板视图 | 草稿/服务端视图模型归一、文件树计数、批注列表、提交编排、错误分流、终态只读 | 消费草稿状态与 GraphQL |
| 会话评审记录入口 | 入口可见性与待审计数、记录弹层（待审 + 历史）、打开评审标签与临时分屏 | 消费会话级评审列表查询 |
| 预览容器 | Review 标签打开/激活语义；不再承担状态保活 | 既有标签页 store |

### 2.4 关键数据流

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant C as 内容组件（review 模式）
    participant P as 评审面板
    participant D as 草稿状态层
    participant S as 本地持久化
    participant A as agent-api

    U->>C: 选择锚点并填写批注正文
    C->>P: onAddComment(comment)
    P->>D: 写入 fileReviews[activeFile]
    D-->>S: 去抖持久化（≤400ms）
    D-->>P: 订阅通知 → 文件树角标/批注列表刷新
    U->>P: 编辑 / 删除批注
    P->>D: onUpdateComment / onRemoveComment
    U->>P: 点击「通过 / 驳回 / 仅评论」
    P->>P: 视图模型 → 提交载荷（键域过滤 + 空正文过滤）
    P->>A: submitSessionReview(id, { fileReviews, comment, status })
    alt 提交成功
        A-->>P: 终态 Review（含 fileReviews / comment）
        P->>D: clear(reviewId)（取消在途持久化）
        P->>P: 切换为服务端只读回看
    else 评审已结束 / 网络失败
        A-->>P: 错误
        P->>P: 保留草稿 + 可读提示（已结束则转只读并保留未提交草稿）
    end
```

## 3. API 契约设计

### 3.1 契约变更结论

**零 schema 变更**。终态回看所需字段（`fileReviews` / `comment` / `cancelReason` / `resolvedAt`）、会话级评审列表（`sessionReviews(sessionId)`、`status` / `statuses` 过滤）与提交 mutation 均已存在于 `contracts/agent-session.graphql`。本次仅新增/调整**前端 operation 的 selection 与查询组织方式**，不改字段、枚举、参数与错误语义。

与 #764 的契约增量（`cancelReason` 值域新增 `generation_cancelled`、提交载荷校验错误）保持向后兼容：本方案按「未知原因降级文案 + 服务端校验错误转可读提示」消费，不重复定义。

### 3.2 查询消费

| 用途 | 查询 | 消费字段 | 组织方式 |
|---|---|---|---|
| 评审面板详情 | `sessionReview(id)` | `id sessionId files status fileReviews comment cancelReason createdAt resolvedAt` | 既有文档，selection 已满足 |
| 评审标签状态色 / 入口可见性 / 待审计数 | `sessionReviews(sessionId)` | `id status` | 复用 SessionView 既有 15s 轮询 + SSE 驱动 `refetch`；作为轻量投影 |
| 评审记录弹层列表 | `sessionReviews(status, sessionId)` / `sessionReviews(statuses, sessionId)` | `id status files comment createdAt resolvedAt cancelReason` | 新增前端 operation：同一文档内别名双查询（`pending` + `history`），`skip: !open` 懒加载，口径对齐侧边栏收纳行 |
| 文件内容 | `sessionFileContent(sessionId, path)` | `path content truncated sizeBytes` | 既有懒加载 hook 不变 |

口径与边界（来自现有契约事实）：

- `sessionReviews` 的 `status` 与 `statuses` 互斥（全给报 `Provide either status or statuses, not both` / `BAD_USER_INPUT`）；非空 `statuses` 上限 50，其余 20；PENDING 在前、终态按 `resolvedAt` 倒序。
- 弹层「历史」分区用 `statuses` 四终态 + `sessionId`，上限 50；「待审」分区用 `status: PENDING` + `sessionId`。**同会话评审超过分区上限时，更早记录不在弹层内**——已知边界，不引入分页（见 §5.3）。
- 入口可见性以轻量投影列表的「非空」为准：任意状态存在即展示入口；待审计数取 PENDING 条数。轻量投影受 20 条上限约束，但 PENDING 优先排序保证待审存在性在其上限内可靠。

### 3.3 提交载荷

沿用 `submitSessionReview(id, input)`：

```graphql
input SubmitSessionReviewInput {
  fileReviews: JSON!   # { [file: string]: ReviewComment[] }
  comment: String
  status: SessionReviewAction!   # approve | reject | comment
}
```

客户端构造规则：

| 规则 | 说明 |
|---|---|
| 键域 | 仅提交 `review.files` 声明过的展示路径；草稿中不存在的路径键（文件清单变化、历史脏草稿）直接剔除 |
| 空值 | 正文为空的批注不提交；无批注的文件不产生键；全部为空时 `fileReviews = {}` |
| 正文 | 仅提交 `body.trim()` 后的非空值；`id / anchor / body / createdAt` 保留原值，不附加任意字段 |
| 总体意见 | `comment = summary.trim() || null` |
| 数量与体积 | 不硬编码服务端上限（#764 已定义单文件 ≤100、总数 ≤500、单条 ≤10,000 字符、总载荷 ≤256 KiB）；客户端只做轻量前置（空正文、键域），超限由服务端 `BAD_USER_INPUT` 回传可读文案并保留草稿 |
| 幂等 | 提交中禁用按钮，单次在途；不自动重试 |

### 3.4 事件与终态同步

| 事件 | 前端行为 |
|---|---|
| `session_review_requested` | 既有：刷新会话评审轻量投影 → 入口出现/计数 +1；不改动草稿 |
| `session_review_updated` | 若为当前打开的评审：更新状态 → 终态则切换为服务端只读回看；**若存在未提交草稿则保留并展示保护态**（§4.4） |
| 15s 轮询兜底 | 与 SSE 同口径收敛；不新增轮询源 |
| 提交 mutation 返回 | 直接以返回值作为终态快照（`refetchQueries` 既存）；成功即清理草稿 |
| 打开评审时查询返回 null | 面板展示「评审不存在或已删除」，不加载草稿、不提示恢复失败 |

### 3.5 错误码与处置

| 错误（逐字） | 场景 | 前端处置 |
|---|---|---|
| `Not authenticated` | 登录失效 | 沿用全局拦截（清凭据跳登录），不额外处理 |
| `Review not found or already resolved` | 提交时评审已被其他端处理 / 超时取消 | 不丢草稿：转只读终态、提示「评审已结束」、保留未提交批注并可复制/丢弃 |
| `Review not found`（查询返回 null） | 评审被删除或不可见 | 面板提示不可用；草稿按过期策略清理 |
| `Session not found` | 会话不可见 / 已删除 | 文件内容区提示加载失败并给重试与原因说明 |
| `BAD_USER_INPUT`（载荷校验，来自 #764） | 结构/键域/数量/文本/体积超限 | 展示服务端文案；保留全部输入与草稿；不重试 |
| 网络 / 未知错误 | 断网、服务异常 | toast 可重试；保留草稿；按钮恢复可用 |

前端错误文案统一以服务端 message 为主干，追加「可重试 / 已保留草稿」等动作提示；不吞错、不静默丢弃。

### 3.6 鉴权与多租户边界

- `SessionReview` 归属口径不变：按 `userId` 主键 + `tenantId` 辅助隔离（`userOwnedFilter` / `applyTenantScope`），**无 `workspaceId`、不挂 workspace-scope 插件**；同租户其他成员不可读、不可提交。
- 评审详情、列表与提交均沿用既有归属校验；本方案**不新增任何查询入口或放宽可见性**。「评审记录」入口只是对当前用户可见评审的会话维度聚合，不改变权限模型。
- 草稿是客户端派生状态，**不参与鉴权**：只有当对应评审能被当前用户成功读取时才会被加载展示（评审不可见则草稿无 UI 入口）；退出登录/鉴权失效时清理本地草稿，降低共享设备上的残留。
- 文件内容读取沿用 `sessionFileContent` 的「会话归属 + 会话工作区路径」校验，只读会话同样允许。

## 4. 数据模型

### 4.1 服务端（不变）

- `SessionReview` 集合字段、索引、状态机与 CAS 语义完全不变；`fileReviews` 仍为 `Mixed`，提交后原样落库。
- `fileReviews` 的 JSON 形状（前端与后端共同约定的事实）：

```ts
type ReviewAnchor =
  | { kind: 'code'; filePath: string; startLine: number; endLine: number }
  | { kind: 'html'; selector: string; innerHtml: string }
  | { kind: 'markdown'; text: string; startOffset: number; endOffset: number };

interface ReviewComment {
  id: string;
  anchor: ReviewAnchor;
  body: string;
  createdAt: string;   // ISO 8601
}

type FileReviews = Record<string /* 评审声明的展示路径 */, ReviewComment[]>;
```

- `PENDING` / `CANCELLED` 的 `fileReviews` 为 null（契约事实）：待审以草稿为准，取消态无历史批注可回看。
- 无迁移、无索引变更、无缓存键变更。

### 4.2 客户端草稿模型

```ts
interface ReviewDraftState {
  reviewId: string;
  /** 文件展示路径 → 批注列表（仅评审声明过的路径） */
  fileReviews: FileReviews;
  /** 底部总体意见 */
  summary: string;
  /** 当前查看文件（恢复后回到离开前） */
  activeFile: string | null;
}

interface ReviewDraftEnvelope extends ReviewDraftState {
  v: 1;                 // 信封版本
  updatedAt: number;    // 毫秒时间戳（TTL / 调试）
}
```

存储与生命周期规则：

| 维度 | 规则 |
|---|---|
| 键 | `zag:review-draft:v1:<reviewId>`（前缀固定，`reviewId` 隔离；便于按前缀批量清理与过期扫描） |
| 写入时机 | 批注增/改/删、总体意见变更、切换当前文件；**去抖 300~400ms** 合并写入 |
| 强制落盘 | 页面隐藏（`visibilitychange` → hidden）、`pagehide`、提交前主动 flush；清理时同步取消在途计时器，避免「清理后被迟到写入复活」 |
| 读取 | 解析失败 / 信封版本不符 / 形状非法 / `reviewId` 不匹配 → 视为无草稿，不报错、不阻塞面板 |
| 清洗 | 锚点 `kind` 非三类、批注缺少必要字段、文件键不在 `review.files` 内的条目在读取时丢弃；`activeFile` 不在 `review.files` 内则回退首个文件 |
| 体积 | 单评审草稿序列化后上限 **256 KiB**（与服务端总载荷上限对齐）；超限则本次会话仅内存保存并提示一次「草稿过大，刷新后可能无法恢复」 |
| 过期 | `updatedAt` 超过 **7 天**清除；扫描时机为应用启动与草稿访问前（按前缀枚举，避免全量遍历） |
| 清理场景 | 提交成功、用户显式丢弃、评审删除/不可见、超过 TTL、退出登录（批量清除前缀） |
| 存储不可用 | 读取/写入异常（隐私模式、配额满）→ 降级为仅内存态，评审与提交不受影响；首次降级提示一次 |
| 多标签并发 | 不合并：后写入者覆盖；不监听 `storage` 事件做实时同步（明确非目标） |

> 实现口径与既有知识库文档草稿保持一致（前缀键、去抖、读取容错、清理时取消在途计时器），避免同一产品内出现两套草稿语义。

### 4.3 缓存与订阅

- 评审详情与列表继续使用 Apollo 缓存；提交成功以 mutation 返回值 + 既有 `refetchQueries` 收敛，不手写第二套缓存。
- 草稿层按 `reviewId` 维护模块级快照与监听集合，通过 `useSyncExternalStore` 供面板订阅；**不随组件卸载销毁**（会话切换/标签切换后仍可恢复），仅在清理动作时移除，防止无界增长（按已打开评审数增长且受 TTL 约束）。
- 预览标签页 store 不变：`openReview` 幂等打开；面板卸载不再意味着状态丢失。

### 4.4 草稿与评审状态的组合状态机

```mermaid
stateDiagram-v2
    [*] --> 无草稿
    无草稿 --> 编辑中: PENDING 下添加/编辑批注或总体意见
    编辑中 --> 编辑中: 增删改 / 切换文件（去抖持久化）
    编辑中 --> 已清理: 提交成功
    编辑中 --> 保护态: 评审进入终态（草稿非空）
    编辑中 --> 已清理: 评审进入终态（草稿为空）
    保护态 --> 已清理: 用户复制后丢弃 / TTL 过期 / 登出
    已清理 --> [*]
```

- **保护态**是本次设计对「终态自动清理草稿」的必要补充：评审可能因超时或被其他端处理而在用户输入过程中结束，直接清空等于静默丢失正在书写的内容。保护态只读展示未提交批注并提供复制/丢弃，不提供提交能力，不违反评审状态机。

## 5. 技术决策与依赖约束

### 5.1 关键决策

| 编号 | 决策 | 备选与取舍 |
|---|---|---|
| D1 | 三类内容组件统一**受控批注接口**：`mode?: 'preview' \| 'review'` + 可选 `comments` / `onAddComment` / `onUpdateComment` / `onRemoveComment` / `editable` / `activeCommentId` / `onActivateComment`。提供 `comments` 即受控；不提供则保留内部状态与「确认回传」的既有预览行为 | 直接删除本地批注状态会破坏独立文件预览的既有批注回传（非评审链路）；受控/非受控双模兼容成本最低 |
| D2 | Review 模式下 `annotate` 恒为开启、隐藏「批注模式」开关与「确认回传」、隐藏单文件总体意见；每次增删改直接上抛 | 保留开关会让「默认直接批注」目标落空；单文件 summary 在评审语义中与批注重复且后端已有总体意见 |
| D3 | 批注列表与锚点定位内聚在评审面板：列表项按锚点类型给出摘要，点击下发 `activeCommentId`，内容组件按锚点类型定位/高亮；无法定位降级为「位置已变化」提示 | 每种内容组件各自实现列表会导致三套交互与三套测试；统一列表 + 组件内定位职责最清晰 |
| D4 | 终态与待审共用一套视图模型，仅 `source`（draft/server）与 `editable` 不同；终态 `editable=false`，服务端 `fileReviews` 直接投影为列表与角标 | 终态新写一套只读视图会产生双实现漂移；统一模型保证「历史与当前长得一样」 |
| D5 | 草稿状态提升到**组件生命周期之外**的按 `reviewId` 模块级 store + 本地持久化 | 仅靠预览标签保活（如终端 `hidden`）无法覆盖刷新/离开会话；仅靠持久化又会丢失未落盘的最近输入（需内存层 + 去抖落盘双保险） |
| D6 | 草稿清理：提交成功 / 用户丢弃 / TTL / 登出；**终态且草稿非空时进入保护态** | 无条件随终态清理会制造与本次需求同类的静默丢失；保护态只读、不可提交，不扩大权限 |
| D7 | 「评审记录」入口复用既有会话级列表查询，弹层按 `status` / `statuses` 别名双查询懒加载；不新增后端字段与查询 | 新增专用查询会扩大契约与后端面；现有字段与过滤口径已能表达待审 + 历史 |
| D8 | Review 标签不采用挂载保活；状态恢复由草稿层负责 | 保活会让多个 Review 同时挂载重量级编辑器（Monaco）与 iframe，且仍挡不住刷新；草稿恢复语义更完整 |
| D9 | 提交载荷只含声明文件与非空批注；服务端校验错误原样透出并保留草稿 | 客户端重复实现全部校验规则会与服务端（#764）产生漂移；双端规则以服务端为权威 |

### 5.2 依赖与并行需求协调

| 依赖 | 说明 |
|---|---|
| #461 / #649 | 评审详情与提交、侧边栏 Review 收纳与状态呈现的既有基线 |
| #759 | 评审触发触达、背景说明、移动端评审、空反馈拦截、标签命名、终态轮询收敛。**接口约定**：本方案只新增「评审记录」入口与终态回看，不实现待审引导条；#759 的移动端评审视图需能承接本入口打开的评审；两者不得各自维护「评审列表」第二事实源 |
| #764 | 服务端载荷校验、`cancelReason` 值域扩展、前端状态单条权威回写。**接口约定**：提交失败统一按 `BAD_USER_INPUT` 文案透出并保留草稿；评审状态展示复用其单条回写结果，不重复维护状态映射 |
| 既有草稿范式 | 知识库文档草稿（前缀键 / 去抖 / 读取容错 / 清理取消计时器）作为实现口径参照，保持一致 |

### 5.3 风险与取舍

| 风险 | 影响 | 取舍 |
|---|---|---|
| 同会话评审数超过弹层分区上限（待审按 20、历史按 50 口径） | 更早历史记录在弹层不可见 | 明确边界；历史仍可从侧边栏「已审查」（全量 50 上限）回看；分页/检索作为独立需求 |
| 多标签同时编辑同一评审 | 后写入覆盖前写入 | 接受（评审是单人低频并发场景）；不做合并算法以免引入更难解释的冲突 |
| 本地草稿明文存放 | 共享设备残留 | 仅本机、仅本人可见评审可加载；登出清理 + 7 天 TTL；不记录到日志 |
| 批量批注下的渲染开销 | 面板卡顿 | 列表限高滚动、按文件渲染、编辑器 model 复用；草稿体积上限 256 KiB |
| 与服务端历史批注形状漂移（历史脏数据/字段扩展） | 渲染异常 | 读取即校验，未知锚点类型丢弃并计数告警，不阻断面板 |
| 与 #759 / #764 并行改同一区域 | 合并冲突 | 通过 PRD/提案的边界约定与共享状态源约束降低冲突，实现阶段统一协调 |

### 5.4 领域模型影响

**无。** 不新增领域概念、聚合、状态、事件、权限与服务端持久化字段；草稿是前端临时状态，评审状态机与归属口径保持不变。因此 `docs/knowledges/domain/**` 无需变更（与 PRD §六 一致）。若实现阶段发现代码事实与领域模型不一致，按「代码 > 契约 > 领域模型」优先级回写。

## 6. 非功能需求

### 6.1 性能

- 批注增删改的界面反馈为本地同步渲染（无网络往返）；去抖写入本地存储，单次序列化 ≤256 KiB。
- 切换文件/标签页恢复草稿为同步内存读取；刷新后恢复为一次本地读取 + 形状校验，不额外发请求。
- 文件树与批注列表内部滚动；50 文件 / 数百批注规模下不出现整体重排卡顿；Monaco model 复用既有缓存策略。
- 「评审记录」弹层懒加载，关闭即 `skip`，不引入新的高频轮询。

### 6.2 安全与隐私

- 批注正文按纯文本渲染（React 文本节点），不注入 HTML；Markdown/HTML 预览的沙箱与令牌校验不变。
- 本地草稿不含 token、凭据或文件内容，仅含批注与总体意见；退出登录/鉴权失效批量清理；TTL 兜底。
- 不因草稿放宽任何评审归属校验；评审不可见时不会加载并展示对应草稿。
- 日志不记录批注正文、锚点文本或总体意见内容。

### 6.3 可观测性

- 使用前端统一 `logger`（结构化字段，非 `console` 直出）记录：草稿恢复成功/失败（`reviewId`、文件数、批注数、是否命中过期）、持久化降级（配额/不可用，仅一次）、提交失败（错误类型与是否终态冲突）。
- 不记录正文；失败路径必须有用户可感知提示，禁止静默。

### 6.4 兼容性与无障碍

- 无本地存储能力时按「仅内存」降级，评审闭环不受阻断。
- 历史评审数据（`fileReviews` 为 null 的取消态、未知 `cancelReason`）可正常展示与降级。
- 状态色与中文状态词双通道；文件树、批注列表、编辑框与提交按钮均可键盘操作；字号 ≥12px；长路径与长正文可截断但可查看完整值。

## 7. 验收标准（设计级）

- [ ] 三类内容组件在 `review` 模式下无「批注模式」与「确认回传」，添加即上抛；`preview` 模式行为与现状一致。
- [ ] 草稿按 `reviewId` 隔离，切文件 / 切标签 / 刷新 / 离开会话后批注、总体意见、当前文件完整恢复。
- [ ] 批注列表支持查看、编辑、删除与锚点定位；编辑/删除即时反映到文件树角标与提交载荷。
- [ ] 终态以服务端 `fileReviews` 只读回看，无新增/编辑/删除入口；取消态展示原因与空批注说明。
- [ ] 终态且草稿非空时进入保护态，可复制未提交批注或丢弃，不自动提交。
- [ ] 会话内「评审记录」入口在存在任意评审时可见，待审清零后仍可打开历史；弹层按待审/历史分区并懒加载。
- [ ] 提交载荷满足 §3.3 规则；`Review not found or already resolved` 与 `BAD_USER_INPUT` 均保留草稿并给出可读提示。
- [ ] 提交成功、用户丢弃、TTL 过期、登出均清理草稿，且清理后在途写入不会复活。
- [ ] 无契约变更、无数据库变更、无领域模型变更（与 PRD §六 一致）。

## 8. 相关文档

- 产品方案：[[../../product/draft/20261214-review-draft-persistence.md]]
- 父需求：[#756](https://github.com/Deliay/z-agent-gear/issues/756)；本需求：[#757](https://github.com/Deliay/z-agent-gear/issues/757)
- 并行需求：#759（评审触发与背景）、#764（评审生命周期后端加固）
- 契约：[[../../../contracts/agent-session.graphql]]、[[../../../contracts/agent-session.openapi.yaml]]
- 既有实现基线：[[20261105-feat-session-interaction-content-preview.md]]、[[20261130-feat-review-module-optimization/proposal-review-module-optimization-frontend.md]]
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
