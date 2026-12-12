---
description: 工作流图形画布排版与节点卡片视觉重塑实现计划——从已评审 PRD/技术方案拆解 contract/backend/frontend/infra/qa 任务，给出 agent-web 精确文件改动（两阶段布局、卡片三段式与 PR 去重、审批单入口与抽屉聚焦、连线语义色与阶段带、多 Harness 模型名、画布 chrome 与交互）、TDD/DDD 落点、测试矩阵、零迁移执行顺序、上线单与代码事实核对/计划期裁决
type: Permanent
---

# 工作流图形画布排版与节点卡片视觉重塑 - 实现计划

**功能名称**: 工作流图形画布（图形视图）排版与节点卡片视觉重塑
**关联 PRD**: [`docs/product/draft/20261211-workflow-graph-canvas-redesign.md`](../../product/draft/20261211-workflow-graph-canvas-redesign.md)（v1.1）
**关联技术方案**: [`docs/engineering/proposals/20261211-feat-workflow-graph-canvas-redesign.md`](../proposals/20261211-feat-workflow-graph-canvas-redesign.md)（v1.0，PR #776 已评审通过）
**计划版本**: v1.0
**创建日期**: 2026-12-11
**作者**: ZeroAsh Agent（工作流产出）
**feat-branch**: `feature/20261211-workflow-graph-canvas-redesign`（基线：`origin/main` @ `c1595bf2`）
**需求来源**: GitHub Issue [Deliay/z-agent-gear#770](https://github.com/Deliay/z-agent-gear/issues/770)
**主 PR**: [Deliay/z-agent-gear#776](https://github.com/Deliay/z-agent-gear/pull/776)
**领域模型影响**: **无影响**。本计划只拆解呈现层与交互层任务，不新增/修改领域概念、聚合、状态机、领域事件、权限与多租户边界；`docs/knowledges/domain/**` 不写入（判定依据见 §4.2 与 PRD「六、领域模型影响」、提案 §1.4）。

> **边界声明**：本计划是技术方案到可执行任务的**拆解**，不重复技术方案本身。架构、内部视图契约、布局算法参数依据、数据模型与决策以提案为准并引用其路径；本文只负责子项目任务、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移顺序、上线单、代码事实核对与验收 checklist。
>
> **零后端/零契约结论**：本次不新增/修改任何 GraphQL / OpenAPI / AsyncAPI 契约；`agent-api`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller`、`admin-web` 均**零代码改动**。API 集成测试 spec 以「既有契约 + 本次新增消费维度（按 Harness 逐类型查询）」的**可执行回归**形式独立交付，见 [`20261211-feat-workflow-graph-canvas-redesign-api-spec.md`](./20261211-feat-workflow-graph-canvas-redesign-api-spec.md)。

## 1. 目标与范围

### 1.1 目标

按提案 §5 的机制拆解为可执行任务，落地工作流图形视图的呈现与交互重塑：

1. **排版正确**：两级布局（结构估算首帧 → `node.measured` 二次校正）+ 2px 量化布局签名，保证任意数据状态下节点矩形互不相交、节点与连线不相交、5s 轮询零重排/零位置跳变、手势不被打断。
2. **信息单源**：PR/检查项只在 `prLinks` 渲染一次；`resources` 剥离 PR；「+N」只统计产物/提示词且始终可见可点；完成态不再出现第二处「已完成」文本。
3. **卡片三段式**：顶栏（类型图标 + 标题 2 行 + 状态胶囊 + 打开会话）／元信息行（Harness·模型 + 耗时或 Token）／按需底栏（待处理、PR、产物、去审批）；保留 AI 运行中的 `node-live-activity` 动态行。
4. **审批单入口**：画布卡片不内嵌 `<textarea>`，只保留「去审批」入口；`NodeDetailTarget.focus='approval'` 打开抽屉并滚动/聚焦审批输入；列表与抽屉共享同一份草稿存储，结构上消除双草稿。
5. **双主题可读**：新增 `--color-graph-edge` 中性 token；连线按目标节点状态语义着色（成功/信息/警告/危险/中性），箭头同色；MiniMap 改半透明遮罩。
6. **阶段与 chrome**：阶段带以 `ViewportPortal` 叠加层呈现（负 z-index、不拦截指针）；实例资源栏回到正常文档流；`nodesDraggable=false`、`fitView maxZoom=1`、工具栏提供「适配视图 / 定位执行中节点」。
7. **多 Harness 模型名**：按节点自身 `agentConfig.acpServerType` 逐 Harness 解析显示名（Apollo `cache-first` 去重），失败回退原始 `modelId`；不新增后端契约。
8. **质量收口**：L1 静态契约零漂移、L2-a 纯函数/组件单测、L2-b 真实 Chromium 几何与主题断言、L3 独立 API 回归 spec；不新增 L4 E2E。

### 1.2 不在范围

承接提案 §1.3 与 PRD §5.2，本计划不拆解：

- 工作流节点状态机、审批语义、权限模型、后端 resolver / service / schema、数据库 schema。
- GraphQL / OpenAPI / AsyncAPI 契约新增或修改（含 `acpServerOptions` 批量字段）。
- 新的后端接口、控制器侧探测链路、Redis key 或 TTL 调整。
- `admin-web` 任何改动；`WorkflowGraphEditor`（模板编辑画布）不参与本次视觉重塑（沿用现状）。
- 列表视图 `WorkflowNodeTree` 的信息架构重排（保留内联审批输入，仅通过共享草稿存储与图形视图口径一致，见 D-P06）。
- 移动端图形视图（沿用「仅桌面端提供，窄屏引导列表视图」现状）。
- 全栈 E2E 新增（提案 §9：L4 不新增）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线：拉取 origin/main、graphql:check、tsc -b、现有测试绿"] --> P1["Phase 1 纯函数/视图模型（L2-a RED→GREEN）"]
    P1 --> P1a["布局：宽度/间距/估算/签名/测量校正/降级"]
    P1 --> P1b["去重：PR 单源/resources 剥离/+N 口径"]
    P1 --> P1c["连线语义色 + 阶段分组 + 模型名解析 + 草稿共享存储"]
    P1a --> P2["Phase 2 呈现层（卡片/资源条目/阶段带/画布 chrome）"]
    P1b --> P2
    P1c --> P2
    P2 --> P2a["WorkflowNodeCard 三段式 + 单入口 + live activity 保留"]
    P2 --> P2b["WorkflowGraphView chrome/拖拽/fitView/测量重排/工具栏"]
    P2 --> P2c["NodeDetailDrawer focus='approval' + HumanNodeActions autoFocus"]
    P2a --> P3["Phase 3 页面级联调：轮询稳定、点击唯一、不可用态、列表草稿同步"]
    P2b --> P3
    P2c --> P3
    P3 --> P4["Phase 4 L2-b 真实 Chromium：零重叠/连线不穿卡/阶段带层级/暗色对比度/点击/聚焦"]
    P4 --> P5["Phase 5 L3 API 回归 spec + L1 门禁 + 静态 UI 守卫"]
    P5 --> P6["Phase 6 PR 回复、文档归档、上线单"]
```

**关键依赖**：

1. 布局常量与签名（P1a）必须先于画布测量重排（P2b），否则 `WorkflowGraphView` 无稳定纯函数可调。
2. PR 单源（P1b）必须先于卡片底栏（P2a），否则卡片会同时消费 `resources` 与 `prLinks`。
3. `NodeDetailTarget.focus`（P2c）必须先于卡片「去审批」入口（P2a）联调，否则入口无目标契约。
4. 共享草稿存储（P1c）必须先于列表/抽屉并发挂载验证（P3）。
5. 多 Harness 解析 Hook（P1c）独立于 P2a，但卡片元信息行需其输出；可用回退 `modelId` 先行开发。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 contract（零变更，先核对后冻结）

| 项目 | 内容 | 验收 |
|---|---|---|
| 契约基线 | `contracts/workflow.graphql`（`WorkflowInstance` / `WorkflowNode` / `WorkflowPullRequestLink` / `blackboard` / `additionalPrompts` / `pendingInteractionSessionIds`）与 `contracts/agent-session.graphql`（`acpServerOptions(controllerId, acpServerType)`）保持现状 | `git diff -- contracts/` 为空 |
| 内部视图契约 | `NodeDetailTarget` 增加 `focus?: 'approval'`；`NodeCardViewModel` 调整字段（见 §3.3 #3）；`GraphStageBand` 新类型。均为前端内部类型，不进入 `contracts/` | 类型集中在 `graph-layout.ts` / `graph-stages.ts`，由 `tsc -b` 校验 |
| 生成物 | `apps/agent-web/src/graphql/generated/{schema,operations}.ts` 不手工修改；若 `graphql:check` 提示过期，仅允许 `graphql:codegen` 重生成并保持 diff 为空 | `pnpm --dir apps/agent-web run graphql:check` 通过 |

**红线**：若实现中发现必须新增契约字段（如批量模型名查询），停止实现并回到技术方案评审，不在本计划内私自扩契约。

### 3.2 backend（五个服务全部零代码改动，仅回归验证）

| 服务 | 精确结论 | 证据（代码事实） | 回归验证 |
|---|---|---|---|
| `agent-api` | 不改 `src/graphql/resolvers/session.ts`、`src/services/session.ts`、工作流 resolver/model/service | `acpServerOptions` 已按 `(controllerId, acpServerType)` 入参、`actorFilter(userId)` 归属过滤、Redis `acp:options:{controllerId}:{acpServerType}` 缓存（`session.ts:2287-2331`）；`WorkflowInstance` 已透出画布所需全部字段（`contracts/workflow.graphql:301-340`） | API-GC1~GC7（见 API spec）；`tests/api/src/agent-api/workflow.test.ts` A19/A20、`session-capabilities.test.ts` T-AC8/T-AC9 零回归 |
| `admin-api` | 无改动 | 画布不消费 admin 契约 | 不纳入本次测试范围；PR 门禁全量测试兜底 |
| `controller-api` | 不改 `src/services/acp-options-prober.ts`、`session-command.ts`、`socketio.ts` | 探测链路已支持任意 `serverType`，成功写 300s 缓存、失败写 60s 空选项缓存（`acp-options-prober.ts:52-160`） | API-GC1/GC2/GC6 观察 `acp:probe-options` 次数与 Redis TTL |
| `cloud-controller` | 无改动 | 画布不涉及云电脑/harness 上报 | 不纳入本次测试范围 |
| `agent-controller` | 无改动 | `acp:probe-options` 命令族已存在，按 `serverType` 拉起空实例探测 | 不纳入本次测试范围 |

**精确“不改”清单**（评审时可 `git diff --name-only` 核对）：`servers/agent-api/**`、`servers/admin-api/**`、`servers/controller-api/**`、`servers/cloud-controller/**`、`packages/agent-controller/**`。

### 3.3 frontend

#### 3.3.1 `apps/agent-web`（唯一代码改动面）

| # | 文件 | 动作 | 精确改动 |
|---|---|---|---|
| 1 | `src/index.css` | 修改 | `:root` 增加 `--graph-edge: color-mix(in oklch, var(--foreground) 55%, transparent)`；`.dark` 增加 `--graph-edge: color-mix(in oklch, var(--foreground) 45%, transparent)`；`@theme inline` 增加 `--color-graph-edge: var(--graph-edge)`。仅新增 token，不改既有 token 值 |
| 2 | `src/components/workflow/WorkflowNodeTreeConstants.ts` | 修改 | 新增 `nodeStatusColorVar(status, type)`：`READY` 且非 `HUMAN` → `var(--color-muted-foreground)`，其余沿用 `WORKFLOW_NODE_COLOR_VAR`；保留旧导出兼容。MiniMap 改用它（修复 AI READY 误用 warning 的既有偏差，D-P09） |
| 3 | `src/components/workflow/graph/graph-layout.ts` | 修改（核心纯函数） | ① `GRAPH_NODE_WIDTH=320`、`GRAPH_NODE_SEP=56`、`GRAPH_RANK_SEP=88`、`GRAPH_EDGE_SEP=24`；② `estimateNodeHeight` 改为分段常量推导、`clamp(88, 320)`，删除 220 上限；输入字段改为 `Pick<NodeCardViewModel, type/status/sessionId/approvalPending/hasPendingInteraction/prLinks/resources/moreResources>`；③ 新增 `layoutSignature(inputs)`（节点集合 + `Math.round(height/2)*2`）与 `shouldRelayout(prev,next)`；④ `layoutGraphNodes` 接受 `height` 为测量值；⑤ `buildGraphViewModel(instance, options)` 支持 `measuredHeights?: Map<string,number>` 与 `previousNodes?`（同签名复用 `data` 引用）；⑥ `buildResourceOwnership`：已归属 PR **不进入** `byNode`（PR 单源），仅未归属 PR 入 `instanceResources`；⑦ `MAX_NODE_RESOURCES=2`；⑧ `NodeCardViewModel` 增 `approvalPending`，移除 `actionable`；`WorkflowGraphNodeData` 增 `unavailable`（由画布注入）与 `onOpenApproval(nodeId)`；`durationText/tokenText` 不进入 VM（D-P04）；⑨ 模型名映射改为 `modelLabelsByHarness: Record<acpServerType, Record<modelId, displayName>>`，`toNodeCardViewModel` 按节点自身 Harness 取映射 |
| 4 | `src/components/workflow/graph/graph-edges.ts` | 新增 | `edgeColorVarForStatus(status)`：`DONE→--color-success`、`RUNNING→--color-info`、`REWORK/REJECT→--color-warning`、`FAILED/RETRY_FAILED→--color-destructive`、`INITIALIZING/READY→--color-graph-edge`；`isEdgeAnimated(status)`：`RUNNING/REWORK` 为 true、`REJECT` 为 false；`buildGraphEdges(instance)` 输出 smoothstep、`strokeWidth=2`、`MarkerType.ArrowClosed` 16×16、箭头与线同色 |
| 5 | `src/components/workflow/graph/graph-stages.ts` | 新增 | `computeStageBands(nodes, options)`：按 `stage` 聚合（空字符串剔除）、按组内最小 `y` 排序、包围盒外扩 16px；单阶段/无阶段 → `bands: []`；组间 y 区间交叉 >50% → `degraded: true` 且 `bands: []` |
| 6 | `src/components/workflow/graph/StageBands.tsx` | 新增 | `<ViewportPortal>` 内渲染绝对定位阶段带 + 左上角阶段名 chip；`pointer-events-none`、`aria-hidden`、`style={{ zIndex: -1 }}`；`data-testid="stage-band-{stage}"`；不参与 dagre |
| 7 | `src/components/workflow/graph/WorkflowNodeCard.tsx` | 修改（核心呈现） | 三段式：① 顶栏 `Bot/User/Flag` 图标（`title` 类型名）+ 标题（`line-clamp-2` + 完整 `title`，标题按钮 `stopPropagation` 打开详情）+ 返工计数 + 状态胶囊 + 会话图标按钮；② 元信息行左 `Harness · 模型`（AI）或阶段名（HUMAN/FLAG），右耗时或 Token（`tabular-nums`）；③ 按需底栏：待处理入口、`node-live-activity`（RUNNING/REWORK 保留）、PR 区（`prLinks.slice(0,2)` + `+N` 打开抽屉）、产物 `ResourceChips wrap`（2 条 + `+N`）、单一「去审批」入口（`approvalPending` 驱动，`unavailable` 禁用并 `title` 说明，点击调用 `data.onOpenApproval(nodeId)`）。删除 `HumanNodeActions`、`StatusDot`、类型文字徽标、DONE 第二处「已完成」文本；`export default memo(...)` |
| 8 | `src/components/workflow/graph/ResourceChip.tsx` | 修改 | 节点资源行默认换行（`flex-wrap`），删除 `flex-nowrap overflow-hidden`；`+N` 入口与条目同层、`shrink-0` 始终可见；chip 限宽保证 320px 内两列不溢出 |
| 9 | `src/components/workflow/HumanNodeActions.tsx` | 修改 | 删除仅卡片使用的 `compact` 变体；新增 `autoFocus?: boolean`（textarea 自动聚焦）；保留通过/打回、打回理由对话框与 `disabled` 文案；供抽屉/列表复用 |
| 10 | `src/components/workflow/NodeDetailDrawer.tsx` | 修改 | `NodeDetailTarget` 增加 `focus?: 'approval'`；`NodeDetail` 接收 `focusApproval`，审批区 `ref` + `scrollIntoView`，`HumanNodeActions autoFocus`；PR/产物区切到单源口径（PR 只在此完整列出）；不可用态禁用逻辑不变 |
| 11 | `src/components/workflow/WorkflowGraphView.tsx` | 修改（核心编排） | ① 容器改 `flex h-full flex-col`：实例资源栏正常流头部（`flex-wrap`、下边框，无资源只留工具栏）+ 工具栏（适配视图 / 定位执行中节点，后者无执行中禁用并 `title`）；② ReactFlow `nodesDraggable={false}`、`fitView`、`fitViewOptions={{ padding: 0.2, maxZoom: 1 }}`；③ `onNodesChange` 捕获 `dimensions` 测量，计算签名，变化时仅更新节点坐标（不 `fitView`、不重置 viewport）；④ 轮询时用 `mergeNodes` 保留既有 position 与稳定 data 引用；⑤ 接入 `buildGraphEdges`、`StageBands`、`useGraphModelLabels`；⑥ MiniMap `maskColor` 改半透明背景混合、`nodeColor` 用 `nodeStatusColorVar`；⑦ 工具条「定位执行中节点」复用 `pickFocusWindow` + `fitView({duration:300})`；⑧ data 注入 `unavailable`、`onOpenApproval = (nodeId) => onOpenDetail?.({ type:'node', nodeId, focus:'approval' })` |
| 12 | `src/hooks/useGraphModelLabels.ts` | 新增 | 入参 `(controllerId, acpServerTypes: string[])`；去重后每个 Harness 以 `client.query({ query: GET_ACP_SERVER_OPTIONS, variables, fetchPolicy: 'cache-first' })` 解析；返回 `Record<acpServerType, Record<modelId, displayName>>`；失败/超时静默（由 VM 回退 `modelId`）；in-flight 去重与卸载取消；不逐节点发请求 |
| 13 | `src/stores/workflow-node-drafts.ts` | 新增 | 按 `instanceId:nodeId` 键的模块级 external store：`getSnapshot/subscribe/setDraft/clearDraft`；首读从 `localStorage` 恢复，写入时同步持久化；供 `useSyncExternalStore` 使用 |
| 14 | `src/hooks/useHumanNodeActions.ts` | 修改 | `input` 改为 `useSyncExternalStore(workflowNodeDrafts, key)`；删除组件内 `useState` + 持久化 effect；完成/打回成功后 `clearDraft`；`reason` 仍为对话框本地状态 |
| 15 | `src/pages/WorkflowInstancePage.tsx` | 核对（预期不改） | `onOpenDetail={setDetailTarget}` 已能承接 `focus`；抽屉 `target` 透传。若实现中发现需要新增回调，仅允许保持 `NodeDetailTarget` 单入口，不新增第二套抽屉状态 |

#### 3.3.2 `apps/admin-web`

**零改动**。本次图形视图只存在于 `agent-web`；不修改 `apps/admin-web/**`。

### 3.4 infra

| 项 | 结论 | 说明 |
|---|---|---|
| `aspire/` 编排 | 无改动 | 不新增服务、端口、参数或环境变量 |
| `deploy/` 镜像/manifest | 无改动 | 前端静态产物随既有 `agent-web` 构建发布，不涉及 worker/archiver/K8s |
| 构建 | 无新增依赖 | 继续使用 `@xyflow/react` v12、`@dagrejs/dagre`、`lucide-react`、Tailwind v4 |
| 可观测性 | 仅前端 debug 日志 | `src/lib/logger.ts` 输出 `graph.layout.relayout`（`nodeCount/layoutVersion/reason`）、`graph.focus.active`（`activeCount/windowSize`）、`graph.model-label.fallback`（`acpServerType/hasModelId`）；禁止 `console.*`、禁止打印黑板内容/PR 差异/Token |
| 缓存 | 无新增 | 复用 Redis `acp:options:{controllerId}:{acpServerType}` 与 Apollo InMemoryCache（`cache-first`）；不新增 localStorage 键（草稿沿用 `workflow-node-draft:{instanceId}:{nodeId}`） |

### 3.5 qa（测试资产与执行顺序）

| 资产 | 动作 | 内容 |
|---|---|---|
| `apps/agent-web/src/components/workflow/graph/__tests__/graph-layout.test.ts` | 修改 | 宽度/间距、估算区间、签名幂等、测量校正、降级、VM 字段、引用稳定 |
| `apps/agent-web/src/components/workflow/graph/__tests__/graph-layout.resources.test.ts` | 修改 | PR 单源、`resources` 剥离 PR、`+N` 只计产物/提示词、实例级未归属 PR 保留 |
| `apps/agent-web/src/components/workflow/graph/__tests__/graph-edges.test.ts` | 新增 | 状态→token、动效、箭头/线宽、语义 token 单源 |
| `apps/agent-web/src/components/workflow/graph/__tests__/graph-stages.test.ts` | 新增 | 分组/排序/外扩/单阶段/交叉降级 |
| `apps/agent-web/src/components/workflow/graph/__tests__/WorkflowNodeCard.test.tsx` | 修改 | 三段式、去重、标题 2 行、元信息、live activity 保留、PR 单源、+N、单入口、点击唯一、会话入口 |
| `apps/agent-web/src/components/workflow/graph/__tests__/ResourceChip.test.tsx` | 修改 | 换行不裁切、+N 可见、点击回调 |
| `apps/agent-web/src/components/workflow/__tests__/NodeDetailDrawer.test.tsx` | 修改 | `focus='approval'` 滚动+聚焦、单草稿、不可用态、PR 完整列表 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.test.tsx` | 修改 | chrome、拖拽禁用、fitView maxZoom、工具栏、MiniMap、阶段带、轮询不重置 |
| `apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.browser.test.tsx` | 新增 | 真实 Chromium 几何/主题/交互断言（§5 L2-b） |
| `apps/agent-web/src/hooks/__tests__/useHumanNodeActions.test.tsx` | 修改 | 共享草稿：双挂载同步、提交清空、重挂恢复 |
| `apps/agent-web/src/hooks/__tests__/useGraphModelLabels.test.tsx` | 新增 | 去重查询、跨 Harness 分别解析、失败回退、卸载取消 |
| `apps/agent-web/src/stores/__tests__/workflow-node-drafts.test.ts` | 新增 | 持久化、键隔离、订阅通知、清理 |
| `tests/api/src/agent-api/workflow-graph-canvas.test.ts` | 新增 | 独立 API 回归 spec 落地（API-GC1~GC7） |
| `tests/e2e/` | 不新增 | 提案 §9 L4 不新增；纯前端呈现由 L2-b 覆盖 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按「纯函数先行 → 呈现组件 → 真实浏览器 → API 回归」顺序，每个任务严格 RED→GREEN→REFACTOR：

| 顺序 | RED（先写的失败测试） | GREEN（最小实现） | REFACTOR |
|---|---|---|---|
| 1 | `T-GC-U01/U02` 宽度、间距、估算区间 | 改常量与分段估算 | 抽出 `estimateSegments` 常量表 |
| 2 | `T-GC-U03/U04/U05` 测量校正、签名、降级 | `layoutGraphNodes` 接测量高度、签名函数 | 抽取 `quantizeHeight` / `safeLayout` |
| 3 | `T-GC-U06/U07/U08` PR 单源与 `+N` 口径 | ownership 剥离已归属 PR | 统一资源过滤纯函数 |
| 4 | `T-GC-U09/U10` 连线语义色/动效 | `graph-edges.ts` | 状态→token 表常量化 |
| 5 | `T-GC-U11/U12` 阶段分组/降级 | `graph-stages.ts` | 包围盒/交叉率抽小函数 |
| 6 | `T-GC-U13/U14` 模型名逐 Harness/去重 | `useGraphModelLabels` | in-flight map 去重 |
| 7 | `T-GC-U15` 草稿共享 | external store + `useSyncExternalStore` | 订阅粒度收敛到 key |
| 8 | `T-GC-C01~C10` 卡片结构与交互 | `WorkflowNodeCard` 三段式 | 按信息段内聚实现；若拆分子组件须遵循「一文件一组件」，不引入三层嵌套卡片 |
| 9 | `T-GC-C11/C12` 抽屉聚焦/单草稿 | `NodeDetailTarget.focus` + `autoFocus` | 聚焦效果收敛到 `NodeDetail` effect |
| 10 | `T-GC-C13~C16` 画布 chrome/交互 | `WorkflowGraphView` 编排 | `mergeNodes`/`measured` 逻辑抽纯函数 |
| 11 | `T-GC-B01~B12` 真实几何/主题/交互 | 调整样式与层级 | 测试 helper 抽 `rectsOverlap` / `contrastRatio` |
| 12 | `API-GC1~GC7` 后端回归 | 新建 API spec 文件（无需后端实现） | 复用人机/工作流夹具 helper |

**每步约束**：一次只写一个行为测试；RED 状态不重构；UI 组件测试先断言 DOM 结构/文案，再补真实浏览器几何；禁止用固定 `waitForTimeout` 等待。

### 4.2 DDD 落点（Domain Model Sync）

- **领域模型无变更**：不新增/修改聚合、实体、值对象、领域事件、状态机、权限边界与术语。画布是 `WorkflowInstance` 的**派生只读视图**，不持有业务状态，唯一可写动作仍是既有人类节点 `completeHumanNode` / `rejectHumanNode`。
- **语言一致性**：阶段（stage）、待审批、返工、检查项、产物等文案继续取自 `src/lib/status-matrix.ts` 与既有领域术语，不新增第二套映射。
- **Domain Model Sync 执行结论**：本计划触发同步检查（`docs/engineering/common-rules.md`），核对 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md` 后确认字段与状态机均既有，**不写入领域模型文件**。若实现期发现代码事实与领域模型不一致（例如状态语义、字段可空性），按「代码 > 契约 > 领域模型文档」回写修正并在 PR 说明中列出。
- **聚合边界**：布局坐标、阶段带矩形、模型显示名均为前端内存派生，**不持久化**、不进入 `WorkflowInstance` 快照、不跨会话共享。

## 5. 测试矩阵

> 层级归属遵循 `docs/engineering/frontend-testing-architecture.md`：能在 L1/L2 拦截的禁止上浮 L4。所有用例 ID 在落地测试中以注释或标题保留。

### 5.1 L1 静态契约与守卫

| ID | 检查 | 命令/断言 |
|---|---|---|
| T-GC-L1-01 | GraphQL 契约零漂移 | `pnpm --dir apps/agent-web run graphql:check` 零错误；`git diff -- contracts/ apps/agent-web/src/graphql/generated/` 为空 |
| T-GC-L1-02 | 类型与构建 | `pnpm --dir apps/agent-web run build`（`tsc -b && vite build`）零错误 |
| T-GC-L1-03 | UI/UX 静态守卫 | `src/__tests__/ui-ux-standards.test.ts` 通过：无 `<12px`、无硬编码色值、无 `console.*` |
| T-GC-L1-04 | lint | `pnpm --dir apps/agent-web run lint` 零 error |

### 5.2 L2-a 单元（jsdom，纯函数/Hook/Store/组件）

| ID | 文件 | 覆盖点 | 关键断言 |
|---|---|---|---|
| T-GC-U01 | graph-layout.test.ts | 布局参数 | 宽度 320、sep 56/88/24；dagre 节点宽度=320 |
| T-GC-U02 | graph-layout.test.ts | 估算 | 最小 88、最大 ≤320；AI running/DONE/PR/产物/审批分段递增；不再出现 220 上限 |
| T-GC-U03 | graph-layout.test.ts | 测量校正 | 传入真实高度后 y 坐标按真实高度变化；缺失/0 高度跳过校正 |
| T-GC-U04 | graph-layout.test.ts | 签名幂等 | 高度 1px 抖动量化后签名不变；≥2px 变化签名变化；节点集合变化签名变化 |
| T-GC-U05 | graph-layout.test.ts | 降级 | 自环/未知依赖/dagre 抛错时返回有限坐标且不抛错（顺序堆叠） |
| T-GC-U06 | graph-layout.resources.test.ts | 归属 | 黑板前缀、PR nodeId、提示词单执行中归属口径不变 |
| T-GC-U07 | graph-layout.resources.test.ts | PR 单源 | `byNode` 不含 `kind='pr'`；`resources` 无 PR；`moreResources` 只计产物/提示词；未归属 PR 仍在 `instanceResources` |
| T-GC-U08 | graph-layout.resources.test.ts | 多 PR | 2 个 PR 全部在 `prLinks`，卡片 `+N` 不把 PR 计入 |
| T-GC-U09 | graph-edges.test.ts | 语义色 | 五类映射逐字等于 token；未知状态回退 `--color-graph-edge` |
| T-GC-U10 | graph-edges.test.ts | 动效/箭头 | 仅 RUNNING/REWORK 动效，REJECT 静态；strokeWidth 2、arrow 16、箭头色=线色 |
| T-GC-U11 | graph-stages.test.ts | 阶段分组 | 空 stage 剔除；按最小 y 排序；包围盒外扩 16；矩形包含组内所有节点 |
| T-GC-U12 | graph-stages.test.ts | 降级 | 单阶段/无阶段 `bands=[]`；交叉 >50% `degraded=true` 且 `bands=[]` |
| T-GC-U13 | useGraphModelLabels.test.tsx | 逐 Harness 解析 | opencode/claude_code 分别返回各自模型名；失败回退（返回映射缺失，由 VM 回退 modelId） |
| T-GC-U14 | useGraphModelLabels.test.tsx | 查询去重 | 同 Harness N 节点仅 1 次请求；跨 Harness 请求数=去重 Harness 数；卸载后回调不更新 |
| T-GC-U15 | workflow-node-drafts.test.ts | 草稿存储 | 同 key 双订阅同步；不同 node 隔离；localStorage 恢复；clear 通知 |
| T-GC-U16 | graph-layout.test.ts | 卡片 VM | `approvalPending` 与 `unavailable` 解耦；`resources`/`prLinks` 单源；VM 不含运行时 duration/token |
| T-GC-U17 | graph-layout.test.ts | 定位窗口 | `pickFocusWindow` 既有 5 条断言零回归 |
| T-GC-U18 | graph-layout.test.ts | 引用稳定 | 相同 instance 二次构建 `data` 引用相同；单节点状态变化只替换该节点 `data` |
| T-GC-U19 | WorkflowNodeTreeConstants.test.ts | MiniMap 取色 | AI READY → muted；HUMAN READY → warning；其余沿用矩阵 |
| T-GC-C01 | WorkflowNodeCard.test.tsx | 三段式去重 | 无类型文字徽标；DONE 仅状态胶囊，无第二处「已完成」 |
| T-GC-C02 | WorkflowNodeCard.test.tsx | 长标题 | `line-clamp-2`、标题完整 `title`、30+ 字不溢出 |
| T-GC-C03 | WorkflowNodeCard.test.tsx | 元信息 | AI 展示 `Harness · 模型`；右值 `tabular-nums`；DONE 显示 `N tokens`（带说明 title） |
| T-GC-C04 | WorkflowNodeCard.test.tsx | live activity | RUNNING/REWORK 渲染 `node-live-activity`（思考/工具/汇总三态），不泄露正文；DONE 不渲染 |
| T-GC-C05 | WorkflowNodeCard.test.tsx | PR 单源 | 2 PR → 2 个 PR 条目 + 2 个检查项，仅出现一处；无 `kind='pr'` 资源 chip |
| T-GC-C06 | WorkflowNodeCard.test.tsx | 产物 +N | 4 产物 → 可见 2 + `+2`；点击 `+2` 打开详情回调 |
| T-GC-C07 | WorkflowNodeCard.test.tsx | 单入口 | 无 `<textarea>`；`approvalPending` 显示「去审批」并回调 focus；unavailable 时 disabled + title；高亮保留 |
| T-GC-C08 | WorkflowNodeCard.test.tsx | 点击唯一 | 标题点击只回调一次且阻止冒泡；PR/产物/会话/审批入口不触发详情 |
| T-GC-C09 | WorkflowNodeCard.test.tsx | 会话入口 | `sessionId` 存在才显示「打开会话」；点击只回调会话 |
| T-GC-C10 | ResourceChip.test.tsx | 不裁切 | 容器 `flex-wrap`，`+N` 在 DOM 内且可点击；长标题 chip 不超限宽 |
| T-GC-C11 | NodeDetailDrawer.test.tsx | focus | `target.focus='approval'` 时审批区滚动可见且 textarea 获得焦点；无 focus 不抢焦点 |
| T-GC-C12 | NodeDetailDrawer.test.tsx | 单草稿 | 抽屉与列表同时挂载时输入同步；提交后清空；重开恢复 |
| T-GC-C13 | WorkflowGraphView.test.tsx | chrome | 资源栏在正常流（非 absolute）；工具栏两个按钮；无执行中时定位按钮 disabled |
| T-GC-C14 | WorkflowGraphView.test.tsx | 交互 | `nodesDraggable=false`；`fitViewOptions.maxZoom=1`；轮询不调用 fitView |
| T-GC-C15 | WorkflowGraphView.test.tsx | 阶段带 | 多阶段渲染 StageBands；单阶段不渲染；`pointer-events-none`/负 z-index |
| T-GC-C16 | WorkflowGraphView.test.tsx | MiniMap | `maskColor` 非不透明 `--color-muted`；`nodeColor` 使用类型感知取色 |

### 5.3 L2-b 真实浏览器（Vitest Browser Mode / Chromium）

文件：`apps/agent-web/src/components/workflow/__tests__/WorkflowGraphView.browser.test.tsx`。固定最坏数据：≥8 节点、2 Harness、2 PR、3 产物、1 待审批人类节点、1 失败、1 返工、10–16 字中文名、2 阶段。

| ID | 场景 | 断言（真实 CSS 几何/计算样式） |
|---|---|---|
| T-GC-B01 | 零重叠 | 任意两 `workflow-node-card-*` 的 `getBoundingClientRect()` 不相交（容差 1px）；含审批/多 PR/多产物/失败同时存在 |
| T-GC-B02 | 连线不穿卡 | SVG `path.getPointAtLength` 采样点不落在任何节点矩形内（内缩 2px）；箭头端点位于目标卡片外侧 |
| T-GC-B03 | 阶段带层级 | 阶段带 computed `z-index < 0`；卡片中心 `document.elementFromPoint` 返回卡片而非带；卡片背景为不透明 `--color-card`（不被冲淡） |
| T-GC-B04 | 暗色对比度 | 亮/暗主题下连线 stroke 与画布背景对比度 ≥3:1（含 alpha 合成后计算） |
| T-GC-B05 | MiniMap 可读 | 暗色遮罩 alpha < 1；节点状态色与遮罩可分辨（非整片覆盖） |
| T-GC-B06 | 资源栏不遮挡 | 首个卡片 `top >= instance-resource-row.bottom - 1` |
| T-GC-B07 | 少节点不过度放大 | 3 节点实例 viewport scale ≤1.01，卡片宽度 320±2 |
| T-GC-B08 | 无横向溢出 | `expectNoHorizontalOverflow(container)`；1280/1440 桌面视口无溢出 |
| T-GC-B09 | 点击唯一 | 点击标题/非交互区，`onOpenDetail` 恰好 1 次、抽屉只有一个实例；点击交互元素不打开详情 |
| T-GC-B10 | 审批聚焦 | 点击「去审批」→ 抽屉打开、审批区可见、`document.activeElement` 为对应 textarea |
| T-GC-B11 | +N 可达 | 4 产物时 `+2` 按钮矩形在卡片内且未被裁切；点击后抽屉展示全部 4 条 |
| T-GC-B12 | 长标题 | 30+ 字标题 `scrollHeight <= lineHeight*2+2`、`scrollWidth <= clientWidth+1`、`title` 完整 |

### 5.4 L3 API 集成回归

文件：`tests/api/src/agent-api/workflow-graph-canvas.test.ts`；详细步骤/断言/失败判定见独立 spec：[`20261211-feat-workflow-graph-canvas-redesign-api-spec.md`](./20261211-feat-workflow-graph-canvas-redesign-api-spec.md)。

| ID | 覆盖点 | 说明 |
|---|---|---|
| API-GC1 | 多 Harness 逐类型查询 | 同一控制器 `opencode` + `claude_code` 各自返回正确模型；探测次数 = 2 |
| API-GC2 | 缓存去重 | 二次查询不新增探测；`probedAt` 不变；Redis TTL 在 (0,300] |
| API-GC3 | 跨 Harness 隔离 | 两个类型结果不互相污染 |
| API-GC4 | 未认证 | `Not authenticated` 逐字 |
| API-GC5 | 跨用户归属 | 他人控制器 → `Controller not found` 逐字；零数据泄露 |
| API-GC6 | 探测失败降级 | 空 `modes/models`、`probedAt=null`、不抛错；60s 失败缓存内不再探测 |
| API-GC7 | 画布消费契约面 | 实例查询字段完整且可重复轮询：`stage/status/sessionId/agentConfig/dependsOn`、`blackboard/additionalPrompts/pullRequestLinks/pendingInteractionSessionIds` 类型正确 |
| 回归引用 | PR/检查项、人类裁决 | 复用 `T-PR4` / `T-CR11` / `A19`，不重复造用例 |

### 5.5 L4 全栈 E2E

**不新增**。图形视图为纯前端呈现，跨服务闭环无新增；现有 `@smoke` 不扩充（符合 `frontend-testing-architecture.md` 准入红线）。

## 6. 数据模型与迁移执行顺序

### 6.1 结论

- **数据库无变更**：不新增集合/字段/索引，不写迁移脚本；`WorkflowInstance` / `WorkflowNode` / `WorkflowPullRequestLink` / `BlackboardEntry` 持久化口径不变。
- **缓存无新增**：服务端复用 `acp:options:{controllerId}:{acpServerType}`（不新增 key、不改 TTL/探测策略）；浏览器复用 Apollo `InMemoryCache`（`cache-first`）；前端布局签名/阶段分组仅内存，不写 localStorage/IndexedDB。
- **本地存储**：仅沿用既有草稿键 `workflow-node-draft:{instanceId}:{nodeId}`，值格式不变（字符串），本次只是把「多挂载各自 state」收敛为共享 store，**无需数据迁移**。

### 6.2 执行顺序（无迁移，仅发布顺序）

```mermaid
flowchart LR
    A["合并前：L1 + L2-a + L2-b + L3 全绿"] --> B["合并 PR 到 main"]
    B --> C["构建/发布 agent-web 静态产物"]
    C --> D["后端不发布（零改动）；如需统一流水线，按既有顺序先后端后前端"]
    D --> E["冒烟：亮/暗主题图形视图 + 审批聚焦 + 多 Harness 模型名"]
    E --> F["观察 24h：错误率 / acpServerOptions 指标 / 无回滚"]
```

**回滚边界**：无数据库迁移、无 Redis 结构变更、无环境变量变更 ⇒ 仅回滚前端静态产物即可，不需要数据补偿。

## 7. 上线单

### 7.1 发布步骤

| 步骤 | 操作 | 验证/退出条件 |
|---|---|---|
| 1 | 合并前门禁：`pnpm --dir apps/agent-web run graphql:check`、`build`、`test:unit`、`test:browser`、`lint`；`pnpm --dir tests/api test src/agent-api/workflow-graph-canvas.test.ts` | 全绿；无 skip 未说明 |
| 2 | PR #776 关联并通过最终审核；在 PR 描述勾选「契约无变更 / 领域模型无影响」 | 审核通过 |
| 3 | 合并到 `main` | 合并提交出现在 `main` |
| 4 | 构建并发布 `agent-web`（既有流水线，静态资源带 hash） | 新版本可访问；旧 hash 资源仍 200 直至缓存过期 |
| 5 | 冒烟：打开典型实例（≥8 节点、多 PR、多产物、待审批、2 Harness） | 零重叠、无重复 PR、+N 可点、去审批聚焦、暗色连线可见、无控制台错误 |
| 6 | 观察 24h | 指标正常；无 P1/P2 报障 |

**注意**：本次后端零改动，不需要执行 `agent-api/admin-api/controller-api` 重启或镜像更新；若发布流水线强制全量部署，后端镜像与本次提交一致（无 diff），属于空操作。

### 7.2 回滚方案

| 场景 | 回滚动作 | 数据影响 |
|---|---|---|
| 前端视觉/交互回归（重叠、点击、暗色） | 回滚 `agent-web` 到上一版本静态产物（保留后端不变） | 无；无迁移 |
| 多 Harness 模型名请求量异常 | 回滚前端；必要时由运维将 `acpServerOptions` 查询降级为「仅首个 Harness」（临时补丁，不作为长期方案） | 无；Redis 缓存兼容 |
| 连线 token 对比度不足 | 热修 `--graph-edge` 混合比例（纯 CSS），再发布前端 | 无 |
| 严重不可用（图形视图白屏） | 回滚前端；用户可先切换到列表视图（`workflow-view-mode=list`）继续工作 | 无 |

### 7.3 监控告警

| 指标 | 来源 | 建议阈值/动作 |
|---|---|---|
| `acpServerOptions` GraphQL 错误率 | agent-api 访问日志/指标 | 5 分钟 >1% 告警；检查 Harness 探测与权限 |
| `acpServerOptions` P95 延迟 | agent-api | 10 分钟 >2s 告警（冷缓存探测为既有行为，需区分缓存命中） |
| `acp:probe-options` 超时率 | controller-api `probe timeout` warn 日志 | 10 分钟 >5% 告警；确认控制器在线与 Harness 登录 |
| 连接/控制器离线 | controller-api / 既有主机监控 | 沿用既有告警，不新增 |
| 前端 JS 错误率 | 既有前端错误采集（若有）/ 浏览器冒烟 | 发布后 1h 内 P1 级错误即回滚 |
| 前端 debug 观测 | `VITE_LOG_LEVEL=debug` 灰度/本地 | `graph.layout.relayout` 频率异常（同一实例短时多次）→ 排查测量振荡；`graph.model-label.fallback` 偏高 → 查 Harness 探测；生产默认静默，不打印敏感内容 |

### 7.4 环境变量清单

**无新增、无修改、无删除**。相关既有变量仅作核对：

| 变量 | 作用 | 本次变化 |
|---|---|---|
| `VITE_API_URL` / `VITE_BASE_URL` | 前端开发/构建代理目标 | 不变 |
| `VITE_LOG_LEVEL` | 前端日志级别（可选） | 不变；灰度可临时设 `debug` |
| `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` / `REDIS_URL` | API 测试执行 | 不变 |
| `REDIS_URL`（服务端） | `acp:options:*` 缓存 | 不变 |
| `ACP_*`（探测/登录相关） | 既有 Harness 探测链路 | 不变 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

> 事实优先级：代码 > 契约 > 领域模型文档。以下为计划期在 `origin/main` + feat 分支上的核对结果；若实现期代码变化，以最新代码为准并回写本节。

| ID | 事实 | 证据 | 对计划的影响 |
|---|---|---|---|
| F01 | 当前卡片 280px、估算 104–220 且 `Math.min(220, ...)` 硬上限 | `graph-layout.ts:14-20,204-216` | 重叠根因；按 D-P02 改 320/分段估算 |
| F02 | PR 同时进入 `resources`（`kind='pr'`）与卡片 `prLinks` 两条渲染路径 | `graph-layout.ts:125-142`、`WorkflowNodeCard.tsx:216-259`、`ResourceChip.tsx` | 按 D-P03 单源 |
| F03 | 资源行节点内 `flex-nowrap overflow-hidden`，第 3 条与 `+N` 会被裁切 | `ResourceChip.tsx:64-84` | 按 D-P03 改换行 + 可见上限 2 |
| F04 | 卡片内嵌 `HumanNodeActions compact`（textarea），抽屉同时挂载同一 hook | `WorkflowNodeCard.tsx:268-270`、`NodeDetailDrawer.tsx:134-141`、`useHumanNodeActions.ts:24-44` | 双草稿根因；按 D-P05/P06 收敛 |
| F05 | 模型名只按「首个 AI 节点」的 Harness 查询一次 | `WorkflowGraphView.tsx:55-72` | 多 Harness 失配根因；按 D-P07 逐 Harness |
| F06 | 连线非 RUNNING 用 `var(--color-border)`；MiniMap mask 用不透明 `var(--color-muted)` | `graph-layout.ts:283-286`、`WorkflowGraphView.tsx:191` | 暗色不可见根因；按 D-P09/P10 新增 token/半透明 |
| F07 | 实例资源栏 `absolute inset-x-0 top-0 z-10` 悬浮覆盖首节点 | `WorkflowGraphView.tsx:152-166` | 按 D-P11 回正常流 |
| F08 | 未设置 `nodesDraggable`（默认 true）；轮询时 `setNodes(initialNodes)` 整体覆盖位置 | `WorkflowGraphView.tsx:96-103,167-180` | 误拖弹回根因；按 D-P11 禁止拖拽 + 合并位置 |
| F09 | `fitView` 未设 `maxZoom`；少节点过度放大 | `WorkflowGraphView.tsx:175-176` | 按 D-P11 设 `maxZoom:1` |
| F10 | `NodeDetailTarget` 无 `focus`；抽屉无滚动/聚焦逻辑 | `NodeDetailDrawer.tsx:26-28,380-403` | 按 D-P05 增加 focus |
| F11 | 图形视图未使用 `stage`；仅列表视图按 stage 分组 | `graph-layout.ts`、`WorkflowNodeTree.tsx:300-310` | 按 D-P08 增加阶段带 |
| F12 | `node-live-activity` 已存在且有多条测试（思考/工具/汇总） | `WorkflowNodeCard.tsx:23-29,196-204`；`WorkflowDetailRefactor.test.tsx:239` | **必须保留**（PR #776 评审提示 1） |
| F13 | `NODE_STATUS_COLOR_VAR.READY` 恒为 `warning`，与「AI READY=待开始（中性）」矩阵不一致 | `WorkflowNodeTreeConstants.ts:43`、`status-matrix.ts:310-316` | 按 D-P09 增类型感知取色，修正 MiniMap |
| F14 | 已有自动定位执行中节点 effect（首屏 duration 0，切换 300ms）与 `pickFocusWindow` | `WorkflowGraphView.tsx:105-136`、`graph-layout.ts:254-275` | 保留并复用为工具栏定位 |
| F15 | 连线仅 RUNNING 着色/动效，其余 border 静态 | `graph-layout.ts:277-304` | 按 D-P10 五类语义 |

### 8.2 计划期裁决（D）

| 编号 | 议题 | 裁决 | 理由 |
|---|---|---|---|
| D-P01 | 布局引擎 | 保留 `@dagrejs/dagre`，结构估算 + `measured` 二次校正 + 2px 签名 | 提案 D-01/D-02；不引入新库，风险最低 |
| D-P02 | 尺寸/间距 | 宽度 320、56/88/24；估算 88–320 | 提案 §5.2；320 为 2 行中文标题下限 |
| D-P03 | PR/产物单源 | 已归属 PR 不入 `byNode`，只在 `prLinks` 渲染；未归属 PR 留实例栏；`+N` 只计产物/提示词；可见上限 2 | 根因是双渲染；避免「+N 里还是 PR」 |
| D-P04 | `durationText/tokenText` 是否进 VM | **不进**实例派生 VM；由卡片本地 `useNodeSessionActivity` + 1s tick 派生 | 二者是会话流运行时值，进 VM 会导致每次 tick 重建全图 data；提案 §3.2 字段按此口径落地 |
| D-P05 | 审批入口 | 卡片只留「去审批」；`NodeDetailTarget.focus='approval'`；卡片不放一键通过 | 提案 D-05；防误触 + 消除卡片高度膨胀；按评审提示 3 统一口径 |
| D-P06 | 双草稿 | 卡片移除输入；`useHumanNodeActions` 草稿改为按 key 的 external store（`useSyncExternalStore`），列表与抽屉共享 | 比「只删卡片」更彻底；列表内联审批保留但不再产生第二份草稿；不改列表 IA（守住提案范围） |
| D-P07 | 多 Harness | 复用 `acpServerOptions`，按去重 Harness 逐类型 `cache-first` 查询；失败回退 `modelId` | 提案 D-06；无契约/服务端改动 |
| D-P08 | 阶段带 | `ViewportPortal` + 负 z-index + `pointer-events-none`；单阶段不画；交叉 >50% 抑制 | 提案 D-07/D-10；按评审提示 2 在 L2-b 验证层级 |
| D-P09 | 连线/缩略图取色 | 新增 `--color-graph-edge`；连线按状态语义 token；MiniMap 用类型感知取色 | 提案 D-09；修正 F13 的既有偏差 |
| D-P10 | 连线动效 | `RUNNING`/`REWORK` 流动，`REJECT` 静态，其余无动效 | 与状态语义一致，避免打回路径被误读为仍在跑 |
| D-P11 | 交互 | `nodesDraggable=false`；`fitView maxZoom=1`；资源栏正常流；工具栏「适配/定位」 | 提案 D-08 + §5.7；消除误拖弹回与遮挡 |
| D-P12 | 列表视图 | 不重排 IA；保留内联审批；仅共享草稿 | 提案 §1.3 明确列表 IA 不在范围 |
| D-P13 | 浏览器测试策略 | 不用截图基线，全部几何/计算样式断言 | 跨平台字体差异大；符合 `frontend-testing-architecture.md` §4.4 |
| D-P14 | PRD 笔误 | 修正 §3.4 人类卡片入口为 D-05 单入口，PRD 升 v1.1 | PR #776 评审提示 3 |
| D-P15 | live activity | 保留 `node-live-activity`，置于元信息行下方、底栏之前 | PR #776 评审提示 1；运行中实时反馈不可丢 |
| D-P16 | ViewportPortal 层级 | 采用负 z-index，并以 T-GC-B03 作为合并门禁 | PR #776 评审提示 2；仅 `pointer-events-none` 不足以保证视觉在下层 |

### 8.3 PR #776 评审意见落实（3 条非阻塞提示）

| # | 评审意见 | 落实位置 | 验证 |
|---|---|---|---|
| 1 | 保留 AI 节点执行中的动态活动行 `node-live-activity` | 计划 §3.3 #7、§8.1 F12、§8.2 D-P15；卡片三段式中明确置于元信息行下方 | `T-GC-C04`（三态文案、DONE 不渲染）+ `T-GC-B01` 最坏数据中 RUNNING 节点仍可见 |
| 2 | 验证 React Flow v12 `ViewportPortal` 堆叠层级，需负 z-index 或背景节点方式 | 计划 §3.3 #6、§8.2 D-P08/P16；`StageBands` 显式 `zIndex:-1` | `T-GC-B03`：computed z-index <0、`elementFromPoint` 命中卡片、卡片底色未被冲淡 |
| 3 | PRD §3.4 人类卡片仍写「通过 / 打回 / 去审批」，统一为 D-05 单入口 | 已修正 PRD §3.4 并升版 v1.1（本分支提交） | 卡片仅「去审批」；`T-GC-C07` 断言无 `<textarea>`、无「一键通过」 |
| 无 | inline comments | PR #776 当前无 inline comment（已用 `gh pr view` 核对） | 复审时如新增，逐条回复并补测 |

## 9. 命令参考

```bash
# 0) 基线与契约
cd <repo-root>
git fetch origin && git checkout feature/20261211-workflow-graph-canvas-redesign
git merge origin/main            # 仅 merge，禁止 rebase/squash
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 1) 前端单测 / 浏览器测试 / lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:unit -- src/components/workflow/graph/__tests__/graph-layout.test.ts
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run lint

# 2) 服务编排（仅 API 测试需要）
aspire start
aspire wait admin-api agent-api
aspire wait controller-api
aspire describe agent-api
aspire describe controller-api

# 3) L3 API 回归（示例端口以 aspire describe 为准）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test src/agent-api/workflow-graph-canvas.test.ts

# 4) 回归参考（既有用例）
pnpm --dir tests/api test src/agent-api/workflow.test.ts
pnpm --dir tests/api test src/agent-api/session-capabilities.test.ts
```

## 10. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| `measured` 高度回调触发振荡（测量→重排→再测量） | 卡片跳动/CPU 升高 | 2px 量化签名 + 只更新位置不 fitView + 位置变化 >0.5px 才写入；L2-b 连续轮询断言 |
| `ViewportPortal` 在真实 DOM 中仍盖住卡片 | 阶段带冲淡卡片底色 | 负 z-index + `pointer-events-none` + T-GC-B03；失败则退化为「背景节点层」方案（zIndex:-1 自定义节点） |
| 320px 卡片在窄面板（侧栏未收起）横向溢出 | 画布出现滚动条 | 画布容器 `min-w-0 overflow-hidden`；L2-b 1280 视口 `expectNoHorizontalOverflow`；必要时画布内缩放而非改宽度 |
| 逐 Harness 查询增加冷启动延迟 | 模型名短暂回退 `modelId` | 不阻塞渲染；`cache-first` + in-flight 去重；Redis 既有缓存；回退不报错 |
| 共享草稿 store 与 localStorage 时序竞争 | 草稿覆盖/丢失 | 单测覆盖双挂载同步与重挂恢复；写入同步、读取惰性；提交后显式 clear |
| PR 单源改动导致实例级 PR 丢失 | 可追溯性下降 | 仅剥离「已归属」PR；未归属 PR 保留实例栏；`T-GC-U07` + 页面冒烟 |
| 列表视图仍可审批，与图形视图口径偏差 | 用户困惑 | 共享同一 `status-matrix` 文案与同一草稿 store；本次不改列表 IA（D-P12） |

## 11. 验收 checklist

### 11.1 功能验收（对照 PRD 功能点 1–11）

- [ ] 卡片三段式：类型仅图标（有 `title`）、标题 2 行、状态胶囊唯一；无重复类型文字徽标与「已完成」文本。
- [ ] 有会话节点出现「打开会话」图标；无会话不出现。
- [ ] 元信息行 Harness·模型（AI）/阶段名（人类、旗帜）；耗时或 Token 使用 `tabular-nums`；数值变化不抖动。
- [ ] 10–16 字中文标题默认缩放完整可读；≥30 字 2 行省略 + 完整 `title`。
- [ ] 2 PR 节点：卡片恰好 2 个 PR + 2 个检查项，且只出现一处；无 `kind='pr'` 资源 chip。
- [ ] 产物 >2 时出现 `+N`，始终可见可点，点击打开抽屉完整列表。
- [ ] 人类卡片无 `<textarea>`；「去审批」打开抽屉并聚焦输入；实例不可用时禁用 + 原因提示；待审批高亮保留。
- [ ] 任意状态（待审批/多 PR/多产物/失败/返工/长标题）节点矩形互不相交，连线不穿卡。
- [ ] 轮询刷新：尺寸不变不重排/不跳变；尺寸变化一次性重排且不打断平移缩放。
- [ ] 多阶段显示阶段带与名称；单阶段/无阶段不显示空带；阶段带不拦截点击、不冲淡卡片。
- [ ] 亮/暗主题连线与箭头清晰（≥3:1）；完成/执行中/返工打回/失败四类颜色可区分；动效不干扰阅读。
- [ ] 暗色 MiniMap 节点轮廓/状态色可辨；遮罩非整片；可拖动缩放。
- [ ] 节点不可拖动；平移/缩放正常；资源栏在画布上方独立占位；2–3 节点初始不被过度放大。
- [ ] 工具栏「定位执行中节点」可用/禁用正确；控件、缩放、版权不重叠。
- [ ] 多 Harness 实例所有节点显示模型显示名；单 Harness 失败不影响其他节点，失败节点回退原始标识。
- [ ] 单击卡片非交互区只打开一次详情、不闪烁；卡内交互元素不触发详情；亮/暗主题悬停与键盘焦点可见。

### 11.2 工程验收

- [ ] `git diff -- contracts/` 为空；`graphql:check`、`build`、`lint` 全绿。
- [ ] `test:unit` 全部通过；新增/修改用例覆盖 §5.2 全部 ID。
- [ ] `test:browser` 全部通过；§5.3 全部 ID 在真实 Chromium 通过。
- [ ] `tests/api` 新增 spec 通过；§5.4 全部 ID 通过（含缓存/权限/失败降级）。
- [ ] 无 `console.*`；无 `<12px` 字号；无硬编码色值；无三层嵌套卡片。
- [ ] 无新增依赖、无新增环境变量、无数据库迁移、无 Redis key 变更。
- [ ] `docs/knowledges/domain/**` diff 为空，且 PR 描述记录「无影响 + 理由」。
- [ ] PR #776 三条评审提示逐条回复并链接验证用例。
- [ ] 上线单（§7）演练：回滚仅需回滚前端静态产物；监控项可观测。

## 12. 相关文档

- PRD：[`docs/product/draft/20261211-workflow-graph-canvas-redesign.md`](../../product/draft/20261211-workflow-graph-canvas-redesign.md)（v1.1）
- 技术方案：[`docs/engineering/proposals/20261211-feat-workflow-graph-canvas-redesign.md`](../proposals/20261211-feat-workflow-graph-canvas-redesign.md)
- API 集成测试 Spec：[`docs/engineering/plan/20261211-feat-workflow-graph-canvas-redesign-api-spec.md`](./20261211-feat-workflow-graph-canvas-redesign-api-spec.md)
- 通用规范：[`docs/engineering/common-rules.md`](../common-rules.md)
- 前端规范：[`docs/engineering/frontend-rules.md`](../frontend-rules.md)
- 前端测试架构：[`docs/engineering/frontend-testing-architecture.md`](../frontend-testing-architecture.md)
- UI/UX 规范：[`docs/engineering/ui-ux-standards.md`](../ui-ux-standards.md)
- 设计系统：[`docs/engineering/design/20261130-design-system-spec.md`](../design/20261130-design-system-spec.md)
- 领域模型（工作流上下文，未变更）：[`docs/knowledges/domain/60-工作流/00-上下文概览.md`](../../knowledges/domain/60-工作流/00-上下文概览.md)
- 契约：[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)、[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)
- 来源 Issue：[Deliay/z-agent-gear#770](https://github.com/Deliay/z-agent-gear/issues/770)
- 主 PR：[Deliay/z-agent-gear#776](https://github.com/Deliay/z-agent-gear/pull/776)
