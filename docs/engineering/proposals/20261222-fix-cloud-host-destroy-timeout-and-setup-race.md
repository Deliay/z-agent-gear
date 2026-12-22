---
description: 修复 agent-api 云容器销毁超时配置分裂、终态云存储同步容器标识丢失、设置操作并发重试与步骤覆写竞态、工作负载轮询瞬态容错及创建超时孤儿容器清理的技术设计
type: Permanent
tags: [云容器, 销毁超时, 终态存储同步, 并发竞态, 工作负载安装, 可观测性]
---

# 云容器销毁超时、终态存储同步与设置操作并发竞态修复 - 技术提案

**功能名称**：云容器销毁超时、终态存储同步与设置操作并发竞态修复
**关联 PRD**：[20261222-cloud-host-destroy-timeout-and-setup-race.md](../../product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#845](https://github.com/Deliay/z-agent-gear/issues/845)（关联汇总 Issue：#843）
**feat-branch**：`feature/20261222-cloud-host-destroy-timeout-and-setup-race`
**目标分支**：`main`
**领域模型影响**：`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（云容器销毁长超时、终态容器标识传递、创建失败孤儿容器清理补偿、设置操作并发与轮询口径）、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（CloudHostSetupOperation 部分唯一索引与重试/步骤更新约束、CloudHost.containerId 终态说明）；不新增领域概念或限界上下文，不改变状态机、权限与计费口径，无需更新索引、术语表与上下文地图。

## 1. 概述

### 1.1 背景

`agent-api` 在云容器停止/终态收尾、设置操作并发控制与工作负载安装轮询上存在五处可靠性缺口，均会放大用户操作失败或资源滞留风险：

1. **销毁请求超时配置分裂**：`CloudControllerClient` 默认所有内部请求使用 `30_000ms` 超时，而 `admin-api` 对容器销毁路径配置了 `180_000ms`（覆盖 `cloud-controller` 约 90s post 预算 + 10s 优雅停机 + 删除 Job 重试）。`agent-api` 的 `stopCloudHost` 在销毁实际耗时超过 30s 时提前中断并报「control plane unavailable」，云容器保持在 `STOPPING`，只能依赖后续终态回调/对账收敛。且客户端底层吞掉网络/超时细节，销毁失败没有结构化告警，难以排查。
2. **终态存储同步容器标识丢失**：`handleTerminalLocked` 在 CAS 写入终态时同时将 `containerId` 置为 `null`（`returnDocument: 'after'`），随后把该 `current` 传给 `syncStorageOnTerminal`，导致其内部用于存储对账的 `host.containerId` 恒为 `null`，云存储归档/释放收尾丢失销毁前容器标识。
3. **设置操作重试与步骤更新竞态**：`retry` / `retryInstall` 采用「先查状态再无条件 updateOne」的读改写，两个并发请求可同时通过 `FAILED` 检查并分别入队；`githubSetup` 的同容器运行中互斥只有进程内 `KeyedMutex` + 应用层查询，跨进程/多副本仍有窗口；`updateStep` / `fail` 读取整组 `steps` 后整数组 `$set`，并发更新不同步骤会互相覆盖。
4. **安装进度轮询瞬态容错缺失与写放大**：`pollBatch` 对 `getWorkloadLogs` 的任何异常直接抛出，单次网络抖动或 502/5xx 即中止安装；且每次轮询只要有 `running` 负载就调用 `updateStep` 写库，即使 `running.workloadName` 未变化，也在 1s 间隔下持续制造无效写入。
5. **启动超时回滚遗留孤儿容器**：`createLocked` 调用 `startHarness` 时，若网络/超时导致响应丢失但 `cloud-controller` 实际已创建容器，失败分支只做退款与本地回滚（删除 CloudHost/Controller/Key 等），未按 `hostId` 查找并销毁可能已经存在的容器，形成孤儿容器。

本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

### 1.2 目标

- **销毁请求独立长超时与失败可观测**：为 `destroyContainer` 配置默认 180s、可通过环境变量配置的独立超时，不影响其他内部请求的默认超时；销毁请求失败记录脱敏结构化警告（不含 token/鉴权头/请求体），并保持既有错误映射。
- **终态存储同步使用正确容器标识**：在终态 CAS 改变 `containerId` 之前捕获 `previousContainerId`，显式传递给 `syncStorageOnTerminal`，供云存储对账/释放使用；重试路径保持幂等。
- **设置操作并发正确性**：重试改为 `FAILED → RUNNING` 原子 CAS，仅一个并发请求成功并入队；`cloud_host_setup_operations` 增加 `githubSetup` 运行中部分唯一索引作为最终边界，并将唯一冲突映射为既有可读文案；步骤更新改为按 key 原子定位单条步骤，消除整数组覆写。
- **轮询容错与减写**：对网络/超时/5xx/408/429 等瞬态错误允许有限次连续退避重试，成功即清零，整体受步骤超时约束；非瞬态 4xx 保持快速失败；仅在 `running.workloadName` 变化时更新步骤详情。
- **创建失败孤儿容器补偿清理**：`startHarness` 因网络/超时/服务端临时错误失败进入退款回滚时，按本次 `hostId` 尽力查找并幂等销毁可能已创建的容器；清理失败仅记录脱敏告警，不改变主失败返回与退款结果。
- **零对外契约回归**：不修改 GraphQL schema、内部 REST 路径/报文、状态机、权限与计费口径；存量数据经幂等迁移平滑升级。

### 1.3 范围

**在范围内**

- `agent-api` 配置：新增云容器销毁请求独立超时（默认 180s，`CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS`）。
- `agent-api` 云控制器客户端：销毁请求使用独立超时；请求失败记录脱敏结构化告警；保留既有错误类型与错误映射策略；提供可测试的失败分类/耗时信息。
- `agent-api` 云容器终态回调：捕获销毁前 `containerId` 并显式传递给存储终态同步逻辑。
- `agent-api` 设置操作：
  - 工作负载安装与 GitHub 项目设置重试原子 CAS（`FAILED → RUNNING`，返回更新后文档，不成功后不入队）；
  - `cloud_host_setup_operations` 增加 `{ controllerId, kind }` 部分唯一索引（仅 `kind='githubSetup' && status='RUNNING'`）及生产索引迁移/存量冲突收敛；
  - 创建/重试 GitHub 设置时对唯一冲突映射既有错误文案；
  - `updateStep` / `fail` 单步骤定位更新（`$` 位置操作符 / `arrayFilters`）。
- `agent-api` 工作负载轮询：瞬态错误有限连续重试与退避、整体步骤超时约束、仅在负载名称变化时写步骤详情。
- `agent-api` 云容器创建：`startHarness` 不确定失败回滚后的按 `hostId` 最佳努力容器清理补偿与告警。
- 领域模型同步：更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` 与 `01-聚合与实体.md`。

**不在范围内**

- 不修改任何 GraphQL schema、GraphQL 字段/枚举/错误文案；不新增或修改内部 REST 路径、请求/响应形态与错误码；不修改 `contracts/`。
- 不修改 `cloud-controller` 的销毁预算、优雅停机、Job 删除重试、容器状态机或内部接口行为；仅复用现有销毁与按 `hostId` 查询接口。
- 不修改云容器、云存储、设置操作的状态机、权限/租户边界、计费与退款口径。
- 不修改 `#853` 引入的 Redis 分布式锁、回调 Outbox、中间态对账与多副本协同机制；本次重试/唯一性依赖 Mongo CAS/索引，不新增分布式锁。
- 不引入新集合、新缓存键、新基础设施或第三方依赖；除上述部分唯一索引外无其他数据库结构变更。
- 不调整前端页面、文案、交互与视觉样式。
- 不展开任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Client["前台 / MCP / 工作流调用方"]
        GQL[GraphQL mutation / 查询]
        MCP[云容器平台 MCP 工具]
    end

    subgraph AgentAPI["agent-api"]
        RES[GraphQL resolvers / 内部回调路由]
        HOST[CloudHostService 门面]
        LIFE[LifecycleManager<br/>create / stop / rollback]
        CALL[CallbacksManager<br/>handleTerminalLocked / syncStorageOnTerminal]
        CLIENT[CloudControllerClient<br/>通用默认超时 30s / destroy 独立超时 180s<br/>失败分类 + 结构化告警]
        WORK[CloudHostWorkloadService<br/>install / retryInstall / pollBatch / updateStep / fail]
        GH[CloudHostGithubService<br/>createOperation / retry]
        STORAGE[CloudStorageService<br/>终态对账 / 归档 / 释放]
        LOG[结构化日志 / 告警<br/>component + event + 脱敏字段]
    end

    subgraph DB["MongoDB"]
        CH[(cloudhosts)]
        OPS[(cloud_host_setup_operations<br/>cloud_host_setup_github_running 部分唯一索引)]
        CCON[(cloudcontainers 只读镜像)]
        CS[(cloudstorages)]
    end

    subgraph CC["cloud-controller"]
        API[内部 REST<br/>DELETE /internal/containers/:id<br/>GET /internal/containers?hostId=...<br/>GET workload-logs]
    end

    GQL --> RES
    MCP --> RES
    RES --> HOST
    HOST --> LIFE
    HOST --> CALL
    HOST --> WORK
    HOST --> GH
    LIFE --> CLIENT
    CALL --> CLIENT
    CALL --> STORAGE
    WORK --> CLIENT
    GH --> CLIENT
    STORAGE --> CS
    LIFE --> CH
    LIFE --> OPS
    CALL --> CH
    WORK --> OPS
    GH --> OPS
    CLIENT --> API
    CLIENT -.失败告警.-> LOG
    WORK -.清理/重试告警.-> LOG
    GH -.唯一冲突提示.-> RES
    LIFE -.孤儿清理补偿.-> CLIENT
```

核心原则：

- **配置按调用语义分离**：通用内部请求保持 30s 快速失败；容器销毁使用 180s 独立预算，与 `admin-api` 对齐，避免「云端已销毁但客户端提前超时」。
- **并发正确性以持久层原子性为最终边界**：重试唯一性依赖单文档 CAS，GitHub 设置唯一性依赖部分唯一索引，步骤更新依赖单次定位更新；进程内互斥/预查询只作快路径优化。
- **终态数据在变更前快照**：终态回调在清空 `containerId` 前保存销毁前容器标识，后续副作用（存储收尾）显式使用快照，不依赖被 CAS 改写后的文档字段。
- **容错有界且可观测**：轮询重试次数与总时长有界，清理补偿尽力而为不改变主结果；所有失败/补偿告警脱敏且按结构化字段输出。
- **零契约变更**：复用现有内部接口、状态机与错误文案；对外只体现为等待更充分、并发结果确定与安装更稳。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 运行时 / 语言 | Node.js 24+、TypeScript（strict）、ESM | 沿用 `agent-api` |
| 框架 / API | Express 5、GraphQL Yoga | 契约不变，仅服务层行为修复 |
| 数据库 | MongoDB + Mongoose | `cloud_host_setup_operations` 新增部分唯一索引；其余集合无结构变更 |
| 缓存 / 协调 | Redis（ioredis） | 本次不新增缓存键、不使用分布式锁；沿用既有基础设施 |
| 内部通信 | HTTP（Bearer `INTERNAL_API_TOKEN`） | 复用 `DELETE /internal/containers/:id`、`GET /internal/containers?hostId=...`、`GET /internal/containers/:id/workload-logs` |
| 可观测性 | pino 结构化日志（`contracts/observability.md`）、OpenTelemetry | 新增销毁失败、清理补偿、轮询重试等结构化告警；不逐条高频操作开 span |
| 测试 | Vitest | 单元测试覆盖五个修复点与迁移幂等（测试矩阵由下游展开） |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph AgentAPI["agent-api"]
        CFG[config<br/>destroy 超时配置]
        CCC[CloudControllerClient<br/>超时策略 / 失败分类 / 告警]
        CB[CallbacksManager<br/>previousContainerId 快照]
        LCM[LifecycleManager<br/>startHarness 失败补偿]
        WLS[CloudHostWorkloadService<br/>原子重试 / 单步更新 / 轮询容错]
        GHS[CloudHostGithubService<br/>githubSetup 唯一冲突映射]
        MIG[migrations<br/>存量冲突收敛 + 幂等建索引]
        MODEL[CloudHostSetupOperation model<br/>部分唯一索引声明]
    end

    CFG --> CCC
    LCM --> CCC
    CB --> CCC
    WLS --> CCC
    GHS --> WLS
    GHS --> MODEL
    WLS --> MODEL
    MIG --> MODEL
    LCM --> WLS
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 配置模块 | 提供销毁独立超时配置 | 正整数解析，非法/缺省回落 180000；不改变其他请求默认超时 |
| 云控制器客户端 | 统一内部 HTTP 调用、超时与错误映射；销毁使用独立超时；失败告警 | 每次请求独立 AbortController；按调用传入超时；失败分类（配置缺失/网络/超时/非 2xx/解析）；结构化 warn，脱敏不输出 token |
| 终态回调模块 | 处理就绪/终态回调、收尾副作用 | CAS 前捕获 `previousContainerId`；存储同步显式接收该值而非依赖回写后文档 |
| 云容器生命周期模块 | 创建/停止/删除/回滚编排 | `startHarness` 失败回滚后按 `hostId` 发起有界 best-effort 清理补偿，不改变主失败 |
| 设置操作模块（工作负载/GitHub） | 安装、GitHub 设置、重试、步骤更新、轮询 | 重试 `FAILED→RUNNING` 原子 CAS；单步 `$`/`arrayFilters` 更新；轮询瞬态重试与名称比较减写 |
| 数据模型/迁移 | 声明并创建 `githubSetup` 运行中部分唯一索引 | 生产 `autoIndex=false` 下幂等 `ensureIndex`；建索引前收敛存量重复 RUNNING 记录 |

## 3. API 契约设计

### 3.1 GraphQL Schema

**无 schema 变更**：不新增/删除/修改类型、字段、输入、枚举与标量。

既有受影响入口及其契约保持：

| 入口 | 契约变化 | 语义说明 |
|---|---|---|
| `stopCloudHost(id, force, archiveStorage)` | 无 | 返回 `CloudHost`；销毁等待上限由内部配置决定，成功/失败错误文案不变；失败时云容器可能保持 `STOPPING` 并继续由既有回调/对账收敛 |
| `retryCloudHostSetupOperation(id)` | 无 | 仅 `FAILED` 可重试；并发时仅一个请求成功返回 `RUNNING` 操作单，其余仍抛「仅失败的操作可以重试」；GitHub 设置冲突抛「该云容器正在执行 Github 项目设置」 |
| `installCloudHostWorkload` / `setupCloudHostGithubProject` | 无 | 创建并发 GitHub 设置时冲突仍抛「该云容器正在执行 Github 项目设置」，不返回原始数据库错误 |
| `cloudHostSetupOperation(id)` | 无 | 返回操作单 `steps` 最新状态；并发步骤更新不互相覆盖；进度详情仅在名称变化时更新 |

### 3.2 REST / OpenAPI 与内部接口

**无内部 REST 契约变更**，不修改 `contracts/cloud-controller-websocket.md` 等契约文件：

| 既有内部接口 | 本次使用方式 | 变更 |
|---|---|---|
| `DELETE /internal/containers/:id`（可选 body `{ storageArchive:false }`） | `destroyContainer` 使用独立 180s 超时；失败记录结构化告警并保持原有错误映射 | 仅客户端超时与日志变化，路径/报文/响应不变 |
| `GET /internal/containers?hostId=<hostId>` | 创建失败回滚后按 `hostId` 查询可能已创建的容器 | 复用现有查询能力，不改接口 |
| `GET /internal/containers/:id/workload-logs` | 轮询遇到瞬态错误时有限退避重试；成功结果驱动步骤更新 | 不新增查询参数或响应字段 |

### 3.3 事件与错误码

**无新增/修改集成事件**（无 Redis/SSE/RabbitMQ 新事件，无新错误码）。

错误映射保持既有口径：

| 场景 | 对外/操作单表现 | 内部处理 |
|---|---|---|
| 销毁请求超时/网络/非 2xx/配置缺失 | GraphQL 抛既有 `control plane unavailable` | 保留 `CloudControllerUnavailableError` 错误类型；记录脱敏 `warn` 告警 |
| 并发重试未抢到 `FAILED→RUNNING` | 「仅失败的操作可以重试」 | CAS 返回 `null`；不调用入队；不覆盖已由赢家写入的文档 |
| 非失败状态重试 | 「仅失败的操作可以重试」 | 预检查/CAS 均保持既有文案 |
| 操作不存在、非本人或宿主不可见 | 「Operation not found」 | 沿用 `actorFilter` 与宿主可见性校验 |
| GitHub 设置唯一索引冲突（创建或重试） | 「该云容器正在执行 Github 项目设置」 | 捕获 Mongo 重复键错误（`11000`）并转换，不泄露原始错误；CAS 事务失败保持原状 |
| 轮询瞬态错误未超上限 | 不失败，继续轮询 | 递增连续失败计数并退避 |
| 轮询瞬态错误超过上限 | 步骤失败，错误语义沿用既有控制面不可用口径，可重试 | 抛出既有不可用错误，由操作单 `fail` 记录脱敏摘要 |
| 轮询非瞬态 4xx | 步骤立即失败，保留既有可读错误 | 不重试 |
| 轮询步骤总超时 | 「等待工作负载执行超时」（既有） | 受 `stepTimeoutMs` 约束，含重试退避耗时 |
| 创建失败后的孤儿清理失败 | 不改变对用户的创建失败提示与退款结果 | 仅结构化 `warn` 记录清理失败，不抛出 |

新增**结构化日志事件**（非契约事件；字段遵循 `contracts/observability.md`，不打印 token/headers/body）：

| event | 级别 | 关键字段（脱敏） |
|---|---|---|
| `destroy-container-failed` | warn | `component`、`containerId`、`storageArchive`、`durationMs`、`failureKind`（config/network/timeout/http/parse）、`status?`、`code?`、`err` |
| `start-harness-orphan-cleanup` | info/warn | `cloudHostId`、`foundCount`、`destroyedCount`、`failedCount`、`err?` |
| `poll-batch-transient-retry` | debug/warn | `opId`、`containerId`、`stepKey`、`attempt`、`maxAttempts`、`delayMs`、`err`（仅在重试/耗尽时记录，避免高频噪音） |
| `setup-operation-retry-conflict` | info/warn | `opId`、`kind`、`reason`（concurrent_cas/duplicate_running）、脱敏 |

### 3.4 鉴权与多租户边界

- **无鉴权方式变更**：GraphQL 仍经登录态与工作区只读拦截；内部 REST 仍使用 `INTERNAL_API_TOKEN` Bearer 鉴权；不新增免鉴权入口。
- **设置操作重试边界**：先按现有归属/可见性校验操作单（`actorFilter(userId)`）与宿主可见性（工作区上下文/租户作用域插件），CAS 条件在同一作用域/归属语义下执行；并发失败不得绕过归属校验。唯一索引仅保证同一控制器维度互斥，不作为授权依据。
- **GitHub 设置唯一性范围**：部分唯一索引按 `(controllerId, kind)` 且仅 `kind='githubSetup' && status='RUNNING'` 生效；控制器归属决定租户/工作区边界，跨租户不会共享同一控制器。
- **孤儿容器清理边界**：清理仅由创建失败路径使用本次新生成的 `cloudHostId` 作为 `hostId` 查询并销毁，属于内部系统补偿，不跨租户/用户检索；结果不回显给用户，告警不含凭据。
- **终态存储同步**：沿用宿主归属和既有内部回调令牌校验；存储操作仍以既有所有权与状态校验为准，不因传递 `previousContainerId` 扩大权限。

## 4. 数据模型

### 4.1 数据库设计

#### 集合：`cloud_host_setup_operations`（字段不变）

| 字段 | 类型 | 说明 |
|---|---|---|
| `userId` / `tenantId` / `controllerId` / `hostId` | ObjectId | 归属（既有，不变） |
| `kind` | String | `installWorkload` / `githubSetup`（既有，不变） |
| `status` | String | `RUNNING` / `SUCCEEDED` / `FAILED`（既有，不变） |
| `steps` | 子文档[] | `{ key, status, detail }`（既有，不变） |
| 其余字段 | — | 无字段新增、删除、改名或类型变化 |

索引：

| 索引名 | 键 | 约束 | 说明 |
|---|---|---|---|
| 既有 `controllerId_1_status_1` | `{ controllerId: 1, status: 1 }` | 普通索引 | 保留 |
| **新增 `cloud_host_setup_github_running`** | `{ controllerId: 1, kind: 1 }` | **unique**，`partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' }` | 同一控制器同一时刻至多一条 `RUNNING` 的 `githubSetup`；其他 kind/状态不参与约束 |

迁移与存量兼容设计：

- 生产环境 `autoIndex=false`：模型声明固定索引名与迁移 `ensureIndex` 使用同一键、同一名称、同一 partial 条件，保证幂等且重启后无索引选项冲突。
- 建索引前先检查存量：同一 `controllerId` 若存在多条 `RUNNING` 的 `githubSetup`（历史竞态产物），保留最新一条（按 `updatedAt`/`createdAt` 最大者），其余标记为 `FAILED`、`error` 写入既有文案「操作已中断，请重试」，并把仍为 `RUNNING` 的步骤置为 `FAILED`；收敛后再幂等创建索引。无冲突时迁移仅建索引，不改写业务数据。
- 迁移幂等可重复执行，兼容滚动发布期间新旧实例并存；新实例遇 `11000` 按既有可读文案处理，旧实例在索引建立后也无法再创建第二条 `RUNNING` 记录。

#### 集合：`cloudhosts`（结构不变）

- `containerId` 字段结构与类型不变；新增口径：终态 CAS 会将其置空，终态副作用（云存储对账/释放）必须使用 CAS 前捕获的销毁前 `containerId` 快照，不再从 CAS 后文档读取。
- 不新增迁移字段；历史终态既无 `containerId` 的重复回调路径按现状保持幂等。

#### 其他集合

`cloudcontainers`、`cloudstorages`、`controller*` 等无结构/索引变更。

### 4.2 缓存设计

本次不新增 Redis key、缓存条目或 TTL，不改变既有缓存失效语义。`CloudHostGithubService` 的进程内 `KeyedMutex` 保留为同进程快路径优化，但不作为唯一性最终边界；数据库部分唯一索引与 Mongo 单文档 CAS 是并发正确性的最终边界。

## 5. 技术设计（设计层）

### 5.1 核心流程

#### 5.1.1 销毁独立长超时与失败告警

**超时策略**

- `agent-api` 配置新增 `cloudControllerDestroyTimeoutMs`：读取环境变量 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS`，正整数解析，缺失/非法（NaN、≤0）回落到 `180000`（180s）。默认值与 `admin-api` 对齐。
- `CloudControllerClient` 保持通用默认超时 `30_000ms`；构造/调用可取独立 `destroyTimeoutMs`（默认取配置，测试可注入）。`destroyContainer` 使用独立超时，其余方法仍使用通用默认超时。
- 底层请求核心支持按次指定超时（每次请求独立 `AbortController` + 计时器清理）；同时保留失败分类：未配置（不发起请求）、网络错误、超时（abort）、非 2xx（保留 status/code/message）、响应解析失败。
- 180s 预算依据：`cloud-controller` 容器 post 脚本预算约 90s + 优雅停机宽限约 10s + 删除 Job 重试窗口，留出余量；避免「云端已销毁、客户端提前超时」导致的 `STOPPING` 滞留与用户误操作。

```mermaid
sequenceDiagram
    participant U as 用户
    participant A as agent-api LifecycleManager
    participant C as CloudControllerClient
    participant CC as cloud-controller
    participant L as 结构化日志
    U->>A: stopCloudHost(id, force?, archiveStorage?)
    A->>A: CAS ACTIVE -> STOPPING；校验活动会话/结束会话
    A->>C: destroyContainer(containerId, options)
    C->>C: 使用独立 destroyTimeoutMs（默认 180s）发起请求
    C->>CC: DELETE /internal/containers/:id
    alt 成功响应
        CC-->>C: 2xx
        C-->>A: void
        A->>A: 撤销凭据 + CAS STOPPING -> STOPPED
    else 网络/超时/非 2xx/配置缺失
        C->>L: warn destroy-container-failed（脱敏字段）
        C-->>A: 抛 CloudControllerUnavailableError（既有映射）
        A-->>U: 既有错误 control plane unavailable
        Note over A: CloudHost 保持 STOPPING，由终态回调/Outbox/对账继续收敛
    end
```

**失败告警脱敏**

- 告警字段仅包含业务标识与诊断字段：`containerId`、`storageArchive` 选项、`durationMs`、`failureKind`、HTTP `status`/`code`、错误对象进 `err` 字段；不包含 Bearer token、`Authorization` 头、完整请求 URL 查询、请求体或 `secrets`。
- 通过 pino 原生签名 `logger.warn({ event, ... }, '...')` 输出，禁止字符串拼接与 `console`；遵循 `contracts/observability.md` 的脱敏路径。
- 错误类型与上层映射保持不变：调用方仍捕获既有 `CloudControllerUnavailableError`，GraphQL 仍映射「control plane unavailable」，不引入新错误码或改动文案。

#### 5.1.2 终态回调保留销毁前容器标识

- 在 `handleTerminalLocked` 对活跃云容器执行终态 CAS 之前，从回调前读取的宿主文档捕获 `previousContainerId = host.containerId ? String(host.containerId) : null`。
- `syncStorageOnTerminal` 不再从 CAS 后 `current.containerId` 推断标识，而是接收显式参数 `previousContainerId`；`reconcileFromTerminal(storageId, previousContainerId)` 使用该值。
- 已处于终态的重复回调分支保持既有幂等逻辑：使用当前宿主文档中仍存在的 `containerId`（历史可能已有值）或 `null` 传入；不引入额外状态或重复归档/释放。
- 退款、会话结束、凭据撤销等其余副作用不依赖 `containerId`，行为保持不变；`CloudHost` 终态文档中的 `containerId` 仍按原语义置空。

```mermaid
sequenceDiagram
    participant CC as cloud-controller
    participant CB as CallbacksManager
    participant DB as cloudhosts
    participant ST as CloudStorageService
    CC->>CB: handleTerminal(hostId, {status, reason?, storage?})
    CB->>DB: findRawHost(hostId)
    DB-->>CB: host（含 containerId=C1，readyAt 等）
    CB->>CB: 捕获 previousContainerId=C1
    CB->>DB: CAS status in ACTIVE -> STOPPED/FAILED, containerId=null (returnDocument=after)
    DB-->>CB: current（containerId=null）
    CB->>ST: syncStorageOnTerminal(host=current, previousContainerId=C1, input)
    alt 未就绪
        ST->>ST: releaseStorage(storageId, hostId)
    else 已就绪且跳过归档
        ST->>ST: detachToIdle(storageId, hostId)
    else 归档中
        ST->>ST: markArchiving(...)
    else 归档终态
        ST->>ST: reconcileFromTerminal(storageId, C1)
    end
    CB->>CB: 退款（未就绪）/结束会话/撤销凭据（幂等）
```

#### 5.1.3 设置操作原子重试、部分唯一索引与单步更新

**重试原子 CAS（`retry` / `retryInstall`）**

1. 既有预检查保持：按操作单 ID + 归属/宿主可见性读取，校验失败沿用「Operation not found」；读取状态非 `FAILED` 沿用「仅失败的操作可以重试」。
2. 构造重试后的步骤：保留 `SUCCEEDED` / `SKIPPED` 步骤及其 `detail`，其余步骤重置 `PENDING`、`detail = null`（与既有行为一致）。
3. 以单条原子更新 `findOneAndUpdate` 完成迁移：过滤条件包含 `_id`、`status: 'FAILED'` 与原有归属/作用域条件；更新 `{$set: { status: 'RUNNING', error: null, steps: resetSteps }}`，`returnDocument: 'after'`。
4. 返回 `null` 说明并发竞争者已成功或状态已变化：抛「仅失败的操作可以重试」，**不入队、不继续读后写**。
5. 返回更新后文档：直接映射返回并仅由成功者调用入队；不再追加 `updateOne` + `findById` 的二次读。
6. `githubSetup` 重试若触发部分唯一索引冲突（已有其他 `RUNNING` githubSetup）：捕获 `11000`，映射「该云容器正在执行 Github 项目设置」，操作因单文档原子更新失败保持 `FAILED`；不覆盖既有文档。

**GitHub 设置运行中唯一性**

- 保留进程内 `KeyedMutex` 与创建前 `findOne({controllerId, kind:'githubSetup', status:'RUNNING'})` 作为同进程快路径与友好提示；跨进程/多副本的正确性由数据库部分唯一索引保证。
- `createOperation` 在创建 `CloudHostSetupOperation` 时捕获重复键错误 `11000`（索引名/键匹配目标唯一索引），映射为既有文案「该云容器正在执行 Github 项目设置」；不泄露 Mongo 原始错误。
- `GitHub 账号锁定`（`CloudHost.githubAccountId` CAS）逻辑不变；并发不同账号仍按既有「github account is locked」拒绝。
- 迁移/索引设计见 §4.1；滚动升级期间旧实例仍受数据库唯一索引保护，不会产生第二条 `RUNNING` 记录。

**单步原子更新（`updateStep` / `fail`）**

- `updateStep(opId, key, patch)`：过滤 `{ _id: opId, 'steps.key': key }`，使用 `$set` 定位单条步骤字段（如 `steps.$.status` / `steps.$.detail`），仅设置 patch 提供的字段；不读取整组 `steps` 再整数组覆写。无匹配步骤时自然 `matchedCount=0`，不写库。
- `fail(opId, err, stepKey)`：先脱敏错误信息并记录告警；使用 `arrayFilters`（如 `steps.$[step]` 且 `step.key = stepKey` 且 `step.status ∉ {SUCCEEDED, SKIPPED}`）或等价位置条件，在单次更新中设置目标步骤 `FAILED`/`detail` 与操作单 `status='FAILED'`、`error`；不触碰其他步骤，保留已成功/已跳过步骤不受影响，不整数组覆盖。
- 并发场景：两个不同 `key` 的 `updateStep`、或 `updateStep` 与 `fail` 交错更新不同步骤，各自只写目标字段，不发生「先读旧数组后覆盖新数组」的丢失更新。所有步骤更新保留既有状态枚举与脱敏截断 512 规则。

```mermaid
flowchart TD
    A[并发重试请求到达] --> B[归属/可见性校验 + 读取操作单]
    B -->|不存在/不可见| C[Operation not found]
    B -->|status != FAILED| D[仅失败的操作可以重试]
    B -->|FAILED| E[构造 resetSteps：保留 SUCCEEDED/SKIPPED]
    E --> F[findOneAndUpdate 过滤 _id + status=FAILED<br/>$set status=RUNNING, error=null, steps=resetSteps<br/>returnDocument=after]
    F --> G{更新结果}
    G -->|null| D2[仅失败的操作可以重试，不入队]
    G -->|唯一索引冲突 11000| H[该云容器正在执行 Github 项目设置，操作保持 FAILED]
    G -->|更新后文档| I[enqueue(opId)，映射返回 RUNNING]
    I --> J[runner 按 step key 单步更新步骤状态]
```

#### 5.1.4 轮询 `pollBatch` 瞬态容错与减少无效写库

**瞬态错误分类**

| 错误类型 | 分类 | 处理 |
|---|---|---|
| 网络错误、连接重置、请求超时/abort | 瞬态 | 计入连续失败次数，退避重试 |
| `CloudControllerUnavailableError`（网络/超时/5xx/解析失败；**配置缺失不重试**） | 瞬态（配置缺失除外） | 计入连续失败次数，退避重试 |
| HTTP 5xx、408、429（`CloudControllerRequestError.status`） | 瞬态 | 计入连续失败次数，退避重试 |
| HTTP 4xx（除 408/429，如 400/404 业务错误） | 非瞬态 | 立即抛出，沿用既有错误语义 |
| 本地 `stepTimeoutMs` 到期 | 超时 | 抛出既有「等待工作负载执行超时」 |

**重试与超时约束**

- 最大连续瞬态失败次数：默认 **4 次**（落在需求建议的 3–5 次区间），退避间隔递增（如 1s、2s、4s、8s），每次退避前检查整体步骤截止时间，退避等待不超过剩余时间；成功获取任意一次日志响应即将连续失败计数清零。
- 总等待仍受既有 `stepTimeoutMs`（默认 10 分钟，`CLOUD_HOST_SETUP_STEP_TIMEOUT_MS`）约束；重试与退避耗时计入该总预算，不产生额外无限等待。
- 瞬态重试期间不改变操作单/步骤状态；仅记录低频结构化日志（首次进入重试/恢复/最终耗尽时记录，避免每次轮询刷日志）。
- 超过连续失败上限：抛出既有控制面不可用错误，由操作单 `fail` 写脱敏摘要并允许用户重试；非瞬态 4xx 立即走同一失败路径。

**减少无效写库**

- `pollBatch` 在本次调用内维护 `lastReportedWorkloadName`（初始为 `null`/未写）；仅当查询到 `running.workloadName` 且与上一次已写入值不同时调用一次 `updateStep(opId, stepKey, { detail: running.workloadName })`，并更新该记录。
- 名称连续不变时不调用 `updateStep`，避免默认 1s 轮询下的每秒 DB 写入；名称变化（切换下一个负载）时再更新一次。
- 终态判断与成功/失败步骤更新保持既有逻辑：全部终态时若失败抛出可读错误（由上层统一 `fail` 写入失败步骤/操作单），成功返回后由 runner 更新步骤成功；不在轮询循环中做其他写库。

```mermaid
stateDiagram-v2
    [*] --> Polling
    Polling --> Processing: getWorkloadLogs 成功（连续失败清零）
    Processing --> Polling: 仍有待完成日志且未超时
    Processing --> Succeeded: 全部 success
    Processing --> Failed: 存在 failed/timeout
    Processing --> TimedOut: 超过 stepTimeoutMs
    Polling --> Backoff: 瞬态错误且连续失败 < 上限且未超时
    Backoff --> Polling: 退避到期
    Backoff --> Failed: 间隔/轮询发现超过 stepTimeoutMs
    Polling --> Failed: 连续瞬态失败达到上限
    Polling --> Failed: 非瞬态 4xx 立即失败
    Processing --> Processing: running.workloadName 变化时写一次 detail；未变化不写
    Succeeded --> [*]
    Failed --> [*]
    TimedOut --> [*]
```

#### 5.1.5 `startHarness` 超时回滚补偿清理

- 触发条件：`createLocked` 调用 `startHarness` 失败（网络错误、超时/abort、5xx/非预期响应等结果不确定的失败；若可确定请求未发出/明确校验失败则不产生孤儿风险，可跳过补偿），且流程进入既有「未开始容器」回滚分支（退款、`rollback` 本地记录与关联、释放挂载存储）。
- 补偿动作：以本次 `cloudHostId` 作为 `hostId` 调用 `listContainers({ hostId })` 查询可能已创建的容器；对查到的每个容器调用幂等 `destroyContainer(containerId)`（复用销毁长超时 180s）。容器不存在（404）或已终态视为成功；`foundCount=0` 时静默结束。
- 执行方式：作为 best-effort 补偿在回滚后触发，不阻塞/不无限拉长创建失败响应；使用有界尝试（如最多 2 次短退避重试或单次带短预算，具体执行编排由下游实现方案确定），任何异常都被捕获并记录 `start-harness-orphan-cleanup` 结构化 `warn`（含 `cloudHostId`、`foundCount`、`failedCount`、`err`），绝不覆盖/抛出主失败，也不影响已执行的退款与本地回滚。
- 幂等与幂等边界：`destroyContainer` 本身幂等，重复补偿不会重复销毁报错；仅按刚创建的 `hostId` 查询，不扫描其他云容器。已知边界：若补偿时 `cloud-controller` 整体不可用，则本次 best-effort 可能失败并留下告警，后续不引入持久化补偿队列（不在本次范围）。

```mermaid
sequenceDiagram
    participant LCM as LifecycleManager
    participant BILL as billingClient
    participant DB as MongoDB / ControllerKey
    participant CCC as CloudControllerClient
    participant CC as cloud-controller
    LCM->>CC: startHarness(...)（网络/超时失败）
    CC-->>LCM: 失败（结果不确定）
    LCM->>BILL: refundCharge（幂等，best-effort）
    LCM->>DB: rollback 删除 CloudHost/Controller/Key/WorkingDirectory
    LCM->>CCC: （异步 best-effort）listContainers({hostId: cloudHostId})
    CCC->>CC: GET /internal/containers?hostId=...
    CC-->>CCC: [containerId?]
    alt 查到容器
        CCC->>CC: DELETE /internal/containers/:id（独立长超时，幂等）
        CC-->>CCC: 2xx / 已不存在
        CCC->>LCM: 记录 cleanup 汇总日志（info）
    else 未查到或清理失败
        CCC->>LCM: 记录 cleanup 告警（warn，不抛出）
    end
    LCM-->>LCM: 向调用方返回原有创建失败结果 / 回滚结果
```

### 5.2 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| 销毁超时提升至 180s 让控制面故障时用户等待变长 | 单个停止请求响应变慢 | 仅销毁路径提升，其他请求保持 30s；云容器状态机与回调/对账兜底不变；超时可配置按环境调整 |
| 告警日志误输出凭据 | 安全泄露 | 仅白名单字段 + `err` 序列化；不记录 headers/body/token/URL 查询；遵循 observability 脱敏契约；测试断言日志不含 token |
| 存量存在多条 RUNNING githubSetup 导致建唯一索引失败 | 迁移失败/发布阻塞 | 迁移先按控制器收敛多余 RUNNING 为 FAILED（保留最新），再幂等建索引；兼容已有同名/同键索引 |
| 滚动升级期间旧实例未做唯一冲突友好映射 | 旧实例触发冲突时可能返回原始错误 | 数据库唯一索引仍阻止重复记录；新实例完成映射；冲突为极低概率并发路径，升级完成即恢复既有文案 |
| 并发重试 CAS 失败者提示不准确（同时存在操作不存在） | 文案细微差异 | 先做归属/存在预检查保留 `Operation not found`；CAS `null` 统一按「仅失败的操作可以重试」；与既有错误口径一致 |
| 轮询瞬态重试拖长失败感知 | 持续故障时多等待数秒 | 连续失败上限 4 次 + 递增退避 + 总步骤超时约束；非瞬态 4xx 立即失败 |
| 减写比较只存在单次 pollBatch 内存中 | 名称未变化但跨调用重复写？同一 pollBatch 生命周期覆盖整个步骤等待；重试/重新执行按新调用重新写一次，符合预期 | 说明比较口径为本次轮询调用内上次已写名称 |
| 步骤位置更新匹配不到（历史步骤缺失/结构异常） | 更新 no-op、步骤不更新 | 保持既有行为：无匹配不报错；不新增结构迁移；操作单 `fail` 仍更新操作状态与错误 |
| 孤儿清理本身失败或服务不可用 | 残留容器仍可能存在 | best-effort 有界重试 + 结构化告警供运维排查；不阻塞主回滚、不引入新持久化队列 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 销毁超时配置 | 提高全局默认超时为 180s | 仅为 `destroyContainer` 独立 180s（环境可配） | **B** | 其他内部请求应快速失败；销毁语义需要覆盖 post/停机/删 Job 重试；与 `admin-api` 对齐 |
| 销毁失败日志 | 静默吞错保持现状 | 客户端统一记录脱敏结构化 warn 后原样抛错 | **B** | 满足可排查性且不改变错误映射；避免上层重复/遗漏日志 |
| 终态容器标识来源 | 从存储记录/回调输入推断 | CAS 前捕获 `previousContainerId` 显式传入 | **B** | 宿主文档是唯一权威事实来源；避免 CAS 后字段被清空；改动局部且幂等 |
| 并发重试互斥 | 引入 Redis 分布式锁 | Mongo 单文档条件 CAS（`FAILED→RUNNING`） | **B** | 同一操作单单文档即可原子裁决；无需新锁、跨副本有效、天然覆盖多入口 |
| GitHub 设置唯一性 | 仅进程内 mutex + 查询 | 保留快路径 + Mongo 部分唯一索引最终边界 | **B** | 多进程/多副本仅应用层检查必然有竞态；部分唯一索引只约束目标状态，零存量影响（除冲突收敛） |
| 步骤并发更新 | 乐观版本号/重试整数组写回 | Mongo 位置操作符/arrayFilters 单步更新 | **B** | 单次定位更新天然只改目标步骤，避免丢失更新，无需引入版本字段 |
| 轮询瞬态容错 | 持久化重试队列/状态 | 进程内连续失败计数 + 有界退避，受步骤总超时约束 | **B** | 安装状态机不变、无新集合；轮询进程存活即可，重试超限走既有失败可重试 |
| 轮询减写 | 每次轮询写 detail | 比较 `running.workloadName` 仅变化时写 | **B** | 消除 1s 频率重复写，同时保留进度名称变化更新 |
| 孤儿容器清理 | 引入持久化清理任务/Outbox | 创建失败回滚后按 `hostId` best-effort 查找 + 幂等销毁 | **B** | 复用现有内部 API、无新集合/基础设施；符合需求「best-effort 清理」范围，失败可观测 |
| 唯一冲突错误处理 | 直接透传 Mongo E11000 | 捕获 `11000` 映射既有中文文案 | **B** | 保持对外错误契约稳定，不泄露内部存储细节 |
| 索引迁移方式 | 仅依赖模型 `autoIndex` | 固定名模型声明 + 幂等迁移（含存量冲突收敛） | **B** | 生产 `autoIndex=false`，迁移是索引存在的可靠保障且可重复执行 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `cloud-controller` `DELETE /internal/containers/:id` 既有幂等语义与销毁预算（post≈90s + 停机≈10s + 删除 Job 重试） | 180s 默认值的依据；不修改云端行为 |
| 依赖 | `GET /internal/containers?hostId=...` 查询能力与内部鉴权 | 孤儿容器补偿清理复用 |
| 依赖 | `cloudcontainers` 只读镜像与 `cloudstorages` 终态联动 | 终态存储同步口径不变 |
| 依赖 | MongoDB 部分唯一索引（`partialFilterExpression`）与单文档原子 `findOneAndUpdate` | 并发唯一性最终边界 |
| 依赖 | `contracts/observability.md` 与 pino 结构化日志规范 | 告警字段/脱敏/禁止 console |
| 约束 | 不修改 GraphQL/内部 REST 契约与错误文案 | 对外零回归 |
| 约束 | 不新增集合、Redis key 或第三方依赖 | 控制升级成本 |
| 约束 | 轮询重试与清理补偿必须有界，不无限阻塞 | 避免请求长时间挂起 |
| 约束 | 日志绝不输出 token/Authorization/请求体/secrets | 明文零外泄口径 |
| 约束 | 迁移需兼容 `autoIndex=false`、滚动发布与重复执行 | 存量零手工迁移 |

#### 6.2.1 新增/变更环境变量配置汇总

| 环境变量 | 服务 | 默认值 | 说明 |
|---|---|---|---|
| `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` | `agent-api` | `180000` | 云容器销毁请求独立超时（ms），正整数；缺失/非法（NaN/≤0）回落 `180000`；仅作用于 `destroyContainer`，与 `admin-api` 同名配置对齐 |

> 其余既有配置口径保持不变：`CLOUD_HOST_SETUP_STEP_TIMEOUT_MS`（默认 600000）约束步骤总超时与轮询重试总预算；`CLOUD_HOST_SETUP_STALE_MS`（默认 1800000）保持既有操作单超时标记口径。轮询最大连续瞬态失败次数（默认 4）与退避序列作为实现层常量，不新增公开配置面。

## 7. 项目结构

本次不新增业务服务目录；模块落位（具体文件与改动清单由下游「实现方案」节点给出）：

```text
servers/agent-api/src/
├── config/          # 云容器销毁独立超时配置（环境变量解析与默认回落）
├── services/        # 云容器控制器客户端（独立超时/失败分类/告警）
│                    # 云容器终态回调（销毁前 containerId 快照传递）
│                    # 设置操作服务（原子重试 CAS / 单步更新 / 轮询容错减写）
│                    # GitHub 设置服务（唯一冲突映射）
│                    # 生命周期编排（startHarness 失败回滚后的 best-effort 清理补偿）
├── models/          # CloudHostSetupOperation 部分唯一索引声明（固定索引名）
└── migrations/      # 存量 RUNNING githubSetup 冲突收敛 + 幂等建索引（兼容 autoIndex=false）

docs/knowledges/domain/
└── 40-云资源与Harness/  # 上下文概览（销毁/终态/清理/并发口径）与聚合实体（索引/规则）
```

## 8. 测试策略

本节点只定义验证维度，测试矩阵、用例清单与执行编排由下游「实现方案」节点展开：

- **销毁超时与告警维度**：默认 180s 配置解析（缺省/非法/显式值）；销毁使用独立超时而其他请求仍为 30s；超时/网络/非 2xx/配置缺失均保持既有错误类型并产生脱敏结构化告警；告警字段不含 token/headers/body。
- **终态存储同步维度**：活跃宿主终态 CAS 后向存储对账显式传入销毁前 `containerId`；未就绪释放/跳过归档/归档中/归档终态各分支；重复终态回调幂等；无存储宿主不受影响。
- **设置操作并发维度**：并发 `retry` / `retryInstall` 单胜者且仅入队一次，败者提示「仅失败的操作可以重试」；步骤重置保留成功/跳过；GitHub 设置创建与重试唯一冲突映射既有文案；部分唯一索引声明/迁移幂等与存量冲突收敛；位置更新不同步骤并发互不覆盖、失败收尾不覆盖成功/跳过步骤。
- **轮询容错与减写维度**：单次/连续 ≤4 次瞬态错误（网络/超时/5xx/408/429）恢复后继续；连续超过上限失败且错误语义保持；非瞬态 4xx 立即失败；总步骤超时约束（含退避）；`running.workloadName` 未变化时不调用写库、变化时写一次、终态更新保持。
- **创建失败补偿维度**：`startHarness` 超时/网络失败触发退款与回滚后按 `hostId` 查询并销毁查到的容器；无容器静默结束；清理失败仅告警不改变主错误/退款；清理不阻塞/不无限重试、不触碰其他宿主。
- **回归维度**：云容器停止、终态、设置操作、工作负载安装既有单测与关键错误文案零回归；无 GraphQL/内部 REST 契约变化；日志 `no-console` 守卫通过；领域模型文档同步。

## 9. 非功能需求

### 9.1 性能

| 指标 | 目标 |
|---|---|
| 销毁请求等待 | 仅销毁路径最长等待 180s（可配）；其他内部请求保持 30s 快速失败 |
| 轮询写库次数 | `running.workloadName` 不变时为 0 次写库；仅在名称变化/步骤终态更新，显著低于原每轮写入 |
| 轮询重试开销 | 最多 4 次连续瞬态失败退避（约 1s/2s/4s/8s 量级），受 `stepTimeoutMs` 总预算约束，不无限延长 |
| 并发重试 | 单次 Mongo 条件更新裁决，无额外锁等待或长事务；唯一冲突快速失败返回 |
| 孤儿清理 | 复用一次按 `hostId` 查询 + 至多查到的少量容器销毁；best-effort 不阻塞创建失败响应，有界重试 |

### 9.2 安全

- 所有内部请求继续使用 `INTERNAL_API_TOKEN` Bearer 鉴权；不新增免鉴权内部端点或放宽校验。
- 销毁失败/清理/轮询告警仅输出白名单字段与脱敏错误摘要，不输出 token、Authorization 头、请求体、secrets、完整内部 URL；遵循 `contracts/observability.md` 与 pino 原生签名，`src` 与 migrations 禁止 `console`。
- 设置操作重试、GitHub 设置唯一性与孤儿清理不绕过 `actorFilter`、工作区只读拦截、租户/工作区作用域插件与宿主可见性校验；唯一索引只做互斥，不作为授权依据。
- 孤儿清理仅使用本次失败创建生成的 `cloudHostId` 查询与销毁，不跨用户/租户/容器扫描，不向用户回显内部清理细节。
- 唯一索引冲突映射为既有文案，不透传数据库原始错误/堆栈；步骤错误摘要继续脱敏并截断 512。

### 9.3 可观测性

- 新增日志统一由 `logger.child({ component })` 注入组件名（如 `cloud-controller-client`、`cloud-host`、`cloud-host-workload`、`cloud-host-github`），使用 `logger.<level>(obj, msg)` 固定短语，变量进字段、错误进 `err`。
- 关键事件与字段：
  - `destroy-container-failed`（warn）：`containerId`、`storageArchive`、`durationMs`、`failureKind`、`status?`、`code?`、`err`；
  - `start-harness-orphan-cleanup`（info/warn）：`cloudHostId`、`foundCount`、`destroyedCount`、`failedCount`、`err?`；
  - `poll-batch-transient-retry`（debug/warn）：`opId`、`containerId`、`stepKey`、`attempt`、`maxAttempts`、`delayMs`、`err`（控制频次，避免高频刷屏）；
  - `setup-operation-retry-conflict`（info/warn）：`opId`、`kind`、`reason`（concurrent_cas/duplicate_running）。
- 不逐条轮询或每次正常销毁开新 span；如需追踪只在操作入口/批次入口记录属性与耗时，高频查询保持轻量。
- 通过告警可区分：销毁超时/控制面不可用、清理补偿失败、轮询瞬态重试/耗尽、并发重试/唯一冲突；告警中不出现敏感值。

## 10. 验收标准

- [ ] `agent-api` `destroyContainer` 默认超时 180s，支持 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 配置（非法/缺省回落 180000）；其他内部请求默认超时仍为 30s。
- [ ] 销毁请求失败时记录脱敏结构化告警（含业务标识/耗时/失败类型，不含 token、headers、body），用户侧错误语义保持既有口径。
- [ ] `handleTerminalLocked` 在 CAS 前捕获 `previousContainerId` 并显式传递给 `syncStorageOnTerminal`，终态存储对账使用销毁前容器标识；重复终态回调幂等。
- [ ] `retry` / `retryInstall` 使用 `FAILED → RUNNING` 原子 CAS，并发调用仅允许一次成功并入队；失败方返回「仅失败的操作可以重试」。
- [ ] `cloud_host_setup_operations` 存在 `{controllerId:1, kind:1}` 部分唯一索引（仅 `kind='githubSetup' && status='RUNNING'`），模型声明与幂等迁移一致且兼容 `autoIndex=false`；存量冲突可平滑收敛；创建/重试冲突映射「该云容器正在执行 Github 项目设置」。
- [ ] `updateStep` / `fail` 按步骤 key 单步定位更新，不再整数组覆写；并发不同步骤更新不互相覆盖，成功/跳过步骤不被失败收尾覆盖。
- [ ] `pollBatch` 对网络/超时/5xx/408/429 等瞬态错误允许有限次连续退避重试（默认 4 次，成功清零，受步骤总超时约束），恢复后安装继续；非瞬态 4xx 立即失败；连续超限按既有不可用口径失败。
- [ ] `pollBatch` 仅在 `running.workloadName` 变化时调用 `updateStep` 写库，无状态变化不重复写库。
- [ ] `startHarness` 因网络/超时失败走回滚退款时，按 `hostId` 触发 best-effort 容器查找与幂等销毁清理；无容器静默结束；清理失败记录脱敏告警且不改变创建失败提示与退款结果、不阻塞响应。
- [ ] 无 GraphQL schema、内部 REST 契约、状态机、权限、计费口径、既有错误文案与前端页面变更；存量数据经幂等迁移升级。
- [ ] 领域模型文档已同步（40 上下文概览与聚合实体）；现有与新增测试通过；任务拆解、测试矩阵与上线单由后续「实现方案」节点补齐。

## 11. 相关文档

- [关联 PRD：云容器销毁超时、终态存储联动与设置操作并发稳定性优化](../../product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md)
- [关联 Issue：Deliay/z-agent-gear#845](https://github.com/Deliay/z-agent-gear/issues/845)（关联汇总 Issue：#843）
- [Cloud Controller WS 与内部 REST 契约](../../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../../contracts/observability.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [工程文档规范](../AGENTS.md)
- [通用开发规范](../common-rules.md)
- [后端开发规范](../backend-rules.md)
- [UI/UX 设计规范](../ui-ux-standards.md)
