---
description: 修复 admin-api 与 cloud-controller 中容器镜像工作负载的依赖图校验、管理端启动默认镜像与兼容性、执行计划配额及容器镜像脚本约束缺陷（Issue #973）
type: Permanent
---

# 云容器镜像依赖校验与执行计划配额修复 - 技术方案

**功能名称**: 云容器镜像依赖校验与执行计划配额修复  
**关联 PRD**: [20270102-workload-container-validation-quota.md](../../product/draft/20270102-workload-container-validation-quota.md)  
**技术提案版本**: v1.0  
**创建日期**: 2027-01-02  
**作者**: ZeroAsh Agent  
**feat-branch**: `feature/20270102-workload-container-validation-quota`  
**领域模型影响**: `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`

---

## 1. 概述

### 1.1 背景

`20261230` 方案在 `cloudworkloads` 中引入 `workloadKind='container'`，以 `ubuntu-container` / `nixos-container` 表达云容器基础镜像，并通过 `dependsOnWorkloadIds` 建立标准/Harness 工作负载与基础镜像的归属关系；同时约定 `container` 节点仅表达镜像归属、不进入 `workloadPlan`、不占 10 条执行计划配额、不可在运行期安装。

该方案落地后，`admin-api` 与 `cloud-controller` 在多处实现未完整兑现上述不变量，导致：

1. `admin-api` 更新工作负载依赖时仅检查当前节点子树，不检查依赖它的上游节点；修改被依赖节点可构造上游工作负载同时传递依赖两个 `container` 节点的非法状态。
2. `admin-api` 的 `adminStartCloudContainer`：
   - 未校验所选 `workloads` / `workloadIds` 与目标 `containerKey` 的镜像兼容性；
   - 先按含 `container` 节点的结果执行 `resolveWorkloadPlan` 的 10 条上限校验，之后才过滤 `container` 节点，导致 `container` 节点占用配额；
   - 未传 `containerKey` 时不读取 `ubuntu-container` 的最新 `containerImage`，也不落库 `containerKey`。
3. `cloud-controller` 的 `WorkloadPlanDefinition` 未透传 `workloadKind`，`resolveFallbackWorkloadPlan` 与 `resolveRuntimeWorkloadPlan` 将 `container` 节点计入 `result` 并参与 10 条配额校验，且兜底启动路径会把 `container` 节点写入 `cloudcontainers.workloadPlan`；运行期安装端点也未显式拒绝 `container` 类型负载。
4. `admin-api` 仅对 `CONTAINER` 放宽了「至少一个脚本非空」，但未禁止为其保存非空 `initScript` / `postScript`。

本提案定义以上缺陷的修复设计，只描述技术约束与契约口径；任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 依赖图全局单一容器不变量 | 新建与更新工作负载时，候选依赖图上任一节点直接/传递可达的 `container` 节点集合大小恒 ≤ 1；违反时拒绝并保持数据不变 |
| G2 | 管理端启动默认镜像与兼容校验 | 缺省 `containerKey` 解析 `ubuntu-container` 并读取最新 `containerImage` 且落库 `containerKey`；显式 key 校验可用性；所选负载与目标镜像不兼容时拒绝 |
| G3 | 执行计划配额口径统一 | `admin-api` 与 `cloud-controller` 在显式计划、兜底计划与运行期计划中均在计数前跳过 `container` 节点；10 条可执行工作负载 + 镜像依赖可正常执行 |
| G4 | 执行计划纯净 | 新写入的 `cloudcontainers.workloadPlan` 不含 `container` 节点；运行期安装显式拒绝 `container` 类型目标 |
| G5 | 容器镜像脚本约束 | `CONTAINER` 工作负载的 `initScript`/`postScript` 仅允许为空（空白归一为 `null`），非空拒绝 |
| G6 | 无破坏性变更 | GraphQL schema 字段、数据库集合/索引/迁移、Redis 缓存与多租户边界均无结构变更；旧调用方式保持可用 |

### 1.3 范围

**在范围内**

- `servers/admin-api`：
  - `CloudWorkloadService` 依赖图校验（全图可达容器集合校验）与 `CONTAINER` 脚本约束；
  - `adminStartCloudContainer` 的默认基础镜像解析、`workloads` / `workloadIds` 兼容校验、`container` 节点配额排除。
- `servers/cloud-controller`：
  - 工作负载只读实体到 `WorkloadPlanDefinition` 的 `workloadKind` 透传；
  - `resolveFallbackWorkloadPlan` / `resolveRuntimeWorkloadPlan` 跳过 `container` 节点（不入计划、不占 10 条配额）；
  - `POST /internal/containers/:containerId/workloads` 显式拒绝 `container` 类型目标；
  - 执行侧对历史/异常计划中 `container` 节点的纵深防御跳过。
- 契约与文档：
  - `contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md` 的校验语义、错误文案与说明同步更新（无 schema 结构变更）；
  - 对应 PRD、本提案与领域模型文档同步更新。
- 领域模型同步：`docs/knowledges/domain/40-云资源与Harness/` 与 `01-通用语言-术语表.md`。

**不在范围**

- 不新增或修改 GraphQL/OpenAPI 字段、枚举与操作；不改动前端 `apps/admin-web` / `apps/agent-web` 的页面结构与交互（既有页面保留，服务端校验错误通过既有错误展示路径呈现）。
- 不修改 `agent-api` 的创建云容器、镜像目录过滤、镜像快照、休眠唤醒与 GitHub 项目设置逻辑；其既有 `resolveCreateWorkloadPlan` / 兼容校验口径作为参照保持不变。
- 不新增数据库迁移，不自动清洗历史脏数据（历史 `container` 节点上的脚本或旧执行计划由执行侧跳过，不落库改写）。
- 不新增或修改缓存、事件频道、消息载荷与错误码枚举；不改变鉴权模型与租户可见性边界。
- 不展开任务拆解、测试矩阵、上线步骤、测试用例清单与文件级改动。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Admin["管理面（admin-api）"]
        AW["admin-web\n工作负载管理 / 云容器管理"] -->|GraphQL| AA["admin-api\nCloudWorkloadService\nCloudContainer Resolver"]
        AA -->|读写| CW[("Mongo: cloudworkloads\nstandard / harness / container")]
        AA -->|"POST /internal/containers\nimage + containerKey +\nworkloadPlan / workloadIds"| CC
        AA -->|读取只读镜像| CDB[("Mongo: cloudcontainers")]
    end

    subgraph Control["控制面（cloud-controller）"]
        CC["cloud-controller\nContainerService\nInternal API Router\nWorkloadPlan 展开"]
        CC -->|只读| CW
        CC -->|写入| CDB
        CC --> WD["WorkloadDispatcher\ninit / runtime / post\n执行计划与执行日志"]
        WD -->|workload:run| K8S["K8s Sysbox Pod / worker"]
    end

    subgraph Rules["本次修复的规则边界"]
        R1["依赖图全图校验\n任一节点可达 container ≤ 1"]
        R2["container 节点不入 workloadPlan\n不计 10 条配额"]
        R3["管理端默认镜像解析\n兼容性校验"]
        R4["CONTAINER 禁止非空脚本\n运行期拒绝 container 目标"]
    end

    AA -.-> R1
    AA -.-> R3
    AA -.-> R4
    CC -.-> R2
    CC -.-> R4
```

### 2.2 技术栈

| 层级 | 选型 | 说明 |
|---|---|---|
| 运行时 | Node.js 24 + TypeScript strict | 沿用 `<service>` ESM 结构 |
| API | GraphQL（admin-api，Yoga） + 内部 REST（cloud-controller） | 无 schema 结构变更，仅校验语义与错误文案更新 |
| 数据存储 | MongoDB + Mongoose | 复用既有 `cloudworkloads` / `cloudcontainers` 字段，无索引/迁移变更 |
| 编排数据 | 内存内工作负载定义快照与执行计划 | `WorkloadPlanDefinition` 扩展透传 `workloadKind` |
| 测试与规范 | Vitest（后续由实现方案定义用例） | 遵循 `docs/engineering/common-rules.md` / `backend-rules.md` |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph AdminAPI["admin-api"]
        WLS["CloudWorkloadService\n依赖图候选校验\nCONTAINER 脚本校验"]
        WLP["工作负载计划展开\n容器节点感知\n兼容性解析"]
        CCR["adminStartCloudContainer\n默认镜像解析\n计划/兼容校验"]
        WLS --> WLP
        WLP --> CCR
    end

    subgraph CloudController["cloud-controller"]
        Repo["WorkloadRepository / Entity\nworkloadKind 已存在"]
        Def["WorkloadPlanDefinition\n透传 workloadKind"]
        FP["resolveFallbackWorkloadPlan\n跳过 container"]
        RP["resolveRuntimeWorkloadPlan\n跳过 container"]
        Route["internal-api\n启动 / 运行期安装路由"]
        Disp["WorkloadDispatcher\n执行侧纵深跳过"]
        Repo --> Def
        Def --> FP
        Def --> RP
        FP --> Route
        RP --> Route
        Route --> Disp
    end
```

| 模块 | 职责 | 关键设计点 |
|---|---|---|
| `admin-api` 工作负载定义服务 | 校验并持久化工作负载定义 | 新版依赖图校验覆盖反向上游；`CONTAINER` 脚本必须为空 |
| `admin-api` 工作负载计划服务 | 将显式选择 + 定义快照展开为执行计划 | 感知 `workloadKind`，`container` 节点在 DFS 内跳过且不计数；提供可达容器/兼容性解析纯函数 |
| `admin-api` 管理端容器启动 resolver | `adminStartCloudContainer` 的镜像与计划解析 | 缺省 key 解析 `ubuntu-container`；双路径（`workloads`/`workloadIds`）兼容校验；过滤后配额 |
| `cloud-controller` 工作负载仓储与定义快照 | 把只读 `cloudworkloads` 定义提供给计划展开 | 现有实体已有 `workloadKind`，补齐到 `WorkloadPlanDefinition` 与批量收集 |
| `cloud-controller` 计划展开纯函数 | 兜底启动与运行期安装计划展开 | 跳过 `container` 节点不入结果、不占配额；保留依赖先序、去重与环检测 |
| `cloud-controller` 内部路由 | 校验请求并触发执行 | 运行期安装显式拒绝目标为 `container`；错误映射沿用 `400 INVALID_WORKLOAD` |
| `cloud-controller` 工作负载调度器 | 执行 init / runtime 批次并写日志 | 对历史/异常计划中的 `container` 条目防御性跳过，不执行脚本、不产生执行记录 |

---

## 3. API 契约设计

### 3.1 GraphQL Schema 与校验语义

#### 3.1.1 `contracts/admin-cloud-workload.graphql`

- **Schema 结构无变更**：`CloudWorkloadKind` 仍为 `STANDARD | HARNESS | CONTAINER`，`CloudWorkload` / `CreateCloudWorkloadInput` / `UpdateCloudWorkloadInput` 字段不变。
- **校验语义更新**（契约注释与错误文案同步）：
  1. `CONTAINER` 的 `initScript` / `postScript` 必须均为空：空白内容归一为 `null`；任一非空返回错误 `container workload cannot have scripts`。`STANDARD` / `HARNESS` 仍保持「至少一个脚本非空」。
  2. 依赖图约束在创建与更新时均按**保存后的完整依赖图**校验：任一新节点及既有节点直接或传递可达的 `container` 节点数不得超过 1；超限返回既有错误 `workload cannot depend on multiple containers`。更新场景必须覆盖「编辑节点被其他节点依赖（反向上游）」的情形。
  3. 既有规则不变：`CONTAINER` 禁止声明依赖（`container workload cannot have dependencies`）；依赖 ≤5、存在、非自身、无环；`containerKey`/`containerImage` 校验与不可变规则不变。

#### 3.1.2 `contracts/admin-cloud-container.graphql`

- **Schema 结构无变更**：`adminStartCloudContainer` 的入参/返回类型保持现状。
- **语义补充**：
  1. `containerKey` 缺省或空白时，按 `ubuntu-container` 解析目标镜像并读取其当前 `containerImage`；容器落库 `containerKey` 为 `ubuntu-container`。若数据库缺失 `ubuntu-container` 或该项无镜像，回退控制面默认 `WORKER_IMAGE` 并保留 `containerKey: ubuntu-container`（记录 warn），不阻断启动。
  2. 显式 `containerKey` 不存在或无可用镜像时，保持错误 `container image is not available: <key>`。
  3. 所选 `workloads` / `workloadIds`（含传递依赖）必须与目标 `containerKey` 兼容：绑定其他镜像的负载返回 `workload is incompatible with selected container: <name>`；未绑定镜像的通用负载兼容任意目标镜像。
  4. 执行计划展开后按可执行工作负载计数：`container` 节点不进入计划、不占 10 条配额；可执行条目超过 10 条仍返回 `expanded workloads exceed 10`。
  5. 显式 `workloads` 中包含与目标一致的 `container` 节点时视为兼容镜像声明并跳过执行计划；不兼容时按兼容性错误拒绝。

### 3.2 内部 REST、事件与错误码

#### 3.2.1 `contracts/cloud-controller-websocket.md`（A.2.2 启动容器）

- `workloadPlan` 的 10 条上限语义明确为「可执行标准/Harness 条目数」；`container` 节点不得出现在 `workloadPlan` 中，也不计入 10 条上限。
- 仅传 `workloadIds` 的兼容旧调用经只读定义兜底展开时：
  - 跳过 `workloadKind === 'container'` 节点：不推入 `effectivePlan`，不参与 10 条计数；
  - 仍校验输入 `workloadIds` 为已存在、去重、输入长度 ≤10 与依赖完整性/无环；
  - 兼容旧调用的 `workloadIds` 落库顺序语义保持不变，但兜底展开得到的 `workloadPlan`（仅用于执行与落库计划）不含 `container` 节点。
- 错误映射不变：展开失败返回 `400 INVALID_WORKLOAD`，错误文案保持 `expanded workloads exceed 10` / `dependency cycle detected` / `workload not found` / `dependency workload not found: <id>`。

#### 3.2.2 `contracts/cloud-controller-websocket.md`（A.2.5 运行期安装）

- 目标 `workloadId` 对应 `workloadKind === 'container'` 时，显式返回 `400 INVALID_WORKLOAD`，消息 `container workload cannot be installed at runtime`。
- 目标为 `standard` / `harness` 时，其传递依赖中的 `container` 节点在计划展开中跳过，不执行、不计 10 条配额、不计入 `entries`。
- 错误码集合不变（`INVALID_WORKLOAD` / `NOT_FOUND` / `CONTAINER_NOT_ONLINE` / `CONTAINER_BUSY` 等）。

#### 3.2.3 事件与错误码汇总

- **无新增事件**：不改动 `workload:run`、`workload:result`、`harness:specs` 等 Socket.IO 事件及载荷。
- **无新增错误码枚举**：仅新增/复用以下错误文案：
  - 新增：`container workload cannot have scripts`（admin-api GraphQL 错误消息，经既有错误映射返回）
  - 复用：`workload cannot depend on multiple containers`
  - 复用：`workload is incompatible with selected container: <name>`
  - 复用：`container image is not available: <key>`
  - 复用：`container workload cannot be installed at runtime`
  - 复用：`expanded workloads exceed 10`
- `admin-api` 的 `toGraphQLError` 映射规则不变（非 `GraphQLError` 统一包装为 `INTERNAL_SERVER_ERROR` 并保留消息文案）。

### 3.3 鉴权与多租户边界

- **无变更**：
  - `admin-api` 工作负载管理与 `adminStartCloudContainer` 继续要求管理员 JWT（`assertAdmin`，含首次改密守卫）；
  - `cloud-controller` 内部 REST 继续使用内部 Bearer 鉴权中间件；
  - 工作负载可见性（`visibility` / `visibleTenantIds`）只作用于前台 `agent-api` 与后台目录读取，本次不改变可见性判定；
  - 本次新增校验均为全局管理面/内部链路约束，不引入跨租户数据访问；错误文案仅包含工作负载名称或镜像标识，不泄露脚本内容或敏感配置。

---

## 4. 数据模型

### 4.1 数据库

**无集合、字段、索引与迁移变更。** 既有模型已具备所需字段，本次只收紧写入与展开语义：

| 集合 | 字段 | 本次语义 | 结构变更 |
|---|---|---|---|
| `cloudworkloads` | `workloadKind` | 已含 `standard` / `harness` / `container`；cloud-controller 只读实体已有该字段，扩展透传至计划定义 | 无 |
| `cloudworkloads` | `containerKey` / `containerImage` | 仅 `container` 有效；管理端缺省启动读取 `ubuntu-container.containerImage` | 无 |
| `cloudworkloads` | `initScript` / `postScript` | `container` 必须为空（空白归一 `null`），非空拒绝；标准/Harness 规则不变 | 无（服务层校验） |
| `cloudworkloads` | `dependsOnWorkloadIds` | 写入前按候选全图校验任一节点可达 `container` 集合 ≤1 | 无 |
| `cloudcontainers` | `workloadPlan` | 新写入仅含可执行条目，不含 `container`；`container` 不占 10 条上限 | 无 |
| `cloudcontainers` | `image` / `containerKey` | 管理端启动缺省路径记录 `containerKey: ubuntu-container` 与实际解析镜像 | 无 |
| `cloudhosts` | `containerKey` / `containerImage` / `containerWorkloadId` | 不受影响（前台创建与唤醒链路不变） | 无 |

**历史数据口径**：

- 不新增迁移脚本自动改写既有文档。
- 历史 `container` 行若已保存非空脚本：新逻辑下不会被任何计划展开放入执行计划，执行侧对历史计划中的 `container` 条目也跳过；管理员后续编辑该行时，按「更新后最终状态」校验，需清空脚本后方可保存其他字段修改。
- 历史 `cloudcontainers.workloadPlan` 若包含 `container` 条目：执行侧防御性跳过，不执行脚本、不产生执行记录；新写入不再产生该类条目。

### 4.2 缓存

- **无变更**：不新增/修改 Redis 缓存键、TTL 或进程内缓存；不缓存依赖图校验结果或计划展开结果。
- 管理端与内部服务每次操作均基于当前数据库定义做一次性内存计算，保证规则变更立即生效，不存在缓存一致性窗口。

---

## 5. 技术设计要点

> 本节定义必须满足的算法语义与不变量，不规定具体文件位置、函数签名或代码级写法。

### 5.1 依赖图全图校验设计

```mermaid
flowchart TD
    A[收到创建/更新请求] --> B[构造候选依赖图\n现有全图 + 本次节点的候选依赖]
    B --> C{从编辑节点出发\n是否检测到依赖环?}
    C -->|是| D[拒绝 dependency cycle detected]
    C -->|否| E[计算每个节点直接或传递\n可达的 container 节点集合]
    E --> F{任一节点集合大小 > 1?}
    F -->|是| G[拒绝 workload cannot depend on multiple containers]
    F -->|否| H[通过校验，写入候选依赖]
```

| 不变量 | 设计口径 |
|---|---|
| 候选图语义 | 更新时以「当前全图 + 该节点的新 `dependsOnWorkloadIds` 覆盖旧边」构造候选图；创建时新增候选节点与候选边后校验。校验只读当前快照，不写库。 |
| 覆盖范围 | 必须校验全图所有节点的可达 `container` 集合（或等价地校验编辑节点自身子树 + 全部可达该节点的反向上游节点）；不得仅检查编辑节点子树。 |
| 环检测 | 保留从编辑节点出发的环检测，错误文案 `dependency cycle detected` 与既有口径一致；候选图覆盖新边后，任何新环必然经过被编辑节点。 |
| 容器节点约束 | `container` 节点依赖必须为空（既有 `container workload cannot have dependencies`），参与候选图时可达容器集合为自身。 |
| 成本边界 | 图规模为平台工作负载目录（数十至上百节点），单次管理端写操作全图遍历可接受；不新增数据库查询模式（仅读取既有字段），不引入缓存或跨请求状态。 |

### 5.2 容器镜像脚本约束设计

- 归一顺序：先按既有规则把空白字符串归一为 `null`，再判断类型规则。
- `CONTAINER`：最终 `initScript`/`postScript` 任一非空 → 抛出 `container workload cannot have scripts`；均为空合法。脚本数值/字节上限校验对非空脚本仍保持既有规则但正常流程不会通过。
- `STANDARD` / `HARNESS`：保持至少一个脚本非空及 16 KiB 上限不变。
- 更新语义：先合并「数据库中现有脚本 + 本次入参覆盖项」得到最终状态，再按上述规则校验；因此历史误填脚本的 `container` 行在未清空脚本前编辑其他字段会被拒绝，显式传 `null`/空白可清空。

### 5.3 管理端启动容器（`adminStartCloudContainer`）设计

```mermaid
sequenceDiagram
    participant Admin as 管理员
    participant A as admin-api
    participant DB as cloudworkloads
    participant C as cloud-controller

    Admin->>A: adminStartCloudContainer(purpose=IDLE, workloads/workloadIds, containerKey?)
    A->>DB: 解析目标镜像（key = 入参.trim() 或缺省 ubuntu-container）
    alt 显式 key 不存在或无镜像
        A-->>Admin: 拒绝 container image is not available: key
    else 缺省且 ubuntu-container 缺失/无镜像
        A->>A: 兜底仅传 containerKey=ubuntu-container<br/>image 省略，记录 warn
    else 解析成功
        A->>A: 记录 targetContainerKey 与 image
    end
    A->>DB: 读取全部工作负载定义（含 kind / containerKey / 依赖）
    A->>A: 校验所选负载（含传递依赖）与 targetContainerKey 兼容<br/>多容器冲突 → workload cannot depend on multiple containers<br/>不兼容 → workload is incompatible with selected container: name
    A->>A: 展开计划并跳过 container 节点<br/>仅对可执行条目校验 ≤10
    A->>C: POST /internal/containers { image, containerKey, workloadPlan?, workloadIds, ... }
    C-->>A: 201 CloudContainer
    A-->>Admin: 容器信息（containerKey / image 反映实际）
```

| 规则 | 设计口径 |
|---|---|
| 目标镜像解析 | `containerKey` 非空白时按 key 查询 `cloudWorkloads`（`workloadKind='container'`），不存在或无 `containerImage` 抛 `container image is not available: <key>`；缺省/空白时固定目标 key 为 `ubuntu-container` 并查询该行，命中则使用其最新 `containerImage`；未命中或无镜像时仅向控制面传 `containerKey: 'ubuntu-container'`（`image` 省略，由控制面回落 `WORKER_IMAGE`）并记录结构化 warn 日志，保证 `containerKey` 落库不再为 `null`。 |
| 兼容性判定 | 给定工作负载定义全图，解析每个负载直接/传递依赖的 `container` 节点集合：集合为 0 个 → 通用负载，兼容任意目标；恰为 1 个且其 `containerKey === targetContainerKey` → 兼容；为 1 个但不相等 → 抛 `workload is incompatible with selected container: <name>`（`name` 取被选中的显式负载名；依赖图自身出现多容器时先抛 `workload cannot depend on multiple containers`）。 |
| `workloads` 路径 | 在一次定义快照查询内完成：参数/重复选择校验既有逻辑不变；计划展开对 `container` 节点做兼容判断后跳过，不推入计划、不参与条数上限；可执行条目 >10 才抛 `expanded workloads exceed 10`；下发的计划与派生 `workloadIds` 仅含可执行条目；全选 `container` 节点时计划为空数组，容器按无初始化负载启动。 |
| `workloadIds` 兼容路径 | 仍需读取定义快照校验兼容性（缺失目标 ID 返回 `workload not found`、多容器冲突/不兼容按上述文案拒绝），通过后沿用既有协议仅下发 `workloadIds`、不预先下发 `workloadPlan`，由 `cloud-controller` 兜底展开（其配额修复见 5.4）。 |
| 幂等与副作用 | 解析与校验全部在调用控制面之前完成；校验失败不创建容器、不调用控制面、不产生计费或生命周期回调副作用。 |

### 5.4 执行计划展开与配额设计（admin-api + cloud-controller）

**统一语义**：

- 执行计划只包含 `standard` / `harness` 可执行节点，顺序为依赖先序、去重、显式优先于隐式（既有语义）。
- 遇到 `container` 节点：先做镜像兼容所需的解析（由调用方提供目标 `containerKey` 时校验一致性），**不推入结果数组**，不参与 10 条计数；`container` 节点按不变量无依赖，不会引入额外执行项。
- 配额判断使用跳过 `container` 后的结果长度：`length > 10` → `expanded workloads exceed 10`。
- 环检测与缺失依赖错误仍覆盖遍历过程，文案不变；`container` 节点本身存在性仍需校验。

**cloud-controller 设计**：

| 位置 | 修复后语义 |
|---|---|
| 工作负载定义快照 | `WorkloadPlanDefinition` 扩展 `workloadKind`（及必要的镜像标识透传），`collectWorkloadDefinitions` 批量加载时保留仓库实体已返回的 `workloadKind`；历史定义缺省按 `standard` 处理。 |
| `resolveFallbackWorkloadPlan` | 显式 `workloadIds` 经输入校验后进入展开；DFS 访问 `container` 节点时完成状态标记后直接返回，不产生产出条目；`result.length` 仅统计可执行节点并与其上限比较；全为 `container` 时返回空计划。 |
| `resolveRuntimeWorkloadPlan` | 显式目标节点若为 `container`，由路由层前置显式拒绝；隐式依赖遇到 `container` 节点时跳过不产出；配额按跳过后的可执行条目计算。 |
| 运行期安装路由 | 在展开计划前判断目标定义 `workloadKind === 'container'` → 返回 `400 INVALID_WORKLOAD` / `container workload cannot be installed at runtime`；目标非容器时其依赖中的容器节点由解析器跳过。 |
| 启动路由兜底 | 仅 `workloadIds` 且无显式 `workloadPlan` 时调用兜底展开得到 `effectivePlan`，其内容不含 `container`；`workloadIds` 落库语义沿用既有契约（兼容旧调用按选择顺序），但 `cloudcontainers.workloadPlan` 不出现 `container` 节点。 |
| 执行侧纵深防御 | `WorkloadDispatcher` 在加载定义/映射执行项时，对任何仍出现在历史或异常计划中的 `container` 条目跳过：不生成执行项、不执行初始化/清理脚本、不写 `cloudworkloadlogs`；不改变既有空脚本跳过与删除占位规则。 |

```mermaid
flowchart LR
    A["显式 workloadIds / 运行期 workloadId"] --> B["collectWorkloadDefinitions\n(含 workloadKind)"]
    B --> C{"节点 workloadKind\n=== container?"}
    C -->|运行期显式目标| D["400 INVALID_WORKLOAD\ncontainer workload cannot be installed at runtime"]
    C -->|依赖节点| E["跳过：不入 result\n不计配额"]
    C -->|普通节点| F["按后序加入任务列表"]
    F --> G{"可执行条目 > 10?"}
    G -->|是| H["expanded workloads exceed 10"]
    G -->|否| I["返回仅含可执行节点的计划"]
```

### 5.5 前后端与模块协作不变量

- **写入语义收敛在写方**：`admin-api` 是 `cloudworkloads` 唯一写方，依赖图与脚本约束在服务层强制；`cloud-controller` 只读镜像已经具备 `workloadKind` 字段，仅需在计划定义中保留，不新增写表字段。
- **计划生成方负责配额**：`admin-api` 生成显式计划前完成过滤与计数；`cloud-controller` 在兜底/运行期展开时独立保证同一口径，互不依赖对方已修复的假设（新旧版本混合部署时仍稳定）。
- **前端不承担边界**：管理端启动对话框不新增基础镜像选择器，也不以隐藏不兼容工作负载作为安全边界；服务端拒绝后沿用既有对话框错误提示展示。

---

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 备选方案 | 最终选择 | 理由 |
|---|---|---|---|---|
| D1 | 依赖图校验范围 | A：继续仅查编辑节点子树；B：仅查反向上游；C：候选全图所有节点可达容器集合 | **C** | 全图校验语义最直接、覆盖任意多跳反向依赖与未来扩展；工作负载目录规模小，单次写操作全图遍历成本可忽略；错误文案统一为既有 `workload cannot depend on multiple containers` |
| D2 | `CONTAINER` 非空脚本处理 | A：静默归一为空并保存；B：拒绝保存并报错 | **B** | 避免静默丢弃管理员输入与掩盖误用；与「容器镜像只表达镜像归属」语义一致；契约明确错误文案 `container workload cannot have scripts` |
| D3 | 显式 `CONTAINER` 节点进入 `workloads` 选择时的行为 | A：直接拒绝；B：视为镜像声明跳过（兼容则通过） | **B** | 与 `agent-api` `resolveCreateWorkloadPlan` 语义一致：容器节点兼容校验通过后不推入计划；显式不兼容仍报兼容性错误；全选容器节点时等价无初始化负载 |
| D4 | 管理端缺省镜像解析兜底 | A：必须存在 `ubuntu-container` 否则报错启动失败；B：优先读取数据库行，缺失/无镜像回落 `WORKER_IMAGE` 并记录 warn 且保留 `containerKey='ubuntu-container'` | **B** | 内置预置项正常恒存在，优先兑现「管理员修改 Ubuntu 镜像地址后生效」；同时保持无预置历史/异常环境的后向兼容，不阻断管理端启动，并通过 warn 暴露配置问题 |
| D5 | 配额排除时机 | A：先展开后过滤（现状）；B：DFS 展开时跳过 `container` 节点后再计数 | **B** | 配额必须只统计真实可执行条目；DFS 内跳过不浪费上限、不产生空脚本步骤，也不会把容器节点写入计划 |
| D6 | 运行期显式目标为 `container` 的处理 | A：静默返回空计划或忽略；B：显式返回 `400 INVALID_WORKLOAD` | **B** | 目标是人为发起的安装请求，需要明确反馈原因；与 `agent-api` 既有 `container workload cannot be installed at runtime` 文案一致 |
| D7 | 历史脏数据处理 | A：新增迁移清空脚本/清理已有执行计划；B：不迁移，执行侧防御性跳过，后续编辑需原生清空脚本 | **B** | 避免破坏性改写历史留档与引入迁移风险；跳过 `container` 节点已保证不会误执行；管理员编辑时显式修正即可收敛 |
| D8 | 兼容性校验落点 | A：仅 `cloud-controller` 统一校验；B：管理端启动在 `admin-api` 校验（`workloads` 与 `workloadIds` 两路），`cloud-controller` 负责兜底/运行期计划与运行期目标拒绝 | **B** | `admin-api` 同时拥有完整定义快照（含 `containerKey`）与错误展示链路，可在调用控制面前给出明确错误且无副作用；`cloud-controller` 侧继续保证计划与配额不变量，形成职责清晰的双层防线 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `cloudworkloads` 既有 `workloadKind` / `containerKey` / `containerImage` 字段与 `cloud-controller` 只读实体 | 无需新增模型字段；`cloud-controller` 仅补齐计划定义透传 |
| 依赖 | 既有 `agent-api` 容器选择与工作负载目录口径 | 本次不改动，但其兼容性判定（通用负载兼容任意镜像、绑定镜像须一致）作为统一业务语义参照 |
| 约束 | 契约先行 | 先同步 `contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md` 的校验语义与错误文案，再实现与验证 |
| 约束 | 无破坏性变更 | 不改变 GraphQL schema 结构、内部 REST 请求/响应字段、数据库索引/迁移与 Redis 键空间 |
| 约束 | 滚动升级兼容 | 新版 `cloud-controller` 兼容旧版 `admin-api`（旧版显式计划本就过滤 `container`；仅 `workloadIds` 兜底路径由新版控制面跳过容器节点）；新版 `admin-api` 生成的显式计划与旧版控制面兼容；旧版控制面下仅 `workloadIds` 兜底路径仍可能出现配额误报，需控制面升级后生效（上线顺序由下游实现方案定义） |
| 约束 | 日志规范 | 新增日志遵循 `contracts/observability.md` 与 `common-rules.md`：结构化字段、`logger` 非 console、错误进 `err` 字段，不输出脚本/凭据/请求体 |

---

## 7. 非功能需求

### 7.1 性能

- 依赖图校验在单次请求内读取轻量投影（`dependsOnWorkloadIds`、`workloadKind` 等）并完成内存遍历，复杂度与工作负载数量和依赖边数线性相关；不新增网络调用与持久化写入。
- 计划展开仍为一次定义快照查询 + O(V+E) 遍历；跳过 `container` 节点不会增加额外查询（`collectWorkloadDefinitions` 已是批量 BFS）。
- 无新增缓存命中/失效链路，管理端列表轮询与容器查询性能不受影响。

### 7.2 安全

- 所有校验在服务端强制：管理端界面无法绕过镜像兼容、配额、脚本或依赖约束。
- 不改变管理员 JWT 鉴权、首次改密守卫、内部 Bearer 鉴权与租户可见性边界；不引入跨租户读写。
- 错误文案只返回工作负载名称、镜像 key 等管理面可见信息；日志不包含脚本内容、凭据或完整请求体。
- 禁止 `CONTAINER` 保存脚本同时消除通过容器镜像节点注入可执行脚本的攻击面；历史脏数据执行侧跳过避免遗留脚本被执行。

### 7.3 可观测性

- 缺省 `ubuntu-container` 缺失/无镜像回落 `WORKER_IMAGE` 时记录 `warn` 结构化日志（含 `component` / `event` / `containerKey` 等字段，不含敏感数据），便于发现镜像目录配置异常。
- 运行期安装拒绝 `container` 目标返回既有 `400 INVALID_WORKLOAD`，不新增审计集合；管理端 GraphQL 错误沿既有请求日志与错误映射输出。
- 不新增 span 或指标；依赖图校验与计划展开为同步/单请求内纯计算，沿用既有请求追踪上下文。

### 7.4 兼容性与可维护性

- GraphQL、内部 REST 的请求/响应结构与错误码枚举不变；旧调用方式（未传 `containerKey`、仅传 `workloadIds`、空 `workloads`）保持可用。
- GraphQL schema 无结构变更，前端生成物无需因字段变化重新生成；管理端既有错误提示可展示新增校验消息。
- 领域模型同步更新，避免文档与代码事实继续漂移；后续新增工作负载类型时，计划展开与配额规则以「可执行节点」为统一维度扩展。

---

## 8. 验收标准

- [ ] 产品方案、技术方案、领域模型变更与契约说明同步完成并评审通过。
- [ ] `admin-api` 创建/更新工作负载时对候选全图校验可达 `container` 集合 ≤1；反向依赖更新冲突被拒绝且数据不变。
- [ ] `admin-api` 禁止 `CONTAINER` 保存非空 `initScript`/`postScript`（空白归一为空，错误文案 `container workload cannot have scripts`），且同步契约与领域模型。
- [ ] `adminStartCloudContainer` 缺省 `containerKey` 解析 `ubuntu-container` 最新 `containerImage` 并记录 `containerKey='ubuntu-container'`；显式 key 不可用返回 `container image is not available: <key>`；`workloads` 与 `workloadIds` 两条路径均执行镜像兼容校验；`container` 节点不占 10 条配额。
- [ ] `cloud-controller` 的 `WorkloadPlanDefinition` 透传 `workloadKind`；兜底启动与运行期计划展开跳过 `container` 节点且不占配额；运行期安装 `container` 目标返回 `400 INVALID_WORKLOAD`；兜底启动不再将 `container` 写入 `cloudcontainers.workloadPlan`。
- [ ] 执行侧对历史/异常计划中的 `container` 条目防御性跳过，不执行脚本、不写执行记录。
- [ ] 无数据库迁移、无索引变更、无缓存变更、无新增事件与错误码枚举；既有前台镜像选择、休眠唤醒、GitHub 项目设置与管理端容器流程无回归。
- [ ] 向后兼容旧调用：未传基础镜像默认 Ubuntu；仅传工作负载列表仍走兜底展开；返回结构不变。
- [ ] 下游实现方案补充任务拆解、测试矩阵、上线步骤与文件级改动清单；实现阶段遵循 TDD 红-绿-重构。

---

## 9. 相关文档

- 产品方案：[20270102-workload-container-validation-quota.md](../../product/draft/20270102-workload-container-validation-quota.md)
- 前置产品方案：[20261230-worker-image-selection.md](../../product/draft/20261230-worker-image-selection.md)
- 前置技术方案：[20261230-feat-worker-image-selection.md](20261230-feat-worker-image-selection.md)
- 领域模型：
  - [40-云资源与Harness/00-上下文概览.md](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
  - [40-云资源与Harness/01-聚合与实体.md](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
  - [01-通用语言-术语表.md](../../knowledges/domain/01-通用语言-术语表.md)
- 契约：[admin-cloud-workload.graphql](../../../contracts/admin-cloud-workload.graphql)、[admin-cloud-container.graphql](../../../contracts/admin-cloud-container.graphql)、[cloud-controller-websocket.md](../../../contracts/cloud-controller-websocket.md)
- 开发规范：[common-rules.md](../common-rules.md)、[backend-rules.md](../backend-rules.md)
- 关联 Issue：[Deliay/z-agent-gear#973](https://github.com/Deliay/z-agent-gear/issues/973)
