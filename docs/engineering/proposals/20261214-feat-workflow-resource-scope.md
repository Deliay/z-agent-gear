---
description: 工作流资源管控（Issue #829）技术方案——工作流/工作组级子工作隔离进程域、递归继承、整体释放、轻量 Docker 染色代理、控制器能力降级与重启接管
type: Permanent
---

# 工作流资源管控（子工作隔离与整体回收） - 技术提案

**功能名称**: 工作流资源管控（Issue #829）
**关联 PRD**: [[../../product/draft/20261214-workflow-resource-scope.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-14
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261214-workflow-resource-scope`
**领域模型影响**: 新增 `docs/knowledges/domain/E0-资源进程域/`；更新 `docs/knowledges/domain/00-领域模型库-索引.md`、`02-上下文地图.md`、`01-通用语言-术语表.md`、`30-控制器/00-上下文概览.md`、`30-控制器/01-聚合与实体.md`、`40-云资源与Harness/00-上下文概览.md`、`50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`60-工作流/01-聚合与实体.md`、`70-模型网关/00-上下文概览.md`、`70-模型网关/01-聚合与实体.md`、`C0-工作群组/00-上下文概览.md`、`C0-工作群组/01-聚合与实体.md`（随本方案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

当前工作流/工作组运行在长生命周期的控制器（云电脑或本地 `agent-gear`）上，资源回收存在结构性缺口：

1. **会话级清理的边界错配**：单节点 `DONE` 关闭 ACP 会话时，现有 `AcpSpawner`/`PtyManager` 只按进程组（PGID）清理；AI 节点拉起的 `setsid` / `nohup` / 双 fork 后台服务脱离进程组，成为永久残留。
2. **容器/编排服务在会话进程树之外**：`docker run` / `docker compose` / `aspire start` 启动的容器、网络与匿名卷由宿主 `dockerd` 托管，不在 ACP 进程树内，会话关闭不影响它们。
3. **缺少工作流级资源边界**：下游节点与派生子流程需要复用上游节点拉起的服务，不能随单个节点结束就全部销毁；但流程整体结束后缺少一次性释放全部资源的权威边界。Gateway 端口映射与递归派生的子工作组/子工作流资源也未与根流程绑定。
4. **不可观测、无兜底**：页面看不到流程当前持有的活跃资源与进程域状态，也没有手动一键释放与释放失败重试入口。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 工作流级进程域隔离 | 用户手动触发的顶层工作流/工作组在云电脑上默认建立独立 Sub-Worker 进程域；节点内所有受管资源（ACP 会话、后台进程、PTY、容器/网络/匿名卷、Gateway）归属同一进程域 |
| G2 | 递归继承与销毁权威 | 派生子工作组/子工作流递归继承同一进程域、不新建不销毁；仅根所有者可触发整体释放；根释放递归收尾全部子流程平台侧资源并清理共享进程域 |
| G3 | 精准整体回收 | 根工作流全部 `DONE`、删除根工作流实例、删除根工作组时自动释放；`setsid`/`nohup` 后台进程、容器/网络/匿名卷、Gateway 全部归零，不误伤同机其他进程域/宿主资源；全部 `DONE` 保留 Worktree |
| G4 | 可观测、可手动兜底 | 根所有者详情展示进程域状态与活跃资源摘要，支持「立即释放资源」与「重试释放」；归档未释放资源明文提醒并保留标识 |
| G5 | 能力降级与重启接管 | 控制器上报隔离能力；不支持时降级普通共享模式并提示，平台侧资源照常回收；主 `agent-gear` 升级/重启后不误杀存量进程域，可继续执行与释放 |
| G6 | 一期云电脑、控制面可扩展 | 一期覆盖云电脑 Linux（Ubuntu 24.04 + Sysbox）；控制面抽象与协议统一，本地控制器可后续适配 |

### 1.3 范围

**在范围**

- 新增资源进程域聚合 `ResourceScope`（逻辑根进程域、归属与递归继承、状态机、释放编排、能力降级、控制器绑定历史）。
- 子进程与后台守护服务管控：Linux cgroup v2 子树（`cgroup.kill = 1` 原子清空后代）；进程域内专属临时目录与环境注入。
- 轻量 Docker 染色代理（非 DinD）：进程域内专属 Unix Socket Proxy 注入 `zag.scope=<scopeId>` 标签，释放时按标签精准清理容器、网络、匿名卷。
- 会话、PTY、Gateway、工作流/工作组实体与进程域的绑定与递归收尾。
- 根流程详情/工作组详情/实例化配置/归档确认/子流程详情等前端展示与交互（复用既有 GraphQL 轮询/变更返回）。
- 控制器能力上报、进程域初始化/释放/接管协议、重启/升级接管、接续换绑新控制器的旧域释放。
- 领域模型同步（新增 E0 上下文并回写受影响上下文）。

**不在范围**

- 本地控制器能力实现（Windows Job Object / macOS 等）——仅预留能力字段与协议语义。
- 网络/端口隔离（Network Namespace）——一期共享宿主网络。
- DinD 容器嵌套运行。
- Git Worktree 生命周期变更（全部 `DONE` 保留，删除实例按既有流程清理）。
- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游实现方案负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Control["控制面（agent-api）"]
        WF["WorkflowInstance<br/>根/继承"]
        WG["Workgroup<br/>根/继承"]
        RS["ResourceScopeService<br/>聚合 / 归属 / 释放编排 / 对账"]
        SE["SessionService<br/>会话绑定与递归关闭"]
        GW["GatewayService<br/>按 scope 关联与级联删除"]
        CT["Controller<br/>能力快照"]
        WF --> RS
        WG --> RS
        RS --> SE
        RS --> GW
        CT --> RS
        SE --> GW
    end

    subgraph GatewayAPI["controller-api"]
        CAPI["Socket.IO 网关 / 下行命令路由<br/>session:command + scope:* 事件"]
    end

    subgraph CloudHost["云电脑（主 agent-gear）"]
        MAIN["主 agent-gear<br/>ScopeManager + 会话/PTY 孵化器"]
        META["~/.zag/workflow-scopes/&lt;scopeId&gt;.json<br/>落盘元数据（重启接管）"]
        subgraph SW["Sub-Worker 进程域（按根 scope 1:1）"]
            CG["Linux cgroup v2 子树<br/>/sys/fs/cgroup/zag-scope-&lt;id&gt;"]
            DP["轻量 Docker 染色代理<br/>专属 DOCKER_HOST + 标签 zag.scope=&lt;id&gt;"]
            ENV["隔离环境<br/>TMPDIR + COMPOSE_PROJECT_NAME=zag-scope-&lt;id&gt;"]
            PROCS["根流程 & 递归子流程<br/>ACP 会话 / PTY / 后台服务 / 子进程"]
            CG --> PROCS
            ENV --> PROCS
            DP --> PROCS
        end
        MAIN --> META
        MAIN -->|scope:init / scope:release / spawn 绑定| SW
    end

    subgraph Data["数据与通道"]
        DB[(MongoDB<br/>resourcescopes / 既有集合)]
        REDIS[(Redis<br/>session:command / scope:result:* / scope:status)]
    end

    RS --> DB
    RS --> REDIS
    REDIS --> CAPI
    CAPI <-->|Socket.IO 定向| MAIN
    MainGW["Gateway 隧道<br/>port-forward:*"] -.-> Control
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React + TypeScript + Apollo Client | 进程域状态/资源摘要面板、隔离模式选择、归档提醒、子流程继承标识；沿用既有轮询与错误提示模式 |
| 后端 | Node.js 24+ + TypeScript + Express + GraphQL-Yoga | `agent-api` 为 `ResourceScope` 唯一写方；`controller-api` 负责能力白名单归一化与命令/事件中继 |
| 数据 | MongoDB（Mongoose） | 新增 `resourcescopes`；`workflowinstances` / `workgroups` / `sessions` / `gateways` / `controllers` 追加字段；`controller-api` 镜像共写字段 |
| 事件/通道 | Redis Pub/Sub（复用 `session:command` 下行；`scope:status` 上行/结果键） | 不新增临时 Controller/ControllerKey；沿用既有 Socket.IO 控制器连接 |
| 执行侧 | `agent-gear`（Linux cgroup v2 + 轻量 Docker Engine API Unix Socket Proxy） | 云电脑主 `agent-gear` 内 ScopeManager 管理多个进程域；进程域独立于主进程存活，落盘元数据支持升级/重启接管 |
| 容器标记 | Docker labels（`zag.scope=<scopeId>`） | 拦截容器/网络/卷创建请求自动打标；释放按标签过滤，非全局 prune |

### 2.3 模块划分

```mermaid
graph LR
    subgraph 契约层
        C1[contracts/resource-scope.graphql]
        C2[workflow/workgroup/agent-controller/gateway 增量]
        C3[agent-controller-websocket / agent-session-websocket / pty-websocket]
        C4[workflow.graphql / workgroup.graphql / agent-controller.graphql]
    end
    subgraph 控制面
        M1[ResourceScopeService<br/>归属/状态机/释放编排/对账]
        M2[WorkflowInstanceService / Engine hooks<br/>根触发/继承/递归收敛]
        M3[WorkgroupService<br/>根触发/继承/成员收敛]
        M4[SessionService<br/>作用域绑定/关闭/重启拉起]
        M5[GatewayService<br/>作用域关联/级联删除]
        M6[Controller capability / GraphQL projections]
    end
    subgraph 网关
        G1[controller-api scope:* 路由<br/>能力归一化/结果键]
    end
    subgraph 执行侧
        E1[ScopeManager<br/>cgroup/元数据/接管/释放]
        E2[Docker 染色代理<br/>标签注入/清理]
        E3[Spawner / PtyManager / Bridge<br/>进程域内孵化 + 环境注入]
    end
    C1 --> M1
    C2 --> M1
    C3 --> G1
    C3 --> E3
    C4 --> M2
    C4 --> M3
    M1 --> M2
    M1 --> M3
    M1 --> M4
    M1 --> M5
    M1 --> M6
    M1 --> G1
    G1 --> E1
    E1 --> E2
    E1 --> E3
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `ResourceScopeService`（agent-api） | `ResourceScope` 唯一写方：按创建来源判定归属/继承、状态迁移 CAS、释放编排（平台侧递归收尾 + 控制器命令）、重试、接续换绑旧绑定、控制器能力/重启对账 | 状态机 CAS 幂等；平台侧先清理后下发控制器；递归范围以 `resourceScopeId` 为唯一查询键；详情读模型批量装配避免 N+1 |
| 工作流/工作组集成 | 根所有者判定与触发、子流程继承、根释放递归收尾、归档提醒所需读字段 | 复用既有 `onWorkflowFinished`/引擎钩子与工作组归档/删除链路；不依赖新的临时控制器；子流程终态不触发根释放 |
| 会话/PTY 绑定 | 创建会话/PTY 时继承 `resourceScopeId`，下发给 agent-gear；释放时递归关闭 | `acp:start`/`acp:resume`/`acp:fork`/`acp:rebuild` 与 PTY 令牌/载荷追加作用域字段；终端不单独入台账 |
| Gateway 关联 | 会话创建的 Gateway 自动写入 `resourceScopeId`；释放时删除并断隧道 | 复用既有 `GatewayService`/`port-forward:command`；对用户既有 MCP/GraphQL 接口无破坏 |
| ScopeManager（agent-gear） | 进程域 init/release/adopt：cgroup v2 子树、专属 TMPDIR、Docker 代理生命周期、落盘元数据；为 spawner/PTY 提供作用域环境与入域 | `cgroup.kill=1` 原子清理；主进程升级/重启后读取元数据接管，不误杀；Docker 不可用优雅跳过 |
| Docker 染色代理 | 轻量 Unix Socket HTTP Proxy 转发 Docker Engine API，创建请求自动注入 `Labels["zag.scope"]=<scopeId>` | 监听进程域专属 socket；仅打标/透传；清理按标签过滤容器/网络/卷，容器删除 `v=1` 清理匿名卷 |
| `controller-api` 路由 | 注册能力白名单归一化；下行 `scope:*` 事件；上行结果写入结果键并发布状态事件 | 沿用既有控制器 Socket.IO 连接；payload 白名单校验；`scopeId` 格式校验防路径注入 |

## 3. API 契约设计

### 3.1 GraphQL 契约

新增 `contracts/resource-scope.graphql`（跨工作流/工作组共享的资源进程域读模型与手动兜底入口），并在既有契约追加字段/入参（全部为**追加式增量**，无 Breaking Change）。

#### 3.1.1 新契约文件（`contracts/resource-scope.graphql`）

```graphql
enum ResourceScopeStatus {
  # 子工作隔离模式已选定但尚未初始化进程域
  NONE
  PROVISIONING
  ACTIVE
  # 控制器不支持/初始化不可用，降级为普通共享模式（仅回收平台侧资源）
  DEGRADED
  RELEASING
  RELEASED
  RELEASE_FAILED
}

enum ResourceScopeIsolationMode {
  SUB_WORKER
  SHARED
}

# 根所有者关系：OWNED = 进程域根所有者；INHERITED = 递归继承父级进程域
enum ResourceScopeRelation {
  OWNED
  INHERITED
}

enum ResourceScopeRootKind {
  WORKFLOW
  WORKGROUP
}

# 关联子流程摘要（根进程域内的派生子流程）
type ResourceScopeChild {
  kind: ResourceScopeRootKind!
  id: ID!
  name: String!
}

# 进程域当前控制器的运行能力摘要（不暴露宿主敏感路径）
type ResourceScopeRuntime {
  cgroupV2: Boolean!
  dockerProxy: Boolean!
}

type ResourceScope {
  id: ID!
  rootKind: ResourceScopeRootKind!
  rootId: ID!
  rootName: String!
  controllerId: ID!
  isolationMode: ResourceScopeIsolationMode!
  status: ResourceScopeStatus!
  # DEGRADED 时的降级原因
  degradeReason: String
  # RELEASE_FAILED 时的失败原因（含控制器离线/部分清理失败）
  releaseError: String
  # 当前归属该进程域且未结束的会话数
  activeSessionCount: Int!
  # 关联的派生子流程（含子工作流与子工作组）
  children: [ResourceScopeChild!]!
  # 关联的 Gateway 端口映射列表
  gateways: [Gateway!]!
  # 派生操作可用性（服务端单一来源，前端不自行拼接状态判断）
  canRelease: Boolean!
  canRetryRelease: Boolean!
  # 当前控制器进程域运行摘要；未初始化/DEGRADED/已释放为 null
  runtime: ResourceScopeRuntime
  releasedAt: String
  createdAt: String!
  updatedAt: String!
}

type ControllerResourceScopeCapabilities {
  supported: Boolean!
  cgroupV2: Boolean!
  dockerProxy: Boolean!
  platform: String
}

extend type Mutation {
  # 立即释放资源：仅根所有者（OWNED）可调用；仅 ACTIVE / DEGRADED 状态有效（幂等返回当前状态）
  releaseResourceScope(rootKind: ResourceScopeRootKind!, rootId: ID!): ResourceScope!
  # 重试释放：仅根所有者；仅 RELEASE_FAILED 状态有效；重新执行平台侧幂等收尾 + 控制器释放
  retryReleaseResourceScope(rootKind: ResourceScopeRootKind!, rootId: ID!): ResourceScope!
}
```

#### 3.1.2 工作流契约增量（`contracts/workflow.graphql`）

```graphql
# InstantiateWorkflowInput 追加（可选）：
# - 仅用户手动实例化链路生效；缺省由服务端按控制器环境解析（云电脑默认 SUB_WORKER，非云电脑默认 SHARED）
# - 派生子流程（MCP 实例化）忽略该入参，强制递归继承调用会话所属进程域
isolationMode: ResourceScopeIsolationMode

type WorkflowInstance {
  # 追加字段：
  resourceScope: ResourceScope
  resourceScopeRelation: ResourceScopeRelation
  isolationMode: ResourceScopeIsolationMode
  # 派生布尔（不落库）：是否仍持有未释放的进程域（PROVISIONING/ACTIVE/DEGRADED/RELEASING/RELEASE_FAILED）
  resourceUnreleased: Boolean!
  # ...既有字段不变
}

type WorkflowNodeFailInfo {
  # source 追加取值 RESOURCE_SCOPE_RELEASED（根进程域释放时收敛运行中子流程节点）
  source: String!
  # ...既有字段不变
}
```

#### 3.1.3 工作组契约增量（`contracts/workgroup.graphql`）

```graphql
input CreateWorkgroupInput {
  # 追加可选入参：用户手动创建时可选 SUB_WORKER / SHARED；缺省按控制器环境解析（同工作流）
  # MCP workgroup_create（会话内派生）不接受该入参，强制继承调用会话进程域
  isolationMode: ResourceScopeIsolationMode
  # ...既有字段不变
}

type Workgroup {
  # 追加字段：
  resourceScope: ResourceScope
  resourceScopeRelation: ResourceScopeRelation
  isolationMode: ResourceScopeIsolationMode
  # 派生布尔（不落库）：是否仍持有未释放的进程域
  resourceUnreleased: Boolean!
  # ...既有字段不变
}

type WorkgroupSummary {
  # 追加只读派生字段（归档/活跃列表标识「资源未释放」用，列表不装配完整 resourceScope）
  resourceUnreleased: Boolean!
  # ...既有字段不变
}
```

#### 3.1.4 控制器/网关契约增量（`contracts/agent-controller.graphql`、`contracts/gateway.graphql`）

```graphql
type Controller {
  # 追加：agent-gear register 上报的进程域能力；旧版/null 视为不支持
  resourceScopeCapabilities: ControllerResourceScopeCapabilities
  # ...既有字段不变
}

type Gateway {
  # 追加只读：创建该端点的会话若归属进程域则关联；无进程域为 null
  resourceScopeId: ID
  # ...既有字段不变
}
```

#### 3.1.5 既有接口行为增量

- `archiveWorkflowInstance(id, archived)` / `archiveWorkgroup(id)` 返回类型不变；归档仍**不自动释放**，前端在确认环节基于 `resourceUnreleased` / `resourceScope.status` 展示提醒；后端不阻断归档。
- `deleteWorkflowInstance(id)` / `deleteWorkgroup(id)` 在既有删除/Worktree 清理流程外触发根所有者进程域释放（best-effort 异步编排可重试，不破坏既有软删语义）；子流程删除不触发根释放。
- `continueWorkflowInstance` 不新增入参：保留根进程域 `isolationMode`；换绑后清除当前控制器进程域运行态并尝试释放旧控制器绑定，后续会话启动按需在新控制器新建进程域。
- `instantiateWorkflow` / `createWorkgroup` 的隔离模式解析由服务端按创建来源与控制器类型决定默认口径（见 §5.1）。

### 3.2 控制器 WebSocket / Redis 通道契约

复用既有控制器 Socket.IO 连接与 `session:command` 下行通道，不新增临时 `Controller`/`ControllerKey`。

#### 3.2.1 注册能力上报（`agent-controller-websocket.md` 增量）

`register`（Controller → Server）追加字段：

```jsonc
{
  "resourceScopeCapabilities": {
    "supported": true,
    "cgroupV2": true,
    "dockerProxy": true,
    "platform": "linux"
  }
}
```

- `controller-api` 白名单校验：布尔严格 `=== true`、`platform` 仅允许枚举字符串（如 `linux`/`darwin`/`win32`），超长/非法归一化或拒绝该子对象；写入 `controllers.resourceScopeCapabilities`。
- 缺省/旧版不上报 → 字段 `null`，平台按「不支持」处理；不破坏既有握手。

#### 3.2.2 进程域下行命令（复用 `session:command` Redis 频道）

| 命令 `type` | 载荷 | 说明 |
|---|---|---|
| `scope:init` | `{ type, requestId, controllerId, scopeId, generation }` | 根/继承所有者首个运行会话启动前初始化进程域 |
| `scope:release` | `{ type, requestId, controllerId, scopeId, generation? }` | 释放指定控制器上的进程域（幂等，宿主找不到该域也成功收敛） |
| `scope:reconcile` | `{ type, requestId, controllerId, desired: [{ scopeId, generation, action: 'KEEP' \| 'RELEASE' }] }` | 控制器重连/平台对账时确认存量域的保留或清理 |

`controller-api` 消费后经定向 socket 下发对应事件，`scopeId` 仅接受 MongoDB ObjectId hex（`^[a-f0-9]{24}$`），非法直接拒绝并回错误结果。

#### 3.2.3 进程域上行事件

| 事件（Controller → Server） | 载荷 | 说明 |
|---|---|---|
| `scope:adopted` | `{ scopes: [{ scopeId, generation, active, dockerProxyEnabled }] }` | 主 `agent-gear` 启动/重连后上报已从本地元数据接管的存量域（不误杀） |
| `scope:init:result` | `{ requestId, scopeId, success, error?, runtime?: { cgroupV2, dockerProxy, tmpPath, proxySocket } }` | 初始化回执（失败给稳定错误码，如 `CGROUP_UNAVAILABLE`） |
| `scope:release:result` | `{ requestId, scopeId, success, error?, details?: { cgroupKilled, containersRemoved, networksRemoved, volumesRemoved, proxyStopped, tmpRemoved } }` | 释放回执（幂等；部分失败 `success=false` 并带可读错误） |
| `scope:reconcile:result` | `{ requestId, scopes: [{ scopeId, generation, active, released }] }` | 对账回执 |

- `controller-api` 收到结果后写入 Redis 结果键 `scope:result:{requestId}`（JSON，`EX 60`），并向 `scope:status` 频道发布事件信封（含 `controllerId` / `scopeId` / `requestId` / `success` / `error` / `runtime` / `_meta.traceparent`）；`agent-api` 侧等待结果键（初始化 30s，释放 60s），超时视为失败/降级。
- 平台侧在 `scope:adopted` 到达时执行对账：本地已接管的域若对应根已终态/已 `RELEASED`/`RELEASING` → 立即下发 `scope:release`；平台认为 `ACTIVE` 但本地未接管且无存活域 → 收敛为 `DEGRADED` 并记录原因（后续会话仍可运行，仅在需要时重新初始化）。

#### 3.2.4 会话/ACP/PTY 载荷增量

| 事件 | 追加字段 | 说明 |
|---|---|---|
| `acp:start` / `acp:resume` / `acp:fork` / `acp:rebuild`（Server → Controller） | `resourceScopeId?: string` | 由 `Session.resourceScopeId` 派生（仅 `ResourceScope.status=ACTIVE` 时下发）；agent-gear 将 ACP 进程放入对应 cgroup 子树并注入域环境 |
| `pty:open`（Server → Controller）与 PTY 一次性令牌 claims | `resourceScopeId?: string` | 由 `Session.resourceScopeId` 派生；PTY Shell 同样入域并注入域环境，随域销毁自然清理，不进入资源台账 |
| `register`（Controller → Server） | `resourceScopeCapabilities` | 见 §3.2.1 |

- 新字段全部可选：旧控制器忽略、旧平台不传时行为与现状一致。
- invalid/无对应本地元数据时，agent-gear 对会话启动返回既有启动失败语义；对 PTY 按既有 `SPAWN_FAILED` 处理（不静默脱离域）。

### 3.3 内部接口与错误码

#### 3.3.1 领域服务边界（模块接口）

- `ResourceScopeService`：
  - `resolveRootForCreation(origin, actor, input)`：按创建来源（`USER`/`SESSION`/`AUTOMATION`）决定 `OWNED`/`INHERITED`/无作用域，并解析默认 `isolationMode`。
  - `ensureProvisioned(scopeId, ownerContext)`：会话启动前的初始化编排（单飞、CAS、能力检查、命令等待、成功/降级收敛）。
  - `bindSession(sessionDoc)` / `bindGateway(gatewayDoc)`：只写 `resourceScopeId`；会话/网关不改自身归属语义。
  - `releaseScope(scopeId, reason)` / `retryRelease(scopeId)` / `releaseForOwner(rootKind, rootId, reason)`：状态机 CAS、平台侧递归收尾、控制器释放、结果收敛。
  - `onControllerAdopted(controllerId, scopes)` / `handleContinuation(instance, oldControllerId, newControllerId)`：重启接管与接续换绑旧绑定处理。
  - `getSummary(rootKind, rootIds)`：详情/列表按需批量读模型（活跃会话数、子流程、Gateway、派生操作布尔）。
- 错误码（GraphQL `extensions.code` / 工具错误白名单）：

| 错误码 | 触发场景 |
|---|---|
| `NOT_FOUND` | 根流程/工作组不存在或无权限（不泄露存在性） |
| `RESOURCE_SCOPE_NOT_ROOT` | 目标不是进程域根所有者（子流程/子工作组或普通共享模式实例）调用释放/重试 |
| `INVALID_STATE` | 释放仅允许 `ACTIVE`/`DEGRADED`（以及幂等返回 `RELEASING`/`RELEASED` 不报错）；重试仅允许 `RELEASE_FAILED` |
| `FORBIDDEN` / `global workspace is read-only` | 无写权限/只读工作区（沿用既有全局只读文案与零副作用口径） |
| `RESOURCE_SCOPE_UNAVAILABLE` | 控制器离线/已删除且无法执行释放时（不抛失败给 mutation，而是由返回的 `ResourceScope.releaseError` 表达，状态 `RELEASE_FAILED`；此码用于需要显式报错的内部/工具入口，可选） |
| 控制器侧错误码 | `CGROUP_UNAVAILABLE` / `DOCKER_PROXY_FAILED`（仅告警不阻断初始化）/ `SCOPE_NOT_FOUND`（释放幂等成功）/ `SCOPE_RELEASE_FAILED` |

释放失败（控制器离线/超时/部分清理失败）是**状态结果**而非 mutation 抛错：接口返回最新 `ResourceScope`（`status=RELEASE_FAILED` + `releaseError`），保证平台侧清理结果可观测与重试。

### 3.4 鉴权与多租户边界

- `ResourceScope` 带 `userId` / `tenantId` / `resourceWorkspaceId`，接入 `applyTenantScope` + `applyWorkspaceScope`（与 `WorkflowInstance` 同口径；工作组转写其租户工作区 `workspaceId`）。所有内部查询按根所有者归属与 `tenantId` 约束。
- GraphQL 释放/重试必须先按 `actorFilter(userId)` 校验根实体可见、再校验 `resourceScopeRelation=OWNED`，最后校验写权限（只读工作区拒绝且零副作用）。
- 释放的递归清理只按 `resourceScopeId` + 根所有者 `userId`/`tenantId` 过滤，不接受客户端传入会话/子流程清单，防止越权清理。
- 控制器下行命令由 `controllerId` 定向（沿用既有 Key 认证连接）；`controller-api` 入口校验 `scopeId` 格式与 `controllerId` 归属，不将未校验 payload 落库或转发。
- 能力上报走不可信载荷白名单归一化（同 `ptyAvailable` 先例）。
- 前端列表/详情读模型沿用工作区可见性；他用户/他工作区不可见，不可触发释放。

## 4. 数据模型

### 4.1 新增集合：`ResourceScope`（`resourcescopes`）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `_id` | ObjectId | 必填 | 逻辑根进程域标识；cgroup 名称 `zag-scope-<id>` |
| `userId` / `tenantId` | ObjectId | 必填，index | 归属与租户隔离 |
| `resourceWorkspaceId` | ObjectId → Workspace | 默认 null，index | 租户工作区（对齐 WorkflowInstance；Workgroup 取其 `workspaceId`） |
| `rootKind` | String | 必填 | `WORKFLOW` / `WORKGROUP`（根所有者类型） |
| `rootId` | ObjectId | 必填 | 根所有者实例 id（WorkflowInstance / Workgroup） |
| `rootName` | String | 必填 | 根所有者名称快照（列表/子流程继承展示用；不随改名强同步，读侧可回查当前名） |
| `controllerId` | ObjectId → Controller | 必填，index | 当前绑定的控制器（接续换绑后更新） |
| `isolationMode` | String | 必填 | `SUB_WORKER`（仅此模式创建 ResourceScope 文档）；保留枚举兼容未来 |
| `status` | String | 默认 `NONE` | `NONE` / `PROVISIONING` / `ACTIVE` / `DEGRADED` / `RELEASING` / `RELEASED` / `RELEASE_FAILED` |
| `degradeReason` | String | 默认 null | 降级原因（控制器不支持/初始化不可用/本地域丢失等） |
| `releaseError` | String | 默认 null | 最近一次释放失败原因（控制器离线/超时/部分清理失败） |
| `releaseReason` | String | 默认 null | 最近一次释放触发原因：`WORKFLOW_FINISHED` / `WORKFLOW_DELETED` / `WORKGROUP_DELETED` / `MANUAL` / `RETRY` / `CONTROLLER_CONTINUATION` / `RECONCILE` |
| `releaseAttempts` | Number | 默认 0 | 释放尝试次数（首次 + 重试） |
| `generation` | Number | 默认 0 | 进程域代数：每次初始化（含释放后重新激活、接续换绑后新建）自增；同 scopeId 下不复用已销毁旧域运行态 |
| `runtime` | Object | 默认 null | 当前控制器进程域摘要：`{ generation, cgroupV2, dockerProxy, proxySocket?, tmpPath?, boundAt }`（内部字段，GraphQL 仅透出布尔摘要，不暴露宿主敏感路径） |
| `staleBindings` | 子文档[] | 默认 [] | 历史/旧控制器绑定：`{ controllerId, generation, status: 'RELEASE_FAILED' \| 'RELEASED', error?, recordedAt }`（接续换绑旧域尽力释放失败记录，供详情提示与根释放时一并重试） |
| `releasedAt` | Date | 默认 null | 收敛 `RELEASED` 的时间 |
| `createdAt` / `updatedAt` | Date | timestamps | — |

**索引**：

- `{ rootKind: 1, rootId: 1 }` unique（一个根所有者至多一个逻辑 ResourceScope）
- `{ tenantId: 1, userId: 1, status: 1 }`
- `{ resourceWorkspaceId: 1, status: 1 }`
- `{ controllerId: 1, status: 1 }`
- `{ rootId: 1 }`

**插件**：`applyTenantScope` + `applyWorkspaceScope`（`workspaceField: 'resourceWorkspaceId'`）。

**写方**：`agent-api` 唯一写方；`controller-api` 只在注册时更新 `controllers.resourceScopeCapabilities`（既有共写集合镜像字段同步）。

### 4.2 既有集合字段增量（追加式、可空、零破坏）

| 集合 | 新增字段 | 类型/默认 | 说明与索引 |
|---|---|---|---|
| `workflowinstances` | `resourceScopeId` | ObjectId → ResourceScope，默认 null | 根 `OWNED` 与派生 `INHERITED` 均指向同一逻辑根进程域；索引 `{resourceScopeId:1}`（递归收尾/详情批量装配） |
| `workflowinstances` | `resourceScopeRelation` | String，默认 null | `OWNED` / `INHERITED`；非用户手动触发或普通共享模式为 null |
| `workflowinstances` | `isolationMode` | String，默认 null | 实例创建时冻结的请求模式：`SUB_WORKER` / `SHARED`；旧数据 null 按 `SHARED` 展示 |
| `workgroups` | `resourceScopeId` | ObjectId → ResourceScope，默认 null | 同上；索引 `{resourceScopeId:1}` |
| `workgroups` | `resourceScopeRelation` | String，默认 null | `OWNED` / `INHERITED` |
| `workgroups` | `isolationMode` | String，默认 null | 同上 |
| `sessions` | `resourceScopeId` | ObjectId → ResourceScope，默认 null | 由所属工作流/工作组实例继承；普通独立会话为 null；索引 `{resourceScopeId:1,status:1}`（活跃会话统计与释放收尾） |
| `gateways` | `resourceScopeId` | ObjectId → ResourceScope，默认 null | 由创建会话的 `Session.resourceScopeId` 继承；索引 `{resourceScopeId:1}`（级联删除） |
| `controllers` | `resourceScopeCapabilities` | 对象，默认 null | `{ supported: Boolean, cgroupV2: Boolean, dockerProxy: Boolean, platform: String }`；`controller-api` 白名单归一化；旧版 null=不支持 |
| `workflowinstances.nodes[].failInfo.source` | 枚举取值追加 | — | 追加 `RESOURCE_SCOPE_RELEASED`（根进程域释放时收敛运行中子流程节点） |

### 4.3 缓存 / Redis 键与本地状态

| 存储 | Key / 路径 | 内容与 TTL | 说明 |
|---|---|---|---|
| Redis（命令复用） | `session:command` | 见 §3.2.2 | 不新增下行频道；命令带 `requestId` 与 traceparent 信封 |
| Redis（结果键） | `scope:result:{requestId}` | 控制器回执 JSON，`EX 60` | `agent-api` 等待初始化/释放回执；超时按失败/降级处理 |
| Redis（上行事件） | `scope:status` | 进程域状态事件信封 | `controller-api → agent-api` 对账/异步状态（adopted/result）；不落业务数据 |
| agent-gear 本地元数据 | `~/.zag/workflow-scopes/<scopeId>.json` | 原子写入（临时文件同目录 rename，对齐 process-registry 纪律）；`0700` 目录 + `0600` 文件 | `{ version:1, scopeId, generation, cgroupPath, tmpPath, composeProjectName, dockerProxy:{ enabled, socketPath, pid? }, createdAt, updatedAt }`；主 agent-gear 重启/升级按此接管 |
| agent-gear 专属临时目录 | 元数据记录 `tmpPath`（位于 `~/.zag/workflow-scopes/<scopeId>/tmp`） | 进程域生命周期 | 作为域内 `TMPDIR`，释放时删除 |
| Docker 代理 socket | `~/.zag/workflow-scopes/<scopeId>/docker.sock` | 进程域生命周期 | 域内注入 `DOCKER_HOST=unix://<path>`；socket 权限收紧，释放时随目录清理 |

> 生产环境 `autoIndex=false` 的新集合/新索引按既有迁移机制创建（由下游实现方案给出迁移编号与回填口径）；所有字段追加可空，无需回填旧数据。

## 5. 技术设计（核心机制）

### 5.1 归属判定与递归继承规则

创建来源通过内部参数传递（不暴露到 GraphQL 入参），避免调用方伪造根所有者：

| 创建入口 | 来源类别 | 是否可创建新进程域 | `resourceScopeRelation` / `isolationMode` | 说明 |
|---|---|---|---|---|
| GraphQL `instantiateWorkflow`（人类手动） | `USER` | 是（仅顶层，无父会话上下文） | `OWNED`；`isolationMode` 取入参，缺省：云电脑 `SUB_WORKER`，非云电脑 `SHARED` | 选择 `SUB_WORKER` 时创建 `ResourceScope`（初始 `NONE`）；选择 `SHARED` 不创建文档 |
| GraphQL `createWorkgroup`（人类手动） | `USER` | 是 | `OWNED`；默认同工作流 | 同上；工作组 `workspaceId`（租户工作区）映射到 `ResourceScope.resourceWorkspaceId` |
| MCP `instantiateWorkflowFrom*`（会话内 AI） | `SESSION` | 否 | 继承调用会话 `resourceScopeId`；`INHERITED`；`isolationMode` 继承根模式 | 无父进程域（普通会话或无 scope 根）→ 不创建作用域（null） |
| MCP `workgroup_create`（会话内 AI） | `SESSION` | 否 | 同上 | `workgroup_create` 已有 `callerSessionId`，直接解析调用会话作用域 |
| Issue 自动化触发 / 系统触发 | `AUTOMATION` | 否 | 不创建作用域（null），按普通共享模式运行 | 避免自动化绕过「仅用户手动触发可建域」 |

- 根实体创建 `ResourceScope` 时校验 `rootKind + rootId` 唯一；子流程创建时只写入继承字段，不创建 `ResourceScope`，也不允许覆盖/清空父作用域。
- 派生子流程自身完成/归档/删除只按自身逻辑收尾（既有会话/成员/Worktree 行为），不调用根作用域释放；仅当根所有者触发释放时，按 `resourceScopeId` 递归查询全部后代（含任意层嵌套）统一收尾。
- 根触发点：
  - 根工作流全部节点 `DONE`（引擎 `onWorkflowFinished` 既有完成语义落库后，best-effort 触发 `releaseForOwner('WORKFLOW', id, 'WORKFLOW_FINISHED')`；完成状态不因释放失败回滚；Worktree 保留）。
  - 删除根工作流实例（`deleteWorkflowInstance` 标记 `deletedAt` 并触发 `releaseForOwner(... 'WORKFLOW_DELETED')`，与既有节点会话删除/Worktree 清理衔接；Worktree 按既有删除流程清理）。
  - 删除根工作组（`deleteWorkgroup` 归档/清理流程后触发 `releaseForOwner('WORKGROUP', id, 'WORKGROUP_DELETED')`）。
  - 归档根工作流/工作组**不触发**释放（仅提醒与标识）；失败/人工等待等不触发。
- 只有 `resourceScopeRelation=OWNED` 的根实体可被 `releaseResourceScope`/`retryReleaseResourceScope` 目标；子实体调用返回 `RESOURCE_SCOPE_NOT_ROOT`。

### 5.2 进程域状态机与生命周期

```mermaid
stateDiagram-v2
    [*] --> NONE: 用户手动根创建且 isolationMode=SUB_WORKER
    [*] --> NONE_SHARED: 普通共享模式（不创建 ResourceScope 文档）
    NONE --> PROVISIONING: 首个运行会话启动前 ensureProvisioned
    NONE --> DEGRADED: 控制器能力不支持
    PROVISIONING --> ACTIVE: scope:init 成功
    PROVISIONING --> DEGRADED: 能力不支持 / init 超时或失败（不阻断流程）
    ACTIVE --> RELEASING: 根完成 / 根删除 / 手动释放（CAS）
    DEGRADED --> RELEASING: 根完成 / 根删除 / 手动释放（仅平台侧收尾）
    NONE --> RELEASING: 根完成 / 根删除（未初始化，直接平台侧收尾）
    PROVISIONING --> RELEASING: 根完成 / 根删除（尽力清理）
    RELEASING --> RELEASED: 平台侧 + 控制器清理全部成功 / 无需控制器清理
    RELEASING --> RELEASE_FAILED: 控制器离线 / 超时 / 部分清理失败
    RELEASE_FAILED --> RELEASING: 手动重试 / 控制器重连后重试 / 根释放复核
    RELEASED --> PROVISIONING: 已释放实例重新激活 AI 节点（generation+1，新建域）
    RELEASED --> [*]
```

- **状态迁移全部 CAS**：`findOneAndUpdate({_id, status: {$in: [...]}}, {$set: {...}})`；重复释放时若已 `RELEASING` 返回当前状态（幂等等待），已 `RELEASED` 直接返回；并发手动/自动释放只有一个赢家。
- **能力检查**：初始化前读取 `Controller.resourceScopeCapabilities`；`supported !== true` → `DEGRADED` + `degradeReason`（不向控制器下发 `scope:init`）。初始化失败/超时也降级为 `DEGRADED`，保证流程不被环境问题阻断；已创建会话仍绑定 `Session.resourceScopeId` 以纳入平台侧统计与回收（不向 agent-gear 传作用域字段）。
- **普通共享模式**：不创建 `ResourceScope`，根/子实体 `resourceScopeId=null`、`resourceScopeRelation=null`、`isolationMode=SHARED`；不参与进程域状态展示/释放，维持既有行为。

### 5.3 会话 / PTY / Gateway 作用域绑定

- **会话**：`SessionService.create` 增加内部入参 `resourceScopeId`（GraphQL `CreateSessionInput` 不暴露）：
  - 工作流节点会话：由节点所属 `WorkflowInstance.resourceScopeId` 继承；
  - 工作组角色会话：由 `Workgroup.resourceScopeId` 继承；
  - 普通用户会话与分叉/接力会话：`resourceScopeId=null`（不继承源会话作用域，除非后续显式需要，本期不继承）。
  - `Session.resourceScopeId` 写入后，`acp:start`/`acp:resume`/`acp:fork`/`acp:rebuild` 载荷按 §3.2.4 附带该字段（仅 `ResourceScope` 处于 `ACTIVE` 时下发，`DEGRADED` 时为普通共享运行）。
- **PTY**：`issuePtyToken` 从会话文档读取 `resourceScopeId` 写入 token claims；`pty:open` 下发相同字段；agent-gear PTY Shell 与子进程入域并注入域环境；进程域销毁时随 cgroup 一起消亡，不建立平台资源台账。旧客户端缺字段时按既有非域 PTY 行为兼容。
- **Gateway**：`GatewayService.create` 从 `caller.sessionId → Session.resourceScopeId` 继承写入 `Gateway.resourceScopeId`，不新增 MCP/GraphQL 入参；查询与鉴权口径不变（仍按 `controllerId` + `userId`）。释放时按 `resourceScopeId` 删除并发布 `tunnel:close`。
- **作用域生命周期与单节点 `DONE`**：单节点完成仍只调用既有 `sessionService.close(..., { suppressFallback: true, reason:'workflow_node_done' })`，不触发作用域释放，进程域保持 `ACTIVE`；后台服务、容器、Gateway 与未结束子流程继续存活。

### 5.4 进程域初始化与执行侧隔离（agent-gear ScopeManager）

#### 5.4.1 初始化 `scope:init`

```mermaid
sequenceDiagram
    participant S as SessionService/Orchestrator
    participant R as ResourceScopeService
    participant C as controller-api
    participant G as agent-gear ScopeManager
    participant D as Docker daemon
    participant X as 染色代理

    S->>R: ensureProvisioned(scopeId)
    R->>R: 能力检查 + CAS NONE/RELEASED -> PROVISIONING
    R->>C: session:command scope:init(requestId, scopeId, generation)
    C->>G: socket scope:init
    G->>G: 校验 cgroup v2 可写；创建 zg-scope 子树
    G->>D: 探测 /var/run/docker.sock 可用性
    alt Docker 可用
        G->>X: 启动域专属 Unix Socket 代理
    else 不可用/未启动
        G->>G: 跳过代理（不阻断）
    end
    G->>G: 创建专属 tmp 目录，落盘元数据
    G-->>C: scope:init:result(success, runtime)
    C-->>R: scope:result:{requestId}
    R->>R: CAS PROVISIONING -> ACTIVE（或失败 -> DEGRADED）
    S->>S: 继续创建会话并携带 resourceScopeId
```

- 进程域标识名称：cgroup v2 子树 `/sys/fs/cgroup/zag-scope-<scopeId>`（`scopeId` 为 ObjectId hex，无路径注入面）；创建后检查/启用所需控制器与可写权限（Sysbox 委托）；后续 spawn 先入 cgroup 再 exec，保证 `setsid`/`nohup`/双 fork 后代仍在同一子树。
- 专属环境：`TMPDIR=<scopeTmp>`、`COMPOSE_PROJECT_NAME=zag-scope-<scopeId>`；Docker 代理可用时额外注入 `DOCKER_HOST=unix://<proxySocket>`。
- 进程域初始化幂等：同 `scopeId+generation` 已存在且存活时直接返回既有 runtime；不同 generation 先确保旧域已清理（或按新 generation 重建元数据）。
- 不阻塞流程：cgroup v2 不可用返回 `CGROUP_UNAVAILABLE`，由控制面收敛 `DEGRADED`，流程继续以普通共享模式运行；Docker 不可用仅令 `dockerProxy=false`，不失败。

#### 5.4.2 进程孵化与环境注入

- **ACP 会话**：`AcpSpawner` 支持可选 `resourceScopeId`；初始化成功后通过统一进程孵化包装将进程放入 cgroup（先入域后 exec），并把域环境变量与现有 env 合并（不覆盖控制面凭据逻辑与 `SECRET_ENV_KEYS` 脱敏规则）。`AcpSessionBridge` 启动/恢复/分叉/重建均透传该字段。
- **后台进程逃逸防护**：cgroup v2 以进程所属关系而非 PGID 管理；即使节点内执行 `setsid`、`nohup`、脱离父进程，仍在同一 cgroup 子树，释放时写 `cgroup.kill=1` 原子清空全部后代。节点 `DONE` 关闭 ACP 进程本身不写 `cgroup.kill`，后台服务继续存活。
- **PTY**：`PtyManager.open` 接收 `resourceScopeId`，Shell 进程入域并注入域环境；PTY 自身仍保留既有配额/空闲回收/进程组清理；作用域销毁时进程随 cgroup 终止。
- **容器/编排服务**：进程域内环境变量全部指向域专属 Docker 代理。代理转发 Docker Engine API：
  - `POST /containers/create` → 请求体 `Labels` 注入 `zag.scope=<scopeId>`（保留既有 labels）；
  - `POST /networks/create` → `Labels` 注入同标签；
  - `POST /volumes/create` → `Labels` 注入同标签；
  - 其余读写请求透明透传（流式响应按既有 HTTP 代理方式处理）。
  - `docker run`、`docker compose`、`aspire start` 等最终都经 Engine API 创建对象，均可命中打标；Compose 项目名再由 `COMPOSE_PROJECT_NAME` 隔离辅助。
- **已知边界（明确约束）**：若域内进程直接访问宿主原始 Docker Socket 而非注入的 `DOCKER_HOST`，标签打标可被绕过；本方案按「受管资源经注入环境纳管」口径设计，不将代理宣称为安全隔离边界（见 §6.2）。

#### 5.4.3 释放 `scope:release`

agent-gear 收到释放命令后按序执行（全程幂等，缺失对象视为已清理）：

1. **cgroup 清理**：向 `zag-scope-<scopeId>` 的 `cgroup.kill` 写 `1`（内核不支持时降级读 `cgroup.procs` 逐 PID SIGKILL 并轮询清空）；等待子树进程归零；移除子树（若目录可删除）。
2. **Docker 标签清理**：若宿主 Docker Socket 可用，按标签 `zag.scope=<scopeId>` 枚举并强删：容器（`force=true` + `v=1` 清理匿名卷）→ 网络 → 卷（仅匹配标签的卷，不执行全局 prune，不触碰其他 scope/宿主对象）。若代理元数据在则优先复用其连接配置；若代理已退出仍可直连宿主 socket 清理（同一机器权限内）。
3. **停止代理与目录清理**：停止该域染色代理进程/Socket；删除专属 `TMPDIR`、代理 Socket 与元数据文件 `~/.zag/workflow-scopes/<scopeId>.json`（及空目录）。
4. **部分失败**：某一步失败不吞错，`scope:release:result` 返回 `success:false` + `error` + `details` 计数；已清理项保持幂等，重试只补剩余项。

#### 5.4.4 自动升级/重启接管

```mermaid
sequenceDiagram
    participant G1 as agent-gear(重启前)
    participant OS as OS 进程/cgroup/容器
    participant G2 as agent-gear(重启后)
    participant C as controller-api
    participant R as ResourceScopeService

    G1->>G1: 域元数据已落盘(原子写)
    G1->>OS: 优雅退出（不执行 scope:release）
    Note over OS: cgroup 子树 / 后台服务 / 容器 / 染色代理继续存活
    G2->>G2: 启动遍历 ~/.zag/workflow-scopes/*.json
    G2->>OS: 校验 cgroup 是否存在/染色代理存活（必要时原路径重建代理）
    G2-->>C: 注册 + scope:adopted(scopes)
    C-->>R: scope:status(adopted)
    R->>R: 根仍活跃 → KEEP/更新 runtime；根已终态/RELEASED → 下发 scope:release 对账清理
    G2->>OS: 仅在收到释放指令或对账判定终态时清理，绝不误杀存活服务
```

- 主 `agent-gear` 的升级/重启路径不调用进程域清理；进程域 cgroup 与容器独立存活。
- 染色代理以独立于主进程生命周期的方式运行（元数据记录 pid/socket；接管时若进程死亡则在原路径重启代理），保证推送给域内进程的 `DOCKER_HOST` 路径保持不变。
- 启动/重连后 `scope:adopted` 上报本地接管清单；平台对账见 §3.2.3。对本地缺失的域收敛 `DEGRADED` 并给原因，不把主进程重启误判为根流程结束。

### 5.5 整体释放编排（平台侧优先 + 控制器兜底）

```mermaid
sequenceDiagram
    participant T as 触发器(全部DONE/删除/手动)
    participant R as ResourceScopeService
    participant WF as WorkflowInstance/Engine
    participant WG as WorkgroupService
    participant SS as SessionService
    participant GW as GatewayService
    participant C as controller-api
    participant G as agent-gear

    T->>R: releaseForOwner / releaseScope
    R->>R: CAS -> RELEASING（幂等：RELEASING/RELEASED 直接返回）
    R->>SS: 查询 resourceScopeId 下全部未结束会话
    R->>WF: 子工作流 RUNNING/REWORK 节点收敛 FAILED(RESOURCE_SCOPE_RELEASED)
    R->>WG: 子工作组成员收敛 DESTROYED + 关闭会话 + 归组 ARCHIVED
    R->>SS: 递归关闭全部未结束 ACP 会话(suppressFallback, reason=resource_scope_release)
    R->>GW: 删除 resourceScopeId 下全部 Gateway 并断隧道
    alt 状态曾为 ACTIVE 且有控制器绑定
        R->>C: session:command scope:release(requestId, scopeId)
        C->>G: socket scope:release
        G-->>C: scope:release:result
        C-->>R: scope:result:{requestId}
    else DEGRADED/NONE/无域
        R->>R: 跳过控制器释放
    end
    alt 全部成功
        R->>R: CAS RELEASING -> RELEASED
    else 控制器离线/超时/部分失败
        R->>R: CAS RELEASING -> RELEASE_FAILED + releaseError
    end
```

**平台侧递归收尾口径**（均幂等、可重试、有界并发）：

1. **子工作流**：`WorkflowInstance.find({resourceScopeId: scopeId, _id: {$ne: rootWorkflowId?}})` 中状态为 `RUNNING`/`REWORK` 的 AI 节点经既有状态机收敛为 `FAILED`（`failInfo.source='RESOURCE_SCOPE_RELEASED'`，原因「根工作流资源已释放」），清空自动重试排期，避免关闭会话触发中断自动重试；随后关闭全部未结束会话（`suppressFallback:true`）。
2. **子工作组**：`Workgroup.find({resourceScopeId: scopeId, status:'ACTIVE', deletedAt:null, _id: {$ne: rootWorkgroupId?}})` 逐组成员按既有互斥+CAS 收敛 `CREATING/ACTIVE/FAILED → DESTROYED`（`kind=HUMAN` 例外保持既有口径），关闭成员会话，并将子工作组归档（`status='ARCHIVED'`、`archivedAt` 落时间），避免释放后仍可 `role_create` 新建会话造成泄漏；Worktree 不在此流程删除。
3. **全部未结束 ACP 会话**：`Session.find({resourceScopeId: scopeId, status: {$nin: ['ended']}})` 逐个关闭（`suppressFallback:true`、`reason='resource_scope_release'`，有界并发如 ≤10），失败项记录并标记本次释放失败，其他项继续。
4. **Gateway**：`Gateway.find({resourceScopeId: scopeId})` 删除并通过既有 `port-forward:command` 发送 `tunnel:close`（删除失败记录并标记释放失败）。
5. **根所有者自身**：全部 `DONE` 时各节点会话已结束，仅保留 Worktree；删除根实例时既有节点会话删除/Worktree 清理照旧并行/衔接执行；删除根工作组时既有归档/成员回收/Worktree 选项照旧。
6. **控制器释放**：仅当状态曾为 `ACTIVE` 且 `runtime` 有当前控制器绑定（或仍需重试旧控制器绑定）时执行 `scope:release`；等待上限 60s；控制器离线/已删除/超时/RPC 失败/部分清理失败 → `RELEASE_FAILED` + `releaseError`，平台侧已完成的清理不回滚、不重复。`DEGRADED`/`NONE` 无进程域，平台侧完成后直接 `RELEASED`。
7. **重试**：`retryReleaseResourceScope` 仅 `RELEASE_FAILED` 可调用：CAS → `RELEASING`，重复平台侧幂等收尾（已结束会话/已删 Gateway 自动跳过），并对当前及 `staleBindings` 中的失败控制器绑定重发 `scope:release`；全部成功 → `RELEASED`，否则回 `RELEASE_FAILED` 更新 `releaseAttempts`/`releaseError`。
8. **重新激活**：已 `RELEASED` 的根/继承流程若重新启动 AI 节点/角色会话，`ensureProvisioned` 对 `OWNED` 根执行 `RELEASED → PROVISIONING`、`generation+1`，按当前控制器能力新建进程域；不复用旧域元数据/旧 cgroup。
   - 说明：继承子流程自身不能触发释放，但根重新激活后，子流程后续会话按继承的 `resourceScopeId` 复用根新建立的进程域。
9. **接续换绑**：
   - `continueWorkflowInstance` 成功后，若根 `ResourceScope.isolationMode=SUB_WORKER`：对旧控制器尽力执行 `scope:release`（旧控制器上的进程域），成功记录 `staleBindings` 为 `RELEASED`，失败/离线记录 `staleBindings` 为 `RELEASE_FAILED` + 原因并保留提示；清空当前 `runtime`，将 `controllerId` 更新为新控制器，`status` 重置为 `NONE`（或保持 `DEGRADED` 若新控制器不支持，由下一次 `ensureProvisioned` 判定），`generation+1`。下一次节点会话启动在新控制器按需新建进程域；根最终释放时一并重试旧绑定。
   - 旧控制器上已有 Gateway 关联仍保留 `resourceScopeId`，在根最终释放时统一删除；新控制器会话新创建的 Gateway 同样关联同一 `resourceScopeId`。
10. **对账孤儿域**：控制器重连 `scope:adopted`/对账时若发现根流程已删除/已完成/作用域已 `RELEASED`，下发 `scope:release` 清理；失败则在该域 `staleBindings`/`releaseError` 记录，不静默丢弃。

### 5.6 读模型与前端交互支撑

- **详情读模型**：`ResourceScope.activeSessionCount` / `children` / `gateways` / `canRelease` / `canRetryRelease` 仅在选择 `resourceScope` 字段时按请求批量装配：一次聚合 `Session.countDocuments({resourceScopeId, status:{$nin:['ended']}})`、一次 `$in` 查后代工作流/工作组、一次 `Gateway.find({resourceScopeId})`；对列表场景不装配完整 `resourceScope`，用请求级批量查询派生 `resourceUnreleased`（`WorkflowInstance` / `Workgroup` / `WorkgroupSummary`）。
- **派生操作布尔**（服务端单一来源）：`canRelease = status ∈ {ACTIVE, DEGRADED}`；`canRetryRelease = status === RELEASE_FAILED`；前端不自行比较字符串。
- **归档提醒**：归档前前端读取 `resourceUnreleased` / `resourceScope.status`；`true` 时弹出提醒与快捷「立即释放资源」入口；用户选择仍归档时调用既有 archive 接口（后端不自动释放）；归档后列表/详情继续以 `resourceUnreleased` 展示「资源未释放」标识。
- **子流程继承展示**：子流程 `resourceScopeRelation=INHERITED` 时展示「继承自根流程进程域」+ `resourceScope.rootName`；无独立释放按钮。
- **刷新**：释放/重试 mutation 返回最新 `ResourceScope`；详情页沿用既有轮询刷新状态收敛（`RELEASING` 可短间隔轮询直到终态），不新增 SSE 通道。
- **控制器能力提示**：实例化/创建工作组弹窗读取 `Controller.resourceScopeCapabilities`；`supported !== true` 时展示降级提示并默认仍可提交（服务端收敛 `DEGRADED`）；用户也可在云电脑上显式选择普通共享模式。

### 5.7 可观测性与日志

- 结构化日志（pino 原生签名，变量进字段、错误进 `err`）追加字段：`resourceScopeId` / `scopeId`、`rootKind`、`rootId`、`releaseReason`、`controllerId`、`status`、`releaseAttempts`、`durationMs`、`errorCode`；禁止打印作用域敏感路径？路径可记但仅元数据；不打印任何密钥/令牌/命令输出。
- 关键事件 `info`（一次操作至多一次）：初始化成功/降级、释放开始/结果、重试结果、控制器接管对账、接续换绑旧域处理；高频单进程操作打标统计用 `debug` 或聚合计数，不逐进程打日志。
- OTel span：`resource-scope.init`、`resource-scope.release`、`resource-scope.reconcile`、`resource-scope.continuation`；属性 `resourceScopeRootKind`、`resourceScopeStatus`、`controllerId`、`releaseReason`、清理计数（sessions/gateways/containers/networks/volumes）与耗时。
- 审计日志（`component: 'audit'`）：手动释放/重试记录 `userId`、`tenantId`、`resourceScopeId`、`rootKind/rootId`、结果，不含任何凭据。
- 控制器侧释放细节以 `scope:release:result.details` 返回到平台并落结构化日志，便于定位部分失败重试。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 进程隔离机制 | 进程组/PGID | Linux cgroup v2 子树 + `cgroup.kill` | **cgroup v2 子树** | PGID 无法约束 `setsid`/`nohup`/双 fork；cgroup v2 按所属关系管理全部后代，原子清理；Ubuntu 24.04 + Sysbox 可得 |
| 容器纳管 | DinD 嵌套引擎 | 轻量 Docker 染色代理 + labels | **轻量代理 + labels** | 复用宿主镜像缓存/工具链，无嵌套引擎开销；按标签精准清理，不误伤其他域/宿主 |
| 控制器形态 | 新增临时 Controller/ControllerKey | 复用主 `agent-gear` 与既有控制器连接 | **复用主 `agent-gear`** | 不引入额外注册/密钥/连接与生命周期复杂度；沿用既有 `controllerId` 与下行通道 |
| 进程域存活与重启 | 随主进程生命周期 | 独立存活 + 本地元数据接管 | **独立存活 + 落盘元数据** | 升级/异常重启不误杀运行中服务/容器，可继续执行与释放 |
| 释放顺序 | 先控制器后平台 | 平台侧递归收尾 + 控制器清理 | **平台侧优先、控制器兜底** | 控制器离线时平台状态仍能确定收敛、可重试；平台清理天然幂等 |
| 释放失败表达 | mutation 抛错 | 状态 `RELEASE_FAILED` + 返回错误原因 | **状态化失败** | 部分成功（平台已清理、控制器离线）不能被错误整体回滚；页面可观测可重试 |
| 不支持控制器 | 拒绝创建/实例化 | 自动降级 `DEGRADED` + 提示 | **自动降级 + 提示** | 不阻断业务；仍回收平台侧会话/Gateway；用户明确感知能力边界 |
| 显式普通共享模式 | 创建空 ResourceScope | 不创建作用域文档 | **不创建** | 共享模式无需进程域状态展示，避免与 `DEGRADED` 语义混淆；既有数据/接口零负担 |
| 宿主无 Docker | 初始化失败 | 跳过 Docker 代理 | **跳过并继续** | 进程域与后台进程清理仍有效，环境差异不阻断流程 |
| 网络隔离 | 一期做 Network Namespace | 共享宿主网络 | **一期共享** | 保证外网访问、宿主 `dockerd` 与 Gateway 转发零额外复杂度；后续再演进 |
| Worktree | 纳入资源域释放 | 全部 `DONE` 保留、删除实例清理 | **保留现状** | 避免 PR 合并/代码检视前误删 |
| 普通共享模式与派生子流程 | 派生时可新建域 | 递归继承，不自建 | **强制递归继承** | 防止子流程脱离父管控；销毁权威唯一避免误杀父/兄弟流程 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 云电脑 host 内核支持 cgroup v2（Ubuntu 24.04）且 Sysbox 委托 cgroup 目录可写 | 不可用时初始化降级 `DEGRADED` |
| 依赖 | 宿主 Docker Engine API（`/var/run/docker.sock`）可选 | 不可用时跳过染色代理，仅 cgroup 纳管 |
| 依赖 | 既有 `controller-api` Socket.IO 连接与 `session:command` Redis 通道 | 复用既有认证与 traceparent 信封；不新增临时 Controller/Key |
| 依赖 | 既有 `WorkflowInstance` 完成/删除、`Workgroup` 归档/删除、`SessionService.close`、`GatewayService` | 根触发与递归收尾挂接在既有生命周期语义上，不改变既有接口返回口径 |
| 依赖 | 既有工作流引擎/工作组状态机与实例锁 | 子流程节点/成员收敛须遵守既有 CAS/互斥/锁纪律，避免与自动重试/归档竞态 |
| 约束 | 一期仅云电脑 Linux 能力实现 | 本地控制器上报不支持 → 自动 `DEGRADED`；协议字段预留 |
| 约束 | 共享宿主网络，无 NetNS | Gateway 端口映射与宿主服务转发口径不变 |
| 约束 | 不承诺拦截绕过注入环境的直接宿主 Socket 调用 | 域内进程若忽略 `DOCKER_HOST` 直连原始 `/var/run/docker.sock` 可绕过打标；按受管资源口径管理，需在暴露指引/文案中避免承诺强制安全隔离 |
| 约束 | 释放动作有界超时（init 30s / release 60s） | 超时按 `DEGRADED`/`RELEASE_FAILED` 收敛，不无限阻塞流程/页面 |
| 约束 | 单实例进程内互斥沿用既有部署约束 | 跨实例竞争由状态机 CAS + 幂等清理兜底 |
| 约束 | 生产 `autoIndex=false` | 新集合/索引由迁移机制创建（下游实现方案细化） |

## 7. 项目结构（模块归属）

> 本节点只界定模块归属与职责边界，不展开文件级改动；具体文件与改动清单由下游「实现方案」节点输出。

| 归属 | 模块 | 职责边界 |
|---|---|---|
| 契约 | `contracts/resource-scope.graphql`、`workflow.graphql`、`workgroup.graphql`、`agent-controller.graphql`、`gateway.graphql`、`agent-controller-websocket.md`、`agent-session-websocket.md`、`pty-websocket.md` | 新增/增补 GraphQL 类型、入参、字段与 WebSocket/PTY 载荷字段；只增不改既有语义 |
| `servers/agent-api` | 模型层 | 新增 `ResourceScope` 模型；既有 `WorkflowInstance`/`Workgroup`/`Session`/`Gateway`/`Controller` 字段增量与索引 |
| `servers/agent-api` | 领域服务层 | `ResourceScopeService`（归属/状态机/释放编排/对账/读模型）；工作流引擎/实例/接续、工作组、会话、Gateway、控制器能力/会话启动链路集成 |
| `servers/agent-api` | GraphQL 层 | 新增释放/重试 mutation 与读模型字段装配；`InstantiateWorkflowInput`/`CreateWorkgroupInput` 增量；权限与错误码映射 |
| `servers/controller-api` | 注册与命令路由 | `register` 能力白名单归一化并写 `controllers.resourceScopeCapabilities`；订阅 `session:command` 的 `scope:*` 命令并定向下发；接收结果写入 Redis 结果键与 `scope:status`；`acp:start`/`acp:resume`/`acp:fork`/`acp:rebuild` 透传 `resourceScopeId` |
| `packages/agent-controller`（`agent-gear`） | 进程域管理 | ScopeManager（cgroup v2 初始化/进程入域/环境注入/释放/元数据/接管）；Docker 染色代理；`AcpSpawner`/`AcpSessionBridge`/`PtyManager` 作用域绑定；`register` 能力上报与 `scope:*` 事件处理 |
| `apps/agent-web` | 前端页面/组件 | 进程域资源面板、隔离模式选择与能力降级提示、归档提醒弹窗、子流程继承标识、`资源未释放` 标识；复用既有轮询与错误提示模式 |
| `docs/knowledges/domain` | 领域模型 | 新增 E0 资源进程域上下文；同步更新受影响上下文与索引/地图/术语表 |

## 8. 测试策略（边界声明）

> 本节点不展开测试矩阵、用例清单与测试文件级改动；下游「实现方案」节点负责拆解。技术设计层面的验证关注点：

- **状态机与幂等**：所有状态迁移以 CAS 验证并发/重复触发释放/重试/重激活/对账收敛一致。
- **归属与递归**：覆盖 `USER` 根创建、`SESSION` 派生继承（多层嵌套）、`AUTOMATION` 不建域、子流程终态不触发根释放、根释放递归收尾子流程与子工作组。
- **执行侧隔离**：cgroup v2 进程逃逸（`setsid`/`nohup`/双 fork）、PTY 入域、Docker 标签注入与按标签精准清理、宿主无 Docker 降级、主 `agent-gear` 重启接管不误杀。
- **接口契约**：GraphQL 增量与字段派生、控制器 WS/Redis 命令结果与超时、旧版控制器能力缺省降级、读写权限与租户/工作区隔离。
- **前端交互**：隔离模式选择与降级提示、归档提醒与快捷释放、继承标识、释放/重试状态收敛与轮询不抖动（按前端测试分层规范）。

## 9. 验收标准（方案评审）

- [ ] 产品方案（PRD）评审通过，覆盖背景与目标、用户分析、功能与验收、用户流程、页面描述、异常边界。
- [ ] 技术方案评审通过，覆盖技术架构、API 契约、数据模型、核心机制、技术决策与非功能需求；不包含任务拆解/测试矩阵/实现步骤。
- [ ] 领域模型已同步更新（E0 资源进程域新上下文 + 受影响上下文 + 索引/地图/术语表）。
- [ ] 契约增量评审通过（GraphQL、控制器 WS/Redis、PTY/ACP 载荷），全部为追加式兼容变更。
- [ ] 一期范围与降级边界明确（云电脑 Linux；本地控制器预留；共享网络；Worktree 保留现状）。

## 10. 相关文档

- 产品方案：[[../../product/draft/20261214-workflow-resource-scope.md]]
- 领域模型：
  - [[../../knowledges/domain/E0-资源进程域/00-上下文概览.md]]
  - [[../../knowledges/domain/E0-资源进程域/01-聚合与实体.md]]
  - [[../../knowledges/domain/60-工作流/00-上下文概览.md]]
  - [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]
  - [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]
  - [[../../knowledges/domain/70-模型网关/00-上下文概览.md]]
  - [[../../knowledges/domain/30-控制器/00-上下文概览.md]]
- 相关规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 相关历史方案：[[20261213-feat-workgroup-stability-hardening.md]]、[[20261212-feat-workgroup-worktree-modes.md]]
