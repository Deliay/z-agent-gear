---
description: 工作流界面信息降噪技术提案（Issue #921）：工作流详情页进程资源域收纳至「实例资源」抽屉并紧凑化展示、移除画布顶部实例资源栏与实例列表「资源未释放」角标，顶栏资源入口改为打开抽屉，无后端契约变更
type: Permanent
---

# 工作流界面信息降噪：进程资源域收纳至「实例资源」、移除图形视图顶部资源栏及列表「资源未释放」角标 - 技术提案

**功能名称**: 工作流界面信息降噪
**关联 PRD**: [[../../product/draft/20261226-workflow-ui-noise-reduction.md]]
**关联 Issue**: [Deliay/z-agent-gear#921](https://github.com/Deliay/z-agent-gear/issues/921)
**技术提案版本**: v1.0
**创建日期**: 2026-12-26
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261226-workflow-ui-noise-reduction`
**领域模型影响**: 无业务语义变更（不新增/修改领域概念、聚合、状态机、权限或集合字段）；同步修正 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md` 与 `docs/knowledges/domain/E0-资源进程域/00-上下文概览.md` 中关于未释放角标列表展示与资源入口位置的界面呈现口径；领域模型索引与上下文地图无变化

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约结论是下游确认无需更新 `contracts/` 与契约测试的唯一输入口径。

## 1. 概述

### 1.1 背景

`agent-web` 工作流实例详情页当前在顶栏与警示横幅之下、画布/节点树之上常驻渲染资源进程域区块：根流程展示完整的 `ResourceScopePanel`（状态、三列资源摘要、降级/失败原因、子流程列表、端口映射列表、旧控制器残留记录与释放操作），子流程展示 `InheritedScopeBadge`。该区域在每个视图（画布/列表）都固定占位，压缩了主画布与节点树的展示空间；面板中的执行模式、资源明细与已清理历史等偏底层信息在日常操作中少被查看。

同时：

- 图形视图顶部 chrome 直接渲染 `viewModel.instanceResources`（未归属黑板条目、关联 PR、追加提示词），与顶栏「实例资源」抽屉（`WorkflowInspectorDrawer`，已承载黑板/垃圾桶/关联 PR/追加提示词）重复；
- 侧边栏工作流卡片与工作流列表页卡片渲染 `resourceUnreleased` 角标，干扰名称/状态/不可用状态/更新时间的扫视；
- 顶栏「资源未释放」入口点击后经 DOM 锚点 `workflow-resource-scope-anchor` 滚动到顶部面板，一旦移除顶部区域将成为悬空跳转。

既有数据基础已经完整：详情查询已选择 `WorkflowInstance.resourceScope` / `resourceScopeRelation` / `isolationMode` / `resourceUnreleased`；列表与首页摘要已派生 `resourceUnreleased`（不装配完整 `resourceScope`）；释放/重试 mutation 位于 `contracts/resource-scope.graphql`，返回最新 `ResourceScope`；归档确认弹窗通过 `instance.resourceUnreleased` 触发提醒。因此本次仅需前端呈现层与交互编排调整，无需后端或契约变更。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 详情页顶部去常驻资源区 | 详情页不渲染顶部 `ResourceScopePanel` / `InheritedScopeBadge`，移除页内锚点与滚动跳转；画布/节点树紧接警示区展示 |
| G2 | 资源进程域收纳并紧凑化 | `WorkflowInspectorDrawer` 顶部新增「资源进程域」区块；复用既有 `ResourceScopePanel` 并新增 `full` / `drawer` 两种呈现变体：抽屉变体保留状态、未释放提醒、异常原因、摘要与操作按钮，低关注度信息收进默认收起的资源明细；继承关系在抽屉内以紧凑继承提示与根流程链接展示 |
| G3 | 顶栏入口语义收敛 | 顶栏「资源未释放」入口仅在 `resourceUnreleased=true` 时展示；点击改为打开「实例资源」抽屉（资源进程域区块置顶可见），不执行锚点滚动；提示文案改用实例资源语义 |
| G4 | 画布顶部去重 | `WorkflowGraphView` 顶部 chrome 不再渲染实例资源行，只保留「适配视图」「定位执行中节点」；节点卡片自身资源标识与画布定位/适配行为不变 |
| G5 | 列表角标移除且能力保留 | 侧边栏 `WorkflowInstanceCard` 与 `WorkflowsIndexPage` 不再渲染「资源未释放」角标；`resourceUnreleased` 数据口径、详情抽屉释放/重试与归档二次确认提醒保留 |
| G6 | 零后端变更、低回归 | 无 GraphQL/OpenAPI/事件/错误码/权限/数据库/缓存变更；工作组详情页继续使用 `ResourceScopePanel` 默认 `full` 变体不回归；不新增请求或轮询 |

### 1.3 范围

**在范围**

- `apps/agent-web` 呈现与交互层：
  - 工作流实例详情页：移除顶部资源进程域/继承区块与页内锚点；调整顶栏资源入口 wiring；继续持有实例查询、快速/常规轮询、详情刷新与首页/列表缓存刷新职责。
  - 「实例资源」抽屉：接入资源进程域区块（位于抽屉内容顶部），透传实例与刷新回调；更新抽屉说明。
  - 资源进程域展示组件：增加面向抽屉的 `drawer` 紧凑呈现变体，保留既有 `full` 变体供工作组详情页使用。
  - 工作流图形视图：移除实例资源行渲染，保留画布工具条与节点级资源展示。
  - 侧边栏工作流卡片与工作流列表页：移除「资源未释放」角标展示。
  - 顶栏：调整「资源未释放」入口的点击语义与提示文案。
- 既有测试与 E2E 断言同步更新（具体测试矩阵由下游实现方案展开）。
- `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/E0-资源进程域/00-上下文概览.md` 的界面呈现口径澄清。

**不在范围**

- GraphQL schema、OpenAPI、内部接口、Redis/Socket.IO/SSE 事件、错误码、鉴权与多租户边界变更。
- 后端服务、数据库集合/字段/索引、缓存、控制器与 `contracts/` 变更。
- 资源进程域状态机、释放顺序、重试/接续换绑语义、归档不自动释放规则、`resourceUnreleased` 派生公式与权限校验逻辑。
- 工作组详情页与工作组列表的资源进程域布局调整（仅保持默认 `full` 变体兼容）。
- 新增资源释放确认弹窗、通知或新的资源管理面板。
- 顶栏「实例资源」计数徽标口径调整（保持既有黑板条目 + 关联 PR + 追加提示词计数，不改变既有行为）。
- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web（React 19 + TypeScript + Vite + Apollo Client v4）"]
        PAGE["WorkflowInstancePage<br/>详情查询 5s / 释放态 2s 轮询<br/>浮层状态、顶栏 wiring"]
        TOP["WorkflowTopBar<br/>实例资源入口 / 资源未释放入口"]
        DRAWER["WorkflowInspectorDrawer<br/>实例资源抽屉（内容顶部资源进程域）"]
        SCOPE["资源进程域呈现<br/>ResourceScopePanel（full / drawer 变体）<br/>InheritedScopeBadge（紧凑继承提示）"]
        BLACK["BlackboardPanel / WorkflowContextPanel<br/>黑板、垃圾桶、PR、追加提示词"]
        GRAPH["WorkflowGraphView<br/>顶部仅画布操作按钮<br/>节点卡片保留节点级资源"]
        CARD["WorkflowInstanceCard<br/>侧边栏卡片（不再渲染角标）"]
        INDEX["WorkflowsIndexPage<br/>列表页卡片（不再渲染角标）"]
        ARCHIVE["归档二次确认弹窗<br/>未释放提醒 + 快捷释放"]
    end

    subgraph API["agent-api（既有，不改动）"]
        GQL["GraphQL Resolver<br/>既有 contracts/workflow.graphql<br/>contracts/resource-scope.graphql<br/>contracts/home.graphql"]
        RSC["ResourceScopeService<br/>既有释放/重试/状态装配"]
    end

    DB[("MongoDB<br/>workflowinstances · resourcescopes<br/>（只读，无 schema/index 变更）")]
    CACHE[("Apollo 规范化缓存<br/>GET_WORKFLOW_INSTANCE / HOME_OVERVIEW / GET_WORKFLOW_INSTANCES")]

    PAGE --> TOP
    PAGE --> DRAWER
    PAGE --> GRAPH
    PAGE --> ARCHIVE
    TOP -->|"打开抽屉（无锚点跳转）"| PAGE
    DRAWER --> SCOPE
    DRAWER --> BLACK
    SCOPE -->|"releaseResourceScope / retryReleaseResourceScope"| GQL
    ARCHIVE -->|"归档/快捷释放"| GQL
    PAGE -->|"workflowInstance 查询"| GQL
    CARD -->|"HOME_OVERVIEW / 列表摘要"| CACHE
    INDEX -->|"GET_WORKFLOW_INSTANCES"| CACHE
    GQL --> RSC
    RSC --> DB
    PAGE --> CACHE
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端框架 | React 19 + TypeScript（strict）+ Vite | 既有技术栈，无新增依赖 |
| 样式 | Tailwind CSS v4 + 语义 Token | 遵循 `ui-ux-standards.md`：字号 ≥ 12px、语义状态色、`tabular-nums`、禁止嵌套卡片 |
| 数据层 | Apollo Client v4 + 既有 GraphQL Codegen 类型 | 复用既有查询/缓存/mutation；不新增 GraphQL 文档或字段 |
| 路由 | React Router v7 | 实例详情路由不变；不新增路由或查询参数 |
| 组件基座 | 既有 Sheet / Collapsible/`details` 交互模式、Button、Toast | 抽屉与可展开明细沿用既有组件与可访问性模式 |
| 后端 | Node.js + Express + GraphQL Yoga + Mongoose | 不改动 |
| 数据 | MongoDB + Redis + 既有 Apollo 缓存 | 不改动 |
| 测试 | Vitest `unit`（jsdom）+ `browser`（Vitest Browser Mode）+ 既有全栈 E2E | 更新受影响断言；分层职责见 §8，测试矩阵由下游展开 |

### 2.3 模块划分

```mermaid
flowchart LR
    PAGE[详情页编排模块] --> TOP[顶栏入口模块]
    PAGE --> DRAWER[实例资源抽屉模块]
    PAGE --> GRAPH[画布视图模块]
    PAGE --> ARCHIVE[归档确认模块]
    DRAWER --> SCOPE[资源进程域呈现模块]
    DRAWER --> BLACK[黑板/上下文模块]
    SCOPE --> SCOPEAPI[既有释放/重试 mutation 与派生布尔]
    GRAPH --> NODERES[节点级资源归属渲染]
    LISTS[实例列表展示模块] --> CARDS[卡片/列表项]
    LISTS -.->|"不再消费角标展示"| BOOL[resourceUnreleased 派生字段]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 详情页编排模块（`WorkflowInstancePage`） | 持有 `inspectorOpen` 等浮层状态；挂载详情查询与 `PROVISIONING`/`RELEASING` 快速轮询；向抽屉透传实例与资源刷新回调；顶栏入口 wiring；归档确认与快捷释放 | 状态不因 5s/2s 轮询重置；回调保持既有 `HOME_OVERVIEW` + `GET_WORKFLOW_INSTANCES` 刷新口径与详情 `refetch`；不再使用 DOM 锚点 |
| 顶栏入口模块（`WorkflowTopBar`） | 展示「资源未释放」警示入口（仅 `resourceUnreleased=true`）；点击触发打开实例资源抽屉；实例资源按钮保持打开抽屉 | 回调语义从“滚动到页内资源区”改为“打开抽屉”；更新提示/可访问性文案；无悬空锚点 |
| 实例资源抽屉模块（`WorkflowInspectorDrawer`） | 统一承载资源进程域、黑板、垃圾桶、关联 PR、追加提示词；顶部渲染资源进程域区块；接收刷新回调 | 抽屉说明更新；打开期间不关闭、不卸载已展开状态（受 Sheet 既有行为约束）；桌面端宽度沿用既有 `sm:max-w-lg` |
| 资源进程域呈现模块（`ResourceScopePanel`、`InheritedScopeBadge`） | 展示状态、提醒、异常原因、资源摘要、明细与操作；按服务端 `canRelease` / `canRetryRelease` 显示按钮；继承场景只展示根流程链接 | 新增 `variant: 'full' \| 'drawer'`（缺省 `full`），`drawer` 变体压缩摘要并将低关注度信息收敛至默认收起的「资源明细」；保留 `currentScope`/`resultOverride` 收敛语义；`full` 变体行为不变 |
| 画布视图模块（`WorkflowGraphView`） | 顶部 chrome 仅保留画布操作按钮；保留节点级资源展示 | 移除 `instanceResources` 行与 `ResourceChips` 顶部使用；不改两阶段布局、`fitView`、自动定位执行中节点与节点级 `ResourceChip` |
| 实例列表展示模块（`WorkflowInstanceCard` / `WorkflowsIndexPage`） | 展示工作流实例摘要与筛选/分页；移除「资源未释放」角标 | 只移除角标渲染与展示 helper 调用；保留不可用徽标、接续入口、状态徽标、时间与筛选；不新增请求 |
| 归档确认模块（`ReleaseResourceScopeDialog`） | 归档未释放资源的二次确认与快捷释放 | 保持既有行为：提醒文案、快捷释放不归档、仍要归档可继续、取消关闭 |

## 3. API 契约设计

### 3.1 GraphQL 契约（无增量）

**结论：不新增、不修改、不删除任何 GraphQL schema 字段/类型/输入/枚举。** 下游无需修改 `contracts/`，仅需确认既有操作文档选择集保持兼容。

| 契约文件 | 既有类型 / 操作 | 本次消费与保持语义 |
|---|---|---|
| `contracts/workflow.graphql` | `WorkflowInstance.resourceScope: ResourceScope`、`resourceScopeRelation: ResourceScopeRelation`、`isolationMode: ResourceScopeIsolationMode`、`resourceUnreleased: Boolean!` | 详情查询继续选择四字段；列表/首页摘要继续保留 `resourceUnreleased` 派生字段（列表卡片不再展示角标，但字段本身不下线、不改变派生公式） |
| `contracts/resource-scope.graphql` | `ResourceScope` 只读字段（`status`、`degradeReason`、`releaseError`、`activeSessionCount`、`children`、`gateways`、`staleBindings`、`canRelease`、`canRetryRelease`、`resourceUnreleased` 等）、`releaseResourceScope(rootKind: ResourceScopeRootKind!, rootId: ID!)`、`retryReleaseResourceScope(rootKind: ResourceScopeRootKind!, rootId: ID!)` | 复用既有 mutation 与返回结构；操作入口仅从页面顶部迁移到实例资源抽屉，调用语义与变量不变 |
| `contracts/home.graphql` | `HomeOverview.workflowInstances` 中既有 `resourceUnreleased`、`GET_WORKFLOW_INSTANCES` 中既有 `resourceUnreleased` | 保留选择集与数据刷新；列表不新增选择字段、不新增查询；角标移除不影响归档/顶栏的其他消费方 |

**字段口径（非变更）**：

- `resourceScope` 仅在详情读模型装配；列表/首页只装配派生布尔 `resourceUnreleased`，不得在列表侧推断或补充请求完整 `resourceScope`。
- `canRelease` / `canRetryRelease` 与 `resourceScopeRelation` 是按钮展示的服务端单一来源；前端不得自行拼装状态公式或对 `INHERITED` 实例展示释放按钮。
- `resourceUnreleased` 的派生公式与后端状态机不变；列表不展示角标只是呈现层决策。

### 3.2 OpenAPI / HTTP 接口（无变更）

本次不涉及网关代理、REST/OpenAPI 端点或 HTTP 路由变更，也无新增 Webhook/回调。

### 3.3 事件与错误码（无变更）

- 不新增或修改 Redis Pub/Sub 频道、Socket.IO 事件、SSE 事件、通知事件类型或 Webhook 载荷。
- 不新增或修改错误码/错误文案。释放/重试失败继续以两种既有方式表达并展示：
  - mutation 返回最新 `ResourceScope`（`status=RELEASE_FAILED` + `releaseError`），抽屉内联展示原因与重试入口；
  - 鉴权/只读工作区/非法状态等 mutation 顶层错误沿用既有服务端文案，经既有 toast/内联错误提示展示，不做客户端自定义错误码映射。
- 归档/取消归档、详情/首页/列表刷新沿用既有 Apollo 查询与 mutation 副作用，不引入新的事件驱动刷新机制。

### 3.4 鉴权与多租户边界

- 不新增查询或写入口，全部复用既有鉴权中间件与资源归属/工作区过滤；本次不改变任何权限边界。
- 资源进程域释放/重试仍由服务端校验：仅根所有者（`rootKind=WORKFLOW` 且 `OWNED`）可操作，子流程返回既有 `RESOURCE_SCOPE_NOT_ROOT` 语义；只读工作区由既有 `FORBIDDEN`（`global workspace is read-only`）拒绝；前端只根据服务端 `canRelease`/`canRetryRelease`/`resourceScopeRelation` 渲染入口，不把 UI 收敛当作权限控制。
- 抽屉与详情页只消费当前详情查询返回的实例数据；切换实例路由时由详情页既有重置逻辑关闭抽屉并清空临时状态，不跨实例复用旧作用域数据。
- 列表移除角标不改变 `homeOverview.workflowInstances` / `workflowInstances` 的可见性、租户/工作区隔离或游标分页口径。
- 不展示 `ResourceScope.runtime` 宿主路径等内部字段；既有契约本就不返回这些字段，本次不扩大返回面。

## 4. 数据模型

### 4.1 数据库（无 schema/迁移变更）

**无集合、字段、索引或迁移变更**。本次仅读取既有字段（设计级列举）：

| 集合 / 来源 | 字段 | 类型 / 口径 | 本次用途 |
|---|---|---|---|
| `workflowinstances` | `resourceScopeId` / `resourceScopeRelation` / `isolationMode` | 既有持久化字段 | 读取装配 `resourceScope` 与关系判定（`OWNED` / `INHERITED` / null） |
| `workflowinstances` | 派生 `resourceScope` / `resourceUnreleased` | 既有读模型，不落库 | 详情抽屉展示资源进程域；详情/归档判断未释放；列表不再展示角标但字段保留 |
| `resourcescopes` | `status` / `degradeReason` / `releaseError` / `staleBindings` / `staleBindings.controllerId` / `activeSessionCount`（派生）/ `children`（派生）/ `gateways`（派生） | 既有 `ResourceScope` 聚合与派生读模型 | 抽屉内状态、异常提示、摘要、可展开明细与操作按钮判定；不新增派生或落库字段 |

- 无数据回填、无索引迁移、无 `autoIndex` 变更。
- 资源释放/重试后的收敛仍由既有 `ResourceScopeService` 与读侧派生完成；前端不写任何持久化字段。

### 4.2 缓存与客户端状态

| 缓存层 | 键 / 策略 | 说明 |
|---|---|---|
| Apollo 规范化缓存 | `WorkflowInstance:<id>`、`HOME_OVERVIEW`、`GET_WORKFLOW_INSTANCES` | 复用既有缓存与失效策略；释放/重试 mutation 的 `refetchQueries` 仍为 `HOME_OVERVIEW` + `GET_WORKFLOW_INSTANCES`；详情页回调仍 refetch 详情并刷新首页；不新增缓存键或轮询 |
| Redis | 无变更 | 不新增频道、键或 TTL；资源进程域状态事件仍沿用既有 `scope:status` / Apollo 轮询 |
| 详情页 UI 状态 | `inspectorOpen`、`scopePollFast`、`archiveConfirmOpen` 等页面状态 | `inspectorOpen` 由顶栏实例资源/资源未释放入口共用；既有路由实例切换重置逻辑保留；抽屉内展开/收起为组件本地状态，轮询不重置 |
| 资源进程域局部状态 | `ResourceScopePanel` 既有 `currentScope` + `resultOverride` | mutation 返回最新 `ResourceScope` 优先于未 refetch 的父级派生布尔，避免状态回退；`drawer` 变体沿用同一收敛语义 |
| 浏览器持久化 | 无新增 localStorage/sessionStorage | 抽屉开关与明细展开不持久化；`workflow-view-mode` 等既有存储不变 |

## 5. 核心交互与状态设计（技术设计，不含实现步骤）

### 5.1 资源进程域呈现变体

`ResourceScopePanel` 引入呈现变体 `variant: 'full' | 'drawer'`（缺省 `full`），共享状态、mutation、错误处理与按钮展示逻辑，仅在信息层级与布局上分叉：

| 信息项 | `full`（工作组页面既有） | `drawer`（工作流实例资源抽屉） |
|---|---|---|
| 标题 + 状态徽标 + 未释放提醒 | 展示 | 展示（紧凑标题行） |
| 执行模式标签（子工作隔离/普通共享） | 标题行内联 | 移入默认收起的「资源明细」 |
| 活跃会话 / 关联子流程 / 端口映射摘要 | 三列大卡片 | 一行紧凑摘要（标签 + `tabular-nums` 数字），不占三列大卡片高度 |
| 降级原因 / 释放失败原因 / 操作错误 | 始终可见 | 始终可见（不随明细收起） |
| 旧控制器残留失败项 | 始终可见提示与重试入口 | 始终可见提示与重试入口（来源控制器与失败原因不折叠） |
| 关联子流程明细列表 | 始终可见 | 收进默认收起的「资源明细」，保留链接跳转 |
| 端口映射明细（名称/端口/状态/端点） | 始终可见 | 收进默认收起的「资源明细」，保留完整信息与可换行地址 |
| 已清理旧控制器历史记录 | 可折叠 `<details>` | 收进默认收起的「资源明细」或保持独立折叠（不默认展开） |
| 立即释放 / 重试释放 / 重试清理旧控制器残留按钮 | 展示（依服务端布尔） | 展示在区块底部（不折叠，确保异常时立即可操作） |

- `drawer` 变体内部使用单一可展开区域承载低关注度信息，内部各组以分割线/浅底色分块，避免多层卡片嵌套；可展开区域支持键盘操作与 `aria-expanded`。
- 资源明细默认收起，但摘要计数始终可见；若用户已展开明细，轮询更新与 mutation 收敛不得重置展开态。
- `InheritedScopeBadge` 作为抽屉内紧凑区块复用（位于资源进程域位置），展示根流程最新名称与链接；不显示释放/销毁按钮；若根流程为工作组则链接到工作组详情页。
- 无 `resourceScope`（普通共享/旧数据）时抽屉不渲染该区块，也不渲染降级空态；`shared` 模式与 `INHERITED` 的判定复用既有 `resourceScopeRelation` / `resourceScope` 数据。

### 5.2 抽屉数据流与刷新收敛

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as WorkflowInstancePage
    participant T as WorkflowTopBar
    participant D as WorkflowInspectorDrawer
    participant S as ResourceScopePanel(drawer)
    participant G as GraphQL
    participant C as Apollo Cache

    U->>T: 点击「资源未释放」或「实例资源」
    T->>P: onOpenResourceScope / onOpenInspector
    P->>D: setInspectorOpen(true) + instance
    D->>S: 渲染资源进程域区块（顶部）
    U->>S: 点击「立即释放资源」/「重试释放」/「重试旧控制器残留」
    S->>G: releaseResourceScope / retryReleaseResourceScope(rootKind=WORKFLOW, rootId=instance.id)
    G-->>S: 返回最新 ResourceScope
    S->>S: currentScope=最新 + resultOverride=true
    S->>C: refetchQueries HOME_OVERVIEW + GET_WORKFLOW_INSTANCES
    S->>P: onScopeUpdated(scope)
    P->>C: refetch workflowInstance(id) + HOME_OVERVIEW
    P-->>D: 新 instance（派生 resourceUnreleased/resourceScope 更新）
    D-->>U: 抽屉保持打开，状态/提醒/按钮/摘要收敛
```

- 抽屉只负责承载资源进程域展示与触发既有 mutation；详情查询、轮询节奏与缓存刷新编排仍归详情页所有，避免抽屉成为第二个数据源。
- 详情页将既有 `refreshResourceScopeRelated`（详情 `refetch` + 首页 `refetchHomeOverview`）通过回调传给抽屉；`ResourceScopePanel` 的 `refetchQueries` 保持 `[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]`。
- 归档确认内快捷释放仍走详情页既有 `RELEASE_RESOURCE_SCOPE` 与 `refreshResourceScopeRelated`，不受资源区块迁移影响。
- `PROVISIONING` / `RELEASING` 时详情查询继续 2000ms 快速轮询，其余 5000ms；`notifyOnNetworkStatusChange: false` 与 `loading && !data` 原则不变，避免抽屉内容因轮询卸载。

### 5.3 顶栏入口与锚点清理

- `WorkflowTopBar` 的「资源未释放」入口条件保持 `resourceUnreleased === true`；点击回调 `onOpenResourceScope` 在详情页由「DOM 锚点滚动」改为 `setInspectorOpen(true)`（或与实例资源按钮共用同一打开动作）。
- 移除详情页顶部的 `id="workflow-resource-scope-anchor"` 容器、`scroll-mt-2` 等锚点定位样式与 `document.getElementById(...).scrollIntoView(...)` 逻辑；移除顶部 `ResourceScopePanel` / `InheritedScopeBadge` 条件渲染块。
- 顶栏入口提示文案由「查看资源进程域」调整为「查看实例资源」语义（与实例资源抽屉名称一致），保留「资源未释放」文字与可访问性标签；不新增额外提示条。
- 实例资源按钮与顶栏资源未释放入口共享同一个抽屉打开状态；重复点击/抽屉已打开时保持幂等。

### 5.4 图形视图顶部去重

- `WorkflowGraphView` 顶部 chrome 仅渲染操作按钮区（`适配视图`、`定位执行中节点`），删除 `viewModel.instanceResources.length > 0` 的实例资源行与 `ResourceChips` 顶部使用；`ResourceChips` 保留供 `WorkflowNodeCard` 展示节点级资源。
- `graph-layout` 的节点/边两阶段布局、阶段带、`fitView`（`padding:0.2`, `maxZoom:1`）、自动定位执行中节点与 `pickFocusWindow` 逻辑不变；实例级资源归属模型保留（供节点归属/后续扩展），但不再作为画布顶部 chrome 渲染。
- 画布容器顶部 chrome 仍在正常文档流中占位，不覆盖首节点；移除一行后画布可用高度增加，不改变节点点击/详情抽屉/会话打开链路。

### 5.5 列表角标移除

- `WorkflowInstanceCard` 与 `WorkflowsIndexPage` 移除 `shouldShowUnreleasedBadge` 的使用与「资源未释放」角标 DOM；其余布局、`data-testid`、状态徽标、不可用徽标、接续按钮、筛选与分页逻辑保持不变。
- `lib/resource-scope.ts` 的 `shouldShowUnreleasedBadge` 与详情/归档/资源进程域相关 helper 保留，不删除公共口径；列表不再引用它。
- 列表查询与首页聚合查询的选择集不改（`resourceUnreleased` 仍可被详情/归档/其他消费方使用）；不新增/减少请求次数。

### 5.6 归档与已归档实例

- 详情页 `handleArchiveRequest` 继续按 `resourceUnreleased` 触发 `ReleaseResourceScopeDialog`；弹窗内容、快捷释放不自动归档、仍要归档/取消行为完全沿用。
- 已归档实例的详情页仍可打开「实例资源」抽屉并展示资源进程域区块与释放/重试按钮；归档状态不改变资源进程域区块的可用性。
- 列表不再显示「资源未释放」角标后，归档实例的未释放信息通过详情页抽屉、归档二次确认与顶栏入口（详情页）承接，不引入其他列表提示。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 备选 A | 备选 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 资源进程域收纳位置 | 新建独立资源抽屉 | 复用顶栏既有「实例资源」抽屉 | 复用「实例资源」抽屉 | PRD 要求统一入口；避免再造重复资源管理入口与额外浮层状态 |
| D2 | 既有资源面板兼容策略 | 直接改写全局 `ResourceScopePanel` | 新增 `full` / `drawer` 呈现变体 | 新增 `drawer` 变体，默认 `full` | 工作组详情页继续使用完整面板，零回归；仅工作流抽屉走紧凑层级 |
| D3 | 顶栏「资源未释放」入口 | 直接删除入口 | 保留异常警示入口并改为打开抽屉 | 保留并改为打开抽屉 | 详情页仍需要异常提醒与快捷入口；避免移除顶部面板后留下悬空锚点与多余锚点提示 |
| D4 | 列表 `resourceUnreleased` 处理 | 删除前端与后端派生字段/选择集 | 仅移除界面角标，保留字段与数据链路 | 仅移除界面角标 | 详情页、归档确认、潜在其他消费方仍依赖派生布尔；后端契约不变，最小变更 |
| D5 | 画布实例资源归属模型 | 整块删除归属计算与资源模型 | 仅移除顶部实例资源行渲染，保留归属模型与节点级展示 | 仅移除顶部行渲染 | 节点卡片资源标识仍依赖归属模型；避免扩大重构范围与画布布局风险 |
| D6 | 抽屉数据获取 | 抽屉内单独发起资源查询/轮询 | 复用详情页已加载实例与既有 mutation/缓存刷新 | 复用详情数据与页面刷新回调 | 不增加请求/轮询；保持详情页唯一编排层；与既有资源面板 mutation 收敛一致 |
| D7 | 紧凑化实现 | 用 CSS 隐藏字段不可访问 | 默认收起资源明细、关键告警与操作始终可见 | 默认收起明细、关键告警/操作常显 | 满足“精简/弱化低关注度字段”同时保留查看与释放能力；避免信息丢失 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有详情查询已装配 `resourceScope` 与派生 `resourceUnreleased` | 无需后端改动；抽屉顶部区块可直接消费 |
| 依赖 | 既有 `releaseResourceScope` / `retryReleaseResourceScope` mutation 与服务端 `canRelease` / `canRetryRelease` | 操作能力与按钮口径不变；不新增 mutation 或错误码 |
| 依赖 | 既有 `ReleaseResourceScopeDialog` 与归档流程 | 保留归档未释放提醒与快捷释放；不改归档后跳转与数据流 |
| 依赖 | 既有 `HOME_OVERVIEW` / `GET_WORKFLOW_INSTANCES` 缓存刷新约定 | 释放/重试成功后列表与首页同步收敛；不新增缓存键 |
| 约束 | 仅调整 `apps/agent-web` 工作流相关界面 | 工作组详情页、工作流模板/配置、会话、云资源界面不改动 |
| 约束 | 遵循 `docs/engineering/ui-ux-standards.md` 与 `frontend-rules.md` | 禁止 `<12px` 字号、硬编码色值、嵌套卡片；窄屏无横向溢出；交互文案全中文；使用语义 token |
| 约束 | 遵循 `frontend-rules.md` 的 Apollo v4 轮询守则 | `loading && !data`；轮询期间不卸载抽屉/页面；保持 `notifyOnNetworkStatusChange: false` |
| 约束 | 不改变领域模型业务语义 | 无集合/字段/状态机/权限变更；仅同步领域文档中的界面呈现口径表述 |
| 约束 | 无新增第三方依赖 | 复用既有 React、Apollo、Tailwind 与 UI 基座组件 |

### 6.3 非功能需求

| 类别 | 要求 | 设计保障 |
|---|---|---|
| 性能 | 不增加首屏/轮询请求；抽屉打开无额外等待；画布与详情页首屏渲染负担不增 | 复用详情查询与 Apollo 缓存；移除顶部资源面板与画布资源行 DOM；不新增查询/mutation/轮询；抽屉内容按需随 Sheet 渲染 |
| 性能（交互） | 5s/2s 轮询期间不卸载页面、不重置抽屉展开状态、不打断画布交互 | 保留 `loading && !data` 与 `notifyOnNetworkStatusChange:false`；抽屉/明细展开状态置于组件本地且不依赖会重建的父级对象引用 |
| 安全 | 不扩大数据暴露面；释放操作仍受服务端权限/租户/工作区只读校验 | 不新增 schema/字段/接口；按钮按服务端布尔和 `OWNED` 关系渲染；子流程不渲染释放入口；前端不自行推断/绕过权限 |
| 可访问性 | 抽屉与资源明细支持键盘操作、焦点可见、可读名称/状态；窄屏无横向溢出 | Sheet 既有焦点管理；明细展开控件带 `aria-expanded`；Flex/Grid 子项 `min-w-0` + 换行/断词；遵守最小字号 12px 与对比度规范 |
| 兼容性 | 桌面/移动端、画布/列表视图、归档/未归档实例均可用；工作组页面不回归 | `drawer` 变体仅用于工作流实例抽屉；`full` 变体默认兼容工作组；移动端保持既有列表降级与全宽抽屉 |
| 可观测性 | 资源释放/重试状态与失败原因仍可见；前端异常有明确反馈 | 复用既有抽屉内 `releaseError` / `degradeReason` / `staleBindings` 提示、action 错误内联提示与 toast；不新增敏感日志或记录资源凭据/宿主路径；现有后端日志与状态机可观测性不变 |

## 7. 项目结构（设计级）

```text
apps/agent-web/src/
├── pages/                         # 工作流实例详情页、工作流列表页：编排与入口 wiring
├── components/workflow/           # 顶栏、实例资源抽屉、图形视图、实例卡片、黑板与上下文面板
├── components/resource-scope/     # 资源进程域呈现（full / drawer 变体）与继承提示、归档确认弹窗
└── lib/                           # 资源进程域展示口径 helper（保留并仅供消费方按需使用）
```

> 仅标识所属模块层级，不展开文件级改动清单；具体文件改动由下游「实现方案」节点负责。

## 8. 验证策略（分层职责，不含测试矩阵）

- **L1 静态契约防线**：本次无 `contracts/*.graphql` 变更，既有 `graphql:check` / `tsc -b` 保持通过；不新增生成类型。
- **L2 前端单测与真实浏览器测试**：更新受影响的组件/页面断言（顶部资源区与锚点移除、抽屉内资源进程域与紧凑变体、继承提示、顶栏入口行为、画布顶部无资源行、列表无角标、归档提醒保留、轮询不重置状态、窄屏无横向溢出）。
- **L4 全栈 E2E**：更新涉及工作流详情/实例列表/归档提醒的既有黄金路径断言；导入/释放/归档核心闭环仍通过。具体测试用例与覆盖矩阵由下游「实现方案」节点展开。
- **领域模型校验**：确认只读派生字段与后端行为未变；领域文档仅修正界面呈现口径，无聚合/状态机/权限漂移。

## 9. 验收标准

- [ ] PRD、技术方案与领域模型口径同步完成，方案评审通过
- [ ] 详情页顶部不再渲染进程资源域面板/继承横幅，页内锚点与滚动跳转已移除
- [ ] 「实例资源」抽屉顶部展示资源进程域区块；`drawer` 变体摘要紧凑、明细默认收起可展开；`INHERITED` 仅展示继承提示与根流程链接；无作用域时不展示区块
- [ ] 抽屉内立即释放、重试释放、重试清理旧控制器残留及状态收敛可用；操作后详情/首页/列表缓存同步收敛；抽屉保持打开
- [ ] 顶栏「资源未释放」入口仅异常时出现，点击打开抽屉且无悬空锚点/多余锚点提示；归档二次确认提醒与快捷释放保留
- [ ] 画布顶部不再展示实例资源行，仅保留画布操作按钮；节点级资源展示、适配视图与定位执行中节点不回归
- [ ] 侧边栏卡片与列表页不再展示「资源未释放」角标；列表查询/筛选/接续/不可用状态不回归
- [ ] 工作组详情页使用 `full` 变体不回归；GraphQL/OpenAPI/事件/错误码/数据库/缓存无变更；无新增请求或轮询
- [ ] 受影响单元、组件与 E2E 测试同步更新并通过（测试矩阵由下游实现方案展开）

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261226-workflow-ui-noise-reduction.md]]
- Issue：[Deliay/z-agent-gear#921](https://github.com/Deliay/z-agent-gear/issues/921)
- 资源进程域技术提案：[[20261214-feat-workflow-resource-scope.md]]
- 资源进程域产品方案：[[../../product/draft/20261214-workflow-resource-scope.md]]
- 已配置工作流优先执行模式技术提案：[[20261219-feat-workflow-config-edit-and-isolation-preference.md]]
- 契约：`contracts/workflow.graphql`、`contracts/resource-scope.graphql`、`contracts/home.graphql`（均无变更）
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/E0-资源进程域/00-上下文概览.md]]
- 规范：[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]、[[../common-rules.md]]
