---
description: 工作流对话小窗口下的会话标题栏与工作流顶部栏自适应（Issue #945）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：共享容器测量与三档布局模型（ResizeObserver + rAF 合批、纯函数 resolveLayoutTier 1024/640）、SessionView 容器宽度驱动分屏门控与偏好只读回落、SessionHeader 三档呈现/标题弹性截断/分组「更多操作」菜单/环境信息中档图标与窄档受控面板+分支展示/认证入口三档常驻/来源只读与跳转区分/1024px 满载校核、WorkflowTopBar 同口径适配（实例资源全档可达、视图切换桌面窄容器与移动端区分、资源未释放警示可达）、SessionSidePanel 窄档打开入口图标化、L1/L2 测试矩阵与 8 个既有 E2E spec 宽视口基线同步（+ workflow.spec 回归）、零后端/契约/数据/领域模型变更、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 工作流对话小窗口下的会话标题栏与工作流顶部栏自适应 - 实现方案

**功能名称**：会话标题栏与工作流顶部栏按可用宽度自适应收纳（Issue #945）
**关联 PRD**：[[../../product/draft/20270101-session-header-container-responsive.md]]
**关联技术提案**：[[../proposals/20270101-feat-session-header-container-responsive.md]]
**实现计划版本**：v1.1（基线缺陷与门禁归属修订）
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-session-header-container-responsive`
**主 PR**：[Deliay/z-agent-gear#977](https://github.com/Deliay/z-agent-gear/pull/977)（base: `main`；本实现方案与独立 API 集成测试 spec 随本 PR 追加提交）
**领域模型影响**：无影响。本次仅为 `agent-web` 会话标题栏与工作流顶部栏的容器自适应呈现、操作收纳与既有分屏门控口径调整，不新增/修改领域概念、术语、限界上下文、聚合、实体字段、状态机、权限/只读规则、持久化字段或领域事件；`docs/knowledges/domain/**` 不更新（理由沿用 PRD §六与技术提案头部说明）。

> 本计划是 [[../proposals/20270101-feat-session-header-container-responsive.md]]（技术提案 v1.0，方案审核**通过**、问题清单为空）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、模块划分、契约边界、数据模型、设计点以技术提案 §2~§5 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游审核状态**：方案审核通过，问题清单为空；3 项非阻断待确认事项已在本计划 §8.2 D1~D4 逐项固化裁决（compact `cliAttentionMessage` 落点以技术提案为准、1024px 满载 browser 校核与紧边界兜底、上游文档笔误不阻断）。**本节点仅新增实现方案与独立 API 集成测试 spec，不修改上游 PRD / 提案 / 领域模型文档**；PRD §3.5 措辞微调与提案 §5.2「桌面器」笔误列为实现分支可选文档顺带修正（见 D10）。
>
> **v1.1 基线修订**：经对 `origin/main` 实测，基线存在 6 项与本需求无关的既有缺陷（`cloud-host` 生成物陈旧导致 `graphql:check` 基线失败、`WorkflowsIndexPage.test.tsx:274` 跨年断言、当前 worker 缺 `libglib-2.0.so.0`、`tests/api` 三项既有失败）。本计划 §8.1 F11~F13 与 §8.2 D9/D13 已补录事实并采用「保持零后端/零契约/零 `tests/api` diff + 基线缺陷独立追踪/隔离 + 前端与后端门禁分权」口径，不再假定「现有基线直接全绿」。

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G6 拆解为可执行任务，全部生产改动限定在 `apps/agent-web` 会话标题栏、会话视图、工作流顶部栏与节点抽屉头：

1. **容器宽度驱动离散三档（G1）**：在 `SessionView` 根容器（以及工作流详情顶部栏容器）建立统一 `ResizeObserver` + `rAF` 合批测量与纯函数 `resolveLayoutTier(width)`（`wide ≥1024` / `compact ≥640` / `narrow <640`）；`SessionView` 的 `allowHorizontal` 改为容器宽度 `≥1024` 派生；标准 1280px 展开 Rail(56px)+ContextPanel(280px) 时主舞台约 944px 落入 compact 属设计预期，1440px 展开主舞台约 1104px 或侧栏收起时落入 wide。
2. **标题与核心操作优先（G2）**：所有档位标题 `min-w-0 flex-1 truncate`，移除 `md:min-w-[10rem]` 刚性最小宽度；标题、主状态徽标、「未登录」交互认证入口（存在时）与「更多操作」入口始终可见；「继续」在 wide/compact 顶栏常驻、在 narrow 作为菜单顶部独立置顶主操作且仅出现一次；任何档位满足 `scrollWidth - clientWidth <= 1`。
3. **次要操作与元信息不丢失（G3）**：compact/narrow 的「更多操作」按「置顶继续（仅 narrow）/ 元信息与来源 / 辅助操作 / 分屏与实况 / 会话级操作」分组；角标、禁用原因、加载态与中文名称与宽档一致；同一档位同一操作只渲染一个入口；compact 环境信息收敛为顶栏紧凑图标 + 既有 Popover，narrow 由菜单触发脱离 `DropdownMenu` 生命周期的受控环境信息面板；两处均补齐 `worktreeBranch`；「接力自」保持可点击跳转，「分叉自」仍为只读文本且源不可读降级「分叉自 会话」。
4. **分屏与预设按容器门控（G4）**：`allowHorizontal` 与 wide 同阈值；不足 1024px 时隐藏左右分栏与布局预设入口（顶栏与菜单均不出现），既有 `horizontal` 偏好仅派生回落 `vertical` 且**不写回** `localStorage`；容器恢复宽档后自动恢复原偏好与入口；compact/narrow 菜单保留仅会话 / 上下分栏 / 实况跟随（移动端既有精简分屏策略不变）。
5. **工作流顶部栏与节点抽屉头同口径（G5）**：`WorkflowTopBar` 复用同一档位模型；名称、完成进度、待人工审批优先常驻；「实例资源」入口与计数角标宽/中/窄全档可达；桌面窄容器保留紧凑画布/列表切换、移动端仍仅列表视图；资源未释放警示入口在宽/中档以警示胶囊/紧凑图标保留、窄档以菜单警示项保留且可打开实例资源抽屉；`SessionSidePanel` 抽屉头在窄档将「独立页面打开」降级为带可访问名称与 title 的图标入口，节点名可截断。
6. **零回归与零后端（G6）**：不新增/修改 GraphQL/OpenAPI/事件/错误码/鉴权/数据库/缓存/环境变量/依赖；既有宽屏桌面、移动端返回/全屏评审/精简分屏/安全区、只读与能力门控、分屏偏好与本地布局格式、终端/评审/Git/应用预览/工作流行为零回归。

### 1.2 在范围

- **`apps/agent-web` 新增呈现/测量模块**：`src/lib/container-layout.ts`、`src/hooks/useContainerLayout.ts`、`src/lib/session-header-actions.ts`、`src/components/session/SessionHeaderMenu.tsx`、`src/components/session/SessionEnvInfoContent.tsx`、`src/components/session/SessionEnvInfoDialog.tsx`、`src/components/workflow/WorkflowEnvInfoDialog.tsx`。
- **`apps/agent-web` 既有文件改动**：`src/components/session/SessionView.tsx`、`src/components/session/SessionHeader.tsx`、`src/components/session/SessionAuthPopover.tsx`（仅抽出纯展示状态徽标供菜单复用）、`src/components/workflow/WorkflowTopBar.tsx`、`src/components/workflow/SessionSidePanel.tsx`、`src/components/ui/env-capsule-popover.tsx`（导出字段行内容/支持紧凑图标触发与受控窄档信息弹层复用）。
- **`apps/agent-web` 测试**：新增 L1 静态守卫、L2 unit（纯函数/hook/动作模型）与 L2 Vitest Browser Mode（真实 Chromium 容器宽度与溢出/交互）测试；同步受条件渲染影响的既有 unit/browser 测试基线。
- **文档与测试 spec**：本实现方案与独立 [[20270101-feat-session-header-container-responsive-api-spec.md]]。
- **既有 E2E 基线同步**：仅同步 8 个受「1280px 默认展开侧栏 → 主舞台 944px 进入 compact」影响的既有会话 E2E spec（`session-preview`/`session`/`session-status`/`session-mode-switch`/`session-acp-server`/`session-auth`/`session-archive`/`session-capabilities`；并回归 `workflow.spec.ts`）（见 §3.5/§8.2 D8），不新增 E2E spec/用例、不扩大 `@smoke`。
- **L3 回归口径**：不新增/修改 `tests/api` 文件；按独立 API spec 执行契约/生成物/后端/部署/领域/`tests/api` 零 diff 守卫、表面契约守卫（含 `graphql:check` 基线对照放行）、后端五子项目零改动 test/build 回归与既有 `tests/api` 基线隔离串行回归；`origin/main` 已登记的既有基线缺陷（§8.1 F11~F13）按基线对照隔离/独立修复跟踪，不要求本 PR 修改后端/契约/生成物/`tests/api` 消除。

### 1.3 不在范围

- 后端五子项目生产代码（`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`）、`contracts/**`、前端 GraphQL 生成物、数据库集合/字段/索引/迁移、Redis key、权限/多租户/计费/会话/工作流业务语义。
- 会话/工作流业务状态机、只读判定、能力门控、分屏持久化 schema（`session-split-mode:<id>`、`zag:workbench-layout:v1`）与默认值、控制器在线状态判断、操作结果提示变更。
- 新增用户可配置断点/响应式偏好/跨设备同步；新增第三方依赖、状态库、polyfill 或全局事件总线；全局设计 Token、字体尺度、颜色主题改造。
- 工作流详情页画布、节点树、实例资源抽屉内容、节点详情抽屉、工作组成员/工作流业务布局重构；Session 输入区/消息流/Bot/工作组业务逻辑改动。
- `admin-web` 任何生产代码或测试改动。
- 在「实现方案」节点修改上游 PRD/提案/领域模型语义；若实现期发现方案实质问题，按工作流规则 `rejectCurrentNode` 打回上游评审。
- **既有基线缺陷修复不在本需求范围**：`contracts/cloud-host.graphql`/生成物陈旧（B1）归独立基线修复 PR；`tests/api` 三项既有失败（B4~B6，含 `0afb41f5` 生产回归）归独立基线修复 PR/后端修复 PR；`test:browser` 所需 Chromium 系统库缺失（B3）归 QA/CI/前端环境补齐；仅 `WorkflowsIndexPage.test.tsx:274` 跨年断言（B2）作为 `apps/agent-web/**` 内合法前端实现修复，由前端实现分支处理。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 基线与 RED<br/>contracts/servers/generated/tests/api 零 diff 核对<br/>登记 origin/main 既有基线缺陷 B1~B6 与归属<br/>记录既有 L1/L2 测试与 8 个 E2E 受影响断言 + workflow 回归<br/>新增纯函数/hook/动作模型失败测试]
    P1[Phase 1 纯逻辑与测量原语<br/>container-layout.ts + session-header-actions.ts<br/>useContainerLayout ResizeObserver/rAF/回退]
    P2[Phase 2 会话容器与分屏门控<br/>SessionView 根容器测量 + allowHorizontal<br/>偏好只读回落与恢复]
    P3[Phase 3 会话标题栏三档与菜单<br/>SessionEnvInfoContent/Dialog + SessionHeaderMenu<br/>SessionHeader 三档 + 环境/认证/来源/继续/分屏<br/>同步既有 SessionHeader unit/browser 基线]
    P4[Phase 4 工作流顶部栏与抽屉头<br/>WorkflowTopBar 档位/菜单/警示/资源/视图切换<br/>SessionSidePanel 窄档入口图标化]
    P5[Phase 5 QA/契约/上线收口<br/>前端/QA：L1 守卫 + L1/L2 全绿 + 1024 满载校核 + WorkflowsIndexPage 修复<br/>Chromium libglib 依赖环境补齐 + 8 个 E2E 宽视口基线 + workflow 回归<br/>后端：API spec G1/G2/G4 + G3 基线隔离回归（前端门禁不卡后端节点）+ 上线单]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P3
    P3 --> P4
    P4 --> P5
```

- **Phase 0 先行**：确认 `contracts/**`、`apps/*/src/graphql/generated/**`、五子项目、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 零 diff；**登记 `origin/main` 既有基线缺陷 B1~B6（§8.1 F11~F13）及归属**（`cloud-host` 生成物陈旧→独立基线 PR；`WorkflowsIndexPage.test.tsx:274` 跨年→前端实现分支；Chromium 缺 `libglib-2.0.so.0`→QA/CI/前端环境；3 项 `tests/api` 失败→独立基线/后端修复 PR），不假定基线直接全绿；在前端/QA 环境运行 `graphql:check`（记录基线失败签名）、`build` 与既有 `test:unit`/`test:browser` 建立基线（缺 `libglib2.0-0` 时先补齐 QA/CI 系统依赖）；记录并分类受新条件渲染/容器宽度影响的旧断言（§8.1 F7/F8）。
- **Phase 1 是纯逻辑唯一事实源**：先写 `container-layout.test.ts`、`session-header-actions.test.ts`、`useContainerLayout.test.tsx` 的 RED 测试，再实现纯函数/外部动作模型/hook；保持一致阈值 `1024/640`，只跨离散阈值更新状态。
- **Phase 2 依赖 Phase 1**：`SessionView` 用容器测量派生 `allowHorizontal` 并传给 `SessionHeader`，移除视口 `matchMedia('(min-width: 1024px)')` 门控；`effectiveSplitMode` 只派生不写偏好。
- **Phase 3 依赖 Phase 1/2**：`SessionHeader` 消费 `layout`（可选允许独立测试回退）+ `denseWide`；环境信息内容/受控对话框、认证状态徽标、分组菜单复用 Phase 1 动作模型；同步既有 `SessionHeader` 测试基线（不得删除/跳过业务断言）。
- **Phase 4 依赖 Phase 1/3**：`WorkflowTopBar` 复用 `useContainerLayout`/档位语义，`SessionSidePanel` 复用同一 hook；两者独立于会话业务但共享档位常量与测试口径。
- **Phase 5 收口（前后端门禁分权）**：**前端实现节点与 QA/CI 环境**执行 `apps/agent-web` lint/build/`test:unit`/`test:browser`（`test:unit` 含 `WorkflowsIndexPage.test.tsx:274` 跨年断言修复；`test:browser` 需补齐 `libglib2.0-0` 等 Chromium 系统库）、L1/L2 全量、8 个既有 E2E spec 宽视口基线同步与 workflow.spec 回归；`graphql:check` 在独立基线修复 PR 合入后硬绿，合入前保留与 `origin/main` 失败签名一致的基线对照记录；**后端零改动节点**按独立 API spec 执行 API-SHC-G1/G2 零 diff 与表面契约守卫、API-SHC-G4 后端五子项目 test/build、API-SHC-G3 基线隔离串行回归（B4~B6 登记隔离），不将前端 `test:unit`/`test:browser` 作为后端节点卡点；核对上线单。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`零改动` = 明确不改并给理由。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/*.graphql`（含 `agent-session.graphql`、`workflow.graphql`、`home.graphql` 等） | **零改动** | 不新增/修改/废弃 query、mutation、subscription、字段、入参、枚举、错误码或 operation 选择集；既有 `Session.title/status/controllerName/acpServerType/cwd/worktreePath/worktreeBranch/archived/runtimeKind/protocolMode/terminalTakeoverActive/tuiAttachAvailable/cliAttentionActive/authMethods` 与 `WorkflowInstance` 名称/节点进度/`lastNodeStatus`/`resourceUnreleased`/`workflowWorktreeBranch` 等仅按现有字段消费 | 提案 §3.1 / §3.4；独立 API spec §4 |
| REST/内部接口/AsyncAPI/Socket.IO/SSE/错误码/通知类别契约 | **零改动** | 不新增/修改事件载荷、错误码、鉴权/多租户入口；档位切换为纯本地呈现状态，不触发网络请求/事件广播/写操作 | 提案 §3.2 / §3.3 / §3.4 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts`、`apps/admin-web/src/graphql/generated/*` | **零改动** | 不新增/修改 operation/fragment；**基线事实**：`origin/main` 的 `contracts/cloud-host.graphql`（`containerKey` 等）已存在但 `apps/agent-web/src/graphql/generated/{schema,operations}.ts` 陈旧，`graphql:check` 基线即失败；该既有漂移归**独立基线修复 PR**（在独立 PR 运行 `graphql:codegen` 提交生成物），本需求 PR 保持零 diff；过渡期 `graphql:check` 以「本分支零 diff + 失败签名与 `origin/main` 一致（仅既有 cloud-host drift、无本 PR 引入的会话/工作流契约差异）」放行，基线修复 PR 合入后恢复硬全绿；禁止手改生成物/在本分支修改 contracts/生成物 | 提案 §3.1；`frontend-testing-architecture.md` §3；§8.1 F11；§8.2 D9/D13 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 会话查询/SSE/只读六场景、消息发送/队列/停止、能力/认证/接管接口、Git/评审/应用预览/工作流查询均不新增或修改字段与语义；本次只调整前端呈现与容器门控。既有会话/只读/认证/队列/预览/工作流测试作为回归。 |
| `servers/admin-api` | **零改动** | 不涉及管理员接口、云容器/工作负载/模型/基础镜像/登录认证；无集合/字段/迁移/env 变更。 |
| `servers/controller-api` | **零改动** | 不修改 Socket.IO/ACP/终端/控制器能力协议；既有控制器会话与终端协议保持原样。 |
| `servers/cloud-controller` | **零改动** | 不涉及云容器生命周期、K8s 资源、日志/镜像/部署环境变量。 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/Docker 代理、ACP 协议或版本要求。 |

> 后端回归与门禁归属：**后端零改动实现节点**只执行独立 API spec 的 API-SHC-G1（静态零 diff，覆盖 `contracts/**`/生成物/后端/部署/领域/`tests/api`）、API-SHC-G2（表面契约守卫 + `graphql:check` 基线对照）、API-SHC-G4（后端五子项目既有 `test`/`build` 回归）、API-SHC-G3（既有 `tests/api` 串行回归，按基线隔离 B4~B6）；**不执行、也不被 `apps/agent-web` 的 `lint`/`build`/`test:unit`/`test:browser` 卡住**（归前端实现节点与 QA，见 D13）。`tests/api` 不新增/修改用例文件；`origin/main` 既有失败 B4~B6（`workflow-instance-list` `API-WCLP13`、`workflow-pr-callback` `T-PR6~T-PR18`、`workflow-resource-scope` 受 `0afb41f5` 回归影响）归独立基线修复 PR（B6 需独立后端修复 PR，不改本需求 `servers/**`），本 PR 仅记录基线复现与追踪并隔离，要求非登记失败的会话/工作流套件 100% 全绿、零本 PR 新增失败；不修改 `contracts/**`、`servers/**`、`packages/**`、`tests/api/**` 生产代码/契约/测试。

### 3.3 frontend

#### 3.3.1 agent-web 共享容器档位与动作模型（新增）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/container-layout.ts` | **新增** | 纯函数（无 DOM/React）：`LAYOUT_WIDE_MIN = 1024`、`LAYOUT_COMPACT_MIN = 640`、`LayoutTier = 'wide' \| 'compact' \| 'narrow'`、`ToolbarDensity = 'full' \| 'dense'`（仅 wide 内部呈现密度，不新增用户档位）、`LayoutMetrics = { tier, allowHorizontal, density }`、`resolveLayoutMetrics(width)` / `resolveLayoutTier(width)`；边界 `>=1024` wide、`640..1023` compact、`<640` narrow；`density='dense'` 仅用于 `1024 <= width < WIDE_DENSE_MAX`（初始 1104，按 Phase 3 真实浏览器校核微调但不得改变 1024 阈值语义），`allowHorizontal = tier === 'wide'`；非有限/负宽度安全回退。 | 提案 §2.3 / §5.2 设计点 1、2、4；PRD 功能点 1/3；§8.2 D2/D3 |
| `apps/agent-web/src/hooks/useContainerLayout.ts` | **新增** | `useContainerLayout<T extends HTMLElement>()` 返回 `{ ref, tier, allowHorizontal, density, measured, width }`（`measured` 表示已取得真实容器宽度；`width` 仅用于调试/测试断言，状态按离散 metrics 比较）。挂载时优先读 `getBoundingClientRect().width`，`width > 0` 才采用；`ResizeObserver` 可用时只读 `contentBoxSize/inlineSize` 或 `getBoundingClientRect().width`，以 `requestAnimationFrame` 合批并在卸载取消；仅 `tier/allowHorizontal/density` 变化时 `setState`（逐像素拖动不重渲染）。`ResizeObserver` 不可用或 SSR/jsdom 时回退 `window.innerWidth`（并监听 window `resize`，rAF 合批，`measured=false`）；已挂载后宽度短暂为 0 保持上一次有效档位，不闪烁。卸载断开观察/移除监听/取消 rAF；不读写 `visualViewport`/不写根 CSS 变量/不输出 `console.*`。 | 提案 §5.2 设计点 1、4；§9.1；§8.2 D2/D11 |
| `apps/agent-web/src/lib/session-header-actions.ts` | **新增** | 纯动作/分组模型：定义 `HeaderTier`、`HeaderActionId`、`HeaderMenuGroupId`（`pinned-continue` / `meta` / `auxiliary` / `split` / `session`）、`SessionHeaderActionInput`（由既有 props 派生结果组成：`layout`、`isMobile`、`showContinue`、`showTakeover`、`showTerminal`、`showAppPreview`、`checkpointUnsupported`、`showGitChanges`、`showReviewRecords`、`showFork`、`showHandoff`、`onExport`、`onArchiveToggle`、`showLogout`、`showClose`、`onDelete`、`setup` 等布尔/可选计数与源信息）；`resolveSessionHeaderActions(input)` 返回 `{ header: { envIcon, attentionMessage, branch, ... }, menu: Array<{ id, items }> }`；保证同档位同一操作只落一个位置、空分组/空分隔线不输出、narrow `continue` 仅 pinned 组出现且不在 session 组、compact `continue` 只在 header 不在 menu、compact/narrow 菜单不含左右分栏/布局预设、移动端沿用既有精简分屏（`!isMobile` 门控）与移动端不提供终端入口（`!isMobile` 或由输入显式控制，见 D6）、`authRequired=true` 交互认证永不进菜单、`authRequired=false` 仅纯展示项进 meta。 | 提案 §2.3 / §5.2 设计点 2、3；PRD 功能点 2；§8.2 D5/D6/D7 |

#### 3.3.2 agent-web SessionView / SessionHeader / 环境信息（修改与新增）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | 根 `<div ref={rootRef} data-testid="session-split-root">` 接入 `useContainerLayout`；删除 `useState(() => window.matchMedia('(min-width: 1024px)').matches)` 与 `useEffect` 监听 matchMedia（约 454-456、723-729）；`wideEnoughForHorizontal = metrics.allowHorizontal`；向 `SessionHeader` 传 `layout={metrics.tier}`、`denseWide={metrics.density === 'dense' && metrics.measured}`（仅真实容器实测进入紧宽密度；jsdom/视口回退不启用 icon-only 降级）、`wideEnoughForHorizontal={metrics.allowHorizontal}`；`effectiveSplitMode` 仍 `splitMode === 'horizontal' && !allowHorizontal ? 'vertical' : splitMode`，不改写 `localStorage`；把 SSE 回调 effect 依赖中使用 `wideEnoughForHorizontal` 的项改为 `allowHorizontal`（行为不变仅去视口来源）；`splitMode` 偏好读取/写回、`handleSplitModeChange`、`handleApplyPreset`、`live`、移动端 `isMobile` 分支、所有业务请求/状态逻辑保持不动。 | 提案 §5.2 设计点 1/4；§8.1 F2；§8.2 D2 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | 新增可选 props `layout?: LayoutTier`、`denseWide?: boolean`（**省略 `denseWide` 时默认 `false`**，不因 jsdom 默认 `innerWidth=1024` 触发紧宽 icon-only 降级；仅 `SessionView` 在真实容器测得 `density==='dense' && measured` 时传入 `true`，或紧宽 browser 测试显式注入 `denseWide={true}`）；未传 `layout` 时用 `resolveLayoutMetrics(window.innerWidth)` 回退（jsdom/独立组件兼容）；保留 `wideEnoughForHorizontal` 语义但与 `layout==='wide'` 合并：`canHorizontal = layout === 'wide' && wideEnoughForHorizontal !== false`。移除 `md:min-w-[10rem]`、移除用 CSS `md:hidden`/`md:flex` 同时渲染两套工具栏/菜单的做法，改为按 `layout` 条件渲染。标题 `min-w-0 flex-1 truncate`；左侧信息簇 `min-w-0 flex-1`，右侧操作区 `shrink-0`。按 §5.2 矩阵实现：wide 保持现有完整工具栏与桌面 more 菜单（`session-header-toolbar`/`session-header-desktop-more`）；compact 顶栏保留 返回(isMobile)/标题主状态/未登录交互认证/终端接管中紧凑图标/环境信息紧凑图标/继续/更多操作（`session-header-overflow`）；narrow 顶栏仅保留 返回(isMobile)/标题/主状态/未登录交互认证/终端接管中紧凑图标/更多操作；已认证/已归档/关注摘要/模型徽标/来源/分叉/接力等按矩阵进元信息区或菜单；分支胶囊仅 wide 且 `!isMobile && !isHosted`（允许收缩截断，极紧宽档可末级隐藏由环境信息兜底）；环境信息 wide 保留胶囊，compact 顶栏图标（复用既有 Popover 字段 + `worktreeBranch`），narrow 菜单项打开独立受控 `SessionEnvInfoDialog`（由 SessionHeader 状态 `envInfoOpen` 驱动，位于 DropdownMenu 之外，切档保持可关闭）；`authRequired=true` 的 `SessionAuthPopover` 三档均常驻顶栏；`authRequired=false` 宽档常驻、compact/narrow 静态项入菜单；分屏三态/实况仅 compact/narrow 菜单提供，左右分栏与预设仅 wide 顶栏（`canHorizontal`）；wide `denseWide`（**省略默认 `false`**，仅 `SessionView` 真实容器实测 `density==='dense' && measured` 时传入或紧宽 browser 测试显式注入）启用工具栏密度兜底（见 §8.2 D3）。保留既有 testid 与业务回调/门控/禁用原因/加载态；新增 `data-testid`：`session-env-compact-trigger`、`session-env-dialog`；compact/narrow 更多操作入口继续沿用既有 `session-header-overflow`，不新增冲突 testid。 | 提案 §5.2 设计点 2/3/4/6；§5.1 元素矩阵；§8.1 F1/F5/F6；§8.2 D1/D3/D4/D5/D6/D7 |
| `apps/agent-web/src/components/session/SessionHeaderMenu.tsx` | **新增** | compact/narrow 统一分组菜单：基于 `session-header-actions` 结果渲染 `DropdownMenu`，保留既有 `session-header-overflow` 按钮与 `session-header-overflow-menu` 容器及既有 `overflow-*` testid 命名；输出分组标题（`DropdownMenuGroup`? 若原语无 GroupLabel 用 `div` role=presentation/文本 `text-xs` 语义样式，或用 Separator 分隔并保留可读分组标题）、分隔线仅在相邻可见组间；破坏性操作置底并有分隔；空组/空菜单不渲染额外分隔；narrow 顶部独立置顶「继续」主操作（`overflow-continue` 仅此处一次，保持加载/禁用/原因），中档不渲染；元信息：narrow 环境信息项 `overflow-env-info`、分叉自只读文本 `overflow-forked-from`（不提供跳转）、接力自可点击 `overflow-handed-off-from`、已认证静态 `overflow-auth-status`、已归档 `overflow-archived`、需要关注摘要 `overflow-cli-attention`、托管模型 `overflow-model-*`；辅助：接管 `overflow-terminal-takeover`、终端（非移动端 `overflow-terminal`）、能力 `overflow-capabilities`、应用预览 `overflow-app-preview`（角标保留）、轮次快照 `overflow-checkpoints`、Git `overflow-git-changes`、评审 `overflow-review-records`、分叉 `overflow-fork`、交接 `overflow-handoff`、导出 `overflow-export`、归档 `overflow-archive`；分屏：`overflow-split-mode-chat` / `overflow-split-mode-vertical` / `overflow-live-toggle`（仅非移动端 `showSplitOptions`；不含 horizontal 与 presets）；会话级：登出 `overflow-logout`、关闭 `overflow-close`、删除 `overflow-delete`（不含继续）。菜单项打开后续弹层（能力/确认/环境信息）不嵌套在菜单子树；环境信息 onClick 关闭菜单后由上层受控状态打开独立 Dialog。 | 提案 §5.2 设计点 3；PRD 功能点 2；§8.2 D4/D5/D6/D7 |
| `apps/agent-web/src/components/session/SessionEnvInfoContent.tsx` | **新增** | 共享只读字段渲染：控制器、Harness（`harnessLabel`）、运行目录 `cwd`、Worktree `worktreePath`（左截断展示 + title 完整）、分支 `worktreeBranch`（新增，空值隐藏）、创建时间（`toLocaleString` + `tabular-nums`）；空值按行隐藏；不展示额外敏感字段；无 `dangerouslySetInnerHTML`；沿用语义 Token/`text-xs`/`min-w-0`/`break-all`；同一字段集合供 Popover 与 Dialog 复用。 | 提案 §5.2 设计点 3；PRD 功能点 2；§8.1 F6 |
| `apps/agent-web/src/components/session/SessionEnvInfoDialog.tsx` | **新增** | 基于既有 `@/components/ui/dialog`（`app-overlay-frame`/`DialogContent`/`DialogTitle`）的受控环境信息面板：`open/onOpenChange/session` props；标题「环境信息」；内容 `SessionEnvInfoContent`；`data-testid="session-env-dialog"`；关闭按钮/遮罩/Esc 焦点管理由 Dialog 原语提供；不依赖 `DropdownMenu` 存续；切档不强制卸载（保持 `envInfoOpen` 直到用户关闭，内容不丢）。 | 提案 §5.2 设计点 3、风险点；PRD 异常边界；§8.2 D4 |
| `apps/agent-web/src/components/session/SessionAuthPopover.tsx` | 修改 | 仅抽出 `SessionAuthStatusBadge`（纯展示「已认证」span，保留 `data-auth-required="false"` 样式/文案）供菜单静态元信息复用；`authRequired=true` 受控交互浮层行为、testid `session-auth-status-badge`/`session-auth-popover`、悬停/点按/键盘/Esc/认证表单生命周期保持完全不变。 | 提案 §5.2 设计点 2/3；§8.1 F5；§8.2 D5 |

#### 3.3.3 agent-web WorkflowTopBar / SessionSidePanel / EnvCapsulePopover（修改与新增）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/workflow/WorkflowTopBar.tsx` | 修改 | 新增可选 `layout?: LayoutTier`；未传时自身 `<header ref>` 通过 `useContainerLayout` 测量（顶部栏与详情页容器同宽，复用同一原语；`isMobile` 仅保留设备/移动端视图语义）。名称 `min-w-0 flex-1 truncate`（移除 `max-w-[40%] md:max-w-md` 固定占比）。按档位渲染：wide 保持现状（名称、重命名图标、进度、待审批、最近节点状态、资源未释放胶囊、`EnvCapsulePopover`、视图切换、实例资源图标+文字+计数、更多菜单归档/删除）；compact 名称弹性截断、进度+待审批常驻、视图切换保留、实例资源降级图标+计数（`aria-label`/`title` 含实例资源与数量、点击仍开抽屉）、环境信息降级紧凑图标触发（`EnvCapsulePopover iconOnly` 紧凑模式；触发器默认 `data-testid="env-capsule-trigger"` 保持不变并加 `data-variant="compact"`，不新增冲突 testid）、资源未释放保留紧凑警示图标（`aria-label`/`title` 明确资源未释放且点击开抽屉）、最近节点状态入更多菜单只读项、重命名保留图标、归档/删除菜单；narrow 仅保留 返回（移动端既有）、名称、进度、待审批（存在时，永不收起）、实例资源图标+计数、更多操作（菜单含环境信息、最近节点状态、资源未释放警示项（若 true，明确文案点击开抽屉）、重命名、归档/取消归档、删除；无空分组）、桌面窄容器保留紧凑画布/列表图标切换（`isMobile` 时不渲染，移动端仍仅列表）；`archived` 状态在菜单显示「取消归档」；所有图标入口 `aria-label`+`title`；不渲染溢出内容。宽/中/窄三档统一向 `EnvCapsulePopover`/Dialog 传入 `createdAt={instance.createdAt}`；增加 data-testid 供测试：`workflow-overflow-env-info`、`workflow-overflow-last-node-status`、`workflow-overflow-resource-unreleased`、`workflow-overflow-rename`、`workflow-view-toggle-compact`（紧凑环境触发器沿用既有 `env-capsule-trigger`，不新增 `workflow-env-compact-trigger`）。 | 提案 §5.2 设计点 5；PRD 功能点 4；§8.1 F3/F8；§8.2 D2/D3 |
| `apps/agent-web/src/components/workflow/WorkflowEnvInfoDialog.tsx` | **新增** | 工作流窄档菜单「环境信息」打开的受控 Dialog，复用 `EnvCapsulePopover` 导出的 `EnvInfoRows`，字段严格基于既有 `WorkflowInstanceData`：控制器/主机（`instance.controller?.name`）、工作目录（`instance.workingDirectory?.name`，label「工作目录」）、Worktree（`workflowWorktreePath`）、分支（`workflowWorktreeBranch`）、创建时间（`instance.createdAt`，三档统一传入）；**不展示实例级 Harness（`WorkflowInstanceData` 无实例级 `harnessType`，Harness 属节点级 `node.agentConfig`）**；`data-testid="workflow-env-dialog"`；不依赖 DropdownMenu 生命周期；与宽/中档 `EnvCapsulePopover` 字段集合完全一致、空值隐藏。 | 提案 §5.2 设计点 5；PRD 功能点 4；§8.2 D4 |
| `apps/agent-web/src/components/ui/env-capsule-popover.tsx` | 修改 | 导出 `EnvInfoRows`（或内部行组件）供工作流窄档 Dialog 复用（字段与宽/中档 Popover 同源）；增加可选 `iconOnly?: boolean` 与 `triggerTestId?: string`：**默认触发器继续使用 `data-testid="env-capsule-trigger"`**（既有 `WorkflowDetailRefactor`/`atelier-primitives` 兼容）；`iconOnly` 时仍复用 `env-capsule-trigger` 并附加 `data-variant="compact"`、`aria-label="环境信息"`/title + 图标；如确需独立 testid 可由调用方传 `triggerTestId` 但不改默认；Popover 内容字段（hostName/branch/cwd/cwdLabel/worktreePath/harnessType/createdAt 均有值才展示）不变，WorkflowTopBar 传 `createdAt` 三档一致；`createdAt` 在 `EnvInfoRows` 中统一格式化为 `new Date(createdAt).toLocaleString()` + `tabular-nums`（与 `SessionEnvInfoContent` 一致），不向用户展示原始 ISO 字符串。 | 提案 §5.2 设计点 5；§8.1 F6；§8.2 D4 |
| `apps/agent-web/src/components/workflow/SessionSidePanel.tsx` | 修改 | 在 `SheetHeader` 容器挂 `useContainerLayout`（测量抽屉头实际宽度）：节点标题 `min-w-0 truncate`，状态徽标 `shrink-0`；`layout === 'narrow'` 时「独立页面打开」渲染为图标 `<Link>`/按钮样式，`aria-label="独立页面打开"` + `title="独立页面打开"` + 保留 `ExternalLink` 图标与跳转 `href/href` 行为，增加 `data-testid="session-side-panel-open"`；wide/compact 保持文字 + 图标链接；抽屉内 `SessionView` 自身测量（去除 `key`/props 语义不变）。 | 提案 §5.2 设计点 5；PRD 功能点 5；§8.1 F4 |
| `apps/agent-web/src/components/MobileBackButton.tsx` | **零改动（回归）** | 移动端/所有入口既有行为保持；工作流顶部栏桌面窄容器可沿用 Activity Rail 导航，不新增第二返回语义。 | 提案 §1.3 / §5.2；§8.1 F3 |

#### 3.3.4 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/**` | **零改动** | 本需求仅 `agent-web` 会话/工作流顶部栏容器自适应；`admin-web` 无相关组件/共享 hook，不改布局、测试、GraphQL 生成物。 | 提案 §1.3；PRD §五 |

#### 3.3.5 文档同步（实现分支可选）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `docs/engineering/proposals/20270101-feat-session-header-container-responsive.md` | 修改（实现分支可选，纯文字） | 仅将 §5.2 设计点 3 首句「桌面器更多菜单」修正为「桌面端更多菜单」；不改语义/契约/章节。本节点不修改上游提案。 | 上游待确认 3；§8.2 D10 |
| `docs/product/draft/20270101-session-header-container-responsive.md` | 修改（实现分支可选，纯文字） | 仅微调 §3.5 `cliAttentionMessage` 中/窄档合并措辞与 D1 口径一致（以技术提案为准）；不改功能需求。本节点不修改上游 PRD。 | 上游待确认 1；§8.2 D1/D10 |
| `docs/engineering/plan/20270101-feat-session-header-container-responsive.md`、`docs/engineering/plan/20270101-feat-session-header-container-responsive-api-spec.md` | **新增（本节点）** | 本实现方案与独立 API 集成测试 spec；领域模型无影响说明齐全；不维护历史文档手工索引。 | 节点交付要求；`docs/engineering/plan/AGENTS.md`；`common-rules.md` |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无后端服务、镜像、端口、Secrets、K8s/Aspire manifest 参数变更；仅发布 `agent-web` 静态产物 | 提案 §1.3 / §6.2 |
| 环境变量 / 测试开关 / 依赖 | **零改动** | 不新增 `VITE_*`、服务端 env、Secret、端口、频道或测试开关；不新增第三方包/polyfill/状态库；`tests/api` 回归复用既有 env | 提案 §5.2 / §6.2；§8.2 D9 |
| 构建产物与缓存 | 按既有流程 | `pnpm --dir apps/agent-web run build` 生成新静态产物；沿用既有静态资源缓存/版本刷新策略；不新增 Service Worker/PWA；回滚见 §7.2 | 提案 §9.1；§8.2 D9 |
| 可观测性 | **零改动（实现口径约束）** | 不新增服务端日志字段/指标/trace/审计事件，不新增前端遥测/埋点；不直接 `console.*`；如确需调试信息仅经既有 `src/lib/logger.ts` 低频 `debug`，不记录会话标题/路径/分支等敏感上下文或高频 resize 日志 | 提案 §9.3；`common-rules.md` 日志与可观测性；§8.2 D11 |
| **QA/CI/前端运行环境前置（非仓库 manifest 变更）** | 环境补齐要求（无仓库文件改动） | `tests/browser`/`test:browser`（Vitest Browser Mode / Chromium headless）要求运行环境具备 `libglib2.0-0` 等 Chromium 系统库；当前 worker 容器缺 `libglib-2.0.so.0`，导致 `test:browser` 无法启动。**在 QA/CI 镜像或前端实现环境补齐系统依赖**（如 `pnpm --dir apps/agent-web exec playwright install-deps chromium` 或发行版包管理器安装 `libglib2.0-0` 等，记录基础设施补齐项）；`test:browser` 仅由前端实现节点与 QA 在具备依赖的环境执行，不要求后端零改动节点在缺库 worker 上运行，也不作为 API spec/后端节点门禁 | 本轮返工阻断 2；§8.1 F12；§8.2 D13 |
| **既有基线缺陷跟踪（不属本需求代码/部署变更）** | 独立基线修复 PR / 前端分支修复 | B1 `cloud-host` 生成物陈旧→独立基线修复 PR（`graphql:codegen`）；B2 `WorkflowsIndexPage.test.tsx:274` 跨年断言→前端实现分支（`apps/agent-web/**` 合法范围）；B4~B6 `tests/api` 三项既有失败（含 `0afb41f5` 生产回归）→独立基线/后端修复 PR；B3 Chromium 系统库→QA/CI/前端环境补齐。本 PR 不在零后端边界内修复 B1/B4~B6、不修改 `tests/api`/`servers`/`contracts`/生成物 | 本轮返工阻断 1/2/3；§8.1 F11~F13；§8.2 D9/D13 |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：纯逻辑/hook 为 L2 unit，真实 CSS 布局/容器宽度/溢出/复杂交互为 L2 browser（真实 Chromium），后端零改动走 L3 守卫与既有回归，L4 不新增用例但需同步受默认 1280px 视口影响的 8 个既有会话 E2E spec 宽视口基线并回归 workflow.spec。完整矩阵见 §5。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/__tests__/container-layout.test.ts` | **新增** | L2 unit：`resolveLayoutMetrics`/`resolveLayoutTier` 边界 1024/1023/640/639、any/none/非法/0/负数输入、`allowHorizontal` 仅 wide 为真、无论是宽/中/窄档或 dense 密度，`density` 仅在 `[1024, WIDE_DENSE_MAX)` 为 `dense` 且不影响 `tier`。 | 提案 §5.2 设计点 1/2/4；§8.2 D2/D3 |
| `apps/agent-web/src/hooks/__tests__/useContainerLayout.test.tsx` | **新增** | L2 unit：mock `ResizeObserver` + fake rAF：初始实测宽度优先于视口；`rAF` 合批只触发一次测量；仅在 `tier/allowHorizontal/density` 离散变化时 setState（逐像素宽度变化不重渲染）；卸载 disconnect/cancelAnimationFrame；`ResizeObserver` 缺失回退 `window.innerWidth` 并响应 resize；挂载后宽度变 0 保持上次有效档位；不读写 `visualViewport`、不调用 console。 | 提案 §5.2 设计点 1；§9.1；§8.2 D2 |
| `apps/agent-web/src/lib/__tests__/session-header-actions.test.ts` | **新增** | L2 unit：动作模型矩阵——三档 header/menu 归属；compact/narrow 菜单分组与顺序（pinned continue 仅 narrow 一次、meta/auxiliary/split/session）；compact continue 仅 header 不入菜单；同档无重复操作；空组/空分隔线不输出；compact/narrow 菜单不含 horizontal 与预设；`showSplitOptions` 移动端 false；移动端菜单不提供终端（`!isMobile`）；`authRequired=true` 不落 menu、false 落 meta 纯展示；`forkedFrom` 只读、`handedOffFrom` 可点击；已归档/关注摘要/模型徽标/nullable 字段隐藏规则；capability/readOnly/controllerOffline/hosted 门控派生结果不改。 | 提案 §5.2 设计点 2/3；PRD 功能点 2；§8.2 D5/D6/D7 |
| `apps/agent-web/src/components/session/__tests__/SessionEnvInfo.test.tsx` | **新增** | L2 unit：`SessionEnvInfoContent` 字段齐全（控制器/Harness/运行目录/Worktree/分支/创建时间）、空值隐藏、`worktreeBranch` 展示、分支胶囊收起后信息仍可达、长路径 `break-all`/左截断 title；`SessionEnvInfoDialog` 打开/关闭/Esc/关闭按钮、菜单关闭后仍存在（受控挂载）。 | 提案 §5.2 设计点 3；PRD 功能点 2/5；§8.2 D4 |
| `apps/agent-web/src/components/session/__tests__/SessionHeader.container.browser.test.tsx` | **新增** | L2 browser（真实 Chromium）：固定容器宽度 1440/1104/1024/896（抽屉常见）/768/640/639/360；**通过测试内 `ContainerWidthHost`（在固定宽度真实容器上调用 `useContainerLayout` 并把 `layout`/`denseWide={density==='dense' && measured}`/`wideEnoughForHorizontal={allowHorizontal}` 传入 `SessionHeader`，模拟 `SessionView` 根容器）驱动档位与溢出，避免直接把未传 `layout` 的 `<SessionHeader/>` 放进 896px `<div>` 却按 `window.innerWidth` 误回退 wide；独立 props 用例可显式注入 `layout`/`denseWide`**；模拟 `SessionSidePanel` 最大宽约 896 与 `SessionView` 根容器；断言档位、标题截断（含连续无空格超长标题）、`scrollWidth - clientWidth <= 1`；896px 容器呈现 compact；**1024px 且全操作与分支/环境/多状态标识同时启用**无溢出、标题保留可读截断空间、分支胶囊可收缩截断/末级隐藏且环境浮层可查看分支；宽档（1104/1440）完整工具栏与预设/左右分栏入口保持；各档只渲染当前档位 DOM（不靠 CSS 隐藏双份）；显式 `denseWide={false}`/省略 `denseWide` 时文字标签保持（jsdom 兼容语义）。 | 提案 §5.2 设计点 1/2/6；§8 测试策略；PRD 功能点 1/3 验收；上游待确认 2；§8.2 D3 |
| `apps/agent-web/src/components/session/__tests__/SessionHeader.menu.browser.test.tsx` | **新增** | L2 browser：compact（896/768）与 narrow（639/390/360）真实交互：更多菜单分组、中文名称/角标/禁用原因/加载态（继续中/归档中/分叉中/交接中/接管中/登出中/关闭中/删除中）；narrow 顶部「继续」仅一次执行/禁用原因；compact 顶栏「继续」不在菜单；`authRequired=true` 三档顶栏可交互认证（含 896 抽屉与 <640 容器完成认证、认证成功翻「已认证」并按档位落位/菜单关闭不卸载认证触发器）；narrow 菜单点击环境信息关闭菜单后受控 Dialog 仍打开/可关闭/切档内容不丢；分支在环境字段可达；分叉自无跳转、接力自点击回调（源不可读降级）；分屏菜单仅三项且切换 `chat/vertical`/实况，不含左右分栏/预设；只读/已结束/控制器离线/hosted/工作流节点门控在宽/中/窄一致；菜单键盘导航/Esc/焦点返回。 | 提案 §5.2 设计点 2/3；PRD 功能点 2/3/5；§8.2 D4/D5/D6/D7 |
| `apps/agent-web/src/components/session/__tests__/SessionView.container.browser.test.tsx` | **新增** | L2 browser：`SessionView` 包裹在 1440/896/800/639 宽容器；容器宽 ≥1024 显示左右分栏与四项预设顶栏入口；<1024 时 `data-split-mode` 对 `localStorage='horizontal'` 显示 vertical 且存储仍为 `horizontal`，菜单无 horizontal/预设、可切 chat/vertical；拉宽回 1104 自动恢复 `horizontal` 与入口；真实浏览器 `ResizeObserver` 跨阈值更新；侧边抽屉内（Sheet 896）渲染 compact/menu 操作可达；不产生额外 GraphQL 请求/轮询/SSE。 | 提案 §5.2 设计点 4；PRD 功能点 3；§8.2 D2 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowTopBar.container.browser.test.tsx` | **新增** | L2 browser：固定宽度 1440/1104/1024/896/768/639/390/360：名称弹性截断、进度与待审批常驻且可点击；实例资源按钮/图标+计数（`tabular-nums`）全档可达并打开抽屉；资源未释放宽/中档警示入口、窄档菜单明确警示项且点击开抽屉、不可静默消失；环境信息宽/中档胶囊/紧凑图标 Popover 与窄档菜单 Dialog 字段含控制器/工作目录/Worktree/分支/创建时间（三档统一传 `createdAt`，不含不存在的实例级 Harness；紧凑触发沿用 `env-capsule-trigger` + `data-variant="compact"`；`createdAt` 统一显示为本地化字符串而非原始 ISO，且使用 `tabular-nums`/`text-xs`）；重命名宽/中 icon、窄档菜单；桌面窄容器保留紧凑视图切换（画布/列表均可切换），移动端（`isMobile`）不渲染视图切换且 `WorkflowInstancePage` 仅列表；归档/取消归档/删除文案与行为；无空分组/无横向溢出。 | 提案 §5.2 设计点 5；PRD 功能点 4；§8.1 F3/F8；§8.2 D4 |
| `apps/agent-web/src/components/workflow/__tests__/SessionSidePanel.browser.test.tsx` | **新增** | L2 browser：Sheet 抽屉头在窄档（<640，如 390/500）显示「独立页面打开」图标入口但保留可访问名称 `独立页面打开`、title 与 `/sessions/:id` 跳转；宽/中档保留文字；节点名称长文本截断且不挤压缩放/状态/关闭按钮；无横向溢出。 | 提案 §5.2 设计点 5；PRD 功能点 5；§8.1 F4 |
| `apps/agent-web/src/__tests__/container-layout-standards.test.ts` | **新增** | L1 静态守卫：`SessionView.tsx` 不再以 `matchMedia('(min-width: 1024px)')` 作为左右分屏门控并接入 `useContainerLayout`；`SessionHeader.tsx` 无 `md:min-w-[10rem]`、标题含 `min-w-0`/`truncate`、按 `layout` 条件渲染（移除双份工具栏/菜单 `md:hidden`/`md:flex` 绑定宽度语义）；新文件无直接 `console.*`（白名单仅 `lib/logger.ts`）；`SessionEnvInfoContent`/Dialog 无 `dangerouslySetInnerHTML`；菜单分组不出现 horizontal/preset（模型单测覆盖为主，静态抽样兜底）。 | 提案 §5.2 设计点 1/2/6、§8 L1；`frontend-rules.md`；§8.2 D11 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx` | 修改（前端实现分支既有跨年基线修复） | `origin/main` 既有缺陷 B2（L265-274：`Date.now() - 5 * 60_000` 生成 `updatedAt` 却断言 `'2026'`，2027 年必败）归属前端实现分支（`apps/agent-web/**` 在合法 diff 清单内）：将硬编码 `expect.stringContaining('2026')` 改为按 `updatedAt` 动态派生年份或校验完整合法日期格式（与页面展示格式一致），保留其余时间/状态排序断言；不要求后端节点修改/卡点；修复后前端 `test:unit` 全绿 | 本轮返工阻断 2；§8.1 F12；§8.2 D13 |
| 既有 `SessionHeader.test.tsx`、`SessionHeader.mobile.test.tsx`、`SessionHeader.takeover-mobile.test.tsx`、`SessionHeader.app-preview.test.tsx`、`SessionHeader.presets.test.tsx`、`SessionHeader.review-records.test.tsx`、`SessionHeader.split.test.tsx` | 修改（基线同步） | **不得删除/跳过业务断言**：`T-SESS-H2` 改为断言按档位条件渲染（wide 仅 toolbar/desktop-more，无 overflow DOM；compact/narrow 仅 overflow，无 toolbar；移除「同批双锚点」旧口径）；所有 `点击 session-header-overflow` 的用例显式传 `layout="compact"` 或 `"narrow"`（按原意图，narrow 保留继续置顶/归档/登出/分屏/导出等全部断言；compact 补继续不在菜单/分屏在菜单）；`SessionHeader.mobile.test` 移动用例显式 `layout="narrow"`、桌面用例 `layout="wide"`；`takeover-mobile`/`app-preview` 窄屏用例显式 `layout="narrow"`；`SessionHeader.test.tsx:598` 的 `T-PTYW3`「移动端溢出菜单不提供终端」用例必须同步为 **`useIsMobile` mock 返回 `true` + `layout="narrow"`**（仅传 `layout="narrow"` 时 jsdom `isMobile=false`，非移动端窄档菜单按 D6 应包含终端，会导致旧用例失败），并新增桌面 `!isMobile` 下 `compact`/`narrow` 菜单包含 `overflow-terminal` 的正向断言；`denseWide` 默认 `false` 保证 `SessionHeader.takeover.test.tsx`/`SessionHeader.app-preview.test.tsx` 等默认 1024 jsdom 文字标签断言不改不改跳过即可通过；既有 env/胶囊、能力、继续、gate、fork/handoff、review、split 业务断言保留并按新落点补充。 | 提案 §8 L2；`common-rules.md` Test Pitfalls；§8.1 F7/F8 |
| 既有 `SessionHeader.app-preview.browser.test.tsx`、`SessionHeader.pty.browser.test.tsx`、`SessionHeader.takeover.browser.test.tsx`、`SessionHeader.env-capsule.browser.test.tsx` | 修改（基线同步） | 移动/窄屏用例中旧 `getByTestId('session-app-preview'/'session-terminal'/'session-terminal-takeover'/'session-checkpoints').not.toBeVisible()` 无法再定位「存在但 CSS 隐藏」的元素：改为 `queryByTestId(...)` 为 `null`（或 `expect.element(screen.getByTestId(...)).not.toBeInTheDocument()` 的等价物）并打开 overflow 菜单验证收纳项/执行；宽档用例保持可见与点击断言；env-capsule browser 增加 `worktreeBranch` 展示断言（可另落新文件中）。 | 提案 §8 L2；PRD 功能点 1/2；§8.1 F7 |
| 既有 `SessionView.split.test.tsx`、`SessionView.pty.test.tsx`、`SessionView.auth.test.tsx`、`SessionView.review.test.tsx`、`SessionView.appPreview.test.tsx`、`SessionView.takeover.test.tsx`、`SessionView.experience.test.tsx`、`SessionView.pty-cli.test.tsx` | 修改/回归验证 | `SessionView.split.test.tsx` 窄视口用例除 mock `matchMedia` 外同时设置 `window.innerWidth = 800`（或 `layout` 注入）使新容器回退路径进入 compact/narrow，保留 `data-split-mode=vertical` 且不改写 `localStorage` 断言；`SessionView.pty.test.tsx` 移动用例设置 `innerWidth = 390` 并显式恢复，保留移动端菜单不含终端断言；`SessionView.auth.test.tsx` 默认 1024 wide 验证桌面 more 登出零回归；`SessionView.review.test` 已按 `setViewport` 设置 innerWidth 保留 1280/375 用例；其余 mock `InputBox`/SessionHeader 的测试保留并按需补显式宽/窄容器断言；`SessionView.composerShared.browser.test.tsx` SessionSidePanel 用例回归通过（composer 行为不受影响）。 | 提案 §8 L2；§8.1 F7；§8.2 D2/D6 |
| 既有 `WorkflowTopBar.test.tsx`、`WorkflowTopBar.ux.test.tsx`、`WorkflowDetailRefactor.test.tsx`、`WorkflowInstancePage.test.tsx` | 修改/回归验证 | `WorkflowTopBar` 资源未释放断言不再要求 `hidden`/`sm:inline-flex` CSS 类（改为档位条件渲染与可见性/行为断言；默认 jsdom 1024 wide 仍可见可点击）；保留待审批、视图切换、计数口径、SessionSidePanel 文字链接、WorkflowInstancePage 全部业务用例；补充 compact/narrow 菜单项 unit 或交由新 browser 文件覆盖；移动端视图切换 only-list 用例补齐（可在 `WorkflowTopBar` 或 `WorkflowInstancePage` 测试中 mock `useIsMobile`/innerWidth=390）。 | 提案 §5.2 设计点 5；§8.1 F7/F8 |
| `tests/e2e/src/session-preview.spec.ts`、`session.spec.ts`、`session-status.spec.ts`、`session-mode-switch.spec.ts`、`session-acp-server.spec.ts`、`session-auth.spec.ts`、`session-archive.spec.ts`、`session-capabilities.spec.ts` | 修改（既有基线同步） | 因 Playwright 默认 `viewport 1280×720` + 展开 Rail(56)+Sidebar(280) 使会话主舞台约 944px 进入 compact，旧直接点击 `split-mode-horizontal`、`session-header-desktop-more`、`session-header-logout`、`session-header-close`、`session-header-delete`、`归档`/`取消归档`、`session-archived-badge`、`已认证` 顶栏徽标、`getByLabel('能力清单')` 的桌面流程改为在测试内显式 `await page.setViewportSize({ width: 1600, height: 900 })`（会话主舞台 1264px → wide，保持原桌面流程断言与语义）：`session-capabilities.spec.ts` 仅 `T-E31`/`T-E32` 桌面流程加宽以保持 `能力清单` 按钮断言，`T-E39` 继续保留 `390×844` 移动端用例与全部原断言不变；`session-preview.spec.ts` 的 `E2E-SPLIT2` 保持 800×700 窄视口断言 `split-mode-horizontal` 为 0 且无横向溢出；不得删除/跳过用例、不新增 E2E spec/用例、不扩大 `@smoke`；`session-pty-cli.spec.ts`/`session-terminal-takeover.spec.ts` 已设 1600×900 无需改；`workflow.spec.ts` 在 1280 compact 下 workflow 顶栏保留视图切换/更多菜单/实例资源图标，预期无需改，仅回归确认。 | 提案 §8 L3/L4；`frontend-testing-architecture.md` §6；`common-rules.md` Test Pitfalls；§8.1 F8；§8.2 D8 |
| 既有基线缺陷登记（不修改代码/测试/生成物） | 仅登记与跟踪（零 diff） | B1 `origin/main` 的 `contracts/cloud-host.graphql`（`containerKey`）已更新而 `apps/agent-web/src/graphql/generated/{schema,operations}.ts` 陈旧，`graphql:check` 基线失败 → 独立基线修复 PR（独立执行 `graphql:codegen`）；B3 当前 worker 缺 `libglib-2.0.so.0`，`test:browser` 需 QA/CI/前端环境补齐 `libglib2.0-0` 等 Chromium 系统库；B4 `workflow-instance-list.test.ts` `API-WCLP13` 索引正则 10 vs 11；B5 `workflow-pr-callback.test.ts` `T-PR6~T-PR18` 单 fake controller 槽位/无 heartbeat；B6 `workflow-resource-scope.test.ts` 受 `0afb41f5` 生产回归影响（`session.ts:666` / `workgroup/service.ts:596`）→ B4~B6 独立基线/后端修复 PR。本需求 PR 不修改 `contracts/**`、生成物、`servers/**`、`tests/api/**` 修复；API spec 按基线对照隔离并登记证据/追踪 | 本轮返工阻断 1/2/3；§8.1 F11~F13；§8.2 D9/D13 |
| `docs/engineering/plan/20270101-feat-session-header-container-responsive-api-spec.md` | **新增/修订（本节点）** | 独立 API 集成测试 spec（v1.1）：零契约/生成物/后端/部署/领域/`tests/api` 零 diff 守卫 + 表面契约守卫（含 `graphql:check` 基线对照放行 B1）+ 后端五子项目零改动 test/build + 既有 `tests/api` 基线隔离串行回归（登记 B4~B6 不修改）；明确前端 `lint`/`build`/`test:unit`/`test:browser` 归前端实现与 QA、不纳入后端节点门禁；允许 diff 清单包含 `apps/agent-web/**`（含 `WorkflowsIndexPage.test.tsx:274` 跨年修复）、8 个既有 E2E 基线文件、PRD/提案/计划文档；不新增/修改 `tests/api` 文件 | 节点要求；提案 §3.1/§8 L3；本轮返工阻断 1~3；§8.2 D9/D13 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 容器档位纯函数与动作模型 | `container-layout.test.ts` 边界/非法/密度；`session-header-actions.test.ts` 三档归属、菜单分组、无重复、继续/环境/来源/认证/分屏门控矩阵 | 新增 `lib/container-layout.ts`、`lib/session-header-actions.ts`；只实现当前断言所需分支 | 动作模型只吃派生布尔/计数，不读 DOM/React；分组输出为空即不生成分隔线；表驱动补全边界 |
| S2 容器测量 hook | `useContainerLayout.test.tsx` 初始实测优先、rAF 合批、只跨离散阈值 setState、卸载清理、无 ResizeObserver 回退、0 宽度保位、无 console | 新增 `hooks/useContainerLayout.ts`；mock ResizeObserver/rAF 驱动 | 区分 `measure` 与 `apply`；保留最后有效指标 ref；不依赖 `visualViewport`，不改根 CSS |
| S3 会话容器门控与偏好保护 | 先改 `SessionView.split.test.tsx` 窄视口 RED（innerWidth 800 时 `data-split-mode=vertical` 且存储仍 horizontal）；新增 `SessionView.container.browser.test.tsx` 对 896/1104 真实容器 | `SessionView` 接入 hook、删 matchMedia 门控、传 layout/denseWide/allowHorizontal；`effectiveSplitMode` 仅派生 | 保持 `handleSplitModeChange` 偏好写入不变；移除旧 matchMedia listener；SSE/深链/预设行为不回归 |
| S4 SessionHeader 三档/菜单/环境/认证 | 先改 `SessionHeader.test.tsx` `T-SESS-H2`/overflow 用例为档位断言 RED；新增 `SessionEnvInfo.test.tsx`、`SessionHeader.menu.browser.test.tsx`、`SessionHeader.container.browser.test.tsx`（含 1024 满载 RED） | 新增 `SessionHeaderMenu`/`SessionEnvInfoContent`/`SessionEnvInfoDialog`；改造 `SessionHeader` 条件渲染/矩阵/受控状态；`SessionAuthPopover` 抽纯展示徽标 | 不改门控/文案/禁用原因/加载态；宽档完整工具栏与桌面 more 保持；紧宽密度仅在 wide 内部、不影响档位与持久化 |
| S5 WorkflowTopBar/SessionSidePanel | 先改 `WorkflowTopBar.test.tsx` 旧 CSS 类断言并新增 `WorkflowTopBar.container.browser.test.tsx`、`SessionSidePanel.browser.test.tsx`；补移动端 only-list | 修改 `WorkflowTopBar`/`SessionSidePanel`，扩展 `EnvCapsulePopover` 紧凑触发/导出内容并新增 `WorkflowEnvInfoDialog` | `isMobile` 仅保留设备语义（移动端视图切换隐藏）；桌面窄容器保留紧凑视图切换；实例资源/警示入口全档可达 |
| S6 QA/API/上线 | 前端/QA：8 个既有 E2E spec 在 1280 默认视口下先暴露失败，按 D8 加宽视口后 GREEN；`WorkflowsIndexPage.test.tsx:274` 跨年断言先 RED→按动态年份/完整日期修复 GREEN；`test:browser` 在补齐 `libglib2.0-0` 等 Chromium 系统依赖的 QA/CI/前端环境先建立基线；后端：API spec G1/G2 静态/表面契约守卫与 G4 五子项目回归先建立基线并登记既有失败 B1/B4~B6，G3 基线隔离回归预期仅非登记套件 GREEN | 前端实现/QA 执行 L1/L2 全量（含 `test:unit` 跨年修复、`test:browser` 系统依赖环境、L1 静态守卫、8 E2E 基线同步）；`graphql:check` 在独立基线 PR 合入后硬绿；后端零改动节点仅执行 G1/G2/G4 与 G3 基线隔离回归 | 不放宽/删除/跳过断言、不新增 E2E 用例或 `@smoke`、不修改后端/契约/生成物/`tests/api` 掩盖基线；前后端门禁不互相卡点；真机/浏览器人工验收按 §5 执行；基线缺陷按 D13 归属独立跟踪 |

### 4.2 DDD 与领域模型同步落点

- **领域模型无影响**：本次仅 `agent-web` 呈现层容器测量、操作收纳与既有分屏门控派生，不新增/修改领域概念、术语、上下文边界、聚合、实体字段、状态机、领域事件、持久化字段或权限/多租户规则；`docs/knowledges/domain/**`（含 `50-会话与交互/00-上下文概览.md`、`60-工作流/` 等）保持现状；PRD §六、提案头部、本计划与 API spec 均声明无影响及理由。
- **Domain Model Sync 记录**：若实现期发现代码事实与领域模型文档不一致（如会话只读、工作流节点会话入口门控），以代码为准回写修正并在 PR 说明，不借此扩展业务语义。
- **DDD 模块边界落点**：
  - `container-layout` 是深模块纯函数：只接收宽度、输出离散档位/allowHorizontal/密度，隐藏阈值与边界；调用方不重复推导 1024/640。
  - `useContainerLayout` 是浏览器 API 适配器：封装 `ResizeObserver`/rAF/回退/清理，向 `SessionView`、`WorkflowTopBar`、`SessionSidePanel` 提供单一测量来源；不承载业务。
  - `session-header-actions` 是操作优先级的唯一模型：隐藏「哪个档位放哪里、重复判定、空组裁剪」；`SessionHeader`/`SessionHeaderMenu` 只做渲染与回调；`SessionHeader` 业务门控仍由既有 props/能力/状态派生，模型不新造权限。
  - `SessionEnvInfoContent`/Dialog 与 `EnvCapsulePopover` 的 `EnvInfoRows` 共享同一字段事实，避免环境信息在两处漂移；不增加请求/字段。
  - `SessionView` 仍为会话业务编排边界（GraphQL/SSE/分屏 store/评审/终端），仅替换宽度事实来源；`WorkflowTopBar` 保持既有回调边界（onOpenRename/onOpenInspector/onOpenPendingApproval/onArchive/onOpenDelete/onViewModeChange），不直接读服务端或 store。

## 5. 测试矩阵

| 层级 | 范围与测试文件/用例 | 断言要点 | 命令与准入 |
|---|---|---|---|
| **L1 静态契约/守卫（前端/QA 执行）** | `apps/agent-web` `graphql:check`（基线 B1 独立修复后硬绿；过渡期零 diff + 与 `origin/main` 失败签名一致）；新增 `src/__tests__/container-layout-standards.test.ts`；既有 `src/__tests__/ui-ux-standards.test.ts`、`src/__tests__/viewport-standards.test.ts` 回归；`WorkflowsIndexPage.test.tsx` 跨年断言修复后纳入 unit | GraphQL 契约/生成物零 diff（不修基线 `cloud-host` 陈旧）；`SessionView` 无 `matchMedia('(min-width: 1024px)')` 左右分屏门控并接入 `useContainerLayout`；`SessionHeader` 无 `md:min-w-[10rem]`、标题 `min-w-0 flex-1 truncate`、无按视口断点同时渲染双份工具栏/菜单；新代码无直接 `console.*`（白名单仅 `lib/logger.ts`）、无 `visualViewport` 第二消费者、无 `<12px` 微字号/硬编码色/裸语义文字色/嵌套卡片/原生 Emoji；环境内容无 `dangerouslySetInnerHTML`；**本层不纳入 API-SHC-G4/后端节点卡点** | `pnpm --dir apps/agent-web run lint && build && test:unit`（前端/QA 环境）；`graphql:check` 基线 B1 处理见 §8.2 D13；零后端/契约 diff 另见 API-SHC-G1；前端门禁不用于阻塞后端节点 |
| **L2 单元（jsdom，前端/QA 执行）** | `lib/__tests__/container-layout.test.ts`（T-SHC-CL1~8）、`hooks/__tests__/useContainerLayout.test.tsx`（T-SHC-HK1~8）、`lib/__tests__/session-header-actions.test.ts`（T-SHC-AM1~12）、`components/session/__tests__/SessionEnvInfo.test.tsx`（T-SHC-ENV1~6）、修复后的 `pages/__tests__/WorkflowsIndexPage.test.tsx`（跨年断言）；修改后的 `SessionHeader*.test.tsx`、`SessionView.split.test.tsx`、`SessionView.pty.test.tsx`、`WorkflowTopBar.test.tsx` 等 | 阈值 1024/1023/640/639/0/NaN；`allowHorizontal` 仅 wide；密度不改变档位；hook 实测优先/回退 innerWidth(`measured=false`)/逐像素不重渲染/0 宽度保位/卸载清理/无 console；动作模型三档矩阵、继续仅在 compact 顶栏与 narrow 置顶一次、菜单无重复、空组无分隔、分屏仅 chat/vertical/live、无 horizontal/preset、移动端无终端入口/无精简分屏变化、认证/来源/归档/关注/模型/门控规则；环境字段含 `worktreeBranch`（会话）/工作流字段含控制器/工作目录/Worktree/分支/创建时间且格式化为本地字符串、`tabular-nums`、无实例级 Harness；`SessionHeader.test.tsx` `T-PTYW3` 移动端用例按 `useIsMobile=true` + `layout="narrow"` 同步并补桌面窄档 `overflow-terminal` 正向断言；`denseWide` 省略默认 `false`；`WorkflowsIndexPage.test.tsx` 不再硬编码年份；旧测试显式档位后业务断言（继续/能力/gate/fork/handoff/review/archive/env/split）全部保留 | `pnpm --dir apps/agent-web run test:unit`（前端/QA 环境，含 L1 守卫与 `WorkflowsIndexPage` 修复）；`pnpm --dir apps/agent-web run lint`；jsdom 仅测纯逻辑/hook/组件门控，不伪造 `scrollWidth`；ResizeObserver/rAF fake 在 afterEach 恢复；**不纳入 API-SHC-G4/后端节点卡点** |
| **L2 真实浏览器（Vitest Browser Mode/Chromium，前端/QA 执行）** | 新增 `SessionHeader.container.browser.test.tsx`（T-SHC-B1~14）、`SessionHeader.menu.browser.test.tsx`（T-SHC-B15~30）、`SessionView.container.browser.test.tsx`（T-SHC-B31~38）、`WorkflowTopBar.container.browser.test.tsx`（T-SHC-B39~52）、`SessionSidePanel.browser.test.tsx`（T-SHC-B53~55）；修改后的 `SessionHeader.app-preview/pty/takeover/env-capsule.browser.test.tsx`、`SessionView.composerShared.browser.test.tsx` 回归 | 真实宽度容器 1440/1104/1024/896/768/640/639/390/360：`ContainerWidthHost` + `useContainerLayout` 驱动（或显式 props）；标题截断/长无空格文本、`expectNoHorizontalOverflow` 容器断言；**1024px 全操作+多状态+分支/环境满载**无溢出且标题可读、分支末级可隐藏但环境浮层含分支；896 抽屉 compact；三档只渲染当前 DOM；菜单分组/禁用/加载/角标/键盘/Esc/焦点返回；narrow 继续置顶唯一；认证 896 与 <640 可完成且不随菜单关闭卸载；narrow 菜单环境信息 → 独立受控 Dialog 存活/可关闭/切档不丢；分叉自只读无跳转/接力自可跳转/源不可读降级；分屏偏好 horizontal 在 800 容器回落 vertical 且 localStorage 不改，拉宽 1104 恢复与预设入口回归；workflow 名称/进度/待审批/资源图标计数全档、警示入口（宽中胶囊/图标、窄菜单明确项）可开抽屉、视图切换桌面窄容器可用/移动端仅列表、无空组/无溢出；SessionSidePanel 窄档独立页入口图标 + 可访问名/title/href、节点名截断 | `pnpm --dir apps/agent-web run test:browser`（**仅在前端/QA/CI 且已补齐 `libglib2.0-0` 等 Chromium 系统依赖的环境执行**；当前 worker 缺 `libglib-2.0.so.0` 属环境前置 B3，不属 API/后端节点门禁）；Mock 对齐 L1 生成类型；使用 `expect.element`/`expect.poll`/rAF，禁止 `waitForTimeout`；容器测试真实 div 宽度/真实 CSS，不在 jsdom 伪造布局；每个用例后清理 localStorage/DOM style/ResizeObserver mock |
| **L3 后端 API 集成（后端零改动节点执行；不含前端门禁）** | **不新增/修改 `tests/api` 文件**；按 [[20270101-feat-session-header-container-responsive-api-spec.md]] 执行 API-SHC-G1~G4：静态零 diff（契约/生成物/后端/部署/领域/`tests/api`）、会话/工作流表面契约守卫（`graphql:check` 基线对照 B1）、后端五子项目零改动 test/build（G4）、既有会话/工作流相关 `tests/api` 基线隔离串行回归（G3 登记 B4~B6）；前端 `lint`/`build`/`test:unit`/`test:browser` 不纳入本层/后端卡点（归前端与 QA §4.5） | `contracts/**`、生成物、五子项目生产代码、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 零 diff；既有会话/工作流字段与 mutation/错误码语义未增删改；`graphql:check` 过渡期失败签名与 `origin/main` 一致（仅既有 `cloud-host` drift），基线 PR 合入后硬绿；除 B4~B6 登记基线失败外既有会话/工作流套件 100% 全绿、零本 PR 新增失败，B4~B6 记录基线复现与独立修复追踪；不修改后端/契约/生成物/`tests/api`，不将前端缺 `libglib2.0-0` 或 `WorkflowsIndexPage` 跨年断言作为后端节点失败 | 后端五子项目 `test`/`build`；仅 Aspire 编排；`tests/api` 串行且禁止与 `tests/e2e` 并行；不新增 skip/放宽断言；登记基线失败独立跟踪；`graphql:check` 基线对照见 API-SHC-G2 |
| **L4 全栈 E2E** | **不新增 spec/用例、不扩大 `@smoke`**；同步 8 个会话既有 spec 宽视口基线（`session-preview.spec.ts`、`session.spec.ts`、`session-status.spec.ts`、`session-mode-switch.spec.ts`、`session-acp-server.spec.ts`、`session-auth.spec.ts`、`session-archive.spec.ts`、`session-capabilities.spec.ts`；其中 `session-capabilities.spec.ts` 仅 `T-E31`/`T-E32` 加宽，`T-E39` 保持 390×844）；`workflow.spec.ts` 回归验证；已 1600 的 `session-pty-cli.spec.ts`/`session-terminal-takeover.spec.ts` 零改动 | 受影响桌面流程在测试内设 `1600×900`（主舞台 1264 wide）保持原桌面工具栏/分屏/归档/删除/认证/能力清单断言（`session-capabilities` 的 `T-E31`/`T-E32` 仅加宽，其余用例尤其 `T-E39` 保留 390×844）；`E2E-SPLIT2` 保持 800×700 断言无左右入口且无横向溢出；所有既有行为断言与数据流保留，不删除/不跳过、不新增用例、不扩 `@smoke`；`workflow.spec.ts` 1280 compact 下删除（更多菜单）与视图切换（紧凑控件）通过 | 在独立服务环境按 `tests/e2e` 脚本回归受影响 spec；不与 `tests/api` 并行同一套服务；禁止 `waitForTimeout` 同步 |
| **真机/人工验收** | 桌面 Chrome/Safari/Firefox（1440/1280/1024/900/768/640/360 宽度、抽屉开关、侧栏展开/收起、100%/200% 缩放）；iOS Safari/Android Chrome 移动会话页 | 侧栏展开 1280 主舞台 944 为 compact；1440 或侧栏收起主舞台 ≥1024 为 wide；896 抽屉 compact 无裁切；1024 满载无横向滚动/重叠/裁切；超长标题/连续无空格单行截断可改/完整标题可达；窄窗口工作流名称/进度/待审批/警示/资源入口可达；键盘 Tab/Enter/Esc/焦点返回与读屏名称完整；移动端返回/全屏评审/精简分屏/安全区/输入区零回归；无微字号/硬编码色/中英混杂 | 发布前人工核对记录附 PR；不依赖新增生产埋点 |

> 测试纪律：受条件渲染/默认宽度影响的旧断言必须同步更新为目标行为与显式档位断言，**禁止删除、跳过、标记 todo 或加白名单**；业务门控/禁用原因/加载态/文案断言保持；Browser 不使用 jsdom 伪造 `scrollWidth`，Mock 数据对齐 GraphQL 生成类型；`ResizeObserver`/rAF fake 与容器样式在 `afterEach` 清理；新增组件遵守 `ui-ux-standards.md`（≥12px、语义 Token、中文文案、`tabular-nums`、无原生 Emoji）。

## 6. 数据模型与迁移执行顺序

### 6.1 数据/契约/运行态映射

| 对象 | 本次改动 | 说明 |
|---|---|---|
| MongoDB 集合/字段/索引/迁移脚本 | **无** | 无新增/修改/删除集合、字段、枚举、索引、迁移编号或数据回填；`servers/**` 零改动。 |
| GraphQL/OpenAPI/AsyncAPI/内部接口/错误码/事件 | **无** | `contracts/**` 与前端生成物零 diff；`origin/main` 的 `contracts/cloud-host.graphql`（`containerKey`）vs 陈旧生成物属既有基线缺陷 B1（归独立基线修复 PR），本 PR 不在生成物/契约值域修复；过渡期 `graphql:check` 按基线对照（零 diff + 失败签名与 `origin/main` 一致）放行，基线 PR 合入后硬绿；环境信息补充的 `worktreeBranch`/工作流 `createdAt` 复用既有字段，不新增查询/字段/请求。 |
| Redis/Apollo 规范化缓存/轮询/SSE | **无** | 不改缓存键/失效/轮询节奏、不新增请求或事件；档位切换纯本地呈现状态，不触发网络请求/写操作；会话消息流不因档位切换重挂载或重新订阅。 |
| `localStorage` 分屏/布局偏好（`session-split-mode:<sessionId>`、`zag:workbench-layout:v1` 等） | **schema/默认值/读写语义不变** | 容器宽度不足时 `horizontal -> vertical` 仅派生呈现，不调用 `setSplitMode`/不改写 layout store；宽度恢复自动按原偏好呈现；档位/密度/环境面板/菜单开关均不持久化。 |
| 组件内存呈现状态 | 新增临时运行态，不持久化 | `LayoutMetrics`（tier/allowHorizontal/density）、`envInfoOpen`、菜单开关、workflow narrow menu 状态；卸载/刷新重置；不跨用户/会话/设备同步。 |
| 领域模型文档 | **无改动** | 无影响；不更新 `docs/knowledges/domain/**`。 |

### 6.2 迁移与执行顺序

```mermaid
flowchart LR
    A["1. Phase 0 基线<br/>contracts/generated/servers 零 diff<br/>graphql:check/build + 旧测试基线分类"] --> B["2. Phase 1 纯逻辑与测量<br/>container-layout + session-header-actions + useContainerLayout"]
    B --> C["3. Phase 2 会话容器门控<br/>SessionView allowHorizontal + 偏好只读回落"]
    C --> D["4. Phase 3 SessionHeader 三档/菜单/环境/认证<br/>1024 满载 browser 校核 + 紧宽兜底"]
    D --> E["5. Phase 4 WorkflowTopBar / SessionSidePanel<br/>档位/警示/资源/视图切换/抽屉头"]
    E --> F["6. Phase 5 门禁与回归<br/>前端/QA：L1/L2 全绿 + 8 个既有 E2E 基线同步 + WorkflowsIndexPage 修复 + Chromium libglib 环境<br/>后端：API spec G1/G2/G4 + G3 基线隔离回归"]
    F --> G["7. 发布 agent-web 静态产物（无 migration/后端发布）<br/>按 §7.1 冒烟"]
    G --> H["8. 回滚（如需要）<br/>切回上一版 agent-web 静态产物，无数据/迁移/配置回退"]
```

1. **无 migration 新增/执行**：无数据库/缓存/索引/数据回填；不执行任何迁移脚本或 `syncIndexes`。
2. **无契约发布顺序**：`contracts/**` 零 diff，无 codegen 变更；先合入前端实现、L1/L2 测试、E2E 基线同步与文档，再按既有静态产物流程发布 `agent-web`。
3. **运行态初始化顺序**：`SessionView`/`WorkflowTopBar`/`SessionSidePanel` 挂载后先以实测容器宽度或视口回退解析档位；`SessionHeader` 由父容器传入 `layout`（独立使用时以视口回退），无首帧空白/错误持久化；环境信息 Dialog 在菜单关闭后继续由 `SessionHeader` 受控状态持有；切档只重排呈现，不重置分屏偏好/输入草稿/布局 store。
4. **缓存刷新与回滚**：沿用既有静态资源版本/缓存失效策略；若发布后出现档位/菜单/环境面板/工作流顶栏异常，切回上一版 `agent-web` 静态产物即可，运行态内存状态随刷新重置，无服务端残留。

## 7. 上线单

### 7.1 发布步骤（仅 `agent-web` 静态产物；无后端/数据发布）

1. **发布前准备**：
   - 确认 diff 范围仅含 `apps/agent-web/**`（含 `WorkflowsIndexPage.test.tsx:274` 跨年断言修复 B2）、受默认 1280px 视口影响的 8 个既有会话 E2E spec 宽视口基线同步（`tests/e2e/src/{session-preview,session,session-status,session-mode-switch,session-acp-server,session-auth,session-archive,session-capabilities}.spec.ts`，仅桌面流程加宽视口/保留原断言，`session-capabilities` 仅 `T-E31`/`T-E32` 加宽且 `T-E39` 保留 390×844，不新增用例）、`docs/product/draft/20270101-session-header-container-responsive.md`、`docs/engineering/proposals/20270101-feat-session-header-container-responsive.md`（既有上游文档；可选笔误修正）、`docs/engineering/plan/20270101-feat-session-header-container-responsive*.md`；确认 `contracts/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/src/graphql/generated/**`、五子项目（`servers/**`、`packages/agent-controller/**`）、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 零 diff，且未新增 E2E spec/未扩大 `@smoke`/未新增或修改 `tests/api` 文件；登记既有基线缺陷 B1/B3/B4~B6（§8.1 F11~F13）与独立修复追踪，不把其混入本 PR diff。
   - **门禁按节点分权（不互相卡点）**：**后端零改动实现节点**执行独立 API spec API-SHC-G1（静态零 diff，含 `tests/api/**`/后端/契约/生成物/部署/领域）+ API-SHC-G2（表面契约守卫；B1 未合入前以本分支零 diff + `graphql:check` 失败签名与 `origin/main` 完全一致放行，B1 独立基线 PR 合入后要求 `graphql:check` 硬绿）+ API-SHC-G4（后端五子项目既有 `test`/`build` 全绿）+ API-SHC-G3（既有 `tests/api` 会话/工作流相关套件串行回归；除登记基线失败 B4~B6 外 100% 全绿、零本 PR 新增失败，B4~B6 记录基线复现证据与独立修复追踪；不修改 `servers/**`/`tests/api/**`）；**前端实现节点与 QA/CI 环境**执行 `apps/agent-web` `lint`、`build`、`test:unit`（含修复后的 `WorkflowsIndexPage.test.tsx` 跨年断言）、`test:browser`（须在已补齐 `libglib2.0-0` 等 Chromium 系统依赖的 QA/CI/前端环境执行；当前 worker 缺 `libglib-2.0.so.0` 属环境前置 B3，由环境补齐并记录，不在缺库 worker 运行并据此卡后端节点）、L1 静态守卫与前端 L2 全量，以及 8 个既有 E2E 基线同步在独立环境回归（不新增用例/@smoke）；`graphql:check` 在 B1 独立基线修复 PR 合入后恢复硬绿（合入前前端/QA 保留基线对照记录）。
   - 人工核对：896px 抽屉标题栏 compact、1280 展开侧栏主舞台 944px compact、1440/侧栏收起 ≥1024 wide 对照；1024px 全操作满载无横向溢出（`scrollWidth - clientWidth <= 1`）；窄档菜单无重复入口、继续仅置顶一次、环境信息 Dialog 脱离菜单生命周期、认证入口三档可交互；工作流窄档资源未释放警示可达、实例资源入口/角标全档可达、桌面窄容器可切画布/列表、移动端仅列表；无微字号/硬编码色/直接 `console.*`。
2. **发布 `agent-web` 静态产物**：
   - 按既有前端构建发布流程部署 `agent-web` 新产物（如使用前端镜像，按既有镜像构建流程更新）；不重启/重建后端服务、控制器、cloud-controller、worker/archiver，不涉及数据库/缓存/迁移/环境变量。
   - 上线冒烟矩阵（桌面 Chrome + iOS Safari/Android Chrome 设备模拟或真机）：
     - **会话标题栏分档**：普通会话页 1440（侧栏展开主舞台 1104 或侧栏收起）wide 完整工具栏；侧栏展开 1280（主舞台 944）compact；工作流节点抽屉（Sheet 最大 896）compact；缩窄窗口至 768/640/<640 自动降级，无横向溢出/按钮裁切；超长无空格标题单行截断可改名/查看完整标题。
     - **核心操作与菜单**：compact 顶栏标题/状态/未登录（如有）/环境图标/继续（如有）/更多操作完整；narrow 顶栏仅返回（移动端）/标题/状态/未登录（如有）/接管中紧凑图标/更多操作，窄档「继续」菜单顶部唯一；菜单动作（终端/接管/能力/应用预览/轮次快照/Git/评审/分叉/交接/导出/归档/关闭/删除/登出）执行结果、角标、禁用原因、加载态与宽档一致；菜单键盘操作/Esc/焦点返回。
     - **元信息与认证**：compact 环境图标 Popover 展示控制器/Harness/运行目录/Worktree/分支/创建时间；narrow 菜单环境项打开独立受控面板，菜单关闭后仍可读可关，切档内容不丢；分支胶囊收起后分支仍可达；分叉自只读无跳转/源不可读降级「分叉自 会话」，接力自可点击回跳；未登录（authRequired=true）在 896 抽屉与 <640 容器均可点击/键盘打开认证并完成，认证成功翻「已认证」；已认证/已归档/关注摘要按档位落位。
     - **分屏与偏好**：<1024 时左右分栏/布局预设入口不展示（菜单亦无），已保存 horizontal 偏好自动以上下分栏呈现且刷新/localStorage 仍保持 horizontal；拉宽到 ≥1024 自动恢复左右分栏与预设入口；compact/narrow 菜单可切仅会话/上下分栏/实况跟随；宽档行为不变；移动端精简分屏/全屏评审/安全区不变。
     - **工作流顶部栏与抽屉头**：约 768–1024 窗口名称/进度/待审批清晰、待审批始终可见可点；最近节点状态/环境/重命名/归档/删除在窄档菜单可达；实例资源入口与计数角标三档可达打开抽屉；资源未释放警示宽中档胶囊/图标、窄档菜单明确警示项且可打开抽屉；桌面窄容器可切画布/列表、移动端仅列表；节点抽屉头窄档独立页面打开图标可访问名称/跳转，节点名截断不挤压。
     - **回归/可观测**：宽屏桌面与移动端会话、Bot/工作组/工作流详情既有交互/只读/离线/节点会话门控无回归；GraphQL 请求/轮询节奏/SSE 订阅与发布前一致（无新增请求）；无直接 `console.*` 新输出/无新增遥测；无白屏/崩溃。
3. **观察与归档**：发布后 24h 关注 §7.3；更新 PR 与验收记录；无需后端变更单/迁移执行单。

### 7.2 回滚方案

| 场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| 发布后档位判定/标题截断/菜单收纳/环境面板/认证入口/工作流顶部栏布局或交互异常，或宽屏/移动端既有交互回归 | 立即切回上一版 `agent-web` 静态产物（或前端镜像/静态资源版本回退），刷新用户浏览器缓存/强制刷新验证；无需后端、数据库、缓存或配置操作 | 无契约/数据/环境变量/迁移变更，回滚即时；浏览器仅保留运行态内存状态，刷新重置；分屏/布局 localStorage schema 未变不丢失；既有会话/工作流结果由后端持久化/状态机保留，不依赖前端回滚 |
| 仅窄宽满载/边界档位（1024 紧边界/抽屉）出现局部溢出或控件不可用 | 先切回上一版 `agent-web` 静态产物；若需快速缓解但无法立即回滚，可仅回退 `SessionHeader`/`SessionView` 的 width 门控到上一版本（恢复视口断点）并保留其它改动，再按修复版本发布 | 回退后 1024 抽屉可能恢复旧拥挤问题但不影响业务执行；需记录复现宽度、浏览器版本与 DOM 证据 |
| 仅工作流顶部栏窄档异常 | 同上切回上一版静态产物；若需局部缓解可仅回退 `WorkflowTopBar` 改动并保留会话标题栏修复，再按修复版本发布 | 无数据风险；既有资源抽屉/视图切换/归档删除功能由后端保留 |
| L1 静态守卫或 L2 unit/browser 红灯 | 不发布；在分支修复实现/更新断言与夹具，禁止放宽守卫白名单或跳过失败用例；若发现方案实质问题按工作流规则 `rejectCurrentNode` 打回上游评审 | 发布前门禁问题不进入生产；不修改后端生产代码或契约掩盖前端问题 |

### 7.3 监控告警

- **无新增后端日志字段/指标/告警规则，无前端生产遥测/埋点**；沿用既有观测（`contracts/observability.md`、`apps/agent-web/src/lib/logger.ts` 开发期/显式级别输出、生产默认静默）与发布后人工冒烟：
- **既有基线缺陷不纳入本次发布回归判定**：B1（`cloud-host` 生成物陈旧）、B4~B6（`tests/api` 三项既有失败含 `0afb41f5` 生产回归）、B3（worker 缺 `libglib-2.0.so.0`）均为 `origin/main` 既有/环境前置并在本轮登记跟踪，分别由独立基线修复 PR/独立后端修复 PR/QA CI 环境补齐；发布验收以「非登记项零新增失败 + 前端/QA 门禁在具备依赖环境全绿 + B2 已在前端修复」为准，不得把既有基线失败或环境缺库当作本次发布引入的回归，亦不得以放宽守卫/修改后端掩盖。
  - **后端/接口指标零变化**：GraphQL 请求量、错误率、延迟与发布前基线一致；不新增请求/轮询/缓存键/SSE 订阅；`agent-api` 会话/工作流/资源查询无异常波动（因前端改动不触发新调用）。
  - **前端错误反馈**：不新增 `console.*`；`useContainerLayout` 测量异常静默降级到视口回退，不抛白屏；上线后无新增前端崩溃/白屏/错误上报（如有）。
  - **体验指标（人工/验收）**：896 抽屉/1280 窄窗口/1024 满载无横向溢出与裁切；compact/narrow 所有原操作在菜单可达且语义一致；环境信息含分支可读且窄档面板不随菜单消失；认证入口三档可交互；分屏偏好回落不改写且恢复；工作流窄档待审批/警示/资源入口可达；移动端既有行为零回归。
  - **隐私口径**：任何诊断日志不得包含会话标题、运行目录、分支、令牌、headers 或 DOM 文本；不得记录高频 resize/scroll 事件日志。
  - **告警阈值**：本需求不新增告警；沿用既有 5xx/GraphQL 错误率/接口延迟/会话与工作流既有告警；发布窗口内如后端错误率/延迟异常，先确认是否与前端发布相关（预期零相关），必要时按 §7.2 回滚 `agent-web` 产物。

### 7.4 环境变量清单

| 变量 | 所属 | 改动 | 说明 |
|---|---|---|---|
| 无新增/修改/删除环境变量 | `agent-web` / 全部后端与控制器 / 部署 | — | 不新增 `VITE_*`、服务端 env、Secret、端口、频道或测试开关；测试复用既有 `pnpm` 脚本与 `tests/api` 环境变量（`API_URL`/`ADMIN_API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL` 等按既有套件需要）；无新依赖包/manifest/Aspire 参数变更 |
| 无异步/服务端配置发布项 | — | — | 档位/密度/环境面板/菜单均为前端运行态，不改 `index.html` viewport meta、根级 CSS 变量、`interactive-widget` 或 PWA 配置 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `apps/agent-web/src/components/session/SessionHeader.tsx`：根 `h-[52px] md:h-12`；标题 `md:min-w-[10rem]`（334）；左侧固定 `shrink-0` 状态/分支/胶囊簇与附加标识（358-522）；桌面工具栏 `hidden ... md:flex`（748）与移动端溢出菜单 `md:hidden`（525）双份 DOM 同时按 CSS 断点显示；溢出菜单当前无「终端」项、无环境信息项、「继续」位于底部会话级区（723-733）且未置顶、分屏菜单含左右分栏/预设（616-677）；桌面 more 仅登出/关闭/删除（1093-1142）；`useIsMobile` 来自 `useIsMobile()` 视口 `<768`（182）；环境 Popover 字段无 `worktreeBranch`（482-519）；认证 `SessionAuthPopover` 仅 `authMethods` 非空渲染（427-435）；`showSplitOptions = ... && !isMobile`（207）；`showTerminal/showTakeover` 门控（209-210）。 | 按 §3.3.2 条件渲染三档、补环境分支字段/窄档受控 Dialog/菜单分组与继续置顶/终端入口（非移动端）/移除双份 DOM；保留既有文案、testid、禁用原因、加载态与全部门控；`MobileBackButton` 现有逻辑保持。 |
| F2 | `SessionView.tsx`：`wideEnoughForHorizontal` 初始/监听 `window.matchMedia('(min-width: 1024px)')`（454-456、723-729）；`effectiveSplitMode` 在 horizontal 且不足时回落 vertical 且不改写 localStorage（830-831）；`handleSplitModeChange` 写 `setSplitMode`（791-800）；根容器 `session-split-root`（2733-2737）是测量宿主；共享入口 `SessionPage/BotChatPage/WorkgroupPage/SessionSidePanel` 均渲染 `SessionView`；`useIsMobile` 用于移动端评审全屏/分屏与 header 返回（572、655 等）。 | 按 §3.3.2 根容器接入 `useContainerLayout`，删除 matchMedia 宽度门控，传 `layout/denseWide/wideEnoughForHorizontal`；偏好派生不改写；`useIsMobile` 继续只承担设备形态/navigation 语义；共享入口零改动继承。 |
| F3 | `WorkflowTopBar.tsx`：单行 `h-12`；名称 `max-w-[40%] md:max-w-md`（86）；重命名 icon（89-97）；进度（99-110）；待审批（112-125）；最近节点状态仅 `!isMobile && currentNodeNames.length===0`（127-134）；资源未释放 CSS `hidden ... sm:inline-flex`（136-148）；`EnvCapsulePopover` CSS `hidden max-w-48 sm:inline-flex`（150-159），仅传 `hostName/cwd/cwdLabel/worktreePath/branch`，未传 `createdAt`/`harnessType`，且 `WorkflowInstanceData`（`graphql/workflow.ts:302-335`）无实例级 `harnessType` 字段（Harness 属节点级 `node.agentConfig`）；右侧视图切换 `!isMobile`（162-173）；实例资源文字按钮 `hidden sm:inline` + 计数（175-188）；更多菜单归档/删除（190-227）。`WorkflowInstancePage` 在 `viewMode === 'graph' && !isMobile` 才渲染画布（368），移动端始终列表。 | 按 §3.3.3 改为按档位条件渲染：名称 `min-w-0 flex-1 truncate`；进度/待审批常驻；实例资源图标+计数全档；警示入口宽/中/窄均可达（窄档菜单项）；环境信息三档字段统一为控制器/工作目录/Worktree/分支/创建时间（`instance.createdAt` 三档统一传给 `EnvCapsulePopover`/`WorkflowEnvInfoDialog`；不展示不存在的实例级 Harness），紧凑触发沿用 `env-capsule-trigger` + `data-variant="compact"`；视图切换桌面窄容器保留紧凑图标/移动端仅列表；不新增数据/回调。 |
| F4 | `SessionSidePanel.tsx`：`SheetContent` `w-full ... sm:max-w-4xl`（约 896px，30-33）；`SheetHeader` 节点名 `truncate`（36-38），状态 `shrink-0`（40-45），「独立页面打开」文字 Link `shrink-0`（47-55）；内层 `SessionView`（57-65）。 | 按 §3.3.3 在抽屉头容器挂 `useContainerLayout`，窄档（<640）将 Link 降级为图标入口并保留可访问名/title/href；宽/中档保留文字；抽屉内 SessionView 自身测量为 compact（896）验证。 |
| F5 | `SessionAuthPopover.tsx`：`authRequired=false` 渲染纯展示 span `session-auth-status-badge`（128-140）；`authRequired=true` 受控 Popover 带点击/悬停/键盘/Esc/表单与 `session-auth-popover`（152-269）；`SessionHeader` 在 `authMethods` 非空时渲染它（427-435）。 | 按 §3.3.2/§8.2 D5：`authRequired=true` 三档顶栏常驻可交互、不进菜单、不重建交互；`authRequired=false` 抽纯展示徽标供菜单 meta 复用（不承担交互）；不修改认证/权限/文案。 |
| F6 | `SessionHeader` 环境 Popover 字段：控制器/Harness/运行目录/Worktree/创建时间（482-519），无 `worktreeBranch`；`EnvCapsulePopover.tsx`（`WorkflowTopBar` 使用）已有 hostName/branch/cwd/cwdLabel/worktreePath/harnessType/createdAt 字段与 `env-capsule-content`，但 `WorkflowTopBar` 当前仅传 hostName/cwd/cwdLabel/worktreePath/branch 且未传 `createdAt`；`WorkflowInstanceData` 无实例级 `harnessType`。 | 新增 `SessionEnvInfoContent` 共享字段含 `worktreeBranch`；compact/wide 复用 Popover 字段、narrow 菜单打开 `SessionEnvInfoDialog`；工作流三档统一字段为控制器/工作目录/Worktree/分支/创建时间（`WorkflowTopBar` 向 `EnvCapsulePopover` 与 `WorkflowEnvInfoDialog` 统一传 `createdAt={instance.createdAt}`），窄档复用 `EnvInfoRows` 构造受控 Dialog，**不展示实例级 Harness**；紧凑触发保留既有 `data-testid="env-capsule-trigger"` 并加 `data-variant="compact"`，不新增 `workflow-env-compact-trigger`；不扩大数据范围/不新增请求。 |
| F7 | 既有单测/浏览器测试：`SessionHeader.test.tsx` T-SESS-H2 断言同批存在 `session-header-overflow` 与 `session-header-toolbar`（570-581），多处默认无 viewport 直接点击 `session-header-overflow`；`SessionHeader.test.tsx:598` `T-PTYW3`「移动端溢出菜单不提供终端」未 mock `useIsMobile`（jsdom `isMobile=false`），新菜单按 D6 在桌面 narrow 包含 `overflow-terminal`，需改为 `useIsMobile=true` + `layout="narrow"` 并补桌面正向断言；`SessionHeader.takeover.test.tsx`/`app-preview.test.tsx` 等默认 jsdom 1024 直接断言文字标签；`SessionHeader.mobile.test.tsx`/`takeover-mobile.test.tsx` mock `useIsMobile` 而不设 innerWidth；`SessionHeader.app-preview.test.tsx`/`presets.test.tsx`/`review-records.test.tsx` 混用 matchMedia/innerWidth；browser `SessionHeader.app-preview/pty/takeover.browser.test.tsx` 通过 `getByTestId(...).not.toBeVisible()` 断言 CSS 隐藏的桌面按钮；`SessionView.split.test.tsx` 窄用例仅 mock matchMedia 不设 innerWidth；`SessionView.pty.test.tsx` 移动用例仅 mock useIsMobile；`WorkflowTopBar.test.tsx` 断言资源未释放 className 含 `hidden`/`sm:inline-flex`；`WorkflowDetailRefactor.test.tsx` 断言独立页面打开 link；`WorkflowInstancePage.test.tsx` 依赖默认 wide 的更多菜单/重命名/实例资源入口。 | 按 §3.5/§5 逐项同步基线：显式 `layout`/innerWidth、条件渲染 `queryByTestId` 断言、去 CSS 隐藏类断言、补窄档/菜单/环境/继续/认证/工作流用例；`T-PTYW3` 改为 mock `useIsMobile=true` + `layout="narrow"` 并补桌面 narrow `overflow-terminal` 正向断言；`denseWide` 省略时默认 `false` 保证默认 1024 jsdom 文字标签用例兼容；**不删除/跳过业务断言**；DOM 默认 1024 wide 用例保持兼容；见 §8.2 D12。 |
| F8 | Playwright 默认 `viewport 1280×720`（`tests/e2e/playwright.config.ts`）；`MainLayout` 桌面展开网格 `56px + 280px + minmax(0,1fr)` → 主舞台 944px（`<1024` 即 compact）；`session-pty-cli.spec.ts:26` 与 `session-terminal-takeover.spec.ts:23` 已设 1600×900。受影响既有会话 spec 直接操作桌面工具栏/水平分屏：`session-preview.spec.ts`（多处 `split-mode-horizontal`，含 800 窄视口用例）、`session.spec.ts`（desktop-more 3 处）、`session-status.spec.ts`（desktop-more/close 多处）、`session-mode-switch.spec.ts`（desktop-more/close 3 处）、`session-acp-server.spec.ts`（desktop-more/delete）、`session-auth.spec.ts`（登录后「已认证」顶栏徽标 + desktop-more/logout）、`session-archive.spec.ts`（archived-badge + 归档/取消归档按钮）；`session-capabilities.spec.ts` 的 `T-E31`/`T-E32` 未设视口直接 `getByLabel('能力清单').click()`（compact 下能力清单收进更多菜单，必红），`T-E39` 已设 390×844 移动端用例；`workflow.spec.ts` 的 E2E-11/24 依赖更多菜单/视图切换，compact 仍保留。 | 按 §3.5/§8.2 D8：仅在 8 个受影响既有 spec 的桌面流程测试内设 `1600×900`（主舞台 1264 wide）保持原断言（`session-capabilities` 仅 `T-E31`/`T-E32` 加宽，`T-E39` 保持 390×844）；`E2E-SPLIT2` 保持 800×700；不新增 E2E spec/用例、不扩大 `@smoke`；workflow.spec 回归确认；API spec 允许 diff 清单纳入这批既有 spec（含 `session-capabilities.spec.ts`）防死锁。 |
| F9 | 静态守卫现状：`apps/agent-web/src/__tests__/ui-ux-standards.test.ts` 扫描全 `src`（生产+测试）微字号/硬编码色/裸语义色/原生 Emoji/`tabular-nums` 清单/焦点/无 `dangerouslySetInnerHTML` 等；`viewport-standards.test.ts` 全局拦截 `h-screen`/静态 `<n>vh`、唯一 `visualViewport` 消费者、业务源码禁直接 `console.*`；`logger.ts` 为唯一 `console` 出口。 | 新文件遵守既有守卫；新增 `container-layout-standards.test.ts` 守卫容器档位门控/标题截断/无双份 DOM 与 `SessionEnvInfo` 无 HTML 注入；不修改/放宽既有守卫；不新增依赖/样式 Token。 |
| F10 | 领域模型与后端：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md` 仅描述既有入口/刷新行为；提案 §3/§4 明确契约/数据模型零改动；`contracts/agent-session.graphql` 已含 `worktreeBranch` 等既有字段，`contracts/workflow.graphql` 已含 `workflowWorktreeBranch`/`resourceUnreleased`/`lastNodeStatus`；后端五子项目与 `tests/api` 现有会话/工作流套件存在供回归。 | 领域模型无影响，不更新 `docs/knowledges/domain/**`；不新增/修改契约/后端/迁移；独立 API spec 作为零 diff 守卫与既有回归，不新增 `tests/api` 文件。 |
| F11 | **生成物基线陈旧（B1）**：`contracts/cloud-host.graphql`（L64/193/242/351/386）已含 `containerKey` 等字段，但 `origin/main` 的 `apps/agent-web/src/graphql/generated/schema.ts` 缺失；实测 `pnpm --dir apps/agent-web run graphql:check` 在基线 exit 1（`operations.ts`/`schema.ts` stale）。在 `API-SHC-G1` 零生成物 diff 约束下不能于本 PR 修复；若要求 `graphql:check` 硬绿则与零契约/零生成物守卫死锁。 | 按 §8.2 D9/D13：保持本 PR `contracts/**` 与生成物零 diff；基线生成物陈旧归**独立基线修复 PR**（独立执行 `graphql:codegen` 并提交生成物修复）；过渡期 `API-SHC-G2/G4` 以「本分支零 diff + `graphql:check` 失败签名与 `origin/main` 基线完全一致（仅既有 cloud-host drift、无本 PR 引入的会话/工作流契约差异）」放行；独立基线 PR 合入 `main` 后恢复 `graphql:check` 零错误硬门禁。 |
| F12 | **前端既有基线缺陷与运行环境（B2/B3）**：① `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx`（L265-274）用 `Date.now() - 5 * 60_000` 生成 `updatedAt` 却断言 `expect.stringContaining('2026')`，当前 2027 年必红；② 当前 worker 容器 `ldconfig -p`/`/usr`、`/lib` 核实缺 `libglib-2.0.so.0`，`test:browser` 无法启动 Chromium（Vitest Browser Mode）。 | 按 §8.2 D13：B2 归属**前端实现分支**（`apps/agent-web/**` 合法 diff）改为按 `updatedAt` 动态派生年份或完整日期格式校验并随前端 `test:unit` 验证；B3 归属**QA/CI/前端环境**补齐 `libglib2.0-0` 等 Chromium 系统依赖后执行 `test:browser`，不要求后端零改动节点在缺库 worker 执行或作为其卡点；后端 API spec 不将前端 `test:unit`/`test:browser` 纳入 G4。 |
| F13 | **`tests/api` 既有基线失败三处（B4~B6，`origin/main` 仍存在、与 Issue #945 无关）**：① `tests/api/src/agent-api/workflow-instance-list.test.ts`（L720-739）`API-WCLP13`：`expected` 含 `workflow_instance_resource_scope`（11 项），正则 `/^workflow_instance_(user|resource)_.*_created_id$/` 显式排除该索引（10 项）；② `tests/api/src/agent-api/workflow-pr-callback.test.ts`（L649-658）`T-PR6~T-PR18`：`beforeAll` 仅单 `FakeController`（默认 `maxConcurrentWorkflows=2`、无 heartbeat），前置用例占满槽位后后续排队/超时；③ `tests/api/src/agent-api/workflow-resource-scope.test.ts`：`0afb41f5` 后 `SessionService.resolveReadOnlyReason`（`servers/agent-api/src/services/session.ts:666`）对非 `ACTIVE` 工作组成员返回 `WORKGROUP_MEMBER_DESTROYED`，`WorkgroupService.startMemberSession`（`workgroup/service.ts:596-619`）在 `CREATING` 阶段调用 `assertSessionChatWritable` 被误判只读。 | 按 §8.2 D9/D13 采用**方案 A（推荐）**：保持本需求零后端/零契约/零 `tests/api` 范围纯净；B4~B6 归**独立基线修复 PR / 独立后端修复 PR**；`API-SHC-G3` 按「`servers`/`packages`/`contracts`/`tests/api` 相对 `origin/main` 零 diff + 非登记套件 100% 全绿、零本 PR 新增失败 + B4~B6 基线复现证据与独立修复追踪登记」判定；不采用修改 `servers`/`tests/api` 的混合方案 B，避免污染 PR #977。 |

### 8.2 计划期裁决（含上游审核 3 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| D1 | **compact 下 `cliAttentionMessage` 落点**（上游待确认 1）：PRD §3.5 合并句子将中/窄档一起列为「需要关注摘要」收纳，技术提案 §5.2 设计点 2 表格区分 compact 展示截断 / narrow 收入元信息区。 | **以技术提案为准：compact 顶栏保留 `session-cli-attention-message` 展示截断摘要（`min-w-0 max-w-48 truncate`，主状态已显「需要关注」）；narrow 收入「更多操作」元信息区（`overflow-cli-attention`），主状态仍常驻顶栏。** PRD §3.5 措辞微调列为实现分支可选纯文档清理（D10），不阻断实现、不改 PRD 功能点。 | 保持 compact 下需关注原因即时可见；落点 §3.3.1/§3.3.2、§5 T-SHC-AM/T-SHC-B15~30；本轮待确认 1。 |
| D2 | **容器测量模型、阈值与回退口径**：`ResizeObserver` 测量对象/首帧/宽度 0/测试环境；`SessionHeader` 独立使用；`useIsMobile` 定位。 | **统一 `useContainerLayout` + 纯函数 `resolveLayoutMetrics`：阈值固定 `1024/640`；初始优先实测宽度（>0），无 `ResizeObserver`/SSR/jsdom 回退 `window.innerWidth`（必要时监听 resize）；挂载后宽度短暂 0 保留上次有效档位；仅 `tier/allowHorizontal/density` 离散变化 setState，rAF 合批、卸载清理；`SessionHeader`/`WorkflowTopBar` 接受可选 `layout` prop 便于组合与测试，未传时按视口回退；`useIsMobile()` 仅保留设备形态/导航语义（移动端返回、移动评审全屏、移动精简分屏/安全区）与 workflow 移动端仅列表行为，不再作为标题栏宽度或左右分屏门控来源。** 测试中窄视口需同时设置 `innerWidth`（或显式 `layout`），见 D12。 | 提案 §2.3/§5.2 设计点 1/4；§8.1 F1/F2/F7；落点 §3.3.1/§3.3.2、§5。 |
| D3 | **1024px 宽档满载实测溢出校核与紧边界策略**（上游待确认 2）：宽档所有操作+多状态+分支/环境同时启用时右侧工具栏自身可逼近 850–1000px，仅靠标题/分支收缩可能无法满足 `scrollWidth - clientWidth <= 1`。 | **把 1024px 全操作满载作为必测项写入 `SessionHeader.container.browser.test.tsx`（真实 Chromium + `ContainerWidthHost` 固定 1024px 容器，含终端接管/终端/能力/应用预览/Git 变更/评审记录/分屏三态/实况/四项预设/导出/分叉/交接/归档/继续/更多、主状态/接管/需要关注/分支/环境/认证/来源同时启用）；若实测溢出，启用 wide 内部紧边界密度兜底 `density='dense'`（仅 `1024 <= width < WIDE_DENSE_MAX`，初值 1104，校核微调；**`SessionHeader` 的 `denseWide` 省略时默认 `false`，`useContainerLayout` 仅在真实容器 `measured=true` 时由 `SessionView` 传递 `density==='dense' && measured`，jsdom/视口回退不触发 icon-only，避免破坏既有默认 1024 单测**）：次要文本按钮（接管/能力/应用预览/Git 变更/评审记录）降级为图标-only + `aria-label`/`title`（仍直接位于顶栏、不进菜单、不重复、不改变操作门控），缩小工具栏 gap，分支胶囊允许收缩截断并作为末级隐藏（环境浮层/受控面板仍展示分支），环境胶囊/标题 `min-w-0` 收缩；≥1104px 保持现有完整文本标签工具栏；不新增档位/持久化/断点配置。实现期若校核发现 1024 仍无法满足，先在 wide 紧边界按本裁决调整密度/间距/末级隐藏，不得隐藏操作、不得横向裁切或新增菜单重复入口；如涉及方案语义变化再回退上游评审。** | 直接关闭上游待确认 2 风险；落点 §3.3.1/§3.3.2、§5 T-SHC-CL/T-SHC-B1~14/T-SHC-B15~30；PRD 验收「1024px 满载」；本节点不预判实测数值，但固定必测与允许兜底边界。 |
| D4 | **环境信息双形态承载与切档**：compact 顶栏图标 Popover、narrow 菜单打开独立受控面板；字段补充分支；切档风险。 | **compact 顶栏 `session-env-compact-trigger`（`aria-label="环境信息"` + title）打开既有 Popover；narrow 菜单 `overflow-env-info` 点击后关闭菜单并设置 `SessionHeader` 受控 `envInfoOpen=true`，渲染位于 DropdownMenu 之外的 `SessionEnvInfoDialog`（基于既有 `Dialog` 原语，`data-testid="session-env-dialog"`），关闭/遮罩/Esc/焦点回退还由 Dialog 提供；内容由共享 `SessionEnvInfoContent` 渲染（控制器/Harness/运行目录/Worktree/分支 `worktreeBranch`/创建时间，空值隐藏）；容器从 narrow 拉宽至 compact/wide 时已打开面板保持可关闭/内容不丢，直到用户关闭或组件卸载。** 工作流三档（宽/中 `EnvCapsulePopover`、窄 `WorkflowEnvInfoDialog`）字段严格取自既有 `WorkflowInstanceData`：控制器/主机、工作目录、Worktree、分支、创建时间（`WorkflowTopBar` 三档统一传 `createdAt={instance.createdAt}`；**不展示实例级 Harness**，因 `WorkflowInstanceData` 无此字段）；紧凑触发器保留默认 `data-testid="env-capsule-trigger"` 并加 `data-variant="compact"`（不新增 `workflow-env-compact-trigger`，避免与既有测试/fixture 冲突）；不扩大数据范围/不新增查询。 | 提案 §5.2 设计点 3 风险点；PRD 功能点 2/4 环境信息验收；§8.1 F4/F6；落点 §3.3.2/§3.3.3、§5。 |
| D5 | **认证入口与来源标识语义**：`authRequired=true` 交互入口、`authRequired=false` 纯展示徽标、分叉自/接力自差异。 | **`authRequired=true` 的 `SessionAuthPopover` 在宽/中/窄三档均常驻顶栏可交互，不放入 `DropdownMenu`、不因菜单关闭/切档卸载、菜单不重复认证入口；`authRequired=false` 宽档顶栏保留静态徽标，compact/narrow 收入元信息区静态项（`overflow-auth-status`，复用导出纯展示组件的文案/语义但不承担交互/不重建 Popover）；「分叉自」保持只读 `<span>`（`overflow-forked-from` 为只读文本，无跳转、源不可读降级「分叉自 会话」）；「接力自」保持可点击并调用既有 `onOpenHandedOffFrom`（`overflow-handed-off-from`），源不可读降级文案不变；不新增/放宽权限与只读规则。** | 提案 §1.1/§5.2 设计点 3；PRD 功能点 2/5；§8.1 F1/F5；落点 §3.3.2、§5。 |
| D6 | **菜单在不同设备形态下的既有门控**：移动端既有 T-PTYW3「终端为桌面端专属、溢出菜单不提供终端」与移动端精简分屏；PRD 功能点 2 又要求中/窄档菜单可执行终端等操作。 | **非移动端（desktop narrow window / 工作流节点抽屉 compact）菜单按 PRD 完整提供 `终端`/`终端接管`/分屏三态等入口并继承原门控/禁用原因/加载态；`isMobile=true` 移动端继续保持既有精简策略：菜单不提供 `终端`、不提供分屏切换控件（`showSplitOptions` 仍 `!isMobile`），但保留接管/Git/评审/应用预览/导出/继续（narrow 置顶）/归档/登出/关闭/删除等既有移动端菜单项；移动端返回、全屏评审、输入区/安全区不变。** 移动端「更多操作」仍负责收纳原有可用操作（除既有设备专属排除项），并在新单元测试中固定该口径，避免以 G3 名义把桌面专属终端引入移动端造成 G6 回归。 | 提案 §1.2 G6/§5.2 设计点 2；PRD 功能点 5 与既有 T-PTYW3；§8.1 F1；落点 §3.3.1/§3.3.2、§5 T-SHC-AM/T-SHC-B15~30。 |
| D7 | **「继续」位置与同档唯一入口/空组裁剪** | **compact：`继续` 存在时只在顶栏渲染（`session-header-overflow` 菜单不出现 `overflow-continue`）；narrow：`继续` 只在菜单顶部独立置顶主操作出现一次（`overflow-continue`，保持 `Play` 图标、加载态「继续中...」、禁用原因 `控制器离线`/`当前 Agent 不支持会话恢复` 与主操作强调），不再出现在第四组会话级区域；宽档保持桌面工具栏主操作；同档同一 `HeaderActionId` 只能出现一次；菜单分组无可见项时不渲染该组标题/分隔线，破坏性操作（关闭/删除/登出按原语义）与普通操作以分隔线隔离；无任何可见项时不渲染空菜单。** | PRD 功能点 2 验收；提案 §5.2 设计点 2/3；落点 §3.3.1/§3.3.2、§5 T-SHC-AM/T-SHC-B15~30。 |
| D8 | **既有 E2E spec 基线同步口径（8 个需宽视口同步 + workflow 回归）**：默认 1280×720 + 展开侧栏 → 944 compact，会改变直接桌面控件的可见性（含 `session-capabilities.spec.ts` 的 `T-E31`/`T-E32` 直接点击 `能力清单`）；是否新增 E2E 覆盖新行为。 | **不新增 E2E spec/用例、不扩大 `@smoke`；仅在 8 个受影响会话既有 spec 的桌面流程测试内设置 `1600×900`（主舞台 1264 wide）保持原桌面语义断言：`session-preview.spec.ts`（`E2E-SPLIT2` 保持 800×700）、`session.spec.ts`、`session-status.spec.ts`、`session-mode-switch.spec.ts`、`session-acp-server.spec.ts`、`session-auth.spec.ts`、`session-archive.spec.ts`、`session-capabilities.spec.ts`（仅 `T-E31`/`T-E32` 桌面能力面板流程加宽以保持 `getByLabel('能力清单')` 断言，保留 `T-E39` 的 390×844 移动端用例及全部原断言不变）；`session-pty-cli.spec.ts`/`session-terminal-takeover.spec.ts` 已 1600×900 零改动；`workflow.spec.ts` 在 compact 下保留更多菜单/视图切换/实例资源入口，仅回归确认不改为宽视口（如需可后续验证）。** 新行为（抽屉/容器宽度/菜单/溢出）由 L2 browser 覆盖，符合 `frontend-testing-architecture.md` §6 红线；API spec 允许 diff 清单纳入这 8 个既有 spec（含 `session-capabilities.spec.ts`）避免实现/QA 死锁。 | 提案 §8 L4；`common-rules.md` Test Pitfalls；§8.1 F8；落点 §3.5、独立 API spec §2.1/§4.1。 |
| D9 | **零后端/零契约下的独立 API 集成测试 spec 定位与基线对照策略（B1/B4~B6）** | **产出 [[20270101-feat-session-header-container-responsive-api-spec.md]]（v1.1），定位为无新增 API 语义/零契约变更的守卫与基线隔离回归 spec：L3 不适用、不新增/修改 `tests/api` 文件；采用方案 A（推荐）——保持零后端/零契约/零生成物/零 `tests/api` diff，不把无关基线缺陷修复混入 PR #977。API-SHC-G1 校验 `contracts/**`/生成物/五子项目/`deploy`/`aspire`/`docs/knowledges/domain/**`/`tests/api/**` 零 diff 及合法 diff 范围（含 `apps/agent-web/**`、8 个既有 E2E 基线、PRD/提案/计划文档，避免假红）；API-SHC-G2 校验会话/工作流表面既有字段零增删改与消费端零 diff，并对 `graphql:check` 采用基线对照：B1（`contracts/cloud-host.graphql` `containerKey` vs 陈旧 generated schema/operations）归独立基线修复 PR，过渡期要求本分支零 diff 且 `graphql:check` 失败签名与 `origin/main` 完全一致（仅既有 cloud-host drift、无本 PR 引入会话/工作流差异），基线 PR 合入后恢复硬全绿；API-SHC-G4 仅校验后端五子项目零改动 test/build，不再要求前端 `test:unit`/`test:browser`；API-SHC-G3 在确认 `servers`/`packages`/`contracts`/`tests/api` 零 diff 后执行既有会话/工作流相关套件，按基线隔离 B4~B6（`workflow-instance-list` API-WCLP13、`workflow-pr-callback` `T-PR6~T-PR18`、`workflow-resource-scope` 受 `0afb41f5` 回归影响），要求非登记套件 100% 全绿、零本 PR 新增失败，记录 3 项基线复现证据与独立修复追踪，不在本 PR 修改 `tests/api`/`servers`。** 现有基线不再假定「直接全绿」，真实新增回归仍按 §5 失败判定停止/回退上游评审。** | 本轮返工阻断 1/2/3；提案 §3.1/§8 L3；`tests/api/AGENTS.md` 串行/禁止与 E2E 并行；§8.1 F11~F13；落点 §3.2/§3.5、独立 API spec。 |
| D10 | **上游文档措辞与笔误处理** | **本节点不修改上游 PRD/提案/领域模型；PRD §3.5 `cliAttentionMessage` 合并措辞与提案 §5.2「桌面器更多菜单」笔误列为实现分支可选纯文档顺带修正（仅文字、无语义/契约/章节变更），不阻断实现；若实现期发现 PRD/提案实质矛盾，按工作流规则 `rejectCurrentNode` 打回并说明。** | 上游待确认 1/3；工作流节点职责；落点 §3.3.5、§8.2 D1。 |
| D11 | **日志/可观测性/静态守卫与依赖边界** | **新代码禁止直接 `console.*`（白名单仅 `lib/logger.ts`）；不新增生产日志/遥测/埋点/指标；不新增第三方依赖/polyfill/状态库/全局事件总线；不新增/修改 CSS Token、字体尺度、颜色主题；遵守 `ui-ux-standards.md`（≥12px、语义 Token、中文文案、`tabular-nums`、无原生 Emoji、无嵌套卡片）与 `frontend-rules.md`（动态可用区/浮层原语不被破坏）；新代码经 `ui-ux-standards.test.ts`/`viewport-standards.test.ts` 扫描 + 新增 `container-layout-standards.test.ts` 守卫。** | 提案 §9/§6.2；`common-rules.md`；§8.1 F9；落点 §3.4/§3.5、§5 L1。 |
| D12 | **既有测试基线同步规则（不删除/不跳过）** | **只更新因「按档位条件渲染 + 容器宽度取代视口宽度」而失效的断言：显式传 `layout` 或同步设置 `innerWidth`；旧「双 DOM 同时存在/CSS 隐藏」断言改为当前档位只渲染对应 DOM 与 `queryByTestId` 断言；`T-PTYW3` 移动端用例改为 `useIsMobile=true` + `layout="narrow"` 并补桌面 narrow 菜单含 `overflow-terminal` 正向断言；`denseWide` 省略默认 `false` 避免破坏既有无 `layout`/`denseWide` 的 jsdom 1024 文字标签断言；`SessionHeader.container.browser.test.tsx` 通过 `ContainerWidthHost` 真实测量并传入 `layout`/`denseWide`/`wideEnoughForHorizontal` 或显式注入 props 驱动，不直接以固定 div 包裹未传 `layout` 的 `SessionHeader`；保留全部业务语义断言（门控/禁用原因/加载/回调/文案/testid）；新增测试覆盖完整三档/菜单/环境/认证/工作流/1024 满载/偏好回落；测试 mock/fake 在 `afterEach` 恢复；browser 测试不使用 `waitForTimeout`、不伪造布局。** | `common-rules.md` Test Pitfalls；`frontend-testing-architecture.md` §4；§8.1 F7；落点 §3.5/§5。 |
| D13 | **前后端门禁分权与基线缺陷归属（B1~B6）**：后端零改动节点无法通过前端 `test:unit`（`WorkflowsIndexPage` 跨年）/`test:browser`（缺 `libglib-2.0.so.0`）及生成物陈旧/`tests/api` 既有失败；若继续将前端门禁与零 diff 守卫混入 API spec 会死锁。 | **① 门禁分权：后端零改动实现节点只执行 API-SHC-G1 静态零 diff、API-SHC-G2 表面契约守卫+`graphql:check` 基线对照、API-SHC-G4 后端五子项目 `test`/`build`、API-SHC-G3 既有 `tests/api` 基线隔离串行回归；`apps/agent-web` 的 `lint`/`build`/`test:unit`/`test:browser`、前端 L1 静态守卫、8 个既有 E2E 宽视口基线回归由前端实现节点与 QA 执行，不作为后端节点卡点。② B1（`cloud-host` 生成物陈旧）归独立基线修复 PR（独立执行 `graphql:codegen`）；合入前 API-SHC-G2/G4 以基线失败签名一致放行，合入后 `graphql:check` 硬绿。③ B2（`WorkflowsIndexPage.test.tsx:274` 跨年断言）归前端实现分支（`apps/agent-web/**` 合法 diff 内改为动态年份/完整日期格式校验），前端 `test:unit` 验证。④ B3（worker 缺 `libglib-2.0.so.0`）归 QA/CI/前端环境补齐 `libglib2.0-0` 等 Chromium 系统依赖；记录基础设施补齐要求，不在缺库 worker 运行 `test:browser` 并据此卡后端节点。⑤ B4~B6（`tests/api` 3 项既有失败含 `0afb41f5` 生产回归）归独立基线修复 PR/独立后端修复 PR，本 PR 不修改 `servers`/`tests/api`；API-SHC-G3 基线隔离、非登记套件全绿、零新增失败并登记基线证据与追踪。⑥ 若未来决定在本工作流内修复 B4~B6，必须先放宽 API-SHC-G1 零后端/零 `tests/api` 守卫并逐文件列明允许修改范围、同步上线单/回滚方案，禁止保留零后端守卫却要求修改后端。** | 本轮返工阻断 1/2/3；工作流节点职责与 `tests/api/AGENTS.md`；§8.1 F11~F13；落点 §3.1/§3.2/§3.4/§3.5、§5、§7.1、§9、独立 API spec §4.5。 |
| D14 | **`WorkflowTopBar` 环境信息 `createdAt` 展示格式（本轮待确认 1）**：`EnvCapsulePopover` 当前直接渲染原始 `createdAt` 字符串，`WorkflowTopBar` 三档统一传 `instance.createdAt`（ISO-8601）后需避免展示原始 ISO。 | **在 `EnvInfoRows`（或 `EnvCapsulePopover` 字段行）将 `createdAt` 统一格式化为 `new Date(createdAt).toLocaleString()` + `tabular-nums`（与 `SessionEnvInfoContent` 一致），宽/中档 Popover 与窄档 `WorkflowEnvInfoDialog` 复用同一行渲染；`WorkflowDetailRefactor`/`atelier-primitives` 既有字段断言兼容，新增断言确认非原始 ISO。** | 本轮待确认 1；§3.3.3、§3.5、§5、§9；与 `SessionEnvInfoContent` 一致。 |

## 9. 验收 checklist

- [ ] **契约与后端零改动（基线对照口径）**：`contracts/**`、`apps/*/src/graphql/generated/**`、五子项目（agent-api/admin-api/controller-api/cloud-controller/agent-controller）生产代码、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 零 diff；后端五子项目既有单测/构建回归通过；独立 API spec API-SHC-G1~G4 执行并记录：G1 零 diff（`tests/api/**` 含在内）、G2 表面契约零 diff + B1 过渡期 `graphql:check` 失败签名与 `origin/main` 一致（仅既有 cloud-host drift）或 B1 合入后硬绿、G4 后端五子项目 test/build、G3 除 B4~B6 登记基线失败外会话/工作流相关套件 100% 全绿零新增失败且 B4~B6 登记基线复现与独立修复追踪；允许 diff 仅限 `apps/agent-web/**`（含 `WorkflowsIndexPage.test.tsx:274` 跨年修复）、8 个既有 E2E 基线同步（含 `session-capabilities.spec.ts`）、PRD/提案与计划文档；未新增/修改 `tests/api` 文件、未修改 `servers/**`/生成物/契约、未新增 E2E spec/用例或 `@smoke`；不将前端 `test:unit`/`test:browser` 作为后端节点卡点。
- [ ] **容器测量与档位模型**：`resolveLayoutMetrics` 边界 1024/640 正确、`allowHorizontal` 仅 wide、dense 为 wide 内部密度不改档位；`useContainerLayout` 首帧实测优先、ResizeObserver+rAF 合批、仅离散变化 setState、卸载清理、无 ResizeObserver 回退视口、宽度 0 保持上次有效档位、不读写 `visualViewport`/不写根 CSS/无 console；`SessionView` 根容器测量并向 `SessionHeader` 传 `layout/denseWide/allowHorizontal`，无 `matchMedia('(min-width: 1024px)')` 门控残留。
- [ ] **会话标题栏三档**：1280 展开侧栏主舞台 944（含打开工作流节点抽屉 896 Sheet）呈现 compact；主舞台 ≥1024（如 1440 展开主舞台 1104 或侧栏收起）呈现 wide；工作流节点抽屉/窄窗口/移动端 <640 呈现 narrow；标题 `min-w-0 flex-1 truncate` 无固定最小宽度、超长无空格单行截断不撑破；宽/中/窄均无横向溢出（`scrollWidth - clientWidth <= 1`）；**1024px 全操作满载实测通过**（若紧边界启用 dense 兜底：次要文本按钮图标-only 带可访问名/title、工具栏间距/分支末级隐藏仅作兜底，操作仍直接可见且不重复、不改变门控）；切档只变呈现不改状态/偏好/草稿/工具状态。
- [ ] **核心元素与收纳**：主状态（含需要关注）、标题、更多操作常驻；「未登录」交互认证入口三档常驻顶栏可点击/键盘打开认证表单、认证成功翻已认证且不随菜单关闭/切档卸载，不在菜单重复；「已认证」宽档顶栏/compact/narrow 元信息区静态项；终端接管中宽档完整徽标、compact/narrow 紧凑图标带可访问名/提示；compact 关注摘要展示截断、narrow 入元信息区；compact/narrow 已归档/模型/来源入对应区域；compact 顶栏环境图标 Popover、narrow 菜单环境项打开脱离菜单的受控 Dialog，两处字段完整含 `worktreeBranch`、可关闭、切档内容不丢；菜单分组顺序正确（仅窄档置顶继续 / 元信息与来源 / 辅助 / 分屏与实况 / 会话级），无空组/空分隔，中文名称/角标/禁用原因/加载态与宽档一致，同档无重复入口；分叉自只读无跳转/源不可读降级「分叉自 会话」，接力自可点击回跳/源不可读降级「接力自 会话」；键盘导航/Esc/焦点返回/可访问名完整。
- [ ] **继续与分屏门控**：compact「继续」仅顶栏且菜单不出现；narrow「继续」仅菜单顶部独立置顶一次且不在会话级组，加载/禁用原因一致；wide 保持桌面主操作；`<1024` 左右分栏与四项布局预设入口在顶栏和菜单均不出现；compact/narrow 菜单可切换仅会话/上下分栏/已有分屏时实况跟随；既有 `horizontal` 偏好不足时 `data-split-mode=vertical` 且 `localStorage['session-split-mode:<id>']` 保持 `horizontal`，拉宽 ≥1024 自动恢复 horizontal 与入口；移动端精简分屏/全屏评审/返回/安全区不变；宽档分屏/预设/实况行为与现状一致。
- [ ] **工作流顶部栏与节点抽屉头**：`WorkflowTopBar` 三档按容器宽度适配；名称 `min-w-0 flex-1 truncate` 且可读；进度与待人工审批始终可见可点（待审批不收起）；实例资源入口图标+计数（`tabular-nums`、可访问名含数量）宽/中/窄均可达并打开实例资源抽屉；资源未释放宽/中档胶囊/紧凑警示图标、窄档菜单明确警示项（文案/title/可点击开抽屉），不静默隐藏；环境信息宽/中档胶囊/紧凑图标（紧凑触发沿用 `env-capsule-trigger` + `data-variant="compact"`）、窄档菜单 Dialog 字段含控制器/工作目录/Worktree/分支/创建时间（三档统一传 `createdAt` 且统一格式化为本地化字符串 + `tabular-nums`、不展示原始 ISO；严格基于 `WorkflowInstanceData`，不展示不存在的实例级 Harness）；重命名宽/中图标、窄档菜单；桌面窄容器保留紧凑画布/列表切换可操作，移动端仅列表不出现视图切换；`SessionSidePanel` 窄档「独立页面打开」图标入口保留可访问名/title/`/sessions/:id` 跳转、节点名截断不挤压；宽/中档保持文字；无横向溢出。
- [ ] **移动端与既有行为回归**：普通会话页/Bot 对话页/工作组成员会话/工作流节点抽屉共享同一档位规则；移动端返回、全屏评审、精简分屏、输入区/底部安全区、移动端菜单既有排除项（不提供终端/不提供分屏切换）不回归；只读/已结束/控制器离线/hosted/工作流节点会话/工作组成员等入口隐藏/禁用/原因在宽/中/窄一致；不改权限/只读判定/业务结果提示。
- [ ] **前端/QA L1/L2 门禁（前端实现节点与 QA 执行，不卡后端节点）**：`apps/agent-web` `test:unit`（新增 `container-layout`/`useContainerLayout`/`session-header-actions`/`SessionEnvInfo` 与 `container-layout-standards` 守卫，修改后的 `SessionHeader*`/`SessionView*`/`WorkflowTopBar*`/`WorkflowDetailRefactor` 与修复后的 `WorkflowsIndexPage.test.tsx` 跨年断言全部通过）与 `test:browser`（在已补齐 `libglib2.0-0` 等 Chromium 系统依赖的 QA/CI/前端环境运行；新增/修改的容器/菜单/溢出/1024 满载/交互/工作流/抽屉用例全绿）通过；`lint`/`build` 通过；`graphql:check` 在 B1 独立基线修复 PR 合入前按基线对照记录、合入后硬绿；无跳过/删除/白名单旧业务断言、无 `waitForTimeout`、Mock 对齐生成类型、全局 fake 清理。
- [ ] **L3/L4 边界与基线缺陷跟踪**：独立 API spec 已产出（v1.1）并执行 API-SHC-G1 零 diff（允许清单含 `apps/agent-web/**`、8 个既有 E2E 基线（含 `session-capabilities.spec.ts`）、PRD/提案/计划文档；负向守卫保持 contracts/generated/servers/packages/deploy/aspire/domain/`tests/api` 零 diff）、API-SHC-G2 表面契约守卫与 B1 基线对照、API-SHC-G3 既有相关 `tests/api` 基线隔离串行回归（B4~B6 登记复现与独立修复追踪，非登记套件 100% 全绿零新增失败）、API-SHC-G4 仅后端五子项目 test/build；未新增/修改 `tests/api` 文件、未改后端生产代码/契约/生成物；8 个既有 E2E spec 仅桌面流程加宽视口并回归通过（`E2E-SPLIT2` 保持 800；`session-capabilities` `T-E39` 保持 390×844）；`session-pty-cli`/`session-terminal-takeover` 零改动回归；`workflow.spec.ts` compact 回归；未与 `tests/api` 并行同一套服务；B1/B2/B3/B4~B6 归属（独立基线 PR/前端分支/QA 环境/独立后端修复 PR）记录在案，B2 修复已包含在 `apps/agent-web/**` 允许 diff 内。
- [ ] **基线缺陷与门禁分权（v1.1）**：B1（`cloud-host` 生成物陈旧→独立基线修复 PR：过渡期 API-SHC-G2/G4 基线失败签名一致、B1 合入后 `graphql:check` 硬绿）；B2（`WorkflowsIndexPage.test.tsx:274` 跨年→前端实现分支 `apps/agent-web/**` 动态年份/完整日期断言并通过 `test:unit`）；B3（worker 缺 `libglib-2.0.so.0`→QA/CI/前端环境补齐 `libglib2.0-0` 等 Chromium 依赖后执行 `test:browser`，不卡后端节点）；B4~B6（`tests/api` 3 项既有失败含 `0afb41f5` 生产回归→独立基线/后端修复 PR；本 PR 不修改 `servers/**`/`tests/api/**`，API-SHC-G3 基线隔离并记录）；后端零改动节点仅执行 API-SHC-G1/G2/G4/G3，前端 `lint`/`build`/`test:unit`/`test:browser` 与 E2E 基线回归归前端实现节点与 QA；未采用会破坏零后端/零契约边界的混合方案 B。
- [ ] **真机/人工与上线单**：桌面多宽度/抽屉/缩放、iOS Safari/Android Chrome 人工验收记录附 PR；上线单发布步骤（仅 `agent-web` 静态产物、门禁/冒烟矩阵）、回滚方案（切回上一版静态产物/局部回退）、监控告警（无新增指标/遥测、人工体验项、既有告警沿用）、环境变量清单（零变化）评审确认；产物提交到 `feature/20270101-session-header-container-responsive` 分支并随主 PR #977 更新；产物写入黑板后完成当前节点。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20270101-session-header-container-responsive.md]]
- 关联技术提案：[[../proposals/20270101-feat-session-header-container-responsive.md]]
- 独立 API 集成测试 spec：[[20270101-feat-session-header-container-responsive-api-spec.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 领域模型：`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/`（无变更）；PRD §六/提案头部无影响说明
- 相关设计：[[../design/20261130-design-system-spec.md]]、[[../design/20261130-pages-and-ia-spec.md]]、[[../design/20261130-mobile-minimal-core-spec.md]]
- 代码入口：`apps/agent-web/src/components/session/SessionHeader.tsx`、`SessionView.tsx`、`SessionAuthPopover.tsx`、`apps/agent-web/src/components/workflow/WorkflowTopBar.tsx`、`SessionSidePanel.tsx`、`apps/agent-web/src/components/ui/env-capsule-popover.tsx`、`apps/agent-web/src/lib/split-prefs.ts`、`workbench-layout.ts`、`apps/agent-web/src/hooks/useIsMobile.ts`
- 关联 Issue：[Deliay/z-agent-gear#945](https://github.com/Deliay/z-agent-gear/issues/945)

### 10.1 命令参考

```bash
# ===== 前端实现节点 + QA/CI 环境（不卡后端节点） =====
# 前置：Chromium 系统依赖（至少 libglib2.0-0 等；当前 worker 缺 libglib-2.0.so.0，需在 QA/CI/前端
# 环境补齐，如 pnpm --dir apps/agent-web exec playwright install-deps chromium）后执行 test:browser
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run build               # tsc -b && vite build
pnpm --dir apps/agent-web run test:unit          # 含 L1 静态守卫 + 修复后的 WorkflowsIndexPage 跨年断言
pnpm --dir apps/agent-web run test:browser       # 需已补齐 libglib2.0-0 等 Chromium 依赖；真实容器/溢出/菜单/工作流
pnpm --dir apps/agent-web run test                # unit + browser
# graphql:check：基线 B1（cloud-host 生成物陈旧）归独立基线修复 PR；合入前记录与 origin/main
# 相同失败签名（零 diff），合入后运行并要求零错误：
pnpm --dir apps/agent-web run graphql:check

# ===== 后端零改动实现节点：API 集成测试 spec（不执行前端 test:unit/test:browser） =====
# API-SHC-G1/G2：静态零 diff + 表面契约守卫（含 tests/api/** 零 diff、graphql 基线对照）
git fetch origin main
git diff --stat origin/main -- contracts apps/agent-web/src/graphql/generated apps/admin-web/src/graphql/generated
git diff --stat origin/main -- servers packages/agent-controller deploy aspire tests/api
git diff --stat origin/main -- docs/knowledges/domain
git diff --exit-code origin/main -- contracts/agent-session.graphql contracts/workflow.graphql apps/agent-web/src/graphql

# API-SHC-G4：后端五子项目零改动单测与构建回归（按各包实际脚本）
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# API-SHC-G3：仅 Aspire 编排 + 既有 tests/api 串行基线隔离回归（端口/凭据按 tests/api/AGENTS.md 与 aspire describe）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test
# 按仓库实际文件名检索运行会话/工作流相关既有套件（tests/api/AGENTS.md 禁止维护手工用例清单），禁止与 tests/e2e 并行同一套服务
# 基线登记隔离：B4 workflow-instance-list API-WCLP13、B5 workflow-pr-callback T-PR6~T-PR18、
# B6 workflow-resource-scope（0afb41f5 生产回归）不要求本 PR 修改 tests/api/servers；除登记项外须 100% 全绿、
# 零本 PR 新增失败，并在报告记录 3 项基线复现证据与独立基线修复 PR/后端修复 PR 追踪

# ===== L4：受影响既有 E2E spec 回归（前端/QA 独立环境；不新增 spec/用例/@smoke） =====
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e exec playwright test src/session-preview.spec.ts src/session.spec.ts src/session-status.spec.ts src/session-mode-switch.spec.ts src/session-acp-server.spec.ts src/session-auth.spec.ts src/session-archive.spec.ts src/session-capabilities.spec.ts src/workflow.spec.ts
```
