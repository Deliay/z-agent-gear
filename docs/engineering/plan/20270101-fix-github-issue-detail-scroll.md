---
description: 站内浏览 GitHub Issue 详情内容无法滚动修复（Issue #950）实现方案——从已评审 PRD v1.1 与技术提案 v1.1 拆解 contract / backend / frontend / infra / qa 任务：agent-web 页面壳层内容槽 flex 化与顶部工具条 shrink-0、非面板状态矮窗口局部滚动兜底、Tracker 面板高度承接与分栏网格显式单行有界轨道、列表/详情独立滚动、详情顶部移动端返回栏 sticky 固定、条目/仓库/页签切换详情 scrollTop 复位与移动端列表滚动位置保存/恢复（含桌面/跨断点防误覆盖）、真实浏览器分层测试、零后端/契约/数据/领域模型变更、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [GitHub, Issue, PullRequest, 滚动, 实现方案, 实现计划]
---

# 站内浏览 GitHub Issue 详情内容可滚动 - 实现方案

**功能名称**：站内浏览 GitHub Issue 详情内容可滚动（Issue #950）
**关联 PRD**：[[../../product/draft/20270101-github-issue-detail-scroll.md]]（PRD v1.1，评审通过）
**关联技术提案**：[[../proposals/20270101-fix-github-issue-detail-scroll.md]]（技术提案 v1.1，评审通过）
**计划版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-detail-scroll`
**主 PR**：[Deliay/z-agent-gear#989](https://github.com/Deliay/z-agent-gear/pull/989)（base: `main`；本实现方案与独立 API 集成测试 spec 随本 PR 追加提交）
**领域模型影响**：**无影响**（仅修复 `apps/agent-web` 呈现层高度约束链、滚动归属与两处轻量组件级 `scrollTop` 位置处理；不涉及领域概念、术语、上下文边界、聚合、实体字段、状态机、领域事件、权限或持久化数据；不更新 `docs/knowledges/domain/**`）

> 本计划是已评审 [[../proposals/20270101-fix-github-issue-detail-scroll.md]]（技术提案 v1.1）与 [[../../product/draft/20270101-github-issue-detail-scroll.md]]（PRD v1.1）到可执行任务的**拆解**，不重复撰写技术方案本身（根因、架构、高度约束链不变量、滚动语义与决策以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游审核状态**：方案审核通过，问题清单为空；2 项待确认事项（移动端详情返回栏落地方式、移动端列表滚动位置恢复作用域与时机）已在 §8.2 D1 / D2 明确裁决。**本节点仅新增实现方案与独立 API 集成测试 spec，不修改上游 PRD / 提案 / 领域模型文档。**
>
> 独立 API 集成测试 spec 见 [[20270101-fix-github-issue-detail-scroll-api-spec.md]]。

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G7 拆解为可执行任务，全部改动限定在 `apps/agent-web` 呈现层与测试：

1. **恢复完整高度约束链（G1）**：修复 `GitHubTrackerPage` 内容槽未建立纵向 flex 容器语义的断点；补齐 `GitHubTrackerPanel` 根高度回退、分栏网格显式单行有界轨道 `minmax(0,1fr)`、列表区/详情区 `min-h-0 min-w-0 overflow-y-auto` 的有限高度传递；页面顶部工具条与面板工具条 `shrink-0` 不被压缩。
2. **Issue / PR 详情可完整滚动（G2）**：长 Markdown 正文、评论、代码块/表格、Checks、Review Threads 与 PR 底部反馈区在详情滚动容器内纵向可达，不再被内容槽 `overflow-hidden` 裁切；详情内容组件保持自然流式高度，不新增内部纵向滚动嵌套。
3. **列表与详情独立滚动与位置语义（G3）**：桌面端列表与详情各自独立滚动、互不影响；切换条目/仓库/页签后详情 `scrollTop` 复位到 `0`；移动端进入详情前保存列表滚动位置、返回列表并重新可见后恢复；仓库/页签/状态/标签变化后丢弃旧位置并从列表顶部开始；列表「加载更多」、内联错误与重试可达。
4. **固定区、单一滚动归属与非面板兜底（G4）**：面板态仅列表区与详情区承担纵向滚动；页面外层无整页纵向滚动；移动端详情区顶部「返回列表」栏固定在详情区顶部不随内容滚走；非面板状态（页面级加载/错误/未授权/上下文不可浏览/无仓库）在极矮窗口下允许状态区域局部纵向滚动，完整展示文案与恢复入口。
5. **响应式与动态高度一致（G5）**：桌面标准/窄/矮窗口、侧栏展开/收起、移动端 375px 单列钻取以及既有动态可用高度契约变化后，列表/详情可滚动高度自动适配，无需刷新、不新增视口监听。
6. **状态与既有功能零回归（G6）**：列表/详情加载、空态、错误态、只读态完整展示；筛选、分页、刷新、深链、创建会话、创建工作流、PR 反馈勾选/补充说明/回传等交互与提示文案不变；横向溢出防御不回退。
7. **零后端/契约/数据/领域模型变更（G7）**：`contracts/**`、前端 GraphQL 生成物、五个后端/控制器子项目生产代码、数据库/Redis/迁移、部署编排与 `docs/knowledges/domain/**` 全部零改动。

### 1.2 在范围

- **`apps/agent-web` 页面壳层**：`src/pages/GitHubTrackerPage.tsx`（顶部工具条 `shrink-0`、内容槽 flex 纵向容器化、非面板状态局部滚动兜底）。
- **`apps/agent-web` Tracker 面板与滚动语义**：`src/components/github/GitHubTrackerPanel.tsx`（面板根高度回退、分栏网格显式单行轨道、移动端返回栏 sticky 固定、详情切换复位、移动端列表位置保存/恢复与上下文变更清理；复用既有 `src/hooks/useIsMobile.ts` 与 `h-app-viewport`/动态高度契约，不新增 hook/依赖）。
- **`apps/agent-web` 详情内容组件**：`GitHubIssueDetail.tsx`、`GitHubPullRequestDetail.tsx`、`PrFeedbackSelector.tsx` **零改动或仅验证**（保持自然流式高度与既有横向溢出防御；PR 底部反馈栏 `sticky bottom-0` 保留并由详情滚动容器承担滚动）。
- **前端测试（L2 真实浏览器为主）**：更新既有 `GitHubTrackerPage.browser.test.tsx` 在模拟有界主布局高度（`h-app-viewport`）内挂载；新增 `GitHubTrackerScroll.browser.test.tsx` 覆盖桌面长 Issue/PR/列表、滚动独立性、切换复位、移动端返回栏与列表位置恢复/上下文清理、动态高度、矮窗口非面板状态防裁切、失败保留与只读回归。既有 unit 回归保持全绿，不新增 jsdom 伪造滚动几何断言。
- **文档**：本实现方案与独立 API 集成测试 spec（`docs/engineering/plan/20270101-fix-github-issue-detail-scroll*.md`）。
- **`tests/api` 回归口径**：零新增后端 API 用例文件；按独立 API spec 执行契约/后端零 diff 守卫、构建门禁与既有相关 `tests/api` 套件串行回归。

### 1.3 不在范围

- 技术提案 §1.3「不在范围」全部条目：GraphQL schema/operations、OpenAPI、HTTP/SSE/WebSocket/Socket.IO 事件、错误码、鉴权/多租户边界与权限只读判定变更。
- `servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`contracts/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/**` 生产代码与契约变更。
- 数据库集合/字段/索引/迁移、Redis 缓存键/TTL、Apollo 规范化缓存与查询/刷新策略变更；`SessionQueuedPrompt` 等既有集合语义不变。
- 页面信息架构、入口位置、分栏比例、视觉设计体系、按钮/筛选控件样式与加载/空态/错误态样式重构。
- Markdown 渲染器、`CodeBlock`/Diff 渲染组件内部行为与横向滚动策略改造（仅要求其在详情滚动区内正常铺展）。
- 动态可用高度基础设施（`MainLayout`、`useIsMobile`、`ViewportHeightSync`、`--app-viewport-height` / 有效视口帧）本身改造；本次只消费既有契约。
- 上游 PRD / 技术提案 / 领域模型文档修改（若实现中发现产品/技术方案实质问题，按工作流规则调用 `rejectCurrentNode` 打回并说明原因，可指定 `targetNodeId: product-design`）。
- 新增全栈 E2E（`tests/e2e`）、新增 `tests/api` 用例文件、扩大 `@smoke`、真实 GitHub 网络依赖、新第三方库或持久化滚动位置（localStorage/Store）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线与 RED<br/>零 diff 守卫 + 既有 unit/browser 基线<br/>browser 测试改为有界视口帧挂载并新增滚动用例先红"]
    P1["Phase 1 页面壳层<br/>GitHubTrackerPage：header shrink-0<br/>内容槽 flex 纵向 + min-w-0<br/>非面板状态局部滚动兜底"]
    P2["Phase 2 面板与分栏高度链<br/>GitHubTrackerPanel：根 h-full 回退<br/>网格显式单行 minmax(0,1fr) + min-w-0<br/>移动端返回栏 sticky 固定；详情占位防裁切"]
    P3["Phase 3 滚动位置语义<br/>详情切换 scrollTop=0（useLayoutEffect）<br/>移动端列表位置保存/可见后恢复<br/>桌面/跨断点/上下文变更防误覆盖与顶部复位"]
    P4["Phase 4 QA 收口<br/>L2 browser 全量 + unit 回归 + lint/build/graphql:check<br/>独立 API spec 守卫与既有 tests/api 串行回归<br/>发布前人工验收"]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P3 --> P4
```

- **Phase 0 先行**：`contracts/**`、`apps/agent-web/src/graphql/generated/**` 与后端五子项目零改动；先执行 `graphql:check`、`build` 与既有 `GitHubTrackerPage` / `GitHubTrackerPanel` / `GitHubPullRequestDetail` 测试建立基线。把 `GitHubTrackerPage.browser.test.tsx` 的裸挂载改为模拟主布局有界高度的 `h-app-viewport` 容器挂载，先新增 `GitHubTrackerScroll.browser.test.tsx` 的滚动/固定/复位/位置恢复断言，确认在现网代码上 RED（详情 `scrollHeight > clientHeight` 不成立、返回栏不 sticky、矮窗口状态被裁切、返回列表位置丢失）。
- **Phase 1 页面壳层**：仅改 `GitHubTrackerPage.tsx`；先让页面级非面板状态在矮窗口可局部滚动且顶部工具条不被压缩的测试转绿（RED→GREEN），再确认面板挂载后内容槽不再阻断高度传递。
- **Phase 2 面板与分栏高度链**：依赖 Phase 1；改 `GitHubTrackerPanel.tsx` 高度承接、网格行轨道、列表/详情滚动区与移动端返回栏 sticky；详情内容组件不改；让桌面长 Issue/PR/列表滚动、独立滚动、固定工具条与返回栏可见用例转绿。
- **Phase 3 滚动位置语义**：依赖 Phase 2；在 `GitHubTrackerPanel.tsx` 增加组件局部 ref 与 `useLayoutEffect`、复用 `useIsMobile`；实现详情复位、移动端列表保存/恢复/清理与桌面防误覆盖，让 B4/B7 用例转绿。两处位置处理均为确定性 DOM 读写，不引入全局监听/Store。
- **Phase 4 收口**：`apps/agent-web` 的 `test:unit`、`test:browser`、`lint`、`build`、`graphql:check` 全绿；独立 API spec 的零 diff 守卫/构建门禁/既有 `tests/api` 串行回归通过；发布顺序见 §7.1（仅发布 `agent-web` 静态产物，无后端/数据库/环境变量发布）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`零改动（验证）` = 明确不改并给出理由。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/*.graphql`（含 `github.graphql`、`agent-session.graphql`）、OpenAPI、内部 HTTP/事件/Socket 契约、错误码文档 | **零改动** | 无 GraphQL schema/字段/入参/枚举、OpenAPI、内部命令/事件、错误码或事件负载变更；`github:tracker` 命令族与既有错误码（`GITHUB_REPO_NOT_AUTHORIZED`、`GITHUB_SCOPE_INSUFFICIENT`、`GITHUB_RATE_LIMITED`、`GITHUB_GH_UNAVAILABLE`、`GITHUB_FEEDBACK_STALE` 等）保持不变 | 提案 §3.1 / §3.2 / §4；PRD §7；独立 API spec §1 |
| `apps/agent-web/src/graphql/generated/*`、`apps/agent-web/src/graphql/github-tracker.ts` 等 operation/fragment | **零改动** | 不新增/修改 GraphQL operation、fragment 或生成物；`graphql:check` 作为 L1 契约一致性守卫 | 提案 §3.1、§7；`frontend-testing-architecture.md` §3 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 不涉及 GitHub Tracker 读取/授权/缓存/错误归一、Issue 建会话、PR 反馈回传、工作流或会话服务；前端只消费既有响应；既有单测与相关 `tests/api` 套件回归确认零漂移。 | 提案 §1.3 / §3.1 / §3.3 / §6.2；PRD §7 |
| `servers/admin-api` | **零改动** | 不涉及管理员/云容器/模型/设置查询与写操作；本需求无任何管理后台消费面变化。 | 提案 §1.3 / §3.1 |
| `servers/controller-api` | **零改动** | 不涉及 `session:command` / `github:tracker` 转发、Socket.IO 频道或控制器协议；`gh` 只读回退链路不变。 | 提案 §1.3 / §3.2 |
| `servers/cloud-controller` | **零改动** | 不涉及云容器生命周期、K8s Job、日志或环境变量。 | 提案 §1.3 / §3.4 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/Docker 代理或 `GitHubTrackerHandler` 只读命令实现。 | 提案 §1.3 / §3.2 |

> 后端回归：执行五子项目既有 `test` / `build`；`tests/api` 不新增用例文件，按独立 API spec 执行契约/后端零 diff 守卫与既有相关 `tests/api` 套件（按仓库实际文件名检索）串行回归；不修改 `contracts/**`、`servers/**`、`packages/**` 生产代码。

### 3.3 frontend

#### 3.3.1 agent-web 页面壳层与状态

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/pages/GitHubTrackerPage.tsx` | 修改 | ① 根容器保持 `flex h-full min-h-0 min-w-0 flex-col`；顶部 `<header>`（现第 189 行）补 `shrink-0`，防止矮窗口下被内容区反向压缩导致标题/仓库/筛选/刷新条裁切；② 内容槽（现第 296 行 `<div className="min-h-0 flex-1 overflow-hidden">`）改为纵向 flex 容器：`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`，使子面板 `flex-1` 与有限高度传递生效；③ **非面板状态统一“外层滚动 + 内层 `min-h-full` 居中”**：<br/>- 初始加载态 `data-testid="github-page-loading"`：外层 `min-h-0 flex-1 overflow-y-auto p-6`，内层保留骨架 `space-y-3`；<br/>- 页面级错误态 `github-page-error-state`、显式仓库未授权 `github-repo-unauthorized`、上下文仓库不可浏览 `github-repo-context-unavailable`：外层 `min-h-0 flex-1 overflow-y-auto`，内层 `flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center`（保留原 `role`/`data-testid`/图标/文案/「重试」「前往设置绑定 GitHub」等 Button 与链接）；<br/>- 无仓库空态（现第 387 行 `EmptyState`）：外层 `min-h-0 flex-1 overflow-y-auto`，内层 `flex min-h-full flex-col items-center justify-center p-6`，保留原 `EmptyState` 图标/标题/描述/`github-empty-go-settings` 入口；④ 保持面板分支 `<GitHubTrackerPanel ... />` 全部 props、URL 参数同步、权限只读、Issue 创建会话/工作流弹窗逻辑零变化；不新增固定高度/静态 `vh`/`h-screen`。 | 提案 §2.1、§5.1、§5.2、§6.1；PRD 功能点 1/3/4；§8.2 D3 |

#### 3.3.2 agent-web Tracker 面板、滚动区与滚动位置语义

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/github/GitHubTrackerPanel.tsx` | 修改 | ① **面板根容器**（现第 1053 行）`flex min-h-0 min-w-0 flex-1 flex-col` 补 `h-full` 作为高度回退：`flex h-full min-h-0 min-w-0 flex-1 flex-col`；面板固定工具条保持 `shrink-0`，不参与滚动与压缩；② **分栏网格**（现第 1198 行）补 `min-w-0` 与显式单行轨道 `grid-rows-[minmax(0,1fr)]`：`grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]`，避免隐式 `auto` 行被内容撑高；③ **列表滚动区** `data-testid="github-list-pane"` 保留 `min-h-0 min-w-0 overflow-y-auto border-b border-border md:border-b-0 md:border-r` 与 `selectedNumber != null ? 'hidden md:block' : ''`，绑定 `ref={listPaneRef}`；不改变条目渲染、加载更多、内联错误/重试入口与交互回调；④ **详情滚动区** `data-testid="github-detail-pane"` 保留 `min-h-0 min-w-0 overflow-y-auto` 与 `selectedNumber != null ? 'block' : 'hidden md:block'`，绑定 `ref={detailPaneRef}`；保持唯一纵向滚动容器（不在详情内部再嵌套纵向滚动）；⑤ **移动端详情返回栏**（现第 1365~1378 行）落地为详情滚动容器内的 sticky 固定行（见 §8.2 D1）：`sticky top-0 z-20 flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2 md:hidden`，新增 `data-testid="github-mobile-detail-bar"`，保留原「← 返回列表」Button（`github-mobile-back-to-list`）与 `#selectedNumber` 文本，不改变返回行为语义；使用不透明 `bg-card` 与 `z-20`（高于 PR 底部反馈槽既有 `z-10`），避免正文代码块/表格/徽章滚过时透底或遮挡；⑥ **详情占位/加载/错误态**：`github-detail-placeholder` 改为在详情滚动容器内 `flex min-h-full flex-col items-center justify-center gap-2 p-6 text-center`（去掉固定 `h-full` 以防极矮窗口顶部被裁切），骨架/错误/空态保持自然流式（高度不足时由详情滚动区滚动），不新增内部滚动；⑦ **组件级滚动位置处理**（仅 ref + `useLayoutEffect`，复用既有 `useIsMobile`，不新增全局监听/Store/localStorage）：<br/>- `detailPaneRef` 在 `repo`、`tab`、`selectedNumber` 变化时经 `useLayoutEffect` 将 `scrollTop` 置 `0`（`repo`/`tab`/`selectedNumber` 切换后从顶部阅读；刷新详情/数据更新不触发复位）；<br/>- `savedListScrollTopRef` 仅在**移动端（`isMobile === true`）且从列表视图点击条目进入详情前**记录 `listPaneRef.current.scrollTop`（仅当 `selectedNumber == null`）；桌面端点击条目时清空该记录，避免跨断点/桌面操作覆盖列表当前滚动位置；<br/>- 返回列表（`selectedNumber` 变为 `null`）且 `isMobile === true`、列表重新可见后，在 `useLayoutEffect`（布局提交时机，减少跳动）写回 `listPaneRef.current.scrollTop` 并消费清空记录；恢复仅在「列表由隐藏恢复可见且同列表上下文」时发生，不在桌面端或列表仍隐藏时写回；<br/>- 列表上下文键 `currentListKey`（`repo\|tab\|state\|labels`）变化时（含仓库/页签/状态/标签切换与外部深链变化）清空旧位置记录并在 `useLayoutEffect` 将列表 `scrollTop` 置 `0`，列表从顶部开始；在 `handleTabChange`/`handleStateChange`/`resetListAfterFilterChange` 同步清空记录，且上下文重置 effect 声明在恢复 effect 之前，避免同次提交误恢复旧位置；<br/>- `!isMobile`（跨断点缩放为桌面）时清空旧记录，避免再次缩回移动端误恢复；刷新列表/加载更多不重置列表滚动位置、不读改详情位置；<br/>- 不重建详情组件、不触发额外查询/状态变更、不新增 `console.*`。 | 提案 §5.1、§5.2、§5.3、§6.1；PRD 功能点 2/3/4；上游审核待确认 1/2；§8.2 D1/D2/D4 |
| `apps/agent-web/src/components/github/GitHubIssueDetail.tsx` | **零改动（验证）** | 保持自然流式布局、正文/评论/标签的 `min-w-0`/`wrap-anywhere`/`overflow-x-auto` 横向溢出防御与「创建会话处理此 Issue」「创建工作流」入口/禁用原因不变；不设固定高度或内部纵向滚动 | 提案 §5.2、§7；PRD 功能点 1/4 |
| `apps/agent-web/src/components/github/GitHubPullRequestDetail.tsx` | **零改动（验证）** | 保持自然流式布局、Checks/Review Threads/评论/底部反馈区与既有横向溢出防御；现有 `sticky bottom-0 z-10` 反馈槽继续由详情滚动容器承担吸底；不修改数据/勾选/渲染逻辑 | 提案 §5.2、§7；PRD 功能点 2/4 |
| `apps/agent-web/src/components/github/PrFeedbackSelector.tsx`、`GitHubLabelSelector.tsx`、`IssueSessionDialog.tsx` | **零改动（回归验证）** | 不改 PR 反馈勾选/补充说明/发送、标签筛选浮层、Issue 创建会话弹窗逻辑与样式；既有行为回归由 unit/browser 测试覆盖 | 提案 §1.3 / §3.1；PRD 功能点 4 |
| `apps/agent-web/src/hooks/useIsMobile.ts` | **零改动（复用）** | 直接复用既有移动端断点（`< 768px`）hook 做位置保存/恢复的移动端边界判断，不新增监听逻辑 | 提案 §5.3；§8.2 D2 |
| `apps/agent-web/src/pages/MainLayout.tsx`、`src/hooks/useIsMobile.ts`、`src/index.css`、`src/components/ViewportHeightSync.tsx` | **零改动（验证）** | 既有动态可用高度契约（桌面 `h-app-viewport` 网格主舞台 + `<main min-h-0 overflow-auto>`、移动端 `app-viewport-frame` + `<main h-full min-h-0 overflow-auto>`、`--app-viewport-height`）作为高度链起点直接消费；本次不新增视口计算/监听/CSS 变量 | 提案 §2.1 / §5.3 / §6.2；PRD §9 |
| `apps/admin-web/**` | **零改动** | 无 Issues & PRs 视图与管理后台消费面变化，不跨项目 import 或共享代码 | 提案 §1.3 / §7 |

#### 3.3.3 前端测试与文档

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx` | 修改 | 增加模拟主布局有界高度的浏览器测试包装（如 `BoundedTrackerPage`：外层 `flex h-app-viewport min-h-0 min-w-0 flex-col` 包裹 `<GitHubTrackerPage />`），把现有多处 `renderWithProviders(<GitHubTrackerPage />...)` 改为在有界视口帧内挂载，确保 `h-full` 有有限高度参照；保留全部既有断言（375px 钻取与横向溢出、桌面分栏、标签选择器/软键盘帧、暗色主题、标签校验、键盘导航、创建工作流弹窗）并确认在修复后继续通过；不新增/删除既有场景语义，不改用 `waitForTimeout` | 提案 §9「挂载约束」；`frontend-testing-architecture.md` §4 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerScroll.browser.test.tsx` | **新增** | 真实 Chromium + Tailwind v4 滚动/布局测试（`useQuery`/`useMutation` mock 对齐 L1 生成类型，复用既有 `renderWithProviders` 与 `expectNoHorizontalOverflow`/`expectElementWithinAppViewport`/`expectNoDocumentVerticalScroll`/`setAppViewportOverride`/`setViewport`；所有页面挂载在 `h-app-viewport` 有界容器内）；覆盖 §5 测试矩阵 T-GITS-B1~B10：桌面长 Issue/PR/列表滚动与独立性、切换复位、矮窗口非面板状态局部滚动、移动端 375px 返回栏吸顶与返回恢复列表位置、上下文变更顶部复位、动态可用高度变化、刷新/加载更多失败保留内容与只读回归 | 提案 §9；PRD 功能点 1/2/3/4；`frontend-testing-architecture.md` §2/§4 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPanel.test.tsx`、`src/pages/__tests__/GitHubTrackerPage.test.tsx` | 修改（仅回归验证） | 现有 unit 行为断言（列表/详情错误通道、加载更多失败重试、只读禁用文案、「移动端详情返回列表按钮清除选中详情」、创建会话/工作流、标签筛选等）保持通过；不新增 jsdom 伪造 `scrollHeight`/`scrollTop` 布局断言；若 `useLayoutEffect` 引入后既有测试无 DOM ref 场景仍正常运行 | 提案 §9「L2 unit 无需新增布局用例」 |
| `apps/agent-web/src/components/github/__tests__/GitHubPullRequestDetail.test.tsx`、`GitHubPullRequestDetail.browser.test.tsx`、`GitHubIssueDetail.test.tsx`、`IssueSessionDialog.*.test.*` | 修改（仅回归验证） | 既有详情内容/弹窗/窄视口溢出测试全部保持通过；不改变其测试夹具或断言 | 提案 §3.1、§7 |
| `docs/engineering/plan/20270101-fix-github-issue-detail-scroll-api-spec.md` | **新增** | 本需求独立 API 集成测试 spec（守卫/回归定位，见 §3.5 与 §7） | 节点任务要求 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无后端/控制器/镜像/端口/Secrets/K8s 资源或 Aspire AppHost 变更；`agent-web` 沿用既有 Vite 构建与静态产物发布流程 | 提案 §1.3 / §6.2；PRD §9 |
| 环境变量 / 测试开关 | **零改动** | 不新增/修改/删除 `VITE_*`、服务端 env、Secret 或测试开关；不新增依赖包/polyfill | 提案 §3.4 / §6.2；PRD §9 |
| 构建产物与缓存 | 按既有流程 | `pnpm --dir apps/agent-web run build` 生成新静态产物；沿用既有静态资源版本/缓存刷新策略（回滚见 §7.2）；不新增 Service Worker/PWA 逻辑 | 提案 §5.3；§7 上线单 |
| 可观测性 | **零改动** | 无新增日志字段/指标/trace/前端遥测或 `console.*`；仅组件级 DOM `scrollTop` 读写与 CSS 布局约束；沿用 `contracts/observability.md` 与前端 `src/lib/logger.ts` 静默口径 | 提案 §3.2 / §8.3 |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：真实布局/滚动几何断言落 L2 Browser Mode（Chromium）；单元层不伪造几何；L3 仅做零后端/零契约守卫与既有回归；L4 不新增。完整用例矩阵见 §5。

| 文件/项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerScroll.browser.test.tsx` | **新增** | T-GITS-B1~B10 用例（详见 §5） | 提案 §9；PRD 功能点 1~4 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx` | 修改 | 有界视口帧挂载 + 既有用例零回归 | 提案 §9「挂载约束」 |
| 既有 unit/browser 回归 | 验证 | `apps/agent-web` 全量 `test:unit`、`test:browser`、`ui-ux-standards.test.ts`、`viewport-standards.test.ts` 通过；既有 GitHub Tracker 相关测试全部通过；不新增 L4 E2E | `frontend-testing-architecture.md` §6/§7 |
| 独立 API 集成测试 spec | **新增** | `docs/engineering/plan/20270101-fix-github-issue-detail-scroll-api-spec.md`：API-GITS-G1 契约/后端/部署零 diff 守卫、API-GITS-G2 既有相关 `tests/api` 套件串行回归、API-GITS-G3 构建与前端门禁；不新增 `tests/api` 用例文件 | 独立 API spec；`tests/api/AGENTS.md` |
| 人工验收 | 验证 | 桌面标准/窄/矮窗口、侧栏展开/收起、窗口缩放、移动端 375px 单列钻取、移动端地址栏/工具栏显隐或旋屏（既有动态可用高度）、只读态、创建会话/工作流、PR 反馈选择与回传等 §9 checklist 全项 | 提案 §9 / §10；PRD §6 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 页面壳层与非面板状态 | `GitHubTrackerScroll.browser.test.tsx` 先写 B5：桌面/矮窗口下页面级加载/错误/未授权/上下文不可浏览/无仓库状态区域可局部纵向滚动到底部恢复入口、顶部 header 不被压缩、无整页纵向滚动；`GitHubTrackerPage.browser.test.tsx` 先改为 `h-app-viewport` 有界包装并确认现网失败点 | 改 `GitHubTrackerPage.tsx`：header 补 `shrink-0`、内容槽 `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`、各非面板状态外层 `overflow-y-auto` + 内层 `min-h-full` 居中 | 提取/保持统一状态容器 class 结构，避免各分支漂移；保留原 role/testid/文案/恢复入口；不改查询/URL/弹窗逻辑 |
| S2 面板高度链与详情/列表滚动 | B1/B2/B3 先写桌面长 Issue、长 PR（Checks/Threads/反馈区）、长列表/加载更多：断言 `scrollHeight > clientHeight`、滚动到底部内容/按钮可见、顶部/面板工具条固定、列表与详情独立、无文档级纵向滚动与横向溢出；短内容无多余滚动条与占位居中 | 改 `GitHubTrackerPanel.tsx`：根 `h-full` 回退、网格 `min-w-0 grid-rows-[minmax(0,1fr)]`、详情/列表区保持 `min-h-0 min-w-0 overflow-y-auto`、placeholder `min-h-full` | 不改详情内容组件与数据逻辑；确认不出现嵌套纵向滚动或双重滚动条；保留既有横向防御 |
| S3 固定返回栏与滚动位置语义 | B4/B6/B7/B8/B9/B10 先写：切换条目/仓库/页签详情 `scrollTop=0`、桌面列表位置保持不变；移动端 375px 详情滚动时返回栏始终吸顶；返回列表恢复进入前滚动位置并可继续滚动；上下文变更回顶部；动态高度变化后仍可滚动；刷新/加载更多失败保留内容与只读态仍可滚动 | `GitHubTrackerPanel.tsx` 返回栏补 `sticky top-0 z-20 ... border-b border-border bg-card ... md:hidden` + `data-testid="github-mobile-detail-bar"`；增加 `listPaneRef`/`detailPaneRef`/`savedListScrollTopRef`、`useIsMobile`、`useLayoutEffect` 复位/保存/恢复/清空；点击条目与返回列表/切页签/改筛选/改状态路径清理记录 | 位置逻辑仅组件局部 ref，无全局状态/监听/持久化；抽取小函数（如 `clearSavedListScroll`）避免重复清理；验证桌面/跨断点不误写回；`repo/tab/selectedNumber` 复位不因详情刷新触发 |
| S4 QA/API 回归 | 独立 API spec 的零 diff 守卫与既有 `tests/api` 回归预期直接 GREEN（无新增后端 RED）；若失败先查 Aspire 环境/夹具而非改后端 | 运行 L2 全量 + lint/build/graphql:check + 后端五子项目回归 + 既有相关 `tests/api` 串行回归；人工验收 | 不新增全栈 E2E；不新增 `tests/api` 文件；不放宽既有断言；发现方案实质问题按工作流打回 |

### 4.2 DDD 落点（限界上下文与模块边界）

- **领域模型无影响**：本需求只修复 `agent-web`「Issues & PRs」视图呈现层的高度边界、滚动归属与组件级滚动位置；不新增/修改任何领域概念、术语、上下文边界、聚合、实体字段、状态机、领域事件、权限规则或持久化模型，不更新 `docs/knowledges/domain/**`（索引、上下文地图、`A0-GitHub集成` 上下文概览与聚合实体均保持现状）。
- **Domain Model Sync 记录**：PRD、技术提案、本实现方案与独立 API spec 均声明无影响并给出理由；实现期若发现代码事实与领域模型不一致，以代码为准回写并在 PR 说明，不自行扩展业务语义。
- **模块边界与职责单一**：
  - 页面壳层 `GitHubTrackerPage` 只负责固定工具条、内容槽有界高度传递与非面板状态局部滚动；
  - `GitHubTrackerPanel` 只负责面板工具条固定、分栏网格有界行轨道、列表/详情滚动区归属与两处确定性滚动位置（详情复位、移动端列表位置保存/恢复）；
  - `GitHubIssueDetail` / `GitHubPullRequestDetail` 保持自然流式内容渲染，不感知高度约束与滚动容器；
  - 高度/视口契约由既有 `MainLayout` / `--app-viewport-height` / 动态可用高度提供，本次只消费不重建；不触碰 GraphQL/后端领域服务与数据层。

## 5. 测试矩阵

| 层级 | 范围与测试文件/用例 | 断言要点 | 命令与准入 |
|---|---|---|---|
| **L1 静态契约/守卫** | `apps/agent-web` 的 `graphql:check`、`build`（`tsc -b && vite build`）、`lint`；既有 `src/__tests__/viewport-standards.test.ts`、`ui-ux-standards.test.ts` 回归 | 无 GraphQL 契约/生成物 diff；TS strict 零错误；不引入 `h-screen`/`min-h-screen`/静态 `<n>vh`；无 `<12px` 微字号、硬编码色值或卡片嵌套回归；无新增 `console.*` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run test:unit` |
| **L2 单元（jsdom）** | 既有 `GitHubTrackerPanel.test.tsx`、`GitHubTrackerPage.test.tsx`、`GitHubIssueDetail.test.tsx`、`GitHubPullRequestDetail.test.tsx`、`GitHubLabelSelector.test.tsx`、`PrFeedbackSelector.test.tsx`、`IssueSessionDialog.test.tsx` 及 `lib/github-tracker*` 测试 | 既有列表/详情查询、错误通道、加载更多/重试、只读文案、创建会话/工作流、标签筛选、PR 反馈勾选/回传等行为零回归；不新增伪造 `scrollHeight`/`scrollTop` 几何断言；`useIsMobile` 在 jsdom 既有 matchMedia stub 下正常 | `pnpm --dir apps/agent-web run test:unit` |
| **L2 真实浏览器（Vitest Browser Mode / Chromium）** | 修改 `GitHubTrackerPage.browser.test.tsx`（有界帧挂载 + 既有 8 场景回归）；新增 `GitHubTrackerScroll.browser.test.tsx`（T-GITS-B1~B10） | 见下方用例表；全部使用真实几何 `scrollHeight`/`clientHeight`/`scrollTop` 与 `getBoundingClientRect`，挂载在 `h-app-viewport` 有界视口帧内；`expectNoDocumentVerticalScroll` 与 `expectNoHorizontalOverflow` 为硬断言；不使用 `waitForTimeout`，用 `expect`/`expect.poll`/双 RAF | `pnpm --dir apps/agent-web run test:browser`；与 unit 一并 `pnpm --dir apps/agent-web run test` |
| **L3 后端 API 集成** | **不适用（无新增用例/无后端改动）**；独立 spec：API-GITS-G1 契约/后端/部署零 diff 守卫；API-GITS-G2 既有相关 `tests/api` 套件串行回归；API-GITS-G3 构建与前端门禁 | GraphQL/OpenAPI/事件/错误码/鉴权/多租户零变更；既有后端单测/`tests/api` 回归全绿；不新增 `tests/api` 文件；不修改后端生产代码迎合测试 | 五子项目 `test`/`build`；Aspire 启动后按 `tests/api/AGENTS.md` 串行执行相关既有套件；**禁止与 `tests/e2e` 并行同一套服务** |
| **L4 全栈 E2E** | **不新增**（纯前端布局/滚动呈现问题由 L2 覆盖；遵从 `frontend-testing-architecture.md` §6 准入红线） | 既有 E2E 不新增、不扩大 `@smoke`；如既有 GitHub Tracker 相关 E2E 依赖既有选择器保持兼容 | 不新增用例（新增数 0） |
| **人工验收** | 桌面浏览器标准/窄/矮窗口、侧栏展开/收起、窗口缩放；移动端 375px 与真机地址栏/工具栏显隐、旋屏；只读态；创建会话/工作流；PR 反馈回传 | §9 验收 checklist 全项；滚动由浏览器原生承担、固定工具条/返回栏可见、无整页滚动与横向溢出、交互与文案零回归 | 发布前人工验收记录附 PR；不依赖线上埋点或新增遥测 |

**T-GITS-B 用例明细（`GitHubTrackerScroll.browser.test.tsx`）**：

| ID | 场景与步骤 | 关键断言 |
|---|---|---|
| **T-GITS-B1** | 桌面 1280×800：在有界帧内打开长正文 + 多评论长 Issue；另测短内容 Issue 与未选中占位 | 长 Issue：`detailPane.scrollHeight > clientHeight`；将 `scrollTop` 滚到底部后最后一条 `github-issue-comment` 与详情底部反馈/正文可见；页面 header 与面板工具条 `shrink-0` 完整可见且未被压缩（`header.scrollHeight <= header.clientHeight + 1` 或等价几何）；`expectNoDocumentVerticalScroll()`；`expectNoHorizontalOverflow(document.documentElement)` 与详情区无横向溢出；短内容详情 `scrollHeight <= clientHeight + 1` 无多余滚动条；未选中占位完整居中且无滚动 |
| **T-GITS-B2** | 桌面：打开含长正文、变更统计、多条 Check Runs、多个 Review Threads、普通评论与底部反馈选择区（`feedbackSlot`）的 PR 详情 | `detailPane.scrollHeight > clientHeight`；滚动到底部后 `github-pr-feedback-slot`、Check/Thread 复选框与「加入队列/立即纠偏」入口在详情可视区内可点击；滚动详情前后 `listPane.scrollTop` 不变；`expectNoDocumentVerticalScroll()` |
| **T-GITS-B3** | 桌面：长列表（≥ 一屏条目）与「加载更多」；再触发加载更多失败展示内联错误/重试；滚动列表时观察详情 | `listPane.scrollHeight > clientHeight`；滚动到底部 `github-load-more` 可见可点击；失败后 `github-list-inline-error` 与 `github-list-inline-retry` 可滚动到达且可点击；滚动列表不改变 `detailPane.scrollTop`；加载更多失败保留既有条目且列表仍可滚动 |
| **T-GITS-B4** | 桌面：滚动详情到中段，切换另一 Issue/PR 条目；再切换仓库/页签（通过 URL/控件） | 切换后 `detailPane.scrollTop === 0` 且新条目从顶部展示；切换条目时桌面 `listPane.scrollTop` 保持不变（不被误覆盖/清零）；切换仓库/页签后详情复位；列表内容在上下文变化后从顶部展示 |
| **T-GITS-B5** | 大屏与矮窗口（如 `setViewport({width:1280,height:180})` 或注入 `setAppViewportOverride({heightPx:180,offsetTopPx:0})`）：分别渲染页面级加载态、页面级错误态、仓库未授权态、上下文不可浏览态、无仓库空态 | 顶部 header 不被压缩裁切（关键标题/入口在可视区内或 header 内容自身不溢出裁切）；各状态区域 `overflow-y-auto` 且 `scrollHeight > clientHeight` 时可滚动到底部，完整看到文案与「重试」「前往设置绑定 GitHub」「查看可浏览仓库」等恢复入口；`expectNoDocumentVerticalScroll()`；`expectNoHorizontalOverflow(document.documentElement)` |
| **T-GITS-B6** | 移动端 375×820：从列表进入长 Issue/PR 详情并纵向滚动到中段与底部 | `detailPane.scrollHeight > clientHeight`；滚动过程中 `github-mobile-detail-bar`（含 `github-mobile-back-to-list`）`getBoundingClientRect().top` 始终贴合 `detailPane` 顶部（±1px）且可见、不随内容滚走；返回栏不透明背景不出现正文透底/遮挡内容（按钮可点击）；滚动到底部内容可达；`expectNoHorizontalOverflow(document.documentElement)`；`expectNoDocumentVerticalScroll()` |
| **T-GITS-B7** | 移动端 375px：先将列表滚动到非零位置（如 `listPane.scrollTop = 120` 并验证可滚动），点击条目进入详情，点击「返回列表」；再在列表滚动后切换页签/状态/标签筛选触发上下文变化；另验证桌面端点击条目不会覆盖列表滚动位置 | 进入详情前记录 `savedTop`；返回列表后列表重新可见且 `listPane.scrollTop` 接近 `savedTop`（±1px，使用 `expect.poll` 等待布局提交后恢复）并可继续滚动；上下文变化后列表 `scrollTop === 0` 且不恢复旧位置；桌面端滚动列表后切换条目 `listPane.scrollTop` 保持当前值不被改写（含跨断点/桌面操作防误覆盖） |
| **T-GITS-B8** | 移动端 375px：详情滚动中通过 `setAppViewportOverride` 或 `setViewport` 改变可用高度（如 820→480，含 offsetTop 场景） | 不刷新页面，`detailPane.clientHeight` 随可用高度变化并保持 `scrollHeight > clientHeight` 可滚动；返回栏仍固定在详情区顶部；底部内容可滚动到达；无横向溢出、无整页纵向滚动；列表返回后高度同样适配 |
| **T-GITS-B9** | 桌面/移动：刷新失败或加载更多失败后保留已展示内容；详情刷新失败内联错误保留旧详情 | 已展示条目/详情不消失且仍可滚动查看；内联错误、重试与「前往更新 GitHub 授权」入口可达；不造成整页滚动或高度塌陷；既有错误文案不改变 |
| **T-GITS-B10** | 只读工作区/只读角色：打开长 Issue/PR 详情并滚动；检查创建会话、创建工作流与 PR 反馈禁用态 | 浏览与滚动行为与普通成员一致（`scrollHeight > clientHeight` 可滚到底部）；`github-issue-create-session`、`github-issue-create-workflow`、PR 反馈提交按钮保持禁用并展示既有只读原因文案；不新增/隐藏入口 |

> 测试纪律：既有测试在 `GitHubTrackerPage.browser.test.tsx` 中统一改为有界视口帧挂载，**禁止**直接裸挂载页面导致 `h-full` 失去有限高度参照而漏检；browser 测试 mock 数据对齐 L1 生成类型；`setAppViewportOverride` 等注入在 `afterEach` 由既有 `src/test/browser/setup.ts` 清理，不跨用例污染；动画期间尺寸断言使用布局尺寸（`clientWidth`）而非受 transform 影响的 `boundingBox`；不使用固定 `waitForTimeout`。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引 / 缓存映射

| 对象 | 本次改动 | 说明 |
|---|---|---|
| MongoDB 集合/字段/索引/迁移脚本 | **无** | 不新增/修改集合、字段、枚举、索引、迁移编号或数据回填；`servers/**` 零改动；不执行 `syncIndexes` 或任何迁移脚本。 |
| GraphQL/OpenAPI/内部 HTTP/事件/错误码 | **无** | `contracts/**` 与前端生成物零 diff；`graphql:check` 仅作为一致性守卫。 |
| Redis/Apollo 规范化缓存/轮询 | **无** | 不改 Redis 键空间/TTL/刷新策略，不新增 GraphQL 请求/轮询；Apollo 缓存行为不变；仅组件级 DOM `scrollTop` 位置处理。 |
| 客户端运行时滚动位置 | 组件局部 ref（内存态） | `savedListScrollTopRef` 仅在 `GitHubTrackerPanel` 生命周期内保存移动端进入详情前的列表 `scrollTop`，返回可见后写回并清空；不写 `localStorage`/`sessionStorage`/Cookie/Store，不跨刷新/跨页面持久化；仓库/页签/状态/标签变化或切回桌面时丢弃。 |
| 客户端布局状态 | 浏览器原生滚动 + 既有动态高度变量 | 列表/详情滚动位置由浏览器原生滚动容器维护；高度来自既有 `h-app-viewport`/`--app-viewport-height`/`app-viewport-frame`；本次不新增 CSS 变量、全局监听或高度测量。 |
| 领域模型文档 | **无改动** | 无影响；不更新 `docs/knowledges/domain/**`。 |

### 6.2 迁移与执行顺序

```mermaid
flowchart LR
    A["1. Phase 0 基线与 RED<br/>零 diff 守卫 + 现有测试基线<br/>browser 有界帧挂载 + 新增滚动用例先红"] --> B["2. Phase 1 页面壳层<br/>header shrink-0 + 内容槽 flex 纵向<br/>非面板状态局部滚动兜底"]
    B --> C["3. Phase 2 面板高度链<br/>根 h-full 回退 + 网格显式行轨道<br/>移动端返回栏 sticky + 占位防裁切"]
    C --> D["4. Phase 3 滚动位置语义<br/>详情切换 scrollTop=0<br/>移动端列表位置保存/恢复/清理"]
    D --> E["5. Phase 4 验证与发布准备<br/>L2 全量 + lint/build/graphql:check<br/>零 diff 守卫 + 既有 tests/api 串行回归"]
    E --> F["6. 发布 agent-web 静态产物<br/>按 §7.1 冒烟；如需要按 §7.2 回滚"]
```

1. **无 migration 新增/执行**：无数据库/缓存/索引/数据回填；不执行任何迁移脚本。
2. **无契约发布顺序**：`contracts/**` 与生成物零 diff；无 codegen 变更；前端实现与测试合入后按既有静态产物流程发布 `agent-web`。
3. **配置顺序**：无环境变量/部署配置变化；无需重启或发布后端、控制器、cloud-controller、worker/archiver。
4. **回滚**：仅切回上一版 `agent-web` 静态产物；浏览器内滚动位置 ref 与 DOM 状态随页面刷新重置，无服务端残留。

## 7. 上线单

### 7.1 发布步骤（仅 `agent-web` 静态产物；无后端/数据/环境变量发布）

1. **发布前准备**：
   - 确认 diff 范围仅含 `apps/agent-web/src/pages/GitHubTrackerPage.tsx`、`apps/agent-web/src/components/github/GitHubTrackerPanel.tsx`、对应测试文件与 `docs/engineering/plan/20270101-fix-github-issue-detail-scroll*.md`；确认 `contracts/**`、`apps/agent-web/src/graphql/generated/**`、`servers/**`、`packages/**`、`deploy/**`、`aspire/**`、`apps/admin-web/**` 与 `docs/knowledges/domain/**` 零 diff。
   - CI/本地硬门禁：`pnpm --dir apps/agent-web run graphql:check`、`lint`、`build`（`tsc -b && vite build`）、`test:unit`、`test:browser` 全绿；后端五子项目 `test`/`build` 回归通过；按独立 API spec 执行 API-GITS-G1 零 diff 守卫、API-GITS-G3 门禁与 API-GITS-G2 既有相关 `tests/api` 套件串行回归；L4 不新增。
   - 人工核对：browser 测试均在 `h-app-viewport` 有界帧内挂载；无新增 `h-screen`/静态 `vh`/`console.*`；无新增网络请求/轮询/依赖。
2. **发布 `agent-web` 静态产物**：
   - 按既有前端构建发布流程部署 `agent-web` 新产物（如存在前端镜像/静态资源版本则按既有流程更新；不发布/重启后端服务、控制器、cloud-controller、worker/archiver，不涉及数据库/缓存/迁移）。
   - 上线冒烟矩阵（桌面 Chrome 标准/窄/矮窗口 + 展开/收起侧栏 + 窗口缩放；移动端 375px 浏览器 + 真机/设备模拟地址栏显隐/旋屏）：
     - **Issue 详情**：打开长正文/多评论 Issue，详情区可滚轮/触控板/拖动滚动条/键盘滚动到底部；顶部标题/仓库选择/来源标注/上下文/页签/状态与标签筛选/刷新/更新时间固定可见且不被压缩；短内容无多余滚动条；无整页纵向滚动与横向溢出；超长表格/链接/代码块不撑破页面。
     - **PR 详情**：含变更统计、多条 Checks、多个 Review Threads、普通评论与底部反馈选择区的 PR 可滚动到底部并到达反馈区；勾选、补充说明、加入队列/立即纠偏与既有回传成功/失败提示不回归。
     - **列表**：条目多或点击「加载更多」后列表在侧栏内滚动到底部，「加载更多」按钮/加载更多失败内联错误与重试可达；列表与详情滚动互不影响；刷新/加载更多失败保留当前内容且仍可滚动。
     - **切换与位置**：切换条目/仓库/页签后详情从顶部展示；桌面列表位置不被切换条目覆盖；移动端详情顶部「返回列表」栏滚动时固定可见、不透明不透底；返回列表后恢复进入前滚动位置并可继续滚动；仓库/页签/状态/标签变化后列表从顶部开始。
     - **响应式与动态高度**：桌面窄/矮窗口、侧栏展开/收起、窗口缩放后仍可滚动且工具条不裁切；移动端 375px 无横向溢出与整页纵向滚动；浏览器地址栏/工具栏显隐或旋屏后列表/详情高度自动适配无需刷新（沿用既有动态可用高度能力）。
     - **状态与只读**：页面级加载/空态/错误/未授权/上下文不可浏览/无仓库态在可用区内完整展示，极矮窗口可局部滚动查看完整文案与「重试」「前往设置绑定 GitHub」「查看可浏览仓库」等恢复入口；未选中占位居中完整；列表/详情加载骨架、空态、错误态不裁切；只读角色/只读工作区下浏览与滚动正常，创建会话/创建工作流/PR 回传按钮保持禁用与既有原因说明。
     - **既有交互回归**：仓库切换、Issues/Pull Requests 页签、状态/标签筛选、分页与刷新、深链（含工作目录上下文）恢复、创建会话处理 Issue、创建工作流、PR 反馈选择/补充说明/加入队列/立即纠偏、来源标注、更新时间、授权不足/限流/不可用错误与降级提示文案与恢复路径均与改动前一致。
3. **观察与归档**：发布后 24h 关注 §7.3；更新 PR 与验收记录；无需后端变更单/迁移执行单。

### 7.2 回滚方案

| 场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| 发布后 Issue/PR 详情/列表滚动失效、工具条被压缩、移动端返回栏遮挡/无法返回、或返回列表位置/交互异常 | 立即切回上一版 `agent-web` 静态产物（或前端镜像/静态资源版本回退），刷新用户浏览器缓存/强制刷新验证；无需后端、数据库、缓存、环境变量或迁移操作 | 无契约/数据/配置/迁移变更，回滚即时；浏览器仅保留组件内存态 ref，刷新即重置；已提交的创建会话/工作流/PR 反馈结果由既有后端持久化/状态机保留，不依赖前端回滚 |
| 仅移动端或仅桌面端表现异常 | 先按场景确认是否命中既有动态高度/浏览器兼容问题并记录环境；若影响核心阅读/操作，仍按上表回退 `agent-web` 静态产物，修复后重新发布 | 无数据风险；回滚不影响已登录会话/既有数据与权限边界 |
| L2 browser 测试或 L1 门禁红灯 | 不发布；在分支修复实现或更新断言/夹具（既有旧断言同步到目标行为，禁止留白名单/跳过）；若发现产品/技术方案实质问题按工作流规则打回上游评审 | 发布前门禁问题不进入生产；不修改后端生产代码/契约或放宽守卫来通过 |

### 7.3 监控告警

- **无新增后端日志字段/指标/告警规则，无前端遥测/埋点**；沿用既有观测（`contracts/observability.md`、前端 `src/lib/logger.ts` 静默口径）与发布后人工冒烟：
  - **后端/接口指标零变化**：`github:tracker` / `repoIssues` / `repoIssueDetail` / `repoPullRequests` / `repoPullRequestDetail` 等查询量、错误率、延迟与发布前基线一致；不新增请求、轮询、缓存键或错误码。
  - **前端错误反馈**：不新增 `console.*` 或全局监听；`scrollTop` 读写与 `useLayoutEffect` 异常不应导致渲染崩溃（实现仅对存在 ref 的 DOM 操作并判空）；上线后无新增前端白屏/崩溃。
  - **体验指标（人工/验收）**：桌面/移动端详情滚动到底部可达率 100%；页面级文档纵向滚动为 0；顶部工具条与移动端返回栏可见；列表/详情独立滚动与切换复位/返回位置恢复符合预期；无横向溢出。
  - **告警阈值**：本需求不新增告警；沿用既有 GraphQL 错误率/接口延迟/前端可用性既有告警。若发布窗口内出现异常先确认是否与前端静态产物发布相关（预期零后端相关），必要时按 §7.2 回滚 `agent-web` 产物。

### 7.4 环境变量清单

| 变量 | 所属 | 改动 | 说明 |
|---|---|---|---|
| 无新增/修改/删除环境变量 | `agent-web` / 全部后端与控制器 / 部署 | — | 不新增 `VITE_*`、服务端 env、Secret、端口、频道或测试开关；`tests/api` 回归复用既有环境变量（`API_URL`/`ADMIN_API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL`/`CREDENTIAL_ENCRYPTION_KEY` 等按既有套件需要）；无新依赖包/manifest/Aspire 参数变更。 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `apps/agent-web/src/pages/GitHubTrackerPage.tsx:188` 根容器为 `flex h-full min-h-0 min-w-0 flex-col`；`:189` `<header className="flex min-w-0 flex-col gap-2 border-b border-border bg-card/40 px-4 py-3 md:px-6">` **缺 `shrink-0`**；`:296` 内容槽为 `div className="min-h-0 flex-1 overflow-hidden"`，**布局为 block、缺 flex 容器语义**，导致子面板 `flex-1` 不生效并按内容撑高后被裁剪；`:298/:304/:324/:356/:387` 分别为加载骨架、页面级错误态、仓库未授权态、上下文不可浏览态与 `EmptyState` 无仓库空态，其中居中态为 `flex h-full min-h-0 flex-col items-center justify-center`，**无自身 `overflow-y-auto` 兜底**，极矮窗口会被内容槽 `overflow-hidden` 裁切；其余数据/URL/弹窗逻辑正常。 | 按 §3.3.1 修复 header `shrink-0`、内容槽纵向 flex + `min-w-0`、各非面板状态外层滚动 + 内层 `min-h-full` 居中；保留既有查询/权限/深链/弹窗逻辑。 |
| F2 | `apps/agent-web/src/pages/MainLayout.tsx:291` 桌面网格外壳 `grid h-app-viewport min-h-0 pt-safe`、`:317` 桌面 `<main className="min-h-0 min-w-0 overflow-auto">` 内挂 `<Outlet />`；移动端 `:397` 外壳 `app-viewport-frame flex min-w-0 flex-col overflow-x-hidden pt-safe`、`:354` 其余路由 `<main className="h-full min-h-0 min-w-0 overflow-auto">` 挂 `<Outlet />`。主布局已提供有界高度，页面根 `h-full` 可承接；`/github` 不在移动端底部导航 `showBottomNav` 路由内（无底部导航占位）。 | 高度链起点零改动，按提案 §2.1/§5.3 仅消费既有契约；移动端详情/列表可用高度由 `app-viewport-frame` 传递，动态高度变化无需 JS 重算。 |
| F3 | `apps/agent-web/src/components/github/GitHubTrackerPanel.tsx:1053` 面板根 `flex min-h-0 min-w-0 flex-1 flex-col` **缺 `h-full` 高度回退**；`:1054` 面板固定工具条为 `shrink-0`；`:1198` 分栏网格 `grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]` **无显式行轨道、无 `min-w-0`**；`:1200~1205` 列表区 `min-h-0 min-w-0 overflow-y-auto ... hidden md:block`（选中后隐藏）；`:1361~1364` 详情区 `min-h-0 min-w-0 overflow-y-auto ... block/hidden md:block`；`:1365~1378` 移动端返回栏为普通流内 div（`flex ... border-b px-3 py-2 md:hidden`，**未 sticky、背景未声明**）；`:940` 详情占位 `flex h-full min-h-0 flex-col items-center justify-center`（固定高度居中，极矮窗口可能顶部裁切）；`:949` 骨架与 `:958` 错误态自然流式。 | 按 §3.3.2 补根 `h-full`、网格 `min-w-0 grid-rows-[minmax(0,1fr)]`、移动端返回栏 sticky 不透明固定行、占位 `min-h-full`；列表/详情区保持独立 `overflow-y-auto`；不改变数据/筛选/分页/错误通道逻辑。 |
| F4 | `apps/agent-web/src/components/github/GitHubIssueDetail.tsx:96` 根 `flex min-w-0 flex-col gap-4 p-4`，正文/评论无内部纵向滚动、保留 `wrap-anywhere`/`overflow-x-auto` 横向防御；`GitHubPullRequestDetail.tsx:125` 根 `flex min-h-0 min-w-0 flex-col`，正文/Checks/Threads/评论自然流式，`:543` 反馈槽 `sticky bottom-0 z-10 shrink-0 border-t border-border bg-card/95 p-3 backdrop-blur`。 | 两详情内容组件零改动；PR 反馈槽保持既有 `sticky bottom-0 z-10`，返回栏采用 `z-20` 不冲突；滚动统一由详情区承担。 |
| F5 | `apps/agent-web/src/hooks/useIsMobile.ts` 已实现 `<768px` 断点订阅（`useSyncExternalStore` + `matchMedia('(max-width: 767px)')` + `window.innerWidth < 768`）；`vitest.setup.ts` 提供 `window.matchMedia` stub（`matches:false`、`add/removeEventListener` no-op），jsdom 既有测试默认 `innerWidth=1024` 走桌面分支不受影响。 | 直接复用 `useIsMobile` 判断移动端位置保存/恢复；不新增媒体查询与监听；browser 测试可通过 `setViewport` 真实切换断点验证桌面/移动端差异。 |
| F6 | `apps/agent-web/src/test/browser/layout.ts` 已提供 `VIEWPORTS`（含 `DESKTOP` 1280×800、`MOBILE` 390×844、`MOBILE_NARROW` 320×568）、`setViewport`、`expectNoHorizontalOverflow`、`expectElementWithinViewport`、`setAppViewportOverride`/`clearAppViewportOverride`、`expectElementWithinAppViewport`、`expectNoDocumentVerticalScroll`，并由 `src/test/browser/index.ts` 导出；`src/test/browser/setup.ts` 在 `afterEach` 清理 `--app-viewport-height`/`--app-viewport-offset-top` 与根 class。 | 测试底座零改动，直接复用既有 helper；新增 browser 测试在 `h-app-viewport` 容器内挂载页面，使用 `setViewport`/`setAppViewportOverride` 覆盖标准/矮窗口/动态高度场景；不新增 `waitForTimeout`。 |
| F7 | 既有 `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx` 的多个用例直接 `renderWithProviders(<GitHubTrackerPage />, ...)` 裸挂载（无有限高度父级），未验证真实主布局高度约束；现有断言覆盖 375px 移动端钻取与横向溢出、桌面分栏、标签选择器浮层/软键盘帧/暗色/校验/键盘导航与创建工作流弹窗；`GitHubTrackerPanel.test.tsx` 为 jsdom 行为/错误通道/只读/返回列表等回归。 | 按 §3.3.3 为既有 browser 测试增加 `h-app-viewport` 有界包装并保留全部断言；新增 `GitHubTrackerScroll.browser.test.tsx` 专门覆盖 T-GITS-B1~B10；既有 unit 测试作为回归不新增布局伪造断言。 |
| F8 | `apps/agent-web/src/index.css` 已定义 `--app-viewport-height`（`:root 100vh` + `@supports 100dvh`）与 `h-app-viewport`/`min-h-app-viewport`/`max-h-app-viewport-inset`/`app-viewport-frame`/`app-overlay-frame` 等 utility；`apps/agent-web/src/__tests__/viewport-standards.test.ts` 与 `ui-ux-standards.test.ts` 已存在静态守卫。 | 本次不新增 CSS 变量/utility、不使用 `h-screen`/静态 `<n>vh`；不新增 `h-full` 之外的固定高度；既有守卫作为 L1 回归。 |
| F9 | `docs/product/draft/20270101-github-issue-detail-scroll.md`（PRD v1.1）与 `docs/engineering/proposals/20270101-fix-github-issue-detail-scroll.md`（提案 v1.1）已评审通过且口径一致；`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md` 记录站内浏览/创建工作流等业务事实，本次纯滚动呈现修复不改变上述业务事实；`contracts/github.graphql` 等既有契约无变更需求。 | 上游文档与领域模型零改动；本次只新增 plan 与独立 API spec；若实现发现方案/代码事实冲突按工作流打回，不私改上游。 |
| F10 | 命令与脚本：`apps/agent-web` 的 `package.json` 提供 `graphql:check`、`build`（`tsc -b && vite build`）、`lint`、`test:unit`（`vitest run --project unit`）、`test:browser`（`vitest run --project browser`）、`test`（`vitest run`）；五个后端/控制器子项目均提供 `test`/`build`；`tests/api` 提供 `test`（`fileParallelism:false` 串行，`tests/api/AGENTS.md` 要求仅 Aspire 编排且禁止与 `tests/e2e` 并行）。 | §10 命令参考按实际脚本；独立 API spec 明确零 diff 守卫与既有套件串行回归，不新增 `tests/api` 用例文件（见 §8.2 D5）。 |

### 8.2 计划期裁决（含上游审核 2 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| **D1** | **移动端详情「返回列表」栏落地方式择一**（上游审核待确认 1） | **采用「详情滚动容器内 `sticky top-0` + 不透明背景与分隔边界」**：返回栏保持为 `github-detail-pane` 滚动容器内第一行，class 为 `sticky top-0 z-20 flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2 md:hidden`，新增 `data-testid="github-mobile-detail-bar"`；保留 `github-detail-pane` 作为唯一滚动容器与既有 `data-testid`/DOM 语义，不改为「外层 flex-col + 内层滚动区」。 | 理由：① 既有 browser/产品口径以 `github-detail-pane` 为详情滚动容器，sticky 不改变滚动容器层级，兼容既有 `GitHubTrackerPage.browser.test.tsx` 与 `expectNoHorizontalOverflow(detailPane)` 等断言；② `sticky top-0` 在流内占据自身高度（不遮挡正文/操作入口），配合不透明 `bg-card`（与卡片表面一致，非 `/40` 半透明）与 `z-20`（高于 PR 反馈槽 `z-10`）防止代码块/表格/徽章滚过时透底；③ 外层 flex-col + 内层滚动区会改变滚动容器语义并需要迁移滚动 ref/测试选择器，收益不足。落点 §3.3.2、F3、T-GITS-B6。 |
| **D2** | **移动端列表滚动位置恢复的作用域与时机**（上游审核待确认 2） | **仅在移动端（复用 `useIsMobile`）且从列表视图点击条目进入详情时保存列表 `scrollTop`；仅在列表由隐藏恢复可见（`selectedNumber` 变为 `null`）且 `isMobile === true`、上下文键未变时于 `useLayoutEffect` 写回并消费记录**：<br/>- 桌面端（`>= md`）点击条目/刷新不保存、不写回，不清洗当前列表滚动位置，且桌面操作清空旧记录防跨断点误用；<br/>- `!isMobile`（跨断点缩放到桌面）时清空旧记录；<br/>- 列表上下文键 `currentListKey`（`repo\|tab\|state\|labels`）变化时（含 `handleTabChange`/`handleStateChange`/`resetListAfterFilterChange`）丢弃旧记录并将列表 `scrollTop` 置 `0`，列表从顶部开始；<br/>- 详情复位使用 `useLayoutEffect`（依赖 `repo`/`tab`/`selectedNumber`）写 `detailPaneRef.scrollTop = 0`；列表恢复使用 `useLayoutEffect` 在布局提交后写回，减少视觉跳动；<br/>- 刷新列表/加载更多不重置列表滚动位置（同上下文），不读改详情位置；不新增全局 Store/localStorage/滚动监听。 | 理由：桌面端列表常驻可见，保存/恢复机制不应介入其滚动位置；移动端 `hidden`（`display:none`）会销毁布局盒把 `scrollTop` 归零，必须在进入前记录、返回可见后恢复；上下文变更从顶部开始符合 PRD §5.3；`useLayoutEffect` 保证在绘制前完成复位/恢复减少跳动；上下文重置 effect 声明/执行先于恢复 effect，防止同次提交恢复旧位置；消费记录避免后续误恢复。落点 §3.3.2、§4.1 S3、T-GITS-B4/B7。 |
| **D3** | **矮窗口非面板状态防裁切实现模式** | 页面级非面板状态统一采用「**外层 `min-h-0 flex-1 overflow-y-auto` + 内层 `flex min-h-full flex-col items-center justify-center`**」；加载骨架外层 `min-h-0 flex-1 overflow-y-auto p-6`；不使用 `h-full` 固定高度直接居中（避免内容高于容器时顶部溢出不可滚动）；详情占位同理改为详情滚动容器内 `min-h-full` 居中。 | 保证可用高度充足时居中、极矮窗口时可从顶部滚到完整文案与恢复入口，且不撑高父级；同时保留 `role`/`data-testid`/既有入口。落点 §3.3.1、§3.3.2、F1、T-GITS-B5。 |
| **D4** | **详情内容组件与内部嵌套滚动边界** | `GitHubIssueDetail`、`GitHubPullRequestDetail`、`PrFeedbackSelector` 保持自然流式高度，不设固定高度/不新增内部纵向滚动；仅 `github-list-pane` 与 `github-detail-pane` 两个纵向滚动容器；PR 反馈槽继续使用既有 `sticky bottom-0 z-10`。 | 遵守提案 §5.2「内容自然流式高度」「单一纵向滚动归属」与「横向溢出边界」；避免双重滚动条与滚动冲突；详情占位/骨架/错误态在详情容器内自然展示。落点 §3.3.2、F4、T-GITS-B1/B2/B9。 |
| **D5** | **零后端改动下的独立 API 集成测试 spec 定位** | 产出 `docs/engineering/plan/20270101-fix-github-issue-detail-scroll-api-spec.md`，定位为**无新增 API 语义/零契约变更的守卫与既有回归 spec**：L3 不适用、不新增 `tests/api` 文件；用例为 API-GITS-G1 契约/后端/部署零 diff 守卫、API-GITS-G2 既有相关 `tests/api` 套件串行回归（按实际文件名检索，不维护手工清单）、API-GITS-G3 构建与前端门禁（含 L2 全量）；现有基线预期直接 GREEN，若失败先查环境/夹具，确认真实回归则停止发布并回退上游评审（不得改后端生产行为/契约）。 | 与提案 §3.1/§9 L3「不适用」及节点独立 spec 交付要求对齐；严格遵守 `tests/api/AGENTS.md`（Aspire 编排、串行、禁止与 E2E 并行、不维护手工用例清单）。落点 §3.5、独立 API spec。 |
| **D6** | **上游方案与被否决方案确认** | 确认不采用固定像素/视口比例高度、JS 高度测量/`ResizeObserver`/滚轮劫持/虚拟滚动、整页滚动、整块重建详情组件、`display:none` 自动保留滚动位置假设、全局持久化等提案已否决方案；本次仅 CSS 高度约束链 + 两处确定性组件级 `scrollTop` 处理。 | 与提案 §6.1 技术决策表一致；最小爆炸半径、不新增依赖/监听/请求；落到 §3.3.1/§3.3.2 与 §4.1 S1~S3。 |
| **D7** | **上游文档边界与问题处置** | 本节点不修改上游 PRD / 技术提案 / 领域模型文档；已核对 PRD v1.1 与提案 v1.1 无阻断问题，1 项上游待确认（返回栏方式）与 1 项作用域/时机均已在 D1/D2 裁决，无打回事项。若实现期间发现实质矛盾，按工作流规则调用 `rejectCurrentNode` 打回并说明原因（可 `targetNodeId: product-design`）。 | 工作流节点职责边界；本节点只产出实现方案与 API spec；落点本计划头部说明与 §10。 |

## 9. 验收 checklist

- [ ] **契约与后端零改动**：`contracts/**`、`apps/agent-web/src/graphql/generated/**`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 生产代码与 `deploy/**`、`aspire/**` 零 diff；`apps/admin-web` 零改动；五子项目既有单测/构建回归通过；`graphql:check` 与 `build` 通过；独立 API spec 的 API-GITS-G1/G3 执行并记录。
- [ ] **页面壳层高度约束**：`GitHubTrackerPage` 根容器保持 `h-full + min-h-0 + min-w-0 + flex-col`；`<header>` 具备 `shrink-0` 不被压缩/裁切；内容槽具备 `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`；页面级加载/错误/未授权/上下文不可浏览/无仓库状态均可局部纵向滚动查看完整文案与「重试」「前往设置绑定 GitHub」「查看可浏览仓库」等恢复入口，极矮窗口不裁切且无整页纵向滚动。
- [ ] **Tracker 面板高度链与网格**：面板根具备 `h-full` 回退 + `flex-1/min-h-0/min-w-0/flex-col`；面板工具条 `shrink-0` 固定；分栏网格具备 `min-h-0 flex-1 min-w-0 grid-cols-1 grid-rows-[minmax(0,1fr)]` 与桌面双列 `md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]`；列表区/详情区具备 `min-h-0 min-w-0 overflow-y-auto`，高度由网格行高严格决定，不出现内容撑高或内部嵌套纵向滚动。
- [ ] **Issue 详情滚动**：桌面端长正文/多评论/长代码块/表格/长链接的 Issue 详情可纵向滚动到底部（`scrollHeight > clientHeight`、末尾内容可见），顶部标题/仓库/来源/上下文/页签/筛选/刷新/更新时间固定可见且不被压缩；短内容无多余滚动条；无整页纵向滚动、无横向溢出。
- [ ] **PR 详情滚动**：含变更统计、多条 Checks、多个 Review Threads、普通评论与底部反馈选择区的 PR 详情可滚动到底部并到达反馈区；复选框/补充说明/加入队列/立即纠偏可操作；既有回传成功/失败提示与清空选择行为不变；反馈槽吸底正常。
- [ ] **列表滚动与独立性**：条目众多或点击「加载更多」后列表可在侧栏内滚动到底部，`github-load-more` 可见可点击；加载更多失败时 `github-list-inline-error` 与「重试」/授权外链可滚动到达；滚动详情不改变列表滚动位置、滚动列表不移动详情；刷新/加载更多失败保留当前已展示内容且仍可滚动。
- [ ] **切换复位与移动端位置恢复**：切换条目/仓库/页签后详情 `scrollTop === 0` 从顶部展示；桌面列表滚动位置在切换条目/刷新时不被误覆盖；移动端 375px 进入详情前记录列表位置，返回列表可见后恢复（`scrollTop` 接近原值并可继续滚动）；仓库/页签/状态/标签变化后丢弃旧位置且列表从顶部开始；跨断点/桌面操作不误恢复旧位置。
- [ ] **移动端返回栏与动态高度**：移动端 375px 详情「返回列表」栏（`github-mobile-detail-bar`）在详情滚动过程中始终固定在详情区顶部（`sticky top-0 z-20`、不透明 `bg-card`、下边界 `border-b`），不随内容滚走、不透底、不遮挡正文/操作入口，返回按钮可点击；地址栏/工具栏显隐/旋屏（既有动态可用高度变化）后列表/详情高度自动适配且仍可滚动、无需刷新、无横向溢出与整页纵向滚动。
- [ ] **状态与只读零回归**：未选中占位居中完整；列表/详情骨架、空态、错误态、刷新错误内联提示、授权/限流/不可用降级提示完整显示且恢复入口可操作；只读角色/只读工作区下浏览与滚动行为与普通成员一致，创建会话/创建工作流/PR 反馈按钮保持既有禁用与原因文案；来源标注、更新时间、深链（含工作目录上下文）恢复不变。
- [ ] **交互与入口零回归**：仓库切换、Issues/Pull Requests 页签、状态筛选、标签筛选与自定义标签校验、分页「加载更多」、手动刷新、创建会话处理此 Issue、创建工作流、PR 反馈勾选/全选/补充说明 2000 字草稿/加入队列/立即纠偏等既有流程与文案全部验收通过。
- [ ] **测试与静态门禁**：`apps/agent-web` 的 `test:unit`（既有 `GitHubTrackerPanel.test.tsx`、`GitHubTrackerPage.test.tsx`、详情/标签/弹窗测试与 `ui-ux-standards.test.ts`、`viewport-standards.test.ts`）、`test:browser`（修改后的 `GitHubTrackerPage.browser.test.tsx` 全部在有界 `h-app-viewport` 帧内通过；新增 `GitHubTrackerScroll.browser.test.tsx` 的 T-GITS-B1~B10 全绿）、`lint`、`build`、`graphql:check` 全部通过；无 `waitForTimeout`、无旧断言白名单/跳过、无新增 `console.*`/`h-screen`/静态 `vh`/依赖。
- [ ] **L3/L4 边界**：独立 API 集成测试 spec 已产出并执行 API-GITS-G1 零 diff 守卫、API-GITS-G2 既有相关 `tests/api` 套件串行回归（仅 Aspire 编排，未与 `tests/e2e` 并行）、API-GITS-G3 门禁；未新增 `tests/api` 用例文件、未修改后端生产代码/契约；未新增全栈 E2E、未扩大 `@smoke`。
- [ ] **领域模型与文档**：领域模型无影响结论与理由在 PRD/提案/本计划/API spec 中完整记录，`docs/knowledges/domain/**` 未改动；上游 PRD/提案未在本节点修改；未追加手工历史文档索引；本计划与独立 API spec 提交至 `feature/20270101-github-issue-detail-scroll` 分支并随主 PR #989 更新。
- [ ] **上线单确认**：发布步骤（仅 `agent-web` 静态产物、发布前门禁、发布后冒烟矩阵）、回滚方案（切回上一版静态产物、无数据/迁移/配置回退）、监控告警（无新增后端指标/遥测、人工体验检查项与既有告警沿用）、环境变量清单（无新增/修改/删除）评审确认；本节点产物写入黑板（「实现方案」「API集成测试Spec」）后调用 `completeCurrentNode`。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20270101-github-issue-detail-scroll.md]]
- 关联技术提案：[[../proposals/20270101-fix-github-issue-detail-scroll.md]]
- 独立 API 集成测试 spec：[[20270101-fix-github-issue-detail-scroll-api-spec.md]]
- 关联产品方案：[[../../product/draft/20261224-in-app-github-issue-pr-panel.md]]
- 关联技术方案：[[../proposals/20261224-feat-in-app-github-issue-pr-panel.md]]
- 动态可用高度方案：[[../../product/draft/20261227-mobile-dynamic-viewport-height.md]] / [[../proposals/20261227-feat-mobile-dynamic-viewport-height.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 领域模型：`docs/knowledges/domain/00-领域模型库-索引.md`（无变更）、`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`（无变更）
- 关联 Issue：[Deliay/z-agent-gear#950](https://github.com/Deliay/z-agent-gear/issues/950)、主 PR [#989](https://github.com/Deliay/z-agent-gear/pull/989)

**命令参考**：

```bash
# 前端 L1 静态门禁（agent-web）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint

# 前端 L2 单元与真实浏览器测试
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run test

# 后端五子项目零改动单测与构建回归
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# 独立 API spec 守卫与既有 tests/api 回归（仅 Aspire 编排，串行；禁止与 tests/e2e 并行）
git fetch origin main
git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated servers packages/agent-controller deploy aspire apps/admin-web docs/knowledges/domain
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
# 按 tests/api/AGENTS.md 注入环境变量后串行运行；按仓库实际文件名检索相关既有套件
pnpm --dir tests/api test
```
