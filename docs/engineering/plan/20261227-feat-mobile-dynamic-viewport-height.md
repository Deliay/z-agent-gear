---
description: 移动端页面高度按浏览器动态可用区计算（Issue #924）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：agent-web 与 admin-web 动态视口高度契约（@supports 回退 + visualViewport 高度/offsetTop 同步）、外壳与全屏状态页、基础弹窗/抽屉有效视口帧与内部滚动、手写 fixed inset-0 浮层全量收敛、静态比例 vh 换算与固定像素豁免、安全区/软键盘/根级滚动锁定（限定主外壳作用域）、入口 viewport 元信息、前端规范与 L1 静态守卫、L2 unit/browser 测试矩阵、零后端/契约/数据变更、上线单、代码事实核对与计划期裁决（含上游审核 3 项待确认事项）、验收 checklist
type: Permanent
---

# 移动端页面高度按浏览器动态可用区计算 - 实现方案

**功能名称**：移动端页面高度按浏览器动态可用区计算（Issue #924）
**关联 PRD**：[[../../product/draft/20261227-mobile-dynamic-viewport-height.md]]
**关联技术提案**：[[../proposals/20261227-feat-mobile-dynamic-viewport-height.md]]
**计划版本**：v1.0
**创建日期**：2026-12-27
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261227-mobile-dynamic-viewport-height`
**主 PR**：[Deliay/z-agent-gear#929](https://github.com/Deliay/z-agent-gear/pull/929)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：无影响（仅前端布局、视口高度呈现与浮层定位策略，不涉及领域概念、限界上下文、聚合、实体字段、状态机、领域事件、权限或持久化数据；不更新 `docs/knowledges/domain/**`）

> 本计划是 [[../proposals/20261227-feat-mobile-dynamic-viewport-height.md]]（技术方案 v1.1，评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、内部契约、数据模型以技术方案 §2~§5 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游审核状态**：方案审核通过，问题清单为空；3 项非阻断建议已在 §8.2 D1/D2/D14 逐项裁决（根级滚动锁定限定主外壳作用域、DialogContent 帧包装层 pointer-events 透传与 fixed 头尾兼容、PRD 章节/版本整理不在本节点修改）。**本节点仅新增实现方案与独立 API 集成测试 spec，不修改上游 PRD / 提案 / 领域模型文档。**

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G6 拆解为可执行任务，全部改动限定在前端呈现层与工程规范/测试：

1. **统一动态可用区高度口径（G1）**：`agent-web` 与 `admin-web` 建立单一视口基础层——`:root` 基础回退 `--app-viewport-height: 100vh` + `@supports (height: 100dvh)` 条件升级为 `100dvh`、`--app-viewport-offset-top: 0px`，配套 `h-app-viewport` / `min-h-app-viewport` / `max-h-app-viewport-inset` / 有效视口帧 utility；两应用业务代码、样式与测试夹具中不再存在 `h-screen` 家族与任意静态 `<n>vh`（仅视口基础层单条回退声明受控白名单）。
2. **地址栏/工具栏与旋屏动态适配（G2）**：`MainLayout`、`AdminLayout`、`ProtectedRoute` 全屏加载/错误态、`ActivityRail`、`Sidebar` 接入统一高度契约；移动端主外壳定位到有效视口帧，内容区独立滚动，文档级无多余纵向滚动。
3. **全部浮层高度收敛（G3）**：两应用基础 `DialogContent` / `SheetContent` 统一拥有有效视口帧定位、最大高度上限、内部滚动、安全边距与关闭入口；全部业务弹窗移除外层静态 `max-h-[85vh]/[90vh]/[80vh]/[calc(100vh-2rem)]`；全部手写 `fixed inset-0` 浮层迁移原语或对齐同一有效视口帧契约；命令面板/图片预览/嵌套手写浮层统一收敛。
4. **软键盘与安全区闭环（G4）**：入口 HTML 补齐 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；根级 `ViewportHeightSync` 按 `visualViewport.height` / `offsetTop` / `scale` 同时写入两个 CSS 变量（仅移动端键盘覆盖且 scale≈1 时覆盖，rAF 合并、无 React 重渲染、异常静默降级）；根级滚动锁定仅在主外壳挂载期间生效；底部导航采用最小高度 + 安全区 padding，触控高度 ≥ 44px；浮层/外壳顶部安全区在独立应用/全屏模式下生效。
5. **桌面/平板/管理后台零回归（G5）**：桌面三栏、一级导航轨、二级侧栏、全屏状态页、平板抽屉与既有弹窗视觉/交互不回归；`admin-web` 主布局与全部弹窗/抽屉切换到同一契约；认证/改密/回调页保持现有可滚动 `min-h-dvh` 表现。
6. **规范校验与验证闭环（G6）**：更新 `frontend-rules.md` 与 `ui-ux-standards.md`（含 §4.1 Mermaid 图示 `(100vw × 100vh)` 口径）；两应用新增 L1 静态守卫拦截 `h-screen` 家族与全部静态 `<n>vh`，校验 `@supports` 回退、`DialogContent`/`SheetContent` 契约与 `viewport` 元信息；L2 unit 覆盖同步器逻辑与生命周期，L2 browser 覆盖两应用外壳、浮层、软键盘变量/偏移注入与桌面回归。

### 1.2 在范围

- **`agent-web` 视口基础层与入口**：`index.html`、`src/index.css`、`src/lib/viewport-height.ts`（新增）、`src/components/ViewportHeightSync.tsx`（新增）、`src/hooks/useRootScrollLock.ts`（新增）、`src/App.tsx`。
- **`agent-web` 外壳与页面容器**：`pages/MainLayout.tsx`、`components/ProtectedRoute.tsx`、`components/layout/ActivityRail.tsx`、`components/Sidebar.tsx`；移动端外壳对齐有效视口帧、内容区独立滚动、底部导航安全区最小高度；全屏加载/错误态居中且短线可滚动。
- **`agent-web` 浮层原语**：`components/ui/dialog.tsx`、`components/ui/sheet.tsx`。
- **`agent-web` 手写浮层全量收敛**：`components/GatewayDialog.tsx`、`components/command-palette/GlobalCommandPalette.tsx`、`components/github/IssueSessionDialog.tsx`、`components/session/HandoffSessionDialog.tsx`、`components/session/MessageItem.tsx`、`components/session/ModeSelectDialog.tsx`、`components/session/ModelSelectDialog.tsx`、`components/session/NewSessionDialog.tsx`、`components/settings/WorkingDirectorySection.tsx`、`components/ui/DirectoryPicker.tsx`、`components/workgroup/CreateWorkgroupDialog.tsx`。
- **`agent-web` 业务弹窗与内层比例分区**：`components/session/AgentCapabilityPanel.tsx`、`components/workflow/ConfigureWorkflowDialog.tsx`、`components/workflow/ConfigureRepoWorkflowDialog.tsx`、`components/workflow/ContinueWorkflowDialog.tsx`、`components/workflow/EditInstanceNodeDialog.tsx`、`components/workflow/InstantiateWorkflowDialog.tsx`、`components/workflow/TemplateEditorDialog.tsx`、`components/cloud-host/NewCloudHostDialog.tsx`、`components/settings/NewCloudStorageDialog.tsx`、`components/settings/CloudStorageDetailDialog.tsx`、`components/settings/CustomToolDialog.tsx`、`components/settings/CreatePersonalAccessTokenDialog.tsx`、`components/settings/McpAccessGuideDialog.tsx`、`components/settings/ImAppConnectionDialog.tsx`、`components/bot/BotImChannelBindingDialog.tsx`、`components/bot/BotDistillDialog.tsx`、`components/session/SessionAuthPopover.tsx`、`components/workgroup/WorkgroupEnvironmentSummary.tsx`、`pages/WorkgroupPage.tsx`。
- **`admin-web` 同一契约落地**：`index.html`、`src/index.css`、`src/lib/viewport-height.ts`（新增）、`src/components/ViewportHeightSync.tsx`（新增）、`src/hooks/useRootScrollLock.ts`（新增）、`src/App.tsx`、`src/components/AdminLayout.tsx`、`src/components/ui/dialog.tsx`、`src/components/ui/sheet.tsx`、4 个业务弹窗（`cloud-containers/StartContainerDialog.tsx`、`cloud-containers/WorkloadLogsDialog.tsx`、`cloud-host-specs/SpecFormDialog.tsx`、`cloud-workloads/WorkloadFormDialog.tsx`）。
- **前端测试与测试底座**：既有 unit/browser 测试更新、两应用新增视口守卫与 browser 布局测试、`src/test/browser/layout.ts` 扩展动态视口辅助。
- **文档规范同步**：`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`（§4.1 图示与布局约束条目）；本实现方案与独立 API spec。
- **`tests/api` 回归口径**：零新增后端 API 测试文件；按独立 API spec 执行契约零 diff 守卫与既有相关 `tests/api` 套件回归。

### 1.3 不在范围

- 技术提案 §1.3「不在范围」全部条目：后端服务（`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`）生产代码、GraphQL/OpenAPI/AsyncAPI 契约、`contracts/**`、数据库/缓存/迁移、权限/计费/工作流状态机、环境变量与部署清单变更。
- 页面信息架构、导航结构、视觉样式体系、业务交互逻辑与数据轮询策略重构；`HOME_OVERVIEW` 单一轮询、`WorkspaceContextSyncBridge` 包裹、设置页聚合加载等既有约束只做回归验证不改动。
- 横向 `vw` 高度无关用法（`max-w-[90vw]` 等）、固定像素/rem 上限局部小块（`max-h-32/40/48/64/80/96/225/256` 等日志/代码/标签块）、纯字号行高。
- 应用预览（`AppPreview`）模拟手机/平板/桌面视口的目标应用画布逻辑（仅其测试夹具 `h-screen` 按守卫要求改用动态高度，不改仿真尺寸语义）。
- 认证/登录独立页（`agent-web` `LoginPage` / `IdentityChoicePage` / `LoginCallbackPage`、`admin-web` `LoginPage` / `ChangePasswordPage` / `LoginCallbackPage`）保持现有 `min-h-dvh` 可滚动表现；不纳入根级滚动锁定。
- 原生 App/桌面壳、旧浏览器 polyfill/第三方视口库、新的前端状态库或依赖。
- 上游 PRD/技术提案语义修订（若实现中发现方案问题按工作流规则打回，不私改上游方案）；PRD 非阻断格式整理（§8.2 D14）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 基线与静态守卫 RED<br/>contracts 零 diff + 两应用现有测试基线<br/>新增 L1 视口守卫先红 + 旧断言改目标行为先红]
    P1[Phase 1 视口基础层<br/>index.html viewport 元信息 + index.css 变量/@supports/utility<br/>viewport-height.ts + ViewportHeightSync + useRootScrollLock<br/>T-VH-FND* unit 先红后绿]
    P2[Phase 2 外壳与全屏状态<br/>agent-web MainLayout/ProtectedRoute/ActivityRail/Sidebar<br/>admin-web AdminLayout<br/>根锁定作用域限定主外壳；底部导航安全区]
    P3[Phase 3 基础浮层原语<br/>两应用 DialogContent / SheetContent<br/>有效视口帧 + max-h-app-viewport-inset + 指针透传 + 内部滚动/关闭入口<br/>T-VH-OVL* unit/browser 先红]
    P4[Phase 4 业务弹窗与手写浮层<br/>两应用业务弹窗移除静态 max-h<br/>agent-web 11 处手写 fixed inset-0 迁移/对齐帧契约<br/>内层比例 vh 换算；命令面板/图片预览]
    P5[Phase 5 安全区与规范/QA 收口<br/>安全区 padding/最小触控 44px + 真机/晓屏验收口径<br/>frontend-rules/ui-ux-standards 同步 + §4.1 图示<br/>L2 browser 全量 + 既有回归 + lint/build/graphql:check<br/>独立 API spec 守卫与既有 tests/api 回归]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P5
    P3 --> P4
    P4 --> P5
```

- **Phase 0 先行**：`contracts/**`、`apps/*/src/graphql/generated/*` 与后端五子项目零改动；先执行 `graphql:check`、`build` 与既有受影响的视口类 unit/browser 测试建立基线，并把旧断言（`max-h-[85vh]/[70vh]`、`inset-y-0`、`h-screen` 测试夹具）改为目标行为确认 RED。
- **Phase 1 是两应用所有高度/浮层/偏移契约的唯一事实源**：`@supports` 回退、两个 CSS 变量、有效视口帧 utility、同步器与根锁定 hook 完成后，后续外壳与浮层只消费不重复实现；`ViewportHeightSync` 在应用根挂载一次（`App.tsx`），`useRootScrollLock` 只在 `MainLayout`/`AdminLayout` 调用（不放在 `App.tsx`，避免认证页被锁定）。
- **Phase 2 与 Phase 3 可并行**：外壳消费高度 utility，浮层消费有效视口帧；但 Phase 3 的 `DialogContent` 帧包装层（`pointer-events-none` 帧 + `pointer-events-auto` popup）先于业务弹窗改造，避免点击遮罩失效回归。
- **Phase 4 依赖 Phase 3**：业务弹窗先移除外层静态 `max-h` 覆盖并复用原语；手写浮层优先迁移到 `Dialog`/`Sheet` 原语（`GatewayDialog`、`ModeSelectDialog`、`ModelSelectDialog`、`NewSessionDialog`、`HandoffSessionDialog`、`CreateWorkgroupDialog`、`IssueSessionDialog`、`DirectionPicker` 内新建文件夹模态、`WorkingDirectorySection` 两处确认/选择模态）；命令面板与图片预览因特殊交互保留手写但改为有效视口帧内定位与动态比例；内层比例 `vh` 随文件改动同步换算。
- **Phase 5 收口**：两应用 `test:unit` + `test:browser` + `lint` + `build` + `graphql:check` 全绿；独立 API spec 的契约零 diff/既有套件回归通过；发布顺序见 §7.1（仅发布 `agent-web` 与 `admin-web` 静态产物，无后端/数据库/环境变量发布）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`零改动` = 明确不改并给理由。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/*.graphql`、`contracts/observability.md` 等全部契约 | **零改动** | 本需求无 GraphQL schema/字段/入参/枚举、OpenAPI、内部 HTTP/AsyncAPI、错误码、事件或日志字段变更；`DOM` 布局与 CSS 变量不属契约 | 提案 §3.1 / §3.5 / §4 / §5.2；PRD §3.7、§3.8；独立 API spec §1 |
| `apps/agent-web/src/graphql/generated/*`、`apps/admin-web/src/graphql/generated/*` | **零改动** | 不新增/修改 operation、fragment 或生成物；`graphql:check` 作为一致性守卫 | 提案 §5.2 构建与契约校验 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 不涉及会话/工作流/设置/首页聚合接口与服务；前端仅消费既有响应，不改 resolver/service/model/migration/缓存/轮询；既有后端单测与 `tests/api` 相关套件回归确认零漂移。 | 提案 §3.1 / §3.5 / §6.2；PRD §3.7 |
| `servers/admin-api` | **零改动** | 不涉及管理员登录、云容器规格/工作负载/日志 GraphQL 语义；4 个业务弹窗仅移除前端静态 `max-h` 覆盖；无新字段/集合/迁移。 | 提案 §1.3 / §3.1 / §5.1 TD9 |
| `servers/controller-api` | **零改动** | 不涉及 Socket.IO 命令、会话/ACP/终端协议或控制器能力；无配置/版本变更。 | 提案 §3.1 / §6.2 |
| `servers/cloud-controller` | **零改动** | 不涉及云容器生命周期、K8s Job、日志采集接口；无镜像/部署/环境变量变更。 | 提案 §3.1 / §6.2 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/Docker 代理或任何协议。 | 提案 §3.1 / §6.2 |

> 后端回归：执行五子项目既有单测/构建；`tests/api` 不新增用例，按独立 API spec 执行契约零 diff 守卫与既有 `tests/api` 相关套件（`agent-api` 首页/设置/会话/工作流基础套件、`admin-api` 云容器/工作负载/模型/基础镜像套件）串行回归；不修改 `contracts/**`、`servers/**`、`packages/**` 生产代码。

### 3.3 frontend

#### 3.3.1 agent-web 视口基础层与入口

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/index.html` | 修改 | `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />`；保留 PWA manifest/apple meta/theme-color | 提案 §3.4、TD2、TD8 |
| `apps/agent-web/src/index.css` | 修改 | ① `:root` 新增 `--app-viewport-height: 100vh; --app-viewport-offset-top: 0px;`（**单条基础回退**）；独立 `@supports (height: 100dvh) { :root { --app-viewport-height: 100dvh; } }` 条件升级（禁止同一规则连写两行同名变量）；② Tailwind v4 `@utility`（或等价全局类）：`h-app-viewport`、`min-h-app-viewport`、`max-h-app-viewport-inset`（`calc(var(--app-viewport-height) - 2rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))`，上限扣除上下安全边距+safe area）、有效视口帧类 `app-viewport-frame`（`position: fixed; top: var(--app-viewport-offset-top, 0px); left: 0; right: 0; height: var(--app-viewport-height);`）、`app-overlay-frame`（帧 + 帧内 flex + 上下左右安全区 padding，居中/贴边/底对齐由调用方选择）、安全区辅助 `pb-safe`/`pt-safe`（桌面取 0 无空白）+ 最小触控高度 44px 口径；③ 根级滚动锁定限定类：`html.app-shell-scroll-locked, html.app-shell-scroll-locked body { overflow: hidden; height: 100%; overscroll-behavior: none; }`（仅在主外壳挂载时由 hook 添加）；④ 独立/全屏模式顶部安全区：`@media (display-mode: standalone)` 对主外壳/浮层帧顶边使用 `env(safe-area-inset-top)`；⑤ 不改既有 Atelier OKLCH token 与 `.dark` 值 | 提案 §2.1、§3.2.1、§3.2.2、§3.4、TD1、TD3、TD8；§8.2 D1/D3/D6/D10 |
| `apps/agent-web/src/lib/viewport-height.ts` | **新增** | 单一同步器纯逻辑：类型 `ViewportOverrideInput { visualHeight, offsetTop, scale, layoutHeight, isCoarsePointer/mobile }`；`resolveViewportOverride(input): { height: number; offsetTop: number } \| null`：桌面/无触控、`scale` 明显偏离 1、可视高度与布局高度差 ≤ 阈值（默认 120px 或可注入阈值）返回 `null`；移动端且可视高度显著收缩返回 `{ height: visualHeight, offsetTop }`；提供 `applyViewportOverride`/`clearViewportOverride` 写/删 `documentElement.style` 的 `--app-viewport-height`/`--app-viewport-offset-top`（写入前比较当前值，值未变不写）；异常吞掉静默降级 | 提案 §3.3、TD2、§6.1；§8.2 D4 |
| `apps/agent-web/src/components/ViewportHeightSync.tsx` | **新增** | 根级挂载一次（`App.tsx`）：`useEffect` 绑定 `window` `resize`/`orientationchange` + `window.visualViewport` `resize`/`scroll`（存在时）；rAF 合并多次触发；同一帧批次写 `height` 与 `offsetTop`；仅在覆盖值变化时写 DOM；键盘收起/旋屏/卸载时清除两项内联覆盖并取消 rAF/解绑全部监听；不触发 React 状态更新、不输出 `console.*`、不依赖业务 Store/GraphQL；SSR/无 `visualViewport` 时 no-op | 提案 §2.1、§3.3、§6.1、§6.3；§8.2 D4 |
| `apps/agent-web/src/hooks/useRootScrollLock.ts` | **新增** | `useRootScrollLock(enabled = true)`：`useEffect` 在 `document.documentElement.classList` 增/删 `app-shell-scroll-locked`，卸载清理；仅 `MainLayout`/`AdminLayout` 挂载期间生效，**认证/登录/改密/回调页不挂载** | 提案 §3.3/§3.4；上游审核建议 1；§8.2 D1 |
| `apps/agent-web/src/App.tsx` | 修改 | 在 `BrowserRouter`/`ThemeProvider`/`AuthProvider` 内、`Routes` 旁挂载 `<ViewportHeightSync />`（全应用唯一实例，覆盖认证页与主外壳）；不改路由结构/顺序 | 提案 §2.1 根级同步；§8.2 D4 |

#### 3.3.2 agent-web 外壳、导航与全屏状态页

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/pages/MainLayout.tsx` | 修改 | ① 顶部调用 `useRootScrollLock()`（在加载/错误 early-return 之前，确保外壳所有渲染分支都锁定根滚动）；② `FullPageSpinner`（原 `h-screen`）改 `h-app-viewport min-h-app-viewport overflow-y-auto pt-safe` 并居中；③ 首页数据加载失败错误态（原 `h-screen`）改 `h-app-viewport min-h-app-viewport overflow-y-auto pt-safe`，短屏仍可滚动到重试按钮；④ 桌面 grid 外壳（原 `h-screen`）改 `h-app-viewport min-h-0` + `pt-safe`（`env(top)` 桌面 0），`<main id="main-content">` 增加 `min-h-0` 保持独立滚动；⑤ 移动端单列外壳（原 `h-screen`）改有效视口帧 `app-viewport-frame flex min-w-0 flex-col overflow-x-hidden pt-safe`（键盘覆盖/offsetTop 时随帧对齐，不相对 Layout Viewport 漂移），内容区 `min-h-0 min-w-0 flex-1` 保持，`<main>` `h-full min-h-0 overflow-auto` 独立滚动；⑥ 底部导航：去掉固定 `h-14`，改 `min-h-14 shrink-0 ... pb-[env(safe-area-inset-bottom)]`，4 个导航项保持 `min-h-[44px]` 不被安全区压缩；⑦ 不改 `HOME_OVERVIEW` 单轮询、`WorkspaceContextSyncBridge` 包裹、云容器自动进入会话、SSE/心跳逻辑 | 提案 §2.1、§2.3、§3.2.1、§3.4、TD4、TD8；PRD 功能点 1/2/4；§8.2 D1/D6 |
| `apps/agent-web/src/components/ProtectedRoute.tsx` | 修改 | 登录态校验加载态（原 `h-screen`）改 `min-h-app-viewport h-app-viewport` 居中（保留 `<output aria-label="加载中…">` 与 spinner 语义）；不改鉴权重定向逻辑 | 提案 §1.3、§3.2.1；PRD 功能点 1 |
| `apps/agent-web/src/components/layout/ActivityRail.tsx` | 修改 | 桌面一级导航轨（原 `h-screen`）改 `h-full min-h-0`（父 shell 声明有效视口高度，内部填充层不重复视口单位）；保留宽度/底部固定工具/焦点与 aria | 提案 §2.3 TD4；PRD 功能点 1 |
| `apps/agent-web/src/components/Sidebar.tsx` | 修改 | 桌面侧栏（原 `mobile ? 'h-full' : 'h-screen'`）统一为 `h-full min-h-0`；移动端 `h-full` 语义不变；子面板既有 `min-h-0 overflow-y-auto` 结构保持 | 提案 §2.3 TD4；PRD 功能点 1/2 |
| `apps/agent-web/src/components/session/InputBox.tsx`、`apps/agent-web/src/components/session/SessionView.tsx`、`apps/agent-web/src/pages/BotChatPage.tsx`、`apps/agent-web/src/components/session/preview/MobileReviewView.tsx` | **零改动（回归验证）** | 输入区已消费 `env(safe-area-inset-bottom)`、`SessionView` 已 `flex h-full min-h-0 flex-col` 且消息区 `min-h-0 flex-1` 内部滚动；外壳改为有效视口帧后随键盘收缩，输入区保持在键盘上方；不改数据流/轮询/分栏逻辑；L2 browser 与真机验收覆盖 | 提案 §2.3、§3.4；PRD 功能点 2/4 |

#### 3.3.3 agent-web 基础浮层原语

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/ui/dialog.tsx` | 修改 | ① `DialogOverlay`（`DialogPrimitive.Backdrop`）保持 `fixed inset-0 isolate z-50` 遮罩（仅覆盖 Layout Viewport 变暗，允许滚动锁定下拦截）；② `DialogContent` 结构改为 Portal 内 `DialogOverlay` + **有效视口帧包装层** `<div data-slot="dialog-frame" className="app-overlay-frame z-50 flex items-center justify-center pointer-events-none ...">`（`fixed top: offset / height: viewport / left:0 right:0`、上下安全区 padding、`pointer-events-none` 允许点击透传给 backdrop）；`DialogPrimitive.Popup` 移入帧内：`pointer-events-auto relative grid w-full max-w-[calc(100%-2rem)] max-h-app-viewport-inset overflow-y-auto ... sm:max-w-sm`，**移除** `fixed top-1/2 left-1/2 -translate-*` 与 `max-h-[calc(100dvh-2rem)]`；③ 保持对既有 `className="flex flex-col overflow-hidden"` 调用方（固定头尾 + 内容内滚动）的兼容：调用方 className 合并在 Popup 上，帧不拦截内部滚动槽位；④ `showCloseButton` 关闭按钮改为锚定 Popup 顶部的 sticky 覆盖入口（`data-slot="dialog-close"`，不随弹窗内容滚出；保留 `sr-only` 关闭文案、`Button` 焦点与 aria）；⑤ `DialogFooter` 底部补安全区 `pb-[max(1rem,env(safe-area-inset-bottom))]`（桌面 safe=0 不产生额外空白）；⑥ 保持 `DialogHeader/Title/Description/Footer/Close/Trigger/Portal` 导出 API、`data-slot` 与 Base UI Esc/焦点圈定语义不变 | 提案 §3.2.2、TD5、TD8；上游审核建议 2；§8.2 D2/D3/D6 |
| `apps/agent-web/src/components/ui/sheet.tsx` | 修改 | ① `SheetOverlay` 保持 `fixed inset-0` 遮罩；② `SheetContent` 改为 Portal 内遮罩 + 有效视口帧 `<div data-slot="sheet-frame" className="app-viewport-frame z-50 flex pointer-events-none ...">`，Popup 为帧内右侧贴边 `pointer-events-auto relative flex h-full w-full flex-col gap-4 overflow-y-auto border-l border-border bg-popover p-4 pb-safe sm:max-w-md`（移除 `fixed inset-y-0 right-0` 与相对 Layout Viewport 的 `h-full` 定位；帧高 = `--app-viewport-height`、top = offsetTop）；③ 保留既有 `sm:max-w-md` 默认与业务 `sm:max-w-lg/xl/2xl` 覆盖、右侧滑入动画、Esc/遮罩关闭、`SheetHeader/Footer/Title/Description/Close/Trigger` API；④ 关闭按钮 sticky 锚定顶部不随内容滚出；⑤ 抽屉内容区/底部页脚由调用方既有 `min-h-0 flex-1 overflow-y-auto` 槽位（如 `NodeDetailDrawer`）与 `SheetFooter` 安全区 padding 承担，软键盘覆盖时整体位于有效视口帧内 | 提案 §3.2.2、TD5、TD8；§8.2 D3/D6 |

#### 3.3.4 agent-web 手写浮层全量收敛

> 统一原则：优先迁移到 §3.3.3 的 `Dialog`/`Sheet` 原语（获得帧定位、最大高度、内部滚动、关闭/ESC/焦点与无障碍语义）；因特殊交互保留手写实现时，内容层必须放进同一 `app-overlay-frame` 有效视口帧（`fixed inset-0` 遮罩保留用于背景变暗），内容层 `pointer-events-auto`、最大高度按 `max-h-app-viewport-inset`/动态比例收敛，超长仅内容层内部滚动；**禁止**继续出现 `max-h-[90vh]/[80vh]/[70vh]`、无上限内容层或 `fixed top-1/2`/`fixed inset-y-0`。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/session/NewSessionDialog.tsx` | 修改 | 手写 `fixed inset-0` 弹窗迁移 `Dialog`/`DialogContent`（或保留手写则 `app-overlay-frame` 居中 + `max-h-app-viewport-inset overflow-y-auto`）；移除 `max-h-[90vh]`；保留 `role/aria-modal/aria-label`、表单字段、提交/取消、`data-testid` 与既有单测交互；移动端底部操作可达 | 提案 §3.2.2；PRD 功能点 3；§8.2 D10 |
| `apps/agent-web/src/components/session/HandoffSessionDialog.tsx` | 修改 | 同上迁移 `Dialog`/对齐帧；移除 `max-h-[90vh]`；保留 `data-testid="handoff-dialog"`、目标选择/策略/表单错误/toast 与提交锁定 | 提案 §3.2.2；PRD 功能点 3 |
| `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 修改 | 迁移 `Dialog`/对齐帧；移除 `max-h-[90vh]`；保留 `data-testid="create-workgroup-dialog"`、名称/目标计数/Worktree 模式/隔离模式/服务端错误展示与提交逻辑 | 提案 §3.2.2；PRD 功能点 3 |
| `apps/agent-web/src/components/github/IssueSessionDialog.tsx` | 修改 | 两处手写 `fixed inset-0` 分支（含上下文失败分支与正常表单分支）统一对齐帧/迁移原语；移除 `max-h-[90vh]`；保留 `dialogRef` 聚焦、`aria-labelledby`、`data-testid`、失败提示「进入会话」分支与提交逻辑 | 提案 §3.2.2；PRD 功能点 3 |
| `apps/agent-web/src/components/GatewayDialog.tsx` | 修改 | 手写 `fixed inset-0` 迁移 `Dialog`/对齐帧；移除无动态上限问题；保留 `data-testid="gateway-dialog"`、名称/端口校验、mutation `refetchQueries` 与 `onCreated`/`onClose` | 提案 §3.2.2；PRD 功能点 3 |
| `apps/agent-web/src/components/session/ModeSelectDialog.tsx` | 修改 | 手写 `fixed inset-0` 对齐帧（或迁移 `Dialog`）；内容层 `max-h-app-viewport-inset overflow-y-auto`，列表超长内部滚动；保留 `role=dialog`、遮罩点击/Escape/取消/确认、loading 禁用与选项语义 | 提案 §3.2.2；PRD 功能点 3 |
| `apps/agent-web/src/components/session/ModelSelectDialog.tsx` | 修改 | 手写 `fixed inset-0` 对齐帧；`max-h-app-viewport-inset overflow-y-auto`；内层列表 `max-h-72` 固定像素保留；保留 `data-testid` 分组、Select/Escape/取消、loading | 提案 §3.2.2 / §3.2.3；PRD 功能点 3 |
| `apps/agent-web/src/components/ui/DirectoryPicker.tsx` | 修改 | 内层「新建文件夹」手写 `fixed inset-0` 对齐帧/迁移 `Dialog`；外层列表 `max-h-64` 固定像素保留；保留 `onSelect/onClose`、查询 `GET_HOME_DIRECTORY`/`BROWSE_FOLDER`、新建 `CREATE_FOLDER` 语义；作为被 `AddWorkingDirectoryDialog` 复用时在父 Dialog 内层级/点击不回归 | 提案 §3.2.2 / §3.2.3；PRD 功能点 3 |
| `apps/agent-web/src/components/settings/WorkingDirectorySection.tsx` | 修改 | 两处手写 `fixed inset-0`（删除工作目录确认、选择 Worktree 目录容器）对齐有效视口帧/迁移原语；外层容器 `max-h-app-viewport-inset overflow-y-auto`，嵌套 `DirectoryPicker` 不发生双层溢出；保留删除确认计数/取消/确认、`showWorktreeDirPicker` 选择回填与其余设置页逻辑不变 | 提案 §3.2.2；PRD 功能点 3 |
| `apps/agent-web/src/components/command-palette/GlobalCommandPalette.tsx` | 修改 | 手写全屏浮层保留特殊交互但改为有效视口帧：外层 `fixed inset-0` 遮罩或帧容器，内容层放入帧内顶部对齐（`pt` 使用 `calc(var(--app-viewport-height) * 0.08)` 或帧内 padding，替换 `pt-[8vh]`）；`max-h-[80vh]` → `max-h-[calc(var(--app-viewport-height)*0.8)]` 或 `max-h-app-viewport-inset`；保留 `data-testid="command-palette"`、键盘导航/Ctrl+K 屏蔽/清空/搜索/关闭逻辑与滚动内部列表 | 提案 §3.2.2 / §3.2.3；PRD 功能点 3 |
| `apps/agent-web/src/components/session/MessageItem.tsx` | 修改 | 图片放大预览手写 `fixed inset-0` 对齐有效视口帧（居中、`pointer-events-auto` 内容层，遮罩点击关闭保留）；`img` `max-h-[90vh]` → `max-h-[calc(var(--app-viewport-height)*0.9)]`；`max-w-[90vw]` 横向 vw 保持；保留 `data-testid="message-image-zoom"` 与点击关闭 | 提案 §3.2.2 / §3.2.3；PRD 功能点 3 |

#### 3.3.5 agent-web 业务弹窗与内层比例分区

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/workflow/TemplateEditorDialog.tsx`、`ContinueWorkflowDialog.tsx`、`EditInstanceNodeDialog.tsx`、`ConfigureRepoWorkflowDialog.tsx` | 修改 | 移除 `max-h-[85vh]` 静态覆盖，保留 `flex flex-col overflow-hidden sm:max-w-2xl` 让原语提供动态最大高度；既有 `DialogHeader` + `min-h-0 flex-1 overflow-y-auto` 内容槽 + `DialogFooter`（固定头尾 + 内容滚动）兼容原语帧；不改变表单/校验/提交/错误聚焦（`errorSlotRef`）逻辑 | 提案 §3.2.2 / TD5；§8.2 D3 |
| `apps/agent-web/src/components/workflow/ConfigureWorkflowDialog.tsx`、`InstantiateWorkflowDialog.tsx`、`components/session/AgentCapabilityPanel.tsx` | 修改 | 移除 `max-h-[85vh]`/`max-h-[80vh]` 覆盖；长内容由原语默认 `max-h-app-viewport-inset overflow-y-auto` 承担；保留业务宽度 `sm:max-w-2xl`、表单与 loading/错误逻辑 | 提案 §3.2.2 / TD5 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx`、`components/settings/NewCloudStorageDialog.tsx`、`components/settings/CloudStorageDetailDialog.tsx` | 修改 | 移除 `max-h-[calc(100vh-2rem)]` 静态覆盖（禁止 `vh`），由原语 `max-h-app-viewport-inset overflow-y-auto` 统一提供；保留宽度 `sm:max-w-md/lg`、分区/表单/查找/提交逻辑 | 提案 §3.2.2 / TD5/TD6 |
| `apps/agent-web/src/components/settings/CustomToolDialog.tsx` | 修改 | 移除 `max-h-[90vh]` 覆盖，由原语统一动态最大高度与内部滚动；保留编辑器/表单/提交逻辑 | 提案 §3.2.2 / TD5/TD6 |
| `apps/agent-web/src/components/settings/CreatePersonalAccessTokenDialog.tsx`、`McpAccessGuideDialog.tsx`、`ImAppConnectionDialog.tsx`、`components/bot/BotImChannelBindingDialog.tsx` | 修改 | 内层分区 `max-h-[65vh]` 换算为 `max-h-[calc(var(--app-viewport-height)*0.65)]`（保留 `min-w-0 overflow-y-auto overflow-x-hidden` 与固定内容结构）；外层弹窗外层高度交由原语 | 提案 §3.2.3 / TD6 |
| `apps/agent-web/src/components/bot/BotDistillDialog.tsx` | 修改 | 内层 diff 预览 `max-h-[50vh] min-h-32` 换算为 `max-h-[calc(var(--app-viewport-height)*0.5)] min-h-32`（固定下限保留）；`max-h-40` 摘要固定像素保留；外层弹窗由原语约束 | 提案 §3.2.3 / TD6 |
| `apps/agent-web/src/components/session/SessionAuthPopover.tsx` | 修改 | 浮层内滚动区 `max-h-[70vh]` 换算为 `max-h-[calc(var(--app-viewport-height)*0.7)]`；Popover 定位与 `data-side` 翻转逻辑不改；保留防溢出 `max-w-[calc(100vw-2rem)]` | 提案 §3.2.3 / TD6 |
| `apps/agent-web/src/components/workgroup/WorkgroupEnvironmentSummary.tsx` | 修改 | 环境详情滚动区 `max-h-[min(45vh,320px)]` 换算为 `max-h-[min(calc(var(--app-viewport-height)*0.45),320px)]`；目标内容 `max-h-56` 固定像素保留 | 提案 §3.2.3 / TD6 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | 移动端上下分栏最小高度 `min-h-[50vh]` 换算为 `min-h-[calc(var(--app-viewport-height)*0.5)]`，保留 `lg:min-h-0` 断点语义；桌面布局/数据逻辑不变 | 提案 §3.2.3 / TD6 |

#### 3.3.6 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/index.html` | 修改 | `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />`；保留 `config.js` 与标题 | 提案 §3.4、TD8、TD9 |
| `apps/admin-web/src/index.css` | 修改 | 与 `agent-web` 同口径独立实现（禁止跨项目 import）：`:root` 基础 `--app-viewport-height: 100vh` + `--app-viewport-offset-top: 0px`、独立 `@supports (height: 100dvh)` 升级、`h-app-viewport` / `min-h-app-viewport` / `max-h-app-viewport-inset` / `app-viewport-frame` / `app-overlay-frame` / 安全区辅助 / `html.app-shell-scroll-locked` 规则 / standalone 顶部 safe area；不改既有 admin token | 提案 §3.2.1、§3.2.2、§3.4、TD1、TD3、TD8、TD9 |
| `apps/admin-web/src/lib/viewport-height.ts` | **新增** | 与 `agent-web` 同逻辑独立副本（纯判定/覆盖写入/清除/阈可选）；无新增依赖 | 提案 §3.3、TD2、§7 独立打包；§8.2 D12 |
| `apps/admin-web/src/components/ViewportHeightSync.tsx` | **新增** | 与 `agent-web` 同生命周期独立组件：唯一根级监听/ rAF 合并/同时写 height+offsetTop/卸载清除/异常静默；不触发重渲染、无 `console.*` | 提案 §3.3、§6.1 |
| `apps/admin-web/src/hooks/useRootScrollLock.ts` | **新增** | 主外壳滚动锁定 class 增删；仅 `AdminLayout` 挂载时生效，登录/改密/回调页保持可滚动 | 提案 §3.4；上游审核建议 1；§8.2 D1 |
| `apps/admin-web/src/App.tsx` | 修改 | 挂载 `<ViewportHeightSync />` 唯一实例；不改路由/主题/认证逻辑 | 提案 §2.1 |
| `apps/admin-web/src/components/AdminLayout.tsx` | 修改 | 顶部 `useRootScrollLock()`；根容器 `h-screen` → `h-app-viewport min-h-0`，移动端顶部栏 `pt-safe`/shrink-0；`<nav>`/主内容区 `min-h-0 overflow-auto`，移动端导航 `SheetContent side="left"` 自动获得 §3.3.3 帧契约（不改传参）；保留四分组 11 入口、Skip Link、logout、主题切换与移动抽屉状态 | 提案 §1.3、§3.2.1、§3.4、TD9；PRD 功能点 5 |
| `apps/admin-web/src/components/ui/dialog.tsx` | 修改 | 同 `agent-web` 原语：`DialogOverlay` 保持 `fixed inset-0` 遮罩；帧包装层 `app-overlay-frame pointer-events-none` + 帧内 `DialogPrimitive.Popup` `pointer-events-auto relative grid w-full max-w-[calc(100%-2rem)] max-h-app-viewport-inset overflow-y-auto ... sm:max-w-sm`（**补齐当前缺失的 `max-h` 与 `overflow-y-auto`**，移除 `fixed top-1/2 -translate-*`）；关闭按钮 sticky 不随内容滚出；`DialogFooter` 底部安全区；保留既有导出 API/`sm:max-w-*` 默认宽度/Base UI 关闭焦点语义；兼容 `className="sm:max-w-2xl"` 等业务覆盖 | 提案 §3.2.2、TD5、TD9；上游审核建议 2；§8.2 D2/D3 |
| `apps/admin-web/src/components/ui/sheet.tsx` | 修改 | 帧包装层 + 帧内 Popup：按 `side="right"` 贴右 / `side="left"` 贴左（`ml-auto`/`mr-auto`），`pointer-events-auto relative flex h-full w-full flex-col ... pb-safe`；移除 `fixed inset-y-0 ... h-full` 与 `left-0/right-0` 的 Layout Viewport 定位；保留 `data-side`、`sm:max-w-[560px]`、左右滑入动画、Esc/遮罩关闭与 `SheetFooter` 安全区 | 提案 §3.2.2、TD5、TD9；§8.2 D3 |
| `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx`、`WorkloadLogsDialog.tsx`、`components/cloud-host-specs/SpecFormDialog.tsx`、`components/cloud-workloads/WorkloadFormDialog.tsx` | 修改 | 移除 `max-h-[85vh]`（保留 `min-w-0 sm:max-w-*`；长内容由原语统一最大高度与内部滚动）；保留 `ScrollArea max-h-48/40`、日志 `pre max-h-40/32/48` 等固定像素局部块、表单/日志查询/提交逻辑与 `DialogHeader/Footer` | 提案 §3.2.2 / §3.2.3、TD6、TD9；PRD 功能点 5 |
| `apps/admin-web/src/pages/LoginPage.tsx`、`ChangePasswordPage.tsx`、`LoginCallbackPage.tsx` | **零改动（回归验证）** | 已使用 `min-h-dvh` 居中且不在根级滚动锁定范围；保持现有表现，不改为固定帧，不阻碍短屏/软键盘滚动 | 提案 §1.3；PRD 功能点 5；上游审核建议 1 |

#### 3.3.7 前端规范同步

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `docs/engineering/frontend-rules.md` | 修改 | 在「布局与溢出」补充动态可用区高度约束：全屏容器/浮层必须消费 `--app-viewport-height` 与有效视口帧；禁止业务代码 `h-screen` 家族与任意静态 `<n>vh`（唯一回退在视口基础层）；内层比例用 `calc(var(--app-viewport-height) * ratio)` 并保留固定像素上限；浮层内部滚动与 `min-h-0`；固定像素小块与横向 `vw` 豁免；安全区与最小触控 44px；布尔/链接指向守卫测试 | 提案 §1.3、§5.2、§8 L1 |
| `docs/engineering/ui-ux-standards.md` | 修改 | ① §4.1 Mermaid 外壳标题 `(100vw × 100vh)` 更新为动态可用区口径（如 `(100vw × 动态可用区高度 --app-viewport-height)`），并同步图示相关说明；② 在响应式/组件规范补充浮层有效视口帧、动态最大高度、底部安全区、软键盘场景与触控高度 ≥44px 约束；领域模型无影响说明保持 | 提案 §1.3、§5.2；上游审核通过依据及 §5.2 文档规范同步 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无非前端服务、镜像、端口、Secrets、K8s 资源或 Aspire AppHost 变更；`agent-web`/`admin-web` 沿用现有 Vite 构建与静态产物发布流程 | 提案 §1.3 / §5.2 / §6.2；PRD §3.7 |
| 环境变量 / 测试开关 | **零改动** | 两应用不新增 `VITE_*`；无新增/修改/删除 Secret 或运行时配置；测试仅复用既有 `pnpm` 脚本与 `tests/api` 环境变量；不新增第三方依赖/polyfill | 提案 §5.2、§6.2、§6.3 |
| 构建产物与缓存 | 按既有流程 | `pnpm --dir apps/agent-web run build`、`pnpm --dir apps/admin-web run build` 生成新静态产物；沿用既有静态资源缓存/版本刷新策略（回滚见 §7.2）；不新增 Service Worker 逻辑（PWA manifest 不改） | 提案 §5.2；§7 上线单 |
| 可观测性 | **零改动** | 不新增服务端日志字段/指标/trace、前端遥测或 `console.*`；同步器异常静默降级；沿用 `contracts/observability.md` 既有口径 | 提案 §3.5、§6.2、§6.3 |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：静态/契约/布局/交互/溢出下沉 L2，后端零改动下沉回归与独立 API spec 守卫，L4 不新增。以下为需新增/修改的测试文件与测试底座（完整用例矩阵见 §5）。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/test/browser/layout.ts`、`apps/admin-web/src/test/browser/layout.ts` | 修改 | 新增 `setAppViewportOverride({ heightPx, offsetTopPx })`/`clearAppViewportOverride()`（在 `document.documentElement.style` 写/删两个 CSS 变量模拟软键盘覆盖与 offsetTop，afterEach 清理）；新增 `expectElementWithinAppViewport(element, opts?)`（按 `--app-viewport-height` + `--app-viewport-offset-top` 计算帧上下边界断言元素完整落入）；新增 `expectNoDocumentVerticalScroll()`（`documentElement.scrollHeight - clientHeight <= 1`）；保留既有 `VIEWPORTS`/`setViewport`/`expectNoHorizontalOverflow`/`expectElementWithinViewport` | 提案 §8 L2；`frontend-testing-architecture.md` §4.1/§4.2 |
| `apps/agent-web/src/__tests__/viewport-standards.test.ts` | **新增** | L1 静态守卫（见 §5 T-VH-L1*）：全局扫描 `src/**/*.{ts,tsx,css}`（含测试夹具与内联 style，排除 d.ts/生成物）拦截 `h-screen`/`min-h-screen`/`max-h-screen`/`w-screen`?（仅高度家族，不拦截横向）与任意静态 `<n>vh`（正则覆盖 `100vh`/`90vh`/`85vh`/`80vh`/`70vh`/`65vh`/`50vh`/`45vh` 等，含 Tailwind 任意值/内联 style/手写 CSS/`calc(...vh)`）；白名单仅 `src/index.css` 中 `@supports` 前的单条 `--app-viewport-height: 100vh`（规则级校验，多写/扩散即失败）；校验 `@supports (height: 100dvh)` 升级、`:root` 变量与 offsetTop 默认 `0px`、`viewport-fit=cover` + `interactive-widget=resizes-content`、`DialogContent`/`SheetContent` 含帧/动态 max-h/无 `fixed inset-y-0`/`fixed top-1/2`；校验 `index.css` 存在 `html.app-shell-scroll-locked` 且不含对 `html`/`body` 的无条件 `overflow:hidden` | 提案 §3.2.1、§3.4、§8 L1、TD1/TD7/TD8；§8.2 D1/D2/D3 |
| `apps/admin-web/src/__tests__/viewport-standards.test.ts` | **新增** | 与 `agent-web` 对等的 L1 守卫（独立扫描 `apps/admin-web/src` 与 `src/index.css`、`index.html`；校验 `DialogContent` 补齐 `max-h-app-viewport-inset`+`overflow-y-auto`、`SheetContent` 帧定位 + `data-side` 左右贴边、4 个业务弹窗不再含 `max-h-[85vh]`/静态 `vh`、`AdminLayout` 不使用 `h-screen`、根锁定限定 class） | 提案 §8 L1、TD7、TD9 |
| `apps/agent-web/src/lib/__tests__/viewport-height.test.ts` | **新增** | L2 unit 纯逻辑（T-VH-FND1~5）：桌面/无触控/无 `visualViewport` 返回 null；双指缩放 `scale` 偏离 1 返回 null；移动端可视高度收缩 > 阈值返回 `{height, offsetTop}`；阈值内（工具栏变化由 `dvh` 跟随）不覆盖；`resolveViewportOverride` 对负/NaN/0 值防御；`apply/clear` 只在变化时写 DOM 且删除两项内联属性 | 提案 §3.3、§8 L2；§8.2 D4 |
| `apps/agent-web/src/components/__tests__/ViewportHeightSync.test.tsx` | **新增** | L2 unit 生命周期（T-VH-FND6~10）：仅注册一组 listener（window resize/orientationchange + visualViewport resize/scroll，若存在）；rAF 合并连续 resize/scroll 只为最新 height/offsetTop 写一次；`scroll` 更新 offsetTop 与 `resize` 更新 height 同批；键盘收起/旋屏/卸载清除内联覆盖并解绑；异常不阻断渲染、不调用 `console`；组件不驱动父级重渲染；无 `visualViewport` 不绑定相关监听；根挂载仅一处（或断言 `App` 挂载单例由以下 browser/unit 覆盖） | 提案 §3.3、§6.1、§8 L2 |
| `apps/agent-web/src/hooks/__tests__/useRootScrollLock.test.tsx` | **新增** | L2 unit（T-VH-FND11~12）：挂载添加 `app-shell-scroll-locked`、卸载移除；`enabled=false` 不添加；不影响 localStorage/其他 class；`MainLayout`/`AdminLayout` 使用时认证页不挂载（由 `ProtectedRoute`/页面回归测试补证） | 上游审核建议 1；§8.2 D1 |
| `apps/agent-web/src/components/ui/__tests__/sheet.test.tsx` | 修改 | 更新旧断言 `inset-y-0`：断言 `data-slot="sheet-content"` 位于 `sheet-frame` 内、具备 `h-full`/右侧贴边（`ml-auto` 或等价）、帧消费有效视口类；保留 T-UI4-SH1~3 行为；新增帧/指针类断言 | 提案 §3.2.2；§5 T-VH-OVL1 |
| `apps/admin-web/src/components/ui/__tests__/sheet.test.tsx` | 修改 | 更新旧 `inset-y-0` 断言为帧内定位；保留 `data-side="right"`/`sm:max-w-[560px]` 语义；新增 `side="left"` 帧内左右对齐与遮罩/焦点回归 | 提案 §3.2.2；§5 T-VH-OVL2 |
| `apps/agent-web/src/pages/__tests__/MainLayout.test.tsx` | 修改 | 补充/调整断言（T-VH-SHELL1~4）：加载/错误/移动/桌面分支外壳类使用 `h-app-viewport` 或 `app-viewport-frame` 且无 `h-screen`；移动底部导航 `min-h-14` + `pb-[env(safe-area-inset-bottom)]`、导航项 `min-h-[44px]`；挂载后 `html` 有 `app-shell-scroll-locked`、卸载移除；原有 P1 死锁/查询/轮播/导航/最近访问/SSE 断言全部保留 | 提案 §3.2.1、§3.4、§8 L2；§8.2 D1/D6 |
| `apps/agent-web/src/components/layout/__tests__/ActivityRail.test.tsx`、`components/__tests__/Sidebar.test.tsx` | 修改 | 补充/调整断言桌面导航轨与侧栏使用 `h-full min-h-0`（不重复视口单位）且移动侧栏 `h-full` 不变；原有行为断言保留 | 提案 §2.3 TD4 |
| `apps/admin-web/src/components/__tests__/AdminLayout.test.tsx` | 修改 | 补充 `h-app-viewport`/无 `h-screen`、根锁定 class 挂载/卸载、主内容 `min-h-0 overflow-auto` 与移动 `SheetContent` 挂载回归；原有四分组/11 入口/logout/Skip Link 断言保留 | 提案 §3.2.1、§3.4、TD9 |
| `apps/agent-web/src/components/session/__tests__/SessionAuthPopover.test.tsx` | 修改 | `max-h-[70vh]` 断言改为 `max-h-[calc(var(--app-viewport-height)*0.7)]`（或等价动态契约）；保留防溢出/翻转/交互断言 | 提案 §3.2.3；T-VH-FRAC1 |
| `apps/agent-web/src/components/workflow/__tests__/ConfigureRepoWorkflowDialog.test.tsx`、`TemplateEditorDialog.test.tsx`、`ContinueWorkflowDialog.test.tsx`、`EditInstanceNodeDialog.test.tsx`、`components/__tests__/ConfigureWorkflowDialog.test.tsx`、`components/workflow/__tests__/WorkflowDetailRefactor.test.tsx`（如涉及原语） | 修改 | 将 `content.className` 断言 `max-h-[85vh]` 改为：不再含静态 `max-h-[85vh]`；原语/Popup 具备 `max-h-app-viewport-inset` 与帧内定位；保留 flex 头尾+内容滚动槽位断言 | 提案 §3.2.2、§5.2 测试夹具一致性；T-VH-BIZ1 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupUxFallback.browser.test.tsx` | 修改 | 测试夹具 `min-h-[50vh]` 改为 `min-h-[calc(var(--app-viewport-height)*0.5)]`；新增断言分栏高度随注入的 `--app-viewport-height` 变化（桌面/移动断点） | 提案 §3.2.3、§8 L1/L2；T-VH-FRAC2 |
| `apps/agent-web/src/components/github/__tests__/IssueSessionDialog.browser.test.tsx`、`components/session/preview/__tests__/AppPreview.browser.test.tsx` | 修改 | 测试夹具 `min-h-screen`/`h-screen` 改为 `min-h-app-viewport`/`h-app-viewport`（不改变用例语义）；Issue 弹窗新增移动有效视口帧内断言，AppPreview 继续验证目标画布 `390px/768px` 不变 | 提案 §1.3 预览边界、§8 L1；T-VH-PREVIEW |
| `apps/agent-web/src/pages/__tests__/MainLayout.browser.test.tsx` | **新增** | L2 browser 外壳：390×844 移动端外壳高度 = 注入 `--app-viewport-height`（覆盖 844/640/540/420 与 offsetTop 0/72）、底部导航与 Touch 目标 ≥44px 且落在帧内、页面内容内部滚动且文档无纵向滚动、无横向溢出；桌面 1280×800 三栏/导航轨/侧栏高度与视口一致且零回归；平板 768×1024 抽屉/布局零回归；外部注入键盘覆盖（height=520, offsetTop=80）时外壳顶部/底部对齐帧 | 提案 §8 L2、TD4/TD8；T-VH-SHELL-B1~5 |
| `apps/agent-web/src/components/ui/__tests__/dialog.browser.test.tsx`、`sheet.browser.test.tsx` | **新增** | L2 browser 原语：真实 Chromium 下基础居中弹窗/右侧抽屉在 390×844、320×568 与注入键盘覆盖帧（height=480, offsetTop=60）内完整落于帧、超长内容仅弹窗/抽屉内部滚动、底部按钮与关闭按钮可滚动到达/点击（sticky 关闭按钮不滚出）、遮罩点击关闭有效（帧 `pointer-events-none` + popup `pointer-events-auto`）、`flex flex-col overflow-hidden` 调用方头尾固定且内容槽滚动、无横向溢出、安全区 padding 桌面为 0 无额外空白 | 提案 §3.2.2、§8 L2；上游审核建议 2；T-VH-OVL-B1~6 |
| `apps/admin-web/src/components/ui/__tests__/dialog.browser.test.tsx`、`sheet.browser.test.tsx` | **新增** | 对等验证 admin 原语帧定位、动态最大高度/内部滚动、左右抽屉贴边、320px 无溢出、遮罩点击关闭、业务 `sm:max-w-*` 宽度保持；`AdminLayout.browser.test.tsx`（新增，见下） | 提案 §3.2.2、TD9；T-VH-ADMIN-B1~4 |
| `apps/agent-web/src/components/__tests__/overlay-viewport.browser.test.tsx`（或按组件扩展现有 `.browser.test.tsx`） | **新增/修改** | L2 browser 手写浮层覆盖：在 390×844 与注入键盘覆盖帧下逐个渲染 `NewSessionDialog`、`HandoffSessionDialog`、`CreateWorkgroupDialog`、`IssueSessionDialog`、`GatewayDialog`、`ModeSelectDialog`、`ModelSelectDialog`、`DirectoryPicker` 新建文件夹、`WorkingDirectorySection` 两处模态、`GlobalCommandPalette`、`MessageItem` 图片预览，断言整体落入有效视口帧、底部操作按钮可达可点、超长内容仅内部滚动、无横向溢出、ESC/遮罩/取消/确认交互不回归（复用既有 `.browser.test.tsx` 的 mock 数据，不新增真实后端依赖） | 提案 §3.2.2/§3.2.3、§8 L2；T-VH-MANUAL-B1~11 |
| `apps/agent-web/src/components/__tests__/overlay-business-viewport.browser.test.tsx`（或扩展既有 `NewSessionDialog/HandoffSessionDialog/InstantiateWorkflowDialog/NewCloudHostDialog/McpAccessGuideDialog/BotDistillDialog` browser 测试） | **新增/修改** | L2 browser 业务弹窗与内层比例：在移动/矮屏（320×568、390×844）打开 `AgentCapabilityPanel`、`ConfigureWorkflowDialog`、`TemplateEditorDialog/Continue/Edit/ConfigureRepo`、`InstantiateWorkflowDialog`、`NewCloudHostDialog`、`NewCloudStorageDialog/CloudStorageDetailDialog`、`CustomToolDialog`、`CreatePersonalAccessTokenDialog/McpAccessGuideDialog/ImAppConnectionDialog/BotImChannelBindingDialog`、`BotDistillDialog`、`WorkgroupPage`/`WorkgroupEnvironmentSummary`；断言外层不超帧、内层比例随注入视口高度等比变化（65vh→0.65*vh、45vh→min(0.45*vh,320px)、50vh→0.5*vh、70vh→0.7*vh）、固定像素块（`max-h-40`/`max-h-64`/`max-h-32`）不随视口变、内容内部滚动、无横向溢出 | 提案 §3.2.2/§3.2.3、TD5/TD6；T-VH-BIZ-B1~6 |
| `apps/admin-web/src/components/cloud-workloads/__tests__/WorkloadFormDialog.browser.test.tsx` 及 `apps/admin-web/src/components/__tests__/admin-overlay-viewport.browser.test.tsx`（新增） | 修改/新增 | 4 个 admin 业务弹窗（启动容器/工作负载日志/规格表单/工作负载表单）在 320×568/390×844 与注入键盘帧下不超帧、长内容仅内部滚动、底部保存/创建按钮可滚动到达可点击、无横向溢出；日志/滚动区固定像素 `max-h-*` 保留；`StartContainerDialog` 等现有测试回归；新增 `AdminLayout.browser.test.tsx` 验证桌面两栏/移动顶部栏+抽屉+主内容滚动/根锁定/无横向溢出 | 提案 §3.2.2、TD9、§8 L2；T-VH-ADMIN-B5~7 |
| 全量回归 | 修改/验证 | 两应用既有 `ui-ux-standards.test.ts`（无微字号/硬编码色/嵌套卡片）、所有 `sheet.test.tsx`、`LoginPage.browser.test.tsx`、`AppPreview.browser.test.tsx`、`WorkgroupUxFallback.browser.test.tsx`、`Workflow*Dialog`、`MainLayout.test.tsx`、`AdminLayout.test.tsx`、`ProtectedRoute.test.tsx` 等全量通过；不新增 L4 E2E | `frontend-testing-architecture.md` §6/§7；T-VH-REG |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 视口基础层 | `viewport-height.test.ts` 先写 `resolveViewportOverride` 桌面/双指缩放/移动收缩/阈值/offsetTop 与 `apply/clear` 变更比较；`ViewportHeightSync.test.tsx` 先写监听注册/解绑/rAF 合并/恢复默认 | 新增 `lib/viewport-height.ts`、`ViewportHeightSync.tsx`；在 `App.tsx` 挂单例；写 `index.css` 变量与 `@supports`；再接 `index.html` meta | 提取纯函数与 DOM 写入边界，同步器无 React state；用 fake `visualViewport`/rAF 时间函数避免墙钟等待 |
| S2 根锁定与外壳 | `useRootScrollLock.test.tsx` 与 `MainLayout.test.tsx`/`AdminLayout.test.tsx` 先写 class 挂载/卸载、外壳 `h-app-viewport`/`app-viewport-frame`、底栏 `min-h-14` + safe-area、无 `h-screen` | 实现 hook 与 MainLayout/AdminLayout/ProtectedRoute/ActivityRail/Sidebar 类名调整；CSS 根锁定限定 class | 不改 `HOME_OVERVIEW`/SSE/导航逻辑；认证页不挂 hook 的回归断言，禁止 `html/body` 无条件 `overflow:hidden` |
| S3 浮层原语 | `dialog.browser.test.tsx`/`sheet.browser.test.tsx` 先写帧内定位/最大高度/滚动/关闭按钮 sticky/遮罩点击/0 安全区桌面无空白；`sheet.test.tsx` 先改旧断言 RED | 改造两应用 `DialogContent`/`SheetContent` 结构（overlay + frame + popup；frame pointer-events-none/popup auto；sticky close；safe footer） | 先不迁移业务弹窗；确保 `flex flex-col overflow-hidden` 调用方兼容与 Base UI Esc/焦点不回归；重构共享 class 串为 `cn` 常量便于守卫 |
| S4 业务弹窗 | 4 个 workflow dialog 单测 + admin 4 业务弹窗断言先改为「无静态 max-h / 原语动态上限」；`SessionAuthPopover.test.tsx` 先改动态比例断言；`WorkgroupUxFallback.browser.test.tsx` 先改 `min-h-[calc(...*0.5)]` | 逐文件移除静态 `max-h`、换算内层 `vh`；保留固定像素块与业务交互；admin 4 弹窗去 `85vh` | 共用原语不复制外层高度；固定像素上限块不误改；旧断言同步更新不留白名单 |
| S5 手写浮层 | `overlay-viewport.browser.test.tsx` 先写 11 处手写浮层在注入键盘帧/移动/矮屏下不超帧、底部按钮可点、无横向溢出；既有 `GatewayDialog/NewSession/Handoff/CreateWorkgroup/IssueSession/DirectoryPicker/WorkingDirectorySection/GlobalCommandPalette/MessageItem` 测试先补帧断言 RED | 逐项迁移 `Dialog`/`Sheet` 原语或实现 `app-overlay-frame` + `max-h-app-viewport-inset`/动态比例；内层滚动与关闭/ESC/焦点补齐；`GlobalCommandPalette` `pt`/max-h 动态化；图片预览 90% 帧高 | 优先删手写重复逻辑重构到原语；保留特殊交互（命令面板键盘导航/图片点击关闭/WorkingDirectory 回填）；`DirectoryPicker` 被父 Dialog 复用时双层滚动不冲突 |
| S6 安全区与规范守卫 | `viewport-standards.test.ts`（两应用）先写全局扫描 RED；browser 测试先写底栏 44px 触控、顶部/底部安全区与注入帧；`WorkflowPage` 移动分栏先写比例动态断言 | 改底部导航最小高度 + padding、`pb-safe`/`pt-safe`、standalone 顶部 safe；更新 `frontend-rules.md` / `ui-ux-standards.md` §4.1 与约束；守卫仅放行 `src/index.css` 单条 `100vh` 回退 | 守卫扫描含测试夹具与内联 style；不允许旧断言豁免；桌面 safe=0 无额外空白；全量回归 + lint/build |
| S7 QA/API 回归 | 独立 API spec 的契约零 diff 守卫与既有 `tests/api` 回归（无新增 RED 预期，基线应 GREEN）；非阻断真机验收清单 | 运行两应用全量测试/守卫/构建；若 guard 或 browser RED 先补实现不放宽断言 | 不新增全栈 E2E；真机/iOS `offsetTop` 人工验收按 §5/§9 记录 |

### 4.2 DDD 与领域模型同步落点

- **领域模型无影响**：本需求仅调整前端视口高度/安全区/浮层定位呈现策略，不新增/修改领域概念、术语、上下文边界、聚合、实体字段、状态机、领域事件、权限规则或持久化模型；不更新 `docs/knowledges/domain/**`（索引、上下文地图、各上下文概览与聚合实体均保持现状）。
- **Domain Model Sync 记录**：PRD、技术提案、本实现方案与独立 API spec 均声明无影响并给出理由；实现期若发现代码事实与领域模型不一致（如某页面视口/浮层契约被领域文档记录），以代码为准回写并在 PR 说明，不自行扩展本需求业务语义。
- **DDD 模块边界落点**：视口基础层是有效高度/偏移的唯一写方（深模块：`ViewportHeightSync` + 纯函数 + CSS 变量）；外壳/浮层/手写浮层/比例分区只消费契约不反向依赖业务页；两应用独立打包不跨项目 import，各自拥有同口径的独立基础层与 L1 守卫；不触碰 GraphQL/后端领域服务。

## 5. 测试矩阵

| 层级 | 范围与测试文件/用例 | 断言要点 | 命令与准入 |
|---|---|---|---|
| **L1 静态契约/守卫** | 两应用 `graphql:check`；`apps/agent-web/src/__tests__/viewport-standards.test.ts`、`apps/admin-web/src/__tests__/viewport-standards.test.ts`（T-VH-L1-1~8） | GraphQL 生成物/契约零 diff；全局无 `h-screen`/`min-h-screen`/`max-h-screen` 与任意静态 `<n>vh`（含测试夹具/内联/calc）；唯一白名单 `src/index.css` 单条 `--app-viewport-height: 100vh` 在 `@supports` 前；`@supports (height: 100dvh)` 升级；`--app-viewport-offset-top: 0px`；`viewport-fit=cover`+`interactive-widget=resizes-content`；`DialogContent`/`SheetContent` 邻帧/动态 max-h/无旧固定定位；根锁定限定 class 且无全局 html/body 无条件锁；admin 4 弹窗无 `85vh` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build`；admin 同理；L1 守卫纳入 `test:unit` |
| **L2 单元（jsdom）** | `apps/agent-web/src/lib/__tests__/viewport-height.test.ts`（T-VH-FND1~5）、`components/__tests__/ViewportHeightSync.test.tsx`（T-VH-FND6~10）、`hooks/__tests__/useRootScrollLock.test.tsx`（T-VH-FND11~12）；admin 对等单测（T-VH-ADMIN-F1~7）；两应用 `sheet.test.tsx` 更新；`MainLayout.test.tsx`/`AdminLayout.test.tsx`/`ActivityRail.test.tsx`/`Sidebar.test.tsx`/`SessionAuthPopover.test.tsx`/workflow dialog 单测/`ConfigureWorkflowDialog`/`WorkflowDetailRefactor` 等 | 覆盖桌面不覆盖、双指缩放不覆盖、移动收缩覆盖 height+offsetTop、scroll/resize 更新 offsetTop、恢复/旋屏/卸载清除、单监听注册/解绑、rAF 合并单帧写入、值未变不写 DOM、异常静默不 console/不阻断、组件不触发重渲染；根锁定 class 生命周期；原语/业务弹窗/比例换算断言与旧行为回归 | `pnpm --dir apps/agent-web run test:unit`；`pnpm --dir apps/admin-web run test:unit`；`pnpm --dir apps/agent-web run lint`、admin 同理 |
| **L2 真实浏览器（Vitest Browser Mode/Chromium）** | `apps/agent-web/src/pages/__tests__/MainLayout.browser.test.tsx`（T-VH-SHELL-B1~5）；`components/ui/__tests__/dialog.browser.test.tsx`/`sheet.browser.test.tsx`（T-VH-OVL-B）；`components/__tests__/overlay-viewport.browser.test.tsx`（T-VH-MANUAL-B1~11）；`overlay-business-viewport.browser.test.tsx`（T-VH-BIZ-B1~6）；`WorkgroupUxFallback.browser.test.tsx`、`IssueSessionDialog.browser.test.tsx`、`AppPreview.browser.test.tsx`、既有自动化/会话/cloud-host/Mcp/Bot/Workflow browser 测试回归；`apps/admin-web` 的 `dialog.browser.test.tsx`/`sheet.browser.test.tsx`/`AdminLayout.browser.test.tsx`/`WorkloadFormDialog.browser.test.tsx`/`admin-overlay-viewport.browser.test.tsx`（T-VH-ADMIN-B1~7） | 390×844 / 320×568 / 桌面 1280×800 / 平板 768×1024：外壳/侧栏/底栏/输入区高度等于当前帧、底栏触控 ≥44px、无横向溢出、文档无多余纵向滚动；注入 `--app-viewport-height`（844/640/540/420/480）与 `--app-viewport-offset-top`（0/72/60）模拟工具栏/键盘覆盖与 iOS offsetTop：固定弹窗/抽屉/手写浮层/命令面板/图片预览完整落于帧、内部滚动、底部/关闭按钮可点击、遮罩点击关闭有效；比例分区随注入高度等比变化、固定像素块不变；桌面/平板/认证页/AppPreview 目标画布零回归 | `pnpm --dir apps/agent-web run test:browser`；`pnpm --dir apps/admin-web run test:browser`；与 `test:unit` 一并 `pnpm run test` 全量；不使用 `waitForTimeout`，用 `expect`/`expect.poll`/RAF 双帧等待 |
| **L3 后端 API 集成** | **不适用（无新增用例/无后端改动）**；独立 spec 守卫：`contracts/**`、后端五子项目源码零 diff；按 `20261227-feat-mobile-dynamic-viewport-height-api-spec.md` 运行既有相关 `tests/api` 套件串行回归 | GraphQL/OpenAPI/AsyncAPI/错误码/事件零变更；既有后端单测/`tests/api` 相关套件全绿；若失败先核对环境/夹具，不为迎合测试改后端生产代码 | 五子项目 `test`/`build`；Aspire 启动后串行执行相关 `tests/api`；**禁止与 `tests/e2e` 并行同一套服务**；不新增 `tests/api` 文件 |
| **L4 全栈 E2E** | **不新增**（纯布局/前端呈现问题已由 L2 覆盖；遵从 `frontend-testing-architecture.md` §6 准入红线） | 既有 E2E 如引用 shell/弹窗选择器需回归通过，不新增/不扩大 `@smoke` 集合 | 按既有 E2E 脚本在单独服务环境串行回归（可选）；新增用例数 0 |
| **真机/人工验收** | iOS Safari（重点、含软键盘覆盖 + `offsetTop`）+ Android Chrome；刘海屏/手势条；地址栏展开/收起、横竖屏旋转；两应用 11 个手写浮层 + 基础弹窗/抽屉/业务弹窗 | §9 验收 checklist 全项：外壳与底栏/输入区始终可见、键盘弹出输入区在键盘上方且可发送/停止、offsetTop 时外壳/居中弹窗/侧边抽屉/底部弹层对齐帧、底部安全区不压 44px 触控、认证页可滚动、桌面/平板零回归 | 发布前人工验收记录附 PR；不依赖线上埋点或新增遥测 |

> 测试纪律：既有断言旧 `max-h-[85vh]`/`max-h-[70vh]`/`inset-y-0`/`min-h-screen`/`h-screen` 必须同步更新为目标契约，**禁止为旧断言留白名单或跳过**；browser 测试的 mock 数据对齐 L1 生成类型；动画期间宽度断言用布局尺寸（`clientWidth`）而非受 transform 影响的 `boundingBox`；viewport 覆盖注入在 `afterEach` 清理避免跨用例污染。

## 6. 数据模型与迁移执行顺序

### 6.1 数据/契约/运行态映射

| 对象 | 本次改动 | 说明 |
|---|---|---|
| MongoDB 集合/字段/索引/迁移脚本 | **无** | 无新增/修改集合、字段、枚举、索引、迁移编号或数据回填；`servers/**` 零改动。 |
| GraphQL/OpenAPI/AsyncAPI/内部接口/错误码/事件 | **无** | 见 §3.1/§3.2；`contracts/**` 与前端生成物零 diff；`graphql:check` 仅守卫。 |
| Redis/Apollo 规范化缓存/轮询/SSE | **无** | 不改缓存键/失效/轮询节奏、不新增请求；前端仅改 DOM/CSS 与视口监听；`HOME_OVERVIEW` 15s 单轮询等既有约束不变。 |
| `--app-viewport-height`、`--app-viewport-offset-top` | 根级 CSS 自定义属性（运行时内存态） | 页面会话期；样式表默认 `@supports` 升级；键盘覆盖时同步器写内联 px，收起/旋屏/卸载移除；不写 `localStorage`/`sessionStorage`/Cookie，不跨设备同步，不持久化。 |
| `app-shell-scroll-locked` | `documentElement` class（运行时内存态） | 仅 `MainLayout`/`AdminLayout` 挂载期间添加、卸载移除；认证/改密/回调页不受影响；不持久化。 |
| 浮层展开/滚动等组件本地状态 | **无新增持久化** | 手写浮层迁移原语不新增持久化；既有状态（如 `showNewFolder`/`deleteConfirm`/`showWorktreeDirPicker`、命令面板 query/view、`zoomImage`）语义不变。 |
| 底部/顶部安全区取值 | 浏览器只读 `env(safe-area-inset-*)` | 系统运行时提供；应用不持久化、不上报；桌面为 0 不产生额外空白。 |
| 领域模型文档 | **无改动** | 无影响；不更新 `docs/knowledges/domain/**`（索引/上下文地图/聚合实体均不变）。 |

### 6.2 迁移与执行顺序

```mermaid
flowchart LR
    A["1. Phase 0~1 基础层<br/>index.html/meta + index.css 变量/@supports/utility<br/>viewport-height.ts + ViewportHeightSync + useRootScrollLock"] --> B["2. Phase 2~3 外壳与浮层原语<br/>MainLayout/AdminLayout/ActivityRail/Sidebar/ProtectedRoute<br/>两应用 DialogContent/SheetContent"]
    B --> C["3. Phase 4 业务弹窗/手写浮层/比例分区<br/>移除静态 max-h + 11 处手写浮层对齐/迁移 + 内层 vh 换算"]
    C --> D["4. Phase 5 规范守卫与全量验证<br/>frontend-rules/ui-ux-standards + L1/L2 全绿 + lint/build/graphql:check"]
    D --> E["5. 发布准备（无数据库迁移/无后端发布）<br/>contracts/servers/packages/deploy/aspire 零 diff<br/>独立 API spec 守卫 + 既有 tests/api 回归"]
    E --> F["6. 发布 agent-web 与 admin-web 静态产物<br/>刷新前端缓存/版本，按 §7.1 逐项冒烟"]
    F --> G["7. 回滚（如需要）<br/>切回上一版两应用静态产物，无数据/迁移/配置回退"]
```

1. **无 migration 新增/执行**：无数据库/缓存/索引/数据回填；不执行任何迁移脚本或 `syncIndexes`。
2. **无契约发布顺序**：`contracts/**` 零 diff，无 codegen 变更；先合入前端实现与守卫测试，再按既有静态产物流程发布两应用。
3. **配置顺序**：仅入口 HTML meta 与 CSS 随应用构建发布；不改服务端/部署配置或环境变量；发布前确认旧浏览器回退链（`:root 100vh` + `@supports 100dvh`）在构建后 CSS 中保留。
4. **缓存刷新与回滚**：沿用既有静态资源版本/缓存失效策略；若发布后出现布局/浮层/点击异常，切回上一版静态产物即可，运行态 CSS 变量与 class 随页面刷新重置，无服务端残留。

## 7. 上线单

### 7.1 发布步骤（仅前端静态产物；无后端/数据发布）

1. **发布前准备**：
   - 确认 diff 范围仅含 `apps/agent-web/**`、`apps/admin-web/**`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md` 与 `docs/engineering/plan/20261227-feat-mobile-dynamic-viewport-height*.md`；确认 `contracts/**`、`servers/**`、`packages/**`、`deploy/**`、`aspire/**`、`apps/*/src/graphql/generated/**` 零 diff。
   - CI/本地硬门禁：`apps/agent-web` 与 `apps/admin-web` 的 `graphql:check`、`lint`、`build`（`tsc -b && vite build`）、`test:unit`、`test:browser` 全绿；后端五子项目单测/构建回归；按独立 API spec 跑既有相关 `tests/api` 串行回归；L4 不新增。
   - 人工核对：`index.html` 两应用 viewport meta 含 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；`index.css` 保留 `@supports (height: 100dvh)` 条件升级单条 `100vh` 回退；守卫扫描无静态 `vh`/`h-screen` 与旧断言残留。
2. **发布 `agent-web` 与 `admin-web` 静态产物**：
   - 按既有前端构建发布流程分别部署两应用新产物（如共用 monorepo 前端镜像，则按既有镜像构建流程更新；不重启/重建后端服务、控制器、cloud-controller、worker/archiver，不涉及数据库/缓存/迁移）。
   - 上线冒烟矩阵（桌面 Chrome + iOS Safari/Android Chrome 真机或 DevTools 设备模拟 + 真机至少 iOS Safari 与 Android Chrome 各一次）：
     - **移动端外壳**：概览/待办/会话列表/会话详情/工作流列表/工作流详情/设置/Bots 列表/Bot 会话在地址栏与底部工具栏展开、收起两种状态及旋屏后外壳高度贴合可见区，底部导航/输入区/底部操作按钮完整可见；文档级无纵向多余滚动；桌面三栏/导航轨/侧栏/加载态/错误态布局零回归；平板 768px 抽屉正常。
     - **底部导航/安全区/输入**：4 项导航触控高度 ≥44px、底部安全区留白不压缩触控；带手势条设备上输入区/底栏/浮层页脚避让安全区；独立应用模式顶部不被状态栏覆盖；桌面 safe=0 无额外空白。
     - **软键盘**：会话详情点击输入 → 键盘弹出输入区在键盘上方可输入/发送/停止；收起后恢复铺满；iOS 覆盖模式产生 `offsetTop` 时外壳、居中弹窗、侧边抽屉与底部弹层对齐有效视口帧；键盘弹出/收起无跳变/横向溢出。
     - **浮层**：设置页云容器/云存储/云存储详情/Harness 登录/新建会话/会话交接/创建工作组/Issue 会话/模式/模型选择/网关/目录选择/工作目录两处模态/全局命令面板/图片放大预览/安全审批等通用弹窗与抽屉在可用区内展示，超长仅浮层内部滚动，底部操作按钮与关闭按钮可点；遮罩点击/ESC/关闭与原有交互正常；工作流节点详情/人类节点审批抽屉底部操作区可达；admin 启动容器/工作负载日志/规格表单/工作负载表单/侧边导航抽屉完整可用；桌面弹窗宽度与既有呈现无回归。
     - **认证/预览**：`agent-web` 登录/身份选择/回调与 `admin-web` 登录/改密/回调页在短屏/软键盘下仍可滚动且布局不变；应用预览模拟手机/平板/桌面画布行为不变。
     - **回归**：既有单测/浏览器测试/无微字号/硬编码色/横向溢出守卫通过；无新增 `console.*` 输出；无新网络请求或轮询间隔变化。
3. **观察与归档**：发布后 24h 关注 §7.3；更新 PR 与验收记录；无需后端变更单/迁移执行单。

### 7.2 回滚方案

| 场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| 发布后外壳高度/底栏/输入区/键盘布局异常，或浮层定位/滚动/点击遮罩失效，或某业务弹窗底部按钮不可达 | 立即切回上一版 `agent-web`/`admin-web` 静态产物（或前端镜像/静态资源版本回退），刷新用户浏览器缓存/强制刷新验证；无需后端、数据库、缓存或配置操作 | 无契约/数据/环境变量/迁移变更，回滚即时；浏览器仅保留运行时 CSS 变量与根 class，刷新即重置；已提交的业务 mutation 结果由既有后端持久化/状态机保留，不依赖前端回滚 |
| 仅 `agent-web` 或仅 `admin-web` 异常 | 按应用独立回滚对应静态产物（两应用独立打包发布），另一应用可保留新版 | 两应用无共享运行时依赖、无跨项目 import；独立回滚不互相影响 |
| 旧浏览器（无 `dvh`/`visualViewport`/`env` 支持）出现布局差异 | 先确认 `@supports` 回退与同步器静默降级；若异常影响核心页面，先切回上一版静态产物并记录浏览器版本，修复后再发 | 无数据风险；旧浏览器不应出现脚本错误/空白；回滚不影响已登录会话/数据 |
| L1 静态守卫或 L2 browser 红灯 | 不发布；在分支修复实现/更新断言与夹具，禁止放宽守卫白名单或跳过失败用例；若发现方案本身问题按工作流规则打回上游评审 | 发布前门禁问题不进入生产；不修改后端生产代码或契约来掩盖前端问题 |

### 7.3 监控告警

- **无新增后端日志字段/指标/告警规则，无前端遥测/埋点**；沿用既有观测（`contracts/observability.md`、前端 `src/lib/logger.ts` 静默口径）与发布后人工冒烟：
  - **后端/接口指标零变化**：GraphQL 请求量、错误率、延迟与发布前基线一致；不新增请求/轮询/缓存键；`agent-api` 首页/会话/设置/工作流查询与 `admin-api` 云容器/工作负载查询无异常波动（因前端改动不触发新调用）。
  - **前端错误反馈**：不新增 `console.*`；若同步器内部出现异常应静默降级而非抛出白屏（开发态如需诊断仅用既有 logger 出口并脱敏，生产静默）；上线后无新增前端白屏/崩溃/Sentry 类错误（如有）。
  - **体验指标（人工/验收）**：移动端主页面文档级纵向滚动为 0；底部导航/输入区/关键按钮可见率 100%；浮层内部滚动为唯一滚动；软键盘弹出输入区可见；两应用桌面/平板回归无异常；旧浏览器无脚本错误。
  - **告警阈值**：本需求不新增告警；沿用既有 5xx/GraphQL 错误率/接口延迟/云容器与工作流既有告警；若发布窗口内后端错误率异常先确认是否与前端发布相关（预期零相关），必要时按 §7.2 回滚前端产物。

### 7.4 环境变量清单

| 变量 | 所属 | 改动 | 说明 |
|---|---|---|---|
| 无新增/修改/删除环境变量 | `agent-web` / `admin-web` / 全部后端与控制器 / 部署 | — | 不新增 `VITE_*`、服务端 env、Secret、端口、频道或测试开关；`tests/api` 回归与既有环境变量一致（`API_URL`/`ADMIN_API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL` 等按既有套件需要复用）；无新依赖包/manifest/Aspire 参数变更 |
| `viewport-fit=cover` / `interactive-widget=resizes-content` | `agent-web`/`admin-web` 入口 HTML `<meta name=viewport>` | 新增（非环境变量） | 随前端静态产物发布，影响浏览器视口安全区与软键盘缩放策略；不需要运维配置；旧浏览器忽略不支持的关键字 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `apps/agent-web/src/pages/MainLayout.tsx`：`FullPageSpinner` 第 47 行 `h-screen`、首页加载失败态第 247 行 `h-screen`、桌面三栏外壳第 289 行 `grid h-screen`、移动端单列外壳第 395 行 `flex h-screen min-w-0 flex-col overflow-x-hidden`；第 401 行底部导航 `h-14 ... pb-[env(safe-area-inset-bottom)]`（固定高度 + 安全区 padding 会压缩内容/触控高度）；移动 `<main>` 为 `h-full min-w-0 overflow-auto`，桌面 `<main>` 为 `min-w-0 overflow-auto`（缺 `min-h-0`）；`HOME_OVERVIEW` 单一 `pollInterval: 15000`，加载/错误分支包裹 `WorkspaceContextSyncBridge`。 | 按 §3.3.2 全部切换动态高度/有效视口帧、底部导航 `min-h-14` + safe padding、主内容 `min-h-0`；保留查询/同步桥/SSE/心跳/自动进入会话逻辑；根锁定 hook 先于 early-return 调用。 |
| F2 | `apps/agent-web/src/components/ProtectedRoute.tsx:9` 登录态加载 `h-screen`；`components/layout/ActivityRail.tsx:125` 一级导航轨 `h-screen w-14`；`components/Sidebar.tsx:358` `mobile ? 'h-full' : 'h-screen'`。 | 按 §3.3.2 改 `h-app-viewport` / 内部 `h-full min-h-0`；父外壳声明有效视口高度，子区不重复视口单位。 |
| F3 | `apps/admin-web/src/components/AdminLayout.tsx:138` 根 `flex h-screen flex-col md:grid md:grid-cols-[260px_1fr]`；主内容 `<main>` `min-w-0 flex-1 overflow-auto` 无 `min-h-0`；移动导航使用 `Sheet side="left"` 且 `SheetContent` 当前 `fixed inset-y-0 ... h-full`；`apps/admin-web/src/pages/LoginPage.tsx`/`ChangePasswordPage.tsx`/`LoginCallbackPage.tsx` 使用 `min-h-dvh` 居中。 | 按 §3.3.6 根改 `h-app-viewport min-h-0` + 根锁定 hook + 主内容 `min-h-0`；认证三页保持 `min-h-dvh` 零改动，避免全局锁滚动伤及表单可滚动。 |
| F4 | `apps/agent-web/src/components/ui/dialog.tsx:56`：`fixed top-1/2 left-1/2 ... max-h-[calc(100dvh-2rem)] overflow-y-auto -translate-x-1/2 -translate-y-1/2`；`components/ui/sheet.tsx:53`：`fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col gap-4 overflow-y-auto`；`apps/admin-web/src/components/ui/dialog.tsx:56`：`fixed top-1/2 left-1/2 ...` 无 `max-h`/`overflow-y-auto`；`apps/admin-web/src/components/ui/sheet.tsx:61`：`fixed inset-y-0 z-50 flex h-full ...`（有 `side: 'right' | 'left'` 参数与 `left-0/right-0` 分支）。 | 按 §3.3.3/§3.3.6 改造为遮罩 + 有效视口帧（`app-overlay-frame`/`app-viewport-frame`，pointer-events 透传）+ 帧内 Popup（`pointer-events-auto`、`max-h-app-viewport-inset`、`overflow-y-auto`/帧高、sticky close、safe footer）；admin 补齐缺失 max-h/scroll；更新旧 `inset-y-0` 断言。 |
| F5 | 手写 `fixed inset-0` 浮层/内容层共 11 个文件：`GatewayDialog.tsx`、`command-palette/GlobalCommandPalette.tsx`（`pt-[8vh]`、`max-h-[80vh]`）、`github/IssueSessionDialog.tsx`（两处分支、`max-h-[90vh]`）、`session/HandoffSessionDialog.tsx`（`max-h-[90vh]`）、`session/MessageItem.tsx`（图片预览 `max-h-[90vh]`/`max-w-[90vw]`）、`session/ModeSelectDialog.tsx`（无动态上限）、`session/ModelSelectDialog.tsx`（无动态上限 + `max-h-72` 内层）、`session/NewSessionDialog.tsx`（`max-h-[90vh]`）、`settings/WorkingDirectorySection.tsx`（两处模态无上限 + 嵌套 `DirectoryPicker`）、`ui/DirectoryPicker.tsx`（新建文件夹模态 + `max-h-64` 列表）、`workgroup/CreateWorkgroupDialog.tsx`（`max-h-[90vh]`）。 | 按 §3.3.4 逐项迁移 `Dialog`/帧对齐并移除静态上限；优先迁移原语，保留交互/测试 id；`GlobalCommandPalette`/图片预览按动态比例；`DirectoryPicker` 列表/`ModelSelect` 列表 `max-h-64/72` 固定像素保留；`WorkingDirectorySection` 外层容器需限高避免与内层列表滚动冲突。 |
| F6 | 静态 `<n>vh` 扫描结果：`apps/agent-web/src` 与 `apps/admin-web/src` 共 36 处 / 35 文件，其中 6 个测试文件（5 个 unit 断言旧 `max-h-[85vh]/[70vh]` + 1 个 browser 夹具 `min-h-[50vh]`）；生产文件覆盖 4 个 admin 业务弹窗（`max-h-[85vh]`）、agent workflow 6 弹窗、cloud/settings/bot 等 10 业务弹窗（`85vh`/`90vh`/`80vh`/`calc(100vh-2rem)`/`65vh`/`50vh`）、`SessionAuthPopover` 70vh、`WorkgroupEnvironmentSummary` `min(45vh,320px)`、`WorkgroupPage` `min-h-[50vh]`、3 处手写浮层内层比例（命令面板/图片/Issue 等）。 | 按 §3.3.4/§3.3.5/§3.3.6 全量收敛：外层静态上限移除交由原语；内层比例换算 `calc(var(--app-viewport-height)*ratio)` 并保留固定像素下限/上限；固定像素局部小块（`max-h-32/40/48/64/72/80/96/225/256/28` 等）豁免不改；旧断言同步更新。 |
| F7 | 静态 `h-screen` 家族扫描结果：生产 8 处（`MainLayout` 4、`ProtectedRoute` 1、`ActivityRail` 1、`Sidebar` 1、`AdminLayout` 1） + 测试夹具 2 处（`IssueSessionDialog.browser.test.tsx:81 min-h-screen`、`AppPreview.browser.test.tsx:63 h-screen`）；`agent-web/src/components/ui/__tests__/sheet.test.tsx:49` 断言 `inset-y-0`；`apps/admin-web/src/components/ui/__tests__/sheet.test.tsx` 断言 `right-0`/`sm:max-w-[560px]`。 | 生产全部改动态契约，测试夹具改 `h-app-viewport`/`min-h-app-viewport`；sheet 单测更新为帧内定位断言；`AppPreview` 仅改夹具不改 `390px/768px` 目标画布语义。 |
| F8 | 入口 HTML：`apps/agent-web/index.html` 与 `apps/admin-web/index.html` 当前 `meta viewport` 均为 `width=device-width, initial-scale=1.0`（无 `viewport-fit=cover`、无 `interactive-widget`）；`agent-web` 有 PWA manifest/apple meta；`admin-web` 有 `/config.js`。 | 按 §3.3.1/§3.3.6 补 `viewport-fit=cover, interactive-widget=resizes-content`；不删既有 PWA/config 配置。 |
| F9 | 全局 CSS：`apps/agent-web/src/index.css`、`apps/admin-web/src/index.css` 当前无 `--app-viewport-height` / `--app-viewport-offset-top` / `@supports` / 动态高度 utility；均有 `@layer base` 的 `html/body` 基础样式与 `@theme inline` OKLCH token；`body { margin: 0; -webkit-tap-highlight-color: transparent }`。 | 按 §3.3.1/§3.3.6 新增变量/utility/帧/安全区/根锁定限定 class，不改既有颜色 token；禁止无条件下对 html/body 加 `overflow:hidden`。 |
| F10 | 浮层内层比例与安全区现状：`InputBox.tsx:358` 已用 `pb-[max(0.75rem,env(safe-area-inset-bottom))]`；`MobileReviewView.tsx:243` 底部栏已用安全区；`MainLayout.tsx:401` 底部导航有 `pb-[env(safe-area-inset-bottom)]` 但固定 `h-14`；`NeedsYouPage.tsx:246` 已用 `pb-[max(1.5rem,env(safe-area-inset-bottom))]`；`Popover` 使用 `window.innerHeight` 与 px 定位（`popover.tsx`），仅 `SessionAuthPopover` 内层 70vh 属于本次比例换算。 | 保留既有安全区消费；修正底部导航为最小高度 + padding；输入区/会话视图/移动评审等已具备 `min-h-0`/安全区，作为回归验证零改动；Popover 定位逻辑不在本次重构范围，仅换算其内层 70vh。 |
| F11 | 测试底座：两应用 `src/test/browser/layout.ts` 现仅提供 `VIEWPORTS`（含 `MOBILE` 390×844、`MOBILE_NARROW` 320×568、`TABLET` 768×1024、`DESKTOP`）/`setViewport`/`expectNoHorizontalOverflow`/`expectElementWithinViewport`；`src/test/browser/setup.ts` 加载真实 `index.css` 与 Tailwind v4；`vite.config.ts` 拆分 `unit`（jsdom）与 `browser`（Chromium）projects。 | 按 §3.5 扩展 `setAppViewportOverride`/`clearAppViewportOverride`/`expectElementWithinAppViewport`/`expectNoDocumentVerticalScroll`；browser 测试在真实 CSS 下注入两个 CSS 变量模拟软键盘/offsetTop，不依赖真机或 Playwright 全栈。 |
| F12 | 既有测试断言：`apps/agent-web/src/components/workflow/__tests__/ConfigureRepoWorkflowDialog.test.tsx:183`、`TemplateEditorDialog.test.tsx:28`、`ContinueWorkflowDialog.test.tsx:362`、`EditInstanceNodeDialog.test.tsx:175` 断言 `content.className` 含 `max-h-[85vh]`；`SessionAuthPopover.test.tsx:230` 断言 `max-h-[70vh]`；`WorkgroupUxFallback.browser.test.tsx:206` 夹具 `min-h-[50vh]`；`IssueSessionDialog.browser.test.tsx:81`/`AppPreview.browser.test.tsx:63` 静态屏高夹具；`MainLayout.test.tsx` 覆盖底部导航/外壳/SSE/查询/最近访问等大量行为；`AdminLayout.test.tsx` 覆盖四分组/11 入口/logout/Skip Link。 | 全部按 §3.5 更新为目标契约断言/动态夹具，保留同文件既有行为回归；不允许旧值白名单；`ui-ux-standards.test.ts` 继续守卫微字号/硬编码色/嵌套卡片。 |
| F13 | 认证页现状：`agent-web/src/pages/LoginPage.tsx:123`、`IdentityChoicePage.tsx:101`、`LoginCallbackPage.tsx:74` 均 `min-h-dvh`；`admin-web/src/pages/LoginPage.tsx:102`、`ChangePasswordPage.tsx:55`、`LoginCallbackPage.tsx:63` 均 `flex min-h-dvh ...`；`App.tsx` 中认证路由均在 `ProtectedRoute`/`MainLayout`/`AdminLayout` 之外。 | 保留 `min-h-dvh` 与正常文档滚动；根锁定 hook 仅挂在主外壳（`MainLayout`/`AdminLayout`），认证页不会被 `overflow:hidden` 锁死；符合提案 §1.3 与上游审核建议 1。 |
| F14 | `contracts/**`、`servers/**`、`packages/**` 与领域模型：提案 §3.1 明确后端无变更、§4 明确数据模型无变更、`docs/knowledges/domain/**` 无影响；`apps/agent-web/src/components/command-palette/GlobalCommandPalette.tsx:617/629` 有 `pt-[8vh]`/`max-h-[80vh]`，`MessageItem.tsx:337` 有 `max-h-[90vh] max-w-[90vw]`，`GlobalCommandPalette.browser.test.tsx` 仅验证 375px 不绑定快捷键/不展示面板与桌面键盘交互，无硬编码旧高度断言。 | 零契约/后端/领域模型改动；`GlobalCommandPalette` 保持 375px 行为不变，仅改外层定位/比例；`MessageItem` 保持 `max-w-[90vw]` 横向不变；独立 API spec 定位为契约零 diff 守卫与既有套件回归（见 §8.2 D13）。 |
| F15 | `apps/agent-web/src/components/workflow/NodeDetailDrawer.tsx:572`、`WorkflowInspectorDrawer.tsx:43`、`BotMemoryDrawer.tsx:28`、`KnowledgeBaseHistoryDrawer.tsx:62`、`SubagentDrilldownPanel.tsx:191`、`SessionSidePanel.tsx:30`、`BillingPage.tsx:574` 等使用 `SheetContent`；`apps/admin-web/src/components/AdminLayout.tsx:161`（left）与 `ReceiptDrawer.tsx:37`（right）使用 `SheetContent`。 | 原语改造后所有消费方自动获得帧定位/高度/安全区；`NodeDetailDrawer` 等固定头尾 + `min-h-0 flex-1 overflow-y-auto` 内容槽兼容；`AdminLayout` left 抽屉需帧内左贴边；不改业务抽屉组件 props。 |

### 8.2 计划期裁决（含上游审核 3 项非阻断建议）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| D1 | **登录/改密/身份选择等独立全屏页与根级滚动锁定的兼容边界**（上游审核建议 1） | **根级滚动锁定限定主外壳作用域**：`useRootScrollLock` 只在 `MainLayout`/`AdminLayout` 挂载期间给 `documentElement` 添加 `app-shell-scroll-locked`，卸载移除；认证/登录/改密/回调页不挂载该 hook，保持 `min-h-dvh` 正常文档滚动（短屏/软键盘可滚到提交按钮）；CSS **禁止**对 `html`/`body` 无条件写 `overflow: hidden`；L1 守卫校验无全局无条件锁。 | 避免认证页在短屏/软键盘下无法滚动；精确满足提案 §3.3「根级滚动锁定」前提同时不越界改认证页；落点 §3.3.1/§3.3.2/§3.3.6、F13、T-VH-L1/T-VH-FND11、§9 checklist。 |
| D2 | **`@base-ui/react/dialog` 帧包装层点击透传与头尾固定槽位兼容**（上游审核建议 2） | **帧包装层必须 `pointer-events-none`，仅 `Popup` 自身 `pointer-events-auto`**；遮罩 `Backdrop` 仍为 Portal 内 sibling `fixed inset-0`，点击帧空白处可穿透到遮罩触发关闭；同时保留 Popup 对既有 `className="flex flex-col overflow-hidden"`（工作流 4 弹窗：固定头尾 + 内容 `min-h-0 flex-1 overflow-y-auto`）的兼容（className 合并在 Popup 上，不包裹额外会破坏 flex 槽位的 DOM）；关闭按钮采用 sticky/固定于 Popup 顶部的覆盖层，不随滚动内容滚出；`DialogOverlay`/`SheetOverlay` 不改遮罩 click 语义。 | Base UI Dialog/Sheet 的遮罩关闭依赖点击事件命中 Backdrop；frame 若可点会吞掉遮罩点击造成无法关闭回归；落点 §3.3.3/§3.3.6、T-VH-OVL-B1~6、§9 checklist。 |
| D3 | **`DialogContent` 滚动/关闭按钮与头尾槽位实现口径** | 默认弹窗 Popup 自滚动（`max-h-app-viewport-inset overflow-y-auto`）且关闭按钮 sticky 锚定顶部；当调用方显式传 `flex flex-col overflow-hidden` 时由调用方内部 `min-h-0 flex-1 overflow-y-auto` 滚动、头尾固定；两形态均保证关闭/底部操作按钮可达；`DialogFooter` 增加底部安全区 padding。 | 覆盖两类现有调用方、避免破坏 `TemplateEditorDialog` 等错误展示/焦点槽位；落点 §3.3.3、§8.2 D2、T-VH-OVL-B。 |
| D4 | **同步器判定阈值/移动端识别与 `offsetTop` 语义** | 以 `navigator.maxTouchPoints > 0` 或 `(pointer: coarse)` 作为移动端启发；可视高度比布局高度小超过安全阈值（默认 120px，可注入用于单测/测试）才进入覆盖；`scale` 明显偏离 1（如 `Math.abs(scale - 1) > 0.05`）不覆盖；`rAF` 合并，同帧批次写 `height` 与 `offsetTop`；桌面 `dvh` 原生跟随不写内联；`visualViewport` 缺失静默回退 `100dvh/100vh` + `offsetTop 0px`；卸载/旋屏/恢复清除内联覆盖。 | 与提案 §3.3 状态机一致；阈值是防御工具栏已知 ~10%–15% 差异与防止误判，实际阈值可在实现中保持常量并测试注入；落点 §3.3.1、T-VH-FND1~10。 |
| D5 | **根挂载与独立应用/全屏顶部安全区** | `ViewportHeightSync` 在 `agent-web`/`admin-web` 的 `App.tsx` 各挂载**唯一实例**（两应用独立实现不跨项目 import）；顶部 `env(safe-area-inset-top)` 在 `@media (display-mode: standalone)` 下叠加到主外壳/浮层帧顶部；普通浏览器安全区取 0 不产生空白；底部安全区由底栏/输入区/浮层页脚各自消费 `env(safe-area-inset-bottom)`。 | 符合提案 §2.1 根级单监听与 §3.4 安全区边界；避免独立应用顶部被状态栏覆盖且桌面零空白；落点 §3.3.1/§3.3.6、T-VH-SHELL-B/T-VH-ADMIN-B。 |
| D6 | **`--app-viewport-height` 默认回退写法与静态守卫白名单** | **禁止同一 `:root` 连写 `--app-viewport-height: 100vh; --app-viewport-height: 100dvh;`**；唯一 静态 `100vh` 声明位于 `src/index.css` 的 `:root` 基础规则，后接独立 `@supports (height: 100dvh) { :root { --app-viewport-height: 100dvh; } }`；L1 守卫按路径 + 规则级白名单仅放行该单条声明，其他任何文件/位置出现静态 `<n>vh` 即失败。 | 自定义属性解析会后者覆盖前者导致旧浏览器不回退；TD1/TD7 明确要求；落点 §3.3.1/§3.3.6、T-VH-L1、§8.2 D1/D2。 |
| D7 | **底部导航安全区与触控高度口径** | 底部导航改为 `min-h-14 shrink-0 ... pb-[env(safe-area-inset-bottom)]`（不固定 `h-14`），导航项保持 `min-h-[44px]`；安全区占位在触控区之外不压缩 44px；桌面/安全区 0 时无额外空白；L2 browser 断言触控盒高 ≥44px 与帧内可见。 | TD8 与 PRD 成功标准；避免固定高度加 padding 导致触控区 <44px；落点 §3.3.2、F1/F10、T-VH-SHELL-B。 |
| D8 | **手写浮层迁移 vs 保留的取舍** | **优先迁移到 `Dialog`/`Sheet` 原语**：`NewSessionDialog`、`HandoffSessionDialog`、`CreateWorkgroupDialog`、`IssueSessionDialog`、`GatewayDialog`、`ModeSelectDialog`、`ModelSelectDialog`、`DirectoryPicker` 内新建文件夹模态、`WorkingDirectorySection` 两处模态；**保留手写**：`GlobalCommandPalette`（全局键盘/搜索/滚动列表交互）、`MessageItem` 图片预览（点击任意处关闭、图片等比）、`DirectoryPicker` 外层列表组件（嵌入 `Dialog`/父模态）；保留手写者必须使用 `app-overlay-frame` 有效视口帧 + `pointer-events-none` 帧/`pointer-events-auto` 内容层 + `max-h-app-viewport-inset` 或动态比例，并补齐关闭/ESC/焦点/`role=dialog` 既有语义。 | 降低重复维护并统一无障碍；命令面板/图片预览特殊交互保留但契约同源；落点 §3.3.4、§8.2 D2/D9、T-VH-MANUAL-B。 |
| D9 | **手写浮层迁移后的 DOM/测试标识与行为兼容** | 保留现有 `data-testid`（`gateway-dialog`、`handoff-dialog`、`create-workgroup-dialog`、`issue-session-dialog`、`command-palette`、`message-image-zoom` 等）、`role="dialog"`/`aria-modal`/`aria-label(ledby)`、提交/取消/焦点/ESC/遮罩点击行为；迁移到 Base UI Dialog 后不得导致既有 unit 测试找不到同名节点或 `onClose` 触发语义变化；若 `Dialog` 增加额外 Portal 包裹，既有 `container` 查询测试改为 `screen`/`document` 查询并同步更新测试。 | 防止迁移回归交互与测试稳定性；落点 §3.3.4、F5/F12、T-VH-MANUAL-B/既有 unit 回归。 |
| D10 | **`fixed` 外壳/浮层帧与 `offsetTop` 对齐** | 移动端主外壳使用 `app-viewport-frame`（`fixed top: var(--app-viewport-offset-top)` + `height: var(--app-viewport-height)`），桌面外壳/状态页用 `h-app-viewport`（桌面 offsetTop 恒 0）并安全区 padding；`DialogContent`/`SheetContent` 帧使用 `app-overlay-frame`/`app-viewport-frame`；`SheetContent` 不再用相对 Layout Viewport 的 `fixed inset-y-0`；`fixed inset-0` 仅保留给全屏遮罩 backdrop；`AppPreview` 仿真画布保持原样。 | TD2/TD4/TD5 与提案 §3.2.2 禁止未收缩 Layout Viewport 定位；`offsetTop` 补偿依赖根级不滚动；落点 §3.3.1/§3.3.2/§3.3.3、T-VH-SHELL-B/T-VH-OVL-B。 |
| D11 | **固定像素局部小块与横向 `vw` 豁免边界** | 严格豁免 `max-h-32/40/48/64/72/80/96/225/256` 等固定像素/rem 上限块（日志、短代码、标签、环境摘要目标 `max-h-56`、模型列表 `max-h-72`、目录列表 `max-h-64` 等）与横向 `max-w-[90vw]`（图片预览）及横向 `vw` 分栏；仅换算带 `vh` 的纵向比例区；不把局部小块改成视口比例。 | TD6 明确边界；避免破坏既有视觉与测试；落点 §3.3.4/§3.3.5、F6、T-VH-BIZ-B。 |
| D12 | **两应用共享代码边界与依赖** | `agent-web` 与 `admin-web` 各自独立实现 `lib/viewport-height.ts` + `ViewportHeightSync.tsx` + `useRootScrollLock.ts` + CSS 基础层 + L1 守卫；**禁止跨项目 import**；不新增共享包、第三方视口库/polyfill 或前端状态库；保持两应用同口径通过相同测试用例矩阵。 | `admin-web/AGENTS.md` 独立演进约束与提案 §7 依赖方向；落点 §3.3.1/§3.3.6、§4.2、T-VH-ADMIN。 |
| D13 | **零后端改动下的独立 API 集成测试 spec 定位** | 产出 `docs/engineering/plan/20261227-feat-mobile-dynamic-viewport-height-api-spec.md`，定位为**无新增 API 语义/零契约变更的守卫与既有回归 spec**：明确 L3 不适用/不新增 `tests/api` 文件；用例清单为「API-VH-G1 契约/后端零 diff 守卫、API-VH-G2 既有相关 `tests/api` 套件串行回归、API-VH-G3 构建/契约检查门禁」；在现有后端基线上预期直接 GREEN，若 RED 先查环境/夹具，确认真实回归则停止发布并回退上游评审（不得改后端生产行为）。 | 提案 §3.1 / §8 L3「不适用」与任务要求独立 spec 交付物对齐；遵守 `tests/api/AGENTS.md` 串行/禁止与 E2E 并行；落点 §3.2、独立 API spec。 |
| D14 | **PRD 非阻断整理与上游方案边界**（上游审核建议 3） | 不在本节点修改上游 PRD/提案/领域模型文档；PRD §3.6/§3.7 层级与版本号整理留待 PRD 流转 `reviewed`/`shipping` 时由产品文档流程处理（本节点记录待办，不阻断实现）；若实现期间发现产品/技术方案实质问题，调用 `rejectCurrentNode` 打回并说明原因（可指定 `targetNodeId`）。 | 工作流节点职责边界（本节点只产出实现方案与 API spec）；上游审核已通过且问题清单为空；落点本计划头部说明/§10 相关文档。 |

## 9. 验收 checklist

- [ ] **契约与后端零改动**：`contracts/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/src/graphql/generated/**`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 生产代码零 diff；后端五子项目单测/构建回归通过；两应用 `graphql:check`、`build` 通过；独立 API spec 守卫执行并记录。
- [ ] **视口基础层**：两应用 `index.html` meta 含 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；`index.css` `:root` 含 `--app-viewport-height: 100vh` 单条回退 + `--app-viewport-offset-top: 0px`、独立 `@supports (height: 100dvh)` 升级 `100dvh`；`h-app-viewport`/`min-h-app-viewport`/`max-h-app-viewport-inset`/有效视口帧与安全区辅助存在；`ViewportHeightSync` 在每应用 `App.tsx` 唯一挂载，桌面/双指缩放不覆盖、移动端键盘覆盖写 height+offsetTop、rAF 合并、值未变不写 DOM、收起/旋屏/卸载清除、异常静默且无 `console.*`、不触发 React 重渲染。
- [ ] **根级滚动锁定作用域**：`app-shell-scroll-locked` 仅 `MainLayout`/`AdminLayout` 挂载期间添加/卸载移除；认证/登录/身份选择/改密/回调页保持 `min-h-dvh` 可滚动（短屏/软键盘仍可滚动到提交按钮）；CSS 无对 `html`/`body` 无条件 `overflow: hidden`；L1 守卫校验通过。
- [ ] **外壳与状态页**：`MainLayout` 加载/错误态、桌面三栏、移动单列外壳与 `AdminLayout` 高度均使用动态契约且无 `h-screen`/静态 `vh`；移动端外壳消费有效视口帧并对齐 `offsetTop`；`ProtectedRoute` 登录校验加载态居中于可用区；`ActivityRail`/`Sidebar` 使用 `h-full min-h-0` 不重复视口单位；桌面三栏/一级导航轨/二级侧栏/加载态/错误态布局与交互零回归；平板 768px 抽屉/布局无回归。
- [ ] **主要页面与滚动边界**：概览、待办、会话列表、会话详情、工作流列表、工作流详情、设置、Bots 列表、Bot 会话在 390×844 与窄/矮屏下底部导航/输入区/底部操作区完整可见、可操作；消息区/页面内容区独立滚动，文档级无多余纵向滚动、无横向溢出、无嵌套滚动穿透；进入会话详情等钻取页仍隐藏底部导航；底部导航项触控高度 ≥44px、安全区 padding 不压缩触控区；输入区/底部操作区在注入键盘帧（height/offsetTop）下保持在键盘上方/帧内。
- [ ] **基础浮层原语（两应用）**：`DialogContent` 使用遮罩 + 有效视口帧（`pointer-events-none` 帧 + `pointer-events-auto` Popup），帧内居中、`max-h-app-viewport-inset`（扣上下边距+safe area）、超长仅 Popup 内部滚动、关闭按钮 sticky 不随内容滚出且可点击、遮罩点击关闭有效；`admin-web` 原语补齐 `max-h` 与 `overflow-y-auto`；`SheetContent` 在帧内左右贴边（`side=right/left`）、高度为帧高、不使用 `fixed inset-y-0` 相对 Layout Viewport 定位；`DialogContent className="flex flex-col overflow-hidden"` 调用方头尾固定 + 内容滚动槽位兼容；底部安全区 padding 生效且桌面 safe=0 无额外空白；桌面弹窗宽度/最大宽度无回归。
- [ ] **业务弹窗与内层比例**：两应用全部业务弹窗移除 `max-h-[85vh]/[90vh]/[80vh]/[calc(100vh-2rem)]` 等静态覆盖（admin 4 业务弹窗与 agent workflow/cloud/settings/bot 弹窗）；原有单测旧 `max-h` 断言已同步更新为动态契约断言；内层比例 `65vh`/`50vh`/`45vh`/`70vh`/`80vh`/`8vh`/`90vh` 均换算为基于 `--app-viewport-height` 的表达式（如 `calc(var(--app-viewport-height)*0.65)`、`min(calc(var(--app-viewport-height)*0.45),320px)`），随注入视口高度等比变化；固定像素局部小块（`max-h-32/40/48/64/72/...`）与横向 `vw` 保持不变。
- [ ] **手写浮层全量收敛**：`NewSessionDialog`、`HandoffSessionDialog`、`CreateWorkgroupDialog`、`IssueSessionDialog`、`GatewayDialog`、`ModeSelectDialog`、`ModelSelectDialog`、`DirectoryPicker` 新建文件夹模态、`WorkingDirectorySection` 两处模态迁移原语或对齐有效视口帧；`GlobalCommandPalette` 顶部偏移与 max-h 动态化、保留键盘导航/Esc/搜索；`MessageItem` 图片预览按 90% 帧高且保持 `max-w-[90vw]`；所有手写浮层在移动/矮屏/键盘覆盖帧下整体落于帧内、底部/关闭按钮可触达、仅内部滚动、无横向溢出，保留既有 `data-testid`/role/关闭/焦点/点击交互；`DirectoryPicker` 在 `AddWorkingDirectoryDialog` 复用无双层滚动冲突。
- [ ] **安全区与软键盘真机验收**：iOS Safari 与 Android Chrome 真机（含刘海屏/手势条/PWA 独立模式）验证：地址栏/底部工具栏展开收起、横竖屏旋转后外壳/内容自适应且无空白带/横向溢出；软键盘弹出后会话输入区完整可见且可输入、发送、停止生成，键盘收起恢复；iOS 覆盖模式产生非零 `offsetTop` 时移动外壳、居中弹窗、侧边抽屉、底部弹层对齐有效视口帧，抽屉底部审批按钮与弹窗底部操作区不被键盘遮挡；底部导航/输入区/底部弹层操作区避让底部安全区，顶部避让状态栏安全区；桌面 safe=0 无额外空白。
- [ ] **规范与静态守卫**：`docs/engineering/frontend-rules.md` 与 `docs/engineering/ui-ux-standards.md` 补充动态可用区/浮层/安全区约束并更新 §4.1 历史 `(100vw × 100vh)` 图示口径；两应用 `viewport-standards.test.ts` L1 守卫全局拦截 `h-screen`/`min-h-screen`/`max-h-screen` 与任意静态 `<n>vh`（含测试夹具/内联/calc），仅路径+规则级白名单放行 `src/index.css` 单条回退；校验 `@supports`/CSS 变量/viewport 元信息/原语契约/无全局无条件锁/admin 4 弹窗去 `85vh`；`ui-ux-standards.test.ts` 微字号/硬编码色/嵌套卡片守卫通过。
- [ ] **L2 测试全绿**：两应用 `test:unit`（含新增纯逻辑/组件/hook/守卫与更新后的旧断言）、`test:browser`（含新增外壳/浮层/业务弹窗/手写浮层/安全区与既有回归）全部通过；`lint`、`build` 通过；browser 测试无 `waitForTimeout`、Mock 对齐 L1 生成类型、注入变量在 `afterEach` 清理。
- [ ] **L3/L4 边界**：独立 API 集成测试 spec 已产出并执行契约零 diff 守卫 + 既有相关 `tests/api` 套件串行回归通过；未新增 `tests/api` 文件、未修改后端生产代码；未新增全栈 E2E、未扩大 `@smoke`；未与 `tests/e2e` 并行同一套服务。
- [ ] **领域模型与文档**：领域模型无影响理由记录完整，`docs/knowledges/domain/**` 未改动；上游 PRD/提案未在本节点修改；PRD 非阻断格式整理（§3.6/§3.7 层级与版本号）已作为待办记录并在 PRD 流转 `reviewed`/`shipping` 时整理；未追加手工历史文档索引。
- [ ] **上线单与 PR 联动**：发布步骤（仅两应用静态产物、发布前门禁、发布后冒烟矩阵）、回滚方案（按应用切回上一版静态产物、无数据/迁移/配置回退）、监控告警（无新增后端指标/遥测，人工/体验检查项与既有告警沿用）、环境变量清单（无变化，meta 非 env）评审确认；产物提交到 `feature/20261227-mobile-dynamic-viewport-height` 分支并随主 PR #929 更新；本节点产物写入黑板后调用 `completeCurrentNode`。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261227-mobile-dynamic-viewport-height.md]]
- 关联技术提案：[[../proposals/20261227-feat-mobile-dynamic-viewport-height.md]]
- 独立 API 集成测试 spec：[[20261227-feat-mobile-dynamic-viewport-height-api-spec.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 领域模型：`docs/knowledges/domain/00-领域模型库-索引.md`（无变更）；PRD/提案 §3.8/§4 无影响说明
- 相关产品/设计：[[../design/20261130-mobile-minimal-core-spec.md]]、[Deliay/z-agent-gear#924](https://github.com/Deliay/z-agent-gear/issues/924)
- 代码入口（agent-web）：`index.html`、`src/index.css`、`src/App.tsx`、`src/lib/viewport-height.ts`（新增）、`src/components/ViewportHeightSync.tsx`（新增）、`src/hooks/useRootScrollLock.ts`（新增）、`src/pages/MainLayout.tsx`、`src/components/ProtectedRoute.tsx`、`src/components/layout/ActivityRail.tsx`、`src/components/Sidebar.tsx`、`src/components/ui/dialog.tsx`、`src/components/ui/sheet.tsx`、`src/components/command-palette/GlobalCommandPalette.tsx`、`src/components/session/MessageItem.tsx`、`src/components/session/SessionAuthPopover.tsx`、`src/pages/WorkgroupPage.tsx`、`src/components/workgroup/WorkgroupEnvironmentSummary.tsx`
- 代码入口（admin-web）：`index.html`、`src/index.css`、`src/App.tsx`、`src/lib/viewport-height.ts`（新增）、`src/components/ViewportHeightSync.tsx`（新增）、`src/hooks/useRootScrollLock.ts`（新增）、`src/components/AdminLayout.tsx`、`src/components/ui/dialog.tsx`、`src/components/ui/sheet.tsx`、4 个云容器/云工作负载业务弹窗
- 测试底座：`apps/agent-web/src/test/browser/layout.ts`、`apps/admin-web/src/test/browser/layout.ts`、两应用 `src/__tests__/viewport-standards.test.ts`

```bash
# 前端 L1（契约与类型/构建）
pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build
pnpm --dir apps/admin-web run graphql:check && pnpm --dir apps/admin-web run build

# 前端 L2 unit（含 L1 视口守卫，先红后绿）
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/admin-web run test:unit

# 前端 L2 browser（真实 Chromium，含新增视口/浮层/外壳/业务弹窗用例）
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run test:browser

# 前端全量 + lint
pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web test
pnpm --dir apps/admin-web run lint && pnpm --dir apps/admin-web test

# 后端五子项目零改动回归（按各包实际脚本）
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# L3 契约零 diff 守卫 + 既有相关 tests/api 回归（仅 Aspire 编排；串行；禁止与 E2E 并行同一套服务）
git diff --stat origin/main -- contracts servers packages deploy aspire
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-url> \
pnpm --dir tests/api test -- run src/agent-api/home.test.ts src/agent-api/session.test.ts src/admin-api/cloud-container.test.ts
```

> 命令说明：`tests/api` 具体既有套件按实现期实际文件名检索（`tests/api/AGENTS.md` 禁止在文档维护用例清单），本节仅示出代表性入口；不新增后端测试文件或环境变量。
