---
description: 工作流实例化提速与一键批量配置 Harness/模型提案——已配置工作流一步直达（摘要 + 快速覆盖 + 高级微调）与模板/空白两步分流、四处共用的批量 Agent 配置引擎（Harness/Mode/Model + 仅填充未配置）、节点稳定标识与折叠模型重构、只读可展开、接续契约扩展（NodeHarnessMappingInput 增加可选 modeId/modelId，缺省保留、null 清空）、单节点 Harness 切换清空 Mode/Model 与配置弹窗控制器离线/能力兼容处理的技术设计（不含实施步骤）
type: Permanent
---

# 工作流实例化提速与一键批量配置 Harness / 模型 - 技术提案

**功能名称**: 工作流实例化提速与一键批量配置 Harness / 模型（含节点编辑器修复）
**关联 PRD**: [`docs/product/draft/20261211-workflow-instantiate-batch-config.md`](../../product/draft/20261211-workflow-instantiate-batch-config.md)
**关联 Issue**: Deliay/z-agent-gear#769
**技术提案版本**: v1.0
**创建日期**: 2026-12-11
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261211-workflow-instantiate-batch-config`
**领域模型影响**: 无影响。本提案不新增/修改领域概念、术语、上下文边界、聚合、状态机与权限口径；实例节点 `agentConfig`（`acpServerType` / `modeId` / `modelId` / `initNewWorktree`）已是既有模型字段，本次只扩展接续契约的写入项与前端交互，`docs/knowledges/domain` 无需改动（理由见 §1.4）。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计是下游更新 `contracts/` 的唯一输入口径。

## 1. 概述

### 1.1 背景

平台已完成「模板 → 已配置工作流 → 实例 → 离线接续」三段式（见 `docs/knowledges/domain/60-工作流/`），但链路上的高频操作仍被低频能力挡住：

1. `InstantiateWorkflowDialog` 对三种来源统一走「Step 1 选目标 → Step 2 完整节点编辑器」，已配置工作流（配置阶段已完成图校验与 Agent 配置）仍被迫逐屏浏览节点。
2. Agent 配置（Harness / Mode / Model）只能逐节点填写；配置工作流、从仓库配置、实例化、离线接续四处各有一份重复交互，无批量能力。
3. `AgentConfigFields` 切换 `acpServerType` 时未清空 `modeId` / `modelId`，跨 Harness 残留无效值；且字段网格把「刷新选项」按钮塞成第四个网格子项，窄宽度下掉行。
4. `WorkflowGraphEditor` 以列表索引作为折叠态 key、以可编辑的 `nodeKey` 作为 React key / dnd id：拖拽、删除、编辑标识都会让折叠态与焦点错位；只读模式又直接禁用了折叠按钮，导致内置模板无法查看节点内容。
5. `InstantiateWorkflowDialog` 的 `goToConfig` 每次进入 Step 2 都重载节点（覆盖用户修改）、`handleSourceIdSelect` 的自动命名只能填一次、`userTouchedWorktreeRef` 的重置晚于默认值计算、实例名缺少 64 字符上限。
6. `ConfigureWorkflowDialog` 在「仅一台在线控制器」「编辑绑定离线控制器的配置」「切换控制器导致 Harness 不兼容」三类场景下缺少正确的默认值、状态展示与风险提示。
7. `ContinueWorkflowDialog` 的接续映射只支持逐节点 Harness，`NodeHarnessMappingInput` 无 `modeId` / `modelId`，无法在换环境时一并调整 Mode / Model。

### 1.2 目标

1. 已配置工作流实例化降为「一屏确认 + 立即实例化」，同时保留按需展开的高级微调与本次快速覆盖。
2. 四个 Agent 配置入口共用一套批量应用能力（Harness + Mode + Model，可选仅填充未配置节点），并保证切换 Harness 时的配置一致性。
3. 节点编辑器以稳定客户端标识驱动折叠、排序与渲染，只读模式可查看不可编辑。
4. 修复实例化/配置弹窗的状态回退、默认值污染、长度校验与控制器离线展示缺陷。
5. 接续契约在不破坏旧客户端的前提下支持 Mode / Model 覆盖。

### 1.3 范围

**在范围**

- `apps/agent-web` 工作流相关弹窗与节点编辑器的交互、状态管理与纯函数抽取：实例化（三来源分流）、配置工作流、从仓库配置工作流、离线接续、模板查看。
- 节点编辑器：稳定标识、折叠模型、全部展开/折叠、只读可展开、卡片层级收敛。
- Agent 配置：单节点 Harness 切换清空 Mode/Model、选项探测复用、批量应用工具条与批量应用纯函数。
- 实例化弹窗：草稿保持、来源切换自动命名、Worktree 默认值、实例名 64 字符校验（与实例详情页同源）。
- 契约：`contracts/workflow.graphql` 的 `NodeHarnessMappingInput` 扩展；`servers/agent-api` 同构 schema 与接续服务写入路径（含输入归一与校验）。
- 领域模型：无变更（见 §1.4）。

**不在范围**

- 实例化/配置工作流/仓库配置三处 GraphQL 变更的语义调整（仍以提交的完整节点图为唯一事实源，服务端校验不变）。
- 新增数据库字段、索引或数据迁移（`agentConfig.modeId` / `modelId` 已存在）。
- 控制器 Mode/Model 能力的持久化与预校验（当前能力探测为按需拉起空实例的懒加载链路）。
- 批量应用扩展到人类/旗帜节点、会话行为、提示词、依赖等非 Agent 配置字段。
- 会话内 Mode/Model 切换、移动端专属布局、工作流模板编辑能力扩展。
- 测试矩阵、任务拆解、上线单与文件级改动（下游「实现方案」节点产出）。

### 1.4 领域模型影响说明

- 既有领域事实已覆盖本次全部概念：`WorkflowTemplate` / `ConfiguredWorkflow` / `WorkflowInstance` 三段式、节点 `agentConfig` 四字段、接续（控制器换绑）语义、AI 节点 Harness 必填。
- 一步直达只是把「Step 2 完整编辑器」改为「摘要 + 按需展开」，提交载荷仍是 `InstantiateWorkflowInput.nodes` 全量节点图，服务端校验与快照语义零变化。
- 接续契约新增可选 `modeId` / `modelId`，落点仍是 `WorkflowInstance.nodes[].agentConfig` 已有字段，不产生新聚合、新状态、新领域事件或新权限；`docs/knowledges/domain/60-工作流/00-上下文概览.md` 的「对外契约」已指向 `contracts/workflow.graphql`，契约字段细化不改变领域模型描述。
- 因此本提案声明**领域模型无影响**；若实现期发现代码事实与领域模型不一致，按 `common-rules.md` 以代码为准回写。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph Web["agent-web（React 19 + Apollo Client v4）"]
        D1[实例化工作流弹窗]
        D2[配置工作流 / 仓库配置弹窗]
        D3[离线接续弹窗]
        D4[模板只读查看弹窗]
        E[WorkflowGraphEditor]
        B[Agent 配置批量工具条]
        S[节点摘要 / 批量应用 / 名称校验 纯函数层]
        H[useAcpServerOptions 能力探测 Hook]
        D1 --> E
        D2 --> E
        D4 --> E
        D1 --> B
        D2 --> B
        D3 --> B
        E --> B
        E --> S
        B --> S
        E --> H
        B --> H
        D3 --> H
    end

    subgraph API["agent-api（Express 5 + GraphQL Yoga）"]
        G[workflow GraphQL schema]
        R[workflow resolvers]
        C[continuation 服务]
        I[instance / configured 服务（不修改）]
        CAP[capability 能力清单]
        R --> C
        R --> I
        C --> CAP
    end

    subgraph Data["存储"]
        M[(MongoDB workflowinstances / configuredworkflows)]
        C --> M
        I --> M
    end

    Web -->|GraphQL: GET_ACP_CAPABILITIES / GET_ACP_SERVER_OPTIONS / REFRESH_ACP_SERVER_OPTIONS| API
    Web -->|GraphQL: instantiateWorkflow / configureWorkflow / configureRepoWorkflow| API
    Web -->|GraphQL: continueWorkflowInstance（新增可选 modeId/modelId）| API
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端框架 | React 19 + TypeScript strict | 沿用现有组件与 hooks 模式 |
| 前端数据 | Apollo Client v4 | 复用既有 query/mutation 与 normalized cache；不新增轮询 |
| 拖拽排序 | `@dnd-kit/core` + `@dnd-kit/sortable` | 稳定 id 从 `nodeKey` 切换为客户端 `_uid` |
| 样式 | Tailwind CSS v4 | 遵循 `ui-ux-standards.md`：无 `<12px`、无卡片套卡片、`grid-cols-1` 基准 |
| 后端 | Node.js 24 + Express 5 + GraphQL Yoga | 仅接续服务与 schema 镜像变更 |
| 数据库 | MongoDB（Mongoose） | 无 schema/索引变更，仅扩展 `$set` 写入路径 |
| 契约/生成 | `contracts/*.graphql` + GraphQL Code Generator | 先改契约，再 `graphql:codegen` 生成前端类型 |

### 2.3 模块划分

```mermaid
graph LR
    A[流程编排层<br/>四个弹窗] --> B[节点编辑器层<br/>WorkflowGraphEditor]
    B --> C[Agent 配置层<br/>单节点字段 + 批量工具条 + 选项探测 Hook]
    B --> D[节点纯函数层<br/>模板校验 / 可编辑节点 / 批量 patch / 摘要 / 名称校验]
    A --> D
    E[契约层<br/>workflow.graphql NodeHarnessMappingInput] --> F[接续服务层<br/>校验 + 归一 + CAS 写入]
    C --> G[能力查询层<br/>CAPABILITIES / ACP_SERVER_OPTIONS]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 流程编排层（四个弹窗） | 来源/目标选择、草稿保持、摘要呈现、提交编排 | 来源分流状态机、`draftSourceKey` 幂等加载、自动命名与用户输入区分、默认值重置顺序 |
| 节点编辑器层 | 节点列表渲染、拖拽、增删、折叠、只读查看 | `_uid` 稳定标识、`collapsed: Set<uid>`、`resetKey` 外部重置、只读仍可折叠 |
| Agent 配置层 | 单节点 Harness/Mode/Model、批量应用、选项探测与刷新 | Harness 切换原子清空、批量 patch 纯函数、按 `controllerId + acpServerType` 复用探测结果 |
| 节点纯函数层 | 无 React 依赖的转换、校验、摘要、批量 patch、名称校验 | 可单测；`_uid` 不进入 GraphQL 入参；名称上限单源常量 |
| 契约层 | 接续输入新增可选 Mode/Model | 缺省=保留、`null`=清空、字符串=设置；旧客户端零回归 |
| 接续服务层 | 校验映射完整性/能力、归一配置、CAS 换绑写入 | 完整 `agentConfig` 物化、legacy 节点回退、并发 CAS 不变 |

## 3. API 契约设计

### 3.1 契约变更总览

| 契约面 | 变更 | 影响 |
|--------|------|------|
| `contracts/workflow.graphql` | `NodeHarnessMappingInput` 增加可选 `modeId` / `modelId`；注释补齐语义 | 唯一契约变更 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 同构镜像上述 input 定义 | 服务端 schema 对齐 |
| OpenAPI | 无变更 | 本次不涉及 REST |
| 事件与错误码 | 无新增领域事件；新增 1 条输入校验文案（见 §3.4） | GraphQL 错误字符串沿用既有风格 |
| 查询类接口 | 无新增/删除 | 继续使用 `GET_ACP_CAPABILITIES` / `GET_ACP_SERVER_OPTIONS` / `REFRESH_ACP_SERVER_OPTIONS` |
| 变更类接口 | 仅 `continueWorkflowInstance` 入参扩展 | `instantiateWorkflow` / `configureWorkflow` / `configureRepoWorkflow` 零变更 |

### 3.2 GraphQL Schema 变更

```graphql
# 逐节点接续映射：覆盖实例中全部未完成 AI 节点
input NodeHarnessMappingInput {
  # 实例节点 id（仅允许 AI 类型且未完成的节点）
  nodeId: ID!
  # 该节点接续后使用的 Harness（必须在目标控制器可用能力内）
  acpServerType: String!

  # ---- 本期新增：可选的 Mode / Model 覆盖 ----
  # 语义三态：
  #   字段缺省（未提供） = 保留实例节点原值（旧客户端兼容）
  #   null / 空字符串   = 清空该字段
  #   非空字符串        = 覆盖为该值（trim 后写入）
  modeId: String
  modelId: String
}

input ContinueWorkflowInstanceInput {
  controllerId: ID!
  workspaceId: ID!
  createWorkflowWorktree: Boolean
  # 必须恰好覆盖全部未完成 AI 节点；逐一校验 Harness 在目标控制器能力内
  harnessMappings: [NodeHarnessMappingInput!]!
}
```

其他输入（`AgentNodeConfigInput`、`ConfiguredWorkflowNodeInput`、`InstantiateWorkflowInput`、`WorkflowNodeUpdateInput`）**不修改**：它们已包含 `modeId` / `modelId`。

### 3.3 三态语义与向后兼容

| 客户端形态 | 服务端收到的值 | 行为 |
|-----------|----------------|------|
| 旧客户端（只传 `nodeId` + `acpServerType`） | `modeId` / `modelId` 均为 `undefined` | 只改写 Harness，保留实例既有 Mode/Model（零回归） |
| 新客户端，用户保留行内默认值 | 显式字符串（来自原值） | 写回原值，等价于不变 |
| 新客户端，用户主动清空 | `null` 或 `''` | 归一为 `null` 清空 |
| 新客户端，用户选择新值 | 非空字符串 | trim 后写入 |

前端约定：接续弹窗为每个未完成 AI 节点初始化「Harness / Mode / Model」三元组并**显式提交当前行值**，因此 UI 默认展示即原值、提交即回写，不依赖「缺省保留」；三态语义只用于兼容旧客户端与后续调用方。

### 3.4 校验与错误文案

Schema 层无新增 scalar。服务层校验顺序（不改变既有顺序，仅追加 Mode/Model 归一）：

1. 映射恰好覆盖全部未完成 AI 节点（沿用 `Harness 映射必须恰好覆盖全部未完成 AI 节点`）。
2. 映射不得包含非 AI 或已完成节点（沿用既有文案）。
3. Harness 必须在目标控制器能力清单内（沿用既有文案）。
4. **新增**：`modeId` / `modelId` trim 后长度 ≤ 128；超长拒绝，文案 `Mode/Model 配置不合法（长度上限 128）`。
5. 空字符串 / 纯空白归一为 `null`；不校验 Mode/Model 是否属于该 Harness（理由见 §6.1 决策 D6）。

### 3.5 事件

无新增 GraphQL subscription、SSE 事件或领域事件。接续成功后的既有缓存失效（`invalidateWorkflowInstanceCache`）与前端 `refetchQueries`（`GET_WORKFLOW_INSTANCE` + `HOME_OVERVIEW`）保持不变。

### 3.6 鉴权与多租户边界

| 边界 | 现状 | 本次变化 |
|------|------|----------|
| 实例归属 | `actorFilter(userId)` + tenant scope | 不变 |
| 目标控制器 | `getAvailableServerTypes` 同时校验归属、在线与能力 | 不变 |
| 目标工作区 | 必须属于目标控制器（团队成员可复用） | 不变 |
| 映射对象 | 只作用于该实例 `nodes[].agentConfig` | 新增字段写入同数组路径，不扩大作用域 |
| 只读工作区 | 既有 readOnly 拦截 | 不变（接续本就是写操作，仍按既有工作区写权限判定） |
| MCP 工具面 | 无接续工具暴露 | 不新增 |

结论：无权限模型变化，无越权面扩大。

## 4. 数据模型

### 4.1 数据库（MongoDB）

无新集合、无新字段、无索引变更、无迁移。

| 集合 | 路径 | 类型 | 说明 |
|------|------|------|------|
| `workflowinstances` | `nodes[].agentConfig.acpServerType` | String | Harness；接续必填且需在目标控制器能力内 |
| `workflowinstances` | `nodes[].agentConfig.modeId` | String \| null | 本期新增接续可写；`null` / 缺省表示由会话内切换 |
| `workflowinstances` | `nodes[].agentConfig.modelId` | String \| null | 同上 |
| `workflowinstances` | `nodes[].agentConfig.initNewWorktree` | Boolean | 接续不改写；legacy 节点缺失时按回退值物化（见 §5.8） |
| `configuredworkflows` | `nodes[].agentConfig.*` | — | 不修改（配置/实例化仍走全量节点图） |

**写入方式**：沿用接续服务的字段级 CAS（`controllerId` 旧值防并发）与 `arrayFilters`，为每个映射增加 `modeId` / `modelId` 路径写入；整组 `agentConfig` 的物化规则见 §5.8。

### 4.2 缓存

| 缓存 | 变化 | 说明 |
|------|------|------|
| `invalidateWorkflowInstanceCache(instanceId)` | 不变 | 接续成功后失效实例缓存 |
| Apollo normalized cache | 无新 key | `GET_ACP_SERVER_OPTIONS(controllerId, acpServerType)` 天然按变量分桶；同一 Harness 的批量工具条与节点行复用同一份结果 |
| Redis | 无变更 | 不新增缓存键与 TTL |

### 4.3 前端状态模型

| 状态 | 归属 | 生命周期 | 说明 |
|------|------|----------|------|
| `EditableNode._uid` | 节点草稿 | 与节点同寿命 | 客户端稳定标识；`createEmptyNode` / 模板/配置转换时生成；提交映射显式剔除 |
| `collapsed: Set<uid>` | `WorkflowGraphEditor` | 编辑器实例 | 默认全部折叠；新增节点不入集合（默认展开）；`resetKey` 变更时重置 |
| `draftNodes` + `draftSourceKey` | 实例化弹窗 | 弹窗实例 | `draftSourceKey = source:sourceId`；仅 key 变化时重载，保证往返不丢修改 |
| `autoFilledNameRef` | 实例化弹窗 | 弹窗实例 | 记录最近一次自动填充的名称，用于区分「用户手输」与「自动填充」 |
| `userTouchedWorktreeRef` | 实例化弹窗 | 单次打开 | 打开时先重置再计算默认值，避免跨次污染 |
| 批量选择（Harness/Mode/Model + 仅未配置） | 批量工具条 | 组件实例 | 不进入提交载荷之外的持久层 |
| `mappings: Record<nodeId, Triple>` | 接续弹窗 | 弹窗实例 | 行默认值来自实例节点原值；提交为完整三元组 |

## 5. 技术设计

### 5.1 实例化弹窗的来源分流状态机

```mermaid
stateDiagram-v2
    [*] --> Target
    Target --> QuickSummary: 来源=CONFIGURED 且已选工作流
    Target --> Step2: 来源=TEMPLATE/BLANK 且校验通过
    QuickSummary --> QuickSummary: 快速覆盖 / 高级微调 / Worktree 切换
    QuickSummary --> [*]: 立即实例化
    Step2 --> Target: 上一步（保留 draftNodes）
    Step2 --> [*]: 确认实例化
    QuickSummary --> Step2: 展开高级微调（同一草稿）
    Step2 --> QuickSummary: 收起高级微调（来源=CONFIGURED）
```

设计要点：

- **分流判据**：`source === 'CONFIGURED'` 走单步「目标 + 摘要」；`TEMPLATE` / `BLANK` 保留两步。判据只看来源，不看节点数，避免同一来源出现两套心智。
- **草稿幂等加载**：`ensureDraft()` 仅当 `draftSourceKey` 与当前 `source:sourceId` 不一致时按来源派生节点；`goToConfig` / 进入摘要 / 提交前均调用。这样「上一步 → 下一步」不再重载，`source` 或 `sourceId` 真正变更时才重建。
- **高级微调**：`advancedOpen` 仅控制是否渲染 `WorkflowGraphEditor`，编辑的仍是同一份 `draftNodes`；收起不销毁草稿，提交统一读 `draftNodes`。
- **快速覆盖**：复用 §5.3 批量 patch 引擎，作用于本次全部 AI 节点；覆盖结果只影响 `draftNodes`，不写回已配置工作流。
- **提交**：沿用 `INSTANTIATE_WORKFLOW` 的 `input.nodes`（`toConfiguredNodeInput` 全量映射），服务端校验与快照逻辑零变更；`CONFIGURED` 同时携带 `configuredWorkflowId` 仅用于来源校验与租户工作区继承。

### 5.2 摘要模型

纯函数 `summarizeNodes(nodes, options)` 输出：

| 字段 | 含义 | 用途 |
|------|------|------|
| `total` | 节点总数 | 摘要首行 |
| `byType` | HUMAN / AI / FLAG 数量 | 类型分布 |
| `harnessGroups` | `{acpServerType, modeId, modelId, count}[]` | 汇总「各节点所用 Harness/模型」 |
| `missingHarness` | 未配置 Harness 的 AI 节点名 | 阻断提示 + 快速覆盖引导 |
| `unavailableHarness` | Harness 不在当前控制器能力清单内的节点 | 离线/换机场景显式提示 |
| `worktreeRequired` | `requiresWorktree && initNewWorktree` 的节点数与名称 | 对应服务端 `needsWorktree` 判定口径 |
| `blockedReason` | 首个阻断原因（缺 Harness / 非 Git / 名称超长 / 无工作区） | 主按钮禁用原因 |

摘要使用 `useMemo` 按 `draftNodes` 派生；不额外发起网络请求（`homeOverview` 已返回已配置工作流节点与 `agentConfig`）。

### 5.3 批量应用 Agent 配置引擎

```mermaid
flowchart LR
    A[用户选择 Harness] --> B{Mode/Model 选项探测}
    B -->|探测完成| C[选择 Mode/Model]
    C --> D{仅填充未配置?}
    D -->|是| E[目标 = AI 且无 acpServerType]
    D -->|否| F[目标 = 全部 AI]
    E --> G[逐节点生成新 agentConfig]
    F --> G
    G --> H[保留 initNewWorktree / 其他节点字段]
    H --> I[返回 nodes + affectedCount]
    I --> J[界面提示覆盖 N 个节点]
```

纯函数契约：

```ts
type AgentConfigSelection = { acpServerType: string; modeId: string; modelId: string }

applyAgentConfigBatch(
  nodes: EditableNode[],
  selection: AgentConfigSelection,
  options: { onlyUnconfigured: boolean },
): { nodes: EditableNode[]; affectedCount: number }
```

规则：

1. 目标集合只含 `type === 'AI'`；`onlyUnconfigured` 时再过滤 `!agentConfig?.acpServerType`。
2. 新 `agentConfig = { ...selection, initNewWorktree: node.agentConfig?.initNewWorktree ?? false }`；不为不存在的配置凭空开启 Worktree。
3. 人类/旗帜节点与非目标字段（提示词、阶段、依赖、会话行为、`sortOrder`）原样保留。
4. 返回新数组与新对象（不可变更新），不修改入参。
5. `affectedCount === 0` 时界面提示「没有需要填充的 AI 节点」，不产生写入。

单节点与批量的 Harness 切换统一走同一 patch 规则：`{ acpServerType: next, modeId: '', modelId: '' }`，从机制上消除跨 Harness 残留（决策 D4）。

### 5.4 Agent 配置字段与选项探测

- 将选项探测（`GET_ACP_SERVER_OPTIONS` + `REFRESH_ACP_SERVER_OPTIONS`）抽为 `useAcpServerOptions(controllerId, acpServerType)`：返回 `{ modes, models, probing, refreshing, refresh }`。
- `AgentConfigFields` 在「Agent 配置」标题行右侧渲染「刷新选项」，下方字段网格只放 3 个控件（Harness / Mode / Model），`grid-cols-1 sm:grid-cols-3`，修复第四个子项掉行问题；`Mode` / `Model` 在无探测结果时退化为文本输入（保持「留空由会话内切换」语义）。
- 批量工具条同样使用该 hook：只有选中 Harness 后才发起探测；未选时禁用 Mode/Model。
- 选项结果的复用依赖 Apollo 变量级缓存与请求去重；同一 `controllerId + acpServerType` 的多个节点共享结果，避免逐节点重复拉起空实例。
- 刷新失败保持既有提示「刷新失败，可重试」，不阻断其他字段编辑。

### 5.5 节点稳定标识与折叠模型

- `EditableNode` 增加客户端字段 `_uid: string`：`createEmptyNode`、`templateNodeToEditable`、`configuredNodeToEditable` 生成；优先 `crypto.randomUUID()`，环境缺失时退化为模块级单调计数器（如 `uid-<n>`）。
- `_uid` 只服务 UI：`toNodeInput` / `toConfiguredNodeInput` 是显式字段映射，不会把 `_uid` 提交到服务端。
- `WorkflowGraphEditor` 使用 `_uid` 作为 React `key`、dnd-kit `id` 与 `collapsed` 集合键；拖拽结束按 `_uid` 定位源/目标索引后 `arrayMove` 并重写 `sortOrder`。
- 折叠态生命周期：
  - 初次挂载默认全部折叠；
  - `addNode()` 不入 `collapsed`（新节点默认展开）；
  - 删除节点时移除其 `_uid`；
  - 外部替换节点图（切换模板/来源）通过 `resetKey` 显式重置为「全部折叠」；
  - 「全部展开」清空集合，「全部折叠」写入全部 `_uid`。
- 折叠体：标题行保留节点名称/类型与 AI 节点 `Harness · Model` 摘要；`AgentConfigFields` 与 `SessionBehaviorFields` 均移入展开体，消除「卡片内嵌两张带描边卡片」的套娃，符合 `ui-ux-standards.md` §6 禁令。
- 只读模式：折叠按钮可用（查看属读操作），所有输入、类型切换、删除、拖拽手柄保持禁用；只读模板无 `agentConfig`，摘要显示「模板不含 Agent 配置」而非伪造值。

### 5.6 实例化弹窗的自动命名与默认值

- **自动命名**：选择来源对象时计算 `nextName`；仅当当前 `name` 为空或等于 `autoFilledNameRef.current` 时才写入，随后更新 ref。用户手输后 `name !== autoFilledNameRef.current`，后续切换来源不再覆盖；清空输入则视为可再次自动填充。
- **Worktree 默认值**：打开弹窗时先 `userTouchedWorktreeRef.current = false`，再按当前 Git 探测结果计算默认勾选；Git 探测延迟返回的补充 effect 仅在 `!userTouched` 时置为勾选。用户手动操作后置 `touched=true`，本次打开内不再被自动改写。
- **名称校验**：`lib/workflow-name.ts` 单源导出 `WORKFLOW_NAME_MAX_LENGTH = 64` 与 `validateWorkflowName(name)`（trim 后 1~64，文案与实例详情页统一）；实例化弹窗与 `WorkflowInstancePage` 共用，避免两套口径。
- **错误呈现**：沿用弹窗内 `bg-destructive/10` 提示条；首个阻断原因置于摘要区或按钮旁，提交前统一 `validateConfiguredNodes`。

### 5.7 配置工作流弹窗的控制器体验

- **默认控制器**：新建且在线控制器恰好 1 台时自动选中；0 台或 ≥2 台保持未选/手选，避免误绑。
- **离线绑定态**：编辑模式下把已绑定控制器并入选项（标注「离线」并展示当前绑定状态），不再显示空白「选择控制器」；`boundControllerOffline` 时保存被阻止并提示「当前控制器已离线，请选择在线控制器」。
- **能力不兼容提示**：切换控制器后，以新控制器的能力清单比对每个 AI 节点的 `agentConfig.acpServerType`，列出不兼容节点；不静默清空用户配置，由批量工具条或逐节点改选。能力查询变量切换期间展示「正在获取能力清单」，避免用上一控制器结果误判。
- **关闭动画保护**：模板载入 effect 增加 `if (!open) return`，避免关闭过程中把 `nodes` 重置为空导致闪烁或误判。

### 5.8 离线接续的批量映射

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as 接续弹窗
    participant A as agent-api
    participant DB as MongoDB

    U->>W: 选择新控制器/工作区
    W->>A: GET_ACP_CAPABILITIES(controllerId)
    A-->>W: 可用 Harness 列表
    W->>W: 初始化每个未完成 AI 节点的三元组（原值可用则沿用）
    U->>W: 批量选择 Harness/Mode/Model 并应用
    W->>W: 覆盖全部未完成 AI 节点行（不可用 Harness 先清空）
    U->>W: 确认接续
    W->>A: continueWorkflowInstance(harnessMappings 含 modeId/modelId)
    A->>A: 校验覆盖完整 + Harness 能力 + Mode/Model 归一
    A->>DB: CAS 换绑 + 字段级 $set（含 modeId/modelId）
    A-->>W: 更新后的实例
    W->>W: 刷新实例与首页聚合
```

- **映射初始化**：每个未完成 AI 节点默认 `{ harness: 原值在能力内 ? 原值 : '', modeId: 原 Harness 保留 ? 原 modeId : '', modelId: 同理 }`；原 Harness 不可用时三元组整体清空并标记待改选。
- **批量应用**：与 §5.3 同引擎，作用于「全部未完成 AI 节点」；可选「仅填充未配置」按行内 Harness 是否为空判定。
- **提交完整性**：仍要求恰好覆盖全部未完成 AI 节点，任一节点缺 Harness 时「确认接续」禁用并提示具体节点。
- **服务端写入物化**：为兼容存量实例节点 `agentConfig` 可能为 `null` 的情况，写入前按「实例快照 → 已配置工作流同 `nodeKey` 回退 → 默认值」解析基础配置，再合并 `acpServerType` / `modeId` / `modelId`，避免只写子路径导致 `initNewWorktree` 等字段丢失；整组 `agentConfig` 随 CAS 一次写入。
- **并发与失败**：沿用 `controllerId` 旧值 CAS 与 `modifiedCount === 0` 的并发拒绝；Worktree 创建失败仍按既有回滚路径处理，映射写入不产生半更新。

### 5.9 只读模板与全部展开/折叠

- `TemplateEditorDialog` 维持 `readOnly` 只读语义；`WorkflowGraphEditor` 不再因 `readOnly` 禁用折叠，只在写操作控件上禁用。
- 编辑器顶部工具栏（与「添加节点」同区）提供「全部展开 / 全部折叠」；只读模式下「添加节点」不渲染。
- 折叠/展开是纯 UI 状态，不触发 `onNodesChange`，因此只读模式不会产生任何提交副作用。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| D1 实例化流程 | 三来源统一单步 | 按来源分流（CONFIGURED 单步 / 其他两步） | **B** | 已配置工作流已完成图校验，可安全直达；模板/空白仍需确认节点图，保留两步心智 |
| D2 单步界面的微调能力 | 只读摘要，微调另开弹窗 | 摘要 + 可展开同草稿编辑器 | **B** | 避免跳转与草稿割裂；展开/收起不丢修改 |
| D3 批量应用实现 | 复制某个节点的 Agent 配置 | 显式选择三元组 + 目标集合 patch | **B** | 支持「仅填充未配置」；不依赖某个「样板节点」；语义可测 |
| D4 切换 Harness | 保留 Mode/Model | 原子清空 Mode/Model | **B** | 跨 Harness 枚举不通用，保留即产生无效组合；清空是唯一一致语义 |
| D5 节点稳定标识 | 继续用 `nodeKey` / 索引 | 客户端 `_uid` | **B** | `nodeKey` 可编辑且会话中可能为空，索引随增删变化；两者都会导致折叠/焦点串位 |
| D6 服务端 Mode/Model 校验 | 校验属于所选 Harness | 仅做长度与归一 | **B** | 能力清单只在会话 `session/new` 时可得，服务端无持久化权威清单；强校验需引入新探测链路，超出本需求 |
| D7 接续契约语义 | `modeId/modelId` 必填 | 可选三态（缺省保留 / null 清空 / 值覆盖） | **B** | 旧客户端零回归；新 UI 显式提交当前行值，行为可预期 |
| D8 折叠体内容 | Agent 配置常驻、仅收会话行为 | Agent 配置与会话行为均收进折叠体，标题行摘要 | **B** | 实现「真折叠」，消除多层卡片；摘要仍能一眼看到 Harness/模型 |
| D9 只读折叠 | 只读即全禁用 | 只读允许展开/折叠 | **B** | 查看不等于编辑；折叠是读操作，禁用违背「可查看」目标 |
| D10 名称上限单源 | 各弹窗各写常量 | 共享常量与校验函数 | **B** | 与服务端 1~64 同口径，避免多处漂移 |
| D11 能力查询时序 | 切换控制器即用旧数据渲染 | 以查询变量回读为准，切换期展示探测中 | **B** | 避免上一控制器能力清单造成误判与错误阻断 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `GET_ACP_CAPABILITIES` / `GET_ACP_SERVER_OPTIONS` / `REFRESH_ACP_SERVER_OPTIONS` | 批量工具条与单节点字段共用；探测依赖控制器拉起空实例，可能较慢 |
| 依赖 | `@dnd-kit`、Apollo Client v4、React 19 | 沿用现有技术栈，不引入新依赖 |
| 依赖 | 既有 `resolveWorkspaceDefaultBranch` / `createWorkflowWorktree` | 接续 Worktree 行为不变 |
| 约束 | 契约先行 | 先更新 `contracts/workflow.graphql` 与服务端镜像，再 `graphql:check` / `codegen` |
| 约束 | 服务端仍以提交节点图为唯一事实源 | 一步直达不改变实例化校验与快照语义 |
| 约束 | UI/UX 规范 | 无 `<12px`、禁卡片套卡片、中文文案、语义 token、窄屏 `grid-cols-1` + `min-w-0` |
| 约束 | 日志规范 | 前端走 `src/lib/logger.ts`；服务端 pino `logger.<level>(obj, msg)`，错误进 `err` |
| 约束 | 无数据迁移 | 不新增字段/索引，存量实例与配置直接可用 |

## 7. 项目结构

仅展示模块级落点与职责，具体文件级改动由下游「实现方案」节点给出。

```
z-agent-gear/
├── contracts/
│   └── workflow.graphql                    # NodeHarnessMappingInput 扩展（唯一契约变更）
├── apps/agent-web/src/
│   ├── components/workflow/
│   │   ├── WorkflowGraphEditor.tsx         # 稳定标识、折叠模型、只读可展开、批量工具条挂载
│   │   ├── InstantiateWorkflowDialog.tsx   # 三来源分流、摘要、快速覆盖、高级微调、状态修复
│   │   ├── ConfigureWorkflowDialog.tsx     # 默认控制器、离线态、不兼容提示、关闭保护
│   │   ├── ConfigureRepoWorkflowDialog.tsx # 批量工具条接入
│   │   ├── ContinueWorkflowDialog.tsx      # 批量映射、三元组行、契约字段提交
│   │   ├── TemplateEditorDialog.tsx        # 只读查看（复用编辑器能力）
│   │   ├── template-validation.ts          # _uid、批量 patch、摘要、名称校验等纯函数
│   │   └── EditInstanceNodeDialog.tsx      # 复用修正后的单节点 Agent 配置字段
│   ├── lib/
│   │   └── workflow-name.ts                # 名称上限与校验单源
│   └── pages/
│       └── WorkflowInstancePage.tsx        # 复用共享名称校验
└── servers/agent-api/src/
    ├── graphql/schemas/workflow.ts         # input 镜像
    └── services/workflow/continuation.ts   # 三态归一、完整 agentConfig 物化、CAS 写入
```

## 8. 非功能需求

### 8.1 性能

- 摘要、批量 patch、折叠集合更新均为 `O(n)` 内存操作，不产生网络请求；常见规模（≤ 30 节点）无可见卡顿。
- 选项探测按 `controllerId + acpServerType` 复用 Apollo 缓存与请求去重；批量工具条只在选中 Harness 后探测，避免页面打开即拉起多个空实例。
- 接续批量写入仍为单次 `updateOne`（多 `arrayFilters`），不产生逐节点往返。
- 不新增轮询；`homeOverview` 仍由 `MainLayout` 单点驱动。

### 8.2 安全

- 无新接口/新权限；接续沿用实例归属、控制器归属与在线、工作区归属、Harness 能力四重校验。
- 批量应用只作用于当前草稿或当前实例的未完成 AI 节点，不跨实例/租户；服务端仍以 `actorFilter` 限定。
- `modeId` / `modelId` 做 trim 与长度上限校验，避免超长字符串进入日志与存储。
- 日志与错误文案不回显提示词、凭据或完整请求体；错误对象进 `err` 字段。

### 8.3 可观测性

- 前端：复用 `src/lib/logger.ts`，仅在开发/显式日志级别下记录批量应用节点数、来源切换、接续提交等事件，不打印节点提示词。
- 服务端：接续成功可在既有 `workflow-continuation` child logger 上增加 `debug` 级别事件（字段：`instanceId`、`nodeCount`、`hasModeModelOverride`），不新增 span；高频路径不逐节点开 span。
- 失败路径沿用既有错误文案冒泡（如并发接续、能力不支持），便于用户自助与排障。

### 8.4 兼容性与可访问性

- 旧客户端接续请求保持原行为（仅 Harness 覆盖，Mode/Model 不变）。
- 存量实例、已配置工作流、模板无需迁移；`agentConfig` 为 `null` 的 legacy 节点按 §5.8 回退物化。
- 只读、编辑、浅色/暗色、桌面/窄屏均可用；只读模板不再出现「折叠按钮禁用」的无响应控件。
- 所有交互文案为简体中文；`Harness`、`Mode`、`Model`、`Worktree` 保持标准写法。

## 9. 验收标准（方案级）

- [ ] 技术方案评审通过（流程分流、批量引擎、`_uid` 折叠模型、接续三态语义）。
- [ ] 契约评审通过：`NodeHarnessMappingInput` 扩展与三态语义获得确认。
- [ ] 领域模型影响已确认（无影响，理由见 §1.4）。
- [ ] GraphQL Schema 镜像与 Codegen 通过（`graphql:check`）。
- [ ] 下游「实现方案」可依据 §3 / §5 直接拆解任务与测试矩阵，无需回补设计缺口。

## 10. 相关文档

- 关联 PRD：[`docs/product/draft/20261211-workflow-instantiate-batch-config.md`](../../product/draft/20261211-workflow-instantiate-batch-config.md)
- 关联契约：[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)
- 领域模型：[`docs/knowledges/domain/60-工作流/00-上下文概览.md`](../../knowledges/domain/60-工作流/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/60-工作流/01-聚合与实体.md)
- 既有接续技术提案：[`20261114-feat-workflow-instance-continuation.md`](20261114-feat-workflow-instance-continuation.md)
- 前端规范：[`docs/engineering/frontend-rules.md`](../../engineering/frontend-rules.md)、[`ui-ux-standards.md`](../../engineering/ui-ux-standards.md)
- 通用规范：[`docs/engineering/common-rules.md`](../../engineering/common-rules.md)
