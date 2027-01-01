---
description: 站内浏览 GitHub Issue 详情内容无法滚动修复的技术提案（Issue #950）：恢复主舞台 → 页面壳层 → Tracker 面板 → 分栏网格 → 列表/详情滚动区的高度约束链，确保 Issue/PR 详情与列表在视口内独立纵向滚动且零后端/契约/领域模型变更
type: Permanent
---

# 站内浏览 GitHub Issue 详情内容无法滚动 - 技术提案

**功能名称**: 站内浏览 GitHub Issue 详情内容可滚动
**关联 PRD**: [[../../product/draft/20270101-github-issue-detail-scroll.md]]
**关联 Issue**: [Deliay/z-agent-gear#950](https://github.com/Deliay/z-agent-gear/issues/950)
**技术提案版本**: v1.0
**创建日期**: 2027-01-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270101-github-issue-detail-scroll`
**领域模型影响**: 无影响（仅修复前端布局高度约束链与滚动呈现，不涉及领域概念、术语、上下文边界、聚合、状态机、权限或持久化数据；不修改 `docs/knowledges/domain/**`）

> **节点边界**：本提案只写技术设计（根因、架构、布局高度契约、契约/数据结论、技术决策、非功能与分层测试策略），不写实现步骤、任务拆解、测试矩阵、上线单与代码级文件改动清单；这些由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

「Issues & PRs」视图（`agent-web` 主舞台 `/github`）采用主从分栏：页面壳层包含顶部标题/仓库/筛选工具条与下方内容槽，内容槽内是 Tracker 面板，面板再由固定工具条与左右分栏网格组成，网格左右两栏分别是列表滚动区与详情滚动区（Issue 详情 / PR 详情）。

当前缺陷是**高度约束链在页面内容槽处断裂**，导致列表与详情滚动区没有获得有限可用高度，内部滚动无法触发：

```mermaid
flowchart TB
    A["主布局视图帧<br/>给出有界可用高度<br/>桌面三栏主舞台内 Outlet · 移动端单列内容区"] --> B["GitHubTrackerPage 根容器<br/>h-full + flex-col + min-h-0<br/>高度约束有效"]
    B --> C["页面内容槽（问题点）<br/>布局为 block，仅设 flex-1 / min-h-0 / overflow-hidden<br/>未建立纵向 flex 容器语义"]
    C -->|"flex-1 在 block 父级下不生效<br/>子面板高度按内容自然撑开"| D["GitHubTrackerPanel 根容器<br/>flex-col + flex-1 + min-h-0，未声明 h-full<br/>高度 = 内容自然高度"]
    D --> E["分栏网格<br/>min-h-0 + flex-1<br/>行轨道未受有限高度约束<br/>高度 = 内容自然高度"]
    E --> F["列表区 / 详情区<br/>min-h-0 + overflow-y-auto<br/>自身高度 = scrollHeight"]
    F -->|"内容高度 == 自身高度<br/>永远不会产生内部滚动"| G["超出内容槽的部分被 overflow-hidden 直接裁剪"]
```

由此产生的直接影响：

1. **Issue 详情不可滚动**：Markdown 正文、代码块、表格与评论把详情区撑高到内容自然高度，`overflow-y-auto` 的滚动条件（内容高度 > 容器高度）永远不成立；超出外层内容槽的部分被裁剪，用户无法阅读底部内容。
2. **PR 详情同理**：PR 详情的正文、变更统计、普通评论、Review Threads、CI Checks 与底部反馈选择区共享同一条高度链，同样被裁剪、无法滚动到反馈区域。
3. **列表区同样受影响**：条目较多或点击「加载更多」后，列表区也被内容撑高，无法在侧栏内滚动到后续条目与加载更多入口。
4. **桌面与移动端都存在链路断裂**：主布局在桌面端（网格主舞台 + `Outlet` 提供的全高约束）与移动端（全屏单列钻取容器）均已给出有界高度；问题集中在页面壳层到分栏网格之间的中间层未传递有限高度。
5. **非长内容状态被连带影响**：加载骨架、空态、错误态与只读提示依赖父级高度约束做居中/铺满展示，链路断裂时可能被裁切或高度异常。

该缺陷为纯前端布局与滚动属性问题：数据获取、GraphQL 契约、权限、缓存、多租户边界均正常，无需后端与契约变更。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 恢复完整高度约束链 | 从主布局可用高度到列表/详情滚动区的每一级容器都拥有有限高度并进行纵向高度传递；列表与详情区不再被内容撑高 |
| G2 | Issue / PR 详情可完整滚动 | 长正文、长评论、长代码块/表格、多 Checks 与多 Review Threads 均可在详情区内纵向滚动到底部，不再被外层裁剪 |
| G3 | 列表与详情独立滚动 | 桌面端列表区与详情区各自拥有纵向滚动，互不影响；详情顶部条目切换行为与列表位置保持正常；列表加载更多入口可达 |
| G4 | 固定区与滚动区职责单一 | 顶部标题/仓库/页签/筛选工具条保持固定；内容区内仅列表区与详情区承担纵向滚动，页面外层无整页纵向滚动、无双重滚动条 |
| G5 | 响应式与动态高度一致 | 桌面标准视口、桌面窄/矮窗口、侧栏展开/收起、移动端 375px 单列钻取以及地址栏/工具栏显隐、旋屏均保持正确滚动边界 |
| G6 | 状态与既有功能零回归 | 加载态、空态、错误态、只读态完整展示；筛选、分页、刷新、深链、创建会话、PR 反馈勾选/补充说明/回传等行为与提示文案不变；横向溢出防御不回退 |
| G7 | 零后端/契约/数据/领域模型变更 | 不修改 GraphQL/OpenAPI/事件/错误码/鉴权/数据库/缓存/领域模型文档，不新增依赖与运行时监听 |

### 1.3 范围

**在范围内**

- `apps/agent-web` 的「Issues & PRs」视图呈现层：
  - 页面壳层内容槽的纵向弹性布局与有界高度传递；
  - Tracker 面板容器的高度承接与回退；
  - 分栏网格的有限行高约束（列表 + 详情单行分栏，桌面双列、移动端单列）；
  - 列表滚动区、Issue 详情滚动区、PR 详情滚动区的滚动归属与高度边界；
  - 加载态、空态、错误态、只读提示在内容槽内的完整展示；
  - 桌面端（标准/窄/矮窗口、侧栏展开收起）与移动端（单列钻取、动态可用高度）场景。
- 前端真实浏览器层（L2 Browser Mode）滚动与布局回归验证（分层策略见 §9，不展开具体用例矩阵）。
- 文档：本提案与对应 PRD；领域模型无影响说明。

**不在范围**

- GraphQL schema / operations、OpenAPI、REST/SSE/WebSocket 事件、错误码、鉴权与多租户边界变更。
- `servers/agent-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 及 `contracts/**` 的任何改动。
- 数据库集合/字段/索引/迁移、Redis 缓存键与 TTL、GitHub Tracker 数据读取与刷新策略。
- 改变「Issues & PRs」页面的信息架构、入口、视觉设计、分栏比例与交互流程。
- 修改 Issue 创建会话、PR 反馈回传、权限只读判定、来源标注、错误文案与降级提示。
- 修改 Markdown 渲染器、代码块横向滚动策略、Diff 渲染组件本身的内部行为（仅要求其作为内容在详情滚动区内正常铺展）。
- 静态视口高度规范、移动端动态视口高度基础设施本身的改造（本次只消费既有契约）。
- 任务拆解、测试矩阵、上线单、实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Shell["应用外壳（既有，不改动）"]
        Viewport["动态可用区高度契约<br/>agent-web 外壳：桌面三栏网格主舞台 / 移动端单列外壳<br/>高度来自既有 --app-viewport-height 与有效视口帧"]
        Outlet["主舞台 Outlet 内容挂载区<br/>向页面提供有界高度"]
    end

    subgraph Page["Issues & PRs 页面层（本次修复核心）"]
        Root["页面根容器<br/>h-full + min-h-0 + flex-col<br/>header + 内容槽"]
        Header["固定工具条 header<br/>标题 / 返回 / 仓库选择 / 来源与上下文<br/>状态与标签筛选 / 刷新 / 更新时间"]
        Slot["内容槽（高度约束关键节点）<br/>恢复纵向 flex 容器语义 + 有界高度 + 裁剪溢出<br/>将有限高度传递给子面板"]
        States["加载/空态/错误态/不可访问态<br/>在内容槽内完整展示"]
    end

    subgraph Panel["Tracker 面板层（既有组件职责）"]
        PanelRoot["面板根容器<br/>承接父级有限高度（h-full / flex-1 / min-h-0）<br/>纵向 flex 布局"]
        PanelHeader["面板固定工具条<br/>页签 / 状态筛选 / 来源 / 刷新 / 标签 / 列表错误条"]
        Grid["分栏网格<br/>高有界：flex-1 + min-h-0 + 显式单行 minmax(0,1fr)<br/>桌面双列 · 窄屏单列"]
    end

    subgraph Panes["滚动区域（唯一纵向滚动归属）"]
        ListPane["列表滚动区<br/>min-h-0 + min-w-0 + overflow-y-auto<br/>条目 / 加载更多 / 加载更多错误"]
        DetailPane["详情滚动区<br/>min-h-0 + min-w-0 + overflow-y-auto<br/>详情内容自然铺展"]
        IssueDetail["GitHubIssueDetail<br/>正文 Markdown / 评论"]
        PrDetail["GitHubPullRequestDetail<br/>正文 / 统计 / Checks / Threads / 评论 / 反馈区"]
        Placeholder["未选中 / 加载 / 错误 / 空态占位<br/>在详情区完整展示"]
    end

    subgraph Data["数据与既有能力（不改动）"]
        GraphQL["GraphQL 查询与缓存<br/>repoIssues / repoIssueDetail<br/>repoPullRequests / repoPullRequestDetail"]
        Mutation["创建会话 / PR 反馈回传<br/>既有合约与权限校验"]
    end

    Viewport --> Outlet --> Root
    Root --> Header
    Root --> Slot
    Slot --> States
    Slot --> PanelRoot
    PanelRoot --> PanelHeader
    PanelRoot --> Grid
    Grid --> ListPane
    Grid --> DetailPane
    DetailPane --> IssueDetail
    DetailPane --> PrDetail
    DetailPane --> Placeholder
    IssueDetail --> GraphQL
    PrDetail --> GraphQL
    PrDetail --> Mutation
```

### 2.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 前端框架 | React 19 + TypeScript strict | 沿用现有页面与组件，不引入新状态库或布局库 |
| 样式体系 | Tailwind CSS v4 + 既有设计 token | 使用既有 flex/grid/overflow/min-height 工具语义；遵循 `docs/engineering/frontend-rules.md` 与 `ui-ux-standards.md` |
| 视口高度 | 既有动态可用高度契约（`--app-viewport-height` / 有效视口帧 / `h-app-viewport`） | 不新增视口计算逻辑，不使用 `h-screen` 或静态 `<n>vh` |
| 滚动实现 | 浏览器原生 `overflow-y-auto` 滚动 | 不使用 JS 计算高度、滚轮劫持或虚拟滚动 |
| 测试 | Vitest Browser Mode（真实 Chromium + Tailwind v4） | 布局与滚动的真实排版断言只能在 L2 browser 层完成；不新增全栈 E2E |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph 外壳与页面
        L1[主布局视图帧与 Outlet<br/>提供有界高度] --> L2[Issues & PRs 页面根容器<br/>固定 header + 内容槽]
        L2 --> L3[页面内容槽<br/>纵向 flex + min-h-0 + 有界传递]
    end
    subgraph 面板与分栏
        L3 --> P1[Tracker 面板根容器<br/>承接高度 + 纵向 flex]
        P1 --> P2[面板固定工具条 shrink-0]
        P1 --> P3[分栏网格<br/>有界行高 + 桌面双列/移动端单列]
    end
    subgraph 滚动内容
        P3 --> S1[列表滚动区<br/>独立纵向滚动]
        P3 --> S2[详情滚动区<br/>独立纵向滚动]
        S2 --> S3[Issue 详情内容]
        S2 --> S4[PR 详情内容]
        S2 --> S5[详情占位/加载/错误态]
    end
```

| 模块 | 职责 | 技术要点 |
|---|---|---|
| 应用外壳（既有） | 提供动态可用高度与主舞台内容挂载 | 桌面网格主舞台与移动端有效视口帧已提供有界高度；本次不修改，仅作为高度链起点被消费 |
| Issues & PRs 页面壳层 | 顶部工具条固定 + 下方内容槽承载状态/面板 | 内容槽必须建立纵向 flex 容器语义，使子面板的弹性高度生效；内容槽自身有界且裁剪溢出，防止撑破页面 |
| Tracker 面板容器 | 承接有限高度，固定面板工具条，下放分栏网格 | 根容器声明完整高度承接（`flex-1` 与高度回退）与 `min-h-0`；面板工具条 `shrink-0` 不参与压缩 |
| 分栏网格 | 桌面双列 / 移动端单列布局并约束行高 | 网格自身有界（`min-h-0` + `flex-1`），并声明显式单行轨道 `minmax(0,1fr)`，避免隐式 `auto` 行按内容撑高；列轨道保持既有 `minmax(0, 340px) minmax(0, 1fr)`（桌面）与 `grid-cols-1`（窄屏） |
| 列表滚动区 | 列表条目、加载更多、加载更多错误与重试的滚动容器 | `min-h-0` + `min-w-0` + `overflow-y-auto`；自身高度由网格有限行高决定，内容溢出才滚动 |
| 详情滚动区 | Issue/PR 详情内容与占位/加载/错误态的滚动容器 | `min-h-0` + `min-w-0` + `overflow-y-auto`；内部详情组件保持自然流式高度，不设固定高度或内部嵌套纵向滚动 |
| 详情内容组件（既有） | 渲染 Issue/PR 详情内容 | 不改业务渲染与数据请求；保持既有 `min-w-0` / 换行 / 横向溢出防御，纵向自然铺展由详情滚动区负责 |

## 3. API 契约设计

### 3.1 GraphQL / OpenAPI

- **无变更**。既有 `contracts/github.graphql`（`repoIssues`、`repoIssueDetail`、`repoPullRequests`、`repoPullRequestDetail`、`workingDirectoryGitHubRepo`）与 `contracts/agent-session.graphql`（`createSessionFromIssue`、`dispatchPrFeedbackToSession`、`sessionPullRequestDetails`）的 schema、入参、返回类型与前端生成类型均保持不变。
- 前端不新增、不修改 GraphQL operation 或 fragment；无需执行 codegen 变更，仅保持 `graphql:check` 与 `tsc -b` 通过。

### 3.2 事件与错误码

- **无新增或修改事件**：不涉及 SSE / WebSocket / Socket.IO 频道、命令族与结果键（`github:tracker`、`session:queue` 等均不变）。
- **无新增或修改错误码**：`GITHUB_REPO_NOT_AUTHORIZED`、`GITHUB_SCOPE_INSUFFICIENT`、`GITHUB_RATE_LIMITED`、`GITHUB_GH_UNAVAILABLE`、`GITHUB_FEEDBACK_STALE` 等既有错误码与前端中文映射保持不变；错误/空态/加载态在修复后的区域中完整展示。

### 3.3 鉴权与多租户边界

- **无变更**。仓库访问授权、当前工作区可见性、只读角色/只读工作区判定、本地 `gh` 只读来源隔离与多租户边界全部沿用既有服务端与前端逻辑。
- 本次仅影响浏览器内布局与滚动，不引入新的数据读取路径，不改变任何敏感数据在界面、日志或错误提示中的暴露面。

## 4. 数据模型

### 4.1 数据库

- **无变更**。不新增/修改 Mongoose 模型、集合、字段、索引与迁移；Issue/PR 仍为不落库的派生读模型，`SessionQueuedPrompt` 等既有集合字段不变。

### 4.2 缓存与客户端状态

- **服务端 Redis 缓存无变更**：`github:tracker:app:*` / `github:tracker:gh:*` 的键空间、TTL、授权先于缓存与刷新策略不变。
- **Apollo 缓存无变更**：查询字段与缓存规范化行为不变。
- **客户端布局状态**：不新增持久化状态、Store 字段或 localStorage；滚动位置由浏览器原生滚动容器维护，不引入跨页面滚动位置持久化契约。
- **领域模型**：无影响，不修改 `docs/knowledges/domain/**`。

## 5. 技术实现方案（布局高度约束链设计）

> 本节定义必须满足的布局不变量与技术契约，不规定具体代码写法与文件级改动。

### 5.1 高度约束链不变量

从主布局到滚动区域，每一级容器必须同时满足以下三项，任一级缺失都会重新出现「内容撑高 → 滚动失效 → 被外层裁剪」：

| 层级 | 必须满足的契约 | 不允许的行为 |
|---|---|---|
| 主布局视图帧 / Outlet | 提供有限可用高度（既有动态可用高度契约） | 改为 `h-screen` 或静态 `vh`；在页面内再次滚动整页 |
| Issues & PRs 页面根容器 | 全高（`h-full`）+ 纵向 flex + `min-h-0` + `min-w-0` | 缺少高度或纵向 flex 语义 |
| 页面内容槽 | 纵向 flex 容器语义；`flex-1` + `min-h-0`；`overflow-hidden` 仅用于边界裁剪且**只在有限高度下生效** | 仅设置 `flex-1` 而布局仍为 block（子级弹性高度失效）；由内容决定自身高度 |
| Tracker 面板根容器 | 承接父级高度（`flex-1` 并提供高度回退 `h-full`）；纵向 flex + `min-h-0` + `min-w-0` | 无高度回退；在 block 父级中依赖 `flex-1` |
| 面板固定工具条 | `shrink-0`，不参与高度压缩 | 被内容区反向压缩或随内容滚动 |
| 分栏网格 | 有界高度（`flex-1` + `min-h-0`）；显式单行轨道 `minmax(0, 1fr)`；列定义保持既有响应式口径 | 隐式 `auto` 行轨道随内容 max-content 撑高；缺少 `min-w-0` 导致横向溢出 |
| 列表区 / 详情区 | `min-h-0` + `min-w-0` + `overflow-y-auto`；高度由网格行高严格决定 | 内部再嵌套一层纵向滚动；自身高度等于内容高度 |

### 5.2 滚动归属与溢出边界

- **单一纵向滚动归属**：主工作舞台内，「Issues & PRs」视图的纵向滚动只发生在列表区与详情区两个滚动容器；页面根、内容槽、面板与网格均不产生纵向滚动。
- **固定区**：页面顶部工具条与面板工具条不参与滚动，保持可见；详情区内的条目内容在其滚动容器内自然滚动。
- **横向溢出边界**：保留既有 `min-w-0`、`min-h-0`、Markdown 表格/长链接换行或局部横向滚动策略；网格显式 `grid-cols-1` 作为窄屏基准轨；本次修复不得放宽横向溢出防御。
- **内容自然流式高度**：Issue/PR 详情组件内部保持自然流式布局（不设固定像素高度、不新增内部纵向滚动容器）；长内容由父级详情滚动区统一滚动，长代码块/表格的横向处理保持既有行为。
- **非滚动占位与状态**：未选择条目占位、详情加载骨架、详情错误态、列表空态/错误态在各自有界区域内完整展示；占位区域可填满容器高度做居中，但不得撑高父级。

### 5.3 响应式与动态高度

- **桌面端**：主舞台网格行高与侧栏高度由既有动态可用高度契约决定；侧栏展开/收起、窗口缩放后高度约束链自动生效，无需 JS 监听或手动重算。
- **移动端**：沿用既有全屏单列 App 视口帧与动态可用高度；页面根容器全高、内容槽有界、网格单列有界行高，使列表与详情（通过既有显示/隐藏切换）在同一有界区域内独立滚动；返回列表后列表滚动容器保持原生滚动位置。
- **无需新增 JS 逻辑**：不新增 `ResizeObserver`、窗口 `resize` 监听、高度测量或滚动事件劫持；高度完全由 CSS 约束链与浏览器原生滚动承担。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选择 | 理由 | 被否决方案 |
|---|---|---|---|
| 修复层级 | 修复页面壳层 → 面板 → 分栏网格的高度约束链 | 根因是中间容器未传递有限高度；修复后原生滚动与既有详情组件零改动即可工作 | 给详情区设置固定像素高度 / 视口比例高度（窗口变化与移动端动态高度下易失效、违反动态高度规范）；用 JS 计算 `max-height` |
| 滚动实现 | 浏览器原生 `overflow-y-auto` + flex/grid 约束 | 可访问性、触控/滚轮/键盘滚动、性能与既有代码一致；零 JS 运行时成本 | 自定义滚轮监听、滚动条模拟或虚拟列表（引入不必要复杂度且不利于长 Markdown 内容） |
| 网格行约束 | 显式单行 `minmax(0, 1fr)` 约束行轨道 | 隐式 `auto` 行轨道在内容超高时可能按 max-content 撑开，导致滚动区高度仍随内容增长；显式单行轨道将高度锁定为网格可用高度 | 仅给网格设置 `overflow-hidden`（可能造成滚动区尺寸与可视高度不一致或内容被裁切）；仅靠 `min-h-0` 依赖隐式轨道行为 |
| 溢出策略 | 外层内容槽 `overflow-hidden` 作为安全边界；滚动只在下层列表/详情容器 | 防止异常内容撑破主舞台并产生整页滚动；单一滚动归属避免双重滚动条与滚动冲突 | 去掉外层裁剪、让主舞台整页滚动（顶部工具条滚走、破坏分栏独立滚动体验） |
| 面板高度承接 | 面板根同时使用 `flex-1` 与 `h-full` 回退 | 在 flex 纵向父级下由 `flex-1` 分配剩余高度；即使父级布局退化，`h-full` 仍提供有限高度回退 | 仅 `flex-1`（恢复初始缺陷形态）；仅固定高度（响应式失效） |
| 变更边界 | 纯前端呈现层修复，零契约/后端/数据/领域模型变更 | 问题只在布局约束，业务与数据链路正常；最小爆炸半径 | 调整查询/分页/缓存或改动详情组件数据流（与问题无关，增加回归风险） |

### 6.2 依赖与约束

- **依赖既有实现**：`MainLayout` 对桌面主舞台与移动端内容区提供的动态可用高度约束；`h-app-viewport` / 视口帧 / `--app-viewport-height` 动态高度契约（见 [[20261227-feat-mobile-dynamic-viewport-height]]）；既有 Tailwind CSS 与 UI 设计 token。
- **规范约束**：
  - 遵循 `docs/engineering/frontend-rules.md`：禁止 `h-screen` / `min-h-screen` / 静态 `<n>vh`；保持 `min-w-0`、显式 `grid-cols-1` 与横向溢出防御；不引入新依赖。
  - 遵循 `docs/engineering/ui-ux-standards.md`：不改变视觉风格、字号底线、语义色与交互文案。
  - 遵循 `docs/engineering/frontend-testing-architecture.md`：布局/滚动修复的验证落在 L2 Browser Mode（真实 Chromium），不为纯 UI 布局新增 L3 API 或 L4 全栈 E2E。
- **无外部依赖**：不依赖网络请求、后端服务、控制器或 GitHub API；布局修复可离线验证。

## 7. 项目结构影响（模块级）

| 层级 | 影响 | 说明 |
|---|---|---|
| `apps/agent-web` Issues & PRs 页面与 Tracker 面板 | **修改** | 内容槽纵向 flex 化、面板根高度承接、分栏网格显式单行有界轨道；不改变数据逻辑与接口调用 |
| `apps/agent-web` Issue / PR 详情内容组件 | **不改或仅验证** | 保持自然流式高度与既有溢出防御；若需微调也仅限布局边界，不改渲染与数据逻辑 |
| `apps/agent-web` 主布局与动态高度基础设施 | **不改** | 既有高度契约作为高度链起点直接沿用 |
| `apps/agent-web` 真实浏览器测试 | **增量验证** | 在既有 GitHub Tracker 浏览器测试套件补充滚动布局断言 |
| `apps/agent-api` / 其他服务 / `contracts/**` / `docs/knowledges/domain/**` | **不改** | 无后端、契约、数据与领域模型变更 |

> 精确到文件路径的改动清单由下游「实现方案」节点根据本契约展开。

## 8. 非功能需求

### 8.1 性能

- 本次为纯 CSS 布局约束修复：不新增网络请求、轮询、数据订阅或渲染次数。
- 不新增 JS 高度测量、`ResizeObserver` 或全局滚动监听；滚动由浏览器合成器处理，长 Markdown 内容的滚动平滑、无布局抖动。
- 网格与滚动区尺寸计算为静态布局，窗口缩放或移动端视口变化时无需 React 重渲染即可跟随（复用既有视口高度变量）。

### 8.2 安全

- 不改变鉴权、租户隔离、仓库授权与只读边界；不新增数据读取或写操作。
- 不改变 Markdown 安全渲染与外部链接策略；外部 Issue/PR 内容仍按既有安全规则渲染。
- 不向日志、DOM 属性或错误提示暴露任何新增敏感信息。

### 8.3 可观测性与运维

- 无新增日志、指标、追踪或审计事件；问题属于确定性前端布局缺陷，可通过 L2 浏览器布局测试与人工验收稳定覆盖，无需线上埋点。
- 不引入配置开关、迁移或运维变更。

### 8.4 可访问性与兼容性

- 原生滚动区域支持鼠标滚轮、触控板、触屏、滚动条拖动与键盘滚动，可访问性优于自定义滚动实现。
- 兼容既有桌面端与移动端浏览器、浅/深色主题与既有响应式断点；不依赖 JS 运行时能力。
- 固定工具条与滚动内容不重叠；滚动条不遮挡可交互控件；详情区滚动不导致焦点丢失或页面整体跳动。

## 9. 测试策略（分层落点，不展开用例矩阵）

| 层级 | 策略 |
|---|---|
| L1 静态校验 | 保持 `pnpm --dir apps/agent-web run build`（`tsc -b`）与 `graphql:check` 通过；本次无契约变更，无生成物变化 |
| L2 unit（jsdom） | 无需新增布局用例：jsdom 不具备真实排版与滚动几何，不以 mock `scrollHeight` 伪造滚动断言 |
| L2 browser（真实 Chromium） | **核心防线**：在既有 GitHub Tracker 浏览器测试中覆盖真实布局滚动——验证详情/列表滚动容器满足「内容高度 > 容器高度」时存在可用纵向滚动（可滚动到底部元素可见/在容器内），顶部工具条保持可见且不在滚动内容内，页面文档级无多余纵向滚动；覆盖桌面端长 Issue 正文与评论、PR 详情（Checks/Threads/反馈区）、长列表与加载更多；覆盖移动端 375px 单列钻取与返回列表；保留既有横向溢出断言；必要时覆盖窗口高度变化后的滚动能力 |
| L3 API / L4 E2E | 不新增：无后端业务分支、权限、并发与跨服务链路变化，按前端测试架构禁止为纯 UI 布局新增全栈 E2E |

**验证关注点**：

- 滚动断言必须使用真实布局几何（`scrollHeight`、`clientHeight`、`scrollTop`）与可滚动边界，而非仅断言元素存在或 class 字符串。
- 回归覆盖详情切换、刷新保留内容、加载态/空态/错误态占位不裁切。
- 人工验收补充桌面浏览器窄/矮窗口、侧栏展开/收起与移动端浏览器工具栏显隐/旋屏场景。

## 10. 验收标准

- [ ] 桌面端打开长正文/多评论的 Issue，详情区在自身范围内纵向滚动到底部，顶部工具条固定，页面无整页纵向滚动。
- [ ] 桌面端打开含 Checks、Review Threads、普通评论与反馈区的 PR，详情可滚动到底部并到达反馈操作区。
- [ ] 列表条目多或加载更多后，列表区可独立滚动到底部与加载更多入口；列表与详情滚动互不影响。
- [ ] 详情内容不足一屏时不出现多余滚动条；未选中条目时占位空态完整居中展示。
- [ ] 桌面窄/矮窗口、侧栏展开/收起、窗口缩放后滚动能力保持正常；无横向溢出回归。
- [ ] 移动端 375px 视口下详情可滚动到底部，返回列表后列表可滚动且无整页纵向滚动；地址栏/工具栏显隐或旋屏后高度自动适配。
- [ ] 加载态、空态、错误态、只读态完整展示，既有恢复入口可点击；刷新/加载更多失败保留已展示内容且仍可滚动。
- [ ] 筛选、分页、刷新、深链、创建会话、PR 反馈选择与回传以及所有权限与错误文案口径零回归。
- [ ] 无后端、契约、数据库、缓存与领域模型文档改动；L1 静态校验与 L2 浏览器测试通过。

## 11. 相关文档

- 产品方案：[[../../product/draft/20270101-github-issue-detail-scroll.md]]
- 关联技术方案：[[20261224-feat-in-app-github-issue-pr-panel.md]]
- 动态可用高度技术方案：[[20261227-feat-mobile-dynamic-viewport-height.md]]
- 前端开发规范：[[../frontend-rules.md]]
- 前端测试架构：[[../frontend-testing-architecture.md]]
- UI/UX 规范：[[../ui-ux-standards.md]]
- 领域模型：[[../../knowledges/domain/A0-GitHub集成/00-上下文概览.md]]
- 关联 Issue：[Deliay/z-agent-gear#950](https://github.com/Deliay/z-agent-gear/issues/950)
