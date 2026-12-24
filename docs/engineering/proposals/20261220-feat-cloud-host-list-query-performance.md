---
description: 消除云容器列表 N+1 查询与计费请求、按工作区复用模型清单计算并补齐云容器/云存储索引的技术设计
type: Permanent
tags: [云容器, 性能, GraphQL, 批量加载, 索引, 模型下发]
---

# 云容器列表查询性能与模型下发扇出优化 - 技术提案

**功能名称**：云容器列表查询性能与模型下发扇出优化
**关联 PRD**：[20261220-cloud-host-list-query-performance.md](../../product/draft/20261220-cloud-host-list-query-performance.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-20
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#846](https://github.com/Deliay/z-agent-gear/issues/846)
**feat-branch**：`feature/20261220-cloud-host-list-query-performance`
**目标分支**：`main`
**领域模型影响**：`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（CloudHost / CloudStorage 索引与读模型口径、运行期模型下发单轮按工作区复用计算）、`docs/knowledges/domain/70-模型网关/00-上下文概览.md`（运行期下发链路同工作区复用计算）、`docs/knowledges/domain/80-计费与计量/00-上下文概览.md`（规格报价展示短期缓存口径）；不新增限界上下文、聚合、字段、状态机或权限，领域模型库索引与上下文地图无需变更。

## 1. 概述

### 1.1 背景

`agent-api` 的云容器读取与模型下发链路存在三处规模放大问题：

1. **`myCloudHosts` 列表 N+1 DB 查询**：`CloudHostService.list()` 对每台云容器执行一次 `Session.countDocuments`；`CloudHost` 字段解析器逐台查询 `WorkingDirectory`、`CloudStorage`、`CloudContainer`（`agentGearVersion.currentVersion` 与 `workloadInstalling`），`Controller.cloudHost` 逐控制器查询 `CloudHost` 并再查一次活动会话数。列表规模为 N 时，数据库查询次数随 N 线性增长。
2. **`CloudHost.spec` / `cloudHostSpecs` N+1 计费 HTTP 请求**：列表中的每台云容器及其规格列表均逐条调用 `billingClient.getSpecQuote(spec)`；同一规格（CPU、内存、临时存储三元组相同）的报价被重复请求，且并发查看时没有合并。
3. **模型清单扇出重复计算与逐台会话查询**：`cloud-host-model-push` 对同一次扇出中的每台 RUNNING 云容器分别解析工作区上下文、执行模型/供应商查询并构建 `ModelProvision`；同一工作区的多台云容器得到同一份结果却重复计算。同时 `resolveMinimalForHost` 对每台云容器分别执行 `Session.find` 判断精简模式。另存在云存储写操作后多余的 `findById` 回读。

数据层方面，`cloudhosts` 存在重复声明的 `{controllerId: 1}` 索引声明，缺少支撑按工作区倒序列表与按状态扫描的复合索引；`cloudstorages` 缺少支撑归档/复原对账扫描（按状态 + 更新时间）的复合索引。历史数据积累后相关查询与后台补偿效率下降。

本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

### 1.2 目标

- `myCloudHosts` / `cloudHost` / `Controller.cloudHost` 关联字段的数据库查询次数与云容器数量 N 解耦，列表路径保持常数级批量查询。
- 规格报价按 `(cpu, memoryGi, ephemeralStorageGi)` 去重：同规格在一轮列表与并发请求中只触发一次计费 HTTP 查询；通过短期缓存跨请求复用，失败不缓存。
- 单次模型清单扇出中，同一 `resourceWorkspaceId` 的 `ModelProvision` 只计算一次；活跃会话精简模式判定由逐台 `Session.find` 合并为单次 `$in` 批量查询。
- 通过幂等迁移建立 `cloudhosts` 与 `cloudstorages` 所需复合索引，清理重复索引声明；云存储写操作直接使用写后返回结果，移除多余回读。
- 不改变 GraphQL 契约、鉴权与多租户/工作区可见性、云容器/云存储状态机、计费口径与错误码；存量数据零迁移。

### 1.3 范围

**在范围内**

- `servers/agent-api` GraphQL 云容器字段解析链路：请求级批量加载器（`CloudContainer`、`CloudStorage`、`WorkingDirectory`、`CloudHost` 与活动会话数聚合）。
- `CloudHostService.list()` 活动会话数统计改为单次聚合；`Controller.cloudHost` 批量加载。
- `CloudHost.workloadInstalling` 在非 `STARTING` 云容器上直接短路。
- `CloudHostSpecService` 的规格报价短期缓存（进程内 + Redis）与并发 single-flight；`CloudHost.spec`、`cloudHostSpecs` 与规格报价读路径复用。
- `cloud-host-model-push` 单轮扇出内按工作区缓存 `ModelProvision` 计算结果，并批量查询活跃会话。
- `cloudhosts` / `cloudstorages` 复合索引补充、重复索引声明清理、幂等索引迁移。
- `cloud-storage-service` 写操作直接复用 `findOneAndUpdate` 返回的最新文档，移除多余 `findById`。
- 领域模型文档同步（云资源、模型网关、计费上下文中的读模型/索引/口径事实）。

**不在范围内**

- GraphQL schema 字段、类型、参数、返回形态变更；分页化 `myCloudHosts` 或新增 REST / MCP 接口。
- 云容器与云存储的状态机、生命周期、归属与权限规则变更。
- 计费金额、账单、规格分段小时计费、价格档位与 `admin-api` 计费逻辑变更；不新增价格变更事件/主动失效协议。
- 云容器列表投影裁剪、前端查询语句调整与任何界面/文案改动。
- `cloud-host-model-push` 的推送并发上限、重试策略、`harness:models` 协议与 cloud-controller 侧逻辑变更。
- 检索类字段的长期缓存、跨请求用户数据缓存。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph Web["agent-web（React + Apollo Client）"]
        LIST[云容器列表 / 详情 / 创建对话框]
    end

    subgraph API["agent-api（Express + GraphQL Yoga）"]
        RES[cloud-host Resolver]
        DL[请求级 CloudHost Loaders<br/>CloudHost / CloudContainer / CloudStorage / WorkingDirectory / 会话数]
        LIST_SVC[CloudHostService.list<br/>单次 Session 聚合]
        SPEC_SVC[CloudHostSpecService<br/>规格报价缓存 + single-flight]
        STORE_SVC[CloudStorageService<br/>写后直接映射]
        PUSH[cloud-host-model-push<br/>单轮工作区 Memo + 会话批量查询]
    end

    subgraph Cache["缓存"]
        L1[进程内短期 Map]
        REDIS[(Redis 规格报价缓存)]
    end

    subgraph DB["MongoDB"]
        CH[(cloudhosts)]
        CC[(cloudcontainers)]
        CS[(cloudstorages)]
        WD[(workingdirectories)]
        SS[(sessions)]
    end

    subgraph External["外部服务"]
        BILL[admin-api 计费服务<br/>/internal/billing/spec-quote]
        CTRL[cloud-controller<br/>/internal/containers/:id/harness-models]
    end

    LIST --> RES
    RES --> DL
    RES --> LIST_SVC
    LIST_SVC --> CH
    LIST_SVC --> SS
    DL --> CH
    DL --> CC
    DL --> CS
    DL --> WD
    DL --> SS
    RES --> SPEC_SVC
    SPEC_SVC --> L1
    SPEC_SVC --> REDIS
    SPEC_SVC --> BILL
    STORE_SVC --> CS
    PUSH --> CH
    PUSH --> SS
    PUSH --> CTRL
```

核心原则：

- **请求级批量加载只服务单次 GraphQL 请求**：DataLoader 在请求上下文内创建，闭包绑定当前 `userId` 与工作区上下文；不进入模块级单例，避免跨请求/跨用户缓存污染。
- **规格报价按资源三元组去重**：缓存键只包含平台规格的三个资源量，不包含用户或租户信息；短期 TTL + 并发 single-flight。
- **模型清单仅在单轮扇出内复用**：按 `resourceWorkspaceId` memo 化计算结果，不跨轮次持久化，保证下一次配置变更始终按最新数据计算。
- **读模型不改变事实源**：批量加载、报价缓存与写后返回只改变读取效率，不改变落库事实与业务状态机。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React + TypeScript（strict）、Apollo Client | 沿用现有栈与查询；本次无前端改动 |
| API | Node.js 24+、TypeScript（strict）、Express 5、GraphQL Yoga | 沿用现有栈；新增请求级批量加载器与结果缓存 |
| 数据访问 | Mongoose 9 + MongoDB | 不新增集合/字段；补充复合索引并清理重复声明 |
| 批量加载 | `dataloader`（沿用现有依赖） | 与工作流实例加载器相同的请求级模式：批处理、去重、请求内缓存 |
| 缓存 | 进程内短期 Map + Redis（ioredis，沿用现有客户端） | 仅缓存平台规格报价；Redis 异常降级 |
| 内部通信 | `BillingClient`（HTTP）、`CloudControllerClient`（HTTP） | 复用现有内部端点与错误映射，不改协议 |
| 可观测性 | pino 结构化日志 + OpenTelemetry | 批量/缓存/降级事件采用结构化字段与收敛日志 |

### 2.3 模块划分

```mermaid
graph LR
    C[cloud-host GraphQL 契约<br/>无字段变更] --> R[cloud-host Resolver]
    R --> L[cloud-host 请求级 Loaders]
    R --> S[CloudHostService]
    R --> P[CloudHostSpecService]
    S --> M1[(cloudhosts / sessions)]
    L --> M1
    L --> M2[(cloudcontainers / cloudstorages / workingdirectories)]
    P --> Q[规格报价缓存 + single-flight]
    Q --> B[admin-api 计费]
    W[CloudStorageService] --> M3[(cloudstorages)]
    F[cloud-host-model-push] --> M1
    F --> CT[cloud-controller]
    D[索引迁移] --> M1
    D --> M3
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 云容器 Resolver | 保持现有字段语义，委托服务与请求级加载器 | 字段级降级、`workloadInstalling` 短路 |
| 云容器请求级 Loaders | 批量加载 `CloudHost`、`CloudContainer`、`CloudStorage`、`WorkingDirectory` 与会话数 | `$in` 批量查询、去重、请求内缓存、单类失败降级 |
| CloudHostService | 云容器列表查询与活动会话数聚合 | 单次 `Session.aggregate` `$group`；显式补齐作用域条件 |
| CloudHostSpecService | 规格报价查询、缓存与并发合并 | 三元组缓存键、L1+Redis、single-flight、失败不缓存 |
| CloudStorageService | 云存储读写与状态映射 | `findOneAndUpdate` 返回文档直接映射，移除多余回读 |
| 模型下发服务 | 运行期模型清单扇出 | 单轮按 `resourceWorkspaceId` memo、批量 `Session.find`、并发闸门与失败隔离 |
| 索引迁移 | 幂等建立复合索引 | `ensureIndex`、固定索引名、兼容默认名冲突、无回填 |

## 3. API 契约设计

### 3.1 GraphQL Schema

**无 schema 变更**：`contracts/cloud-host.graphql` 中的类型、字段、参数与可空性保持不变，前端无需重新生成类型或调整查询。受本次内部实现影响的既有字段与语义边界如下：

```graphql
type Query {
  # 返回形态不变：[CloudHost!]!；排序仍为 createdAt 倒序，仅当前可见工作区内未软删云容器
  myCloudHosts: [CloudHost!]!
  cloudHost(id: ID!): CloudHost
  # 可见规格列表；hourlyCredits 来自短期报价缓存，结果与计费服务价格一致（最多 60s 延迟）
  cloudHostSpecs: [CloudHostSpec!]!
  # 报价入口返回形制不变；价格分档可来自短期缓存，availableBalance 实时获取
  cloudHostSpecBillingQuote(specId: ID!): CloudHostSpecBillingQuote!
}

extend type Controller {
  cloudHost: CloudHost
}
```

| 字段 | 语义 / 约束（设计层） |
|------|----------------------|
| `CloudHost.activeSessionCount` | 统计口径不变：该云容器控制器下未结束（`status != ended`）会话数；由批量聚合提供，无会话时返回 `0` |
| `CloudHost.defaultWorkingDirectory` | 解析口径不变：`workingDirectoryId`（兼容旧 `workspaceId`）对应工作目录路径；缺失/不可见时回退默认路径，批量加载不改变归属校验 |
| `CloudHost.storage` / `storageRestoring` | 摘要字段与 `STARTING + currentArchive` 判定不变；同一次请求内存储只批量读取一次 |
| `CloudHost.spec` | 快照装配口径不变（不回查规格表）；`hourlyCredits` 按 `(cpu, memoryGi, ephemeralStorageGi)` 复用短期报价，查询失败按现有本地降级价目返回 |
| `CloudHost.agentGearVersion` | 字段级读模型不变；`currentVersion` 来自 `CloudContainer.agentGearVersion` 批量读取，`latestVersion` 继续走现有版本缓存与 single-flight |
| `CloudHost.workloadInstalling` | 仅当云容器处于 `STARTING` 时取最新 `initializing` 容器的 `currentWorkloadName`；非 `STARTING` 直接返回 `null`，不查询容器集合 |
| `Controller.cloudHost` | 仅 `type=cloud` 且有登录用户时返回；按控制器批量加载未软删云容器，活动会话数复用批量聚合 |

**语义不变性**：

- 成功响应的字段集合、空值语义与失败场景与现状一致；批量加载失败时仅对应字段降级（`null` / `false` / 默认工作目录 / 空存储），不新增 GraphQL 错误码。
- `cloudHostSpecBillingQuote` 在规格不存在或不可见时仍返回既有错误；计费服务不可用时的错误语义不变。
- 缓存仅影响展示价格的时效（最长 60 秒），不影响创建扣费、规格分段小时计费或账单金额。

### 3.2 REST / OpenAPI 与内部接口

- **无新增或变更的公开 REST / OpenAPI 接口**。
- `agent-api → admin-api` 的 `GET /internal/billing/spec-quote` 请求/响应契约不变；只是调用侧增加短期缓存与并发合并。`GET /internal/billing/account` 余额查询保持逐次实时调用，不进入缓存。
- `agent-api → cloud-controller` 的运行期模型清单推送端点与 `ModelProvision` 结构不变；推送对象、精简模式判定参数与 `delivered:false` 语义不变。
- 云存储归档/复原/fork 相关的控制器调用与回调协议不变。

### 3.3 事件与错误码

- **无新增领域事件、消息队列事件或 WebSocket 消息**；模型下发、计费与云存储回调沿用现有协议。
- **无新增错误码**。现有错误映射保持不变：
  - 规格报价失败：规格列表/云容器规格字段沿用现有本地降级价目（展示不阻断）；独立报价入口沿用现有错误转译。
  - 批量加载器单类失败：记录 `warn` 并降级对应字段，不抛出到列表主体。
  - 模型下发单台失败：沿用逐台告警与隔离语义，不影响保存与同批其他云容器。
  - 云存储写操作未命中/状态冲突：沿用现有文案与回滚逻辑，`findOneAndUpdate` 返回空时仍按原有错误分支处理。

### 3.4 鉴权与多租户 / 工作区边界

- 所有 GraphQL 查询继续要求前台用户 JWT；未认证返回 `Not authenticated`，不新增免鉴权路径。
- **请求级加载器隔离**：加载器在 GraphQL context 中按请求创建，闭包绑定当前请求的 `userId` 与工作区上下文（`AuthContext` 现有认证信息）；不得作为模块级单例或跨请求共享缓存。`Controller.cloudHost` 继续只对 `type=cloud` 且当前用户可访问的控制器返回云容器。
- **聚合查询显式携带作用域条件**：Mongoose 的租户/工作区插件仅作用于 Query 钩子，不作用于 `aggregate`。`Session.aggregate` 必须显式构造与现有 `Session.countDocuments` 等价的过滤条件（`controllerId ∈ hosts`、`status != ended`、`actorFilter(userId)`，以及有工作区上下文时的 `tenantId`/`workspaceId` 可见集），不得因绕过插件而扩大统计范围。批量查询与聚合均不能越过现有归属与可见性规则。
- **缓存不承载授权数据**：规格报价缓存键只由 `cpu / memoryGi / ephemeralStorageGi` 组成，值为平台规格价格结果，不含用户、租户、工作区信息；任何用户/工作区的访问过滤仍由请求上下文和数据库查询完成，缓存命中不作为授权依据。
- **模型下发沿用内部边界**：`cloud-host-model-push` 属于内部扇出链路，按租户或全量触发；查询目标云容器与活跃会话时继续显式清空请求工作区上下文（`runWithWorkspace(undefined, ...)`），避免被当前 GraphQL 请求的工作区上下文收窄；`resourceWorkspaceId` 缺失的目标继续跳过并告警。

## 4. 数据模型

### 4.1 数据库模型

**无新增集合、无新增/变更字段、无数据回填**。仅调整索引声明并通过幂等迁移落地：

| 集合 | 变更 | 索引 / 键 | 设计用途 |
|------|------|-----------|---------|
| `cloudhosts` | 清理重复声明 | 保留单一 `{controllerId: 1}`（移除与字段级 `index: true` 重复的 schema 级声明） | 避免同一键模式重复声明；`Controller.cloudHost` 按控制器批量查询仍命中该索引 |
| `cloudhosts` | 新增复合索引 | `{resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1}`（固定名，如 `cloud_host_workspace_deleted_created`） | 支撑工作区维度下未删除云容器按创建时间倒序的列表查询 |
| `cloudhosts` | 新增复合索引 | `{status: 1, deletedAt: 1}`（固定名，如 `cloud_host_status_deleted`） | 支撑按状态扫描未删除云容器（含运行期模型推送目标筛选等） |
| `cloudstorages` | 新增复合索引 | `{status: 1, updatedAt: 1}`（固定名，如 `cloud_storage_status_updated`） | 支撑 `reconcileARCHIVING` / `reconcileRESTORING` 按状态与更新时间发现超时存储 |

约束与落地方式：

- 新增索引通过新的幂等迁移建立（沿用现有 `ensureIndex` 约定：固定索引名；索引已完全一致时跳过；若存在 Mongoose `autoIndex` 用默认名抢先建出的同键索引则替换，非默认名的冲突照常暴露）。迁移不执行数据回填，可重复执行。
- `cloudhosts` / `cloudstorages` 的模型声明与迁移声明保持一致；`autoIndex=true` 的开发/测试环境与 `autoIndex=false` 的生产环境最终索引形态一致。
- 云存储写操作设计：`findOneAndUpdate` 使用 `returnDocument: 'after'` 时，服务层直接基于返回值装配响应；仅当返回为空需要区分「不存在 / 并发状态变化」时沿用原有错误或回退查询语义，避免无条件二次 `findById`。

### 4.2 缓存设计

#### 4.2.1 规格报价短期缓存

| 维度 | 设计 |
|------|------|
| 缓存键 | `cloud-host-spec-quote:{cpu}:{memoryGi}:{ephemeralStorageGi}`（三个资源量归一为数值后拼接；不含用户/租户/工作区/规格 id） |
| 缓存值 | 规格报价结果（`hourlyCredits`、`tiers` 与构建报价所需的最小价格数据；不含余额或任何身份信息） |
| L1（进程内） | 有界 Map（上限约 500 个键，超出淘汰最旧项），TTL 60s；用于吸收同进程并发与高频读取 |
| L2（Redis） | 与 L1 相同的 JSON 值，`SET ... EX 60`；跨实例共享；读取/写入失败仅 `warn` 并降级到 L1/直连 |
| 并发合并 | 进程内按缓存键 single-flight：缓存未命中时同一键的并发调用共享同一个上游请求，完成后清理在途记录；所有等待方收到同一结果或同一错误 |
| 失败处理 | 上游失败或超时不写入缓存（不做负缓存），由调用方按现有规则降级或报错；下一次请求可重试 |
| TTL 与刷新 | 最长 60s 自然过期；不提供主动失效接口（不改变 admin-api 契约）；实际计费仍由 admin-api 按自身价目与账本执行 |
| 余额 | `billingClient.getAccount` 不进入本缓存，报价入口的 `availableBalance` 仍实时查询，失败时按现状返回 `null` |

#### 4.2.2 请求级加载缓存

- 请求级 DataLoader 的缓存生命周期与 GraphQL 请求一致，请求结束即释放；键为实体 id 或控制器 id，批量读取后按原始键顺序返回（缺失返回 `null` / `0` / 默认值）。
- 不再为 `CloudHost.storage` / `storageRestoring` 维护跨请求缓存；同一请求内通过批量加载器共享同一次批量查询结果。

#### 4.2.3 模型下发轮次内 Memo

- 单次扇出入口调用（按租户或全局）内维护 `Map<workspaceId, Promise<ModelProvision | null>>`；只在该轮次生命周期内有效，轮次结束释放。
- 不写入 Redis/数据库，不跨轮次复用。

## 5. 技术设计（设计层）

### 5.1 核心流程

#### 5.1.1 云容器列表读取

```mermaid
sequenceDiagram
    participant U as 用户
    participant G as GraphQL 请求上下文
    participant R as cloud-host Resolver
    participant L as 请求级 Loaders
    participant S as CloudHostService
    participant DB as MongoDB
    participant Q as CloudHostSpecService
    participant B as 计费服务

    U->>G: myCloudHosts
    G->>R: 认证后的请求上下文（userId + 工作区）
    R->>S: list()
    S->>DB: CloudHost.find(...).sort(createdAt desc)
    S->>DB: Session.aggregate($match + $group by controllerId)
    S-->>R: 云容器基础列表（含 activeSessionCount）
    R->>L: 批量解析目录 / 存储 / 容器版本 / 安装状态
    L->>DB: 各类字段单次 $in 批量查询（按需）
    L-->>R: 字段值（缺失/失败降级）
    R->>Q: 批量/并发请求规格报价
    Q->>Q: L1 → Redis → single-flight
    Q->>B: 同规格最多一次 HTTP（冷缓存）
    Q-->>R: hourlyCredits
    R-->>U: 完整 CloudHost 列表
```

设计要点：

1. **列出云容器**：主查询仍为单次未软删云容器查询；活动会话数由 `Session.aggregate` 一次完成：`$match` 按目标 `controllerId` 集合、`status != ended` 与显式作用域条件过滤，`$group` 以 `controllerId` 为 `_id` 计数；将结果映射回主机列表，未命中计 `0`。避免逐台 `countDocuments`。
2. **字段批量加载**：GraphQL 解析列表字段时，请求级 DataLoader 收集同一 tick 的键并合并为单次批量查询：
   - `CloudContainer`：按 `_id` 批量取 `agentGearVersion`；按 `hostId` 批量取 `status=initializing` 的容器并选每主机最新一条的 `currentWorkloadName`。
   - `CloudStorage`：按 `_id` 批量取摘要字段并映射为现有 `CloudStorageSummary` 形状，同时保留 `currentArchive` 供 `storageRestoring` 判定，不向 GraphQL 暴露额外字段。
   - `WorkingDirectory`：按目录 id 批量读取并保留旧集合兼容合并与默认路径回退；每个主机仍需按现有规则校验目录归属（有上下文按控制器、无上下文按用户），不因批量化放宽归属判断。
   - `CloudHost`：供 `Controller.cloudHost` 按 `controllerId` 批量查询未软删云容器；活动会话数复用批量聚合。
3. **`workloadInstalling` 短路**：先判断 `parent.status !== 'STARTING'` 直接返回 `null`，避免对运行中/终态云容器查容器集合；仅 `STARTING` 时使用批量加载器取最新初始化容器名称。依据：`currentWorkloadName` 仅在启动初始化阶段由容器 `initializing` 状态写入，容器进入 `online` / 终态即清空；运行期工作负载安装走操作单进度，不依赖该字段。
4. **字段降级**：每个加载器独立捕获批量查询异常，记录 `warn`（加载器名、批量大小、错误对象），并按字段返回 `null` / `false` / 默认路径 / `0`；单个辅助资源缺失或批量失败不阻断云容器列表主体。
5. **请求级隔离**：加载器实例与缓存均挂在 GraphQL 请求上下文，不在模块级复用；WebSocket / 内部链路不共享该缓存。

#### 5.1.2 规格报价解析

```mermaid
flowchart TD
    A[请求规格报价：cpu/memory/ephemeral] --> B{L1 进程内缓存命中且未过期}
    B -->|是| C[返回价格结果]
    B -->|否| D{在途 single-flight 是否已有同键请求}
    D -->|是| E[等待同一在途请求结果]
    D -->|否| F{Redis 命中且未过期}
    F -->|是| G[回填 L1 并返回]
    F -->|否| H[发起一次计费 HTTP 请求]
    H -->|成功| I[写入 L1 与 Redis，TTL 60s]
    I --> C
    H -->|失败| J[不写入缓存，按调用方规则降级或报错]
    E --> C
    E --> J
```

设计要点：

- `CloudHost.spec`、`cloudHostSpecs` 与 `cloudHostSpecBillingQuote` 统一经 `CloudHostSpecService` 的规格报价入口取价；以资源三元组作为键，避免同规格重复请求。
- 列表中出现多种规格时，HTTP 次数与**不同规格数**相关而非云容器台数；相同规格字典序归一后合并，避免数字/字符串类型差异导致键分裂。
- Redis 不可用、反序列化失败或超时只记 `warn` 并回退到 L1/直接请求，不抛错到页面。
- 价格结果不缓存 `availableBalance`；独立报价入口仍按现有逻辑组合报价与余额并在账户查询失败时返回 `availableBalance: null`。
- 规格列表原有“单规格报价失败回退本地价目”的逐项降级行为保持不变；新的缓存层不吞掉上游错误类型，由调用方按既有策略处理。

#### 5.1.3 模型清单扇出

```mermaid
sequenceDiagram
    participant T as 模型配置变更入口
    participant P as cloud-host-model-push
    participant DB as MongoDB
    participant WS as Workspace 服务
    participant M as Model/Provider 服务
    participant C as cloud-controller

    T->>P: 按租户 / 全量扇出
    P->>DB: 一次查询 RUNNING 且未软删云容器
    P->>P: 单轮内按 resourceWorkspaceId 建立 Memo
    P->>DB: 若开启 providers 同步：单次 $in 查询相关控制器的活跃会话
    loop 目标主机（并发 ≤5）
        P->>P: 取该主机目标工作区 Memo 结果
        alt 首次遇到该工作区
            P->>WS: systemWorkspaceContext(workspaceId)
            P->>M: 在工作区上下文内 findAll models/providers + buildModelProvision（一次）
            P->>P: 记录该工作区结果/错误
        end
        P->>P: 结合批量会话结果判定精简模式
        P->>C: 推送 harness-models（逐台）
    end
```

设计要点：

1. **目标查询不变**：仍一次查询 `status: RUNNING, deletedAt: null`（按租户或全量）并显式清空 ALS 工作区上下文；缺失 `resourceWorkspaceId` 或 `containerId` 的主机继续跳过并告警。
2. **按工作区复用计算**：单轮扇出创建 `Map<workspaceId, Promise<ModelProvision | null>>`。首次访问某工作区时解析工作区上下文并在其 ALS 上下文内执行模型/供应商查询与 `buildModelProvision`，缓存 Promise；同工作区并发到达的主机等待同一 Promise。工作区上下文解析失败或构建失败的结果按工作区记录，等待该 Promise 的主机各自在 `pushToHost` 中捕获并跳过，不向事件循环泄漏未处理拒绝，且不影响其他工作区。
3. **轮次隔离与语义等价**：Memo 只在单次 `pushModelProvisionForTenant` / `pushModelProvisionForAllRunning` 调用内有效；同一工作区所有主机使用同一份清单，结果与逐台计算一致（`ModelProvision` 是工作区可见模型/供应商的纯函数）。
4. **活跃会话批量查询**：当 `config.providersSyncEnabled === true` 时，收集目标主机中有效的 `controllerId`，清空工作区上下文后执行一次 `Session.find({controllerId: {$in: [...]}, status: {$ne:'ended'}, externalSessionId: {$nin:[null,'']}})` 并只投影 `controllerId` 与 `modelAccessMode`，按 `controllerId` 分组。单台主机判定仍是「存在会话且全部 `modelAccessMode === 'protocol'` 才精简」，无会话/回退/灰度关闭仍为全量，逐字保持现有语义。若平台开关关闭则跳过该批查询。
5. **推送与失败隔离不变**：仍保留每主机独立 `try/catch`、单台失败告警继续、并发上限 5 与原顺序执行；推送 HTTP 次数仍为每台云容器一次（必须各自送达），本次优化的是重复计算与重复查询。

#### 5.1.4 索引迁移与云存储写操作

- 新迁移复用现有 `ensureIndex` 幂等语义，为 `cloudhosts` 与 `cloudstorages` 建立 §4.1 的新复合索引，固定索引名，不做数据回填；与模型声明逐条一致。
- 清理 `cloudhosts` 上重复的 `{controllerId: 1}` 声明，使模型与迁移只保留一个有效声明；迁移遇到同键默认名旧索引时由既有幂等替换逻辑处理，不产生第二个同键索引。
- 云存储归档、复原、fork 等 `findOneAndUpdate` 路径直接使用返回的更新后文档进入 `present` 映射；仅在需要保持「未命中即报错 / 并发状态变化」原语义的分支保留显式判断，不再无条件二次 `findById`。写操作的状态迁移条件（CAS 过滤条件）与回滚补丁保持原样。

### 5.2 风险与应对

| 风险 | 影响 | 应对 |
|------|------|------|
| `Session.aggregate` 绕过 Mongoose 租户/工作区插件 | 可能统计到其他工作区/租户会话，造成信息泄露或计数偏大 | `$match` 显式补齐与 Query 路径等价的作用域条件；用跨租户/跨工作区用例验证不可见 |
| 请求级 DataLoader 误做成全局单例 | 跨用户串用缓存数据 | 在请求上下文创建、闭包绑定 `userId`；禁止模块级实例；增加请求隔离验证 |
| 规格报价缓存陈旧 | 管理员调价后展示短时间滞后 | TTL 上限 60s、不缓存失败、余额实时获取；实际计费不由缓存决定 |
| 缓存键/值意外包含租户或用户信息 | 数据串用或隐私风险 | 键仅资源三元组、值仅平台价格；评审检查与单测约束 |
| Redis 不可用或反序列化异常 | 报价路径报错或延迟 | Redis 读写失败仅 `warn` 并降级到 L1/直连；不把缓存错误透传为业务错误 |
| 模型工作区共享 Promise 拒绝未处理 | 进程未处理拒绝或单工作区故障扩大 | 每个等待主机独立捕获；共享 Promise 结论按工作区隔离，单轮结束释放 |
| 共享计算误跨轮次复用 | 配置变更后下发旧模型清单 | Memo 严格限定在单次扇出入口调用内创建与销毁 |
| `workloadInstalling` 短路误伤有效状态 | 启动中安装名不展示 | 仅对非 `STARTING` 短路；`STARTING` 正常批量读初始化容器；依据 `currentWorkloadName` 仅在初始化阶段写入并在 online 清零 |
| 移除 `findById` 后丢失更新后文档 | 写操作返回旧值或误报成功 | 使用 `returnDocument: 'after'` 的返回文档；返回空时保持既有错误/回退语义；测试断言所有副作用 |
| 索引声明与迁移不一致或默认名冲突 | 生产缺失索引或迁移失败 | 模型与迁移同 PR 维护同一清单；固定名 + `ensureIndex` 幂等替换与重复执行验证 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 列表关联字段批量加载 | 手工 Promise Map 缓存 | 请求级 DataLoader | DataLoader | 与既有工作流加载器一致；标准批处理/去重/请求缓存；请求边界清晰 |
| 活动会话数统计 | 保留逐台 `countDocuments` | 单次 `Session.aggregate` `$group` | 单次聚合 | 将 N 次查询收敛为 1 次；保持同一过滤口径 |
| 规格报价复用 | 仅请求内缓存 | 进程内 L1 + Redis L2 + single-flight | L1+L2+single-flight | 同请求并发合并 + 跨请求/跨实例短期复用；不增加对外接口 |
| 报价缓存 TTL | 长期缓存 | 60s 短期 | 60s | 满足列表性能同时限制展示陈旧；不改变计费事实 |
| 模型清单去重范围 | 进程级长期缓存 | 单轮扇出内按工作区 Memo | 单轮按工作区 Memo | 同轮多主机只算一次，且不跨轮次缓存旧配置 |
| 活跃会话判定 | 逐台 `Session.find` | 单次 `$in` 批量查询 | 批量查询 | 去掉 N 次查询；按 controllerId 分组后逐台判定语义不变 |
| `workloadInstalling` 查询 | 每台都查 CloudContainer | 非 `STARTING` 短路 + 批量加载 | 短路 + 批量 | 非启动中不可能有初始化工作负载名，消除无意义查询 |
| 索引落地 | 依赖 `autoIndex` | 幂等迁移显式建立 | 幂等迁移 | 生产关闭 `autoIndex` 时保证索引存在；可重复执行且兼容默认名冲突 |
| 云存储写后返回 | 写后 `findById` 回读 | 使用 `returnDocument: 'after'` 结果 | 直接使用写后结果 | 消除多余查询；状态冲突/未命中语义不变 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `dataloader` | 复用现有依赖与既有工作流加载器的请求级模式 |
| 依赖 | Redis（ioredis） | 复用现有客户端；不可用时降级，不阻断主流程 |
| 依赖 | MongoDB（含聚合与索引） | 使用现有集合；新增索引由幂等迁移落地 |
| 依赖 | admin-api 计费服务 `/internal/billing/spec-quote` | 契约不变；调用侧缓存与并发合并 |
| 依赖 | cloud-controller 模型下发端点 | 契约与推送协议不变 |
| 约束 | 不改 GraphQL schema | 前端查询、生成类型与既有 API 测试无需适配字段变化 |
| 约束 | 多租户/工作区可见性不退化 | 批量加载绑定请求身份；聚合显式补齐作用域条件；缓存不承载授权数据 |
| 约束 | 不改变状态机与计费口径 | 云容器/云存储状态迁移、计费分桶与账本逻辑零改动 |
| 约束 | 索引模型与迁移双处一致 | `models` 声明与迁移清单同步维护；生产 `autoIndex=false` 也成立 |
| 约束 | 模型下发轮次内缓存 | 禁止跨轮次复用 `ModelProvision`，防止配置陈旧 |
| 约束 | 观测规范 | 日志使用 pino 原生签名与 `err` 字段；`src` 与 migrations 禁止 `console`；不记录凭据/请求头/模型清单内容 |

## 7. 项目结构

本次不新增业务目录；模块落位如下（具体文件与改动清单由下游「实现方案」节点给出）：

```text
contracts/                              # 无字段变更（cloud-host 契约保持现状）
servers/agent-api/src/graphql/loaders/  # 云容器请求级批量加载器
servers/agent-api/src/graphql/resolvers/# cloud-host 字段解析改用批量加载与短路
servers/agent-api/src/services/         # 列表聚合、规格报价缓存、模型下发轮次 Memo、云存储写后返回
servers/agent-api/src/models/           # cloudhosts / cloudstorages 索引声明清理与新增
servers/agent-api/src/migrations/       # 幂等索引迁移（沿用 ensureIndex 与启动迁移注册约定）
docs/knowledges/domain/40-云资源与Harness/  # 索引与读模型/下发口径同步
docs/knowledges/domain/70-模型网关/         # 运行期下发链路复用计算口径同步
docs/knowledges/domain/80-计费与计量/       # 规格报价展示缓存口径同步
```

## 8. 测试策略

本节点只定义验证维度，测试矩阵、用例清单与执行编排由下游「实现方案」节点展开：

- **契约兼容层**：GraphQL schema 与 `contracts/cloud-host.graphql` 无变更；现有前端云容器查询的字段、可空性与错误语义回归通过。
- **列表批量加载层**：N 台云容器下数据库查询次数为常数级；活动会话数聚合与逐台统计结果一致（含无会话、多控制器、不同状态）；各字段加载器单次批量、去重、缺失/失败降级；`workloadInstalling` 非 `STARTING` 零查询、`STARTING` 正确取最新初始化容器。
- **规格报价缓存层**：同规格并发/多台云容器只触发一次上游请求；L1/Redis 命中与过期；失败不缓存；Redis 异常降级不抛业务错；余额不缓存；`cloudHostSpecs` 与 `CloudHost.spec` 降级语义保持一致。
- **模型下发层**：同一工作区多台主机 `ModelProvision` 计算一次且每台仍推送；不同工作区分别计算；单台推送失败隔离；缺失工作区跳过；`Session.find` 合并为单次 `$in` 且精简/全量判定结果与逐台等价；连续两轮变更不复用旧结果。
- **数据层**：新索引经迁移幂等建立、重复执行无副作用且与模型声明一致；重复 `{controllerId:1}` 声明已清理；云存储写操作返回最新状态且不再产生多余回读，失败回滚与状态冲突语义不变。
- **隔离与安全层**：请求级加载器不跨请求共享；聚合查询与批量查询在跨租户/跨工作区场景下不泄露不可见数据；缓存键值不含用户/租户信息。

## 9. 非功能需求

### 9.1 性能

| 指标 | 目标 |
|------|------|
| `myCloudHosts` 数据库查询次数 | 与云容器数量 N 解耦，常数级（主查询 1 次 + 会话聚合 1 次 + 按已选择字段的批量查询） |
| `myCloudHosts` 计费 HTTP 次数 | 冷缓存下 ≤ 不同规格数 S（同规格云容器只请求 1 次）；热缓存窗口内为 0；与 N 解耦 |
| 规格报价缓存窗口 | 最长 60s；同进程并发按资源三元组 single-flight |
| 模型清单计算 | 单轮扇出中每个 `resourceWorkspaceId` 只计算 1 次；目标云容器与活跃会话各 1 次批量查询 |
| 模型推送并发 | 维持现有并发上限 5 与逐台送达，不因优化降低吞吐或放大并发 |
| 索引支撑查询 | 工作区未删除云容器倒序列表、状态扫描未删除云容器、云存储状态+更新时间对账扫描命中新增复合索引 |
| 云存储写操作 | 归档/复原/fork 成功路径不再追加写后读取查询 |

### 9.2 安全

- 认证、租户隔离与工作区可见性边界不变；请求级加载器绑定请求身份，禁止跨请求共享。
- 聚合查询显式应用与 Query 路径一致的租户/工作区/归属条件，防止绕过插件造成越权统计或泄露。
- 规格报价缓存仅保存平台公开价格数据，键值均不含用户、租户、工作区、会话或凭据信息；命中缓存不改变授权路径。
- 模型工作区 Memo 仅存在于单轮内部调用，不持久化模型清单或供应商凭据；日志不打印模型清单、请求头、凭据与请求体。
- 新增日志遵循 `contracts/observability.md` 与 `common-rules.md`：pino 原生签名、错误对象进 `err`、禁止 `console`（含 migrations），不记录敏感字段。

### 9.3 可观测性

- 批量加载器失败降级记录 `warn`，字段包含 `component`、加载器名、批量大小与 `err`；不逐条实体打日志。
- 规格报价缓存命中/未命中与上游调用不逐条打 info；仅在 Redis 读写异常、报价降级时记录 `warn`，必要时以 `debug` 记录聚合统计（缓存命中与上游请求计数）。
- 模型下发保持逐台失败 `warn` 与缺失工作区/容器告警；新增按工作区计算失败/复用的汇总信息可用 `debug` 记录工作区维度数量，不记录模型载荷内容。
- 索引迁移日志遵循 migrations 结构化口径（`logger.child({ component: 'migration/<编号>-<名称>' })`，错误进 `err` 字段，无 `console`）。
- 不新增高频 OpenTelemetry span；如需追踪批量/缓存批次，仅在批次入口记录属性（批量条数、是否降级、缓存命中），不逐项开 span。

## 10. 验收标准

- [ ] `myCloudHosts` 查询 N 台云容器时，数据库查询次数为常数级，与 N 无关；活动会话数、工作目录、存储、规格、版本与安装状态展示与现状一致。
- [ ] `CloudHost` / `Controller.cloudHost` 字段通过请求级批量加载器读取 `CloudContainer`、`CloudStorage`、`WorkingDirectory` 与 `CloudHost`，加载器按请求隔离且单类失败可降级。
- [ ] `CloudHost.workloadInstalling` 在非 `STARTING` 云容器上直接返回 `null` 且不查询容器集合。
- [ ] 规格报价按 `(cpu, memoryGi, ephemeralStorageGi)` 缓存 + single-flight：同规格多台云容器只触发一次计费 HTTP，缓存窗口内跨请求复用，失败不缓存，余额仍实时查询。
- [ ] `cloud-host-model-push` 单轮扇出内同一 `resourceWorkspaceId` 的 `ModelProvision` 只计算一次，每台运行中云容器仍各自收到推送；活跃会话查询合并为单次 `$in` 批量查询，精简模式判定语义不变。
- [ ] `cloudhosts` 新复合索引（`{resourceWorkspaceId, deletedAt, createdAt}`、`{status, deletedAt}`）与 `cloudstorages` 新复合索引（`{status, updatedAt}`）通过幂等迁移建立；`cloudhosts` 重复的 `{controllerId: 1}` 声明已清理。
- [ ] 云存储归档/复原/fork 等 `findOneAndUpdate` 后的多余 `findById` 已移除，返回结果与状态语义不变。
- [ ] 未变更 GraphQL schema，鉴权与多租户/工作区边界不退化，缓存与加载器不跨请求/跨用户泄露数据。
- [ ] 领域模型文档已同步（`40-云资源与Harness`、`70-模型网关`、`80-计费与计量`）。
- [ ] 现有与新增单元测试全部通过；测试矩阵、任务拆解与上线单由后续「实现方案」节点补齐。

## 11. 相关文档

- [关联 PRD：云容器列表查询性能与模型下发性能优化](../../product/draft/20261220-cloud-host-list-query-performance.md)
- [关联 Issue：Deliay/z-agent-gear#846](https://github.com/Deliay/z-agent-gear/issues/846)
- [云容器 GraphQL 契约](../../../contracts/cloud-host.graphql)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [模型网关上下文概览](../../knowledges/domain/70-模型网关/00-上下文概览.md)
- [计费与计量上下文概览](../../knowledges/domain/80-计费与计量/00-上下文概览.md)
- [工程文档规范](../AGENTS.md)
- [通用开发规范](../common-rules.md)
- [后端开发规范](../backend-rules.md)
- [前端开发规范](../frontend-rules.md)
- [UI/UX 设计规范](../ui-ux-standards.md)
