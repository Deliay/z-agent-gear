---
description: 工作流界面信息降噪（Issue #921）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：详情页移除顶部常驻进程资源域与页内锚点、ResourceScopePanel 新增 drawer 紧凑变体并收纳至「实例资源」抽屉顶部、顶栏「资源未释放」入口改为打开抽屉并收敛文案、画布顶部移除实例资源行、侧边栏卡片与工作流列表页移除「资源未释放」角标；零后端/契约/数据变更，含精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移顺序、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 工作流界面信息降噪：进程资源域收纳至「实例资源」、移除图形视图顶部资源栏及列表「资源未释放」角标 - 实现方案

**功能名称**：工作流界面信息降噪（Issue #921）
**关联提案**：[[../proposals/20261226-feat-workflow-ui-noise-reduction.md]]
**关联 PRD**：[[../../product/draft/20261226-workflow-ui-noise-reduction.md]]
**计划版本**：v1.0
**创建日期**：2026-12-26
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261226-workflow-ui-noise-reduction`
**主 PR**：[Deliay/z-agent-gear#925](https://github.com/Deliay/z-agent-gear/pull/925)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：无业务语义变更。上游提案已同步 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md` 与 `docs/knowledges/domain/E0-资源进程域/00-上下文概览.md` 的界面呈现口径（列表不再展示未释放角标、详情页资源状态在「实例资源」抽屉展示），领域模型索引与上下文地图不变；本计划不新增/修改领域事实，实现期仅以代码为准核对并在发现不一致时回写。

> 本计划是 [[../proposals/20261226-feat-workflow-ui-noise-reduction.md]]（技术方案，评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案 §2~§5 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游审核状态**：方案审核通过，问题清单为空；4 项待确认事项已在本计划 §8.2 逐项裁决（统一收纳层级、移动端顶栏入口、抽屉实例切换隔离、顶栏「实例资源」计数徽标口径）。**本节点仅补充实现方案与独立 API 集成测试 spec，不修改上游 PRD / 提案 / 领域模型文档。**

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G6 拆解为可执行任务，落地以下六组改动（全部限定在 `apps/agent-web` 呈现与交互层）：

1. **详情页顶部去掉常驻资源区（G1）**：`WorkflowInstancePage` 不再渲染顶部 `ResourceScopePanel` / `InheritedScopeBadge` 与 `workflow-resource-scope-anchor` 容器；移除 `scroll-mt-2` 与 `getElementById(...).scrollIntoView(...)` 逻辑；画布/节点树紧接顶栏与警示横幅展示。
2. **进程资源域收纳至「实例资源」抽屉（G2）**：`WorkflowInspectorDrawer` 顶部新增「资源进程域」区块并更新说明文案；`ResourceScopePanel` 引入 `variant: 'full' | 'drawer'`（缺省 `'full'`）：`drawer` 变体保留状态/未释放提醒/降级与失败原因/旧控制器残留提示/紧凑摘要/释放与重试按钮，将执行模式、关联子流程明细、端口映射明细与已清理旧控制器历史统一收进默认收起、可键盘操作的单一「资源明细」区域；`INHERITED` 复用 `InheritedScopeBadge` 紧凑提示；无 `resourceScope` 不渲染区块。
3. **顶栏入口语义收敛（G3）**：`WorkflowTopBar` 的「资源未释放」入口保持 `resourceUnreleased === true` 条件与 `hidden sm:inline-flex` 响应式类；点击行为由页内锚点滚动改为打开「实例资源」抽屉；提示文案由「查看资源进程域」改为「查看实例资源」语义。
4. **画布顶部去重（G4）**：`WorkflowGraphView` 删除顶部 chrome 的 `viewModel.instanceResources` 行与 `ResourceChips` 顶部使用；仅保留「适配视图」「定位执行中节点」按钮；节点级资源标识、`graph-layout` 归属模型、两阶段布局、`fitView` 与自动定位执行中节点保持不变。
5. **列表角标移除（G5）**：`WorkflowInstanceCard` 与 `WorkflowsIndexPage` 移除 `shouldShowUnreleasedBadge` 使用与「资源未释放」角标 DOM；`lib/resource-scope.ts` 公共 helper、列表查询选择集、不可用徽标/接续入口/状态徽标/筛选/分页保持不变。
6. **能力与回归不退化（G6）**：抽屉内释放/重试/重试清理旧控制器残留继续走既有 mutation 与缓存刷新收敛；归档二次确认提醒与快捷释放保留；`ResourceScopePanel` 默认 `full` 变体保证 `WorkgroupPage` 零回归；无后端、契约、数据、缓存键、请求或轮询变更。

### 1.2 在范围

- **前端（`apps/agent-web`）**：`pages/WorkflowInstancePage.tsx`、`pages/WorkflowsIndexPage.tsx`、`components/workflow/WorkflowInspectorDrawer.tsx`、`components/workflow/WorkflowTopBar.tsx`、`components/workflow/WorkflowGraphView.tsx`、`components/workflow/WorkflowInstanceCard.tsx`、`components/resource-scope/ResourceScopePanel.tsx`。
- **前端测试**：受影响的 unit 测试（`ResourceScopePanel`、`WorkflowInspectorDrawer`、`WorkflowTopBar`、`WorkflowInstancePage`、`WorkflowGraphView`、`WorkflowInstanceCard`、`WorkflowsIndexPage`）与 L2 browser 测试（`ResourceScopePanel.browser`、`WorkflowGraphView.browser`、`WorkflowsIndexPage.browser`）；必要时新增 `WorkflowInspectorDrawer.browser.test.tsx` 覆盖抽屉整合与窄视口。
- **文档**：本实现方案与独立 API 集成测试 spec（后端零改动下的契约回归型 spec）。
- **测试设施**：`tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts`（按独立 API spec 落地既有 GraphQL 契约回归/表征用例；复用 `workflow-resource-scope-support.ts`，不重复 mock 协议）。

### 1.3 不在范围

- GraphQL schema/字段/类型/输入/枚举、OpenAPI、内部接口、Redis/Socket.IO/SSE 事件、错误码、鉴权与多租户边界变更；`contracts/` 零 diff。
- 后端服务（`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`）生产代码、数据库集合/字段/索引、迁移脚本、缓存键或轮询节奏变更。
- `ResourceScope` 状态机、释放顺序、继承/重试/接续换绑语义、归档不自动释放规则、`resourceUnreleased` 派生公式与权限校验逻辑。
- 工作组详情页（`WorkgroupPage`）与工作组列表的资源进程域布局调整；仅通过默认 `full` 变体保持兼容，不修改其代码与文案。
- 新增资源释放确认弹窗、通知、资源管理面板；新增第三方依赖。
- 顶栏「实例资源」按钮计数徽标口径调整（保持黑板条目 + 关联 PR + 追加提示词，不计入进程资源域）。
- 任务拆解之外的上游文档语义修订（若实现中发现产品/技术方案问题，按工作流规则打回上游而不是在本节点私改方案）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 基线与零契约确认<br/>contracts 零 diff + graphql:check/build<br/>受影响的旧断言先改为目标行为 RED]
    P1[Phase 1 资源进程域呈现<br/>ResourceScopePanel variant=full/drawer<br/>抽屉摘要/单一资源明细/可访问性<br/>T-WFNR-WEB1~3 先红]
    P2[Phase 2 实例资源抽屉<br/>WorkflowInspectorDrawer 顶部资源区块<br/>说明文案 / key 实例隔离 / onScopeUpdated<br/>T-WFNR-WEB4 先红]
    P3[Phase 3 详情页与顶栏<br/>移除顶部资源区与锚点/scrollIntoView<br/>顶栏文案与回调 wiring<br/>T-WFNR-WEB5~6 先红]
    P4[Phase 4 画布与列表<br/>WorkflowGraphView 移除实例资源行<br/>WorkflowInstanceCard / WorkflowsIndexPage 移除角标<br/>T-WFNR-WEB7~8 先红]
    P5[Phase 5 QA 收口<br/>L2 browser 溢出/键盘/窄屏 + UIUX 守卫<br/>L3 契约回归 API-WFNR* + 全量回归<br/>文档/领域模型复核/上线单核对]

    P0 --> P1
    P0 --> P4
    P1 --> P2
    P2 --> P3
    P3 --> P5
    P4 --> P5
```

- **基线先行（Phase 0）**：`contracts/*.graphql` 与 `apps/agent-web/src/graphql/generated/*` 零改动；`pnpm --dir apps/agent-web run graphql:check` 与 `pnpm --dir apps/agent-web run build` 作为硬门禁。先把旧测试中「顶部资源面板 / 顶部实例资源行 / 列表角标」断言改写为目标行为并确认 RED，避免删除断言式假绿。
- **Phase 1 → Phase 2 → Phase 3 串行**：`ResourceScopePanel` 的 `drawer` 变体是抽屉承载与详情页 wiring 的组件基础；抽屉先接入资源区块，再由详情页移除顶部面板、把实例资源入口与未释放入口接到同一抽屉状态。
- **Phase 4 可与 Phase 1~3 并行**：画布与列表改动与 `ResourceScopePanel` 无代码耦合；但仍建议先完成 Phase 0 的 RED 断言。
- **Phase 5 收口**：L2 browser 真实 Chromium 断言抽屉、资源明细与窄视口无横向溢出；L3 契约回归套件在现有后端基线上应直接通过（前端-only 需求）；L4 E2E 零新增。
- **发布顺序**（§7.1）：仅发布 `agent-web` 静态产物；无后端、控制器、镜像、数据库或迁移发布。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | **零改动** | 既有 `WorkflowInstance.resourceScope` / `resourceScopeRelation` / `isolationMode` / `resourceUnreleased` 已存在并由详情/列表选择集消费；本次不新增/删除/改名字段 | 提案 §3.1；F9 |
| `contracts/resource-scope.graphql` | **零改动** | 既有 `ResourceScope` 只读字段（`status` / `degradeReason` / `releaseError` / `activeSessionCount` / `children` / `gateways` / `staleBindings` / `canRelease` / `canRetryRelease` / `resourceUnreleased` 等）与 `releaseResourceScope` / `retryReleaseResourceScope` mutation 直接复用；调用语义与变量不变 | 提案 §3.1 / §3.2；F9 |
| `contracts/home.graphql` | **零改动** | `homeOverview.workflowInstances` 与 `GET_WORKFLOW_INSTANCES` 的 `resourceUnreleased` 选择集保留；列表不展示角标仅为呈现层决策，不改变字段或分页口径 | 提案 §3.1；F9 |
| `contracts/observability.md` | **零改动** | 不新增日志字段、频道或脱敏规则；前端不新增 `console.*` | 提案 §3.3 / §6.3 |
| `apps/agent-web/src/graphql/workflow.ts`、`src/graphql/generated/{schema,operations}.ts` | **零改动** | 不新增/修改 GraphQL operation 字段、fragment 或生成物；`graphql:check` 仅作一致性守卫 | 提案 §3.1；F9 |

**契约守卫**：本需求无 `graphql:codegen` 产物变更；仅执行 `graphql:check` 确认契约与生成物未漂移，执行 `tsc -b` 确认前端操作选择集与类型兼容。L3 侧由独立 API spec 的契约守卫用例锁定既有字段/枚举/mutation 未增删改。

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 详情查询已选择并装配 `resourceScope` / `resourceScopeRelation` / `isolationMode` / `resourceUnreleased`；列表/首页摘要已派生 `resourceUnreleased`；释放/重试 mutation 与读模型完整。本次仅迁移资源呈现位置并隐藏列表角标，不改变任何 resolver、service、model、migration 或缓存口径。 | 提案 §1.3 / §3.4 / §4.1；F9 |
| `servers/admin-api` | **零改动** | 不承载工作流运行时资源、控制器连接协议或工作流实例列表；无新集合/字段/迁移。 | 提案 §1.3；`admin-web`/`admin-api` 不在范围 |
| `servers/controller-api` | **零改动** | 不涉及 `scope:*` 命令、能力归一化或协议中继；资源状态机与控制器侧运行态不变。 | 提案 §1.3 / §6.2 |
| `servers/cloud-controller` | **零改动** | 不涉及云容器生命周期、K8s Job 或云电脑资源；无配置/镜像变更。 | 提案 §1.3 / §6.2 |
| `packages/agent-controller` | **零改动** | 不涉及 `ScopeManager`、cgroup、Docker 代理、PTY/Session 下发门控；无版本/协议变更。 | 提案 §1.3 / §6.2 |

> 后端回归：执行既有后端单测/构建与相关 L3 套件（重点 `tests/api/src/agent-api/workflow-resource-scope.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts`）确认零改动未引入行为漂移；不修改 `contracts/` 与 `servers/**` 生产代码。

### 3.3 frontend

#### 3.3.1 agent-web（源码改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/resource-scope/ResourceScopePanel.tsx` | 修改 | 新增 `variant?: 'full' \| 'drawer'`（缺省 `'full'`）：`full` 保持现有标题行（含执行模式标签）、三列摘要卡、常显子流程/端口映射/失败旧绑定/可折叠已清理历史与按钮完全不变，供 `WorkgroupPage` 零回归；`drawer` 变体：① 标题行只保留标题 + 状态徽标 + 未释放徽标（`resource-scope-unreleased-badge`）；② 摘要改为一行紧凑项（活跃会话/关联子流程/端口映射，保留既有 testid 与 `tabular-nums`，不使用三列大卡）；③ 降级原因、释放失败原因、旧控制器残留失败项（来源控制器与失败原因）与 `actionError` 始终可见，不随明细收起；④ 低关注度信息统一收进单一默认收起、可键盘操作的「资源明细」切换按钮（`data-testid="resource-scope-details-toggle"`、`aria-expanded`、`aria-controls`，内容容器 `data-testid="resource-scope-details"`）：执行模式标签与说明、关联子流程明细、端口映射明细（名称/端口/状态/服务端 endpoint 可换行）、已清理旧控制器历史；`drawer` 内不得再使用嵌套 `<details>`；子流程/端口映射/已清理历史为空时不渲染对应分组标题；⑤ 明细展开态为组件本地 `useState(false)`，`scope` prop 刷新/轮询不重置；mutation 收敛沿用 `currentScope` + `resultOverride`，操作按钮与 `onScopeUpdated` 回调不变；⑥ 操作按钮（立即释放/重试释放/重试清理旧控制器残留）按服务端布尔展示在区块底部，不折叠；⑦ 保持 `full` 与 `drawer` 共享状态、mutation、错误处理与按钮逻辑，仅信息层级/布局分叉；不新增微字号、硬编码色值或嵌套卡片，长文本 `min-w-0` + `wrap-anywhere`/`break-all`。 | 提案 §5.1；PRD 功能点 2；§8.2 D1/D2/D13；F3 |
| `apps/agent-web/src/components/resource-scope/InheritedScopeBadge.tsx` | **零改动** | 现有紧凑继承提示（`data-testid="inherited-scope-badge"`、根流程最新名称链接、无释放/销毁按钮）直接复用为抽屉内资源区块的 `INHERITED` 分支；`scope` 为空返回 null。 | 提案 §5.1；PRD 功能点 2；F4 |
| `apps/agent-web/src/components/workflow/WorkflowInspectorDrawer.tsx` | 修改 | Props 新增 `onScopeUpdated?: (scope: ResourceScopeData) => void`；更新标题下说明文案为包含进程资源域（例：「查看当前工作流实例的进程资源域、黑板产物、垃圾桶、关联 Pull Request 与追加提示词。」）与组件注释；在 Sheet 可滚动内容区**顶部**（`BlackboardPanel` 之前）按实例条件渲染资源进程域区块：`instance.resourceScopeRelation === 'INHERITED' && instance.resourceScope` → `InheritedScopeBadge`（外层/组件绑定 `key={instance.id}`）；否则 `instance.resourceScope` 存在 → `ResourceScopePanel`（`variant="drawer"`、`rootKind="WORKFLOW"`、`rootId={instance.id}`、`scope={instance.resourceScope}`、`resourceUnreleased={instance.resourceUnreleased}`、`refetchQueries={[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]}`、`onScopeUpdated={onScopeUpdated}`、`key={instance.id}`）；无 `resourceScope`（普通共享/旧数据）不渲染任何资源区块或空态/降级误报。保留 `BlackboardPanel` / `WorkflowContextPanel` 顺序与 `BlackboardPanel key={instance.id}`。 | 提案 §2.3 / §5.1 / §5.2；PRD 功能点 2；§8.2 D3/D4/D6；F2 |
| `apps/agent-web/src/pages/WorkflowInstancePage.tsx` | 修改 | ① 删除顶部 `ResourceScopePanel` / `InheritedScopeBadge` 条件渲染块（原 `workflow-resource-scope-anchor` / `data-testid="workflow-resource-scope-section"` / `shrink-0 scroll-mt-2 px-4 pt-3 md:px-6`）与两条组件 import；② 顶栏 `onOpenResourceScope` 改为打开实例资源抽屉（`setInspectorOpen(true)`，与 `onOpenInspector` 共用同一幂等打开动作，不再 `document.getElementById(...).scrollIntoView(...)`）；③ 向 `WorkflowInspectorDrawer` 传入 `onScopeUpdated={() => { void refreshResourceScopeRelated() }}`，保留 `refreshResourceScopeRelated`（详情 `refetch` + `refetchHomeOverview`）与 `RELEASE_RESOURCE_SCOPE` mutation 的 `refetchQueries: [HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]`；④ 保留 `shouldShowUnreleasedBadge(instance.resourceUnreleased)` 在归档入口与 `ReleaseResourceScopeDialog` 的使用（归档提醒/快捷释放行为不变）；⑤ 保留 5s/2s 快速轮询、`loading && !data`、`notifyOnNetworkStatusChange: false`、路由 `id` 变化关闭 `inspectorOpen` 等既有状态重置逻辑；不新增查询/轮询/状态。 | 提案 §5.2 / §5.3 / §5.6；PRD 功能点 1/3；§8.2 D4/D5/D7/D9；F1 |
| `apps/agent-web/src/components/workflow/WorkflowTopBar.tsx` | 修改 | 「资源未释放」入口条件保持 `shouldShowUnreleasedBadge(instance.resourceUnreleased)`；`onClick={onOpenResourceScope}` 语义改为打开实例资源抽屉；`title` 由「查看资源进程域」改为「查看实例资源」，可访问性文案（如 `aria-label="查看实例资源（资源未释放）"` 或保持可读名称包含「资源未释放」与「查看实例资源」）不再出现页内定位提示；保留「资源未释放」可见文字、`hidden ... sm:inline-flex` 移动端隐藏行为与既有警示样式；`resourceCount` 保持 `blackboard + pullRequestLinks + additionalPrompts`（不计入资源进程域）；更新 Props 注释与组件注释。 | 提案 §5.3；PRD 功能点 3；§8.2 D3/D4/D5；F5 |
| `apps/agent-web/src/components/workflow/WorkflowGraphView.tsx` | 修改 | 删除顶部 chrome 中 `viewModel.instanceResources.length > 0` 的实例资源行（`instance-resource-row`、`span`「实例资源」与 `ResourceChips` 顶部使用）及不再使用的 `ResourceChips` import；保留 `ml-auto` 工具条与「适配视图」「定位执行中节点」按钮、禁用态与 title 原因；保留 `buildGraphViewModel`（含 `instanceResources` 归属模型供节点归属与既有测试）、`WorkflowNodeCard` 节点级 `ResourceChip`、两阶段布局、`fitView`、`pickFocusWindow` 与自动定位逻辑；更新顶部 chrome 注释（仅画布操作按钮）。 | 提案 §5.4；PRD 功能点 4；§8.2 D13；F6 |
| `apps/agent-web/src/components/workflow/WorkflowInstanceCard.tsx` | 修改 | 删除 `shouldShowUnreleasedBadge` import 与两行卡片内的「资源未释放」角标 DOM（`workflow-instance-resource-unreleased`）；保留名称、不可用徽标、状态圆点/状态徽标、不可用接续按钮、工作目录、tooltip 与两行布局。 | 提案 §5.5；PRD 功能点 5；F7 |
| `apps/agent-web/src/pages/WorkflowsIndexPage.tsx` | 修改 | 删除 `shouldShowUnreleasedBadge` import 与实例卡片中的「资源未释放」角标 DOM（`workflow-index-resource-unreleased`）；保留名称、不可用徽标、状态徽标、控制器/当前节点摘要、相对更新时间、四档筛选、分页/加载更多与空态逻辑；不新增请求。 | 提案 §5.5；PRD 功能点 5；F7 |
| `apps/agent-web/src/lib/resource-scope.ts` | **零改动** | 保留 `shouldShowUnreleasedBadge`、`shouldPollScope`、按钮判定/failed/released staleBindings/摘要/文案等公共口径；`WorkflowTopBar`、`ResourceScopePanel`、`WorkflowInstancePage` 归档提醒、`WorkgroupPage`、`WorkgroupsPanel` 仍按需消费。 | 提案 §5.5；§8.2 D9 |
| `apps/agent-web/src/components/sidebar/WorkflowsPanel.tsx` | **零改动** | 侧边栏卡片复用 `WorkflowInstanceCard`，角标移除随卡片组件生效；归档分组/分页逻辑不变。 | 提案 §5.5；F7 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx`、`components/workgroup/WorkgroupArchiveDialog.tsx`、`components/sidebar/WorkgroupsPanel.tsx`、`components/resource-scope/ReleaseResourceScopeDialog.tsx` | **零改动** | 工作组详情页继续以默认 `full` 变体使用 `ResourceScopePanel` 与 `InheritedScopeBadge`；工作组归档弹窗/侧栏/workflow 归档确认弹窗行为保持不变；仅通过测试回归确认。 | 提案 §1.3 / §5.1 / §5.6；PRD §5.2 范围限定 |

#### 3.3.2 agent-web（测试文件）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/resource-scope/__tests__/ResourceScopePanel.test.tsx` | 修改 | 新增 `drawer` 变体断言（T-WFNR-WEB1~3）：① `variant` 缺省/full 保持旧有标题执行模式标签、三列摘要、子流程/端口映射常显、`<details>` 历史与按钮行为（既有用例回归）；② `drawer` 标题无执行模式标签、摘要为紧凑行且保留 `resource-scope-active-sessions`/`children-count`/`gateways-count` 与 `tabular-nums`；③ 默认收起时 `resource-scope-details` 不存在、`aria-expanded="false"`，点击/键盘激活后展示执行模式说明、子流程链接、端口映射地址与已清理历史，不出现嵌套 `details[data-testid="resource-scope-stale-history"]`；④ 空子流程/空端口映射/空已清理历史不渲染对应分组标题；⑤ `DEGRADED`/`RELEASE_FAILED`/失败旧绑定与操作按钮在明细收起时仍可见；⑥ mutation 收敛、错误提示、`onScopeUpdated`、`refetchQueries` 透传在 drawer 变体同样成立；⑦ `scope` prop 刷新/rerender 后已展开明细不重置；空 `scope` 返回空。 | 提案 §5.1 / §5.2；§8.2 D2/D13；TDD 切片 1~2 |
| `apps/agent-web/src/components/resource-scope/__tests__/ResourceScopePanel.browser.test.tsx` | 修改 | 保留 `full` 变体 375px 溢出/按钮视口用例；新增 drawer 变体真实浏览器用例（T-WFNR-WEB-B1）：375px 抽屉宽度容器内紧凑摘要 + 长文本（超长错误/子流程名/网关地址）+ 展开「资源明细」后无横向溢出（`expectNoHorizontalOverflow`）、按钮在视口内、键盘 Enter/Space 可展开/收起且 `aria-expanded` 正确；不出现 `text-[9~11px]` 类微字号。 | 提案 §6.3；`frontend-testing-architecture.md` §4；§8.2 D13 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowDetailRefactor.test.tsx` | 修改 | 更新 `T-WF-DETAIL-3` 等：`WorkflowInspectorDrawer` 说明文案含「进程资源域」；构造带 `resourceScope` 的实例断言抽屉内容顶部先渲染 `resource-scope-panel`（drawer 变体）再渲染黑板/垃圾桶/PR/追加提示词；`INHERITED` 实例渲染 `inherited-scope-badge` 且无 `resource-scope-panel`/释放按钮；无 `resourceScope` 实例不渲染资源区块也不出现降级提示；`onScopeUpdated` 回调透传给面板；`T-WF-DETAIL-1` 顶栏资源未释放计数仍按黑板+PR+追加提示词，不含 `resourceScope`。 | 提案 §5.1 / §5.2；PRD 功能点 2；§8.2 D4/D5；TDD 切片 3 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowTopBar.test.tsx` | 修改 | 更新资源未释放标识用例为（T-WFNR-WEB5）：`resourceUnreleased=true` 渲染入口且 `title` 为「查看实例资源」、不含「查看资源进程域」，可访问性文案含「查看实例资源」/「资源未释放」语义；点击调用 `onOpenResourceScope`（不再期待滚动）；`resourceUnreleased=false`/缺失不渲染；保留 `hidden` 与 `sm:inline-flex` 响应式类（移动端维持隐藏）；`workflow-inspector-toggle` 计数只统计黑板/PR/追加提示词，实例带 `resourceScope` 不改变计数。 | 提案 §5.3；PRD 功能点 3；§8.2 D3/D4/D5；TDD 切片 4 |
| `apps/agent-web/src/pages/__tests__/WorkflowInstancePage.test.tsx` | 修改 | 改写原「资源进程域面板与归档提醒（T-WFRS-WEB5/7/8/9）」用例为目标行为（T-WFNR-WEB6）：① 根 OWNED 实例首屏不存在 `workflow-resource-scope-section`、`resource-scope-panel`、`workflow-resource-scope-anchor`、`inherited-scope-badge`，点击顶栏「资源未释放」打开 `workflow-inspector-drawer`，抽屉内顶部展示 drawer 面板（状态/摘要/未释放/释放按钮，`resource-scope-details` 默认收起），不发生 `scrollIntoView`；② 顶栏「实例资源」按钮与未释放入口打开同一抽屉，重复点击/已打开幂等；③ 子流程 `INHERITED` 首屏无继承横幅，抽屉内展示 `inherited-scope-badge` 与根链接且无释放按钮；④ 普通共享/无 scope 首屏无资源区、抽屉无资源区块且无降级误报；⑤ 归档未释放实例仍弹 `archive-resource-unreleased-reminder`，快捷释放不归档、`仍要归档` 提交；⑥ 已归档实例从抽屉查看失败原因并重试；⑦ 释放成功后 mutation 调用、详情 `refetch` 与 `refetchHomeOverview` 调用、抽屉保持打开且面板状态收敛；⑧ 保留 `RELEASING` 2000ms / 终态 5000ms 轮询与 `loading && data` 不卸载用例；⑨ 路由 `id` 变化关闭抽屉并重置状态（如尚未覆盖则补充）。 | 提案 §5.2 / §5.3 / §5.6；PRD 功能点 1/2/3；§8.2 D4/D6/D7/D9；TDD 切片 5 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.test.tsx` | 修改 | 更新 `T-GC-C13`（T-WFNR-WEB7）：带黑板条目/PR/追加提示词时不再存在 `instance-resource-row` 与顶部「实例资源」标签；仅保留 `graph-fit-view`/`graph-focus-active` 两按钮，无执行中时定位禁用且 title 为「当前没有执行中的节点」；有执行中时可用；节点级 `ResourceChip`/`WorkflowNodeCard` 资源标识、`graph-layout.resources` 归属模型测试保持通过。 | 提案 §5.4；PRD 功能点 4；TDD 切片 6 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.browser.test.tsx` | 修改 | 更新 `T-GC-B06`：即使实例有黑板/PR 资源也必须不存在 `instance-resource-row`，首节点卡片 top 不小于工具条/画布 chrome 底部（不遮挡），缩放控件与版权标识不重叠；保留既有 fitView/布局/溢出回归。 | 提案 §5.4；`frontend-testing-architecture.md` §4；TDD 切片 8 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowInstanceCard.test.tsx` | 修改 | 将原「资源未释放标识（T-WFRS-WEB8）」用例改为（T-WFNR-WEB8）：`resourceUnreleased=true` 与 `false`/缺失均不渲染 `workflow-instance-resource-unreleased` 或「资源未释放」文字；保留名称/状态圆点/徽标/工作目录/不可用徽标/接续按钮既有用例。 | 提案 §5.5；PRD 功能点 5；TDD 切片 7 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx` | 修改 | 将原「资源未释放标识（T-WFRS-WEB8）」用例改为（T-WFNR-WEB8）：列表含 `resourceUnreleased=true` 实例时不渲染 `workflow-index-resource-unreleased` 或「资源未释放」；其余状态徽标、不可用标识、筛选、分页、加载更多与请求次数断言保持；`useQuery` 仍只调用既有列表查询 1 次（不新增请求）。 | 提案 §5.5；PRD 功能点 5；TDD 切片 7 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.browser.test.tsx` | 修改 | 375px 卡片用例补充含 `resourceUnreleased:true` 实例无角标、无横向溢出；既有筛选/加载更多/排队中用例回归。 | 提案 §5.5 / §6.3；TDD 切片 8 |
| `apps/agent-web/src/components/resource-scope/__tests__/InheritedScopeBadge.test.tsx` | 零改动（回归） | 既有继承提示链接、无释放按钮、空 scope 返回 null 断言直接回归；抽屉内复用由 `WorkflowInstancePage`/`WorkflowInspectorDrawer` 用例覆盖。 | 提案 §5.1 |
| `apps/agent-web/src/pages/__tests__/WorkgroupPage.test.tsx` | 零改动（回归） | 确认工作组详情页默认 `full` 变体资源面板、继承标识与归档提醒不回归。 | 提案 §5.1 / §9 |
| `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 零改动（守卫） | 新增/修改组件不含微字号、硬编码色值、裸语义正文色；`ResourceScopePanel` 摘要计数容器继续使用 `tabular-nums`（守卫通过）。 | `ui-ux-standards.md` §2 / §6 |

#### 3.3.3 admin-web

| 子项目 | 结论 | 理由 |
|---|---|---|
| `apps/admin-web` | **零改动** | 管理后台不承载工作流实例详情、工作流列表或资源进程域界面；本次仅 `agent-web` 信息架构调整，无 admin GraphQL/UI 影响。 |

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `contracts/**`、`servers/**`、`packages/**` | **零改动** | 无后端服务、契约、控制器、镜像逻辑、数据库或迁移变更；无新依赖、无新环境变量。 |
| `deploy/**`、`aspire/AgentGear.AppHost/**`、`aspire/manifest/**` | **零改动** | 无新服务/配置/端口/Volume/Secret；不重建 worker/archiver 镜像；无需修改 Aspire 编排或部署 manifest。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | **零改动** | 无新增日志字段/频道/指标；前端业务不新增 `console.*`（`no-console` 守卫与 `src/lib/logger.ts` 规范不变）。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；仅发布 `agent-web` 静态产物；无迁移/回滚脚本、无 Secret/环境变量变更、无新监控规则。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261226-feat-workflow-ui-noise-reduction.md` | 新增（本文件） | 本实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261226-feat-workflow-ui-noise-reduction-api-spec.md` | 新增 | 独立 API 集成测试 spec（后端零改动的契约回归/表征套件）；随 PR 提交。 |
| `tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts` | 新增 | 按独立 spec 落地 `API-WFNR1~8`，复用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（fake controller、GraphQL、archive/release/retry、MCP 派生子流程、Mongo/Redis 断言辅助，受限直写仅用于失败/旧绑定/只读夹具）；不新增第二套协议 mock。 |
| 既有后端单测回归 | 执行 | `servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 按各包脚本执行 `test`/`build` 全量回归（零改动确认无意外影响）。 |
| L1/L2 前端 | 修改 / 新增 | 修改 §3.3.2 所列 unit/browser 文件；执行 `graphql:check`、`build`、`lint`、`test:unit`、`test:browser`（含 `ui-ux-standards.test.ts`）。 |
| L3 API 回归 | 新增 + 既有 | 新增套件 `pnpm --dir tests/api test -- run src/agent-api/workflow-ui-noise-reduction.test.ts`；既有相关回归 `workflow-resource-scope.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts`（与 `tests/e2e` 禁止并行同一套服务）。 |
| L4 E2E 回归 | 零新增 | 本需求交互、文案、布局、抽屉与溢出均由 L2（unit + browser）覆盖，后端契约由 L3 覆盖；不新增全栈 E2E。既有 `workflow.spec.ts`、`workflow-continuation.spec.ts`、`workgroup.spec.ts` 无对已移除选择器/文案的引用，必要时仅作回归记录。 |
| 领域模型复核 | 零改动 | 对照 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md` 与 `docs/knowledges/domain/E0-资源进程域/00-上下文概览.md` 确认界面呈现口径与代码一致；实现若发现偏差以代码为准回写并在 PR 说明。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（按可观察行为垂直切片）

1. **资源面板抽屉变体切片（RED→GREEN→REFACTOR）**：先在 `ResourceScopePanel.test.tsx` 增加 `variant="drawer"` 断言（紧凑摘要保留 testid/`tabular-nums`、执行模式与子流程/端口映射/已清理历史默认收起、空分组不渲染、无嵌套 `<details>`、告警与按钮常显、展开态在 prop 刷新后保持、`onScopeUpdated`/`refetchQueries` 收敛）。运行失败后为 `ResourceScopePanel.tsx` 增加 `variant` 与明细状态；GREEN 后检查 full/drawer 共享逻辑，避免复制 mutation/按钮分支，提取条件渲染而非改变公共 helper。
2. **可访问性与布局切片**：先在 `ResourceScopePanel.browser.test.tsx` 增加 drawer 375px 长文本展开态无溢出与键盘 Enter/Space 切换断言（RED），再补充 `ResourceScopePanel.tsx` 的 `aria-expanded`/`aria-controls`、`min-w-0`/`wrap-anywhere`/`break-all` 与按钮布局（GREEN）。
3. **抽屉承载切片**：先改 `WorkflowDetailRefactor.test.tsx`（与抽屉新增用例）断言说明含进程资源域、资源区块位于黑板之前、`INHERITED`/共享分支、`onScopeUpdated` 透传、`key={instance.id}` 实例切换重置展开/本地错误状态；RED 后修改 `WorkflowInspectorDrawer.tsx`（GREEN）。`onScopeUpdated` 采用可选 prop，保证既有直接渲染抽屉的测试兼容。
4. **顶栏切片**：先改 `WorkflowTopBar.test.tsx` 断言 title/可访问性文案、点击回调、移动端 class、计数不含资源进程域（RED），再修改 `WorkflowTopBar.tsx`（GREEN）；不改 `shouldShowUnreleasedBadge` 判定与计数公式。
5. **详情页编排切片**：先改 `WorkflowInstancePage.test.tsx` 的旧顶部面板断言为目标行为（顶部无面板/无锚点、顶栏入口打开抽屉、继承与共享分支、归档提醒保留、释放/重试刷新且抽屉保持打开、实例切换重置、轮询不卸载），确认 RED 后修改 `WorkflowInstancePage.tsx`（删除顶部区块/锚点、wiring `setInspectorOpen(true)`、透传 `refreshResourceScopeRelated`）；GREEN 后确认没有遗留未使用的 import/变量。
6. **画布去重切片**：先改 `WorkflowGraphView.test.tsx`（带资源实例不渲染 `instance-resource-row`，工具条按钮与禁用态不变）与 `WorkflowGraphView.browser.test.tsx`（无资源行且不遮挡首卡）为 RED，再修改 `WorkflowGraphView.tsx`；确认 `graph-layout` 归属模型与节点级资源测试保持 GREEN，不删除 `GraphResource`/`instanceResources` 模型。
7. **列表角标切片**：先改 `WorkflowInstanceCard.test.tsx` 与 `WorkflowsIndexPage.test.tsx` 为「即使 `resourceUnreleased=true` 也无角标且无新增请求」RED，再删除 `WorkflowInstanceCard.tsx`/`WorkflowsIndexPage.tsx` 的 import 与角标 DOM；同步更新 `WorkflowsIndexPage.browser.test.tsx` 窄视口断言。
8. **真实浏览器与静态守卫切片**：执行 `test:browser` 与 `ui-ux-standards.test.ts`，确认抽屉/资源明细/窄视口/长文本无横向溢出、无微字号与硬编码色值、计数 `tabular-nums`；`test:unit` 全量回归。
9. **L3 契约回归切片（后端零改动）**：按独立 API spec 新增 `tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts`，在当前后端基线上应直接 GREEN（表征/回归测试）。若 RED 先核对夹具/环境/Aspire 服务，再判断是否为真实契约或语义漂移；**不得修改后端生产代码迎合测试**，确需变更则停止实现并打回上游方案评审。
10. **收口切片**：执行 L1（`graphql:check`/`build`）、L2（unit + browser）、相关后端单测回归、L3 新增与既有相关套件、领域模型复核与上线单核对；逐项勾选 §9。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 层 | 本次落点 | DDD 约束 |
|---|---|---|
| `60-工作流`（WorkflowInstance 读模型） | 详情页与「实例资源」抽屉消费同一 `WorkflowInstance` 详情查询中的既有派生字段 `resourceScope` / `resourceScopeRelation` / `isolationMode` / `resourceUnreleased`；列表/侧边栏不消费角标展示，但保留字段与查询选择集。 | 不新增/修改聚合、字段、状态机、不变量、权限或领域事件；`resourceUnreleased` 仍由服务端单一口径派生，前端不自行推断；列表隐藏角标不改变数据可见性与归档判定。 |
| `E0-资源进程域`（ResourceScope 读模型） | `ResourceScopePanel` `full`/`drawer` 仅改变信息层级与布局，状态、`degradeReason`/`releaseError`、`staleBindings`、`canRelease`/`canRetryRelease` 与按钮展示仍严格消费服务端字段；释放/重试复用既有 mutation 与缓存刷新收敛。 | 不新增/修改聚合、字段、状态机、释放顺序或领域命令；不新增事件/频道；`RELEASED` 不变量、归档不自动释放、继承只读语义保持；展示收敛不替代服务端权限/状态机。 |
| `60-工作流` / `E0-资源进程域` 通用语言 | 抽屉说明与顶栏提示统一使用「实例资源」「资源进程域」「资源未释放」既有术语；保留「子工作隔离模式 / 普通共享模式」「旧控制器残留进程域」等既有文案。 | 不新增/修改术语定义与上下文边界；不修改标识符、契约字段、数据库字段。 |
| 其它上下文与子项目 | 零领域变更（`admin-api` / `agent-api` / `controller-api` / `cloud-controller` / `agent-controller` 与 `admin-web` 代码不变）。 | 契约与事件边界零变更；无迁移、无权限/租户/状态机变更；Apollo 缓存键与轮询节奏不变。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约、L2 前端 unit/browser、L3 后端 API 集成（本次为契约回归）、L4 E2E 零新增。所有前端 Mock 数据对齐 L1 生成的 GraphQL 类型；`tests/api` 串行且禁止与 `tests/e2e` 并行同一套服务。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| L1 静态契约 | GraphQL 契约与生成物 | 契约/生成物零改动；`graphql:check` 与 `tsc -b` 通过；既有 operation 字段选择集兼容 | `contracts/*.graphql`、`apps/agent-web/src/graphql/**` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| L2 unit | 资源进程域呈现变体 | T-WFNR-WEB1~3：full 回归、drawer 紧凑摘要、单一资源明细默认收起/键盘展开、空分组省略、无嵌套 details、告警与按钮常显、prop 刷新不重置展开、mutation 收敛/错误/`onScopeUpdated`/`refetchQueries` | `apps/agent-web/src/components/resource-scope/__tests__/ResourceScopePanel.test.tsx` | `pnpm --dir apps/agent-web test -- run src/components/resource-scope/__tests__/ResourceScopePanel.test.tsx` |
| L2 unit | 实例资源抽屉承载 | T-WFNR-WEB4：说明含进程资源域、资源区块置顶先于黑板、drawer 变体参数、key 实例隔离、INHERITED 继承提示、无 scope 隐藏、回调透传、黑板/PR/提示词不回归 | `apps/agent-web/src/components/workflow/__tests__/WorkflowDetailRefactor.test.tsx` | `pnpm --dir apps/agent-web test -- run src/components/workflow/__tests__/WorkflowDetailRefactor.test.tsx` |
| L2 unit | 顶栏入口与计数口径 | T-WFNR-WEB5：未释放入口条件/title/可访问性文案、点击回调、移动端隐藏类、实例资源计数不含资源进程域、资源未释放=false 不渲染 | `apps/agent-web/src/components/workflow/__tests__/WorkflowTopBar.test.tsx` | `pnpm --dir apps/agent-web test -- run src/components/workflow/__tests__/WorkflowTopBar.test.tsx` |
| L2 unit | 详情页编排与归档 | T-WFNR-WEB6：顶部无面板/继承横幅/锚点、顶栏入口打开抽屉、抽屉内释放/重试收敛且保持打开、继承/共享分支、归档提醒与快捷释放、已归档可释放、实例切换关闭抽屉、5s/2s 轮询不卸载 | `apps/agent-web/src/pages/__tests__/WorkflowInstancePage.test.tsx` | `pnpm --dir apps/agent-web test -- run src/pages/__tests__/WorkflowInstancePage.test.tsx` |
| L2 unit | 画布顶部去重 | T-WFNR-WEB7：带资源实例无 `instance-resource-row`、工具条两按钮与禁用态、节点级资源与归属模型不回归 | `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.test.tsx`、`.../graph/__tests__/graph-layout.resources.test.ts`、`.../graph/__tests__/WorkflowNodeCard.test.tsx` | `pnpm --dir apps/agent-web test -- run src/components/workflow/__tests__/WorkflowGraphView.test.tsx src/components/workflow/graph/__tests__/graph-layout.resources.test.ts src/components/workflow/graph/__tests__/WorkflowNodeCard.test.tsx` |
| L2 unit | 列表角标移除 | T-WFNR-WEB8：卡片与列表页在 `resourceUnreleased=true` 时不渲染角标；不可用徽标/接续/状态/筛选/分页/请求次数不变 | `apps/agent-web/src/components/workflow/__tests__/WorkflowInstanceCard.test.tsx`、`apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx` | `pnpm --dir apps/agent-web test -- run src/components/workflow/__tests__/WorkflowInstanceCard.test.tsx src/pages/__tests__/WorkflowsIndexPage.test.tsx` |
| L2 browser | 抽屉/资源明细真实排版与窄视口 | T-WFNR-WEB-B1：375px drawer 紧凑摘要 + 长文本展开明细无横向溢出、按钮在视口内、键盘展开/收起 aria-expanded | `apps/agent-web/src/components/resource-scope/__tests__/ResourceScopePanel.browser.test.tsx` | `pnpm --dir apps/agent-web run test:browser -- src/components/resource-scope/__tests__/ResourceScopePanel.browser.test.tsx` |
| L2 browser | 画布去重与不遮挡 | `T-GC-B06` 更新：无 `instance-resource-row`、首卡不被 chrome 遮挡、缩放控件与版权标识不重叠 | `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.browser.test.tsx` | `pnpm --dir apps/agent-web run test:browser -- src/components/workflow/__tests__/WorkflowGraphView.browser.test.tsx` |
| L2 browser | 列表窄视口无角标 | 375px 含未释放字段实例卡片无角标且无横向溢出；筛选/加载更多回归 | `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.browser.test.tsx` | `pnpm --dir apps/agent-web run test:browser -- src/pages/__tests__/WorkflowsIndexPage.browser.test.tsx` |
| L2 守卫 | UI/UX 设计规范 | 微字号/硬编码色值/裸语义正文色/计数 `tabular-nums` 守卫通过；`WorkgroupPage.test.tsx` 回归确认 full 变体 | `apps/agent-web/src/__tests__/ui-ux-standards.test.ts`、`apps/agent-web/src/pages/__tests__/WorkgroupPage.test.tsx` | `pnpm --dir apps/agent-web run test:unit` |
| 前端全量 | agent-web | 既有 unit + browser 全量回归、lint、build | `apps/agent-web/src/**` | `pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web test && pnpm --dir apps/agent-web run build` |
| 后端回归 | 五子项目零改动 | 各包单测/构建全量回归，确认无意外影响 | `servers/**`、`packages/agent-controller/**` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build` 等按各包脚本；`packages/agent-controller` 同 |
| L3 API 集成 | 既有 GraphQL 契约回归（前端呈现依赖的后端语义） | `API-WFNR1~8`：详情读模型完整字段/无宿主路径、列表/首页选择集兼容且保留 `resourceUnreleased`、释放/重试状态收敛与失败/旧绑定字段可读、归档不自动释放且已归档根可释放、INHERITED 仅继承不可释放、共享/历史无 scope 无误报、鉴权/越权零副作用、introspection 字段/枚举守卫 | `tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts` | `pnpm --dir tests/api test -- run src/agent-api/workflow-ui-noise-reduction.test.ts` |
| L3 API 回归 | 既有相关套件 | `workflow-resource-scope.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts` 串行通过 | `tests/api/src/agent-api/**` | `pnpm --dir tests/api test`（串行；与 E2E 禁止并行） |
| 文档/领域 | 方案与领域口径 | 本计划、独立 API spec、领域模型三处口径一致；无手工历史清单追加 | `docs/engineering/plan/**`、`docs/knowledges/domain/**` | 人工/PR 评审核对 |
| L4 E2E | 零新增 | 既有跨服务核心闭环无选择器/文案引用受影响；如需回退验证与 API 串行 | `tests/e2e/src/workflow*.spec.ts`、`workgroup.spec.ts` | `pnpm --dir tests/e2e run typecheck`（如需执行与 API 串行） |

**回归底线**：既有 `ResourceScopePanel.test.tsx`、`ResourceScopePanel.browser.test.tsx`、`WorkflowTopBar.test.tsx`、`WorkflowInstancePage.test.tsx`、`WorkflowGraphView.test.tsx`、`WorkflowGraphView.browser.test.tsx`、`WorkflowInstanceCard.test.tsx`、`WorkflowsIndexPage.test.tsx`、`WorkflowDetailRefactor.test.tsx`、`WorkgroupPage.test.tsx` 中与本次无关的行为断言不得因删除或弱化而通过；旧断言必须替换为「旧呈现不存在 + 新入口/呈现成立」的双向断言。L3 新增用例在现有后端基线上应直接通过，若失败先复核环境/夹具而非改生产代码。

## 6. 数据模型与迁移执行顺序

### 6.1 数据库 / 缓存 / 契约模型映射

| 对象 | 本次改动 | 说明 |
|---|---|---|
| MongoDB 集合（`workflowinstances`、`resourcescopes`、`workgroups`、`sessions`、`gateways` 等） | **无** | 不新增/修改集合、字段、枚举、索引、迁移脚本或数据回填；详情/列表/摘要读取既有字段与派生读模型。 |
| Migration 账本 | **无新增编号/脚本** | 无 `autoIndex` 变更；既有迁移配置与启动顺序不变。 |
| GraphQL / OpenAPI / WebSocket / 内部契约 | **无** | 见 §3.1；零字段、零类型、零入参、零错误码、零事件变更；`contracts/` 与生成物零 diff。 |
| Redis 键 / 频道 / Apollo 规范化缓存 | **无** | 不新增/修改缓存键、失效策略或轮询；继续复用 `WorkflowInstance:<id>`、`HOME_OVERVIEW`、`GET_WORKFLOW_INSTANCES`；释放/重试 mutation 的 `refetchQueries` 仍为 `[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]`，详情页仍 `refetch` 详情并 `refetchHomeOverview`。 |
| 浏览器运行态（非持久化） | 新增组件本地状态 | `ResourceScopePanel` 明细展开态 `useState(false)`（仅 `drawer` 变体使用，随组件挂载/实例 `key` 重置，不持久化、不随轮询重置）；既有 `inspectorOpen` 由顶栏「实例资源」与「资源未释放」入口共用；`currentScope`/`resultOverride`/`pendingAction`/`actionError` 语义不变。 |
| 浏览器持久化 | **无新增** | 不新增 `localStorage`/`sessionStorage`/Cookie；既有 `workflow-view-mode` 不变；抽屉开关与明细展开不持久化。 |
| 领域模型文档 | **无进一步改动** | 上游已同步 `60-工作流/00`、`60-工作流/01`、`E0-资源进程域/00` 的界面呈现口径；本次实现与之一致，无需再改索引/上下文地图或聚合字段。 |

### 6.2 迁移与发布执行顺序

```mermaid
flowchart LR
    A["1. 源码与测试改动<br/>agent-web 呈现层 + L2 测试 + 本计划/API spec"] --> B["2. 本地与 CI 验证<br/>L1 graphql:check/build + L2 unit/browser + lint + UIUX 守卫"]
    B --> C["3. 后端零改动回归<br/>五子项目单测/构建 + L3 新增契约回归 + 既有相关套件"]
    C --> D["4. 无数据库迁移 / 无后端服务发布<br/>contracts、servers、packages、deploy、aspire 零 diff"]
    D --> E["5. 发布 agent-web 静态产物<br/>刷新前端资源；无需重启后端/控制器"]
    E --> F["6. 发布后冒烟<br/>详情顶部无资源区、抽屉资源区块与操作、顶栏入口、归档提醒、画布去行、列表无角标、工作组页不回归"]
    F --> G["7. 回滚（如需要）<br/>切回上一版 agent-web 静态产物；无数据/迁移/配置回退"]
```

1. **无新增 migration 编号/脚本**：`servers/**` 与数据库模型零改动，既有迁移账本与集合索引不变。
2. **无数据回填/兼容处理**：前端仅消费既有读模型；`resourceUnreleased`、`resourceScope` 字段与派生公式不变。
3. **发布顺序**：仅按既有前端发布流程更新 `agent-web` 构建产物；后端服务、控制器、worker/archiver 镜像无需发布或重建。
4. **缓存刷新**：前端静态资源按既有缓存策略更新；发布后确认新 bundle 生效（抽屉区块、详情顶部无资源区、画布无实例资源行、列表无角标可作为肉眼验收入口）。

## 7. 上线单

### 7.1 发布步骤（仅前端静态产物；无后端/数据发布）

1. **发布前准备**：
   - 确认变更范围仅包含 `apps/agent-web`、`docs/engineering/plan/20261226-feat-workflow-ui-noise-reduction*.md` 与（实现阶段）`tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts`；确认 `contracts/`、`servers/`、`packages/`、`deploy/`、`aspire/` 无代码 diff，`apps/agent-web/src/graphql/generated/*` 无 diff。
   - 本地/CI 通过：agent-web `graphql:check`/`lint`/`build`/`test:unit`/`test:browser`；后端五子项目单测回归；L3 新增 `API-WFNR1~8` 与既有相关套件串行通过；至少一次 `WorkgroupPage.test.tsx` 回归确认 `ResourceScopePanel` 默认 `full` 变体不回归。
2. **发布 `agent-web`**：
   - 按现有前端构建发布流程部署 `apps/agent-web` 新产物（如 monorepo 镜像统一打包静态资源，则按既有镜像构建流程更新对应前端镜像；不涉及后端服务、控制器与数据库）。
   - 验证新产物加载：
     - **详情页顶部**：根流程/继承子流程实例顶部均不再出现资源进程域面板/继承横幅，无 `workflow-resource-scope-anchor` 占位与页内滚动；普通共享/无作用域实例无空占位与降级误报；画布/列表视图紧接顶栏与警示区。
     - **「实例资源」抽屉**：打开后顶部可见「资源进程域」区块（根流程或子流程继承提示），说明文案包含进程资源域；根流程可见状态、未释放提醒、异常原因、紧凑摘要（活跃会话/关联子流程/端口映射）与释放/重试按钮；执行模式/子流程/端口映射/已清理历史默认收在可键盘展开的「资源明细」；无作用域实例不展示该区块。
     - **顶栏入口**：有未释放资源时顶栏「资源未释放」可见；点击打开「实例资源」抽屉且不滚动跳转；标题/可访问性文案为「查看实例资源」语义；移动端保持既有隐藏警示胶囊行为（通过「实例资源」图标按钮打开抽屉）。
     - **释放/重试/归档**：抽屉内立即释放、重试释放、重试清理旧控制器残留可用；成功/失败反馈清晰，抽屉保持打开，状态/提醒/按钮与顶栏入口收敛；归档仍有未释放资源实例时弹窗提醒与快捷释放保留；已归档实例仍可在抽屉查看/释放/重试。
     - **画布**：顶部仅保留「适配视图」「定位执行中节点」，无实例资源行；首节点不被工具条遮挡；节点级资源标识、自动定位与 fitView 不回归。
     - **列表/侧边栏**：工作流卡片与列表页不再显示「资源未释放」角标；名称、状态徽标、不可用徽标、接续按钮、工作目录、筛选、分页与相对时间不回归。
     - **工作组详情页/归档弹窗**：资源进程域面板与继承标识保持完整（`full` 变体不回归）。
   - 验证网络行为（浏览器 DevTools/Network）：详情页轮询间隔仍为常规 5s / `PROVISIONING`/`RELEASING` 2s；打开/关闭抽屉不产生新增查询或额外轮询；列表/首页请求次数与既有口径一致。
3. **观察与归档**：观察 §7.3 指标与前端错误反馈；更新 PR 与验收记录；无需后端变更单或迁移执行单。

### 7.2 回滚方案

| 场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| `agent-web` 发布后呈现/交互异常（顶部仍有资源区或抽屉无资源区块、释放/重试入口不可用、顶栏入口异常、画布资源行/列表角标未按预期移除或误伤工作组页） | 切回上一版 `agent-web` 静态产物/镜像并滚动前端服务（或刷新 CDN/静态资源版本）；无需后端/数据库操作。 | 无数据模型/契约/缓存键变更，回滚即时生效；浏览器需强刷或等待既有缓存策略失效；服务端无状态残留。 |
| 归档提醒或手动释放链路异常 | 同上切回上一版前端产物；若确认服务端语义异常，按既然后端回滚流程排查（本次后端零改动）。 | 资源数据未变；已提交的释放/重试请求结果由既有服务端状态机/persistence 保留，不依赖前端回滚。 |
| L3 新增契约回归测试失败 | 不涉及生产回滚；按独立 API spec 失败判定核对夹具/环境/契约漂移；若确认为真实契约漂移则停止发布并回退上游方案评审。 | 后端零改动，测试失败不改变已上线前端安全性。 |

### 7.3 监控告警

- **无新增后端日志字段/指标/告警规则**；沿用既有观测与 `agent-api`/`controller-api` 监控。重点观察：
  - GraphQL 请求量：`GetWorkflowInstance` 详情查询与 `ReleaseResourceScope`/`RetryReleaseResourceScope` mutation 频率、错误率与延迟与发布前基线一致，无新查询或轮询放大；列表/首页 `GET_WORKFLOW_INSTANCES`/`HOME_OVERVIEW` 请求量与缓存命中不因角标移除异常波动。
  - 工作流详情释放/重试：`releaseResourceScope`/`retryReleaseResourceScope` 成功/失败日志与 `ResourceScope.status`（`RELEASING`/`RELEASED`/`RELEASE_FAILED`）分布无异常回退；原有 `releaseError`/`staleBindings` 可观测性保持。
  - 控制器/资源释放链路：`scope:release` 命令、`scope:status` 事件、控制器离线/失败率不因前端变化上升。
  - 前端体验：无新增 `console.*` 输出（遵循 `src/lib/logger.ts` 与 `no-console` 守卫）；关键前端错误反馈（释放/重试失败 toast/内联）无异常升高；发布后人工冒烟指标（一次性）：详情顶部资源区高度 = 0、无锚点残留、抽屉资源区块可见/可展开、画布无实例资源行、列表/侧栏无未释放角标、工作组页 `full` 变体正常。

### 7.4 环境变量清单

| 变量 | 所属服务 | 改动 | 说明 |
|---|---|---|---|
| 无新增/修改/删除环境变量 | 全部 | — | `apps/agent-web` 不新增 `VITE_*`；`servers/*`、`packages/agent-controller` 无新配置；`deploy/`、`aspire/` 零变更；无新 Secret、端口、频道、依赖包或 manifest 变更；`tests/api` 新增套件仅复用既有 `API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL`，无新增测试开关。 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `apps/agent-web/src/pages/WorkflowInstancePage.tsx:33-34` 引入 `ResourceScopePanel`/`InheritedScopeBadge`；`355-359` `onOpenResourceScope` 执行 `document.getElementById('workflow-resource-scope-anchor')?.scrollIntoView`；`373-396` 在顶栏/警示横幅之后条件渲染 `InheritedScopeBadge` 或 `ResourceScopePanel`（`id="workflow-resource-scope-anchor"`、`data-testid="workflow-resource-scope-section"`、`scroll-mt-2`）；`285-290` `refreshResourceScopeRelated` 并发 `refetch` + `refetchHomeOverview`；`75-77` release mutation `refetchQueries: [HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]`；`96-105` 详情查询 5000ms/2000ms 轮询、`notifyOnNetworkStatusChange:false`、`loading && !data`；`269`/`523` 使用 `shouldShowUnreleasedBadge` 驱动归档提醒与弹窗。 | 按提案 §5.2/§5.3/§5.6 移除顶部区块与锚点/滚动逻辑；顶栏两个入口共用 `setInspectorOpen(true)`；保留归档与轮询逻辑并透传 `refreshResourceScopeRelated` 给抽屉；不新增查询/轮询。 |
| F2 | `apps/agent-web/src/components/workflow/WorkflowInspectorDrawer.tsx:13-17` Props 仅 `open/onOpenChange/instance`；`31-54` Sheet 内 Header + Description 仅提黑板/垃圾桶/PR/提示词；内容区 `BlackboardPanel key={instance.id}` 后接 `WorkflowContextPanel`，无资源进程域区块，`sm:max-w-lg`。 | 新增可选 `onScopeUpdated`；顶部插入资源区块并带 `key={instance.id}`；说明文案补充进程资源域；不改变既有 Sheet 宽度与内容顺序。 |
| F3 | `apps/agent-web/src/components/resource-scope/ResourceScopePanel.tsx:34-44` Props 无 variant；`62-65` 本地状态 `currentScope/resultOverride/pendingAction/actionError`；`129-361` 现为标题行（含执行模式标签）/三列摘要卡/降级与释放失败/子流程列表/端口映射列表/失败旧绑定/`<details data-testid="resource-scope-stale-history">` 已清理历史/`actionError`/操作按钮；按钮按 `shouldShowReleaseResource`/`shouldShowRetryRelease`/`canRetryStaleBindingsOnly` 展示；`useEffect` 仅同步 `scope` 与 `resultOverride`，不触碰本地展开态（新增后需保证）。 | 新增 `variant` 缺省 `'full'` 保持工作组页；`drawer` 分支按提案 §5.1 重排；保留既有 testid 与 mutation 语义；不复制公共 helper/按钮逻辑；`drawer` 已清理历史统一收进单一明细、无 `<details>` 嵌套。 |
| F4 | `apps/agent-web/src/components/resource-scope/InheritedScopeBadge.tsx:6-37` 展示「继承自根流程进程域」+ `rootPathForScope` 链接，无释放/销毁按钮，`scope` 为空返回 null。 | 直接复用于抽屉 `INHERITED` 分支，零源码改动。 |
| F5 | `apps/agent-web/src/components/workflow/WorkflowTopBar.tsx:28/135-146` 未释放入口按 `shouldShowUnreleasedBadge(instance.resourceUnreleased)` 渲染，`title="查看资源进程域"`，`hidden ... sm:inline-flex`，点击 `onOpenResourceScope`；`64-67` `resourceCount = blackboard.length + pullRequestLinks.length + additionalPrompts.length`（不含 `resourceScope`）；`40-41` 注释仍为页内跳转语义。 | 按提案 §5.3 改标题/可访问性文案与注释；保留条件、点击回调接口、移动端隐藏与计数公式（不把资源进程域计入计数）。 |
| F6 | `apps/agent-web/src/components/workflow/WorkflowGraphView.tsx:24` 引入 `ResourceChips`；`219-232` 顶部 chrome 在 `viewModel.instanceResources.length > 0` 时渲染 `data-testid="instance-resource-row"` + 标签「实例资源」+ `ResourceChips`；`233-255` 为工具条两按钮；`52-56` 注释提「实例资源栏 + 工具条」；`graph/graph-layout.ts:97/103/566` 保留 `instanceResources` 归属模型；`WorkflowNodeCard` 仍用节点级 `ResourceChip`。 | 仅删除顶部行与该处 `ResourceChips` 使用及注释；保留 `graph-layout` 归属模型、节点卡片资源与全部布局/定位逻辑。 |
| F7 | `apps/agent-web/src/components/workflow/WorkflowInstanceCard.tsx:4/98-105` 引入 `shouldShowUnreleasedBadge` 并在第二行渲染 `workflow-instance-resource-unreleased`；`apps/agent-web/src/pages/WorkflowsIndexPage.tsx:26/247-254` 引入并在卡片右上角渲染 `workflow-index-resource-unreleased`；侧边栏 `WorkflowsPanel` 通过 `WorkflowInstanceCard` 渲染卡片、自身无角标逻辑；`WorkflowsIndexPage` 列表仅依赖既有 `useQuery`。 | 仅删除两处 import/角标 DOM；保留其他徽标/接续/筛选/分页/请求逻辑；侧边栏随卡片组件生效。 |
| F8 | `apps/agent-web/src/pages/WorkgroupPage.tsx:39-40/456-468` 仍按 `InheritedScopeBadge` + `ResourceScopePanel`（未传 variant）；`WorkgroupPage.tsx:388/556` 与 `components/sidebar/WorkgroupsPanel.tsx:76` 仍使用 `shouldShowUnreleasedBadge`；`components/workgroup/WorkgroupArchiveDialog.tsx` 独立于 workflow 归档弹窗。 | 默认 `full` 变体 + 不改 `lib/resource-scope.ts` 保证工作组页与列表零回归；本次不修改上述文件。 |
| F9 | 既有契约与生成物（`contracts/workflow.graphql`、`resource-scope.graphql`、`home.graphql`，`apps/agent-web/src/graphql/generated/operations.ts`）已包含详情 `resourceScope`/`resourceScopeRelation`/`isolationMode`/`resourceUnreleased`、列表/首页 `resourceUnreleased`、`ResourceScope` 字段与两个 mutation；`apps/agent-web/src/graphql/__tests__/resource-scope.test.ts` 已校验选择集。 | 零契约/生成物改动；L1 执行 `graphql:check`/`build` 守卫；L3 契约守卫用例锁定字段/枚举未漂移。 |
| F10 | 既有测试基线：`WorkflowInstancePage.test.tsx:901-1189` 断言顶部 `workflow-resource-scope-section`/面板/继承徽标；`WorkflowTopBar.test.tsx:151-158`、`WorkflowInstanceCard.test.tsx:125-134`、`WorkflowsIndexPage.test.tsx:352-369` 断言角标/入口；`WorkflowGraphView.test.tsx:217-233` 断言 `instance-resource-row`；`WorkflowGraphView.browser.test.tsx:464-489` 断言资源行存在且不遮挡首卡；`ResourceScopePanel.test.tsx:82-304` 与 `.browser.test.tsx:95-115` 覆盖 full 变体；`WorkflowDetailRefactor.test.tsx:123-202` 覆盖顶栏/抽屉/黑板/PR。 | 全部按 §3.3.2 更新为「旧呈现不存在 + 新入口/抽屉/明细成立」的表征断言，保留同文件其他行为回归；`WorkgroupPage.test.tsx`、`InheritedScopeBadge.test.tsx`、`ui-ux-standards.test.ts` 零改动仅回归。 |
| F11 | `tests/api/src/agent-api/workflow-resource-scope-support.ts` 已提供 `createUser`/`createWorkspace`/`registerFakeController`（默认能力 `supported/cgroupV2/dockerProxy` 为 true、`flags.failRelease` 可变）、`setupActiveWorkflow`（默认 `SUB_WORKER`、等待 scope `ACTIVE`）、`queryWorkflowInstance`/`listWorkflowInstances`/`homeWorkflowInstances`/`archiveWorkflowInstance`/`releaseResourceScope`/`retryReleaseResourceScope`/MCP 工具调用/`readScopeDoc`/`setScopeFields`/`seedStaleBinding`/`seedLegacyWorkflow`/`gql`/`gqlError`/`waitFor` 等；`tests/api/src/agent-api/workflow-resource-scope.test.ts` 已有同类真实链路方案可复用。 | L3 API spec 可直接复用同一底座，不新增第二套 mock；新增 `workflow-ui-noise-reduction.test.ts` 仅聚焦本次前端呈现依赖的既有契约回归。 |
| F12 | `docs/knowledges/domain/60-工作流/00-上下文概览.md:257`、`01-聚合与实体.md:114`、`E0-资源进程域/00-上下文概览.md:122` 已在提交 `50642004` 同步「列表不再展示未释放角标、详情页资源状态在「实例资源」抽屉展示」口径；领域模型索引与上下文地图无变化。 | 领域事实与方案一致；本计划不新增领域事实，不修改这三份文档（若实现发现代码与口径不一致再按代码回写）。 |

### 8.2 计划期裁决（含上游审核 4 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| D1 | **资源进程域呈现兼容策略**（提案 D2） | `ResourceScopePanel` 新增 `variant?: 'full' \| 'drawer'`，缺省 `'full'`；`WorkflowInspectorDrawer` 显式传 `variant="drawer"`，`WorkgroupPage` 不传保持完整面板。 | 保证工作组详情页零回归；仅工作流抽屉走紧凑层级；落点 §3.3.1、T-WFNR-WEB1/4。 |
| D2 | **已清理旧控制器历史在 drawer 变体的折叠层级**（上游待确认 1） | **统一收进单一「资源明细」区域**，不在明细内再套 `<details>`；`full` 变体继续保留既有独立 `<details data-testid="resource-scope-stale-history">`。drawer 明细内执行模式/子流程/端口映射/已清理历史任一为空时不渲染该分组标题。 | 对齐 PRD §3.2/§3.5 与技术方案 §5.1 单一可展开区域意图，避免双层折叠与空分组噪音；落点 §3.3.1 `ResourceScopePanel.tsx`、T-WFNR-WEB2/3。 |
| D3 | **移动端顶栏「资源未释放」入口可见性**（上游待确认 2） | **维持现状**：保留 `hidden ... sm:inline-flex`，不新增移动端警示胶囊；不在「实例资源」图标按钮上新增状态提示点。移动端用户仍可经「实例资源」图标按钮打开抽屉查看未释放提醒与释放/重试；归档确认弹窗提醒照常。 | 不扩大 UI 变更面，避免新增移动端顶栏元素与额外交互评审；PRD 未要求移动端警示胶囊可见；落点 §3.3.1 `WorkflowTopBar.tsx`、T-WFNR-WEB5、§7.1 冒烟。 |
| D4 | **抽屉内 `ResourceScopePanel` 实例切换隔离与顶栏回调形状**（上游待确认 3） | 抽屉内资源区块（`ResourceScopePanel`/`InheritedScopeBadge` 外层）绑定 `key={instance.id}`，确保任何实例切换都重置「资源明细」展开态与局部 `actionError`（与既有 `BlackboardPanel key={instance.id}` 一致）；`WorkflowTopBar` 保留独立 `onOpenInspector` 与 `onOpenResourceScope` 两个回调 prop，详情页两者均指向 `setInspectorOpen(true)` 同一幂等打开动作。 | 回调分离便于单测区分两个入口语义，页面层共用状态避免双抽屉；`key` 兜底防止异常切换残留；落点 §3.3.1 `WorkflowInspectorDrawer.tsx`/`WorkflowInstancePage.tsx`/`WorkflowTopBar.tsx`、T-WFNR-WEB4/5/6。 |
| D5 | **顶栏「实例资源」计数徽标口径**（上游待确认 4） | **保持既有公式**：`blackboard.length + pullRequestLinks.length + additionalPrompts.length`，不计入 `resourceScope`；补充测试守卫（带 `resourceScope` 的实例计数不变化）。 | 进程资源域是运行态区块而非条目集合，未释放时另有警示入口；避免改变既有顶栏徽标语义；落点 §3.3.1 `WorkflowTopBar.tsx`、T-WFNR-WEB5。 |
| D6 | **抽屉数据来源与刷新收敛** | 不新增查询/轮询；抽屉复用详情页已加载 `instance` 数据与既有 mutation；`ResourceScopePanel` 通过 `refetchQueries={[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]}` 触发列表/摘要刷新，`onScopeUpdated` 透传详情页 `refreshResourceScopeRelated`（详情 `refetch` + `refetchHomeOverview`）；释放/重试成功后抽屉保持打开，状态/提醒/按钮/顶栏入口收敛。 | 遵守提案 D6 与 `frontend-rules.md` Apollo v4 轮询守则（`loading && !data`、不卸载页面/抽屉），避免抽屉成为第二个数据源；落点 §3.3.1、T-WFNR-WEB4/6。 |
| D7 | **页内锚点与滚动逻辑清理彻底性** | 删除 `workflow-resource-scope-anchor` id、`workflow-resource-scope-section` 顶部容器、`scroll-mt-2`、`getElementById(...).scrollIntoView(...)`；顶栏入口只改状态打开抽屉，不执行任何滚动调用；测试双向断言旧锚点不存在且抽屉打开。 | 避免移除顶部面板后留下悬空跳转/空白占位；落点 §3.3.1 `WorkflowInstancePage.tsx`、T-WFNR-WEB6。 |
| D8 | **无作用域与继承实例的抽屉区块分支** | 与既有页面条件保持同口径：`resourceScopeRelation === 'INHERITED' && resourceScope` 渲染 `InheritedScopeBadge`；否则 `resourceScope` 存在渲染 `ResourceScopePanel(variant="drawer")`；`resourceScope` 为空（普通共享/旧数据）不渲染任何资源区块、不展示降级或空态；`INHERITED` 不提供释放/销毁按钮。 | 对齐提案 §5.1 与 PRD §3.5 边界；落点 §3.3.1 `WorkflowInspectorDrawer.tsx`、T-WFNR-WEB4/6。 |
| D9 | **归档提醒、快捷释放与 `shouldShowUnreleasedBadge` 公共口径** | 保持 `WorkflowInstancePage` 归档入口与 `ReleaseResourceScopeDialog` 使用 `shouldShowUnreleasedBadge(instance.resourceUnreleased)`；`lib/resource-scope.ts` helper 与 `full` 变体行为不删不改；已归档实例仍可打开抽屉释放/重试。 | 提案 D4 仅移除列表界面角标，保留字段/数据链路与归档能力；落点 §3.3.1、T-WFNR-WEB6、API-WFNR4。 |
| D10 | **零后端改动下的 API 集成测试 spec 定位** | 产出**契约回归/表征型**独立 spec（`API-WFNR1~8`），验证 `agent-api` 既有 GraphQL 字段选择集、`resourceUnreleased`/`ResourceScope` 读模型与释放/重试/归档/权限语义未被破坏；在现有后端基线上应直接 GREEN，若 RED 先查环境/夹具/服务，确认真实契约漂移则停止实现并打回上游方案评审，不得修改后端生产代码。 | 遵守提案「零 GraphQL/OpenAPI/事件/错误码/后端改动」；`frontend-testing-architecture.md` 分层与 `tests/api/AGENTS.md` 串行约束；落点 §3.5、独立 API spec。 |
| D11 | **领域模型同步与上游文档** | 领域模型无影响，不改 `docs/knowledges/domain/*`（上游三份文档已同步呈现口径）；本节点不修改上游 PRD/提案语义；实现期如发现代码与领域模型不一致，以代码为准回写并在 PR 说明。 | `common-rules.md` Domain Model Sync；上游方案审核通过结论确认口径一致；落点 §8.1 F12、§4.2。 |
| D12 | **抽屉布局与可访问性/溢出防线** | `drawer` 变体使用语义 Token 与既有组件；最小字号 `text-xs`（12px）；摘要计数 `tabular-nums`；长文本/地址 `min-w-0` + `wrap-anywhere`/`break-all`；明细切换用原生 button + `aria-expanded`/`aria-controls` 支持键盘 Enter/Space；禁止多层卡片嵌套（用分割线/浅底色分组，明细内容不再套 `details`）；L2 browser 以 `expectNoHorizontalOverflow` 断言 375px 无溢出。 | 遵守 `ui-ux-standards.md` §2/§6 与 `frontend-rules.md` 布局溢出约束；落点 §3.3.1 `ResourceScopePanel.tsx`、T-WFNR-WEB-B1。 |
| D13 | **L4 E2E 策略** | 本需求交互/文案/布局全部由 L2 覆盖，后端语义由 L3 回归覆盖，**不新增全栈 E2E**；既有 E2E 未引用被移除选择器/文案，必要时仅做回归记录且与 L3 串行。 | `frontend-testing-architecture.md` §6 准入红线（单需求 ≤1~2 条且禁止重复覆盖，纯 UI 下沉 L2）；落点 §5 测试矩阵。 |

## 9. 验收 checklist

- [ ] **契约与后端零改动**：`contracts/workflow.graphql`、`contracts/resource-scope.graphql`、`contracts/home.graphql`、`contracts/observability.md`、`apps/agent-web/src/graphql/generated/*` 无 diff；`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 生产代码零 diff；后端五子项目单测/构建回归通过；`graphql:check` 与 `agent-web build` 通过。
- [ ] **详情页顶部去资源区**：`WorkflowInstancePage` 不再渲染 `ResourceScopePanel`/`InheritedScopeBadge` 顶部区块与 `workflow-resource-scope-anchor`/`workflow-resource-scope-section`/`scroll-mt-2`；不存在 `getElementById(...).scrollIntoView`；根流程/子流程首屏均无顶部资源区或空白占位；普通共享/无作用域实例无降级误报；画布/节点树紧接顶栏与警示区。
- [ ] **「实例资源」抽屉顶部资源进程域**：`WorkflowInspectorDrawer` 顶部渲染资源进程域区块（根流程 `ResourceScopePanel variant="drawer"`，子流程 `InheritedScopeBadge`，无 scope 不渲染）；说明文案包含进程资源域；资源区块先于黑板/垃圾桶/PR/追加提示词；`key={instance.id}` 隔离实例。
- [ ] **drawer 变体信息层级**：状态、未释放提醒、降级原因、释放失败原因、旧控制器残留失败项（来源控制器+失败原因+重试入口）、紧凑摘要（活跃会话/关联子流程/端口映射，一行且 `tabular-nums`）与操作按钮（立即释放/重试释放/重试清理旧控制器残留）始终可见；执行模式、关联子流程明细、端口映射明细与已清理旧控制器历史默认收起于单一「资源明细」；明细可键盘展开/收起（`aria-expanded`/`aria-controls`），prop 刷新不重置展开态；无嵌套 `<details>`、空分组不渲染标题；`full` 变体行为与工作组页零回归。
- [ ] **抽屉内操作与刷新收敛**：立即释放、重试释放、重试清理旧控制器残留调用既有 mutation 与变量；成功/失败反馈清晰；`onScopeUpdated` 触发详情 `refetch` + `refetchHomeOverview`，mutation `refetchQueries` 仍为 `[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]`；成功后抽屉保持打开，状态/提醒/按钮/顶栏入口收敛；无新增查询/轮询，5s/2s 轮询与 `loading && !data` 不卸载。
- [ ] **顶栏入口**：`resourceUnreleased=true` 才展示「资源未释放」入口；点击打开「实例资源」抽屉（不滚动跳转）；`title`/可访问性文案为「查看实例资源」语义且不含「查看资源进程域」；保留「资源未释放」可见文字与 `hidden ... sm:inline-flex` 移动端行为；「实例资源」计数徽标仍为黑板+关联 PR+追加提示词，不含资源进程域；重复点击/已打开幂等。
- [ ] **归档与已归档实例**：归档仍有未释放资源的实例先弹 `ReleaseResourceScopeDialog` 提醒，快捷「立即释放资源」不自动归档，选择「仍要归档」可正常归档；已归档实例仍可从抽屉查看资源状态并执行释放/重试。
- [ ] **画布顶部去重**：`WorkflowGraphView` 不再渲染 `instance-resource-row`/顶部「实例资源」标签/`ResourceChips` 顶部使用；仅保留「适配视图」「定位执行中节点」按钮（无执行中节点时禁用并提示原因）；首节点不被工具条遮挡；节点级资源标识、`fitView`、自动定位、`pickFocusWindow`、两阶段布局与 `graph-layout` 归属模型不回归。
- [ ] **列表角标移除**：`WorkflowInstanceCard` 与 `WorkflowsIndexPage` 即使在 `resourceUnreleased=true` 时也不渲染「资源未释放」角标/文案；侧边栏卡片与列表页的名称、状态圆点/徽标、不可用徽标、接续按钮、工作目录、控制器/节点摘要、相对时间、四档筛选、分页/加载更多与请求次数不变；`lib/resource-scope.ts` 公共 helper 保留。
- [ ] **前端测试**：`ResourceScopePanel.test.tsx`、`ResourceScopePanel.browser.test.tsx`、`WorkflowDetailRefactor.test.tsx`、`WorkflowTopBar.test.tsx`、`WorkflowInstancePage.test.tsx`、`WorkflowGraphView.test.tsx`、`WorkflowGraphView.browser.test.tsx`、`WorkflowInstanceCard.test.tsx`、`WorkflowsIndexPage.test.tsx`、`WorkflowsIndexPage.browser.test.tsx`、`WorkgroupPage.test.tsx`、`ui-ux-standards.test.ts` 全部通过；agent-web `lint`/`build`/`test`（unit + browser）通过；无微字号/硬编码色值/嵌套卡片回归，375px 抽屉与资源明细无横向溢出。
- [ ] **L3 API 集成**：独立 spec `docs/engineering/plan/20261226-feat-workflow-ui-noise-reduction-api-spec.md` 落地 `tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts`；`API-WFNR1~8` 全部通过（缺依赖环境变量用例显式 skip 并标注）；既有 `workflow-resource-scope.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts` 串行回归通过；未与 `tests/e2e` 并行同一套服务。
- [ ] **文档与领域模型**：本计划与独立 API spec 已提交 `feature/20261226-workflow-ui-noise-reduction` 分支（随主 PR #925）；上游三份领域文档口径与代码一致，未修改索引/上下文地图或业务模型；无手工历史文档清单追加。
- [ ] **上线单**：发布步骤（仅 agent-web 静态产物、发布后逐项冒烟）、回滚方案（切回上一版前端产物）、监控告警（请求量/错误率/释放状态/前端冒烟）、环境变量清单（无新增/修改/删除）评审确认。
- [ ] **PR 联动**：本节点产物提交后使用 `linkPullRequest` 关联主 PR [#925](https://github.com/Deliay/z-agent-gear/pull/925) 到当前工作流节点；如收到评审意见逐条处理并在 PR 回复。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261226-workflow-ui-noise-reduction.md]]
- 关联技术提案：[[../proposals/20261226-feat-workflow-ui-noise-reduction.md]]
- 独立 API 集成测试 spec：[[20261226-feat-workflow-ui-noise-reduction-api-spec.md]]
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/E0-资源进程域/00-上下文概览.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 契约：`contracts/workflow.graphql`、`contracts/resource-scope.graphql`、`contracts/home.graphql`
- 代码入口：`apps/agent-web/src/pages/WorkflowInstancePage.tsx`、`apps/agent-web/src/pages/WorkflowsIndexPage.tsx`、`apps/agent-web/src/components/workflow/WorkflowInspectorDrawer.tsx`、`apps/agent-web/src/components/workflow/WorkflowTopBar.tsx`、`apps/agent-web/src/components/workflow/WorkflowGraphView.tsx`、`apps/agent-web/src/components/workflow/WorkflowInstanceCard.tsx`、`apps/agent-web/src/components/resource-scope/ResourceScopePanel.tsx`、`apps/agent-web/src/components/resource-scope/InheritedScopeBadge.tsx`、`apps/agent-web/src/lib/resource-scope.ts`、`tests/api/src/agent-api/workflow-resource-scope-support.ts`

```bash
# 前端 L1（契约与静态类型）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 前端 L2 unit（先红后绿，按需单跑）
pnpm --dir apps/agent-web test -- run \
  src/components/resource-scope/__tests__/ResourceScopePanel.test.tsx \
  src/components/workflow/__tests__/WorkflowDetailRefactor.test.tsx \
  src/components/workflow/__tests__/WorkflowTopBar.test.tsx \
  src/pages/__tests__/WorkflowInstancePage.test.tsx \
  src/components/workflow/__tests__/WorkflowGraphView.test.tsx \
  src/components/workflow/__tests__/WorkflowInstanceCard.test.tsx \
  src/pages/__tests__/WorkflowsIndexPage.test.tsx \
  src/pages/__tests__/WorkgroupPage.test.tsx \
  src/__tests__/ui-ux-standards.test.ts

# 前端 L2 browser（真实 Chromium）
pnpm --dir apps/agent-web run test:browser -- \
  src/components/resource-scope/__tests__/ResourceScopePanel.browser.test.tsx \
  src/components/workflow/__tests__/WorkflowGraphView.browser.test.tsx \
  src/pages/__tests__/WorkflowsIndexPage.browser.test.tsx

# 前端全量 + lint
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web test

# 后端零改动回归（按各包 package.json 实际脚本）
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# L3 API（仅 Aspire 编排；串行；禁止与 E2E 并行同一套服务）
aspire start && aspire wait agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workflow-ui-noise-reduction.test.ts
pnpm --dir tests/api test
```
