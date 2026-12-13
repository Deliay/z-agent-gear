---
description: 工作流图形画布排版与节点卡片视觉重塑技术方案：两阶段自适应布局、卡片三段式信息架构与 PR 去重、审批输入收敛至抽屉、连线语义着色与阶段带、多 Harness 模型名解析（Issue #770）
type: Permanent
---

# 工作流图形画布排版与节点卡片视觉重塑 - 技术提案

**功能名称**: 工作流图形画布（图形视图）排版与节点卡片视觉重塑
**关联 PRD**: [`docs/product/draft/20261211-workflow-graph-canvas-redesign.md`](../../product/draft/20261211-workflow-graph-canvas-redesign.md)（v1.0）
**技术提案版本**: v1.0
**创建日期**: 2026-12-11
**作者**: ZeroAsh Agent（工作流产出）
**feat-branch**: `feature/20261211-workflow-graph-canvas-redesign`
**领域模型影响**: **无影响**（理由见 §1.4 与 PRD「六、领域模型影响」：纯呈现/交互层重塑，节点阶段、状态机、PR 联动与权限口径均不变）
**需求来源**: GitHub Issue [Deliay/z-agent-gear#770](https://github.com/Deliay/z-agent-gear/issues/770)

> **边界声明**：本提案只写技术设计（架构、契约、数据模型、决策、非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责，本文件不展开。

## 1. 概述

### 1.1 背景

工作流实例详情页的图形视图（`WorkflowGraphView` 及其节点卡片、布局、资源条目、审批操作四个协作模块）在能力演进后出现系统性视觉与交互缺陷：

- **布局失真**：节点高度采用「分档估算 + 220px 硬上限」，而真实卡片因内嵌审批表单（`<textarea>`）与资源条目可膨胀到 260–320px，导致估算高度与真实高度长期不匹配，节点与箭头、下游节点压盖；
- **信息重复**：PR 联动数据同时进入「资源集合」与「卡片单独 PR 区」两条渲染路径，同一 PR 与检查项在一张卡片上出现两次；完成态 AI 节点同时出现状态胶囊与「已完成」文本；
- **信息丢失**：280px 卡片内单行顶栏塞入状态点 + 标题 + 返工徽标 + 类型徽标 + 状态胶囊，中文标题被截断；资源行采用单行隐藏溢出，第 2/3 个产物条目与「+N」入口被静默裁切；
- **主题失效**：连线使用通用分割线 token（暗色仅 10% 白色透明度），在暗色画布上几乎不可见；缩略导航遮罩使用不透明 `--color-muted`，整片覆盖缩略内容；
- **交互不可预期**：节点可拖动但被 5s 轮询强制复位（拖动后弹回）；顶部实例资源条绝对定位悬浮覆盖首节点；初始适配视图无放大上限；卡片内部按钮与画布 `onNodeClick` 同时触发导致详情抽屉打开两次；
- **多 Harness 失配**：模型显示名只按「第一个 AI 节点」的 Harness 查询一次，混用多 Harness 时其余节点展示原始 `modelId`。

这些缺陷同源于「卡片结构 → 高度模型 → 布局 → 交互」链路缺少单一事实源，因此需要按「结构先行、测量校正、单源渲染」整体重塑。

### 1.2 目标

1. **排班正确性**：任意数据状态下节点矩形互不相交、节点与连线不相交，且在数据轮询下位置稳定（不抖动、不打断手势）。
2. **信息单一源**：PR/检查项、产物、状态文案、模型名在同一卡片上各只渲染一处，入口不被静默裁切；图形视图、列表视图、详情侧栏共用同一语义来源。
3. **交互可预期**：节点不可拖动；顶部信息条回到正常文档流；初始视图放大受控；支持一键定位执行中节点；卡片点击唯一。
4. **双主题可辨**：连线使用语义化中性 token 并按路径状态着色，亮/暗主题对比度满足非文本图形可辨识要求。
5. **审批单一草稿**：审批输入只在详情侧栏存在一份，画布只保留跳转入口。

### 1.3 范围

**在范围内**：

- `apps/agent-web` 工作流图形视图的**呈现层与交互层**：
  - 节点卡片信息架构（顶栏 / 元信息行 / 状态-资源底栏）；
  - 布局引擎（结构估算 → 真实测量二次校正）；
  - 资源归属与 PR 去重；
  - 审批输入的入口收敛（画布 → 抽屉）；
  - 连线语义着色、缩略导航遮罩、阶段（stage）分组呈现；
  - 画布 chrome 与视图交互（资源栏布局化、定位执行中节点、适配视图、控件布局）；
  - 多 Harness 模型显示名解析；
  - 主题 token 增补（画布连线中性色）。
- 上述范围内的前端单元测试与真实浏览器（Vitest Browser Mode）验证。

**不在范围内**：

- 工作流节点状态机、审批语义、权限模型、后端解析器与数据库 schema（均不变更）；
- GraphQL / OpenAPI / AsyncAPI 契约变更（本次不新增字段、不新增批量查询字段）；
- 新的后端接口、新的探测链路、控制器侧能力改动；
- 列表视图（`WorkflowNodeTree`）的信息架构重排（仅保证与图形视图口径一致）；
- 任务拆解、测试矩阵、上线单与文件级改动清单（由下游节点承接）；
- 移动端图形视图（沿用「仅桌面端提供图形视图」现状）。

### 1.4 领域模型结论

本次不修改 `docs/knowledges/domain/**`。判定依据：

| 领域要素 | 是否变化 | 说明 |
|---|---|---|
| 聚合 / 实体 / 字段 | 否 | `stage`、`status`、`sessionId`、`pullRequestLinks`、`blackboard` 等字段均既有 |
| 状态机 | 否 | 节点状态迁移与 `complete / reject / rework` 语义不变 |
| 领域事件 / 集成事件 | 否 | 无新增事件，无出站通知变更 |
| 权限与多租户边界 | 否 | 仍按实例所属控制器的用户可见性访问 |
| 术语 | 否 | 「阶段」「待审批」「返工」「检查项」等术语沿用既有定义 |

审批输入的**所在位置**从卡片变为详情侧栏，属于交互布局调整，不改变「人类节点需人工裁决」这一领域约束。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Browser["浏览器 · 工作流实例页"]
        Page["WorkflowInstancePage<br/>（视图切换 / 抽屉编排）"]
        subgraph Canvas["图形画布容器"]
            Chrome["画布 chrome<br/>实例资源栏 + 工具条"]
            subgraph Flow["React Flow 画布"]
                Stage["阶段带层（视口坐标叠加）"]
                Nodes["节点卡片层"]
                Edges["连线层（语义着色）"]
                Mini["缩略导航 + 控件"]
            end
        end
        Drawer["节点详情抽屉<br/>唯一审批输入"]
    end
    subgraph VM["前端视图模型（纯函数）"]
        Ownership["资源归属 + PR 去重"]
        CardVM["卡片视图模型"]
        Layout["布局引擎（估算 → 测量校正）"]
        EdgeVM["连线视图模型（状态→语义色）"]
        StageVM["阶段分组计算"]
    end
    API["agent-api · GraphQL"]
    Redis[("Redis<br/>acp:options 缓存")]

    Page --> Canvas
    Page --> Drawer
    Chrome --> Flow
    Nodes --> CardVM
    Edges --> EdgeVM
    Stage --> StageVM
    CardVM --> Ownership
    Layout --> CardVM
    Nodes -->|"measured 尺寸"| Layout
    CardVM -->|"按 Harness 解析模型名"| API
    API --> Redis
    Nodes -->|"点击 / 审批入口"| Drawer
```

**要点**：浏览器侧全部为**派生视图**，不持有业务状态；唯一可写数据来自既有的节点操作（人类节点裁决）与既有查询（模型选项）。布局分「结构估算（确定性）」与「真实测量校正（幂等）」两级，测量结果只用于坐标计算，不进入持久化。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 画布渲染 | `@xyflow/react` v12 | 提供节点测量尺寸（`node.measured`）、`ViewportPortal`、`MiniMap`、`Controls` |
| 布局算法 | `@dagrejs/dagre` v1 | 有向图分层布局（rankdir TB），按「依赖 → 层级」计算坐标 |
| UI 框架 | React 19 + TypeScript（strict） | 函数组件 + 纯函数视图模型 |
| 样式 | Tailwind CSS v4 + OKLCH 语义 token | 双主题；新增画布连线中性色 token |
| 数据层 | Apollo Client v4（`cache-first`） | 相同 `(controllerId, acpServerType)` 变量复用同一缓存条目 |
| 图标 | `lucide-react` | 类型/状态/操作图标，替代文字徽标与 Emoji |
| 测试 | Vitest（unit: jsdom / browser: Chromium） | 纯函数单测 + 真实 CSS 几何断言 |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph Present["呈现模块"]
        Card["卡片渲染"]
        Chips["资源条目"]
        Chrome["画布 chrome"]
    end
    subgraph Model["视图模型模块（纯函数）"]
        Own["资源归属/去重"]
        CardVM["卡片视图模型"]
        Layout["布局引擎"]
        Edge["连线视图模型"]
        Stage["阶段分组"]
    end
    subgraph Interaction["交互模块"]
        Approval["审批入口（跳转）"]
        Focus["执行中节点定位"]
        ModelLabel["模型名解析"]
    end
    Own --> CardVM --> Layout
    Stage --> Chrome
    Edge --> Card
    Card --> Approval --> Drawer["详情抽屉（唯一草稿）"]
    Focus --> Card
    ModelLabel --> CardVM
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 布局引擎 | 结构高度估算、dagre 排版、测量校正与幂等签名 | 两级布局、尺寸签名量化、viewport 不被重置 |
| 卡片视图模型 | 由实例数据派生单卡片可渲染字段（标题、状态、元信息、PR、产物、提醒） | 纯函数、可单测、无 IO |
| 资源归属/去重 | 黑板产物按节点归属、PR 归属、追加提示词归属；**PR 与产物在卡片上各只出现一处** | 单一渲染源、计数口径一致 |
| 卡片渲染 | 三段式结构、尺寸/截断策略、交互隔离 | 标题 2 行、入口不静默裁切、`nodrag` + 阻止冒泡 |
| 资源条目 | 产物/PR/提示词条目的统一外观与折叠「+N」 | 换行布局、计数入口始终可见 |
| 连线视图模型 | 依赖边 → 语义色/箭头/动效 | 状态 → 语义 token 单源映射 |
| 阶段分组 | 按 stage 聚合节点包围盒，渲染阶段带与标签 | 叠加层不参与布局、不拦截指针 |
| 画布 chrome | 实例资源栏（文档流）、适配视图、定位执行中节点 | 不再绝对定位覆盖节点 |
| 审批入口 | 画布 → 抽屉的跳转契约（含聚焦目标） | 内部视图契约、单一草稿 |
| 模型名解析 | 按节点自身 Harness 解析模型显示名，失败回退 | 查询去重、回退不阻塞渲染 |

## 3. API 设计

### 3.1 对外 API 契约

**结论：本次不新增、不修改任何 GraphQL / OpenAPI / AsyncAPI 契约。**

画布所依赖的实例数据与模型选项均已有契约字段：

| 契约 | 字段 | 本次用法变化 |
|------|------|-------------|
| `contracts/workflow.graphql` | `WorkflowInstance.nodes(stage/status/sessionId/agentConfig/...)、pullRequestLinks、blackboard、additionalPrompts、pendingInteractionSessionIds` | 无变化 |
| `contracts/agent-session.graphql` | `acpServerOptions(controllerId: ID!, acpServerType: AcpServerType!): AcpServerOptions!` | **调用维度变化**：由「仅首个 Harness 查询一次」改为「每个节点按自身 Harness 查询（同参复用缓存）」，契约本身不变 |
| 既有人类节点操作 Mutation | `completeHumanNode` / `rejectHumanNode`（既有） | 无变化（仅调用位置从卡片内改为抽屉内） |

**为什么不新增批量字段**（备选方案见 §6.1 D-06）：

- 需求纯属前端视觉/交互缺陷修复，新增 `acpServerOptionsBatch` 会同时改动契约、服务端 resolver 与探测并发策略，扩大回归面；
- `acpServerOptions` 已有 Redis 级缓存（`acp:options:{controllerId}:{acpServerType}`），按 Harness 维度查询在正常（已探测）路径下为缓存读；
- 前端 Apollo 以 `(controllerId, acpServerType)` 为变量维度天然去重，网络请求数等于实例内**去重后的 Harness 数**（通常 1–2 个），不随节点数增长。

### 3.2 内部接口（前端视图契约）

内部接口不进入对外契约目录，但需保持显式，供下游实现与测试对齐。

#### 接口 1：卡片视图模型（派生只读）

| 字段 | 类型 | 语义 |
|------|------|------|
| `nodeId` / `name` / `type` / `status` / `stage` | 标量 | 与实例快照一致 |
| `harnessLabel` / `modelLabel` | `string \| null` | Harness 展示名 / 模型展示名（失败回退原始 `modelId`） |
| `prLinks` | `PullRequestLink[]` | **PR 唯一数据源**（含 `checkRunUrl`、同步态） |
| `resources` | `GraphResource[]` | **仅** 黑板产物与追加提示词（已剥离 PR） |
| `moreResources` | `number` | 上者超出可见上限的计数（不含 PR） |
| `durationText` / `tokenText` | `string \| null` | 元信息行右值（二者互斥，执行中优先耗时） |
| `approvalPending` | `boolean` | 人类节点待裁决（`READY/RUNNING/REWORK`） |
| `interactionPending` | `boolean` | 会话存在待处理交互 |

#### 接口 2：详情抽屉跳转目标

```ts
type NodeDetailTarget =
  | { type: 'node'; nodeId: string; focus?: 'approval' }  // 新增可选 focus
  | { type: 'resource'; resource: GraphResource }
```

`focus: 'approval'` 的语义：抽屉打开后滚动到审批区并聚焦结论输入；由抽屉渲染层解释，不涉及网络与服务端。

#### 接口 3：布局输入/输出

| 输入 | 输出 |
|------|------|
| `nodes: { id, dependsOn[], height }[]`、宽度常量、间距参数 | `Map<nodeId, { x, y, height }>` |

布局为纯函数，不读写 React 状态，便于在 jsdom 中逐场景断言。

### 3.3 事件与错误码

- 无新增 GraphQL 错误码与领域事件。
- 前端内部状态不新增错误码；既有查询失败沿用 Apollo `error` 分支，模型名解析失败**降级回退**而非抛错（与「画布不因单点数据缺失而不可用」一致）。

### 3.4 鉴权与多租户边界

| 维度 | 设计 |
|------|------|
| 数据访问 | 画布仅消费页面已授权的 `WorkflowInstance` 数据，不新增查询面 |
| 模型名查询 | 沿用 `acpServerOptions` 的 `currentUser` 校验与控制器归属过滤（服务端 `actorFilter`），前端不拼接用户/租户维度 |
| 越权风险 | 不因「按节点查询模型名」扩大可见范围：变量仍为当前实例的 `controllerId` + Harness 类型 |
| 外链 | PR / 检查项 / 会话入口统一 `target="_blank" rel="noreferrer"` |
| 敏感数据 | 不在卡片上渲染黑板垃圾桶；不打印黑板内容、Token、PR 差异到日志 |

## 4. 数据模型

### 4.1 数据库

**无变更**：不新增集合、字段、索引；不写迁移脚本。实例数据的持久化口径完全沿用既有 `WorkflowInstance`（`docs/knowledges/domain/60-工作流/01-聚合与实体.md`）。

### 4.2 缓存

| 层级 | 设计 |
|------|------|
| 服务端 Redis | 复用既有 `acp:options:{controllerId}:{acpServerType}`（不新增 key、不改 TTL/探测策略） |
| 浏览器 Apollo | 复用 InMemoryCache；同 `(controllerId, acpServerType)` 变量的查询结果共享，`cache-first` 避免重复网络请求 |
| 前端内存（非持久化） | 布局签名、上次布局高度表、阶段分组结果 —— 生命周期随实例页卸载，不写 localStorage / IndexedDB |

### 4.3 前端派生模型（布局与渲染约束）

| 概念 | 定义 | 约束 |
|------|------|------|
| 卡片宽度 | 320px（设计区间 300–320） | dagre 测量宽度与实际渲染宽度**必须一致**，否则排班失效 |
| 结构高度估算 | 由卡片分段常量推导（内边距 + 顶栏 + 元信息行 + 条件段），区间约 88–320px | 仅用于首帧；不得再使用单一硬上限压缩 |
| 实际高度 | React Flow 报告的节点测量高度 | 作为二次布局的唯一权威来源 |
| 布局签名 | 各节点测量高度的量化摘要（按 2px 取整）+ 节点集合 | 签名不变即不重排，抑制轮询抖动 |
| 阶段带矩形 | 阶段内节点包围盒外扩 16px | 叠加层，不参与 dagre，不改变节点坐标 |

## 5. 技术实现方案

> 本节只描述机制与设计口径，不描述编码步骤、函数级改动与文件清单。

### 5.1 卡片信息架构与尺寸设计

**三段式结构（自上而下）**

| 段 | 内容 | 展示规则 |
|---|------|---------|
| 顶栏 | 类型图标（AI / 人类 / 旗帜）+ 标题（最多 2 行）+ 返工徽标（计数）+ 状态胶囊 + 「打开会话」图标按钮 | 类型不再占文字徽标位；标题 `min-w-0` + 2 行截断 + 完整 `title`；状态胶囊与图标按钮 `shrink-0` |
| 元信息行 | 左：`Harness · 模型名`（AI）或阶段名（人类/旗帜）；右：耗时 / Token（等宽数字） | 单行；模型名超长以省略 + `title`，属文本截断而非入口裁切 |
| 状态/资源底栏（按需） | ① 待裁决/待处理入口 ② PR 与检查项（唯一） ③ 产物条目与「+N」 | 任一无内容时整段不渲染，卡片回到紧凑形态 |

**关键约束**：

- **删除重复表达**：完成态只保留状态胶囊，Token 移入元信息行右值，不再出现第二处「已完成」文本；类型文字徽标由图标替代。
- **入口不静默裁切**：资源区禁用「单行 + 隐藏溢出」，改为换行 + 可见上限 + 「+N」（计数入口与条目同层渲染，不参与裁切）。
- **高度有界**：可见产物条目上限 2、PR 条目上限 2 并各自折叠为「+N」；标题与模型名单行/双行截断；由此卡片高度上限可控（约 320px），避免「信息多则无限长高」。
- **间距与字号**：内边距 12px、段间距 6px；正文 14px、辅助信息 12px（不出现 `<12px`）；数值 `tabular-nums`。

### 5.2 布局引擎：结构估算 + 测量校正

```mermaid
sequenceDiagram
    participant V as 视图模型
    participant L as 布局引擎
    participant RF as React Flow
    participant U as 用户

    V->>L: 节点集合 + 结构估算高度
    L->>L: dagre(TB) 计算首帧坐标
    L->>RF: 渲染节点（首帧 fitView, maxZoom=1）
    RF-->>L: 节点真实测量高度
    L->>L: 计算布局签名（量化高度 + 节点集合）
    alt 签名与上次不同
        L->>L: dagre 以真实高度重算坐标
        L->>RF: 仅更新位置（不重置 viewport）
    else 签名一致
        L-->>L: 跳过（抑制轮询抖动）
    end
    U->>RF: 平移 / 缩放 / 定位执行中节点
    Note over L,RF: 用户手势期间不发生自动重排
```

**设计要点**：

1. **两级布局**：首帧用结构估算（确定性、无测量依赖，保证首屏不空白）；随后以真实测量高度重算，消除「估算 vs 实际」误差。**移除 220px 硬上限**，估算由分段常量推导。
2. **幂等与稳定**：布局签名 = 节点集合 + 各节点测量高度（2px 量化）。签名不变则**不重排**；5s 轮询刷新不改变坐标，避免「位置跳动」。
3. **不打断手势**：重排只更新节点坐标，不调用 `fitView`、不改变缩放与平移；`fitView` 仅在首帧、用户点击「适配视图」、执行中集合变化（既有自动定位逻辑）时触发。
4. **间距参数**（设计值）：

   | 参数 | 值 | 依据 |
   |------|----|------|
   | 卡片宽度 `NODE_WIDTH` | 320px | 容纳 2 行中文标题与胶囊组 |
   | 横向间距 `NODE_SEP` | 56px | 同级并行分支留白，避免箭头贴边 |
   | 纵向间距 `RANK_SEP` | 88px | 容纳箭头 + 阶段带边距 + 测量余量 |
   | 边间距 `EDGE_SEP` | 24px | 多入边分道，减少重合 |

5. **降级**：若依赖数据异常（自环、依赖指向未知节点、dagre 抛错），退化为「估算高度 + 顺序堆叠」，画布仍可渲染并可点击（不白屏）。
6. **边界**：节点尚未完成测量（`measured` 为 0 或缺失）时跳过校正，等待下一次测量事件；不阻塞首屏。

### 5.3 资源归属与 PR 去重（单一渲染源）

```mermaid
flowchart LR
    BB["黑板产物"] --> Own["资源归属"]
    PR["PR 联动"] --> Own
    Prompt["追加提示词"] --> Own
    Own -->|"按前缀归属节点"| NodeRes["节点资源集合"]
    Own -->|"无法归属"| InstRes["实例资源栏"]
    NodeRes --> Split{"是否为 PR"}
    Split -->|是| PrOnly["PR 区块（唯一渲染）"]
    Split -->|否| ChipOnly["产物条目 + 计数"]
```

**规则**：

- **归属不变**：黑板产物按 `{nodeId}-{nodeName}-产物-` 前缀归属；PR 按 `nodeId` 归属；追加提示词仅在「恰好一个执行中节点」时归属该节点，否则进实例资源栏（沿用既有口径，避免语义漂移）。
- **渲染单源**：节点卡片只保留一条 PR 渲染路径（`prLinks`），资源集合在视图模型层剥离 PR 条目；「+N」计数只统计产物/提示词，避免 PR 参与计数造成「+N 里还是 PR」的重复感知。
- **实例级资源不变**：无法归属的 PR 仍在顶部实例资源栏呈现（保留可追溯性），但与节点卡片不重复。
- **抽屉为完整列表**：卡片「+N」跳转详情抽屉查看全量产物；抽屉为只读事实展示，不参与编辑。

### 5.4 审批输入收敛（单一草稿）

| 设计点 | 方案 |
|--------|------|
| 卡片职责 | 只保留**跳转入口**（人类节点待裁决时显示「去审批」，有待处理交互时显示「待处理」），不内嵌 `<textarea>` |
| 唯一输入位置 | 详情抽屉的「需要操作者裁决」区（结论输入 + 通过/打回 + 打回理由对话框） |
| 跳转契约 | `NodeDetailTarget.focus = 'approval'`：抽屉打开后滚动至审批区并聚焦输入 |
| 草稿一致性 | 卡片侧不持有草稿状态 ⇒ 结构上不可能出现「双草稿不同步」 |
| 误操作防护 | 不在卡片上提供「一键通过」（避免空结论误推进）；裁决统一在抽屉内完成 |
| 不可用态 | 实例不可用（控制器离线/已删除）时入口禁用并说明原因；待裁决高亮仍保留 |

**取舍说明**：Issue 允许「通过 / 打回 / 去审批」的任一轻量形式。选择「单入口 + 抽屉裁决」的理由是：结论与打回理由均为**需要上下文输入**的动作，拆到卡片会再次引入两套输入与两套提交态；单入口同时解决卡片高度膨胀与草稿不同步两个根因。

### 5.5 连线语义着色与主题对比

**颜色映射（目标节点状态 → 语义 token，单源映射）**

| 路径语义 | 目标节点状态 | token | 动效 |
|---------|-------------|-------|------|
| 已完成 | `DONE` | `--color-success` | 无 |
| 执行中 | `RUNNING` | `--color-info` | 流动/呼吸 |
| 返工 / 打回 | `REWORK` / `REJECT` | `--color-warning` | 返工中流动，打回静态 |
| 失败 | `FAILED` / `RETRY_FAILED` | `--color-destructive` | 无 |
| 未开始 / 等待 | `INITIALIZING` / `READY` | `--color-graph-edge`（中性） | 无 |

**中性色 token 设计**：

- 新增语义 token `--graph-edge`（`@theme inline` 暴露为 `--color-graph-edge`），替代语义不匹配的 `--color-border`：
  - 亮色：`color-mix(in oklch, var(--foreground) 55%, transparent)`（对 `--background` 约 ≥ 3:1）；
  - 暗色：`color-mix(in oklch, var(--foreground) 45%, transparent)`（对 `--background` 约 ≥ 4:1）。
- 采用 token 而非组件内 `color-mix` 的理由：统一维护、可在暗色主题整体调校、避免散落硬编码色值（前端规范要求语义 token）。
- 箭头与连线同色（箭头尺寸 16×16）；线宽 2px；多入边使用 smoothstep 路由减少交叉重合。
- 动效仅作用于执行中路径，且不改变布局（宽度/位置不变），避免引起视觉抖动。

**缩略导航**：遮罩改为 `color-mix(in oklch, var(--color-background) 70%, transparent)`，节点颜色沿用状态语义色；保持可拖动/可缩放。

### 5.6 阶段（Stage）分层呈现

| 设计点 | 方案 |
|--------|------|
| 分组来源 | 实例节点的 `stage` 字段；空字符串节点不入组 |
| 排序 | 按组内节点的最小 `y`（布局后）排序，保证视觉顺序与流程顺序一致 |
| 呈现 | 阶段带（半透明底色 + 圆角 + 细描边）位于节点之下；带左上角显示阶段名 chip |
| 实现方式 | 视口坐标叠加层（随平移/缩放同步），`pointer-events-none`，层级低于节点；**不参与 dagre**，不改变节点坐标 |
| 降级 | 组间 y 区间交叉超过 50% 或仅一个阶段/无阶段数据时不画带（仅显示标签或全不显示），避免视觉噪音 |
| 对比度 | 阶段带底色使用 `--color-muted` 的低透明度混合，不覆盖节点卡片表面（卡片保持 `--color-card` 不透明底） |

### 5.7 画布 chrome 与交互

| 项 | 设计 |
|----|------|
| 实例资源栏 | 由绝对定位浮层改为画布容器的**正常流头部**（独立占位、`flex-wrap`、下边框），首节点不再被遮挡；无实例级资源时仅保留工具条 |
| 画布工具条 | 与资源栏同行右侧：`适配视图`、`定位执行中节点`；无执行中节点时后者禁用并给出提示 |
| 节点拖拽 | `nodesDraggable=false`（消除「拖走又被轮询弹回」）；保留平移、缩放、点击选中 |
| 初始适配 | `fitView` + `maxZoom: 1`（少节点不放大到失真）；`minZoom` 维持可用下限 |
| 控件布局 | 缩放控件左下、缩略导航右下、版权标识底部居中，三者不再重叠 |
| 点击唯一性 | 卡片根不绑定点击；由画布统一 `onNodeClick` 打开详情；卡内交互元素（会话、PR、产物、审批入口）阻止冒泡，避免「点一次开两次」 |
| 反馈 | 卡片 `cursor-pointer` + 悬停描边/阴影 + 选中 ring + 键盘焦点态 |
| 定位算法 | 复用「按纵序定位第一个执行中节点 + 前后各 2 个」窗口（既有纯函数能力），`duration≈300ms` 平滑过渡，不改变用户后续手势 |

### 5.8 多 Harness 模型名解析

| 设计点 | 方案 |
|--------|------|
| 解析维度 | 以**节点自身** `agentConfig.acpServerType + modelId` 为维度解析（替代「首个 AI 节点全局一次」） |
| 查询复用 | Apollo `cache-first`；同 `(controllerId, acpServerType)` 的多卡片复用同一缓存条目 ⇒ 网络请求数 = 去重 Harness 数 |
| 回退 | 查询未返回 / 失败 / Harness 未知 → 展示原始 `modelId`（不隐藏、不伪造），记录前端 debug 日志 |
| 布局影响 | 模型名始终单行截断，标签替换不改变卡片高度 ⇒ **不触发重排** |
| 延迟 | 冷缓存时服务端可能触发控制器探测（既有链路，最长数十秒）；期间画布正常渲染，标签回退，返回后自动更新 |
| 并发 | 同 Harness 卡片共享同一请求；跨 Harness 最多 2–3 个并发查询，不随节点数放大 |

### 5.9 渲染收敛（轮询友好）

- 卡片数据仅在**派生字段实际变化**时替换引用，避免 5s 轮询导致全部卡片重渲染（当前实现每次轮询重建全部节点 data）；
- 布局、阶段分组、连线颜色均为纯派生，输入相同则结果相同（可记忆化）；
- 动态数值（耗时实时递增）保持在卡片内部局部状态，不冒泡到画布层触发全图刷新。

## 6. 技术决策

### 6.1 决策列表

| 编号 | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|------|--------|--------|---------|------|
| D-01 | 高度来源 | 继续分档估算 + 硬上限 | 估算首帧 + 真实测量校正 | **B** | 估算与实际必然漂移；测量是唯一权威来源，且可幂等 |
| D-02 | 布局触发 | 每次数据刷新重排 | 尺寸签名变化才重排 | **B** | 轮询下 A 会持续抖动并打断手势 |
| D-03 | 卡片宽度 | 280px（现状） | 320px | **B** | 顶栏元素无法在 280px 内共存；320px 为 2 行中文标题的下限 |
| D-04 | PR 渲染源 | resources 与 prLinks 双渲染 | 仅 prLinks 单源（资源剥离 PR） | **B** | 根因即双渲染；单源同时修正「+N 计数含 PR」 |
| D-05 | 审批入口 | 卡片内嵌表单（现状） | 卡片单入口 + 抽屉裁决 | **B** | 双草稿 + 高度膨胀两个根因一次消除 |
| D-06 | 多 Harness 模型名 | 新增批量查询契约字段 | 按 Harness 多次查询 + 缓存去重 | **B** | 无契约/服务端改动；请求数受去重 Harness 数约束 |
| D-07 | 阶段呈现 | 阶段作为 dagre 分组（compound） | 视口叠加阶段带 | **B** | dagre 不支持复合分组；叠加层不改变布局，风险最低 |
| D-08 | 拖拽 | 允许拖动 + 轮询复位 | 禁止拖动 | **B** | 画布坐标是派生结果，用户拖动无持久语义 |
| D-09 | 连线中性色 | 复用 `--color-border` | 新增 `--color-graph-edge` 语义 token | **B** | 分割线 token 在暗色不可见；语义 token 可双主题调校 |
| D-10 | 阶段带交叉处理 | 强制绘制 | 交叉 > 50% 降级为标签 | **B** | 交错阶段画带会产生噪音与视觉误导 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `@xyflow/react` 节点测量能力（`measured`） | 二次布局的前提；v12 已具备 |
| 依赖 | `@dagrejs/dagre` | 布局算法；保持既有依赖，不引入新布局库 |
| 依赖 | `acpServerOptions` 查询与 Redis 缓存 | 模型名解析；未改动服务端 |
| 依赖 | 既有状态语义映射（`lib/status-matrix.ts`） | 状态文案/色唯一来源，禁止第二套 |
| 约束 | 前端字号 ≥ 12px、语义 token、`tabular-nums` | UI/UX 规范硬约束 |
| 约束 | 禁止三层嵌套卡片 | 卡片内分组用分割线/浅底块 |
| 约束 | 不改变节点状态机、审批语义与权限 | 需求边界 |
| 约束 | 图形视图仅桌面端 | 沿用既有 `isMobile` 分流 |
| 约束 | 知识库写入限制 | 单文件 ≤ 1 MiB、单目录 ≤ 1000 项（本次不写领域库） |

## 7. 非功能需求

### 7.1 性能

| 指标 | 目标 |
|------|------|
| 首帧可见 | 不等待测量即可渲染（估算布局） |
| 重排次数 | 稳定态（5s 轮询、无状态变化）下 = 0 |
| 布局耗时 | 30 节点规模下单次 dagre 计算 < 16ms（主线程单帧内） |
| 模型名查询 | 请求数 = 去重 Harness 数；不随节点数增长 |
| 卡片重渲染 | 数据未变的卡片不重渲染（派生字段引用稳定） |
| 手势打断 | 平移/缩放期间不发生自动重排或 `fitView` |

### 7.2 安全

- 不新增接口、不扩大数据可见范围；模型名查询仍受用户与控制器归属过滤约束。
- 外链统一 `rel="noreferrer"`；不渲染黑板垃圾桶、不渲染未授权资源。
- 日志不输出黑板内容、PR 差异、Token 值、模型密钥等敏感信息。

### 7.3 可观测性

| 事件（前端 debug 级） | 字段 | 用途 |
|---|---|---|
| `graph.layout.relayout` | `nodeCount`、`layoutVersion`、`reason`（measure/collection） | 观测重排频率，排查抖动 |
| `graph.focus.active` | `activeCount`、`windowSize` | 观测定位行为 |
| `graph.model-label.fallback` | `acpServerType`、`hasModelId` | 观测模型名回退率（不打印名称内容） |

- 统一走 `src/lib/logger.ts`（生产默认静默），禁止 `console.*`；
- 不做高频逐帧日志（重排只在发生一次时记录）。

## 8. 项目结构

本次仅在 `apps/agent-web` 前端范围内组织模块（目录级视图）：

```
apps/agent-web/src/
├── components/workflow/
│   ├── WorkflowGraphView.tsx        # 画布编排：chrome、React Flow 配置、视口动作
│   ├── graph/                       # 卡片 + 布局 + 资源条目（纯函数与呈现分离）
│   ├── HumanNodeActions.tsx         # 审批输入（仅抽屉使用）
│   └── NodeDetailDrawer.tsx         # 唯一审批区 + focus 目标解释
├── hooks/                           # 模型名解析、执行中节点测量等派生 Hook
├── lib/status-matrix.ts             # 状态文案/色彩唯一来源（不改语义，只被复用）
└── index.css                        # 语义 token（新增 --graph-edge）
```

约束：布局与视图模型保持**纯函数**（无 React/无 IO），便于 jsdom 单测；呈现组件只消费视图模型。

## 9. 测试策略

> 分层归属与验收口径如下；**具体用例矩阵、断言脚本与覆盖清单由下游「实现方案」节点细化**，本节点不展开。

| 层级 | 归属 | 覆盖重点 |
|------|------|---------|
| L1 静态契约 | GraphQL Codegen + `tsc -b` | 查询字段/类型不漂移（本次无契约变更，确保零漂移） |
| L2-a 单元（jsdom） | Vitest `unit` | 布局纯函数（估算、测量校正、签名幂等、降级）、资源归属与 PR 去重、连线语义映射、阶段分组、定位窗口、模型名回退 |
| L2-b 真实浏览器 | Vitest Browser Mode（Chromium + Tailwind） | 双主题下无横向溢出、节点矩形不相交、阶段带不拦截指针、点击唯一性、审批入口聚焦抽屉、暗色连线可辨（计算样式断言）、`+N` 可达 |
| L3 API | 不新增 | 无后端改动，仅回归既有 `acpServerOptions` 行为 |
| L4 E2E | 不新增 | 图形视图为纯前端呈现，由 L2-b 覆盖；不新增全栈黄金路径 |

准入红线：无 `<12px` 微字号、无硬编码色值（由既有 `ui-ux-standards` 静态守卫拦截）、无 `console.*`。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] 契约无变更（或评审确认无需变更）
- [ ] 领域模型已确认无影响并在 PRD/提案中记录理由
- [ ] 代码实现完成
- [ ] L2-a 单元测试覆盖布局/去重/着色/分组/定位/回退
- [ ] L2-b 真实浏览器验证双主题可读性、零重叠、零溢出、点击唯一性与审批聚焦
- [ ] 无回归：列表视图、详情抽屉既有能力不受影响
- [ ] 性能口径达成（轮询零重排、布局单次计算达标）

## 11. 相关文档

- 关联 PRD：[`docs/product/draft/20261211-workflow-graph-canvas-redesign.md`](../../product/draft/20261211-workflow-graph-canvas-redesign.md)
- 来源 Issue：[Deliay/z-agent-gear#770](https://github.com/Deliay/z-agent-gear/issues/770)
- UI/UX 规范：[`docs/engineering/ui-ux-standards.md`](../ui-ux-standards.md)
- 前端规范：[`docs/engineering/frontend-rules.md`](../frontend-rules.md)
- 前端测试架构：[`docs/engineering/frontend-testing-architecture.md`](../frontend-testing-architecture.md)
- 通用规范（Domain Model Sync）：[`docs/engineering/common-rules.md`](../common-rules.md)
- 领域模型（工作流上下文，未变更）：[`docs/knowledges/domain/60-工作流/00-上下文概览.md`](../../knowledges/domain/60-工作流/00-上下文概览.md)
- 相关契约：[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)、[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)
- 设计系统：[`docs/engineering/design/20261130-design-system-spec.md`](../design/20261130-design-system-spec.md)
