---
description: 消除云容器巡检全表扫描与慢轮次叠加、持久化容器归档回调送达状态、合并列表状态核对并支持任务已回收时删除幂等的技术设计
type: Permanent
tags: [云容器, cloud-controller, 索引, 巡检, 归档回调, 幂等]
---

# 云容器巡检索引化、归档回调送达持久化与清理幂等 - 技术提案

**功能名称**：云容器巡检与归档回调稳定性优化
**关联 PRD**：[20261222-cloud-controller-scan-and-callback-stability.md](../../product/draft/20261222-cloud-controller-scan-and-callback-stability.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#844](https://github.com/Deliay/z-agent-gear/issues/844)（关联汇总 Issue：#843）
**feat-branch**：`feature/20261222-cloud-controller-scan-and-callback-stability`
**目标分支**：`main`
**领域模型影响**：`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（CloudContainer 新增 `storageArchiveCallbackDeliveredAt` 字段与复合/部分索引）、`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（巡检索引化与防重入、终态残留定点回收、归档候选拆分与回调送达 CAS 持久化、已回收任务清理幂等口径）；不新增限界上下文、聚合、状态机或权限，领域模型库索引与上下文地图无需变更。

## 1. 概述

### 1.1 背景

`cloud-controller` 负责云容器运行时实例的状态巡检、容器级云存储归档与清理收尾。当前实现存在四处会随数据规模、慢轮次与进程重启放大的稳定性问题：

1. **周期巡检与恢复链路依赖无条件全表读取**：`ContainerRepository` 仅提供无条件 `findAll()`。`StatusSyncService` 每 15 秒巡检中的对账、终态残留回收、超时扫描、心跳扫描各自全量读取 `cloudcontainers`；`WorkloadDispatcher` 的初始化看门狗与 `StorageService` 各职责模块（归档巡检、活跃容器判断、进行中归档判断）同样全量读取。历史容器记录持续累积后，巡检工作量与数据库/网络开销线性增长。
2. **周期巡检缺少防重入保护**：`StatusSyncService` 的定时器直接触发巡检，没有进程内在途标记。某一轮因存储归档、Pod 日志读取或上游响应变慢而超过 15 秒时，下一轮仍会启动，多轮巡检并发叠加，并可能重复触发归档恢复、终态回收与状态迁移尝试。
3. **容器级归档回调去重仅在进程内存中**：容器归档完成（成功或失败）后是否已通知 `agent-api`，仅记录在进程内无界 `Set` 中。进程重启后集合清空，归档巡检会重新筛选出全部历史终态归档容器，逐条读取存储/PVC 状态并重发归档回调，形成重启回调风暴。
4. **列表读取存在逐容器 K8s N+1，任务删除缺少 404 幂等**：`ContainerService.list()` 对每个非终态容器逐个调用 `getJob()` 核对运行态；`RealK8sClient.deleteJob()` 未像 `deletePersistentVolumeClaim()` 一样将 404 视为幂等成功，Job 已被 TTL/回收机制清理时会触发多轮重试并返回失败，导致销毁收尾误判失败并可能跳过后续云存储自动归档。

本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

### 1.2 目标

- **周期巡检不再全表扫描并获得防重入保护**：`StatusSyncService` 单轮巡检、看门狗与存储归档巡检只按实际需要的状态/字段范围读取记录；终态残留回收与对账孤儿识别均按本轮集群活跃 Job 引用定点查询，不再遍历历史终态记录；`cloudcontainers` 具备支撑状态检索、主机历史与归档补发的复合/部分索引；慢轮次期间后续周期跳过，不并发叠加。
- **容器级归档回调送达状态可跨重启持久化且可并发隔离**：在 `cloudcontainers` 追加 `storageArchiveCallbackDeliveredAt`，替换进程内 `callbackDelivered` 集合；已送达的历史归档结果在重启后不再重复核对与通知，新归档尝试仍可正常通知；送达标记以 `archiveId` + 终态 + 未送达条件 CAS 写入，旧归档的迟到回调不会污染新归档尝试。
- **列表状态核对合并为单次调用**：`ContainerService.list()` 通过一次 `listJobs()` 构建内存索引匹配所有记录，保留既有状态回写语义与「创建中不误判」边界，消除逐容器 `getJob()`。
- **已回收任务删除幂等成功**：`RealK8sClient.deleteJob()` 将 404 视为成功，不触发 `K8sJobManager` 重试与错误告警，不因任务已被回收而跳过云存储自动归档。
- **对外零回归**：不修改 GraphQL/OpenAPI/WebSocket/内部 REST 契约、状态机、权限、计费口径与错误文案；存量数据零迁移。

### 1.3 范围

**在范围内**

- `ContainerRepository` 查询能力扩展：按状态集合、存储绑定的活跃容器/进行中归档、待启动归档候选、进行中归档、未送达归档回调记录、当前活跃 Job 引用等进行定点过滤查询；Mongo 实现与内存实现保持语义一致。
- `cloudcontainers` 数据模型与索引补充：追加 `storageArchiveCallbackDeliveredAt` 字段；新增支撑状态巡检、主机历史与归档巡检的复合/部分索引（排除无存储、未连接等无关历史行），以幂等迁移建立索引（仅建索引、不回填数据）。
- `StatusSyncService` 巡检防重入与各扫描步骤改为按状态查询；对账孤儿识别与终态残留 Job 回收均改为按本轮 `listJobs()` 结果中的活跃 Job 引用定点查询，不再全量读取历史 `exited`/`failed` 记录；`WorkloadDispatcher` 看门狗仅查询 `initializing`。
- `StorageService` 归档巡检、进行中归档判断、活跃容器判断与终态回调补发改用过滤查询；待启动归档候选与进行中归档拆分为独立查询与独立批次配额，待启动候选过滤条件与 `maybeStartArchive()` 入口条件严格对齐（`connectedAt`、`storagePvcName` 非空且未跳过归档）；容器级归档回调送达状态改为持久化标记并以 CAS 写入；新归档尝试重置该标记；移除进程内 `callbackDelivered` 集合。
- `ContainerService.list()` 改为单次 `listJobs()` 内存索引匹配。
- `RealK8sClient.deleteJob()` 404 幂等成功，与 PVC 删除口径对齐。
- 领域模型文档同步（`docs/knowledges/domain/40-云资源与Harness`）。

**不在范围内**

- 任何 GraphQL schema、OpenAPI、WebSocket 协议、`/internal/*` 请求/响应形态或错误码变更；不新增对外接口、管理后台操作与页面文案。
- 云容器与云存储状态机、生命周期语义、归属/权限/多租户隔离规则、计费金额与退款规则变更。
- 云存储级操作单（`cloudstorageoperations`）的 `callbackDeliveredAt`、已送达查询与重试机制改造；本次仅处理容器级归档回调（`cloudcontainers`）。
- 将容器归档回调迁移到 `cloudcallbackoutbox`、新增分布式锁或其他 Outbox 机制；多副本并发重投由「至少一次 + 接收方按 archiveId 幂等」兜底。
- `ContainerService.restoreHarnessSecrets()` 启动期恢复的容器关联读取（非周期巡检路径，启动时一次性执行）暂不变更；本次不调整其 `findAll()` 读取方式。
- 引入新基础设施或第三方依赖；前端页面、交互与用户可见行为变更。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph CC["cloud-controller"]
        TIMER[StatusSyncService 定时器<br/>15s 周期]
        TICK[runInspectionTick<br/>单飞防重入]
        SS[StatusSyncService 扫描步骤<br/>对账/超时/心跳/终态残留]
        WD[WorkloadDispatcher 看门狗]
        ST[StorageService<br/>PVC / 归档 / 存储操作单 / 巡检]
        SI[StorageInspector<br/>归档巡检与回调补发]
        CA[ContainerArchiveManager<br/>归档执行与送达标记]
        CS[ContainerService<br/>生命周期 / list]
        REPO[ContainerRepository<br/>过滤查询 / 写入]
        JM[K8sJobManager]
        KC[K8sClient]
        TIMER --> TICK
        TICK --> SS
        TICK --> WD
        TICK --> ST
        ST --> SI
        ST --> CA
        SS --> REPO
        WD --> REPO
        SI --> REPO
        CA --> REPO
        CS --> REPO
        CS --> JM
        JM --> KC
    end

    subgraph DB["MongoDB"]
        CON[(cloudcontainers<br/>字段 storageArchiveCallbackDeliveredAt<br/>状态/主机/归档复合与部分索引)]
        OPS[(cloudstorageoperations<br/>callbackDeliveredAt 既有不变)]
    end

    subgraph K8S["Kubernetes API"]
        JOB[BatchV1 Jobs<br/>listJobs / deleteJob/404 幂等]
    end

    subgraph API["agent-api"]
        CB[归档回调接收端<br/>按 archiveId 幂等]
    end

    REPO --> CON
    SI --> OPS
    KC --> JOB
    CA -->|归档结果回调| CB
    SI -->|未送达补发| CB
```

核心原则：

- **读取按状态与活跃引用收敛**：周期巡检、对账回收与存储归档巡检的读取均带明确状态/字段过滤条件或限定在本轮活跃 Job 引用集合内，并使用复合/部分索引；无条件 `findAll()` 不进入周期巡检路径（仅保留给列表与启动期一次性恢复等既有入口）。
- **送达状态以持久化事实为准**：容器级归档回调是否送达以 `cloudcontainers.storageArchiveCallbackDeliveredAt` 为事实源，进程内集合不再承担去重；通知本身保持 at-least-once，接收方按 `archiveId` 幂等；送达标记写入必须带 `archiveId` 与终态/未送达前置条件，避免旧回调污染新归档尝试。
- **读写语义不变**：所有状态迁移、重试次数、告警口径与返回字段保持现状；仅调整数据访问范围与 404 幂等分类，不新增旁路状态机。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 运行时 | Node.js 24+、TypeScript（strict） | 沿用 |
| 框架 | Express 5、Socket.IO | 沿用，无对外协议变更 |
| 数据访问 | Mongoose（MongoDB ODM） | 新增查询方法、追加字段与复合/部分索引；内存仓储保持同语义 |
| 数据库 | MongoDB | `cloudcontainers` 追加字段（零数据迁移）与复合/部分索引（幂等建索引迁移） |
| 集群交互 | Kubernetes BatchV1 API（既有客户端封装） | `deleteJob` 增加 404 幂等分类；列表路径使用单次 `listJobs` |
| 内部通信 | HTTP（既有 `AgentApiClient` / `agent-api` 归档回调） | 协议与幂等口径不变 |
| 缓存/协调 | 无新增 | 不引入 Redis 或新缓存；移除进程内无界去重集合 |
| 可观测性 | pino 结构化日志 + OpenTelemetry | 沿用现有巡检 span 与日志规范，新增少量低频事件日志 |

### 2.3 模块划分

```mermaid
graph LR
    subgraph Status["状态巡检域"]
        ST[StatusSyncService]
        FW[单飞防重入控制]
        SCAN[状态扫描步骤<br/>timeout / heartbeat / sweep / reconcile]
        ST --> FW
        ST --> SCAN
    end

    subgraph Workload["工作负载域"]
        DISP[WorkloadDispatcher]
        WDOG[initializing 看门狗]
        DISP --> WDOG
    end

    subgraph Storage["云存储域"]
        FACADE[StorageService 门面]
        INSP[StorageInspector<br/>pending / undelivered 查询]
        ARCH[ContainerArchiveManager<br/>归档执行 / 送达标记重置与写入]
        PVC[PvcManager / StorageRuntime<br/>按 storageId 活跃与进行中归档查询]
        OP[StorageOperationManager]
        FACADE --> INSP
        FACADE --> ARCH
        FACADE --> PVC
        FACADE --> OP
    end

    subgraph Data["数据访问与集群客户端"]
        REPO[ContainerRepository<br/>Mongo / InMemory 同语义]
        JOBM[K8sJobManager]
        K8S[K8sClient<br/>deleteJob 404 幂等]
        JOBM --> K8S
    end

    SCAN --> REPO
    WDOG --> REPO
    INSP --> REPO
    ARCH --> REPO
    PVC --> REPO
    OP --> REPO
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| ContainerRepository 查询契约 | 提供按状态、按存储、按归档状态/送达标记过滤的查询与 CAS 标记写入，以及按 Job 引用定点查询 | 查询条件与复合/部分索引对齐；Mongo 与内存实现行为一致；列表与启动期恢复仍可用全量读取 |
| StatusSyncService | 周期巡检编排、各状态扫描与对账 | 进程内单飞防重入（`try/finally` 释放）；各步骤改用状态过滤查询；终态残留回收拆为 `destroying` 查询 + 按本轮活跃 Job 引用的定点查询；`checked` 仅统计实际检查范围 |
| WorkloadDispatcher 看门狗 | 推进卡死的初始化容器 | 仅查询 `initializing` 状态记录，不再全量遍历 |
| StorageInspector | 归档巡检与未送达回调补发 | 拆分为进行中归档、待启动归档候选、未送达回调三类独立查询与独立批次上限；候选条件与 `maybeStartArchive()` 入口严格对齐；按部分索引扫描 |
| ContainerArchiveManager | 容器归档执行、超时/失败收口与回调通知 | 回调送达后以 `archiveId` + 终态 + 未送达条件 CAS 写入持久化标记；新归档尝试进入 `pending` 时重置标记；移除内存去重集合 |
| PvcManager / StorageOperationManager / StorageRuntime | 存储挂载占用、删除/清理冲突与活跃容器判断 | 按 `storageId` 过滤查询活跃容器与进行中归档，替代全量扫描 |
| ContainerService.list | 云容器列表读取与状态回写 | 单次 `listJobs()` 建立 `containerId` 主索引与 `name` 回退索引；仅对非终态记录匹配；保留创建中宽限语义 |
| K8sClient / K8sJobManager | Job 列表与删除 | `RealK8sClient.deleteJob` 将 404 视为成功，使 Job 管理器不再重试；其他错误保持原重试与传播语义 |

## 3. API 契约设计

### 3.1 对外契约

**无变更**：

| 契约面 | 变更 | 说明 |
|---|---|---|
| GraphQL schema（`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql` 等） | 无 | 不新增/修改类型、字段、查询、mutation 与错误文案 |
| 内部 REST（`/internal/containers` 及存储相关端点） | 无 | 请求/响应形态、状态码与幂等口径保持不变；归档回调接收端仍按 `archiveId` 幂等 |
| WebSocket 事件（`contracts/cloud-controller-websocket.md`） | 无 | 不新增或修改事件与载荷 |
| 错误码与告警口径 | 无新增 | `deleteJob` 的 404 从失败分类为幂等成功，不产生错误告警；其他错误码与文案不变 |

### 3.2 内部接口契约

#### 3.2.1 ContainerRepository 过滤查询

| 方法 | 过滤条件 | 用途与语义 |
|---|---|---|
| `findByStatuses(statuses)` | `status ∈ statuses` | 替代周期扫描的全量读取；按状态集合返回记录，调用方继续执行原有判定（超时、心跳、卡死销毁回收、对账活跃容器、初始化看门狗）。**不用于** `exited`/`failed` 终态残留回收，避免扫描全部历史终态记录 |
| `findExistingJobReferences(containerIds, names)` | `_id ∈ containerIds` 或 `name ∈ names`（任一集合为空时短路，不发起数据库查询） | 服务两类周期任务：① `reconcile` 孤儿识别——按本轮活跃 Job 引用判断记录是否存在，避免把终态记录漏出已知集合而误判孤儿；② `sweepTerminalJobs` 终态残留回收——本轮 `listJobs()` 返回的活跃 Job 引用命中的记录中再筛 `status ∈ {exited, failed}` 执行残留回收；`listJobs()` 为空时直接短路，不查询数据库、不扫描历史终态 |
| `findActiveByStorageId(storageId)` | `storageId = 指定值` 且 `status ∉ {exited, failed}` | 存储占用/删除/清理前的活跃容器检查，语义与既有「活跃状态」判断一致 |
| `findInflightArchiveByStorageId(storageId)` | `storageId = 指定值` 且 `storageArchiveStatus ∈ {pending, running}` | 判断该存储是否存在进行中的容器级归档，替代全量查找后过滤 |
| `findInflightArchives()` | `storageId` 非空、`storageArchiveStatus ∈ {pending, running}` | 归档巡检的进行中分支（超时收口、重启续跑）；独立批次上限，不与待启动归档候选互相挤占 |
| `findArchiveStartCandidates()` | `status ∈ {exited, failed}`、`storageId` 非空、`storagePvcName` 非空字符串、`connectedAt` 非空日期、`storageArchiveStatus = null`、`storageArchiveSkipped ≠ true` | 归档巡检的待启动分支；过滤条件与 `maybeStartArchive()` 入口条件严格对齐，确保命中的每条记录均可推进归档状态或被显式跳过，不会因永久跳过记录占满批次导致饥饿；独立批次上限 |
| `findUndeliveredArchiveCallbacks()` | `storageId` 与 `storageArchiveId` 非空、`status ∈ {exited, failed}`、`storageArchiveStatus ∈ {succeeded, failed}`、`storageArchiveCallbackDeliveredAt = null` | 仅返回需要补发通知的终态归档结果；独立批次上限 |
| `markArchiveCallbackDelivered(containerId, archiveId, at)` | **条件更新（CAS）**：仅当 `storageArchiveStatus ∈ {succeeded, failed}`、`storageArchiveCallbackDeliveredAt = null`，且当 `archiveId` 非空时 `storageArchiveId = archiveId`，才将 `storageArchiveCallbackDeliveredAt` 写为 `at`；返回是否更新成功 | 归档终态回调返回成功后记录送达事实；旧归档尝试的迟到回调因 `archiveId` 不匹配写入失败，不会污染已进入新归档尝试的记录；已写入或状态已变化时幂等返回未更新，不覆盖 |

附加约束：

- 新增查询方法必须同时提供 Mongo 实现与内存实现，且过滤语义、状态边界、CAS 前置条件与空值容忍保持一致，保证既有单元测试与新增行为基于同一契约验证。
- `findAll()` 不作为周期巡检、看门狗或存储内部判断的读取手段；其保留仅服务需要完整列表的接口与启动期一次性恢复等既有调用方。
- 查询方法不接收用户传入的任意过滤表达式，仅暴露固定语义方法，避免调用方绕过索引或引入不可控查询。
- `findInflightArchives`、`findArchiveStartCandidates`、`findUndeliveredArchiveCallbacks` 各自独立批次上限，互不共享配额；`findArchiveStartCandidates` 的过滤条件变更必须与 `maybeStartArchive()` 入口条件同步维护。

#### 3.2.2 K8sClient.deleteJob 幂等语义

| 场景 | 契约行为 |
|---|---|
| 目标 Job 存在且删除成功 | 正常返回成功 |
| 目标 Job 不存在（API 返回 404） | **按幂等成功返回**，与 `deletePersistentVolumeClaim` 对齐；`K8sJobManager` 不重试、不切换传播策略、不产生错误告警 |
| 其他错误（网络、超时、权限、服务端错误） | 维持现状：由 `K8sJobManager` 按既有次数与传播策略重试，仍失败则向调用方抛出，由容器收尾路径按既有失败口径处理 |

#### 3.2.3 StatusSyncService 巡检防重入语义

- 同一进程内，同一时刻至多存在一轮周期巡检；上一轮尚未结束时到达的新周期直接跳过，不排队、不等待、不重复执行巡检步骤。
- 防重入状态在巡检正常结束与异常结束时都必须释放，后续周期可正常执行。
- 跳过的轮次不产生新一轮巡检 span，仅记录低频结构化日志（debug/warn 级别按现有口径），说明发生跳过。
- `checked` 仍为本轮**实际检查的容器数**（跨步骤按记录 id 去重）：其中 `sweepTerminalJobs` 只统计 `destroying` 记录与本轮命中集群残留活跃 Job 的 `exited`/`failed` 记录，已彻底收尾且无残留 Job 的历史终态容器不再计入；`changed` 仍为状态变更数。其余步骤统计口径不变。

#### 3.2.4 鉴权与多租户边界

- `cloud-controller` 内部查询与巡检均为服务内部行为，不新增对外入口，不改变现有内部鉴权方式。
- 新增查询条件均按服务内部标识过滤，不扩大数据可见范围；不改变云容器/云存储归属、租户/工作区隔离与权限校验。
- 归档回调仍沿用既有内部认证与载荷，不保存或输出凭据；日志继续遵守结构化字段与脱敏规范。

## 4. 数据模型

### 4.1 MongoDB

#### 集合：`cloudcontainers`（cloud-controller 写方）

在既有字段末尾**追加**容器级归档回调送达字段，默认 `null`，存量数据零迁移：

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `storageArchiveCallbackDeliveredAt` | Date \| null | 默认 `null` | 容器级归档终态回调（`succeeded`/`failed`）成功送达的时间；`null` 表示尚未送达。新归档尝试进入 `pending` 时重置为 `null`；回调送达（含目标明确不存在按现有口径停止重试的情形）后通过条件更新写入当前时间。历史行缺省按 `null` 处理 |

语义与不变量：

- 该字段仅描述容器级归档回调送达事实，与 `cloudstorageoperations.callbackDeliveredAt`（存储级操作单送达事实）相互独立、互不复用。
- 重置时机：任何一次新的归档尝试进入 `pending` 时（首次归档、失败后重试、手动重新归档）必须同时将 `storageArchiveCallbackDeliveredAt` 置为 `null`，避免上一轮已送达标记误拦截新归档结果。
- 写入时机与并发保护：先执行回调通知，通知返回成功后以条件更新写入送达时间——前置条件为 `storageArchiveStatus ∈ {succeeded, failed}`、`storageArchiveCallbackDeliveredAt = null`，且 `storageArchiveId` 等于本次回调对应的归档标识；任意条件不满足（旧归档迟到回调、已写入、已进入新 `pending` 尝试）则不写入、不覆盖。若通知成功与标记写入之间进程崩溃，重启后允许再次通知（at-least-once），由 `agent-api` 按 `archiveId` 幂等兜底，不以「先写标记」换取通知丢失风险。
- 历史存量行为：升级后历史已完成的归档行该字段为 `null`，首次巡检可能补发一次并写入送达时间；之后重复重启不再重复核对与通知。

#### 索引

| 索引名 | 键 | partialFilterExpression / 用途 |
|---|---|---|
| `cloud_container_host_created` | `{hostId: 1, createdAt: -1}` | 无；按云容器关联 ID 查看该主机下容器历史，避免历史记录增长后的全集合扫描 |
| `cloud_container_status_updated` | `{status: 1, updatedAt: 1}` | 无；支撑 `findByStatuses` 及状态扫描（超时、心跳、卡死销毁、对账活跃容器、初始化看门狗） |
| `cloud_container_archive_inflight` | `{storageArchiveStatus: 1, updatedAt: 1}` | `{storageId: {$type: 'string'}, storageArchiveStatus: {$in: ['pending', 'running']}}`；仅索引带存储的进行中归档记录，支撑 `findInflightArchives` 超时收口与重启续跑 |
| `cloud_container_archive_start` | `{status: 1, storageArchiveStatus: 1, connectedAt: 1}` | `{storageId: {$type: 'string'}, connectedAt: {$type: 'date'}, storagePvcName: {$type: 'string'}}`；仅索引带存储、已连接且存在 PVC 名称的终态容器，支撑 `findArchiveStartCandidates`，排除无存储历史终态行与未连接失败行 |
| `cloud_container_archive_callback` | `{status: 1, storageArchiveStatus: 1, storageArchiveCallbackDeliveredAt: 1}` | `{storageId: {$type: 'string'}, storageArchiveStatus: {$in: ['succeeded', 'failed']}}`；仅索引带存储的归档终态记录，支撑 `findUndeliveredArchiveCallbacks` 与送达标记条件更新 |

- 既有的 `name` 唯一索引及 `tenantId`、`workspaceId`、`hostId`、`storageId`、`status` 单列索引保留，不做删除或重建。单存储的 `findActiveByStorageId` / `findInflightArchiveByStorageId` 已由 `storageId` 单列索引限定在该存储范围内；若后续单存储高频复用导致单存储历史量过大，再评估补充 `{storageId, status}` 复合/部分索引。
- 索引通过模型声明与**幂等建索引迁移**共同保证：迁移仅执行索引创建（已有同名同定义索引时安全跳过/重复执行无副作用），不修改任何文档数据，不要求业务停机回填。
- `partialFilterExpression` 仅使用 MongoDB 支持的合法语法（`$type`、`$in` 与等值/范围条件），不使用 `$eq: null` / `$ne: null`；部分索引条件与对应查询过滤条件保持一致，确保无存储历史终态行与未连接失败行不进入归档巡检索引扫描范围。
- 涉及 `cloudcontainers` 的状态读取统一走复合/部分索引前缀；对新增查询方法的设计以「不出现无索引全集合扫描」为验收底线。

#### 缓存

- **不新增缓存**：本次不引入 Redis、不新增进程内长期缓存。
- 移除进程内无界集合 `callbackDelivered`，避免其随历史归档容器数量无限增长及重启后状态丢失。
- 仍保留进程内短期运行态协调集合（如正在执行的归档容器、正在执行的存储操作、清理互斥与归档按工作区互斥）；这些集合只表达「当前进程内任务是否在途」，不承担跨重启的送达事实。
- 巡检防重入标记为进程内布尔状态，随巡检结束释放，不持久化、不跨副本共享。

## 5. 技术决策与依赖约束

### 5.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 巡检读取方式 | 保留 `findAll()` 后内存过滤 | 新增固定语义的过滤查询方法 | **B** | 数据库侧按状态/字段收窄读取并命中索引，工作量不随历史总量线性增长；固定语义方法避免任意查询逃逸 |
| 全量读取是否彻底删除 | 直接删除所有 `findAll()` | 仅从周期/巡检路径移除，列表与启动期一次性恢复保留 | **B** | 列表等完整读取入口与启动期 `restoreHarnessSecrets()` 仍需全量结果且非周期路径；仅收窄周期性路径，影响面可控 |
| 对账孤儿 Job 识别 | 继续全量读取记录构造已知容器集合 | 按当前 Job 的 `containerId`/`name` 定点查询已存在记录 | **B** | 若仅把对账主循环改为活跃状态查询，终态记录会被漏出已知集合而误判孤儿；定点查询利用 `_id` 与 `name` 唯一索引，既避免全表扫描又保持孤儿判定准确 |
| 终态残留 Job 回收 | `findByStatuses(['destroying','exited','failed'])` 全量读取历史终态记录 | 卡死 `destroying` 单独按状态查询；`exited`/`failed` 复用本轮活跃 Job 引用定点查询 | **B** | 生产中绝大多数容器最终为 `exited`/`failed`，按终态集合读取会随历史总量线性增长；只有仍存在残留 Job 的终态容器才需回收，按 `listJobs()` 结果定点查即可，`listJobs()` 为空时直接短路 |
| 归档巡检候选与批次 | 单查询混合进行中/待启动并共享批次上限 | 进行中、待启动、未送达回调拆分为独立查询与独立批次上限；待启动条件对齐 `maybeStartArchive()` | **B** | 带存储但从未连接成功的失败记录永久跳过且不改变归档状态，混合查询与共享批次会占满配额导致归档巡检永久饥饿；拆分并对齐入口条件（`connectedAt`/`storagePvcName`/未跳过）消除死锁与互相挤占 |
| 归档巡检索引 | 普通复合索引 `{status, storageArchiveStatus, delivered}` | 多个带部分过滤条件的专用索引 | **B** | 无存储历史终态行（`storageId=null`）占绝大多数，普通索引仍会扫描其索引键并回表过滤；部分索引以 `$type` / `$in` 排除无存储、未连接、非归档终态行，确保扫描范围有界 |
| 送达标记并发写入 | 无条件按容器 ID 写时间 | `archiveId` + 终态 + 未送达条件 CAS 写入 | **B** | 旧归档回调与新归档尝试并发时，无条件写入会把旧回调的送达标记写到新尝试上，导致新归档结果永久漏通知；CAS 条件不满足即不覆盖 |
| 归档回调去重事实源 | 进程内 `Set` + 重启全量补发 | 持久化 `storageArchiveCallbackDeliveredAt` | **B** | 跨重启保留送达事实，消除重启风暴；与存储操作单 `callbackDeliveredAt` 口径一致，零数据迁移 |
| 归档回调送达机制 | 迁入 `cloudcallbackoutbox` | 沿用现有归档回调 + 持久化送达标记 | **B** | 容器级归档回调以「归档尝试终态」为单位、由归档巡检补发，语义与生命周期回调不同；避免引入第二套队列与状态 |
| 送达标记写入时机 | 通知前先写标记 | 通知成功后再写标记 | **B** | 先写会在通知失败时造成永久漏通知；后写只可能重复通知，接收方按 `archiveId` 幂等，符合 at-least-once |
| 新归档尝试与旧标记 | 复用旧记录 | 进入 `pending` 时重置为 `null` | **B** | 失败重试或手动重新归档必须重新通知新结果，否则会被旧成功记录误拦截 |
| `list()` 状态回写 | 移除读接口写回，完全交给巡检 | 保留写回，改为单次 `listJobs()` 内存匹配 | **B** | 保持列表状态读时收敛的既有语义，避免行为回归；单次调用同时消除 N+1 |
| `deleteJob` 404 处理位置 | 由各调用方捕获 404 | 在 K8sClient 接口层统一按成功返回 | **B** | 与 PVC 删除幂等口径对齐，所有调用方（收尾、巡检、归档清理）一致受益；避免调用方漏判导致重试与跳过归档 |
| 巡检防重入策略 | 排队等待上一轮结束 | 跳过本轮，等待下一周期 | **B** | 巡检是周期补偿任务，跳过可避免慢轮次积压与内存/并发膨胀；下一周期自然补齐 |
| 复合/部分索引落地 | 仅依赖 Mongoose `autoIndex` | 模型声明 + 幂等索引迁移 | **B** | 与既有集合索引治理口径一致，确保部署环境索引确实建立且可重复执行；只建索引不改数据 |

### 5.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | MongoDB / Mongoose | 追加字段、复合/部分索引与过滤查询；索引构建在集合规模较大时由数据库在线/后台完成，不阻塞启动流程以外的业务读写 |
| 依赖 | Kubernetes `listJobs` / `deleteJob` API | `listJobs` 单次返回当前标签下的 Job；`deleteJob` 错误对象需能识别 404（沿用客户端现有错误识别口径） |
| 依赖 | `agent-api` 归档回调幂等 | 同一 `archiveId` 重复回调不产生重复副作用；终态回调 404 按既有「目标不存在停止重试」口径视为送达 |
| 依赖 | `CloudStorageOperation.callbackDeliveredAt` 既有模式 | 作为容器级归档送达字段的命名与语义参照，二者互不替代 |
| 约束 | 不改变任何对外契约与状态机 | 无 GraphQL/OpenAPI/WebSocket/内部 REST 变更；无权限、计费、错误文案变更 |
| 约束 | 零数据迁移 | 新字段默认 `null`，不做历史回填；历史行升级后按未送达处理并在首次补发后收敛 |
| 约束 | 至少一次语义 | 通知成功与标记写入之间存在进程崩溃窗口，允许重复通知；不得因去重导致漏通知；标记写入必须满足 `archiveId` 与终态/未送达 CAS 条件 |
| 约束 | 批次上限与防饥饿 | 进行中归档、待启动归档候选、未送达回调查询各自独立批次上限互不共享；待启动候选过滤条件必须与 `maybeStartArchive()` 入口条件（`connectedAt`、`storagePvcName`、`storageArchiveSkipped`）保持一致，确保命中记录可推进、不发生永久占位饥饿 |
| 约束 | 部分索引条件合法 | 部分索引的 `partialFilterExpression` 仅使用 `$type`、`$in`、等值/范围表达式，不使用 `$eq: null` / `$ne: null`；索引过滤条件与查询条件保持一致 |
| 约束 | 内存仓储一致性 | 测试/本地用的内存仓储实现必须与 Mongo 过滤语义一致，保证单元测试能验证查询边界 |
| 约束 | 无新增基础设施 | 不引入 Redis、分布式锁或新第三方依赖；不改造生命周期回调 Outbox 与其他存储级操作链路 |

## 6. 非功能需求

### 6.1 性能

- `StatusSyncService` 单轮巡检的各状态扫描仅查询对应状态集合，不再全量读取 `cloudcontainers`；数据库扫描范围由 `{status, updatedAt}` 复合索引约束。
- `sweepTerminalJobs()` 不再按 `exited`/`failed` 集合读取历史：卡死 `destroying` 仅按状态查询（通常为空或极少）；终态残留回收仅对本轮 `listJobs()` 返回的活跃 Job 引用做 `_id`/`name` 定点查询，工作量与本轮残留 Job 数量相关、与历史终态总量无关，`listJobs()` 为空时无数据库查询。
- 归档巡检拆分为进行中归档、待启动归档候选、未送达回调三类独立查询与独立批次上限，分别命中 `cloud_container_archive_inflight`、`cloud_container_archive_start`、`cloud_container_archive_callback` 部分索引；无存储历史终态行、未连接失败行、非归档终态行不进入索引，分别避免全历史扫描、批次饥饿与已送达记录重复核对。
- 单飞防重入确保慢轮次不叠加，避免并发巡检重复触发归档恢复与上游请求。
- `ContainerService.list()` 的运行状态核对由 N 次 `getJob` 降为至多 1 次 `listJobs`，网络往返次数与列表长度解耦。
- `deleteJob` 遇到 404 直接成功返回，避免多轮无效重试与传播策略回退带来的额外 API 调用。
- 索引创建仅执行一次（幂等迁移），不引入周期性全集合扫描或额外同步开销。

### 6.2 安全与多租户

- 不新增任何对外接口或免鉴权路径；内部查询与巡检继续在 `cloud-controller` 服务边界内执行。
- 新增字段只包含时间戳，不包含凭据、密钥或用户敏感信息；日志不输出载荷敏感内容。
- 不改变任何归属、租户/工作区隔离与权限校验；过滤查询均为服务内部固定条件，不接受外部输入拼接。
- 归档回调仍走既有内部认证与回调端点，接收端幂等与权限边界不变。

### 6.3 可观测性

- 结构化日志遵循 `contracts/observability.md` 字段口径：新增低频事件仅记录固定消息与必要字段（如跳过的巡检轮次、归档送达标记写入失败），不逐容器打印日志、不打印敏感值。
- 周期巡检继续使用既有 `status.sync.tick` span：`checked` 仍表示本轮实际检查容器数（跨步骤去重），其中 `sweepTerminalJobs` 仅统计 `destroying` 记录与本轮命中集群残留活跃 Job 的 `exited`/`failed` 记录，历史已彻底收尾终态容器不再计入，避免虚高；`changed` 仍表示状态变更数；被跳过的周期不开新 span，避免高频噪声。
- 归档回调送达持久化失败时记录告警日志，允许后续周期按未送达语义重试；回调本身继续沿用既有的 `archive_callback_failed`、`archive_callback_dropped`、`storage_task_failed` 等结构化日志口径。
- `deleteJob` 404 不再产生错误告警；其他删除错误继续按既有告警与日志输出，保持可排查性。
- 不新增逐条高频 span，不引入新的指标端口或外部监控依赖。

## 7. 验收口径

- [ ] 周期巡检（含对账、超时、心跳、终态残留回收、看门狗与归档巡检）不再调用无条件全量读取；单轮仅按对应状态/字段过滤查询或活跃 Job 引用定点查询并命中索引，`sweepTerminalJobs()` 不读取全部历史 `exited`/`failed` 记录。
- [ ] 终态残留回收仅对 `destroying` 与本轮命中集群活跃残留 Job 的 `exited`/`failed` 记录执行；`status.sync.tick` 的 `checked` 与实际检查范围一致，不累计已彻底收尾历史终态容器。
- [ ] 归档巡检的进行中归档、待启动候选、未送达回调使用独立查询与独立批次上限；待启动候选与 `maybeStartArchive()` 入口条件对齐（`connectedAt`、`storagePvcName`、未跳过），带存储但未连接的历史失败容器不会阻塞后续归档处理；部分索引排除无存储历史终态行。
- [ ] 慢巡检轮次未结束时后续周期被跳过，不并发执行；异常结束后防重入状态可恢复，下一周期正常执行。
- [ ] 已送达的容器级归档结果写入持久化送达标记；`cloud-controller` 重启后不再对已送达的历史归档容器重复核对存储状态或重投回调；新的归档尝试会正常通知。
- [ ] 送达标记写入带 `archiveId`、终态与未送达 CAS 条件；旧归档回调与新归档尝试并发时旧回调写不回新尝试，新的归档结果不会被误判为已送达。
- [ ] `ContainerService.list()` 对 N 台非终态容器至多触发一次 `listJobs()`，无逐容器 `getJob()`；状态回写、创建中宽限与终态跳过语义保持不变。
- [ ] `RealK8sClient.deleteJob()` 遇到 404 正常返回成功，不触发重试、不回退传播策略、不产生错误告警；强制销毁后云存储自动归档不被跳过。
- [ ] 无任何 GraphQL/OpenAPI/WebSocket/内部 REST 契约、状态机、权限与计费口径变更；存量数据零迁移。
- [ ] 领域模型文档已同步更新（`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`）。

## 8. 相关文档

- 关联 PRD：[20261222-cloud-controller-scan-and-callback-stability.md](../../product/draft/20261222-cloud-controller-scan-and-callback-stability.md)
- 关联 Issue：[Deliay/z-agent-gear#844](https://github.com/Deliay/z-agent-gear/issues/844)（关联汇总 Issue：#843）
- 领域模型：[40-云资源与Harness/00-上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[01-聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- 相关技术提案：[云容器生命周期可靠性与多副本协同优化](./20261221-feat-cloud-container-lifecycle-reliability.md)、[云容器列表查询性能与模型下发扇出优化](./20261220-feat-cloud-host-list-query-performance.md)
- 开发规范：[common-rules.md](../common-rules.md)、[backend-rules.md](../backend-rules.md)
- 日志与可观测性契约：[contracts/observability.md](../../../contracts/observability.md)
