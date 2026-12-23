---
description: 补齐 admin-api 容器用途枚举 HARNESS 双向映射、对齐 agent-api/admin-api 的 CloudContainer 只读镜像 Schema 与索引纪律、收敛 agent-api 内部回调 Bearer 鉴权与公开错误白名单的技术设计（Issue #848）
type: Permanent
tags: [云容器, GraphQL, 只读镜像, 内部鉴权, 数据一致性]
---

# 容器运行时实例用途识别与内部数据一致性修复 - 技术提案

**功能名称**：容器运行时实例用途识别与内部数据一致性修复
**关联 PRD**：[20261222-cloud-container-purpose-schema-alignment.md](../../product/draft/20261222-cloud-container-purpose-schema-alignment.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#848](https://github.com/Deliay/z-agent-gear/issues/848)（关联汇总 Issue：#843）
**feat-branch**：`feature/20261222-cloud-container-purpose-schema-alignment`
**目标分支**：`main`
**领域模型影响**：`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（补齐 CloudContainer 用途枚举在管理端契约的完整映射、只读镜像与写入方字段/约束对齐纪律、内部回调统一鉴权与公开错误口径）；不新增限界上下文，不修改 CloudContainer 持久化字段、状态机、归属权限与计费口径。

## 1. 概述

### 1.1 背景

`cloud-controller` 是 `cloudcontainers` 集合的唯一写入方，持有容器运行时实例的状态、用途与生命周期事实；`admin-api` 与 `agent-api` 只读引用该集合，其中 `admin-api` 同时经内部 HTTP 代理读取并映射为管理后台 GraphQL 契约。当前存在三处与单一写入方口径不一致的缺陷：

1. **管理端用途映射遗漏 `harness`**：`admin-api` 的内部用途→GraphQL 大写枚举映射缺少 `harness → HARNESS`，反向映射也缺少 `HARNESS → harness`；当 `cloud-controller` 返回 `purpose='harness'`（云容器承载实例）时，`mapCloudContainer()` 静默回落到 `IDLE`，在线列表与控制面离线时的落库降级列表均将 Harness 实例误显示为空闲；GraphQL 契约与运行时 schema 的 `CloudContainerPurpose` 枚举也未包含 `HARNESS`。
2. **只读镜像 `CloudContainer` 与写入方漂移**：`agent-api` 只读镜像缺少 `timestamps: true`，但按 `createdAt: -1` 排序读取最近容器，且在只读镜像上为 `hostId`/`tenantId`/`workspaceId` 声明了 `index: true`；`admin-api` 只读镜像为 `name` 声明 `unique: true`，将 `workloadIds` 声明为 `[String]`（写入方为 `[ObjectId]`），并缺失 `agentGearVersion` 等写入方字段。只读服务若启用自动建索引，会在共享集合上尝试创建与写入方不一致的索引或冗余索引，带来部署冲突与读取字段失真风险。
3. **内部回调鉴权与公开错误名单重复**：`agent-api` 的云容器回调与云存储回调路由各自复制了同一套内部 Bearer 令牌校验；容器相关公开错误白名单存在完全重复项、仅大小写差异的重复项（`Cloud host not found` / `cloud host not found`），以及因 `Working directory already exists` 不在白名单而永远不可达的分支。

本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

### 1.2 目标

- **用途映射完整且安全**：GraphQL 契约、运行时 schema 与 `admin-api` 双向用途映射完整覆盖 `idle | harness | admin-task | workflow | session` ↔ `IDLE | HARNESS | ADMIN_TASK | WORKFLOW | SESSION`；`harness` 不再降级为 `IDLE`；未知用途仍安全回落 `IDLE`，未知状态仍回落 `FAILED`。
- **只读镜像契约一致且不争抢索引写权**：`agent-api` 与 `admin-api` 的只读 `CloudContainer` 镜像显式 `autoIndex: false`、不声明索引/唯一约束，保留 `timestamps: true`，字段名称、字段类型与关键字段覆盖与 `cloud-controller` 写入方对齐；只读服务不调用索引同步/补建。
- **内部鉴权与错误收敛统一**：云容器/云存储内部回调共用同一套内部 Bearer 鉴权实现，保持恒定时间比较、空配置拒绝与 401 语义；双鉴权端点（容器凭据申请、提交身份下发）语义不变；公开错误白名单去重并消除不可达分支，同时保持既有公开文案透传与内部错误收敛行为。
- **零数据迁移与零业务回归**：不修改 `cloudcontainers` 集合结构、数据、状态机、权限与计费口径；不改变内部 REST 路径、请求/响应形态与错误码；`adminStartCloudContainer` 业务校验仍仅允许 `IDLE`，新增枚举值向后兼容。

### 1.3 范围

**在范围内**

- `admin-api` 容器用途双向映射补齐 `harness` / `HARNESS`（内部 HTTP 响应映射与控制面离线落库降级映射共用同一映射入口）；GraphQL 契约 `contracts/admin-cloud-container.graphql` 与 `admin-api` 运行时 schema 的 `CloudContainerPurpose` 补齐 `HARNESS`。
- `admin-api` 与 `agent-api` 的只读 `CloudContainer` 模型对齐写入方：显式 `autoIndex: false`、移除只读侧索引与唯一约束声明、补齐 `timestamps: true`、修正关键字段类型并补齐缺失字段。
- `agent-api` 云容器回调与云存储回调路由提取共享内部 Bearer 鉴权中间件；保持现有双鉴权端点行为不变。
- `agent-api` 云容器公开错误白名单去重、大小写重复项归一匹配、移除不可达错误分支。
- 管理后台前端枚举消费兼容：类型与用途展示映射补齐 `HARNESS` 文案；启动对话框可选用途仍仅 `IDLE`。
- 领域模型文档同步（`docs/knowledges/domain/40-云资源与Harness`）。

**不在范围内**

- 开放 `HARNESS` 或其他非 `IDLE` 用途的管理后台启动入口；`adminStartCloudContainer` 的业务拒绝规则与文案不变。
- 修改 `cloud-controller` 写入方模型、索引、状态机或内部 API 行为；不调整 `cloudcontainers` 集合结构、不新增/删除集合与索引、不做存量数据迁移。
- 修改 `cloudstorages` 只读镜像缺失 `RESTORING` 等既存漂移至本次范围之外的模型差异。
- 迁移 `agent-api` 其他领域的内部路由鉴权（如租户、用户、模型配置、Harness 注册表等 `authorized` 重复实现），本次仅收敛云容器与云存储回调路由，避免扩大影响面。
- 不修改 GraphQL `CloudContainer` 既有字段集合、不新增 Query/Mutation、不改变管理端鉴权与租户/工作区可见性规则。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph CC["cloud-controller（cloudcontainers 唯一写入方）"]
        WRITER[CloudContainer 写入模型<br/>purpose: idle / harness / admin-task / workflow / session<br/>自建索引与唯一约束]
        REST[内部 REST /internal/containers]
        WRITER --> REST
    end

    subgraph ADMIN["admin-api"]
        CLIENT[CloudControllerClient]
        MAP[mapCloudContainer / toInternalPurpose<br/>双向用途映射]
        ADMIN_GQL[GraphQL CloudContainerPurpose<br/>IDLE / HARNESS / ADMIN_TASK / WORKFLOW / SESSION]
        ADMIN_MIRROR[CloudContainer 只读镜像<br/>autoIndex:false / 无索引声明 / timestamps:true]
        FALLBACK[控制面离线落库降级读取]
        CLIENT --> MAP
        MAP --> ADMIN_GQL
        FALLBACK --> MAP
        ADMIN_MIRROR --> FALLBACK
    end

    subgraph AGENT["agent-api"]
        AUTH[共享内部 Bearer 鉴权中间件<br/>timingSafeEqual / 401 UNAUTHORIZED]
        HOST_CB[云容器回调路由<br/>ready / terminal]
        STORAGE_CB[云存储回调路由<br/>archives / usage / restores]
        DUAL[双鉴权端点<br/>github-credential / commit-identity]
        AGENT_MIRROR[CloudContainer 只读镜像<br/>autoIndex:false / 无索引声明 / timestamps:true]
        PRESENTER[CloudHost 错误映射<br/>公开白名单 / 内部错误收敛]
        AUTH --> HOST_CB
        AUTH --> STORAGE_CB
        AGENT_MIRROR --> AGENT_SVC[CloudHostService / 对账 / 工作负载读取]
    end

    subgraph WEB["admin-web"]
        LIST[容器运行时实例列表<br/>用途展示映射含 HARNESS]
    end

    REST --> CLIENT
    ADMIN_GQL --> LIST
    WRITER -. Mongo 共享集合 .-> ADMIN_MIRROR
    WRITER -. Mongo 共享集合 .-> AGENT_MIRROR
    DUAL --> CC
```

核心原则：

- **单一写入方**：`cloud-controller` 独占 `cloudcontainers` 写入权与索引维护权；只读服务仅映射/读取，不自动建索引、不声明唯一约束。
- **契约与映射同源完备**：用途枚举在 GraphQL 契约、运行时 schema 与双向映射一一对应，未知值仅做安全兜底，不静默吞掉已知枚举。
- **鉴权行为等价收敛**：提取共享中间件只消除重复实现，不改变令牌格式、比较方式、状态码与双鉴权语义。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 管理 API | Node.js 24+、TypeScript（strict）、Express 5、GraphQL Yoga、Mongoose | 沿用；契约/运行时 schema 枚举补齐、映射与只读镜像对齐 |
| 核心 API | Node.js 24+、TypeScript（strict）、Express 5、GraphQL Yoga、Mongoose | 沿用；共享内部鉴权中间件、只读镜像对齐、错误白名单收敛 |
| 云容器控制 | Node.js 24+、TypeScript（strict）、Express 5、Mongoose | 写入方保持不变，仅作为模型与枚举事实基准 |
| 管理后台前端 | React 19+、TypeScript（strict）、Apollo Client v4 | 仅消费枚举补齐 `HARNESS` 展示映射，不新增页面/交互 |
| 数据库 | MongoDB | 集合结构零变更、零迁移；只读侧不建索引 |
| 测试 | Vitest | 沿现有单测/路由测试/模型测试体系 |

### 2.3 模块划分

```mermaid
graph LR
    CC[cloud-controller CloudContainer 写入模型<br/>事实基准：字段、类型、枚举、索引]
    subgraph AdminAPI["admin-api"]
        MAPPER[用途双向映射与 CloudContainer DTO 归一]
        SCHEMA[GraphQL CloudContainer 契约与运行时 schema]
        RO[只读 CloudContainer 镜像与降级读取]
        MAPPER --> SCHEMA
        RO --> MAPPER
    end
    subgraph AgentAPI["agent-api"]
        MID[共享内部 Bearer 鉴权中间件]
        CBRoutes[云容器/云存储回调路由]
        WHITELIST[CloudHost 公开错误映射]
        RO2[只读 CloudContainer 镜像]
        MID --> CBRoutes
        RO2 --> HOSTSVC[CloudHost 读取/对账/工作负载]
    end
    CC -.字段/类型/枚举基准.-> MAPPER
    CC -.字段/类型基准.-> RO
    CC -.字段/类型基准.-> RO2
    CC -.purpose=harness.-> MAPPER
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 用途双向映射与 DTO 归一 | 内部小写用途 ↔ GraphQL 大写枚举，统一归一内部 API 响应与落库文档 | 完整覆盖 5 种用途；未知用途回落 `IDLE`；`toInternalPurpose` 覆盖 `HARNESS → harness` |
| GraphQL 契约与运行时 schema | 对管理后台暴露完整 `CloudContainerPurpose` 枚举 | 契约与运行时 typedef 保持逐字段一致；仅新增枚举值，不改字段 |
| 只读 `CloudContainer` 镜像（admin-api / agent-api） | 只读映射 `cloudcontainers`，支撑代理展示降级读取、版本/已安装负载/对账读取 | `autoIndex: false`、无 `index`/`unique` 声明、`timestamps: true`、字段类型与写入方一致、保留 `strict: false` 兼容未来追加字段 |
| 管理后台枚举消费 | 将 `HARNESS` 纳入类型与用途展示文案 | 启动可选用途列表仍仅 `IDLE`；不在前端暴露非空闲启动项 |
| 共享内部 Bearer 鉴权中间件 | 对仅允许服务间访问的内部回调统一执行 `INTERNAL_API_TOKEN` 校验 | 恒定时间比较、空配置拒绝、401 `UNAUTHORIZED`、不记录凭证；不拦截/不改变双鉴权端点 |
| 云容器公开错误映射 | 将已知业务错误透传为 GraphQL 错误，其他错误收敛为 `internal error` | 白名单唯一化与大小写归一匹配；保留原始文案；移除不可达的特判分支 |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/admin-cloud-container.graphql` 及运行时 schema）

**变更类型**：仅向 `CloudContainerPurpose` 枚举新增 `HARNESS`，其余字段、Query、Mutation 与鉴权要求不变。

| 项 | 变更前 | 变更后 | 兼容性说明 |
|---|---|---|---|
| `enum CloudContainerPurpose` | `IDLE` / `ADMIN_TASK` / `WORKFLOW` / `SESSION` | 新增 `HARNESS` | 追加式枚举值，对不查询/不使用该值的旧客户端向后兼容 |
| `CloudContainer.purpose` | 无法表达 Harness 实例，映射回落 `IDLE` | 可返回 `HARNESS` | 修复管理后台用途列与降级视图；字段类型与非空性不变 |
| `adminStartCloudContainer(purpose:)` | 入参类型接受现有枚举，业务校验仅允许 `IDLE` | 入参类型因枚举扩展可出现 `HARNESS`，业务校验仍仅允许 `IDLE` | 非 `IDLE` 继续返回既有 `该任务类型暂未开放`，不调用控制面 |
| `adminCloudContainers` / `adminCloudContainerControlPlane` | 管理端鉴权、降级展示与返回形态不变 | 不变 | 仅 `purpose` 可为 `HARNESS` |

鉴权与多租户边界：

- 管理端 Query/Mutation 继续要求管理员 JWT，未认证返回 `UNAUTHENTICATED`（错误信息 `Not authenticated`），不因新增枚举值调整权限。
- `CloudContainer` 不新增字段暴露，管理端可见范围与既有管理员权限一致；不从 `cloudcontainers` 只读镜像新增跨租户查询或放大数据返回。

### 3.2 内部接口约定（不改变协议）

`admin-api` 调用的 `/internal/containers` 响应已由 `cloud-controller` 返回小写 `purpose`（含 `harness`）；本次不修改内部 REST 路径、请求体与响应体形态，仅要求消费端映射完整：

| 方向 | 输入 | 输出 | 说明 |
|---|---|---|---|
| 内部 → GraphQL | `idle` / `harness` / `admin-task` / `workflow` / `session` | `IDLE` / `HARNESS` / `ADMIN_TASK` / `WORKFLOW` / `SESSION` | `mapCloudContainer` 用于内部 API 响应与控制面不可达时的落库文档 |
| GraphQL → 内部 | `IDLE` / `HARNESS` / `ADMIN_TASK` / `WORKFLOW` / `SESSION` | `idle` / `harness` / `admin-task` / `workflow` / `session` | `toInternalPurpose` 完整映射；未知值仍小写透传交控制面校验 |
| 未知用途 | 非已知字符串 | `IDLE` | 保持现有安全兜底，避免非法 GraphQL 枚举打挂整条查询；未知状态仍回落 `FAILED` |

`agent-api` 内部回调接口（云容器 `ready` / `terminal`、云存储 `archives` / `usage` / `restores`）路径、请求/响应与错误码**无变更**：

| 项目 | 语义（保持不变） |
|---|---|
| 鉴权 | `Authorization: Bearer <INTERNAL_API_TOKEN>`；未配置令牌或校验失败返回 `401 {"error":"UNAUTHORIZED"}` |
| 双鉴权端点 | 容器凭据申请与提交身份下发仍支持 `INTERNAL_API_TOKEN` 或容器内控制器凭证，拒绝状态（401/403）、特有 404/`unset` 语义与返回结构保持不变 |
| 业务错误 | 云容器回调未知对象 `404 NOT_FOUND`、非法终态参数 `400 INVALID_BODY`、内部异常 `500 INTERNAL_ERROR`；云存储回调非法 ID/对象不存在 `404 NOT_FOUND`、非法 body `400 INVALID_BODY`、内部异常 `500 INTERNAL_ERROR` |

### 3.3 错误码与错误提示收敛

- **无新增公开错误码与错误文案**；GraphQL 既有业务提示保持逐字一致（含 `Cloud host not found`、小写 `cloud host not found` 等既有变体）。
- `CLOUD_HOST_PUBLIC_ERRORS` 收敛规则：
  - 完全重复项去重；仅大小写不同的同一提示按大小写不敏感归一去重，匹配时以规范化形式判断，但抛出时保留原始错误文案，保证既有大写/小写抛出点的调用方可见行为不变。
  - 移除 `Working directory already exists` 的特判分支：该文案不在公开白名单内，分支永远不可达；其面向工作目录领域的独立映射不受影响。
  - 不在公开白名单/前缀名单内的错误继续统一收敛为 `GraphQLError('internal error')`。
- 事件：不新增领域事件、MQ 消息或 WebSocket 消息。

## 4. 数据模型

### 4.1 数据库设计

#### 集合：`cloudcontainers`（`cloud-controller` 唯一写入方，结构零变更）

本次不新增/修改集合字段与索引，仅对齐只读消费方对写方模型的认知。与本次修复直接相关的写方事实：

| 字段 | 写入方类型 | 说明 |
|---|---|---|
| `name` | String，unique（写入方维护） | K8s Job 名；只读镜像不得再声明唯一约束 |
| `status` | String enum：creating / connecting / initializing / online / destroying / exited / failed | 只读映射未知值回落 `FAILED` |
| `purpose` | String enum：idle / harness / admin-task / workflow / session，必填 | `/internal/containers` 仅接受 idle / harness；管理端 GraphQL 枚举需含 `HARNESS` |
| `hostId` / `hostName` | String | 云容器关联 |
| `userId` / `tenantId` / `workspaceId` | String | 归属；只读镜像按 String 对齐（避免 ObjectId 漂移） |
| `harnessTypes` / `agentGearMinVersion` / `agentGearVersion` | `[String]` / String / String | Harness 集合与 agent-gear 版本（`agentGearVersion` 无索引、默认 null） |
| `workloadIds` | `[ObjectId]` | 显式选择顺序；只读镜像须为 ObjectId 数组，不得声明为 String 数组 |
| `workloadPlan` | 子文档[]，`workloadId` 为 ObjectId | 执行计划快照，顺序即执行顺序 |
| `installedWorkloads` | 子文档[]（workloadId/name/installedAt/source） | 只增不删；只读侧可按 Mixed 容忍历史结构 |
| `createdAt` / `updatedAt` | Date（timestamps） | 只读镜像需启用 `timestamps: true` 以便按 `createdAt` 排序与类型稳定 |
| 存储挂载快照字段 | String / Number / Date / Boolean | `storageId`、`storageArchiveStatus`、`storageArchiveSkipped`、`mustFailure` 等只读证据字段 |

#### 只读镜像契约（`agent-api`、`admin-api`）

| 约束项 | 目标口径 | 原因 |
|---|---|---|
| 集合与写权 | `collection: 'cloudcontainers'`，只读引用，不执行任何写操作 | 保持 `cloud-controller` 单一写入方 |
| 索引纪律 | 显式 `autoIndex: false`；不声明 `index: true`、`unique: true` 或任何二级索引；不调用该集合的 `createIndexes` / `syncIndexes` | 防止只读服务在共享集合上创建/复活冲突索引或误删写方索引 |
| 时间字段 | 显式 `timestamps: true` | 支撑 `createdAt: -1` 排序与时间字段类型一致 |
| 字段覆盖与类型 | 覆盖本服务读取字段及关键写方字段；`workloadIds` 为 `[ObjectId]`、`workloadPlan.workloadId` 为 ObjectId、`name` 无唯一约束、归属字段为 String；补齐 `agentGearVersion` 等缺失字段 | 消除跨服务字段类型与覆盖漂移，避免读取缺失/类型误判 |
| 前向兼容 | 保留 `strict: false` | 容忍写入方后续追加字段，避免只读镜像阻断读取 |
| 存量兼容 | 字段提供 `null`/`[]`/`false` 安全默认值，不改存量数据 | 零迁移；历史行缺字段可读 |

### 4.2 缓存设计

无变更：本次不新增/修改 Redis 键、缓存策略、TTL 或本地缓存；用途映射与字段归一为纯内存转换。

## 5. 技术设计

### 5.1 用途映射与控制面离线降级

```mermaid
sequenceDiagram
    participant Web as admin-web
    participant API as admin-api GraphQL
    participant Client as CloudControllerClient
    participant CC as cloud-controller
    participant DB as cloudcontainers

    Web->>API: adminCloudContainers
    alt 控制面可达
        API->>Client: list()
        Client->>CC: GET /internal/containers
        CC-->>Client: [{ purpose: 'harness', ... }]
        Client->>Client: mapCloudContainer：harness → HARNESS
        Client-->>API: CloudContainerDTO.purpose = 'HARNESS'
    else 控制面不可达
        API->>DB: findStoredCloudContainers() 只读降级
        DB-->>API: 落库文档（purpose: 'harness'）
        API->>API: mapCloudContainer：harness → HARNESS
    end
    API-->>Web: purpose = HARNESS
    Web->>Web: CONTAINER_PURPOSE_LABELS['HARNESS'] 展示 Harness
```

设计要点：

1. **映射表完备**：内部→GraphQL 与 GraphQL→内部映射表均显式声明 5 种用途（含 `harness`/`HARNESS`）；在线代理与离线降级共用 `mapCloudContainer()` 同一入口，避免两套映射口径。
2. **兜底不变**：未知状态仍回落 `FAILED`、未知/缺失用途仍回落 `IDLE`，不因扩展枚举改变异常输入的安全行为。
3. **启动限制不下放**：`adminStartCloudContainer` 仍先校验 `purpose === 'IDLE'`，其余返回既有「该任务类型暂未开放」且不调用控制面；`GQL_TO_PURPOSE` 补齐 `HARNESS` 仅为枚举双向映射完备，不开放该用途启动。
4. **前端消费兼容**：管理后台类型与用途文案映射补齐 `HARNESS`（展示为 `Harness`），`PURPOSE_OPTIONS` 仍仅 `['IDLE']`；GraphQL 契约、运行时 schema 与前端生成类型保持同步，避免后端可返回新枚举而前端展示为空。

### 5.2 只读镜像与索引边界

```mermaid
flowchart LR
    W[cloud-controller 写入模型<br/>唯一声明 name unique / 状态与归属索引] --> M[(cloudcontainers)]
    M --> A[admin-api 只读镜像<br/>autoIndex:false / 无索引与唯一声明 / timestamps:true]
    M --> G[agent-api 只读镜像<br/>autoIndex:false / 无索引声明 / timestamps:true]
    A --> R1[降级列表 / 计费读取]
    G --> R2[按 hostId 读取最新容器 / 版本读取 / 对账 / 已安装工作负载]
```

设计要点：

1. **自动建索引关闭**：两个只读镜像都显式 `autoIndex: false`，并从只读 schema 移除 `index: true` 与 `unique: true`；服务启动不主动对 `cloudcontainers` 执行 `createIndexes` / `syncIndexes`，索引创建与演进完全归 `cloud-controller`。
2. **字段契约对齐**：只读镜像按 §4.1 对齐字段名、BSON 类型与时间字段（`timestamps: true`），补齐缺失的版本等相关字段；保留 `strict: false` 与安全默认值，保证读写双方独立发布期间前向/历史兼容。
3. **读取语义不回归**：`agent-api` 按 `createdAt: -1` 读取最新容器、读取 `agentGearVersion` 与 `installedWorkloads`，`admin-api` 降级按 `createdAt` 倒序并归一 DTO，均继续工作；本次不新增数据库查询、不改变排序口径。
4. **零迁移零写入**：不创建迁移脚本、不回填/重建存量文档、不修改写入方模型；若存量数据缺字段，读取侧按既有默认/可空语义处理。

### 5.3 内部回调鉴权统一与错误白名单收敛

```mermaid
flowchart TD
    subgraph CloudHost["云容器内部路由"]
        H0[github-credential / commit-identity] --> HA[原有双鉴权逻辑<br/>服务令牌或 Controller key]
        H1[POST ready / terminal] --> M[共享内部 Bearer 鉴权中间件]
    end
    subgraph CloudStorage["云存储内部路由"]
        S1[POST archives / usage / restores] --> M
    end
    M -->|缺少/为空/不匹配令牌| X[401 UNAUTHORIZED<br/>不进入业务处理]
    M -->|校验通过| B[进入路由处理器]
```

设计要点：

1. **共享中间件语义等价**：共享内部 Bearer 鉴权中间件集中封装现有规则：未配置 `INTERNAL_API_TOKEN` 拒绝、请求缺少 `Authorization` 拒绝、期望值 `Bearer <token>` 与请求头按字节长度一致且 `timingSafeEqual` 恒定时间比较；失败统一 `401 {"error":"UNAUTHORIZED"}`。不记录任何请求头/令牌。
2. **挂载边界**：共享中间件只挂载到仅允许服务间令牌的云容器 `ready`/`terminal` 与云存储回调路由；`github-credential` / `commit-identity` 继续走既有双鉴权逻辑（服务令牌或 Controller key），挂载顺序与端点语义不变。
3. **公开错误匹配收敛**：公开错误名单以大小写不敏感规范键去重匹配（返回原始错误消息），消除 `Cloud host not found` / `cloud host not found` 重复维护且覆盖 `cloud-host-issues-linkage` 等小写抛出点；移除 `Working directory already exists` 不可达特判（既不在公开名单中，也由工作目录领域独立映射）。前缀白名单与 `GraphQLError` 直接透传逻辑保持不变。
4. **错误边界不扩大**：仅已知公开业务文案与既有前缀透传，其余仍收敛为 `internal error`；本次不新增公开错误，不改变 GraphQL 错误 `extensions.code` 的既有映射（`Working directory not found` 仍保留 `WORKING_DIRECTORY_NOT_FOUND`）。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 管理端用途枚举表达 | 复用现有枚举并把 harness 继续映射为 IDLE | 在 GraphQL 契约与运行时 schema 追加 `HARNESS` | 追加 `HARNESS` | 准确表达唯一写入方已有用途；追加枚举向后兼容，与 PRD 验收一致 |
| 未知用途处理 | 映射为新值报错打挂查询 | 保持回落 `IDLE` 的安全兜底 | 保持回落 `IDLE` | 不因未来未知值影响整条列表；仅已知 `harness` 正确映射 |
| 管理端启动入口 | 随枚举补齐开放 `HARNESS` 启动 | 仍仅允许 `IDLE` | 仍仅允许 `IDLE` | 本次为缺陷修复，不开放新业务能力；保留既有拒绝文案与测试语义 |
| 只读镜像索引策略 | 允许只读侧自动建索引保证查询性能 | `autoIndex: false` 且只读侧不声明索引/唯一约束 | 只读侧禁用并移除 | 共享集合索引由写入方唯一维护，避免多服务启动冲突与误删风险 |
| 只读镜像字段对齐方式 | 依赖 `strict: false` 不显式声明字段 | 显式声明对齐字段并保留 `strict: false` | 显式声明 + `strict: false` | 保证当前读取字段类型与默认值可靠，同时兼容写入方未来追加字段 |
| 只读镜像缺少的字段 | 只补当前代码已读字段 | 补齐写方关键字段（含版本、工作负载、归属、存储证据等） | 补齐关键字段 | 与写入方对齐、降低后续字段漂移；不改集合数据 |
| 内部回调鉴权复用 | 在云容器/云存储路由保留各自实现 | 提取共享中间件仅用于服务令牌回调；双鉴权端点保持原实现 | 提取共享中间件 + 保留双鉴权 | 去重且不破坏 `github-credential`/`commit-identity` 的双鉴权语义 |
| 公开错误大小写重复 | 删除小写项（可能误收敛） | 规范键大小写不敏感去重匹配，保留原始文案 | 大小写不敏感匹配 + 原样文案 | 消除重复维护且不改变小写抛出点的用户可见错误行为 |
| 前端改动范围 | 不改前端 | 仅同步枚举类型与展示文案，启动选项仍仅 IDLE | 最小消费兼容 | 后端返回 `HARNESS` 时页面可读；不引入新交互 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `cloud-controller` 的 `CloudContainer` 写入模型与用途枚举 | 作为字段类型、用途枚举与索引维护的唯一事实基准 |
| 依赖 | 现有 `INTERNAL_API_TOKEN` 内部鉴权机制 | 不改变令牌格式、管理方式与传递方式 |
| 依赖 | 现有 GraphQL 契约与 `admin-web` 契约生成/类型体系 | 枚举变更需在契约、运行时 schema、前端类型与展示映射保持一致 |
| 约束 | 单一写入方 | 只读服务不得写入 `cloudcontainers`，不创建/删除其索引，不进行数据迁移 |
| 约束 | 兼容性 | 不改变已有 GraphQL 字段/Query/Mutation 语义与内部 REST 路径/响应/错误码；仅追加 `HARNESS` 枚举 |
| 约束 | 启动能力不变 | `adminStartCloudContainer` 仍仅允许 `IDLE`，非 `IDLE` 文案不变 |
| 约束 | 鉴权严格不降低 | 缺失/错误/空配置令牌一律拒绝；不记录凭证；双鉴权端点不得被服务令牌中间件误拦截 |
| 约束 | 可观测性规范 | 遵循 `contracts/observability.md` 与 `common-rules.md`：pino 原生签名、禁止 `console`、不打印 headers/body/敏感值 |
| 约束 | 领域模型同步 | 同步更新 `docs/knowledges/domain/40-云资源与Harness` 相关口径，不新增上下文或聚合字段 |

## 7. 项目结构

本次不新增服务与目录，沿用现有 monorepo 分层；具体文件与改动清单由下游「实现方案」节点给出：

```text
contracts/                    # 管理端 GraphQL 契约枚举补齐 HARNESS
servers/admin-api/            # 用途映射、GraphQL schema、只读 CloudContainer 镜像对齐
servers/agent-api/            # 共享内部 Bearer 鉴权中间件、云容器/云存储回调路由、只读镜像对齐、错误白名单收敛
servers/cloud-controller/     # 保持不变（写入方事实基准）
apps/admin-web/               # 仅枚举类型与用途展示文案消费兼容
docs/knowledges/domain/40-云资源与Harness/
                              # CloudContainer 用途与只读镜像/内部鉴权口径同步
```

## 8. 非功能需求

### 8.1 性能

| 指标 | 目标 |
|------|------|
| 列表与读取 | 用途/字段映射为 O(1) 内存字典查找，不新增数据库查询、HTTP 请求或轮询频次 |
| 启动开销 | 只读服务不自动构建 `cloudcontainers` 索引，不增加启动期数据库 DDL 开销 |
| 内存/负载 | 不新增缓存、连接或后台任务；请求处理路径与现状一致 |

### 8.2 安全

- 内部回调鉴权保持恒定时间比较（长度不等直接拒绝），空/缺失令牌 fail-closed；不新增免鉴权入口。
- 鉴权中间件与错误处理不输出 `Authorization` 头、令牌或请求体；日志遵循脱敏契约。
- GraphQL 公开错误白名单继续收窄透传范围，未知内部错误统一收敛为 `internal error`，不扩大敏感信息暴露面。
- 管理端查询继续经管理员鉴权守卫；只读镜像字段补齐仅用于服务内部读取/归一，不自动扩大对外 GraphQL 返回字段或跨租户可见范围。

### 8.3 可观测性

- 不新增日志事件、指标、tracing span 或告警契约；沿用既有结构化日志与错误日志路径（pino 原生签名、错误进 `err` 字段、禁止 `console`）。
- 鉴权失败响应保持既有 `401 UNAUTHORIZED`，不因统一中间件新增敏感日志；用途映射为纯转换，无高频噪声日志。
- 现有启动/读取错误日志（如版本读取失败降级告警）保持原语义，不因只读镜像对齐而丢失或升级级别。

## 9. 验收标准

- [ ] `admin-api` 的 GraphQL 契约、运行时 schema 与 `admin-api` 双向映射完整支持 `harness ↔ HARNESS`；内部 API 返回与落库降级读取的 Harness 容器均返回 `purpose: HARNESS`，不再回落 `IDLE`；未知用途仍安全回落 `IDLE`、未知状态仍回落 `FAILED`。
- [ ] `adminStartCloudContainer` 业务仍仅接受 `IDLE`，非 `IDLE` 返回既有「该任务类型暂未开放」且不调用控制面；管理后台启动对话框仍仅提供 `IDLE` 选项，同时用途展示可正确显示 `HARNESS`。
- [ ] `agent-api` 与 `admin-api` 的只读 `CloudContainer` 镜像均显式 `autoIndex: false`、无索引/唯一约束声明、启用 `timestamps: true`，字段类型与写入方一致（含 `workloadIds: [ObjectId]`、`purpose` 枚举含 `harness`、`agentGearVersion` 等关键字段），不触发只读侧自动建索引，不修改写方集合结构与数据。
- [ ] `agent-api` 云容器/云存储内部回调共用统一内部 Bearer 鉴权中间件，校验失败/空配置返回 401 且不进入业务；双鉴权端点（容器凭据申请、提交身份下发）原有行为与状态码不变。
- [ ] 容器公开错误白名单去重（大小写不敏感归一匹配、保留原始文案），`Working directory already exists` 不可达分支已移除；既有公开错误逐字透传、未知错误继续收敛为 `internal error`，无新增公开错误码/文案。
- [ ] 领域模型文档 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` 与 `01-聚合与实体.md` 已同步；无存量数据迁移；现有及新增验证通过（任务拆解、测试矩阵与上线单由下游「实现方案」节点补齐）。

## 10. 相关文档

- [关联 PRD：容器运行时实例用途识别与内部数据一致性修复](../../product/draft/20261222-cloud-container-purpose-schema-alignment.md)
- [关联 Issue：Deliay/z-agent-gear#848](https://github.com/Deliay/z-agent-gear/issues/848)（关联汇总 Issue：#843）
- [管理端云容器 GraphQL 契约](../../../contracts/admin-cloud-container.graphql)
- [Cloud Controller WS 与内部 REST 契约](../../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../../contracts/observability.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [通用开发规范](../../common-rules.md)
