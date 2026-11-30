---
description: Agent Web v2 全量重构 Phase B 技术提案与并行实现蓝图：模块化非冲突文件所有权划分、质量守卫升级、data-testid 兼容契约与单测/E2E 更新计划
type: Permanent
---

# Agent Web v2 全面重构 — Phase B 技术提案与并行实现蓝图

**功能名称**: Agent Web v2 全面重构（Atelier Console）  
**关联 PRD**: [docs/product/draft/20261130-agent-web-redesign-v2.md](../../product/draft/20261130-agent-web-redesign-v2.md)  
**关联设计规范**:
- [设计语言与设计系统规范](../design/20261130-design-system-spec.md)
- [信息架构与全页面规范](../design/20261130-pages-and-ia-spec.md)
- [移动端极简核心规范](../design/20261130-mobile-minimal-core-spec.md)
- [全局 UI/UX 规范](../ui-ux-standards.md)

**技术提案版本**: v2.0  
**创建日期**: 2026-11-30  
**Stitch 项目 ID**: `projects/8717029909767956803`（`Agent Web Redesign v2`）  
**领域模型影响**: 无（纯前端表现层与信息架构重构，零后端、零 GraphQL/OpenAPI/AsyncAPI 契约、零持久化实体与状态机变化，详见 §7）。

---

## 1. 架构总览与技术栈约束

沿用 `apps/agent-web` 既有成熟技术栈，**零新增重型运行时依赖**：
- **核心**：React 19 + TypeScript（strict）+ Vite 8 + React Router v7
- **样式与组件基座**：Tailwind CSS v4 + `@base-ui/react` + `class-variance-authority` + `lucide-react` + `sonner`
- **数据层**：Apollo Client v4 + 既有 `HOME_OVERVIEW` / `SETTINGS_OVERVIEW` 聚合查询 + `useUserEventStream` SSE（**零接口改动、零额外轮询**）
- **富渲染引擎**：`react-markdown` + `remark-gfm` + `react-syntax-highlighter`（双主题 `oneLight`/`oneDark`）+ `mermaid` + `monaco-editor` + `@xterm/headless` + `@xyflow/react` + `@dagrejs/dagre`

```mermaid
graph TD
    M0["Wave 0 — Foundation<br/>M1: Design Tokens, Primitives & Status Matrix<br/>(index.css, components/ui/*, lib/status-tokens.ts, ui-ux-standards.test.ts)"]

    M0 --> M2["Wave 1 (Parallel) — M2: Auth & Main Shell<br/>Login/Callback/IdentityChoice + MainLayout/ActivityRail/Sidebar/MobileBottomNav/QuickCreate + HomePage"]
    M0 --> M3["Wave 1 (Parallel) — M3: Chat Session & Markdown<br/>SessionPage/SessionView/SessionHeader/MessageList/MarkdownContent/CodeBlock/DiffView/Terminal/AcpCards/InputBox/PreviewPane"]
    M0 --> M4["Wave 1 (Parallel) — M4: Workflows & Workgroups<br/>WorkflowInstancePage + components/workflow/* + WorkgroupPage + components/workgroup/*"]
    M0 --> M5["Wave 1 (Parallel) — M5: Settings Studio & Infra<br/>SettingsPage (7-Category Master-Detail) + ControllerConfigPage + components/settings/* + components/cloud-host/*"]
    M0 --> M6["Wave 1 (Parallel) — M6: KB, Billing & Team<br/>KnowledgeBasePage + BillingPage + WorkspacePage + TenantMembersPage + components/knowledge-base/*"]

    M2 --> M7["Wave 2 — Verification & E2E Alignment<br/>Vitest full suite + Playwright E2E selectors & responsive/a11y guards"]
    M3 --> M7
    M4 --> M7
    M5 --> M7
    M6 --> M7
```

---

## 2. Phase B 非冲突并行模块划分与文件所有权（Module Ownership Map）

为确保 Phase B 多 Agent 并行开发 **零文件冲突、零重复修改**，按严格的两波次执行：**Wave 0（M1 基准层合入或先落定）→ Wave 1（M2~M6 五路完全隔离并行）→ Wave 2（M7 集成与 E2E 回归）**。

| 模块 ID | 负责人角色 | 独占目录 / 文件范围（禁止跨界修改） | 核心交付内容 |
| --- | --- | --- | --- |
| **M1（Wave 0 前置）** | `foundation-engineer` | `apps/agent-web/src/index.css`<br/>`apps/agent-web/src/lib/status-tokens.ts`（新建）<br/>`apps/agent-web/src/components/ui/**`<br/>`apps/agent-web/src/components/brand/AgentGearLogo.tsx`（新建）<br/>`apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 1. 落地 Atelier Alabaster / Carbon Obsidian OKLCH Token（含 `--code-header`、`--diff-add-bg`、`--diff-del-bg`、`--terminal-bg`）。<br/>2. 统一 `status-tokens.ts` 状态矩阵。<br/>3. 升级 16 个原子组件 + 新增 `Tabs` / `SegmentedControl` / `Tooltip` / `Skeleton` / `StatusBadge` / `EnvCapsulePopover` / `AgentGearLogo`。<br/>4. 升级 `ui-ux-standards.test.ts` 守卫规则。 |
| **M2（Wave 1 并行）** | `shell-auth-engineer` | `apps/agent-web/src/App.tsx`（仅新增 `/workflows` 路由）<br/>`apps/agent-web/src/pages/LoginPage.tsx`<br/>`apps/agent-web/src/pages/LoginCallbackPage.tsx`<br/>`apps/agent-web/src/pages/IdentityChoicePage.tsx`<br/>`apps/agent-web/src/pages/MainLayout.tsx`<br/>`apps/agent-web/src/pages/HomePage.tsx`<br/>`apps/agent-web/src/components/ProtectedRoute.tsx`<br/>`apps/agent-web/src/components/layout/**`（含 `ActivityRail`、`QuickCreatePanel`）<br/>`apps/agent-web/src/components/sidebar/**`<br/>`apps/agent-web/src/components/Sidebar.tsx`<br/>`apps/agent-web/src/components/SidebarResizer.tsx`<br/>`apps/agent-web/src/components/MobileBackButton.tsx`<br/>`apps/agent-web/src/components/tree/**`<br/>`apps/agent-web/src/components/worktree/**`<br/>`apps/agent-web/src/components/WorkspaceSwitcher.tsx`<br/>`apps/agent-web/src/components/TodoListPanel.tsx`<br/>`apps/agent-web/src/components/ThemeToggle.tsx`<br/>`apps/agent-web/src/components/harness/HarnessLoginDialog.tsx`<br/>`apps/agent-web/src/components/PermissionDialog.tsx`<br/>`apps/agent-web/src/components/ElicitationDialog.tsx` | 1. 登录分栏工作室布局 + 回调/身份选择页对齐。<br/>2. 56px 纯图标 `ActivityRail`（配 Tooltip 与 3px 左激活条）。<br/>3. `ContextPanel` + Base UI `WorkspaceSwitcher` + 归档零计数懒加载。<br/>4. 注册 `/workflows` 路由（桌面端聚焦工作流域、移动端作为 Tab 3 列表页），修复 `HomePage`「查看全部」死链与移动端 `/` 不可达 Bug。<br/>5. 落地移动端唯一 4 Tab 底栏（移除重复 `ContextPanelFooter` 入口与 `MOBILE_DOMAINS`）。 |
| **M3（Wave 1 并行）** | `session-chat-engineer` | `apps/agent-web/src/pages/SessionPage.tsx`<br/>`apps/agent-web/src/components/session/**` | 1. `SessionHeader` 48px 单行顶栏 + `EnvCapsulePopover` + 移动端精简菜单。<br/>2. 完整编辑级 `MarkdownContent`（`h1–h6`、`blockquote`、`hr`、`img`、`del`、GFM checkbox、表格滚动）。<br/>3. 双主题自适应 `CodeBlock`（`oneLight`/`oneDark`）与 `DiffView`、`TerminalOutput`、`MermaidBlock`。<br/>4. 修复 `MessageItem` 用户时间戳对比度、全量中文化 `MessageList`、清除 `ToolCallCard`/`SessionView` 裸 Emoji。<br/>5. 琥珀色高辨识 `InteractionCard` + 浮动输入岛 `InputBox` + `PreviewPane` 移动端裁剪提示。 |
| **M4（Wave 1 并行）** | `workflow-engineer` | `apps/agent-web/src/pages/WorkflowInstancePage.tsx`<br/>`apps/agent-web/src/pages/WorkgroupPage.tsx`<br/>`apps/agent-web/src/components/workflow/**`<br/>`apps/agent-web/src/components/workgroup/**` | 1. `WorkflowTopBar` + `WorkflowAlertBanners` + `WorkflowGraphView` 双主题对齐 + `WorkflowNodeCard` 4px 状态竖条。<br/>2. `NodeDetailDrawer`（人类审批与 PR 前置）、`WorkflowInspectorDrawer`、`SessionSidePanel` 对齐新 Token。<br/>3. `WorkgroupPage` 英文页签全中文化（成员概览 / 群消息 / 协作拓扑）。<br/>4. 移动端强制锁定工作流列表视图 + 工作组隐藏拓扑画布。 |
| **M5（Wave 1 并行）** | `settings-infra-engineer` | `apps/agent-web/src/pages/SettingsPage.tsx`<br/>`apps/agent-web/src/pages/ControllerConfigPage.tsx`<br/>`apps/agent-web/src/components/settings/**`<br/>`apps/agent-web/src/components/cloud-host/**`<br/>`apps/agent-web/src/components/common/**`（`FragmentEditor`/`ArgsListEditor`/`CommandTemplate`）<br/>`apps/agent-web/src/components/GatewayDialog.tsx`<br/>`apps/agent-web/src/components/GatewayItem.tsx`<br/>`apps/agent-web/src/components/GatewaySection.tsx` | 1. `SettingsPage` 从 13 分区长滚动重构为 **7 大分类主从视图**（同步 `?category=` 并向后兼容旧 `?section=` 深链映射，保持单次 `SETTINGS_OVERVIEW` 查询不变量）。<br/>2. `ControllerConfigPage` 面包屑与 6 Tab 对齐新设计系统。<br/>3. 移动端设置页极简核心模式（账号/主题/Harness/主机状态直出，重度基础设施配置折叠并附桌面端引导）。 |
| **M6（Wave 1 并行）** | `kb-billing-team-engineer` | `apps/agent-web/src/pages/KnowledgeBasePage.tsx`<br/>`apps/agent-web/src/pages/BillingPage.tsx`<br/>`apps/agent-web/src/pages/WorkspacePage.tsx`<br/>`apps/agent-web/src/pages/TenantMembersPage.tsx`<br/>`apps/agent-web/src/components/knowledge-base/**` | 1. `KnowledgeBasePage` 阅读态对齐编辑级 Markdown；移动端只读模式 + 桌面端编辑提示。<br/>2. `BillingPage` 原生 `<select>` 替换为设计系统 `Select`、`tabular-nums` 全覆盖、图表绑定语义色；移动端精简摘要视图。<br/>3. `WorkspacePage` & `TenantMembersPage` 卡片、表格与弹窗视觉对齐。 |
| **M7（Wave 2 集成）** | `qa-e2e-engineer` | `tests/e2e/src/**`<br/>`apps/agent-web/src/App.tsx`（仅路由微调如需要） | 全量 Vitest 回归 + Playwright E2E 更新 + 亮/暗对比度与移动端 `scrollWidth <= clientWidth + 1` 自动化验证。 |

---

## 3. 性能与工程不变量清单（Non-Negotiable Invariants）

1. **`HOME_OVERVIEW` 聚合不变量**：维持 15s 单查询轮询，禁止侧栏或首页拆分独立高频轮询。
2. **`SETTINGS_OVERVIEW` 聚合不变量**：分类切换纯前端过滤已拉取数据，不新增后端查询；进入 `?controllerId=` 仍保持 `skip: Boolean(controllerId)`。
3. **归档分组不变量**：会话与工作流的「已归档」分组默认折叠、**严禁展示计数**、首次展开按需懒加载。
4. **Apollo v4 轮询防卸载守卫**：严禁 `if (loading) return ...`，必须写成 `loading && !data`。
5. **移动端零横向溢出**：窄屏容器必须落实 `grid-cols-1` + `min-w-0` + `break-words`/`break-all`。

---

## 4. `data-testid` 兼容性契约与测试更新计划

### 4.1 必须保留的语义 `data-testid` 锚点

为最小化 205 个 Vitest 单测与 ~61 个 Playwright E2E 的无谓破坏，所有语义等价容器必须原样保留既有 `data-testid`：
- 外壳与导航：`activity-rail`, `rail-item-*`, `context-panel-header`, `context-panel-domain-*`, `quick-create-panel`, `mobile-bottom-nav`
- 会话与富文本：`session-header`, `session-title`, `session-status-badge`, `session-split-root`, `message-scroll-container`, `message-reading-column`, `input-island`, `input-send`, `input-stop`, `code-block`, `diff-view`, `terminal-output`, `preview-pane`
- 设置与控制器（E2E 对齐补强，2026-11-30）：`settings-category-rail`, `controller-card-*`, `config-tab-*`, `breadcrumb-back-settings`, `todo-unread-badge`, `workspace-switcher`

### 4.2 单元测试（Vitest）与静态守卫更新计划

| 测试套件 | 变更类型 | 具体内容 |
| --- | --- | --- |
| `src/__tests__/ui-ux-standards.test.ts` | **增强** | 保持 ≥12px、语义色、`*-text`、`tabular-nums`、`focus-visible`、`loading && !data` 守卫；新增「禁止业务组件出现原生 Emoji 图标（`📄🗑️💭⚠️`）」静态守卫与 `--code-header`/`--diff-add-bg` Token 存在性断言。 |
| `src/components/session/__tests__/MarkdownContent.test.tsx` / `CodeBlock.test.tsx` / `DiffView.test.tsx` | **新增/更新** | 验证 `h1–h6`/`blockquote`/`hr`/`del`/GFM checkbox 渲染；验证 `CodeBlock` 与 `DiffView` 在 `light`/`dark` 主题下分别切换语法主题。 |
| `src/components/session/__tests__/MessageItem.test.tsx` / `MessageList.test.tsx` | **更新** | 验证用户时间戳使用 `text-muted-foreground`（非 `text-primary-foreground/70`）；验证 `MessageList` 全中文加载/空态文案。 |
| `src/pages/__tests__/MainLayout.test.tsx` / `HomePage.test.tsx` | **更新** | 验证 56px 纯图标 `ActivityRail` + Tooltip；验证 `HomePage`「查看全部」切换工作流域而非跳 `/workflows`；验证移动端 `/` 正确渲染 `HomePage` 且底部仅有 4 Tab 无重复 footer 链接。 |
| `src/pages/__tests__/SettingsPage.test.tsx` | **更新** | 验证 7 大分类切换与 `?category=` 同步，验证 `SETTINGS_OVERVIEW` 仍仅发 1 次请求，验证移动端精简核心模式。 |

### 4.3 E2E 测试（Playwright，`tests/e2e/src/`）更新计划

| E2E 套件 | 预期调整 |
| --- | --- |
| `ui-theme.spec.ts` & `ui-ux-workspace.spec.ts` | 更新 Token 断言为 Atelier Alabaster / Carbon Obsidian 色值；校验 56px 图标轨与单激活条。 |
| `responsive-layout.spec.ts` & `session-mobile.spec.ts` & `sidebar-phase4.spec.ts` | 对齐 4 Tab 移动端底栏、`HomePage` 可达性、工作流移动端锁定列表视图、设置移动端精简模式，以及 `360px`/`390px` 视口 `scrollWidth - clientWidth <= 1` 断言。 |
| `settings-*.spec.ts`（13 个文件） | 适配分类聚焦导航：进入对应设置项前先点击左侧对应分类 Tab（或通过 `?category=` 直达），其余 CRUD 业务逻辑断言不变。 |
| `session-rendering.spec.ts` / `permission.spec.ts` / `elicitation.spec.ts` / `workflow*.spec.ts` / `workgroup.spec.ts` | 保持核心业务断言，更新 `WorkgroupPage` 中文 Tab 文本选择器（`成员概览` / `群消息` / `协作拓扑`）与 `MessageList` 中文空态文本。 |

---

## 5. 分阶段验证门禁（Phase B Exit Criteria）

1. `pnpm --filter agent-web test`（全部 205+ 单测 + 升级版 `ui-ux-standards.test.ts` 全绿）。
2. `pnpm --filter agent-web build` 与 `pnpm --filter agent-web lint` 零错误。
3. 串行运行受影响 Playwright E2E 核心套件（认证、主外壳、亮/暗主题、响应式移动端、会话渲染与审批、工作流、工作组、设置中心、知识库、费用中心）全绿。

---

## 6. 相关文档与历史方案映射

- 替代：`20261127-refactor-agent-web-full-ui-rework.md`、`20261127-refactor-sidebar-and-workflow-detail.md`、`20261126-refactor-ui-ux-workspace-overhaul.md`
- 配套同步更新：`docs/engineering/ui-ux-standards.md`

---

## 7. 领域模型影响核对

已逐项核对 `docs/knowledges/domain/00-领域模型库-索引.md` 全部 12 个限界上下文。本提案仅涉及 `apps/agent-web` 视觉样式、前端组件拆分、设置页分类展示形态与移动端裁剪策略，**零后端改动、零 GraphQL/OpenAPI/AsyncAPI 契约改动、零 Mongoose 聚合字段/状态机/权限变更**，故 `docs/knowledges/domain/` 无需变更。
