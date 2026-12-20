---
description: 工作流配置编辑与优先执行模式技术提案（Issue #854）：项目来源已配置工作流可编辑且来源字段不可变，已配置工作流新增 preferredIsolationMode 并在实例化时按控制器能力自动解析子工作隔离/普通共享模式
type: Permanent
---

# 工作流配置编辑与优先执行模式 - 技术提案

**功能名称**: 工作流配置编辑与优先执行模式
**关联 PRD**: [[../../product/draft/20261219-workflow-config-edit-and-isolation-preference.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-19
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261219-workflow-config-edit-and-isolation-preference`
**领域模型影响**: 更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/E0-资源进程域/00-上下文概览.md`、`docs/knowledges/domain/E0-资源进程域/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`（随本方案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

Issue #854 包含两个相邻的工作流配置优化需求：

1. **项目来源已配置工作流不可编辑**：项目来源已配置工作流在云电脑/本地控制器配置页的「仓库工作流」区块只展示删除入口；设置中心虽提供通用编辑入口，但编辑弹窗按平台模板来源语义设计（可切换控制器、未展示/保护项目来源信息），无法正确表达项目来源工作流的固定归属。用户只能删除重建，成本高且破坏来源追溯。
2. **执行模式无法按控制器能力自适应**：`ConfiguredWorkflow` 目前不持有任何执行模式偏好；实例化时由用户每次在 `SUB_WORKER` / `SHARED` 之间选择，客户端默认按控制器类型（云容器 `SUB_WORKER`、其他 `SHARED`）预选。控制器不支持资源进程域隔离时，选择 `SUB_WORKER` 会在首个运行会话前降级为 `DEGRADED`，用户不得不自行判断控制器能力。需求希望已配置工作流可声明「子工作隔离模式优先」，实例化时若控制器支持则进入 `SUB_WORKER`，不支持则直接使用 `SHARED`。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 项目来源已配置工作流可编辑 | 通过既有 `updateConfiguredWorkflow` 更新名称、节点图与优先执行模式；项目来源字段与控制器不可变；既有实例不受影响 |
| G2 | 已配置工作流持有优先执行模式 | `ConfiguredWorkflow.preferredIsolationMode` 支持 `SUB_WORKER_PREFERRED` / `SHARED`，新建默认 `SUB_WORKER_PREFERRED`，存量缺失按默认归一 |
| G3 | 实例化按能力自动解析 | 用户手动实例化 `CONFIGURED` 来源且未显式指定 `isolationMode` 时，`SUB_WORKER_PREFERRED` 按目标控制器 `resourceScopeCapabilities.supported === true` 解析为 `SUB_WORKER`，否则 `SHARED`；`SHARED` 恒为共享；显式 `isolationMode` 优先级最高 |
| G4 | 前后端体验一致且兼容 | 云电脑/本地控制器「仓库工作流」区块与设置中心均可编辑项目来源配置；实例化弹窗自动预选并说明；自动化与会话派生流程口径零变化 |

### 1.3 范围

**在范围**

- `ConfiguredWorkflow` 聚合新增配置级优先执行模式字段及读写契约。
- 已配置工作流更新（平台来源与项目来源）语义完善：项目来源编辑保持来源字段与控制器固定，复用全量节点图校验与 Agent 能力校验。
- 实例化时（仅 `creationOrigin=USER` 且 `source=CONFIGURED`、未显式传入 `isolationMode`）按优先执行模式与目标控制器能力解析实际隔离模式。
- 前端编辑入口与编辑弹窗适配（项目来源固定归属、只读来源信息、优先执行模式选择），实例化弹窗自动预选与说明文案。
- 领域模型同步更新。

**不在范围**

- 平台模板、空白创建来源的实例化默认执行模式规则（维持既有 `resolveDefaultIsolationMode` 口径）。
- 自动化触发（`AUTOMATION`）与会话内派生（`SESSION`）的工作流创建/继承规则（维持 Issue #829 口径）。
- `ResourceScope` 聚合结构、状态机、控制器 `scope:*` 协议与 agent-gear 执行侧实现。
- 项目模板扫描协议、仓库模板文件编辑或回写、重新扫描。
- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        UI1["控制器配置页 · 仓库工作流区块<br/>RepoWorkflowSection"]
        UI2["设置中心 · 已配置工作流"]
        UI3["配置/编辑已配置工作流弹窗"]
        UI4["实例化工作流弹窗"]
        LIB["执行模式展示与能力判定工具"]
        UI1 --> UI3
        UI2 --> UI3
        UI4 --> LIB
    end

    subgraph API["agent-api（GraphQL + 服务层）"]
        GQL["GraphQL 契约 / resolvers<br/>contracts/workflow.graphql"]
        CWS["ConfiguredWorkflowService<br/>configure / configureFromRepo / update"]
        WIS["WorkflowInstanceService<br/>instantiate"]
        RSP["ResourceScopeService<br/>resolveRootForCreation"]
        CAP["Workflow capability<br/>getAvailableServerTypes"]
        GQL --> CWS
        GQL --> WIS
        WIS --> RSP
        CWS --> CAP
    end

    subgraph Data["MongoDB"]
        CFG[("configuredworkflows<br/>+ preferredIsolationMode")]
        INST[("workflowinstances<br/>isolationMode")]
        CTRL[("controllers<br/>resourceScopeCapabilities")]
        SCOPE[("resourcescopes")]
    end

    UI1 -->|"GraphQL query/mutation"| GQL
    UI2 -->|"GraphQL query/mutation"| GQL
    UI3 -->|"configureRepoWorkflow / configureWorkflow / updateConfiguredWorkflow"| GQL
    UI4 -->|"instantiateWorkflow"| GQL
    CWS --> CFG
    WIS --> INST
    WIS --> CFG
    RSP --> CTRL
    RSP --> SCOPE
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React + TypeScript + Apollo Client | 编辑入口、来源只读展示、优先执行模式选择、实例化自动预选与提示；沿用既有弹窗与表单校验模式 |
| 后端 | Node.js 24+ + TypeScript + Express + GraphQL-Yoga | `agent-api` 负责已配置工作流读写与实例化模式解析；沿用服务层校验与工作区/租户隔离 |
| 数据 | MongoDB（Mongoose） | `configuredworkflows` 追加字段；`workflowinstances` / `resourcescopes` 结构不改；`controllers.resourceScopeCapabilities` 复用 |
| 缓存 / 通道 | Redis 既有能力缓存 | 不新增缓存键、频道、事件或内部 REST 接口 |

### 2.3 模块划分

```mermaid
graph LR
    subgraph 契约
        C1["workflow.graphql 增量<br/>枚举/字段/输入/语义注释"]
    end
    subgraph 后端
        M1["ConfiguredWorkflowService<br/>配置持久化、来源不可变约束、校验"]
        M2["WorkflowInstanceService<br/>实例化模式解析"]
        M3["ResourceScopeService<br/>根创建判定（既有能力入口）"]
        M4["GraphQL resolver / mapper<br/>字段读写与归一"]
    end
    subgraph 前端
        F1["仓库工作流区块与设置中心<br/>编辑入口"]
        F2["配置/编辑弹窗<br/>来源只读、控制器固定、优先执行模式"]
        F3["实例化弹窗<br/>自动预选与说明"]
        F4["GraphQL 文档与类型"]
  end
    C1 --> M4
    M4 --> M1
    M4 --> M2
    M2 --> M3
    F4 --> F1
    F4 --> F2
    F4 --> F3
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层（`contracts/workflow.graphql` 及 schema 镜像） | 定义优先执行模式枚举、`ConfiguredWorkflow` 读字段、配置/编辑/项目配置入参字段与实例化解析语义注释 | 追加式变更，无 Breaking Change；读侧归一非空 |
| `ConfiguredWorkflowService` | 读写 `preferredIsolationMode`；项目来源更新时保持来源字段并禁止变更 `controllerId`；统一名称/节点归一、完整图校验与 Agent 能力校验 | 写入口单一（`agent-api`）；`assertWorkspaceWritable`；既有校验复用不造第二套 |
| `WorkflowInstanceService` + `ResourceScopeService` | 在 `instantiate` 中按「显式入参 > 已配置工作流优先模式 > 既有默认」顺序解析隔离模式；`SUB_WORKER_PREFERRED` 需读取目标控制器能力并决定是否创建根作用域 | 仅 `USER + CONFIGURED + 未显式指定` 走偏好解析；`SESSION`/`AUTOMATION` 不变；解析结果落 `WorkflowInstance.isolationMode` |
| `agent-web` 工作流配置与实例化界面 | 项目来源条目提供编辑入口；编辑弹窗展示来源信息并固定控制器/工作目录；新增优先执行模式选择；实例化弹窗根据已配置工作流偏好与控制器能力自动预选并说明 | 复用既有图编辑器与节点校验；展示文案单一来源；手动切换不写回配置 |
| 领域模型知识库 | 同步 `ConfiguredWorkflow` 新字段、项目来源编辑规则、实例化模式解析口径与相关不变量 | 与方案同一 PR；与契约/代码事实一致 |

## 3. API 契约设计

### 3.1 GraphQL 契约增量（`contracts/workflow.graphql`）

```graphql
# 已配置工作流优先执行模式（配置级默认偏好，非实例最终模式）
enum WorkflowIsolationPreference {
  # 子工作隔离模式优先：实例化时控制器支持则进入 SUB_WORKER，否则使用 SHARED
  SUB_WORKER_PREFERRED
  # 普通共享模式：实例化始终使用 SHARED
  SHARED
}

type ConfiguredWorkflow {
  # 追加字段：配置级优先执行模式；存量缺失记录读取归一为 SUB_WORKER_PREFERRED
  preferredIsolationMode: WorkflowIsolationPreference!
  # ...既有字段不变
}

input ConfigureWorkflowInput {
  # 追加可选字段：创建缺省 SUB_WORKER_PREFERRED；更新缺省/null 表示保持原值
  preferredIsolationMode: WorkflowIsolationPreference
  # ...既有字段不变
}

input ConfigureRepoWorkflowInput {
  # 追加可选字段：创建缺省 SUB_WORKER_PREFERRED
  preferredIsolationMode: WorkflowIsolationPreference
  # ...既有字段不变
}
```

#### 3.1.1 变更语义

| 接口 | 语义 |
|---|---|
| `configureWorkflow(templateId, input)` | 创建平台来源已配置工作流；`preferredIsolationMode` 缺省为 `SUB_WORKER_PREFERRED` |
| `configureRepoWorkflow(input)` | 创建项目来源已配置工作流；`preferredIsolationMode` 缺省为 `SUB_WORKER_PREFERRED`；来源字段由服务端按工作目录与文件名推导 |
| `updateConfiguredWorkflow(id, input)` | 更新名称、`controllerId`、全量节点图与 `preferredIsolationMode`（缺省/null 保持原值）；适用于 `PLATFORM` 与 `REPO` 来源。对 `REPO` 来源：**保持 `sourceKind/sourceRepoPath/sourceWorkingDirectoryId/sourceWorkspaceId` 不变**；输入 `controllerId` 必须等于原绑定控制器，否则拒绝且零副作用；不重新读取仓库文件；既有实例快照不变 |
| `instantiateWorkflow(input)` | `isolationMode` 仍为可选；仅 `creationOrigin=USER` 且 `source=CONFIGURED` 且未显式传入 `isolationMode`（`null`/缺省）时，按已配置工作流 `preferredIsolationMode` 与目标控制器 `resourceScopeCapabilities.supported` 解析；解析口径见 §3.1.2。`TEMPLATE`/`BLANK` 来源及显式传入 `isolationMode` 的行为不变 |
| `configuredWorkflows` / `configuredWorkflow` | 返回 `preferredIsolationMode`（读侧归一，非空） |

#### 3.1.2 实例化隔离模式解析矩阵

| 创建来源 | 来源 | 显式 `isolationMode` | 已配置工作流偏好 | 控制器支持能力 | 解析结果 |
|---|---|---|---|---|---|
| `USER` | `CONFIGURED` | `SUB_WORKER` / `SHARED` | 任意 | 任意 | 显式入参（既有行为） |
| `USER` | `CONFIGURED` | 未提供 / `null` | `SHARED` | 任意 | `SHARED`（不创建 `ResourceScope`） |
| `USER` | `CONFIGURED` | 未提供 / `null` | `SUB_WORKER_PREFERRED` | `supported === true` | `SUB_WORKER`（创建 `ResourceScope(status=NONE)`，后续既有流程初始化） |
| `USER` | `CONFIGURED` | 未提供 / `null` | `SUB_WORKER_PREFERRED` | 不支持 / 缺失 / `null` | `SHARED`（不创建 `ResourceScope`，不进入 `DEGRADED`） |
| `USER` | `TEMPLATE` / `BLANK` | 未提供 / `null` | 不适用 | 任意 | 既有 `resolveDefaultIsolationMode`（云容器 `SUB_WORKER`，其他 `SHARED`） |
| `SESSION` | 任意 | 任意 | 忽略 | 不适用 | 既有递归继承父会话 `resourceScopeId`；无父域则 `SHARED` |
| `AUTOMATION` | 任意 | 任意 | 忽略 | 不适用 | `SHARED`，不创建 `ResourceScope` |

> 说明：`SUB_WORKER_PREFERRED` 在能力不支持时直接解析为 `SHARED`，不是创建作用域后再降级；`DEGRADED` 仍用于「已选择/已创建 `SUB_WORKER` 后运行期初始化不可用或能力丢失」以及用户显式选择 `SUB_WORKER` 的场景。

### 3.2 内部接口与错误口径

- `ConfiguredWorkflowService.update` 对项目来源执行控制器不可变校验：
  - 错误文案（契约错误表同步）：`repo workflow controller cannot be changed`。
- 既有错误文案沿用：`已配置工作流不存在或无权限`、`invalid workflow name`、`控制器不存在或不属于当前用户`、`global workspace is read-only`、`控制器「<name>」的 Agent 能力信息不可用（可能离线），请确认控制器在线后重试`、图校验与 Agent 配置校验既有文案。
- `ResourceScopeService.resolveRootForCreation` 的输入契约扩展为可接收已解析的请求模式；控制器能力判定口径与既有 `Controller.resourceScopeCapabilities.supported === true` 单一来源一致。
- 不新增 Redis 事件、频道、内部 REST 端点或 MCP 工具契约；MCP 派生/自动化入口行为不变。

### 3.3 鉴权与多租户边界

- 编辑沿用 `actorFilter(userId)` + 租户/工作区作用域插件；`assertWorkspaceWritable` 在写路径最前拒绝只读工作区且零副作用。
- 项目来源字段（`sourceKind` / `sourceRepoPath` / `sourceWorkingDirectoryId` / `sourceWorkspaceId`）不在更新入参中，服务端不信任客户端来源声明；控制器不可变约束阻止跨控制器/跨工作目录改绑。
- 实例化解析读取目标控制器能力时按 `actorFilter(userId)` 限定归属，不跨租户/跨用户探测。
- 旧工作区/团队工作区权限口径不变；不新增权限点。

## 4. 数据模型

### 4.1 数据库设计

#### 集合：`configuredworkflows`（ConfiguredWorkflow）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `preferredIsolationMode` | String（枚举） | 默认 `SUB_WORKER_PREFERRED` | 配置级优先执行模式：`SUB_WORKER_PREFERRED` / `SHARED`；存量缺失（null/undefined）在读取侧归一为 `SUB_WORKER_PREFERRED`，无需数据迁移 |

- 既有字段不变；索引不变（不新增查询路径，`configuredWorkflows` 仍按既有条件读取）。
- 编辑项目来源工作流不修改 `sourceKind`、`sourceRepoPath`、`sourceWorkingDirectoryId`、`sourceWorkspaceId` 与 `controllerId`；实例化仍生成 `WorkflowInstance` 自身快照，不反写配置。
- `workflowinstances`、`resourcescopes`、`controllers` 字段与索引均不变；`WorkflowInstance.isolationMode` 继续记录创建时冻结的实际模式（`SUB_WORKER` / `SHARED`）。

### 4.2 缓存设计

- 不新增 Redis key；不改变 `acp:capability:<controllerId>` 缓存口径与 TTL。
- 资源进程域能力来自 `controllers.resourceScopeCapabilities`（`controller-api` 注册上报归一化字段），实例化时按目标控制器读取，不缓存解析结果；能力变化后下一次实例化自然按最新值解析。

## 5. 技术实现方案

### 5.1 核心流程

#### 流程 A：编辑项目来源已配置工作流

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web（仓库工作流/设置中心）
    participant A as agent-api（configuredWorkflowService）
    participant C as Controller 能力
    participant D as MongoDB

    U->>W: 点击项目来源已配置工作流的「编辑」
    W->>W: 以已保存快照预填名称、节点图、优先执行模式
    W->>W: 来源路径/工作目录只读展示，控制器固定不可切换
    U->>W: 修改并保存
    W->>A: updateConfiguredWorkflow(id, { name, controllerId(原值), nodes, preferredIsolationMode })
    A->>D: 校验归属、工作区可写、已配置工作流存在
    alt sourceKind=REPO 且 controllerId 不等于原值
        A-->>W: repo workflow controller cannot be changed（零副作用）
    else 合法请求
        A->>C: 控制器归属 + Agent 能力列表校验
        A->>A: 名称归一、节点归一、完整图校验、Agent 配置校验
        A->>D: 更新 name/controllerId(原值)/nodes/preferredIsolationMode
        D-->>A: 更新后的 ConfiguredWorkflow
        A-->>W: 返回配置（来源字段保持不变）
        W-->>U: 刷新列表并提示更新成功
    end
```

#### 流程 B：优先执行模式在实例化时的解析

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web（实例化弹窗）
    participant A as agent-api（workflowInstanceService）
    participant R as ResourceScopeService
    participant D as MongoDB

    U->>W: 选择已配置工作流与目标控制器/工作目录
    W->>W: 读取已配置工作流 preferredIsolationMode 与控制器能力
    W-->>U: 自动预选执行模式并展示原因/说明
    U->>W: 可手动切换执行模式后提交（或保留自动预选）
    W->>A: instantiateWorkflow(input)
    A->>D: 读取已配置工作流与目标控制器能力
    alt 显式传入 isolationMode
        A->>A: 使用显式值（既有语义）
    else USER + CONFIGURED 且未显式传入
        A->>A: 按 preferredIsolationMode + resourceScopeCapabilities.supported 解析
    else 其他来源
        A->>A: 按既有默认规则解析
    end
    A->>R: resolveRootForCreation(解析后的 isolationMode)
    alt SHARED
        R-->>A: 无资源进程域（resourceScopeId=null, isolationMode=SHARED）
    else SUB_WORKER
        R->>D: 创建 ResourceScope(status=NONE)
        R-->>A: OWNED root + SUB_WORKER
    end
    A->>D: 落 WorkflowInstance（isolationMode=实际模式）
    A-->>W: 返回实例
    W-->>U: 进入实例详情（显示实际执行模式）
```

### 5.2 关键设计要点

1. **偏好字段单一写入口与读侧归一**：`preferredIsolationMode` 仅由 `agent-api` 的已配置工作流服务写入；存量记录缺省时读侧归一为 `SUB_WORKER_PREFERRED`，保证旧数据即时可用且不要求迁移。创建接口缺省写入默认值，更新接口缺省/null 保持原值，避免旧客户端误重置配置。
2. **项目来源编辑约束**：更新路径识别 `sourceKind=REPO` 后保持来源字段不可写、`controllerId` 不可变；节点图仍走既有完整图校验与控制器 Agent 能力校验，确保编辑与配置新建同口径。设置中心与控制器配置页共用同一编辑弹窗能力，按 `sourceKind` 切换来源展示与控制器可编辑性，不维护两套编辑器。
3. **实例化解析优先级**：显式 `isolationMode` 始终最高优先级（保持既有 API 语义与本次实例手动覆盖能力）；未显式指定时仅对 `USER + CONFIGURED` 应用已配置偏好；`TEMPLATE`/`BLANK`、`SESSION`、`AUTOMATION` 口径全部不变。
4. **能力判定时点与降级区分**：`SUB_WORKER_PREFERRED` 的控制器能力判定发生在实例化解析阶段，支持则创建 `ResourceScope(status=NONE)` 交由既有初始化流程；不支持则直接 `SHARED` 且不建作用域文档。运行期能力丢失或初始化失败仍走既有 `DEGRADED` 语义；用户本次显式选择 `SUB_WORKER` 也保持既有降级行为。
5. **前端自动预选与手动覆盖**：实例化弹窗按已配置偏好与控制器能力计算预选值，监听来源/配置/能力变化并在用户未手动切换时更新；手动切换仅影响本次提交值，不写回已配置工作流；说明文案统一由前端展示工具生成，避免各组件各自拼接。
6. **向后兼容**：显式执行模式、平台模板/空白创建、既有实例、自动化与派生流程均零变更；存量已配置工作流按默认偏好生效，在云容器支持能力的控制器上与既有默认结果一致，在不支持能力的控制器上直接使用普通共享模式。

### 5.3 可观测性

- 沿用既有结构化日志与追踪口径：实例化时如发生偏好解析或能力回退，记录 `isolationMode` 解析结果与来源（显式/已配置偏好/既有默认）相关结构化字段（不含敏感信息），不新增高频日志。
- 不新增 span 或指标通道；复用 `agent-api` 工作流实例化既有日志上下文（`userId`/`tenantId`/`workspaceId`/`controllerId`）。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 偏好数据形态 | 布尔 `preferSubWorker` | 枚举 `WorkflowIsolationPreference` | 枚举 `SUB_WORKER_PREFERRED` / `SHARED` | 语义明确、可扩展后续模式，避免布尔难以表达默认共享与未来取值 |
| 默认值策略 | 默认 `SHARED` | 默认 `SUB_WORKER_PREFERRED` | 默认 `SUB_WORKER_PREFERRED` | 与既有云容器默认子工作隔离及本地不支持自动共享的行为兼容；存量缺失读取归一 |
| 能力判定时点 | 配置保存时固化能力结果 | 实例化时实时判定 | 实例化时实时判定 | 控制器可升级/更换能力上报；同一配置在能力变化后应自动适配 |
| 偏好不支持时的结果 | 创建作用域后 `DEGRADED` | 直接解析为 `SHARED` 不建作用域 | 直接 `SHARED` | 产品要求「不支持则使用普通共享模式」，避免无意义降级状态；`DEGRADED` 保留给运行期异常/显式选择 |
| 显式入参与偏好优先级 | 偏好强制覆盖入参 | 显式入参优先 | 显式入参优先 | 保持既有 API 语义，支持用户为单次实例手动切换，不破坏现有调用方 |
| 项目来源编辑接口 | 新增 `updateRepoWorkflow` 变更 | 复用 `updateConfiguredWorkflow` + 来源不可变约束 | 复用既有变更 | 契约增量最小、前后端复用现有更新链路；服务端强制来源/控制器不可变 |
| 项目来源编辑界面 | 单独维护编辑弹窗 | 复用既有编辑弹窗能力并适配来源 | 复用并适配 | 与设置中心统一体验，避免两套节点编辑器与校验逻辑漂移 |
| 自动化/会话派生 | 应用配置偏好 | 保持既有口径 | 保持既有口径 | 遵守 Issue #829 根所有者与递归继承不变量，避免派生流程越权新建进程域 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `Controller.resourceScopeCapabilities` 能力上报字段（Issue #829） | 实例化时判定 `supported === true`；缺失/null 视为不支持 |
| 依赖 | `ConfiguredWorkflow` 现有配置/编辑/项目配置链路与实例化校验 | 复用完整图校验、Agent 能力校验、工作区可写保护与归属查询 |
| 依赖 | 既有 `ResourceScopeService.resolveRootForCreation` 与进程域初始化流程 | 仅调整解析入参来源，不改变状态机与命令协议 |
| 约束 | 契约追加式变更，无 Breaking Change | 不改既有必填字段；`preferredIsolationMode` 读侧非空、入参可选 |
| 约束 | 项目来源编辑不可变字段 | `sourceKind` / `sourceRepoPath` / `sourceWorkingDirectoryId` / `sourceWorkspaceId` / `controllerId` 不可通过编辑修改 |
| 约束 | 多租户与工作区隔离 | 沿用 `actorFilter`、作用域插件与 `assertWorkspaceWritable`；不新增权限点 |
| 约束 | 文档与契约同步 | 契约先改；领域模型与方案同 PR 提交；实现细节与文件级改动由下游实现方案节点展开 |

## 7. 项目结构

仓库模块级结构（详至模块，不展开文件级改动，下游实现方案负责）：

```
z-agent-gear/
├── contracts/                 # workflow.graphql 契约增量（枚举/字段/输入/语义注释）
├── servers/agent-api/         # 已配置工作流服务、实例化模式解析、资源进程域解析接入、GraphQL schema/resolver 投影
├── apps/agent-web/            # 仓库工作流区块/设置中心编辑入口、配置与编辑弹窗、实例化弹窗自动预选与说明、GraphQL 文档与类型
├── docs/product/draft/        # 本功能 PRD
├── docs/engineering/proposals/# 本技术提案
└── docs/knowledges/domain/    # 工作流、资源进程域、术语表与上下文地图同步
```

## 8. 测试策略

仅描述质量验证维度，测试矩阵与用例清单由下游「实现方案」节点负责：

- **契约与静态检查**：GraphQL 契约与 schema 镜像一致，前端 codegen 与类型检查通过。
- **服务层单测**：优先执行模式解析矩阵（显式入参/偏好/能力/来源/创建来源组合）、项目来源更新不可变约束与校验分支、存量读侧归一。
- **API 集成测试**：配置/编辑/项目配置/实例化端到端落库与读模型一致；权限隔离与只读工作区零副作用；旧数据兼容路径。
- **前端组件与交互测试**：仓库工作流区块与设置中心编辑入口、项目来源编辑只读/固定控制器状态、优先执行模式选择、实例化自动预选与手动覆盖、异常提示与脏检查。
- **核心闭环验证**：仓库项目工作流「配置 → 编辑 → 实例化」主路径，以及「优先执行模式 + 控制器能力不同」下的实际实例模式与资源进程域创建结果。

## 9. 验收标准

- [ ] 技术方案评审通过，契约评审通过。
- [ ] `ConfiguredWorkflow.preferredIsolationMode` 与配置/编辑/项目配置入参契约落地并兼容存量数据。
- [ ] 项目来源已配置工作流可在控制器配置页与设置中心编辑，来源信息与控制器保持不变，既有实例不受影响。
- [ ] 实例化按 §3.1.2 解析矩阵正确落 `WorkflowInstance.isolationMode` 与 `ResourceScope`（支持→创建，`SHARED`/不支持→不创建）。
- [ ] 自动化与会话内派生流程执行模式口径零变化。
- [ ] 领域模型文档已同步更新（`docs/knowledges/domain/`）。
- [ ] 下游实现方案、实现与测试验收通过。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261219-workflow-config-edit-and-isolation-preference.md]]
- 关联契约：`contracts/workflow.graphql`、`contracts/resource-scope.graphql`
- 相关技术提案：[[20261214-feat-workflow-resource-scope.md]]（资源进程域与隔离模式）、[[20261107-feat-workflow-template-project-persistence.md]]（项目模板与已配置快照）、[[20261129-feat-local-controller-feature-parity.md]]（本地控制器项目工作流）
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/E0-资源进程域/00-上下文概览.md]]、[[../../knowledges/domain/E0-资源进程域/01-聚合与实体.md]]、[[../../knowledges/domain/01-通用语言-术语表.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
