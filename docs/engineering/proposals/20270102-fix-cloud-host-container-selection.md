---
description: 修复云容器创建丢弃 containerKey、缺省镜像绕过租户可见性校验与 CloudHostHarnessOption 缺少派生 containerKey 的技术提案（Issue #970）
type: Permanent
---

# 云容器基础镜像创建、可见性校验与 Harness 联动修复 - 技术提案

**功能名称**: 云容器基础镜像创建、可见性校验与 Harness 联动修复
**关联 PRD**: [[../../product/draft/20270102-cloud-host-container-selection.md]]
**关联 Issue**: [Deliay/z-agent-gear#970](https://github.com/Deliay/z-agent-gear/issues/970)
**技术提案版本**: v1.0
**创建日期**: 2027-01-02
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20270102-cloud-host-container-selection`
**领域模型影响**: 更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（随本方案同一分支、同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 与运行时 schema 的唯一输入口径。

## 1. 概述

### 1.1 背景

`20261230-feat-worker-image-selection` 已上线云容器多基础镜像能力：基础镜像以 `cloudworkloads(workloadKind='container')` 建模（`ubuntu-container` / `nixos-container`），工作负载通过依赖图归属镜像，创建时支持选择 `CreateCloudHostInput.containerKey` 并落库镜像快照。但当前实现在创建与能力发现链路存在三处缺陷：

1. **P0 阻断：`createCloudHost` 未端到端传递 `containerKey`**
   - GraphQL 契约已声明 `CreateCloudHostInput.containerKey`，服务层输入与创建编排也已支持显式 `requestedContainerKey`；
   - 但 GraphQL 入参到领域服务的透传链路遗漏该字段，导致创建编排始终把 `requestedContainerKey` 视为 `null`，回退到默认镜像 `ubuntu-container`；
   - 表现：选择 NixOS 并勾选 NixOS 工作负载时，工作负载兼容校验以 `ubuntu-container` 为基准而报 `workload is incompatible with selected container`；选择 NixOS 且不勾选工作负载时，实际仍拉起 Ubuntu 容器。
2. **P1 安全：缺省 `containerKey` 绕过默认镜像可见性校验**
   - 现有创建编排仅在「显式传入 `requestedContainerKey` 且解析不到可见容器镜像」时拒绝；
   - 未显式传入时跳过拦截并继续以 `containerImage: null` 回落控制面默认 Ubuntu 镜像，即使 `ubuntu-container` 记录已存在但被设为隐藏且当前租户不在可见名单；
   - 需要区分「基础镜像目录尚未播种（无记录）的历史兼容」与「记录已存在但不可见（必须拒绝）」。
3. **P1 体验/契约：`CloudHostHarnessOption` 未透出派生 `containerKey`**
   - 能力查询返回的 Harness 选项只含 `harnessKey/displayName/source/available`；
   - 自定义 Harness 绑定特定基础镜像后，前台无法判断其镜像归属，新建云容器弹窗在切换基础镜像时无法过滤和清理不兼容 Harness，违背 PRD 功能点 2/3 的联动过滤口径。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 创建请求端到端遵从 `CreateCloudHostInput.containerKey` | 显式传入 `nixos-container` 时创建编排以 NixOS 为基准完成可见性、工作负载/Harness 兼容校验并落库 NixOS 快照 |
| G2 | 解析后的目标基础镜像统一执行可见性校验 | 显式与缺省（默认 `ubuntu-container`）统一校验；记录存在但不可见一律拒绝；仅默认镜像记录不存在且请求未显式指定时保留历史兼容回落 |
| G3 | Harness 能力目录透出派生镜像归属 | `CloudHostHarnessOption` 新增可空 `containerKey`；通用 Harness 为 `null`，绑定镜像的 Harness 返回其直接/传递依赖的基础镜像 slug |
| G4 | 前台按镜像联动过滤与清理 Harness | 新建云容器弹窗只展示与所选基础镜像兼容的 Harness；切换镜像自动清理已选不兼容 Harness 并提示 |
| G5 | 契约、领域模型与实现口径一致，无额外迁移 | 契约新增可空派生字段、零数据库/缓存/事件变更，既有能力与存量云容器零回归 |

### 1.3 范围

**在范围**

- `agent-api` GraphQL 契约与运行时 schema：`CloudHostHarnessOption.containerKey: String`（可空派生字段）；保证既有 `CreateCloudHostInput.containerKey` 契约语义端到端生效。
- `agent-api` 云容器创建编排：目标基础镜像解析与可见性判定统一化，区分「显式指定」「缺省默认」与「记录不存在 vs 记录存在但不可见」。
- `agent-api` 云容器能力查询：为可见 Harness 选项组装派生 `containerKey`（复用既有工作负载依赖图解析口径），保持可见性过滤与既有字段不变。
- `agent-web` 新建云容器弹窗：按所选基础镜像过滤 Harness 选项、切换镜像时清理已选不兼容 Harness（与既有预装工作负载清理一致）并展示清理提示；错误提示覆盖基础镜像不可用与不兼容语义。
- 领域模型同步（见头部）与受影响测试口径/夹具更新（具体测试矩阵由下游「实现方案」节点展开）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 新增基础镜像类型、修改基础镜像目录/依赖图模型、修改 `admin-api` 工作负载 CRUD 与迁移逻辑。
- 云容器生命周期状态机、创建计费/退款逻辑、规格、云存储挂载/归档/恢复、休眠唤醒流程（仅验证镜像快照沿用，不改语义）。
- 运行期工作负载安装兼容拦截、GitHub 项目设置按镜像路由（保持既有行为）。
- 新增 GraphQL 字段以外的 API、OpenAPI/REST 内部接口、WebSocket/SSE 事件、数据库字段/索引/迁移与缓存。
- 内置 Harness 拆分 Ubuntu/NixOS 两份或修改 Harness 注册表下发协议。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web"]
        CAP["云容器能力目录\ncontainerOptions + harnessOptions"]
        DLG["新建云容器弹窗\n基础镜像选择 / 联动过滤 / 清理提示"]
        SUB["createCloudHost\n输入含 containerKey"]
        DLG --> CAP
        DLG -->|"切换基础镜像过滤 Harness 与预装工作负载"| DLG
        DLG --> SUB
    end

    subgraph API["agent-api"]
        GQL["GraphQL cloud-host\n入参完整透传至服务层"]
        LIFECYCLE["CloudHost 创建编排\n解析目标镜像 / 可见性 / 兼容校验 / 快照"]
        VIS["能力目录组装\nHarness 选项 + 派生 containerKey"]
        CATALOG["CloudWorkloadCatalog\n依赖图 containerKey 解析"]
        SVC["CloudHostService\ncreate / getCapabilities"]
        GQL --> SVC
        SVC --> LIFECYCLE
        SVC --> VIS
        LIFECYCLE --> CATALOG
        VIS --> CATALOG
    end

    subgraph Data["MongoDB（只读目录 + 领域快照）"]
        CW[("cloudworkloads\ncontainer / standard / harness\nvisibility / dependsOnWorkloadIds")]
        CH[("cloudhosts\ncontainerKey / containerDisplayName / containerImage 快照")]
    end

    subgraph CC["cloud-controller"]
        CTRL["POST /internal/containers\n按 image + containerKey 拉起 Job"]
        CCON[("cloudcontainers\nimage / containerKey")]
    end

    CAP -->|GraphQL query| GQL
    SUB -->|GraphQL mutation| GQL
    CATALOG -->|只读| CW
    LIFECYCLE -->|只读校验| CW
    LIFECYCLE -->|写入镜像快照| CH
    LIFECYCLE -->|"携带 image + containerKey"| CTRL
    CTRL --> CCON
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/cloud-host.graphql` + 运行时 schema 同源对齐） | 仅新增可空派生字段 `CloudHostHarnessOption.containerKey`；既有 `CreateCloudHostInput.containerKey` 语义补齐 |
| 后端 | Node.js 24+ / TypeScript strict / Express v5 / GraphQL-Yoga / Mongoose | 复用 `CloudHostService` 创建编排、工作负载目录与可见性过滤体系 |
| 数据 | MongoDB（只读 `cloudworkloads`、写入 `cloudhosts` 快照） | 不新增集合/字段/索引/迁移；`cloudcontainers` 由 `cloud-controller` 独占写入，保持不变 |
| 前端 | React 19 / TypeScript strict / Apollo Client v4 / GraphQL Codegen | 复用新建云容器弹窗与配置查询，新增 Harness 镜像归属过滤与清理提示 |
| 校验/测试 | Vitest（单元 + API 集成）、前端 `unit` / 浏览器组件测试 | 具体测试矩阵由下游实现方案展开 |
| 可观测 | pino 结构化日志 + 既有 OTel span（`cloudhost.create`） | 沿用 `workload-visibility` 拒绝日志与日志上下文字段，不记录敏感信息 |

### 2.3 模块划分

| 模块 | 归属 | 职责 | 关键技术点 |
|---|---|---|---|
| GraphQL 云容器入口 | agent-api | 暴露 `cloudHostCapabilities` / `createCloudHost` 等契约；入参字段完整透传 | `CreateCloudHostInput.containerKey` 不得在映射边界丢弃；字段缺省（未传）与显式空值语义由服务层归一；运行时 schema 与契约逐字对齐 |
| 云容器创建编排 | agent-api | 解析目标镜像、统一可见性校验、工作负载/Harness 兼容校验、镜像快照落库与下发 | 目标镜像 = `requestedContainerKey ?? ubuntu-container`；可见性判定区分记录不存在与记录不可见；校验失败发生在任何计费/资源副作用之前 |
| 云容器能力目录组装 | agent-api | 返回租户可见的 `containerOptions` 与 `harnessOptions`；为 Harness 选项组装派生 `containerKey` | 复用依赖图解析 `resolveWorkloadContainerKeyMap`；通用 Harness 返回 `null`；可见性过滤口径不变 |
| 工作负载目录与可见性 | agent-api | 读取 `cloudworkloads`、按租户过滤可见性、解析工作负载镜像归属 | 目录接口新增按 key 查询是否存在但不叠加可见性的判据，用于区分「未播种」与「已隐藏」 |
| 新建云容器弹窗 | agent-web | 展示基础镜像与兼容工作负载/Harness；切换镜像联动过滤与清理；展示错误 | 以 `effectiveContainerKey` 单一口径驱动过滤；Harness 兼容判定 `containerKey == null || containerKey === effectiveContainerKey`；清理提示与既有工作负载清理统一 |
| 领域模型文档 | docs/knowledges/domain | 同步基础镜像可见性校验、Harness 派生字段与创建语义 | `40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md` 同分支同 PR 更新 |

## 3. API 契约设计

### 3.1 GraphQL Schema（`contracts/cloud-host.graphql`）

#### 3.1.1 新增字段：`CloudHostHarnessOption.containerKey`

```graphql
# 前台展示的 Harness 选项（纯目录语义，不含容器态）
type CloudHostHarnessOption {
  harnessKey: String!
  displayName: String!
  source: HarnessConfigSource!
  # 该 Harness 工作负载存在且对当前租户可见
  available: Boolean!
  # 派生：该 Harness 工作负载直接或传递依赖的容器基础镜像 slug；
  # null 表示不限镜像的通用 Harness（内置 3 个及通用自定义 Harness）
  containerKey: String
}
```

- **可空性**：`containerKey: String` 可空；`null` 与「未绑定特定镜像」等价，兼容旧前端与无镜像依赖 Harness。
- **取值口径**：对 `cloudworkloads(workloadKind='harness')` 行，按工作负载依赖图解析其直接或传递依赖的 `workloadKind='container'` 节点的 `containerKey`；无容器依赖返回 `null`；解析口径与 `CloudHostWorkloadItem.containerKey` 同一事实源（`resolveWorkloadContainerKeyMap`）。
- **可见性**：`harnessOptions` 仍只包含对当前租户可见的 Harness 行；`containerKey` 是派生只读信息，不改变 Harness 自身的租户可见性过滤。与 `CloudHostWorkloadItem.containerKey` 一致，引用隐藏容器时仍返回其解析后的 slug，前台按可见 `containerOptions` 过滤不可用项，创建期服务端兜底拒绝。
- **兼容性**：新增字段为可空，旧客户端不查询不受影响；新前端通过 GraphQL Codegen 同步类型。

#### 3.1.2 既有字段语义补齐：`CreateCloudHostInput.containerKey`

契约中已存在：

```graphql
input CreateCloudHostInput {
  # ...既有字段
  # 可选：容器基础镜像标识（slug，缺省 ubuntu-container）；必须存在且对当前租户可见，
  # 不可见/不存在抛 `container image is not available: <key>`；所选工作负载与镜像冲突抛
  # `workload is incompatible with selected container: <name>`。
  containerKey: String
}
```

本次不修改该字段的 schema 定义，要求其契约语义端到端生效：

| 输入 | 解析目标 | 校验行为 |
|---|---|---|
| 显式传入非空 `containerKey` | 该值（去空白） | 必须存在且对当前租户可见；否则拒绝 `container image is not available: <key>` |
| 未传 / `null` / 空字符串 | 默认值 `ubuntu-container` | 若记录存在且对当前租户可见 → 使用；若记录存在但对当前租户不可见 → 拒绝 `container image is not available: ubuntu-container`；若记录完全不存在（目录未初始化）→ 允许历史兼容回落（快照 `containerKey='ubuntu-container'`、`containerDisplayName='Ubuntu'`、`containerImage=null`） |

- **多个入口一致**：所有经 GraphQL `createCloudHost` 的创建路径（普通创建、含预装工作负载、含 GitHub 项目设置、由前端创建/编排）统一走同一领域服务入口；不新增并行创建入口。
- **入参透传完整性**：GraphQL resolver 负责把 `input.containerKey` 原样传入领域服务，不改变其值、不自行补默认、不做可见性判断（校验集中在创建编排）。
- **返回类型**：`CloudHost.containerKey` / `CloudHost.containerDisplayName` 快照字段语义不变；历史无快照行展示回退 `ubuntu-container` / `Ubuntu`。

### 3.2 OpenAPI / 内部 REST / 事件契约

| 契约面 | 是否变更 | 说明 |
|---|---|---|
| 对外 OpenAPI / REST | 无 | 前台云容器能力与创建仍全部经 GraphQL；无新增或修改 REST 端点 |
| `POST /internal/containers` | 无 | `image` / `containerKey` 字段已存在；创建编排按解析出的镜像快照下发，不改载荷结构 |
| WebSocket / SSE / 消息事件 | 无 | 不新增事件类型、频道或载荷字段 |
| 错误码 / 错误白名单 | 无新增错误码 | 复用既有 GraphQL 错误文案与前缀白名单；见 §3.3 |

### 3.3 错误语义与文案

| 场景 | 错误（逐字） | 说明 |
|---|---|---|
| 显式指定基础镜像不存在或对当前租户不可见 | `container image is not available: <key>` | 不区分不存在 / 不可见，不泄露隐藏镜像存在性 |
| 未显式指定基础镜像，但默认 `ubuntu-container` 记录存在且对当前租户不可见 | `container image is not available: ubuntu-container` | 修复缺省绕过；与显式不可见同文案 |
| 所选标准工作负载（含隐式依赖展开）与目标基础镜像冲突 | `workload is incompatible with selected container: <name>` | 既有文案；`<name>` 为工作负载展示名 |
| 所选 Harness 与目标基础镜像冲突 | `workload is incompatible with selected container: <displayName>` | 沿用既有 Harness 兼容校验文案与公开前缀 |
| 所选 Harness 不存在或对当前租户不可见 | `harness is not available: <key>` | 既有文案 |
| 未显式指定基础镜像且默认镜像记录尚未播种（目录未初始化） | 无错误 | 历史兼容回落，不记录为越权拒绝 |
| 其他内部异常 | `internal error` | 既有白名单外收敛策略不变 |

- **校验顺序与副作用边界**：基础镜像可见性与解析发生在计费预扣、ControllerKey / Controller 创建、云存储挂载与云容器写入之前；校验失败不产生扣费、退款、资源或残留记录。
- **日志口径**：拒绝路径复用 `logVisibilityDenied('create_cloud_host', tenantId, 'not_visible', { containerKey })` 结构化日志（黑白名单字段与现有可见性拒绝一致）；历史兼容回落记录可观测日志事件（如 `container_catalog_not_seeded`，仅含 `containerKey`/entryPoint，不带凭据），不视为安全拒绝。

### 3.4 鉴权与多租户边界

| 入口 | 鉴权 | 作用域与租户边界 | 错误边界 |
|---|---|---|---|
| `cloudHostCapabilities` | 前台用户 JWT（`requireUser`） | 租户取当前工作区上下文 `workspaceAccess.tenantId ?? user.tenantId ?? userId`；`containerOptions` 与 `harnessOptions` 均按该租户执行 `visibleFilter` | 不返回不可见基础镜像与 Harness；隐藏镜像无泄露 |
| `createCloudHost` | 前台用户 JWT；只读工作区由全局写拦截拒绝 | 租户与所属工作区取当前请求工作区上下文；目标基础镜像按请求租户做可见性校验；`cloudhosts.resourceWorkspaceId` 保持由服务端上下文写入 | 隐藏 / 不存在基础镜像统一 `container image is not available: <key>`；跨租户不可复用不可见镜像 |
| 工作负载 / Harness 兼容校验 | 同上 | Harness 与工作负载可见性、依赖图解析均按请求租户的可见目录执行；隐式依赖可见性不扩张（既有口径） | 不可见 Harness 统一 `harness is not available: <key>`；不可见工作负载统一 `invalid workload: <id>` |
| 能力目录字段 `containerKey` | 同上 | 仅对当前租户可见的 Harness 返回派生 `containerKey`；不涉及跨租户数据 | 派生字段不改变鉴权边界；前端过滤不是安全边界 |

## 4. 数据模型

### 4.1 数据库（MongoDB）

**不新增集合、字段、索引或迁移**。复用既有字段与快照：

| 集合 | 既有字段 | 本次用途/语义 |
|---|---|---|
| `cloudworkloads`（admin-api 写，agent-api 只读镜像） | `workloadKind` / `containerKey` / `containerImage` / `dependsOnWorkloadIds` / `visibility` / `visibleTenantIds` | 解析目标基础镜像、判断记录存在性与租户可见性、解析 Harness 派生 `containerKey`、校验负载/Harness 兼容性 |
| `cloudhosts`（agent-api 写） | `containerWorkloadId` / `containerKey` / `containerDisplayName` / `containerImage` | 创建时将解析出的基础镜像快照写入；历史 null 行读侧继续回退 `ubuntu-container` / `Ubuntu` |
| `cloudcontainers`（cloud-controller 写，agent-api 只读镜像） | `image` / `containerKey` | 创建下发后由 cloud-controller 落库；本次不改写入语义与读取口径 |

**记录状态与校验判定矩阵**：

| 请求输入 | 目标镜像记录对租户可见 | 目标镜像记录存在但对租户不可见 | 目标镜像记录不存在（未播种） |
|---|---|---|---|
| 显式传入 `containerKey` | 通过，写入对应快照与下发镜像 | 拒绝 `container image is not available: <key>` | 拒绝 `container image is not available: <key>` |
| 未传 / null / 空，目标为默认 `ubuntu-container` | 通过，写入默认快照 | 拒绝 `container image is not available: ubuntu-container` | 历史兼容：允许通过，快照为 `ubuntu-container` / `Ubuntu` / `containerImage=null` |

**关键不变量**：

- 创建期所有基础镜像校验以「解析后的目标基础镜像」为唯一输入，不再以「是否显式传参」作为是否校验的分支条件。
- 「目录未播种」与「记录存在但不可见」必须通过不叠加可见性过滤的存在性查询区分；前者仅在默认镜像 + 未显式传参时允许兼容回落。
- 创建成功后的 `cloudhosts` 镜像快照与下发给 `cloud-controller` 的 `image` / `containerKey` 一致；休眠唤醒继续复用该快照（既有逻辑不变）。
- 不改变 `cloudworkloads` 依赖图与「单个工作负载直接/传递依赖至多一个容器镜像」约束。

### 4.2 缓存（Redis）

- **不新增缓存键、不修改既有缓存策略**。
- 能力目录中的 Harness 选项与其派生 `containerKey` 保持实时从只读目录与依赖图计算，不缓存派生映射，避免管理员修改 Harness 镜像绑定 / 可见性后出现陈旧过滤结果。
- 创建编排的目标镜像解析与可见性判断直接读取目录事实源，不引入进程内缓存，保证隐藏策略即时生效。
- 既有云容器创建互斥锁、模型下发锁与版本缓存均不变。

## 5. 技术实现方案（设计口径，不含实现步骤）

### 5.1 核心流程

#### 5.1.1 创建云容器（修复后）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web 新建云容器弹窗
    participant A as agent-api（GraphQL + 创建编排）
    participant CW as cloudworkloads（只读）
    participant CH as cloudhosts
    participant C as cloud-controller

    U->>FE: 选择基础镜像 NixOS 并提交（可含 Harness / 工作负载）
    FE->>A: createCloudHost(input.containerKey="nixos-container", ...)
    A->>A: 参数归一（保留显式 containerKey）
    A->>CW: 按目标镜像 key 查询（叠加租户可见性）
    alt 记录可见
        CW-->>A: containerWorkload（containerKey/containerImage/displayName）
    else 记录存在但不可见，或显式指定但不存在
        CW-->>A: null + 存在性判定
        A-->>FE: container image is not available: <key>
        Note over A: 未扣费、未创建 Controller / CloudHost
    else 未显式指定默认镜像且记录不存在（目录未播种）
        A->>A: 历史兼容默认快照（ubuntu-container / Ubuntu / image=null）
    end
    A->>CW: 校验 Harness / 工作负载可见性与镜像兼容性
    alt 不兼容
        A-->>FE: workload is incompatible with selected container: <name>
    else 兼容
        A->>CH: 写入 STARTING 云容器（镜像快照）
        A->>C: POST /internal/containers（image + containerKey + workloadPlan）
        C-->>A: containerId
        A-->>FE: CloudHost（containerKey / containerDisplayName）
    end
```

#### 5.1.2 销毁/重启不影响镜像快照；能力目录组装

```mermaid
sequenceDiagram
    participant FE as agent-web
    participant A as agent-api（能力目录组装）
    participant CW as cloudworkloads
    participant MAP as 依赖图解析

    FE->>A: cloudHostCapabilities
    A->>CW: 查询租户可见 Harness 行
    A->>CW: 查询租户可见 container 行（containerOptions）
    A->>CW: 查询全量负载用于依赖图解析（无可见性过滤，仅解析用）
    CW-->>A: workloads（含 dependsOnWorkloadIds / workloadKind / containerKey）
    A->>MAP: resolveWorkloadContainerKeyMap(allWorkloads)
    MAP-->>A: workloadId → 直接/传递 containerKey 或 null
    A-->>FE: containerOptions + harnessOptions（每条含可选 containerKey）
    FE->>FE: 按 effectiveContainerKey 过滤 Harness 与预装工作负载
```

### 5.2 关键设计点

#### 5.2.1 创建入参完整透传与语义归属

- **设计原则**：GraphQL 映射层只做「请求用户鉴权 + 输入字段原样传递 + 领域错误转换」，不承担缺省填充、可见性或兼容判断；所有创建语义收敛在云容器创建编排单点，避免多入口规则漂移。
- **字段透传**：`CreateCloudHostInput.containerKey` 必须与 `name` / `harnessKeys` / `workloadIds` / `specId` 等同级进入领域服务输入；未传时保持缺省（不主动改为 `ubuntu-container` 字符串），由编排区分「显式指定」与「缺省默认」。
- **兼容旧客户端**：旧客户端不传 `containerKey` 时仍传 `undefined/null`，不会因为新增必填或默认值破坏请求结构；是否允许创建由编排按 §4.1 判定矩阵决定。

#### 5.2.2 解析后目标镜像的统一可见性校验

- **目标镜像解析**：`targetContainerKey = requestedContainerKey?.trim() || DEFAULT_CONTAINER_KEY`；记录判定必须同时回答两个问题：
  1. 是否存在该 key 的 `container` 工作负载记录（不叠加可见性）；
  2. 该记录是否对当前请求租户可见（叠加 `visibleFilter`）。
- **判定语义**：
  - 可见 → 以记录中的 `containerKey` / `containerImage` / `displayName` 组成快照；
  - 存在但不可见 → 无论显式还是缺省，一律拒绝 `container image is not available: <targetContainerKey>`，显式传入时记录可见性拒绝日志；
  - 完全不存在 → 显式传入时拒绝 `container image is not available: <targetContainerKey>`；仅当未显式传入且目标为默认 `ubuntu-container` 时按历史兼容回落（不认为越权）；
  - 显式传入 `ubuntu-container` 但记录不存在时仍按显式缺失拒绝，不享受兼容回落。
- **副作用顺序**：校验位于创建编排的镜像解析阶段，早于计费预扣、ControllerKey / Controller 创建、存储挂载与 CloudHost 写入；失败路径不进入后续补偿逻辑，也不留下需回滚状态。
- **幂等与并发**：沿用既有用户级创建互斥与单次创建流程；可见性校验只读目录，不引入新锁或并发状态。

#### 5.2.3 Harness 派生 `containerKey` 的单一事实源

- 能力目录为 `harnessOptions` 补充派生字段时，复用工作负载目录的依赖图解析口径（`resolveWorkloadContainerKeyMap`），不复制/手写「Harness → 镜像」映射规则：
  - 工作负载自身为 `container` → 返回其 `containerKey`；
  - 非 container 负载 → 沿 `dependsOnWorkloadIds` 递归查找直接或传递依赖的 container 节点，取唯一可达镜像 slug；
  - 无任何容器依赖 → `null`（通用）；
  - 依赖图异常（环、缺失节点）→ 容错返回 `null`，不阻塞整个能力目录返回（与既有目录容错精神一致）。
- **可见性过滤次序**：先按租户可见性取可见 Harness 行，再为这些行组装 `containerKey`；依赖图解析使用全量目录以避免隐藏依赖导致可见 Harness 归属丢失（与 `CloudHostWorkloadItem.containerKey` 口径一致）。
- **性能**：能力目录一次请求内共享一次全量目录读取与一次依赖图解析，避免逐条 Harness 查询；返回给前端的选项数量受租户可见 Harness 数量约束，无 N+1 查询放大。

#### 5.2.4 前端联动过滤、清理与反馈

- **单一有效镜像口径**：弹窗以 `effectiveContainerKey = 用户显式选择 || 默认可见镜像（isDefault）|| 第一个可见镜像 || ubuntu-container` 作为过滤与提交的唯一基准，避免出现「UI 展示按 A、提交传 B」的不一致。
- **兼容判定函数**：Harness 与预装工作负载共用镜像兼容语义：
  - `item.containerKey == null`（空 / 未绑定）→ 对任意所选基础镜像兼容（通用）；
  - `item.containerKey === effectiveContainerKey` → 兼容；
  - 其他 → 不兼容，从当前列表隐藏。
- **切换镜像的清理**：
  - 监听基础镜像变化与兼容列表变化，对已选 Harness 与已选预装工作负载执行「保留仍在兼容集合中的项，移除其余项」；
  - 若本次清理移除了任意已选项（Harness 或工作负载），在对应区域或表单内展示非阻断提示（如「已移除与当前基础镜像不兼容的已选项」）；不重置名称、规格、存储、GitHub 项目表单等其他输入；
  - 清理后的已选集合必须是当前渲染与提交的唯一来源，禁止提交隐藏/不兼容项；切回原镜像不会恢复被清理的勾选，需用户显式重新选择。
- **目录加载态**：沿用既有查询缓存与加载/错误态；`containerOptions` 为空时按既有逻辑不传 `containerKey`（由服务端默认/校验兜底），不在前端伪造镜像。
- **错误展示**：沿用既有服务端错误文案映射，保持 `container image is not available:` 与 `workload is incompatible with selected container:` 的中文可读提示；不新增重复的前端预判拦截（最终以服务端结果为准，过滤只用于提前避免误选）。
- **可访问性/UI 规范**：沿用现有弹窗单选/复选语义与 `aria-label`，清理提示使用可读文本且不低于最小字号规范（`12px`）与语义色 token。

### 5.3 关键不变量汇总

1. 创建请求中用户显式选择的基础镜像必须成为创建编排的目标基础镜像；不得被默认值覆盖。
2. 解析后的目标基础镜像必须经过「存在性 + 租户可见性」判定；仅默认镜像目录记录不存在且请求未显式指定时允许历史兼容回落。
3. 可见性/兼容性校验失败前不产生扣费、ControllerKey、Controller、存储挂载或 CloudHost 记录。
4. `CloudHostHarnessOption.containerKey` 是派生只读字段：通用 Harness 为 `null`，绑定 Harness 为依赖图解析出的唯一容器 slug，不落库、不缓存。
5. 能力目录的可见性边界不变：不可见 Harness 不返回；派生 `containerKey` 不扩大任何租户访问权限。
6. 前端过滤与清理只改善体验，服务端兼容校验仍是最终安全边界。
7. 无数据库 schema/索引/迁移变更、无缓存键变更、无内部协议与事件变更。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 备选方案 | 最终选择与理由 | 影响 / 取舍 |
|---|---|---|---|---|
| D1 | 可见性校验对象 | A：仅显式传入时校验；B：对解析后的目标镜像统一校验 | **B**：默认镜像本身也是管理员可配置可见性的资源，只有统一校验才能堵住缺省绕过；同时规则单点收敛 | 隐藏 `ubuntu-container` 后旧客户端不传 `containerKey` 会被拒绝，需管理员确认可见性策略与前端刷新 |
| D2 | 缺省默认镜像的历史兼容判据 | A：缺省一律允许回落；B：只要记录存在但不可见就拒绝，仅记录完全不存在时兼容回落 | **B**：能区分「目录未播种的部署过渡期」与「管理员显式隐藏」，不把隐藏策略当成未初始化处理 | 多一次无可见性存在性判定；目录尚未初始化环境保持旧行为 |
| D3 | `CloudHostHarnessOption.containerKey` 可空性 | A：`String!` 对通用 Harness 返回空串；B：`String` 可空，`null` 表示通用 | **B**：语义清晰、与 GraphQL 类型系统一致、向后兼容旧前端；避免魔法空串 | 前端与消费方按 `null` 判通用；契约新增可空字段无需迁移 |
| D4 | Harness 镜像归属解析方式 | A：在 Harness 表冗余存 `containerKey`; B：读取时复用依赖图解析 | **B**：遵循既有「工作负载依赖图是镜像归属唯一事实源」口径，不引入双写/漂移，无需迁移 | 每次能力目录查询需读取全量目录做一次内存解析（可接受，非 N+1） |
| D5 | 前台过滤与清理职责 | A：仅后端校验，前端保留全部选项；B：前端按派生字段过滤并清理 + 服务端兜底 | **B**：PRD 要求避免误选，界面体验与安全边界分离；服务端仍强制校验 | 前端需处理切换镜像后的状态清理与提示，不能破坏其他表单输入 |
| D6 | 兼容判定是否复用既有目录字段口径 | A：为 Harness 单独设计元数据；B：复用 `resolveWorkloadContainerKeyMap` 与工作负载 `containerKey` 同口径 | **B**：标准工作负载、Harness、`cloudHostWorkloads`、`cloudHostWorkloadCatalog` 口径一致，降低认知成本 | 隐藏容器依赖仍暴露 slug，与既有 `CloudHostWorkloadItem` 口径一致；不改变可见性语义 |
| D7 | 变更边界 | A：顺带调整镜像目录 / 迁移 / 缓存；B：最小修复，仅契约派生字段 + 创建校验 + 前端联动 | **B**：缺陷修复优先控制爆炸半径，不触碰计费、生命周期、存储与运行期安装等稳定链路 | 无数据库/缓存/事件变更；下游测试聚焦回归与三条缺陷路径 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 20261230 多基础镜像能力 | 依赖 `cloudworkloads(workloadKind='container')`、`dependsOnWorkloadIds` 依赖图、`visibleFilter(tenantId)`、镜像快照与 `cloud-controller` 按 `image` 拉起能力 |
| 依赖 | GraphQL 契约与 Codegen 流水线 | `contracts/cloud-host.graphql` 与 agent-api 运行时 schema 需同步；agent-web 通过 `graphql:codegen` 生成类型，禁止手改生成物 |
| 依赖 | 既有可见性日志与错误白名单 | `container image is not available:` / `workload is incompatible with selected container:` 已在公开错误前缀白名单；不新增白名单项 |
| 约束 | 向后兼容 | 新字段可空；未传 `containerKey` 的旧客户端请求结构不变；旧前端忽略新字段仍可使用 |
| 约束 | 单一写方 | `cloudworkloads` 仍仅由 admin-api 写，agent-api 只读；`cloudcontainers` 仍仅由 cloud-controller 写，agent-api 只读镜像 |
| 约束 | 无数据库/缓存/事件变更 | 不新增集合、字段、索引、迁移、Redis key 或事件频道；快照复用既有 `cloudhosts` 字段 |
| 约束 | 多租户隔离 | 所有目录读取与创建校验按当前请求工作区租户执行；系统/后台路径不得扩大前台租户可见性 |

## 7. 项目结构（影响面，不展开文件级改动）

| 区域 | 影响面 | 说明 |
|---|---|---|
| `contracts/cloud-host.graphql` | 契约新增字段 | `CloudHostHarnessOption` 增加可空 `containerKey` 及注释；`CreateCloudHostInput.containerKey` 保持既有定义 |
| `servers/agent-api` GraphQL schema / resolver | 契约对齐与入参透传 | 运行时 schema 与契约逐字同步；创建 mutation 将 `containerKey` 完整传入领域服务 |
| `servers/agent-api` 云容器创建编排与目录服务 | 目标镜像校验 / 能力目录派生字段 | 统一解析后镜像可见性判定与历史兼容分支；Harness 选项派生 `containerKey`；复用既有依赖图解析 |
| `apps/agent-web` 新建云容器弹窗与 GraphQL 类型 | Harness 过滤 / 清理 / 提示 | 按所选镜像过滤 Harness 与工作负载；切换镜像清理不兼容已选项并提示；同步 Codegen 类型 |
| `docs/knowledges/domain/40-云资源与Harness` | 领域模型同步 | 创建镜像可见性不变量、`CloudHostHarnessOption.containerKey` 派生字段口径 |
| 测试代码与夹具 | 口径同步与回归覆盖 | 单元/组件/API 集成覆盖三条缺陷与兼容路径（具体测试矩阵由下游实现方案展开）；不改动无关测试语义 |

## 8. 非功能需求

### 8.1 性能

- 创建云容器新增的可见性判定复用既有目录查询，不引入额外串行网络调用或显著延迟；失败校验发生在计费与资源创建前，反而避免无效预扣/回滚开销。
- 能力目录组装新增一次全量目录读取（用于依赖图解析），与既有工作负载目录解析同量级；单次请求内完成内存解析并复用，不产生逐 Harness 查询（无 N+1）。
- 前端过滤/清理为本地内存集合计算，切换基础镜像响应保持毫秒级，不发起额外查询（沿用现有能力目录与工作负载目录查询）。

### 8.2 安全

- 基础镜像可见性由服务端强制校验，覆盖显式与缺省两种输入路径；前端隐藏/过滤不作为安全边界。
- 不可见与不存在统一错误语义，避免通过错误差异枚举隐藏镜像；拒绝路径不泄露镜像地址、隐藏租户名单等敏感信息。
- 校验失败零副作用：不扣费、不创建 CloudHost/Controller/ControllerKey、不挂载云存储、不重写既有镜像快照。
- 复用既有鉴权、当前工作区租户上下文、只读工作区写拦截与 actor 归属校验，不扩大任何用户/租户权限。
- 不记录凭据/密钥等敏感信息；日志沿用结构化脱敏口径。

### 8.3 可观测性

- 继承既有 OTel span `cloudhost.create` 与请求日志上下文（`userId` / `tenantId` / `workspaceId` 等），不新增高基数标签。
- 可见性拒绝复用 `logVisibilityDenied` 结构化日志（`entryPoint='create_cloud_host'`、`reason='not_visible'`、`containerKey`），便于区分显式/隐式拒绝来源与租户维度排查。
- 历史兼容回落分支记录可观测事件（如 `container_catalog_not_seeded`，`containerKey='ubuntu-container'`、`entryPoint='create_cloud_host'`），用于过渡期观测，不记录为安全拒绝。
- 能力目录保持既有 `workload-visibility` debug 日志（可见 Harness / 容器数量），不记录租户敏感细节或 Harness 完整定义。

### 8.4 可靠性与兼容性

- 存量云容器（含无镜像快照历史行）、休眠唤醒、GitHub 项目设置、运行期工作负载安装、Harness 会话与既有通知/计费链路行为不变。
- 目录未初始化环境保持未指定镜像创建的历史兼容；`ubuntu-container` 记录可见时旧客户端正常创建；隐藏后统一拒绝且可恢复（管理员重新开放即可创建）。
- 能力目录新增可空字段不破坏旧客户端查询；旧前端不读取新字段时仍可展示与提交，兼容校验由服务端兜底。

## 9. 测试策略（分层职责，测试矩阵由下游实现方案展开）

| 层级 | 验证重点 | 归属 |
|---|---|---|
| 后端单元 | 创建入参透传；目标镜像可见性判定矩阵（显式/缺省 × 可见/存在但隐藏/未播种）；副作用前失败；Harness 派生 `containerKey`（通用、绑定、传递依赖、异常容错）；可见性过滤不变 | 下游实现方案细化用例 |
| 后端 API 集成 | `cloudHostCapabilities.harnessOptions.containerKey` 返回值与可见性；`createCloudHost` 传 `nixos-container` 端到端创建成功；缺省隐藏被拒；显式隐藏/不存在统一错误；不兼容 Harness/工作负载拒绝；目录未初始化兼容路径 | 下游实现方案细化用例 |
| 前端单元 / 浏览器组件 | 切换基础镜像时 Harness 与工作负载联动过滤；已选不兼容项自动清理与提示；通用 Harness 恒展示；清理不影响其他表单字段；错误文案映射与窄视口不溢出 | 下游实现方案细化用例 |
| 回归 | 既有 Ubuntu / 历史无快照云容器展示、休眠唤醒镜像快照复用、GitHub 项目设置按镜像路由、运行期安装兼容拦截、会话 Harness 可用性无回归 | 下游实现方案细化用例 |

> 验证必须以真实依赖图与租户可见性过滤结果为准，不通过手工构造前端静态列表替代服务端目录接口；API 集成测试需覆盖「显式传入 `containerKey`」与「未传但默认可见性变化」两类路径。

## 10. 验收标准

| 编号 | 验收标准 | 对应目标 |
|---|---|---|
| A1 | `createCloudHost` 收到 `input.containerKey='nixos-container'` 时，领域服务收到同一值，创建编排按 NixOS 完成可见性/兼容校验并写入 NixOS 快照与容器镜像 | G1 |
| A2 | 可选 NixOS 基础镜像时，选择 NixOS + NixOS 工作负载创建成功；选择 NixOS 不选工作负载时仍创建 NixOS 云容器，不回落 Ubuntu | G1 |
| A3 | `ubuntu-container` 记录存在但对当前租户不可见时，未传 `containerKey` 的创建请求被拒绝 `container image is not available: ubuntu-container`，无扣费/残留资源；显式指定隐藏或不存在的任意镜像同样被拒绝 | G2 |
| A4 | 默认镜像记录未播种且未显式指定基础镜像时，按历史默认规则创建成功；显式指定未播种镜像仍被拒绝 | G2 |
| A5 | `contracts/cloud-host.graphql` 与运行时 schema 的 `CloudHostHarnessOption.containerKey: String` 同步；能力目录对通用 Harness 返回 `null`、对绑定镜像 Harness 返回解析后的容器 slug | G3 |
| A6 | 新建云容器弹窗按所选基础镜像过滤 Harness 与预装工作负载；切换镜像自动清理不兼容已选项并提示；通用 Harness 在可见镜像下均展示；清理不重置其他表单输入 | G4 |
| A7 | 服务端拒绝不兼容 Harness / 工作负载组合并返回既有 `workload is incompatible with selected container:` 文案；隐藏/不存在 Harness 返回 `harness is not available:` | G4 |
| A8 | 无数据库 schema/索引/迁移、无缓存键、无事件/内部协议变更；领域模型文档同步更新；存量云容器、休眠唤醒、GitHub 设置与运行期安装无回归 | G5 |

## 11. 相关文档

- [[../../product/draft/20270102-cloud-host-container-selection.md]] — 产品方案（PRD，Issue #970）
- [Issue #970](https://github.com/Deliay/z-agent-gear/issues/970) — 需求与缺陷来源
- `contracts/cloud-host.graphql` — 前台云容器 GraphQL 契约
- [[20261230-feat-worker-image-selection.md]] — 云容器基础镜像选择与 NixOS 镜像支持基线提案
- [[../../product/draft/20261230-worker-image-selection.md]] — 基础镜像选择基线 PRD
- `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` — 云资源与 Harness 上下文概览
- `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md` — 云资源与 Harness 聚合与实体
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync）
