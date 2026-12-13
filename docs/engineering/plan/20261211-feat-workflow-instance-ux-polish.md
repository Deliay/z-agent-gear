---
description: 工作流实例页与索引页日常操作体验优化（#771）实现计划——黑板条目默认折叠与键解析（BlackboardPanel + nodeNameById）、列表视图全宽与实例资源统一入口、画布/列表能力对等（编辑能力单点 + 提示词/Agent 配置区块）、顶栏待审批与失败横幅快捷操作、实例查询三态与实例维度状态重置、索引页在线控制器门禁与四档互斥筛选（HOME 选择集 nodes{id type status}）、四类弹窗固定头尾/脏检查/加载态语义；含 agent-api 黑板 updatedAt 稳定兜底修复（Map 与 .lean() 普通对象双形态）、F1~F23 代码事实核对、D1~D18 计划期裁决、T-WFUX*/API-WFUX*/E2E-WFUX1 测试矩阵与上线单
type: Permanent
---

# 工作流实例页与索引页日常操作体验优化 - 实现计划

**功能名称**：工作流实例页与索引页日常操作效率优化（Issue #771）
**关联提案**：[[../proposals/20261211-feat-workflow-instance-ux-polish.md]]
**关联 PRD**：[[../../product/draft/20261211-workflow-instance-ux-polish.md]]
**计划版本**：v1.0
**创建日期**：2026-12-11
**feat-branch**：`feature/20261211-workflow-instance-ux-polish`
**主 PR**：[Deliay/z-agent-gear#775](https://github.com/Deliay/z-agent-gear/pull/775)（base: `main`；本计划与其追加提交同 PR）
**领域模型影响**：本计划不新增领域概念、不改状态机与权限边界，**无需再次修改** `docs/knowledges/domain/60-工作流/`（上游节点已同步：`00-上下文概览.md` 的 READY 按类型区分、实例化在线控制器不变量、黑板更新时间唯一来源与稳定兜底链、索引口径陷阱；`01-聚合与实体.md` 的 `BlackboardEntry.updatedAt` 投影口径）。实现期以代码为准核对，如发现不一致按 §4.2 回写。

> 本计划是 [[../proposals/20261211-feat-workflow-instance-ux-polish.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。
>
> **评审状态**：PR #775 于 2026-12-11 **Approved**。本轮三条意见（索引页四档互斥分桶与 `HomeWorkflowInstanceFields` 内嵌 `nodes { id type status }`、黑板缺失键稳定兜底 `updatedAt → createdAt`、`BlackboardPanel` 的 `nodeNameById` 输入契约与 PRD 笔误）已在上游方案闭环，本计划按其修订后口径拆解，逐项落点见 §8.3。**本节点仅补充实现计划与 API 集成测试 spec，不修改上游方案。**

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下七组改动：

1. **黑板阅读模型（前端）**：条目默认折叠为紧凑标题行（可读标题 + 来源节点标签 + 格式化更新时间 + 展开箭头），单条复制与分区「全部展开/全部折叠」；键解析失败回退原文；折叠态不渲染 Markdown 正文。
2. **列表视图全宽（前端）**：移除 `lg:grid-cols-[1fr_320px]` 右侧栏，主区 `max-w-5xl mx-auto` 居中阅读；黑板/垃圾桶/关联 PR/追加提示词统一收敛到顶栏「实例资源」抽屉（带资源计数）。
3. **画布与列表能力对等（前端）**：Harness 能力查询与 `EditInstanceNodeDialog` 收口到实例页单点；`NodeDetailDrawer` 补齐未开始节点「编辑节点」与折叠式「提示词与 Agent 配置」区块；抽屉桌面端放宽至 `sm:max-w-lg`。
4. **顶栏与横幅快捷操作（前端）**：待审批胶囊改为可点击按钮并定位首个待审批节点/会话；最后节点状态徽标携带节点类型参与语义；失败/重试用尽横幅新增「重启节点」。
5. **实例页状态可信（前端）**：查询三态（失败/不存在/正常）+ 重试；路由 `id` 变化重置全部浮层与失败提醒去重；失败 toast 去重键含失败 episode；移动端返回与删除/归档统一跳 `/workflows`。
6. **索引页门禁与筛选（前端）**：仅在线控制器可实例化（禁止离线兜底）；查询错误态 + 重试；卡片不可用徽标与相对时间；四档互斥筛选（异常 > 待审批 > 执行中 > 其他），数据源为首页聚合选择集 `nodes { id type status }`。
7. **后端只读投影修复（agent-api）**：`mapBlackboardEntries` 兼容 `Map` 与 `.lean()` 普通对象；缺失键兜底改为稳定链（`blackboardUpdatedAt[key]` → 实例 `updatedAt` → 实例 `createdAt` → 当前时间），轮询不抖动。**无 GraphQL schema 变更、无数据迁移、无权限边界变化。**

### 1.2 不在范围

（承接提案 §1.3 与 PRD §5.2）

- 新增/修改 GraphQL schema、resolver 字段、错误码与事件；`contracts/*.graphql` 零 diff。
- 节点状态机、重试调度、审批/打回业务规则、权限与多租户模型。
- 工作流画布布局算法与节点卡片视觉体系（由既有画布方案承担）。
- 工作流模板/配置的服务端校验规则、仓库模板文件格式、归档策略重做。
- 索引页信息架构重做、跨设备偏好同步、服务端筛选参数与分页。
- 黑板结构化标题字段（如确需，必须先改契约再实现；本期选择前端解析）。
- `admin-web`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller` 的代码改动（理由见 §3.2/§3.3）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与共用能力<br/>contracts 零变更确认<br/>home 选择集 nodes{id type status} + 类型 + codegen<br/>blackboard-key / format / filter 纯函数 T-WFUX1~3 先红]
    P1[Phase 1 agent-api 投影修复<br/>mapBlackboardEntries 双形态 + 稳定兜底<br/>T-WFUX4 先红]
    P2[Phase 2 黑板阅读与上下文<br/>BlackboardPanel 折叠/解析/复制/全展开<br/>WorkflowContextPanel 默认展开 + 时间格式<br/>Inspector 下发 nodeNameById T-WFUX5~6 先红]
    P3[Phase 3 实例页编排<br/>列表全宽 + 三态/重试 + 实例切换重置<br/>能力查询与编辑弹窗单点 + 抽屉/顶栏/横幅<br/>四类弹窗布局契约 T-WFUX7~10/12 先红]
    P4[Phase 4 索引页<br/>在线控制器门禁 + 错误态 + 四档筛选<br/>卡片徽标/相对时间 T-WFUX11 先红]
    P5[Phase 5 QA 与收口<br/>T-WFUXB* + API-WFUX* + E2E-WFUX1<br/>领域模型核对 + 全量回归]

    P0 --> P1
    P0 --> P2
    P1 --> P5
    P2 --> P3
    P3 --> P4
    P4 --> P5
```

- **契约先行（Phase 0）**：`contracts/*.graphql` 无 diff（§3.1）；唯一「契约面」动作是前端 operation 选择集扩展与 `graphql:codegen` 再生成，`graphql:check` + `tsc -b` 为硬门禁。
- **Phase 1 与 Phase 2 可并行**：后端修复与前端阅读模块无代码耦合；前端对旧后端仅表现为「更新时间仍为当前时间」，不阻塞开发与灰度（D2）。
- **Phase 3 依赖 Phase 2**：实例页向黑板模块下发 `nodeNameById`，并向抽屉/横幅下发编辑与重启回调。
- **发布顺序**（§7.1）：agent-api → agent-web。后端为纯投影修复，旧前端忽略其变化；新前端依赖 `HOME_OVERVIEW.nodes` 选择集在**同一 agent-api 版本**已可返回（`mapInstance` 早已映射 `nodes`，见 F5），因此前端必须后发。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（零 schema 变更，仅前端 operation 选择集）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | **零改动** | `WorkflowInstance.nodes: [WorkflowNode!]!`、`WorkflowNode.id/type/status`、`BlackboardEntry.updatedAt: String!` 均已存在（:227-268、:301-341、:270-273），本期只消费 | 提案 §3.1；F5 |
| `contracts/home.graphql` | **零改动** | `workflowInstances: [WorkflowInstance!]!` 复用既有类型；索引页分桶所需字段全部来自 `WorkflowInstance` 既有字段 | 提案 §3.1、§5.6；F5 |
| `apps/agent-web/src/graphql/home.ts` | 修改 | `HOME_WORKFLOW_INSTANCE_FIELDS`（:9-33）追加轻量选择集 `nodes { id type status }`（内嵌子文档，零额外 DB 查询）；不追加 `pendingInteractionSessionIds`（字段级 resolver，会放大 15s 轮询为 N+1，D1） | 提案 §3.1、§5.6；PR 评审项 1 |
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | 新增 `WorkflowNodeSummaryData { id: string; type: WorkflowNodeType; status: WorkflowNodeStatus }`；`WorkflowInstanceSummaryData` 增可选 `nodes?: WorkflowNodeSummaryData[]`（归档列表 `GET_WORKFLOW_INSTANCES` 未选 `nodes`，保持可选避免类型漂移） | frontend-rules L1；F6/D16 |
| `apps/agent-web/src/graphql/generated/operations.ts` | 生成物 | 选择集变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 必须零错误 | frontend-rules L1 |

### 3.2 backend

#### agent-api（黑板更新时间只读投影，无 schema/迁移）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | ① `mapBlackboardEntries(map, updatedAtMap, stableFallbackIso)`（:135-144）：`updatedAtMap` 分支改为 `updatedAtMap instanceof Map ? updatedAtMap : new Map(Object.entries((updatedAtMap as Record<string, Date>) ?? {}))`（修复 `.lean()` 普通对象路径被整体丢弃）；② 缺失键兜底由 `new Date().toISOString()`（:142）改为 `toIso(updatedAt.get(key)) ?? stableFallbackIso ?? new Date().toISOString()`；③ `mapInstance`（:157-186）新增 `const stableFallbackIso = toIso(doc.updatedAt) ?? toIso(doc.createdAt)`，对 `blackboard`/`blackboardTrash` 两处调用（:172-173）同时传入。**兜底只影响返回值，不回写数据库** | 提案 §4.1、§3.2；PR 评审项 2；F3/F4 |
| `servers/agent-api/src/graphql/resolvers/workflow.test.ts` | 修改 | 新增 T-WFUX4 用例组（先红后绿）：① `updatedAtMap` 为 `Map` 时取记录值；② 为 `.lean()` 普通对象（`Object.fromEntries`）时同样取记录值（当前实现会失败）；③ 缺失键 → 取实例 `updatedAt` ISO；④ 实例 `updatedAt` 缺失 → 取 `createdAt`；⑤ 两者均缺失 → 返回可解析 ISO（不抛错）；⑥ 既有 `:305-309` 断言保持（零回归） | TDD §4.1；F22 |
| `servers/agent-api/src/graphql/resolvers/home.test.ts` | 修改 | 断言 `homeOverview.workflowInstances` 经 `mapInstance` 透出 `nodes[].id/type/status`（选中即可得），校验与单实例查询同口径 | 提案 §3.1；F5/F23 |

**无需改动但需核对**：`servers/agent-api/src/services/workflow/instance.ts` 的 `.lean()`（:133-146、:154-155）保持现状（D2）；`home.ts` 聚合（:88-93、:149）保持现状（`mapInstance` 已映射 `nodes`）。

#### admin-api / controller-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 工作流实例与黑板为用户侧运行时数据，管理后台无读写面；不触达 admin-api 独占写集合（`authproviders`/`harnessconfigs`/`cloudhostspecs`/`cloudworkloads`/`billing`） |
| `servers/controller-api` | 零改动 | 黑板写入发生在 agent-api 的工作流引擎；`controller-api` 仅提供会话与 ACP 协议，不持有 `workflowinstances`（提案 §2.1 架构图） |
| `servers/cloud-controller` | 零改动 | 与云电脑工作负载/升级通道无关；本需求只读实例文档 |
| `packages/agent-controller` | 零改动 | 工作流 MCP 工具（含 `removeBlackboardKey`）由 agent-api 侧 `tool-handlers` 实现；CLI 不参与黑板投影 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/blackboard-key.ts` | 新增 | 纯函数 `parseBlackboardKey(rawKey, nodeNameById?)`：① 产物键 `{nodeId}-{nodeName}-产物-{title}` → `{ kind:'artifact', title, nodeLabel, nodeId }`（以 `-产物-` 分割，`nodeId` 取首段；`nodeLabel` 优先键内节点名，其次 `nodeNameById[nodeId]`，都不可得为 `null`）；② 打回键 `打回-{nodeId}-{seq}` → `{ kind:'reject', title:'打回记录 {seq}', nodeLabel, nodeId }`；③ 不匹配/异常 → `{ kind:'raw', title: rawKey, nodeLabel:null }`（不丢信息，回退原文）；附 `BLACKBOARD_REJECT_PREFIX` 常量 | 提案 §5.1；PR 评审项 3；F1/F2 |
| `apps/agent-web/src/lib/format.ts` | 修改 | 新增 `formatShortDateTime(value): string \| null`（本地时区 `MM-DD HH:mm`，缺失/非法返回 `null`，供调用方「不渲染占位噪点」）与 `formatRelativeTime(value, now?): string \| null`（`刚刚 / Nm / Nh / 昨天 / Nd / 本地日期`，迁移 `SessionsPanel` 私有实现口径）；`formatDateTime` 保留 | PRD 功能点 6/10；F18；ui-ux §2.2 |
| `apps/agent-web/src/lib/workflow-instance-filter.ts` | 新增 | `WorkflowInstanceFilterKey = 'all'\|'pending'\|'running'\|'abnormal'\|'other'`；`WORKFLOW_INSTANCE_FILTERS`（中文文案，`all` 除外包含「待审批（人类节点待办）」准确表述）；`instanceFilterBucket(instance): 'abnormal'\|'pending'\|'running'\|'other'` 实现**优先级互斥分桶**：① 异常 = `unavailableReason` 非空或存在 `FAILED/RETRY_FAILED`；② 待审批 = 非异常且存在 `type==='HUMAN' && status==='READY'`；③ 执行中 = 非异常非待审批且（`currentNodeNames` 非空或存在 `RUNNING/REWORK/REJECT`）；④ 其他。`nodes` 缺失（旧服务端/归档摘要）时按 D3 退化：`unavailableReason` → 异常、`lastNodeStatus ∈ {FAILED,RETRY_FAILED}` → 异常、`currentNodeNames` 非空 → 执行中、其余 → 其他（**不推断待审批**） | 提案 §5.6；PR 评审项 1；D3 |
| `apps/agent-web/src/components/workflow/BlackboardPanel.tsx` | 修改 | props 增 `nodeNameById?: Record<string, string>`；条目默认折叠（首次进入全部折叠）；标题行 = 解析标题（`truncate`，`title` 为完整 raw key）+ 来源节点标签 + `formatShortDateTime(updatedAt)`（`title` 为原始 ISO）+ 展开箭头；整行 `<button aria-expanded>`；展开后才 `MarkdownContent`；单条复制按钮（`navigator.clipboard.writeText` + `toast` 成功/失败反馈）；分区级「全部展开/全部折叠」以覆盖当前分区全部条目的语义实现；空分区保持「暂无内容」 | PRD 功能点 1；提案 §5.1；F1 |
| `apps/agent-web/src/components/workflow/WorkflowInspectorDrawer.tsx` | 修改 | 由 `instance.nodes` 派生 `nodeNameById`（`Object.fromEntries(nodes.map(n => [n.id, n.name]))`，`useMemo`）并下发 `BlackboardPanel`；抽屉标题区保持现状 | 提案 §5.1「模块输入契约」；PR 评审项 3；F1 |
| `apps/agent-web/src/components/workflow/WorkflowContextPanel.tsx` | 修改 | 分区默认展开条件改为 `count > 0`（有内容默认 `open`，为空默认折叠并展示空态）；`registeredAt`/`lastSyncAt` 改用 `formatShortDateTime`（`title` 原始 ISO）；无内容不渲染占位噪点 | PRD 功能点 2/6；提案 §5.1；F13 |
| `apps/agent-web/src/pages/WorkflowInstancePage.tsx` | 修改 | ① 查询解构增 `error`；渲染三态：`error && !instance` → 错误面板 + 「重试」`refetch`（`data-testid="workflow-instance-error"`）；`!instance && !loading && !error` → 不存在；`loading && !instance` → 骨架。② 新增 `useEffect`（依赖 `[id]`）重置 `detailTarget`/`sideSessionId`/`inspectorOpen`/`restartTarget`/`continueOpen`/`renameOpen`/`renameDraft`/`renameError`/`deleteOpen`/`editTarget` 并清空 `toastedFailedRef.current`。③ 新增 `editTarget: { node, restartMode }` 页面态并挂载唯一 `EditInstanceNodeDialog`（复用既有 capabilities 查询的 `availableServerTypes`）；向 `WorkflowNodeTree` 下发 `onEditNode`，向 `NodeDetailDrawer` 下发 `onEditNode`。④ 列表视图删除 `lg:grid-cols-[1fr_320px]` 右栏（:264-283），改 `mx-auto w-full max-w-5xl min-w-0` 单列。⑤ 失败 toast 去重键改为 `${node.id}:${node.status}:${node.failInfo?.at ?? ''}:${node.startedAt ?? ''}:${node.retryCount}`（`failInfo.at` 为失败 episode 主维度；agent-api 手动重启不更新 `startedAt` 且重置 `retryCount`）。⑥ `handleDelete`/`handleArchive` 跳转 `/workflows`（:179/:194）。⑦ 向 `WorkflowAlertBanners` 下发 `onRestartNode`（`unavailable` 时 undefined），向 `WorkflowTopBar` 下发 `onOpenPendingApproval` | PRD 功能点 2/3/5/8/9；提案 §5.2/§5.3/§5.4；D4/D6/D7 |
| `apps/agent-web/src/components/workflow/WorkflowNodeTree.tsx` | 修改 | 移除自带 `GET_ACP_CAPABILITIES` 查询（:302-309）、`editNode` 状态与 `EditInstanceNodeDialog` 挂载（:343-356）；新增 `onEditNode?: (node, restartMode?) => void` prop，编辑/重启按钮仅在回调存在时渲染（`toggled` 折叠与草稿逻辑零变更）；展示层 `acpServerType` 改用 `harnessLabel()`（:100-107）；产物 Markdown 保持 | 提案 §5.3；D5；F9/F17 |
| `apps/agent-web/src/components/workflow/NodeDetailDrawer.tsx` | 修改 | ① 新增 `onEditNode?: (node) => void`；`nodeNotStarted = (status==='INITIALIZING'\|\|status==='READY') && startedAt == null`，满足且 `!unavailable` 时展示「编辑节点」；② 新增折叠式「提示词与 Agent 配置」区块（默认折叠）：提示词列表、`harnessLabel(acpServerType)`、`modelId`、`initNewWorktree`/`requiresWorktree`，未配置给明确空态；③ 抽屉宽度 `sm:max-w-[380px]` → `sm:max-w-lg`（:384）；④ `startedAt`/`reworkedAt`/`lastSyncAt` 用 `formatShortDateTime` + `title` 原始 ISO（:205/:253-254）；⑤ 既有重启/失败/审批/PR/产物区块保持不变 | PRD 功能点 3/6；提案 §5.3；F12 |
| `apps/agent-web/src/components/workflow/WorkflowTopBar.tsx` | 修改 | ① `pendingApproval` 胶囊由 `<span>` 改为 `<button type="button">`，`onClick={onOpenPendingApproval}`，保留 `aria-label`/`title`/`data-testid`；② 最后节点状态徽标按 `instance.nodes` 反查 `lastNodeName + lastNodeStatus` 的节点类型（新增 `resolveLastNodeType` 私有函数），`label` 用 `nodeStatusLabel(status, type)`、`className` 用 `workflowNodeStatusVisual(status, type).badge`（覆盖 `StatusBadge` 默认中性色，人类 READY 保留琥珀）；③ `MobileBackButton to="/workflows"`（:72）；④ `resourceCount` 保持黑板/PR/提示词计数口径，不新增 trash（避免与「实例资源」抽屉内容不一致的隐性口径） | PRD 功能点 4/9；提案 §5.4；F10/F19 |
| `apps/agent-web/src/components/workflow/WorkflowAlertBanners.tsx` | 修改 | props 增 `onRestartNode?: (node) => void`；失败/重试用尽行新增「重启节点」按钮（`RefreshCw` + 中文文案），`onRestartNode` 缺失（实例不可用）时不渲染或禁用并 `title` 说明原因；与「查看详情」「打开会话」并列 | PRD 功能点 5；提案 §5.4；F11 |
| `apps/agent-web/src/components/workflow/pending-approval.ts` | 修改 | `PendingApprovalSummary` 增 `firstNodeId: string \| null` 与 `firstSessionId: string \| null`（人类 READY 节点优先，其次 `pendingInteractionSessionIds`），供顶栏点击定位；计数口径（按会话去重）不变 | 提案 §5.4；F20 |
| `apps/agent-web/src/components/workflow/WorkflowNodeTreeConstants.ts` | 修改 | `instanceStatusText(instance, nodes?)` 增可选 `nodes`：按 `lastNodeName + lastNodeStatus` 反查类型后使用 `nodeStatusLabel(status, type)`；无类型且 `status==='READY'` 时输出「待开始」（不误报待审批）；`WorkflowInstanceCard` 传入 `instance.nodes` | 提案 §5.4；F19 |
| `apps/agent-web/src/components/workflow/WorkflowInstanceCard.tsx` | 修改 | `instanceStatusText(instance, instance.nodes)`；状态视觉改用 `workflowNodeStatusVisual(status, lastNodeType)`（READY 非人类为中性） | 提案 §5.4；F19 |
| `apps/agent-web/src/pages/WorkflowsIndexPage.tsx` | 修改 | ① `const onlineControllers = controllers.filter(c => c.status==='online')`，`defaultController = onlineControllers[0]`（删除 `?? controllers[0]` 兜底，:29）；② 无在线控制器时按钮禁用（`disabled` + `title`/文案「暂无在线控制器，请先在主机页确认环境在线」），空态 action 同步禁用；③ 解构 `error`/`refetch`：`loading && !data` 骨架、`error && !data` 错误态 + 重试、成功为空空态；④ 新增筛选状态 `filter` 与 `WORKFLOW_INSTANCE_FILTERS` 分段控件；使用 `instanceFilterBucket` 过滤，筛选空态提供「清除筛选」；⑤ 卡片展示不可用徽标（离线/已删除，复用 `unavailableReason` 文案）、`formatRelativeTime(updatedAt)`（`title` 完整时间）、类型感知状态徽标；保持 `grid-cols-1 md:grid-cols-2` 与 `min-w-0` | PRD 功能点 10；提案 §5.6；F7 |
| `apps/agent-web/src/components/workflow/TemplateEditorDialog.tsx` | 修改 | `DialogContent` 由 `max-h-[85vh] overflow-y-auto` 改 `flex max-h-[85vh] flex-col overflow-hidden`；Header/Section 固定，表单主体包 `min-h-0 flex-1 overflow-y-auto`；Footer 固定；错误区固定在 Footer 上方并聚焦/滚动到首个错误；新增 `isDirty` 基线快照 + 关闭确认（只读查看不拦截） | PRD 功能点 11；提案 §5.5；F14；D10/D11 |
| `apps/agent-web/src/components/workflow/ConfigureRepoWorkflowDialog.tsx` | 修改 | 同上布局契约；`GET_ACP_CAPABILITIES` 解构 `loading` 并下传 `WorkflowGraphEditor` 的 `capabilitiesLoading`（加载期不显示「暂无可用工具」）；`isDirty` 关闭确认；提交失败错误固定底栏 | PRD 功能点 11；提案 §5.5；F14/F15 |
| `apps/agent-web/src/components/workflow/EditInstanceNodeDialog.tsx` | 修改 | 同上布局契约；错误固定在 Footer 上方；`isDirty` 关闭确认（编辑与 `restartMode` 均适用）；保存失败的服务端原因仍原样展示 | PRD 功能点 11；提案 §5.5；F14 |
| `apps/agent-web/src/components/workflow/ContinueWorkflowDialog.tsx` | 修改 | 同上布局契约；补 `SelectIcon`（控制器/工作路径/Harness 映射 `Select`）、`harnessLabel()`（:328-333 原文枚举）与统一复选框样式（:298 原生 checkbox → 现有 `Switch`/受控样式）；`DETECT_GIT_REPO` 解构 `loading`，加载期不渲染「不是 Git 仓库」结论（:311-313）；`isDirty` 关闭确认 | PRD 功能点 11；提案 §5.5；F14/F15/F16 |
| `apps/agent-web/src/components/workflow/WorkflowGraphEditor.tsx` | 修改 | props 增 `capabilitiesLoading?: boolean`；:557-559 空工具提示仅在 `!capabilitiesLoading` 时渲染；其余节点编辑逻辑零变更 | PRD 功能点 11；提案 §5.5；F15 |
| `apps/agent-web/src/components/sidebar/SessionsPanel.tsx` | 修改 | 删除私有 `formatRelativeTime`（:27-41），改为从 `@/lib/format` 导入（行为逐字一致，单一来源） | F18；D9 |
| 测试（先红后绿，§4.1） | 新增/修改 | 见 §5 测试矩阵（`src/lib/__tests__/blackboard-key.test.ts`、`format.test.ts`、`workflow-instance-filter.test.ts`、`components/workflow/__tests__/BlackboardPanel.test.tsx`、`WorkflowContextPanel.test.tsx`、`WorkflowAlertBanners.test.tsx`、`WorkflowTopBar.test.tsx`、`NodeDetailDrawer.test.tsx`、`WorkflowNodeTree.test.tsx`、`WorkflowInstancePage.test.tsx`、新增 `pages/__tests__/WorkflowsIndexPage.test.tsx`、四类弹窗测试、`*.browser.test.tsx`） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台工作流操作面与 agent-api 只读投影；`admin-web` 无工作流实例页面与对应 GraphQL operation（其 codegen 仅加载 `contracts/admin-*.graphql`）。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无**。不新增集合/字段/索引；`workflowinstances.blackboardUpdatedAt` 为既有 `Map<String,Date>`（`models/workflow-instance.ts:146`） |
| 契约/代码生成 | `contracts/*.graphql` 零 diff；仅 `apps/agent-web` 再生成 `generated/operations.ts`（L1 门禁） |
| 依赖 | 无新增 npm 依赖（时间格式化不引入日期库，D9） |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新端口/新服务 |
| 日志 | 不新增服务端日志字段与埋点；映射修复不改变既有日志口径；前端异常仍走 `lib/logger.ts`，禁止 `console` |
| 链路 | 无新增 span/事件；5s 实例轮询与 15s 首页轮询频率不变 |
| 环境变量 | **无新增/无变更**（§7.4） |
| 发布顺序 | agent-api（投影修复）→ agent-web（消费新选择集与交互） |
| 回滚 | 见 §7.2；无迁移脚本、无数据回滚需求 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/workflow-blackboard.test.ts` | 新增 | API-WFUX1~5、7~8（黑板 `updatedAt` 投影与稳定兜底、trash 分键、lean 双路径、鉴权/越权、整表缺失防御），细则见独立 spec | 提案 §3.2/§4.1；F23 |
| `tests/api/src/agent-api/home.test.ts` | 修改 | API-WFUX6：`homeOverview.workflowInstances` 选择 `nodes { id type status }` 与单实例查询同口径（含 HUMAN `READY` 判定可行）；既有 home 用例零回归 | 提案 §3.1/§5.6；F5 |
| `apps/agent-web/src/**/__tests__/*` | 新增/修改 | T-WFUX1~12（unit）与 T-WFUXB1~3（browser），见 §5 | 提案 §9/§7；frontend-testing-architecture §2 |
| `tests/e2e/src/workflow-instance-ux.spec.ts` | 新增 | E2E-WFUX1（`isolated`，1 条黄金路径）：列表视图全宽 → 顶栏「实例资源」→ 黑板条目默认折叠/展开/复制 → 画布抽屉编辑未开始节点 → 顶栏待审批点击定位 | PRD 功能点 1/2/3/4；frontend-testing-architecture §6 |
| 既有套件 | 回归 | `apps/agent-web` unit+browser、`servers/agent-api` 单测、`tests/api` 全量（串行）；重点 `workflow.test.ts` 黑板断言、`WorkflowDetailRefactor.test.tsx`、`WorkflowInstancePage.test.tsx`、`WorkflowNodeTree.test.tsx`、四类弹窗测试零回归 | common-rules Test Pitfalls |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261211-feat-workflow-instance-ux-polish-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 纯函数（T-WFUX1~3）先红：键解析三类（产物/打回/回退）、时间格式化边界（null/非法/跨天/未来）、四档互斥分桶（含优先级冲突：不可用且失败节点同时存在 → 异常；HUMAN READY + RUNNING 并存 → 待审批；REJECT 计入执行中）。
  - 后端投影（T-WFUX4）先红：`.lean()` 普通对象路径当前会回退到「当前时间」，测试必然红；缺失键稳定兜底（实例 `updatedAt` → `createdAt`）。
  - 黑板模块（T-WFUX5）先红：默认折叠、点击展开、复制、分区批量、`nodeNameById` 标签、无法解析回退原文、`aria-expanded`。
  - 抽屉/顶栏/横幅（T-WFUX7~9）先红：未开始编辑入口、提示词配置区、待审批按钮可点击、非人类 READY 文案、重启按钮与不可用禁用。
  - 实例页（T-WFUX10）先红：`error` 与「不存在」区分、重试、`id` 切换重置、失败 episode 去重、跳转 `/workflows`。
  - 索引页（T-WFUX11）先红：离线控制器禁用、错误态、筛选互斥与空态、不可用徽标、相对时间。
  - 弹窗（T-WFUX12）先红：固定头尾类断言、未保存关闭确认、加载期不渲染误导提示。
  - 浏览器层（T-WFUXB1~3）先红：窄视口 375px 黑板标题/长键/Markdown 表格无横向溢出；索引页筛选与禁用态真实布局；抽屉长内容无溢出。
- **绿（最小实现）**：一次只满足当前测试（例如先让产物键解析通过，再补打回键；先修 `Map` 分支，再补普通对象分支）。
- **重构**：全绿后收敛单一来源——时间格式化集中 `lib/format.ts`；状态文案/视觉集中 `lib/status-matrix.ts`；筛选常量与分桶集中在 `workflow-instance-filter.ts`；键解析唯一 `blackboard-key.ts`；`SessionsPanel` 去掉私有相对时间实现。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：`mapBlackboardEntries` 签名变更后，回填 `workflow.test.ts`/`home.test.ts` 既有断言；`WorkflowNodeTree` 移除内部能力查询后，回填其测试的 Apollo mock（不再需要 `useQuery` 返回值）；`instanceStatusText` 增参后回填 `WorkflowInstanceCard.test.tsx`。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划**不新增/不修改** `docs/knowledges/domain`：上游节点已按「方案预对齐」写入本次全部领域事实（READY 类型语义、实例化在线控制器不变量、黑板更新时间唯一来源与稳定兜底链），而本计划新增内容均为展示层交互与只读投影实现，不改变聚合、字段、索引、状态机、领域事件与权限。实现期需**以代码为准**核对以下三条，如发现不一致则在本分支回写：

1. `00-上下文概览.md` 口径陷阱 9：`BlackboardEntry.updatedAt` = `blackboardUpdatedAt[key]`，`.lean()` 普通对象与 `Map` 同语义，缺失键兜底稳定（实例 `updatedAt` → `createdAt` → 当前时间）→ 对应 `workflow.ts` 投影（F3）。
2. `00-上下文概览.md` 节点类型差异：`READY` 按类型区分（HUMAN=待审批，AI/FLAG=待开始）→ 对应顶栏/卡片/索引分桶（F10/F19）。
3. `00-上下文概览.md` 实例不变量 10：无在线控制器禁止实例化、不得离线兜底 → 对应索引页门禁（F7）。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若实现严格按上述口径落地且无偏差，则领域模型保持零 diff（在 PR 描述中说明「已核对，无回写」）。

## 5. 测试矩阵

> 命名空间 **WFUX**（workflow UX）：`T-WFUX*` 单测/组件测试、`T-WFUXB*` 真实浏览器、`API-WFUX*` API 集成、`E2E-WFUX1` E2E；全仓检索 `WFUX` 无冲突（§8.1 F21）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit 纯函数 | T-WFUX1 | 黑板键解析（`blackboard-key.test.ts`） | `{nodeId}-{name}-产物-{title}` → 标题/节点标签；`打回-{nodeId}-{seq}` → 「打回记录 N」+ 反查节点名；键内缺节点名 → `nodeNameById`；均缺 → 无标签（不展示裸 ID）；不匹配 → 原文；超长/异常键不抛错 |
| unit 纯函数 | T-WFUX2 | 时间格式化（`format.test.ts`） | `formatShortDateTime` 输出 `MM-DD HH:mm`；null/非法 → null；`formatRelativeTime` 刚刚/Nm/Nh/昨天/Nd/日期；注入固定 `now` 可确定性 |
| unit 纯函数 | T-WFUX3 | 四档互斥分桶（`workflow-instance-filter.test.ts`） | 不可用 → 异常；FAILED/RETRY_FAILED → 异常；HUMAN READY → 待审批（与 RUNNING 并存仍待审批）；RUNNING/REWORK/REJECT + `currentNodeNames` → 执行中；无在线信息/已完成 → 其他；旧数据缺 `nodes` 不推断待审批 |
| unit（agent-api） | T-WFUX4 | 黑板 `updatedAt` 投影（`resolvers/workflow.test.ts`） | `Map` 与普通对象均取记录值；缺失键 → 实例 `updatedAt`；`updatedAt` 缺失 → `createdAt`；均缺失 → ISO；trash 按各自 key 取值；既有 value/key 断言零回归 |
| unit（前端） | T-WFUX5 | `BlackboardPanel` | 首次全折叠且不渲染 Markdown；点击展开/再折叠；`aria-expanded`；复制成功/失败 toast；分区全部展开/全部折叠；来源节点标签；无法解析回退原文；更新时间展示 + `title` 原始 ISO |
| unit（前端） | T-WFUX6 | `WorkflowContextPanel` | `count>0` 默认展开、为空默认折叠且空态；`registeredAt`/`lastSyncAt` 格式化；缺失时间不渲染 |
| unit（前端） | T-WFUX7 | `NodeDetailDrawer` | 未开始（INITIALIZING/READY 且 `startedAt=null`）显示「编辑节点」并回调；已开始/已完成无入口；提示词与 Agent 配置默认折叠、展开显示 `harnessLabel`/模型；不可用禁用；时间格式化；`sm:max-w-lg` 类存在 |
| unit（前端） | T-WFUX8 | `WorkflowAlertBanners` | 失败/重试用尽行有「重启节点」并回调；`onRestartNode` 缺失时不渲染/禁用；既有查看详情/打开会话不受影响 |
| unit（前端） | T-WFUX9 | `WorkflowTopBar` + `pending-approval` | 待审批胶囊为按钮并可回调；无信号不渲染；人类 READY 琥珀「待审批」、AI READY 中性「待开始」；`firstNodeId`/`firstSessionId` 优先级；移动返回 `/workflows` |
| unit（前端） | T-WFUX10 | `WorkflowInstancePage` | `error && !data` 错误 + 重试（不显示「不存在」）；成功空 → 不存在；`id` 变化重置抽屉/侧栏/资源抽屉/对话框/去重集合；失败 episode 键含 `failInfo.at`（每次失败/重试用尽刷新），`startedAt/retryCount` 仅作补充；删除/归档跳 `/workflows`；列表视图无右栏、`max-w-5xl` |
| unit（前端） | T-WFUX11 | `WorkflowsIndexPage`（新增） | 无在线控制器禁用实例化（含空态）；有在线控制器用其 `id`；error 态 + 重试（不显示「暂无实例」）；四档筛选互斥与「清除筛选」空态；不可用徽标；相对时间 |
| unit（前端） | T-WFUX12 | 四类弹窗 | `flex max-h-[85vh] flex-col overflow-hidden` + 主体 `overflow-y-auto`；有改动关闭弹确认、无改动直接关闭；加载期不渲染「暂无可用工具」「不是 Git 仓库」；Continue 有 `SelectIcon`、`harnessLabel`、统一复选框 |
| browser（L2） | T-WFUXB1 | 黑板窄视口 | 375px 下标题行不溢出、长键 `truncate` + `title`、展开 Markdown 表格/代码块内部滚动且 `expectNoHorizontalOverflow` |
| browser（L2） | T-WFUXB2 | 索引页 | 375px 单列无溢出；筛选切换真实渲染；禁用按钮可访问名称与引导文案 |
| browser（L2） | T-WFUXB3 | 抽屉 | `sm:max-w-lg` 桌面宽度；窄屏全宽；提示词/长描述/表格无横向溢出 |
| API 集成 | API-WFUX1~8 | 见独立 spec | [[20261211-feat-workflow-instance-ux-polish-api-spec.md]] §4 |
| E2E | E2E-WFUX1 | 跨服务黄金路径 | 列表视图全宽、资源抽屉、黑板折叠/展开/复制、抽屉编辑未开始节点、待审批定位（`isolated`；≤1 条，不扩 `@smoke`） |
| 回归 | 既有全量 | 零回归 | 黑板 key/value/顺序与既有断言逐字不变；`WorkflowDetailRefactor`/`WorkflowNodeTree`/`WorkflowInstancePage`/四类弹窗测试全绿；`tests/api` 全量串行通过 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与执行顺序。

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `workflowinstances.blackboard` | agent-api 工作流引擎唯一写方 | 既有 `Map<String,String>` | 只读投影为 `BlackboardEntry[]`，key/value 零变更 | 无 |
| `workflowinstances.blackboardTrash` | agent-api | 既有 `Map<String,String>` | 与 blackboard 共用 `blackboardUpdatedAt` 映射，**按各自 key 取值**；缺失键走同一稳定兜底 | 无 |
| `workflowinstances.blackboardUpdatedAt` | agent-api | 既有 `Map<String,Date>`（`models/workflow-instance.ts:146`） | 更新时间唯一事实来源；映射层同时支持 `Map` 与 `.lean()` 普通对象（`Object.entries` 归一） | 无（不新增索引） |
| `workflowinstances.updatedAt` / `createdAt` | Mongoose timestamps | 既有 | 仅作缺失键兜底链的第二/三级；不写回、不改变语义 | 无 |
| `workflowinstances.nodes[]` | agent-api | 既有子文档数组 | 首页聚合按 `nodes { id type status }` 选择即可返回（`mapInstance` 已映射），**零额外 DB 查询** | 无 |

**执行顺序**：

1. Phase 0：确认 `contracts/*.graphql` 零 diff → 前端 `home.ts` 选择集与 `workflow.ts` 类型 → `pnpm --dir apps/agent-web run graphql:codegen`（生成物同提交）。
2. Phase 1：agent-api `mapBlackboardEntries` + `mapInstance` 兜底链（无迁移）→ 单测 T-WFUX4 绿。
3. Phase 2/3/4：前端模块与页面依次落地（无迁移）。
4. Phase 5：API 集成与 E2E；领域模型三条口径核对；无回写则在 PR 描述标注「已核对，无回写」。

**无迁移风险**：不新增集合/字段/索引，不需要考虑迁移编号冲突、回填脚本或索引 drop。

## 7. 上线单

### 7.1 发布步骤

1. **前置门禁**：`pnpm --dir apps/agent-web run graphql:check`、`pnpm --dir apps/agent-web run build`（`tsc -b`）、`pnpm --dir apps/agent-web run lint`、`pnpm --dir apps/agent-web test`、`pnpm --dir servers/agent-api test` 全绿；`tests/api` 串行全量通过。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-api**：投影修复。旧前端不读取 `blackboardUpdatedAt` 以外的新行为，唯一可见变化是更新时间变为真实持久化时间（正向修复）；`homeOverview.nodes` 本就可返回，无兼容性风险。
   2. **agent-web**：新交互与首页选择集。依赖同版本 agent-api 返回 `nodes`；若前端先发而 agent-api 未更新，`nodes` 仍可返回（`mapInstance` 既有行为），但黑板时间仍抖动——因此仍要求后端先发。
3. **无灰度开关**：全部为展示层与只读投影，无开关；如前端出现严重问题可按 §7.2 回退前端。
4. **验证冒烟**（真实环境）：
   1. 进入任一实例：黑板分区与条目默认折叠，标题可读、来源节点正确、更新时间不再随 5s 轮询变化；展开/折叠/复制/全部展开可用。
   2. 列表视图无右栏，正文宽度恢复；顶栏「实例资源」可打开抽屉，关联 PR/追加提示词有内容时默认展开。
   3. 画布视图打开未开始节点抽屉 → 可见「编辑节点」与提示词/Agent 配置；保存后实例刷新；已开始节点无编辑入口。
   4. 打开存在失败节点的实例：横幅「重启节点」可打开重启确认；顶栏「待人工审批」可点击定位。
   5. 切换到另一个实例：抽屉/侧栏/资源抽屉/对话框全部关闭；节点再次失败仍会 toast（同一 episode 不重复）。
   6. 索引页：断开全部控制器 → 实例化按钮禁用 + 引导；恢复在线 → 使用在线控制器；筛选四档互斥且空态可清除。
   7. 长表单弹窗：标题与操作栏固定，仅主体滚动；校验错误在底栏附近；有改动关闭弹确认。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api（与发布相反；前端先退即可恢复旧交互，后端投影修复对旧前端无破坏）。
- **交叉兼容**：
  - 旧 agent-web + 新 agent-api：旧前端忽略 `BlackboardEntry.updatedAt` 的新稳定性（仍展示该字段，时间正确），零功能回退。
  - 新 agent-web + 旧 agent-api：`HOME_OVERVIEW` 未选 `nodes` 的旧服务端行为不存在（字段本就可选）；若确为更旧版本且不返回 `nodes`，索引分桶按 D3 降级为「执行中/异常/其他」，不误报待审批。
- **数据兼容**：零迁移、零回写；`blackboardUpdatedAt` 与实例时间戳均为既有数据，无需回滚脚本。
- **运行期止损**：前端问题回退 agent-web 版本；后端投影问题回退 agent-api 版本（唯一后果是更新时间恢复抖动，不影响数据与流转）。

### 7.3 监控告警

- **结构化日志**：不新增日志字段与 `component`；既有 `graphql` 访问日志与工作流引擎日志口径不变（`contracts/observability.md`）。
- **指标口径**：`workflowInstance` / `workflowInstances` / `homeOverview` 查询错误率与 P95 延迟（选择集扩展只增加序列化字段，不增加 DB 查询，延迟应无显著变化）；前端异常上报沿用现有出口。
- **告警口径**：① `homeOverview` P95 延迟显著上升（若出现，优先排查是否误引入 `pendingInteractionSessionIds` 等字段级 resolver，D1）；② `workflowInstance` 5xx/GraphQL 错误率上升；③ 黑板条目时间在轮询间抖动（可通过 API-WFUX1/3 的回归失败或用户反馈发现）。
- **不变量看护**：两次查询同一黑板块 `updatedAt` 稳定；`updatedAt` 只来自 `blackboardUpdatedAt` 或稳定实例时间；`blackboard` key/value 与顺序不变；实例查询仅返回当前用户可见实例。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 本需求不引入任何新环境变量、开关或密钥 |
| `MONGODB_URI` / `REDIS_URL` 等 | 既有 | 复用 | 见各服务配置 | 数据与轮询链路零变更 |
| `LOG_LEVEL` / `OTEL_*` | 全部 | 复用 | — | 可观测性口径不变 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `BlackboardPanel` 现 85 行：props 仅 `{ blackboard, trash }`（:6-9）；`EntryList` 直接渲染裸 key（:19）与全量 Markdown（:20-21）；无 `updatedAt` 使用；分区默认折叠（`useState(false)` :41）；无复制与分区批量操作 |
| F2 | 黑板 key 约定与写入：`artifactKey` = `{nodeId}-{nodeName}-产物-{title}`（`services/workflow/blackboard.ts:22-24`）；打回键 `打回-{nodeId}-{序号}`（:64-89）；`setValue`/`removeKey`/`addRejectRecord` 均写 `blackboardUpdatedAt`（:32/:44/:86） |
| F3 | 映射缺陷：`mapBlackboardEntries`（`resolvers/workflow.ts:135-144`）只在 `updatedAtMap instanceof Map` 时取值（:137），`.lean()` 普通对象被丢弃；缺失键回退 `new Date().toISOString()`（:142）→ 每次查询变化；`mapInstance` 对 blackboard/blackboardTrash 共用该映射（:172-173） |
| F4 | 实例查询主路径均为 `.lean()`：`services/workflow/instance.ts:133-146`（list）、`:154-155`（findById）→ 普通对象分支是生产主路径，`Map` 分支主要服务单测/文档态 |
| F5 | 首页聚合：`resolvers/home.ts:88-93` 调 `workflowInstanceService.list`，`:149` 调 `mapInstance`；`mapInstance` 已映射完整 `nodes`（含 `id/type/status`），因此前端选择 `nodes { id type status }` **零额外 DB 查询**，无需改后端 |
| F6 | 前端首页选择集缺 `nodes`：`apps/agent-web/src/graphql/home.ts:9-33` 只选摘要字段（含 `lastNodeStatus`），无法区分 HUMAN/AI 的 `READY`，也无法按节点判断 FAILED |
| F7 | 索引页：`WorkflowsIndexPage.tsx:29` 为「在线优先，否则 `controllers[0]`」；`:40-45`/`:61-67` 使用 `defaultController`；`:48` 仅判 `loading && !data`（无 `error`）；`:95` 用 `toLocaleDateString`（无相对时间）；无状态筛选与不可用徽标 |
| F8 | 实例页：查询仅解构 `{ data, loading, refetch }`（:85-92）；`error` 未处理，`:158-164` 把「失败」与「不存在」合并；`:262-283` 列表视图为 `lg:grid-cols-[1fr_320px]` 双列；删除/归档跳 `/sessions`（:179/:194）；浮层状态为页面级（:54-77），无路由 `id` 重置 |
| F9 | 能力查询与编辑弹窗重复：实例页已查 `GET_ACP_CAPABILITIES`（:123-126）并挂载重启用 `EditInstanceNodeDialog`（:305-317）；`WorkflowNodeTree` 又独立查询（:302-309）并挂载编辑用弹窗（:343-356） |
| F10 | 顶栏：待审批为 `<span>`（:99-109），不可点击；最后节点状态徽标用 `resolveStatus('workflowNode', lastNodeStatus)`（:111-118），未携带节点类型；`resourceCount` 统计黑板/PR/提示词（:54-57） |
| F11 | 失败横幅 props 无重启回调（`WorkflowAlertBanners.tsx:5-11`）；节点行只有「查看详情」「打开会话」（:89-108） |
| F12 | 节点抽屉：宽度固定 `sm:max-w-[380px]`（`NodeDetailDrawer.tsx:384`）；时间原样 ISO（`lastSyncAt` :205、`startedAt/reworkedAt` :253-254）；无编辑入口、无提示词/Agent 配置区块；已有重启/立即失败/审批/PR/产物区块（:95-118、:122-143、:146-213、:216-246） |
| F13 | 上下文面板：分区默认 `useState(false)`（`WorkflowContextPanel.tsx:26`）；`registeredAt`/`lastSyncAt` 原样输出（:89-90、:103-106） |
| F14 | 四类弹窗均为 `max-h-[85vh] overflow-y-auto`（Template:114、ConfigureRepo:130、Continue:219、Edit:196），整块滚动、标题与操作栏会滚出视口；四文件均无 `isDirty` 与关闭确认（grep 零命中） |
| F15 | 加载期误导提示：`WorkflowGraphEditor.tsx:557-559` 在 `availableServerTypes.length===0` 时立即显示「该 Controller 暂无可用工具」，不感知查询 loading；`ContinueWorkflowDialog.tsx:86` 查 `DETECT_GIT_REPO` 未解构 `loading`，:311-313 直接按 `!isGitRepo` 显示「不是 Git 仓库」 |
| F16 | `ContinueWorkflowDialog` 使用原生 `<input type="checkbox">`（:298），Harness 映射展示原始枚举 `原 Harness：{original}`（:328-333），`Select` 未使用 `SelectIcon`（全文件零命中；仓内先例 `NewSessionDialog.tsx:447` 等） |
| F17 | 列表节点树直接展示 `node.agentConfig.acpServerType`（`WorkflowNodeTree.tsx:100-107`），未用 `lib/harness-labels.ts` 的 `harnessLabel()` |
| F18 | 时间工具：`lib/format.ts` 仅有 `formatDateTime`（zh-CN 全量本地化）；`components/sidebar/SessionsPanel.tsx:27-41` 另有私有 `formatRelativeTime`（刚刚/Nm/Nh/昨天/Nd/日期） |
| F19 | 状态语义单源已就绪：`lib/status-matrix.ts:353-370` 提供类型感知 `workflowNodeStatusVisual/Label`；但 `WorkflowNodeTreeConstants.instanceStatusText`（:72-83）仍用无类型 `NODE_STATUS_LABELS`（:81），会把任意 READY 显示为「待审批」；`WorkflowInstanceCard.tsx:32` 消费该函数 |
| F20 | `pending-approval.ts:16-31` 仅返回 `count/humanPending/pendingInteractions`，无首个待审批目标（节点 id / 会话 id） |
| F21 | 前端测试底座：`pages/__tests__/WorkflowInstancePage.test.tsx` 已 mock Apollo/路由/抽屉/编辑弹窗（:1-113）；`components/workflow/__tests__/` 有 NodeDetailDrawer/WorkflowTopBar/四类弹窗测试，但**无** `BlackboardPanel`/`WorkflowContextPanel`/`WorkflowsIndexPage` 测试；`WorkflowNodeTree.test.tsx` 依赖内部 `useQuery` mock（:12-20）；全仓 `WFUX` 前缀零命中 |
| F22 | 后端单测：`resolvers/workflow.test.ts:168-170` 使用 `Map` fixture，`:305-309` 已断言 `blackboard[0].updatedAt`（Map 记录值）→ 新增普通对象/缺失键用例需先红 |
| F23 | API 测试先例：`tests/api/src/agent-api/workflow.test.ts:180-184` 已查询 `blackboard/blackboardTrash { key value updatedAt }`；`home.test.ts` 有 `HOME_OVERVIEW` 用例；DB 直连先例 `workflow-interrupt-retry.test.ts:324/348`（`mongoose.connect(MONGODB_URI)` + 原集合读写） |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | **契约零变更**；唯一「契约面」变更是前端 operation 选择集 `nodes { id type status }`；**不**把 `pendingInteractionSessionIds` 加入首页聚合 | 提案 §3.1/§5.6；字段级 resolver 在 15s 轮询下形成 N+1（F5/F6）；`mapInstance` 已返回 `nodes`，选择即用（F5） |
| D2 | 兜底稳定链在 `mapInstance` 计算一次 `stableFallbackIso = toIso(doc.updatedAt) ?? toIso(doc.createdAt)` 传入映射函数；**不回写数据库**；`instance.ts` 的 `.lean()` 保持 | 提案 §4.1；影响面最小；回写会把「兜底」变成「事实」，破坏唯一来源语义（F3/F4） |
| D3 | 索引分桶为纯前端互斥优先级（异常→待审批→执行中→其他）；旧数据缺 `nodes` 时**不推断待审批**（仅 `unavailableReason`/`lastNodeStatus`/`currentNodeNames` 退化） | 领域不变量「READY 按类型区分」优先于「尽量多显示待审批」；新前端在后端之后发布，缺 `nodes` 仅存在于更旧服务端（F6/F7） |
| D4 | 顶栏待审批点击目标：`firstNodeId`（人类 READY）优先打开节点详情，否则 `firstSessionId`（待处理交互）打开会话；计数仍按会话去重 | 提案 §5.4；一次点击直达「可操作对象」，不新增第二套口径（F20） |
| D5 | 编辑能力单点：实例页持有唯一 `GET_ACP_CAPABILITIES` 与唯一 `EditInstanceNodeDialog`；`WorkflowNodeTree`/`NodeDetailDrawer` 只接收 `onEditNode` 回调 | 提案 §5.3/§6.1；消除重复查询与重复挂载（F9） |
| D6 | 实例切换以 `useEffect([id])` 重置状态，**不用路由 key 重挂载**页面 | 重挂载会丢 Apollo 缓存中的已加载数据与草稿输入，并触发额外请求；`id` 重置已覆盖「不残留」验收（F8） |
| D7 | 失败 toast 去重键 = `${node.id}:${node.status}:${node.failInfo?.at ?? ''}:${node.startedAt ?? ''}:${node.retryCount}` | 同节点同状态在同一 episode 只提醒一次；`failInfo.at` 在每次 fail/retryExhausted 时刷新，可识别「手动重启后再次失败」的新 episode。仅用 `startedAt/retryCount` 不可行：agent-api 手动重启不更新 `startedAt` 且 `resetRetryState` 会把 `retryCount` 重置为 0（提案 §5.2；F8） |
| D8 | 列表视图布局：删除右栏，`mx-auto w-full max-w-5xl min-w-0` 单列；黑板/垃圾桶/PR/提示词统一走顶栏资源抽屉 | PRD 功能点 2；UI 规范「主舞台居中阅读宽度上限」；避免两套入口（F8） |
| D9 | 时间展示不引入日期库：`formatShortDateTime`（`MM-DD HH:mm`）+ `formatRelativeTime`（迁移侧栏口径），`title` 用原始 ISO；缺失不渲染占位噪点 | 提案 §5.7/§6.1；减少依赖与体积（F18） |
| D10 | 弹窗容器统一 `flex max-h-[85vh] flex-col overflow-hidden`，主体 `min-h-0 flex-1 overflow-y-auto`，`DialogFooter` 保持固定（既有 `-mx-4 -mb-4` 负边距继续生效） | PRD 功能点 11；`DialogContent` 基础为 `grid`，显式覆盖为 flex 列才能固定头尾（F14） |
| D11 | 脏检查：打开时记录表单快照 JSON 作为基线，关闭时 `dirty` → `ConfirmDialog`；只读模板查看不拦截，编辑/重启/接续均拦截 | PRD 功能点 11；避免「未保存丢内容」与「只读被骚扰」（F14） |
| D12 | 加载态语义：`WorkflowGraphEditor` 增 `capabilitiesLoading`，`ContinueWorkflowDialog` 解构 `DETECT_GIT_REPO.loading`；加载期只展示加载态，不输出「暂无可用工具」「不是 Git 仓库」结论 | PRD 功能点 11；当前实现会闪现误导结论（F15） |
| D13 | 实例页三态：`error && !instance` → 错误 + 重试；`!instance && !loading && !error` → 不存在；轮询期间的瞬时错误不替换已渲染内容 | 提案 §3.3/§5.2；避免把「查询失败」误报为「实例被删除」（F8） |
| D14 | 索引页控制器门禁：仅 `status==='online'`；无在线时按钮 `disabled` + 可访问名称 + 引导文案；空态 action 同步禁用 | PRD 功能点 10；离线兜底会创建立即不可用实例（F7；领域不变量 10） |
| D15 | 索引筛选状态为页面会话内 `useState`，不写 URL、不触发请求；「全部」展示完整未分桶列表 | 提案 §5.6/§6.1；数据已在首页聚合内（D1） |
| D16 | `WorkflowInstanceSummaryData.nodes` 为**可选**；归档列表 `GET_WORKFLOW_INSTANCES` 不扩选择集 | 归档列表为按需懒加载且不需要筛选；必填会让既有查询类型漂移（F6/F7） |
| D17 | 顶栏「实例资源」计数维持黑板 + PR + 提示词（不含垃圾桶）；垃圾桶在抽屉内独立分区展示 | 既有口径（F10）；垃圾桶条目属「已移除」，计入总数会与抽屉内容语义冲突 |
| D18 | E2E 仅 1 条黄金路径（`isolated`），不扩 `@smoke`；纯布局/异常态全部下沉 L2 browser | frontend-testing-architecture §2/§6；避免 E2E 膨胀（F21） |

### 8.3 PR #775 评审意见落实（2026-12-11，Approved）

| 评审项 | 上游修订口径 | 本计划落点 |
|---|---|---|
| 1. 索引页「待审批」与 READY 领域不变量冲突、`HOME_OVERVIEW` 字段缺口 | 明确四档互斥优先级；`HomeWorkflowInstanceFields` 增轻量内嵌 `nodes { id type status }`（零额外 DB 查询）；不引入 `pendingInteractionSessionIds`（15s N+1）；明确「索引待审批 = 人类节点待办，会话交互不纳入」 | §3.1 `home.ts`/`workflow.ts`；§3.3 `workflow-instance-filter.ts`/`WorkflowsIndexPage.tsx`；D1/D3/D15；API-WFUX6；T-WFUX3/T-WFUX11 |
| 2. 黑板缺失 `blackboardUpdatedAt` 兜底与「刷新不抖动」矛盾 | 兜底改为稳定链 `blackboardUpdatedAt[key]` → 实例 `updatedAt` → 实例 `createdAt` → 当前时间；不回写 | §3.2 `workflow.ts`/`workflow.test.ts`；D2；API-WFUX3/API-WFUX8；T-WFUX4 |
| 3. `BlackboardPanel` 输入契约未明确 / PRD 笔误 | 明确由实例页/资源抽屉下发 `nodeNameById`；PRD 文案已修正为「黑板条目默认全部折叠的干净初始态」 | §3.3 模块输入契约（`BlackboardPanel`/`WorkflowInspectorDrawer`）；T-WFUX5 |

> 本轮评审为 **LGTM（无需修改上游产物）**；本节仅说明「修订口径 → 实现落点」的可追溯映射，本节点不改动 PRD/proposal/领域模型。

## 9. 命令参考

```bash
# 前端契约与门禁（选择集变更后必须先 codegen）
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 前端单测（先红后绿，按需单跑）
pnpm --dir apps/agent-web run test:unit -- src/lib/__tests__/blackboard-key.test.ts
pnpm --dir apps/agent-web run test:unit -- src/lib/__tests__/format.test.ts
pnpm --dir apps/agent-web run test:unit -- src/lib/__tests__/workflow-instance-filter.test.ts
pnpm --dir apps/agent-web run test:unit -- src/components/workflow/__tests__/BlackboardPanel.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/pages/__tests__/WorkflowInstancePage.test.tsx
pnpm --dir apps/agent-web run test:unit -- src/pages/__tests__/WorkflowsIndexPage.test.tsx

# 前端真实浏览器层（Chromium）
pnpm --dir apps/agent-web run test:browser

# 后端单测 / 构建
pnpm --dir servers/agent-api test -- --run src/graphql/resolvers/workflow.test.ts
pnpm --dir servers/agent-api test -- --run src/graphql/resolvers/home.test.ts
pnpm --dir servers/agent-api run build

# API 集成（仅 Aspire 编排；串行执行，禁止与 E2E 并行）
aspire start && aspire wait agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 地址（不带 /graphql）> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
INTERNAL_API_TOKEN=<token> \
pnpm --dir tests/api test -- run src/agent-api/workflow-blackboard.test.ts

# E2E（isolated，1 条）
pnpm --dir tests/e2e test -- --project=isolated src/workflow-instance-ux.spec.ts
```

## 10. 验收 checklist

**Phase 0（契约与共用能力）**

- [ ] `contracts/*.graphql` 零 diff；`HOME_WORKFLOW_INSTANCE_FIELDS` 含 `nodes { id type status }`；`WorkflowInstanceSummaryData.nodes` 为可选。
- [ ] `graphql:codegen` 生成物已提交，`graphql:check` 与 `build` 零错误。
- [ ] T-WFUX1~3 先红后绿：键解析、时间格式化、四档互斥分桶。

**Phase 1（agent-api 投影）**

- [ ] `.lean()` 普通对象路径能正确读取 `blackboardUpdatedAt`；缺失键返回实例 `updatedAt`/`createdAt`，两次查询值相同。
- [ ] 黑板/垃圾桶 key、value、顺序与既有断言逐字不变；`workflow.test.ts`/`home.test.ts` 全绿。
- [ ] 无 GraphQL schema 变更、无迁移、无新 env。

**Phase 2（黑板阅读）**

- [ ] 黑板与垃圾桶条目首次进入全部折叠，标题可读、来源节点正确、更新时间格式化且轮询不抖动。
- [ ] 单条复制成功/失败有反馈；分区全部展开/全部折叠生效；无法解析键回退原文。
- [ ] 资源抽屉有内容时关联 PR/追加提示词默认展开；时间字段格式化且 tooltip 完整。

**Phase 3（实例页与弹窗）**

- [ ] 列表视图无右栏、正文居中全宽；顶栏资源计数与抽屉内容一致（垃圾桶不计入计数）。
- [ ] 画布抽屉可编辑未开始节点、查看提示词与 Agent 配置；已开始/已完成无编辑入口；实例不可用时禁用并说明原因。
- [ ] 顶栏待审批可点击定位；非人类 READY 不显示「待审批」；无信号不渲染；失败横幅可重启节点。
- [ ] 查询失败显示错误 + 重试（非「不存在」）；切换实例无残留；节点重启后再次失败仍提醒。
- [ ] 删除/归档/移动端返回跳 `/workflows`；四类弹窗固定头尾、主体滚动、错误定位、未保存关闭确认、加载期不闪现误导提示。

**Phase 4（索引页）**

- [ ] 无在线控制器时实例化禁用并引导；有在线控制器时使用在线控制器，绝不回退离线。
- [ ] 查询失败显示错误 + 重试；卡片有不可用徽标与相对时间；四档筛选互斥且空态可清除。
- [ ] 375px 窄屏与桌面端均无横向溢出。

**Phase 5（QA 与收口）**

- [ ] API-WFUX1~8 全部通过（含稳定兜底、trash 分键、lean 双路径、home 选择集、鉴权/越权、整表缺失）。
- [ ] T-WFUXB1~3 通过；E2E-WFUX1 通过且未扩 `@smoke`。
- [ ] 领域模型三条口径核对完成（有偏差则同分支回写，无偏差在 PR 描述标注「已核对，无回写」）。
- [ ] PR #775 已追加实现计划与 API spec，并在 PR 中回复本节点处理结果。

## 11. 相关文档

- 关联提案：[`docs/engineering/proposals/20261211-feat-workflow-instance-ux-polish.md`](../proposals/20261211-feat-workflow-instance-ux-polish.md)
- 关联 PRD：[`docs/product/draft/20261211-workflow-instance-ux-polish.md`](../../product/draft/20261211-workflow-instance-ux-polish.md)
- API 集成测试 spec：[`20261211-feat-workflow-instance-ux-polish-api-spec.md`](20261211-feat-workflow-instance-ux-polish-api-spec.md)
- 契约：[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)、[`contracts/home.graphql`](../../../contracts/home.graphql)
- 领域模型：[`docs/knowledges/domain/60-工作流/00-上下文概览.md`](../../knowledges/domain/60-工作流/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/60-工作流/01-聚合与实体.md)
- 规范：[`docs/engineering/common-rules.md`](../common-rules.md)、[`backend-rules.md`](../backend-rules.md)、[`frontend-rules.md`](../frontend-rules.md)、[`frontend-testing-architecture.md`](../frontend-testing-architecture.md)、[`ui-ux-standards.md`](../ui-ux-standards.md)
- Issue：[Deliay/z-agent-gear#771](https://github.com/Deliay/z-agent-gear/issues/771)
- 主 PR：[Deliay/z-agent-gear#775](https://github.com/Deliay/z-agent-gear/pull/775)
