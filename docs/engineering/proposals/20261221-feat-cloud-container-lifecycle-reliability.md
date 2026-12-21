---
description: 云容器生命周期回调 Outbox 可靠投递与对账兜底、agent-api Redis 分布式锁与后台巡检单飞、超大 Service 拆分与内部 HTTP 客户端统一的技术设计
type: Permanent
tags: [云容器, Outbox, Redis, 分布式锁, 重构, 可观测性]
---

# 云容器生命周期可靠性与多副本协同优化 - 技术提案

**功能名称**：云容器生命周期可靠性与多副本协同优化
**关联 PRD**：[20261221-cloud-container-lifecycle-reliability.md](../../product/draft/20261221-cloud-container-lifecycle-reliability.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-21
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#853](https://github.com/Deliay/z-agent-gear/issues/853)（关联汇总 Issue：#843）
**feat-branch**：`feature/20261221-cloud-container-lifecycle-reliability`
**目标分支**：`main`
**领域模型影响**：`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（新增 CloudCallbackOutbox 生命周期回调待投递聚合、中间态云容器定期对账与多副本协同口径）、`docs/knowledges/domain/70-模型网关/00-上下文概览.md`（运行期模型下发跨副本单飞与补跑口径）、`docs/knowledges/domain/80-计费与计量/00-上下文概览.md`（生命周期回调 Outbox 与计费 Outbox 边界说明）、`docs/knowledges/domain/01-通用语言-术语表.md`（CloudCallbackOutbox 术语）、`docs/knowledges/domain/02-上下文地图.md`（集成方式、Redis 分布式锁键与共享数据补充）、`docs/knowledges/domain/00-领域模型库-索引.md`（40 上下文描述更新）；不新增限界上下文，不改变现有 CloudHost / CloudContainer / CloudStorage 聚合字段、状态机与权限。

## 1. 概述

### 1.1 背景

`cloud-controller` 与 `agent-api`、`admin-api` 之间的云容器生命周期回调目前存在可靠性与多副本两方面的结构性缺口，同时多个核心 Service 长期膨胀、内部 HTTP 客户端存在重复实现：

1. **生命周期回调没有持久化队列**：`cloud-controller` 的 `onReady` / `onDestroyed` 钩子在容器首次 `online` 与终态时触发，计费事件已通过持久化 `BillingOutbox` 投递，但 `notifyReady`、`notifyTerminal` 与 `revokeByHost` 仅依赖 `retryHarnessCallback`（`[0,250,1000,3000]ms` 退避，叠加 `ContainerService.emitHook` 的 3 次钩子重试）做进程内短重试，总窗口约 13 秒。若 `agent-api` 或 `admin-api` 滚动发布/短暂不可达超过该窗口，回调永久丢失：
   - `CloudHost` 停在 `STARTING`，无法进入 `RUNNING`、默认会话不创建；
   - `CloudHost` 停在 `STOPPING` / 终态未收口，退款、会话结束、存储联动与模型 Key 撤销不完整。
2. **agent-api 的互斥与后台任务假设单副本**：
   - `CloudHostService` 的 `hostMutex` / `userMutex` 使用进程内 `KeyedMutex`，多副本下同一云容器的停止、删除、`handleReady`、`handleTerminal` 不互斥，同一用户并发创建也不串行；
   - `cloud-host-model-push` 的 `globalModelRefresh` 使用模块级布尔变量做进程内 single-flight，多副本并发触发会导致多份全量扇出；
   - `cloud-storage-service` 的 `scheduleCloudStorageReconcile` 在每个副本各自启动定时器，多副本会重复执行 `reconcileARCHIVING` / `reconcileRESTORING`。
3. **超大 Service 与重复客户端实现**：
   - `agent-api` 的 `cloud-storage-service.ts`（约 1,846 行）、`cloud-host-service.ts`（约 1,435 行）与 `cloud-controller` 的 `storage-service.ts`（约 2,045 行）职责混杂，修改影响面大；
   - `agent-api` 的 `CloudControllerClient` 中 `request()` 与 `requestWithError()` 重复实现超时、鉴权、请求头与响应解析，仅错误映射策略不同。

本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

### 1.2 目标

- **生命周期回调可靠投递**：为 `cloud-controller` 的云容器 `ready` / `terminal` 回调与管理服务 `revokeByHost` 回调引入持久化 Outbox 与租约投递，进程重启/目标服务短暂不可达后自动补投，最终收敛；重复投递由目标端既有幂等逻辑兜底。
- **状态对账兜底**：在 `agent-api` 增加对 `STARTING` / `STOPPING` 云容器的定期状态对账巡检，以只读镜像 `cloudcontainers` 的真实状态为依据，复用现有 `handleReady` / `handleTerminal` 幂等处理自动收敛，覆盖 Outbox 写入前进程崩溃、记录被隔离等极端缺口。
- **多副本协调**：基于现有 Redis 实例实现带安全释放与续租的分布式锁；将 `CloudHostService` 的 `hostMutex`（并同步覆盖同源的 `userMutex`）、模型下发 single-flight 与云存储对账定时巡检迁移到分布式协调，保证多副本无重复巡检与并发推送风暴。
- **职责清晰与统一实现**：按职责拆分三个超大 Service 并保持门面与对外行为不变；统一 `CloudControllerClient` 底层请求实现，保留各方法既有错误类型与错误语义。
- **零契约与行为回归**：不修改 GraphQL / OpenAPI / WebSocket / 内部 REST 契约，不改变状态机、权限、计费口径与错误文案；存量数据零迁移。

### 1.3 范围

**在范围内**

- `cloud-controller`：新增生命周期回调 Outbox 集合与投递器；`onReady` / `onDestroyed` 钩子改为写入 Outbox（计费 Outbox 语义不变）；纳入 `notifyReady`、`notifyTerminal`、`revokeByHost` 三类回调；Outbox 投递观测、启动恢复与停机排空。
- `agent-api`：`STARTING` / `STOPPING` 云容器定期状态对账巡检；Redis 分布式锁与分布式 keyed 互斥原语；`CloudHostService` 的 `hostMutex` / `userMutex`、`cloud-host-model-push` 的 single-flight、`scheduleCloudStorageReconcile` 的分布式化。
- `agent-api` 内部 Service 拆分：`cloud-storage-service.ts` → CRUD / Reconciler / Callbacks / Presenter + 门面；`cloud-host-service.ts` → Lifecycle / Callbacks / Presenter + 门面。
- `cloud-controller` 内部 Service 拆分：`storage-service.ts` → PVC 管理 / 容器归档 / 存储操作单 / 巡检 + 门面。
- `agent-api` 的 `CloudControllerClient` 统一 `request()` / `requestWithError()` 底层实现。
- 领域模型文档同步（`docs/knowledges/domain/40-云资源与Harness`、`70-模型网关`、`80-计费与计量`、`01-通用语言-术语表`、`02-上下文地图`、`00-领域模型库-索引`）。

**不在范围内**

- 任何 GraphQL schema、OpenAPI、WebSocket 消息、内部 REST 路径/请求/响应形态或错误码变更；不新增对外接口或管理后台操作。
- 云容器与云存储状态机、归属/权限规则、计费金额与退款规则、规格定价与账单口径变更。
- `cloud-controller` 存储归档/用量/复原回调的重试机制改造（其已有操作台账与 `callbackDeliveredAt` 巡检重投；本次仅保持现状）。
- `agent-api` 中其他领域（工作流、工作群组、会话、审批、OAuth 等）的 `KeyedMutex` 使用点迁移；本次仅迁移云容器互斥与模型下发/云存储巡检。
- 多 Redis 实例/跨地域的 Redlock 强一致仲裁、Redis 集群化改造；不引入新基础设施或新第三方依赖。
- 前端页面、文案、交互与任何用户可见行为变更。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph CC["cloud-controller（可多副本）"]
        HOOKS[ContainerService 生命周期钩子<br/>onReady / onDestroyed]
        BILL_OB[(billingoutbox<br/>既有计费 Outbox)]
        CB_OB[(cloudcallbackoutbox<br/>新增生命周期回调 Outbox)]
        CB_DISP[CallbackOutboxDispatcher<br/>租约认领 / 顺序投递 / 退避重试]
        CONTAINER_SVC[ContainerService<br/>生命周期状态机 / 模型下发执行]
        STORAGE_SVC[StorageService 门面<br/>PVC 管理 / 容器归档 / 存储操作单 / 巡检]
        HOOKS --> BILL_OB
        HOOKS --> CB_OB
        CB_OB --> CB_DISP
    end

    subgraph API["agent-api（多副本）"]
        CB_ROUTE[内部生命周期回调路由<br/>/internal/cloud-hosts/:id/ready|terminal]
        HOST_FACADE[CloudHostService 门面<br/>Lifecycle / Callbacks / Presenter]
        HOST_REC[CloudHostReconciler<br/>STARTING/STOPPING 定期对账]
        STORAGE_FACADE[CloudStorageService 门面<br/>CRUD / Callbacks / Reconciler / Presenter]
        PUSH[cloud-host-model-push<br/>分布式 single-flight + 待补跑标记]
        LOCK[DistributedLock / DistributedKeyedMutex]
        REDIS[(Redis<br/>分布式锁 / 待补跑标记)]
        CB_ROUTE --> HOST_FACADE
        HOST_REC --> HOST_FACADE
        HOST_FACADE --> LOCK
        HOST_REC --> LOCK
        STORAGE_FACADE --> LOCK
        PUSH --> LOCK
        LOCK --> REDIS
    end

    subgraph ADMIN["admin-api"]
        REVOKE[POST /internal/billing/api-keys/revoke-by-host]
    end

    subgraph DB["MongoDB"]
        CH[(cloudhosts)]
        CCON[(cloudcontainers<br/>agent-api 只读镜像)]
        CS[(cloudstorages)]
    end

    CB_DISP -->|ready / terminal| CB_ROUTE
    CB_DISP -->|revoke-by-host| REVOKE
    HOST_FACADE --> CH
    HOST_REC --> CH
    HOST_REC --> CCON
    STORAGE_FACADE --> CS
    PUSH -->|POST /internal/containers/:id/harness-models| CONTAINER_SVC
    CONTAINER_SVC --> CCON
    STORAGE_SVC --> CCON
```

核心原则：

- **Outbox 负责「不丢」、对账负责「自愈」**：Outbox 持久化保证正常生命周期事件不因目标服务短暂不可达或进程重启丢失；对账以真实容器状态为证据覆盖极端遗漏，两者复用同一幂等状态处理，不引入第二套状态机。
- **幂等与 CAS 仍是最终正确性边界**：Redis 分布式锁解决多副本串行化与去重；锁失效、租约过期或降级为进程内锁时，Mongo CAS、唯一索引与目标端幂等处理仍保证不产生不可逆错误。
- **重构保持门面**：拆分后的 Service 保留原类名/单例/导出方法与错误类作为门面与契约边界，调用方与既有测试无需感知内部模块重排。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 云容器控制器 | Node.js 24+、TypeScript（strict）、Express 5、Mongoose、Socket.IO | 沿用；新增 Outbox 模型与投递器 |
| 核心 API | Node.js 24+、TypeScript（strict）、Express 5、GraphQL Yoga、Mongoose、ioredis | 沿用；新增分布式锁原语与对账巡检 |
| 数据库 | MongoDB | 新增 `cloudcallbackoutbox` 集合；其余集合零结构变更 |
| 缓存/协调 | Redis（ioredis，现有 `getRedisClient` 实例） | 新增分布式锁与单飞/待补跑键；不改变现有缓存键语义 |
| 内部通信 | HTTP（Bearer `INTERNAL_API_TOKEN`） | 复用现有 `/internal/*` 端点；不新增端点、不改协议 |
| 可观测性 | pino 结构化日志 + OpenTelemetry | 新增投递/锁/对账结构化日志与指标；不逐条开高频 span |

### 2.3 模块划分

```mermaid
graph LR
    subgraph AgentAPI["agent-api"]
        HC[CloudHostService 门面] --> HL[Lifecycle<br/>create/stop/delete/upgrade/query]
        HC --> HCb[Callbacks<br/>handleReady/handleTerminal/收尾]
        HC --> HP[Presenter<br/>展示映射/错误映射]
        HC --> DL[DistributedKeyedMutex]
        HCB[CallbackOutbox 投递] -.HTTP.-> HCb
        REC[CloudHostReconciler] --> HCb
        REC --> DL
        CS[CloudStorageService 门面] --> CRUD[CRUD / 状态流转]
        CS --> CCB[Callbacks]
        CS --> CREC[Reconciler]
        CS --> CP[Presenter]
        CREC --> CCB
        PUSH[模型下发] --> DL
        SCHED[云存储对账定时器] --> CREC
        SCHED --> DL
        CCC[CloudControllerClient<br/>统一 HTTP 核心] --> HL
        CCC --> CRUD
    end

    subgraph CloudController["cloud-controller"]
        SS[StorageService 门面] --> PVC[PVC 管理]
        SS --> CA[容器归档]
        SS --> SOP[存储操作单]
        SS --> SREC[巡检]
        SREC --> CA
        SREC --> SOP
        OUTBOX[CallbackOutboxDispatcher] --> CLIENTS[AgentApiClient / AdminBillingClient<br/>单次请求与状态分类]
    end
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 生命周期回调 Outbox 模型与仓储 | 持久化待投递的 `ready` / `terminal` / `revokeByHost` 事项，按 `eventId` 幂等入队 | 新集合、`eventId` 唯一索引、租约认领、排序查询 |
| CallbackOutboxDispatcher | 轮询认领待投递事项、按云容器顺序投递、失败退避重试与死信隔离 | 原子租约、每主机顺序屏障、重试分类、启动恢复/停机排空 |
| AgentApiClient / AdminBillingClient 扩展 | 为 Outbox 提供单次请求与可分类错误（状态码、是否可重试），存储回调重试沿用现状 | 保留既有超时/Bearer 鉴权与不泄露敏感信息口径 |
| CloudHostReconciler | 周期扫描 `STARTING` / `STOPPING` 云容器，读取 `cloudcontainers` 真实状态并复用回调处理收敛 | 分布式巡检锁、阈值过滤、批次限流、证据驱动、失败隔离 |
| DistributedLock / DistributedKeyedMutex | `SET NX PX` 获取、随机 token 安全释放、租约续租、等待超时与降级策略 | 单 key 锁、Lua compare-and-del/pexpire、本地队列 + 跨副本互斥 |
| 模型下发协调 | 全局/租户模型下发跨副本 single-flight 与待补跑合并 | 非阻塞获取、待补跑标记原子释放检查、租约续租 |
| 云存储对账调度 | 多副本下每轮仅一个副本执行 `reconcileARCHIVING` + `reconcileRESTORING` | 非阻塞获取巡检锁、执行期续租、Redis 不可用跳过 |
| CloudHostService 门面 | 保留原公共方法与错误语义，组合 Lifecycle / Callbacks / Presenter | 注入共享分布式 keyed 互斥与依赖 |
| CloudStorageService 门面 | 保留原公共方法与导出工具，组合 CRUD / Callbacks / Reconciler / Presenter | 门面转发、依赖单向、避免循环依赖 |
| StorageService 门面 | 保留原公共方法与错误类型，组合 PVC 管理 / 容器归档 / 存储操作单 / 巡检 | 共享 K8s Job 清单/回调重试/日志解析辅助；原有幂等与超时语义不变 |
| CloudControllerClient | 统一超时、鉴权、请求头与 JSON 解析底层，按方法保留错误映射策略 | 单一 HTTP 核心 + 错误映射模式（不可用 / 保留状态码与错误码） |

## 3. API 契约设计

### 3.1 对外契约

**无变更**：本次不修改任何 `contracts/` 下的 GraphQL schema、OpenAPI、WebSocket 协议，也不修改任何 `/internal/*` 请求/响应路径与字段形态。受影响链路继续使用现有契约：

| 契约 / 端点 | 方向 | 语义（保持不变） |
|---|---|---|
| `POST /internal/cloud-hosts/:hostId/ready` | cloud-controller → agent-api | Bearer `INTERNAL_API_TOKEN`；幂等；`STARTING → RUNNING` 并按规则创建默认会话；未知/已软删主机 `404 NOT_FOUND`；内部异常 `500 INTERNAL_ERROR`；成功返回映射后的云容器 |
| `POST /internal/cloud-hosts/:hostId/terminal` | cloud-controller → agent-api | Bearer `INTERNAL_API_TOKEN`；body `{ status: 'stopped' \| 'failed', reason?, storage? }`；幂等；终态收口（状态、退款、会话、存储联动、撤销 Key）；body 非法 `400 INVALID_BODY`；未知主机 `404`；内部异常 `500` |
| `POST /internal/billing/api-keys/revoke-by-host` | cloud-controller → admin-api | Bearer `INTERNAL_API_TOKEN`；body `{ cloudHostId }`；按宿主幂等撤销全部 active 运行专用模型 Key；非法 ID `400`；成功幂等 |

### 3.2 内部接口与投递语义

Outbox 投递器复用上述既有端点，不新增内部接口。客户端基于既有 HTTP 响应分类可重试性（不改变服务端协议）：

| 观测结果 | 分类 | 处理 |
|---|---|---|
| `2xx` | 成功 | 标记 `delivered=true`、清空租约与 `lastError` |
| 网络错误、超时、`5xx`、`408`、`429` | 可重试失败 | 释放租约、`attempts+1`、按指数退避写 `nextAttemptAt`；达到最大尝试次数置 `failed=true` 隔离并告警 |
| `400`、`401`、`403`、`404`、其它非 `408/429` 的 `4xx` | 不可重试失败 | 直接置 `failed=true` 隔离并记录 `lastError` 与错误日志，不阻塞同主机/其他主机可投递事项 |
| 读取/解析响应异常 | 可重试失败 | 按传输失败处理（保守重试，避免误隔离） |

投递语义：

- **At-least-once**：同一事项可能因租约过期或目标端超时重试而被重复处理；目标端既有 `handleReady` / `handleTerminal` / `revokeByHost` 幂等处理是该语义成立的前提，不新增去重表。
- **按 `(target, hostId)` 顺序屏障**：顺序屏障只作用于同一目标服务、同一 `hostId` 的事项：对 `target='agent-api'` 的生命周期回调按 `ready → terminal` 顺序投递；对 `target='admin-api'` 的 `billing.revoke-by-host` 独立投递、不设顺序屏障，绝不被 `agent-api` 侧的重试阻塞，满足 PRD「凭据撤销与终态状态回执独立投递、互不阻塞」要求。同一 `(target, hostId)` 内的确定性顺序为 `(createdAt 升序, 事件优先级 ready 先于 terminal, _id 升序)`，覆盖同毫秒连续入队场景（即便乱序，目标端也已幂等安全，顺序屏障用于保持副作用可预期）。
- **快照语义**：`terminal` 的 `status` / `reason` / `storage` 在钩子执行时按现有逻辑组装后写入 Outbox `payload`，补投时直接使用快照，不重新读取可能已变化的容器字段。
- **鉴权与多租户边界**：内部端点仍以 `INTERNAL_API_TOKEN` 认证；Outbox 只由 `cloud-controller` 写入，目标服务按 `hostId` 处理，不新增用户可访问路径，不涉及任何用户 token；对账巡检为平台系统任务，跨租户查询时显式清空工作区 ALS 上下文（与模型下发一致），但只通过既有内部处理函数（`findRawHost` 无 actorFilter）操作，不向用户暴露跨租户数据。
- **错误码**：无新增公开错误码。分布式互斥等待超时映射到各调用方既有错误路径（用户操作沿用现有 GraphQL 错误文案，回调端点由 Outbox 重试）；Redis 不可用降级只影响协调精度，不新增对外错误。

### 3.3 事件与错误码

- **无新增领域事件、MQ 事件或 WebSocket 消息**。`cloudcallbackoutbox` 是服务内部可靠投递记录，不是对外领域事件；与 `billingoutbox` 相互独立。
- **无新增 GraphQL/REST 错误码与文案**；新增的锁等待超时/租约丢失为内部异常类型，在调用方映射为既有错误文案或记录降级日志。
- 新增结构化日志事件（仅日志字段，不是契约事件）：
  - `callback-outbox`：`enqueue-failed`、`deliver-failed`（含 `eventType`/`hostId`/`containerId`/`attempts`/`err`）、`dead-letter`、`relay-tick-failed`、`backlog-alert`；
  - `distributed-lock`：`acquire-timeout`、`backend-unavailable`、`lease-renew-failed`、`lease-lost`、`fallback-local`；
  - `cloud-host-reconcile`：`tick-failed`、`host-reconciled`（`fromStatus`/`toStatus`/`evidence`）、`host-reconcile-failed`、`skipped-no-evidence`。

## 4. 数据模型

### 4.1 数据库设计

#### 集合：`cloudcallbackoutbox`（新增，`cloud-controller` 独占写）

生命周期回调待投递事项（Outbox）。与 `billingoutbox` 分开建模：后者面向 RabbitMQ 计费事件、多服务共享 schema；本集合仅服务 `cloud-controller → agent-api/admin-api` 的 HTTP 回调，字段、排序与重试语义独立且单一写方。

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `eventId` | String | 必填，唯一 | 幂等键，规则见下 |
| `target` | String | 必填 | `agent-api` / `admin-api` |
| `eventType` | String | 必填 | `cloud-host.ready` / `cloud-host.terminal` / `billing.revoke-by-host` |
| `hostId` | String | 必填 | 云容器 ID |
| `containerId` | String | 必填 | 容器运行时实例 ID（随事件产生时快照） |
| `payload` | Mixed | 必填 | `ready`: `{}`；`terminal`: `{ status, reason?, storage? }`；`revoke-by-host`: `{ cloudHostId }`；不包含任何凭据/请求头 |
| `delivered` | Boolean | 默认 `false` | 是否已投递成功 |
| `deliveredAt` | Date | 默认 `null` | 投递成功时间；TTL 清理依据 |
| `attempts` | Number | 默认 `0` | 已失败尝试次数 |
| `nextAttemptAt` | Date | 默认 `createdAt` | 下一次允许投递时间（退避计算） |
| `lastError` | String | 默认 `null` | 最近一次失败摘要（截断，不含敏感信息） |
| `claimedAt` | Date | 默认 `null` | 原子认领租约开始时间；多副本下仅认领成功者投递 |
| `claimedBy` | String | 默认 `null` | 认领者标识（实例 ID） |
| `failed` | Boolean | 默认 `false` | 死信隔离标记（不可重试 4xx 或达到最大尝试次数） |
| `createdAt` | Date | 默认 `Date.now` | 入队时间；与 `eventType` 事件优先级（`ready` 先于 `terminal`）、`_id` 共同决定同 `(target, hostId)` 确定性投递顺序 |

`eventId` 规则（同一容器同一事件只入队一次）：

- `cloud-host.ready:<hostId>:<containerId>`
- `cloud-host.terminal:<hostId>:<containerId>`
- `billing.revoke-by-host:<hostId>:<containerId>`

索引：

- `uniq_cloud_callback_event`：`{eventId: 1}`，unique；入队依赖唯一索引去重（重复入队忽略 11000），启动时 `syncIndexes` 失败 fail-fast（与 `BillingOutbox` 同口径）。
- `cloud_callback_claim`：`{delivered: 1, failed: 1, nextAttemptAt: 1, createdAt: 1}`，支撑认领到期且未投递/未隔离的记录。
- `cloud_callback_target_host_order`：`{target: 1, hostId: 1, delivered: 1, failed: 1, createdAt: 1}`，支撑同 `(target, hostId)` 未投递且未隔离前序检查（`admin-api` 目标不参与 `agent-api` 顺序屏障）。
- `cloud_callback_delivered_ttl`：`{deliveredAt: 1}`，TTL 保留 30 天（仅用于清理已投递留存；`deliveredAt` 为 `null` 的文档不会被清理，待投递/死信记录持续保留供排查）。

不变量：

- 业务钩子先完成容器状态 CAS，再入队 Outbox；同一事件重复入队幂等忽略；`payload` 为事件产生时快照。
- 投递成功只允许 `delivered: false → true` 且清空认领；死信记录不自动删除、不参与后续认领，保留 `lastError` 与 `attempts` 供告警排查。
- 不新增/不修改任何现有集合字段与索引；`cloudcontainers` 仍由 `cloud-controller` 独占写，`agent-api` 只读镜像（对账读取 `status`/`exitReason`/`mustFailure`/存储归档快照字段）。

### 4.2 缓存 / 协调设计

#### Redis 分布式锁与单飞键

所有键使用统一前缀 `agent-api:lock:`，值为随机 token（每次获取生成），只保存协调元数据，不保存用户数据或凭据。

| 键 | 用途 | 获取方式 | 租约 / 续租 | 竞争/不可用语义 |
|---|---|---|---|---|
| `agent-api:lock:cloud-host:host:<hostId>` | 同一云容器生命周期串行（stop/delete/handleReady/handleTerminal/对账） | 等待获取（有界） | TTL 30s，持有期间每 10s 续租 | 等待超时：用户操作走既有错误；回调返回失败由 Outbox 重试；对账跳过该主机 |
| `agent-api:lock:cloud-host:user:<userId>` | 同一用户创建云容器串行 | 等待获取（有界） | TTL 30s，持有期间续租 | 等待超时按既有创建失败路径返回 |
| `agent-api:lock:model-refresh:global` | 全局模型配置刷新 single-flight | 非阻塞原子 Lua `tryAcquireOrMarkPending` | TTL 30s，持有期间续租 | 锁存在时同脚本写 pending 返回 `MARKED_PENDING`，不重复扇出 |
| `agent-api:lock:model-refresh:tenant:<tenantId>` | 租户模型配置刷新 single-flight | 非阻塞原子 Lua `tryAcquireOrMarkPending` | TTL 30s，持有期间续租 | 同上，按租户维度合并 |
| `agent-api:model-refresh:pending:global` / `...:pending:tenant:<tenantId>` | 轮次进行中到达的新触发待补跑标记 | 由锁获取 Lua 在同一脚本内 `SET EX`（默认 300s）；新获锁时清旧标记 | 轮次结束时由持有者用释放 Lua 原子检查清理 | `releaseOrContinue` 同一脚本判定，保证获取/释放两侧均无丢唤醒窗口 |
| `agent-api:lock:cloud-storage-reconcile` | 云存储超时巡检单轮独占 | 非阻塞尝试 | TTL 60s，执行期间每 20s 续租 | 已有副本执行：跳过本轮（debug 日志）；Redis 不可用：跳过本轮并 `warn`，下轮重试 |
| `agent-api:lock:cloud-host-reconcile` | 云容器中间态对账单轮独占 | 非阻塞尝试 | TTL 60s，执行期间每 20s 续租 | 已有副本执行：跳过本轮；Redis 不可用：跳过本轮并 `warn` |

#### 锁原语设计

```mermaid
sequenceDiagram
    participant A as agent-api 副本 A
    participant R as Redis
    participant B as agent-api 副本 B

    A->>A: 生成随机 token，本地按 key 排队（保留非可重入检测）
    A->>R: SET lockKey token NX PX ttlMs
    alt 获取成功
        R-->>A: OK
        loop 持有期间（每 TTL/3）
            A->>R: Lua: token 匹配则 PEXPIRE 续租
            R-->>A: 续租结果（失败计数并告警）
        end
        A->>A: 执行业务
        A->>R: Lua: token 匹配则 DEL（安全释放）
        R-->>A: 0/1
    else 已被占用
        R-->>A: nil
        A->>A: 有界等待（退避+抖动）直到获取成功或超时
    end
    B->>R: SET lockKey tokenB NX PX ttlMs
    R-->>B: nil（等待/跳过，不会覆盖 A 的锁）
```

- **获取**：`SET key token NX PX ttlMs`；本地 `KeyedMutex` 先按 key 排队（同进程先串行、保留原有 `AsyncLocalStorage` 非可重入报错语义），再争用 Redis 跨副本锁，降低同进程对 Redis 的无效轮询。模型刷新单飞键不使用两步 `SET NX` + 写 pending，而使用下文专用原子脚本 `tryAcquireOrMarkPending`。
- **安全释放**：Lua 比较 `GET key == token` 才 `DEL`，绝不删除其他副本持有的锁。
- **续租**：持有期间按 TTL/3 心跳执行 Lua compare-and-`PEXPIRE`；续租失败记录 `lease-renew-failed`，若租约已丢失记录 `lease-lost`。业务写入仍以 Mongo CAS/幂等为正确性边界，不因丢锁做破坏性回滚。
- **等待有界**：等待截止时间 + 退避抖动；超时抛内部 `LockAcquireTimeoutError`，由调用方映射既有错误语义，不无限挂起。
- **模型刷新获取/释放双侧原子脚本**：
  - 获取侧单条原子 Lua `tryAcquireOrMarkPending`：若 `lockKey` 不存在则 `SET lockKey token PX ttl` 并清理旧 `pendingKey` 返回 `ACQUIRED`；若 `lockKey` 已存在则在**同一脚本内** `SET pendingKey 1 EX 300` 返回 `MARKED_PENDING`，调用方据此立即返回不扇出。
  - 释放侧单条原子 Lua `releaseOrContinue`：在锁值仍属于本持有者时检查 `pendingKey`：存在则删除 pending 并**保持锁**返回 `CONTINUE` 进入补跑轮；不存在则删除锁返回 `RELEASED`。
  - 获取侧与释放侧共同闭合两类丢唤醒竞态：「获取 `SET NX` 失败后、写 pending 前持有者已释放」（由获取单脚本消除）与「持有者检查无 pending 后、新触发写 pending 前锁已删除」（由释放单脚本消除）。
- **降级策略**：
  - 云容器/用户互斥与模型下发：Redis 连接/命令失败时回退到进程内 `KeyedMutex` / 进程内 single-flight，记录 `backend-unavailable` + `fallback-local` 告警与计数；保证用户操作与推送可用，Mongo CAS 与幂等兜底正确性。
  - 后台巡检（云存储对账、中间态对账）：Redis 不可用时跳过本轮并记录 `warn`，避免多副本同时重复巡检；Redis 恢复后下一周期继续。
  - Redis 客户端沿用现有 `getRedisClient()` 单例，不新增连接池或依赖。

## 5. 技术设计（设计层）

### 5.1 核心流程

#### 5.1.1 生命周期回调可靠投递

```mermaid
sequenceDiagram
    participant CS as ContainerService
    participant BI as BillingEventPublisher
    participant OB as CallbackOutbox
    participant D as CallbackOutboxDispatcher
    participant AG as agent-api 回调端点
    participant AD as admin-api 撤销端点

    CS->>CS: 容器状态 CAS 迁移（首次 online / 终态）
    CS->>BI: 写入 billingoutbox（既有逻辑）
    CS->>OB: 入队 ready / terminal / revokeByHost（eventId 幂等）
    Note over CS,OB: 任一入队失败由既有钩子重试；仍失败由 agent-api 对账兜底
    loop 投递轮询（默认 2s，每副本运行，租约互斥）
        D->>OB: 原子认领到期且未投递/未隔离记录（按 createdAt）
        OB-->>D: 租约记录（claimedAt/claimedBy）
        D->>D: 同 (target, hostId) 前序未投递检查与顺序屏障<br/>admin-api 独立投递不阻塞
        alt ready / terminal
            D->>AG: POST /internal/cloud-hosts/:hostId/ready|terminal
            AG-->>D: 2xx / 4xx / 5xx / timeout
        else revoke-by-host
            D->>AD: POST /internal/billing/api-keys/revoke-by-host
            AD-->>D: 2xx / 4xx / 5xx / timeout
        end
        alt 成功
            D->>OB: delivered=true, deliveredAt=now, 清空认领
        else 可重试
            D->>OB: attempts+1, nextAttemptAt=退避时刻, 清空认领
        else 不可重试或达上限
            D->>OB: failed=true, lastError 记录, 告警日志
        end
    end
```

设计要点：

1. **钩子改造保持解耦**：`onReady` / `onDestroyed` 中计费入队、`ready` / `terminal` 回调入队、`revokeByHost` 入队分别独立 `try/catch`，各自失败只影响自身并由现有钩子重试与日志告警；计费入队语义与失败抛出规则保持现状。目标客户端未配置（`AGENT_API_URL` / `ADMIN_API_URL` 为空）时沿用现状 no-op 语义：对应事项不入队（避免本地/测试环境持续堆积或产生死信告警），启动告警日志保持不变。
2. **单次请求替代嵌套短重试**：生命周期回调不再使用 `retryHarnessCallback` 的进程内多次重试；客户端对 Outbox 投递只发送单次请求并返回可分类结果（状态码/超时/网络错误），把重试与退避收敛到 Outbox 一处，避免「外层钩子重试 × 内层退避」放大调用次数。
3. **按 `(target, hostId)` 顺序屏障**：仅对 `target='agent-api'` 的生命周期回调施加顺序屏障；`target='admin-api'` 的 `billing.revoke-by-host` 独立投递，不受 `agent-api` 侧重试或退避阻塞。屏障判定：同 `(target, hostId)` 下存在更早的未投递且未隔离记录（`delivered=false, failed=false`），排序比较 `(createdAt, 事件优先级 ready<terminal, _id)`，覆盖同毫秒入队。命中屏障时释放当前认领并将当前记录 `nextAttemptAt` 对齐到前序记录的 `nextAttemptAt`（不早于当前时刻），避免前序处于长退避（如 30s）时后序每轮 2s 重复被认领/释放并占满每轮 `limit=50` 配额导致其他主机饥饿。多副本下不同副本可能同时认领同目标同主机相邻记录，屏障检查 + 目标端幂等共同保证结果正确。
4. **退避与死信**：默认可重试退避 `base=1s`、指数增长、上限 `60s`、附加 ±20% 抖动；默认最大尝试 `60` 次；达到上限或不可重试 4xx 置 `failed=true` 并输出 `error` 日志。死信不阻塞其他记录；可观测指标包含待投递数、最老待投递年龄、死信数。
5. **启动恢复与停机排空**：`cloud-controller` 启动完成 DB 连接与迁移后执行 `CloudCallbackOutbox.syncIndexes()`（失败 fail-fast，保证 `eventId` 唯一索引可用），再启动投递器；停机时停止定时器并等待在途投递完成（有超时上界），未完成记录保持租约到期后可被后续实例认领。存量历史中间态主机由 `agent-api` 对账兜底，无需数据迁移。
6. **观测告警**：按轮聚合日志（待投递数量、最老年龄、成功/失败数），单条失败 `warn`、死信 `error`；不逐条对高频成功投递打 `info`。告警建议：待投递最老年龄超过阈值（如 2 分钟）或死信数 > 0。
7. **配置项**：`CLOUD_CALLBACK_POLL_INTERVAL_MS`（默认 2000）、`CLOUD_CALLBACK_LEASE_MS`（默认 30000）、`CLOUD_CALLBACK_MAX_ATTEMPTS`（默认 60）、`CLOUD_CALLBACK_BACKOFF_MAX_MS`（默认 60000），均为正整数校验，缺省走默认值。

#### 5.1.2 中间态云容器定期状态对账

```mermaid
flowchart TD
    A[周期触发（默认 60s）] --> B{尝试获取对账巡检锁}
    B -->|未获取或Redis不可用| C[跳过本轮并记录 debug/warn]
    B -->|获取成功| D[清空工作区上下文查询候选<br/>status∈STARTING/STOPPING 且 containerId 非空<br/>超过陈旧阈值, 批次上限]
    D --> E[按 containerId 批量读取 cloudcontainers 只读镜像]
    E --> F[逐台受控并发处理, 单台失败隔离]
    F --> G{云容器当前状态}
    G -->|STARTING 且实例 online| H[调用 handleReady 收敛 RUNNING]
    G -->|STARTING 且实例已收口终态 exited/failed| I[exited→stopped, failed/mustFailure→failed<br/>组装存储快照后调用 handleTerminal]
    G -->|STOPPING 且实例已收口终态 exited/failed| I
    G -->|实例仍在启动/运行/销毁进行中 destroying 或证据不足| J[跳过并记录 debug/warn]
    H --> K[获取该云容器分布式互斥后执行幂等处理]
    I --> K
    K --> L[统计收敛结果, 释放对账锁]
    C --> L
    J --> L
```

设计要点：

1. **证据驱动，不猜状态**：仅当 `cloudcontainers` 只读镜像给出明确事实时才调用状态处理：
   - 就绪证据：`status='online'` → `handleReady`（仅 `STARTING` 云容器）。
   - 终态收敛证据严格限定为**已收口终态 `exited` 与 `failed`**：`exited` 且非 `mustFailure` → `stopped`；`failed` 或 `mustFailure=true` → `failed`（与 `harnessTerminalStatus` 口径一致）。
   - **`destroying` 不是对账可收口终态**：它是「销毁进行中」瞬态（可能处于优雅停机期、K8s Job 删除中或等待 `reclaimResidualJob` 回收），此时旧 Pod 可能仍在读写源卷、归档尚未开始（`storageArchiveStatus=null`、`onDestroyed` 未触发）。若据此调用 `handleTerminal` 会因 `archiveStatus=null` 提前 `releaseStorage` 解除存储占用，带来并发挂载/数据损坏风险；因此对账本轮跳过 `destroying`（若长时间停留可打 `warn` 便于观测），等待 `cloud-controller` 的 `destroy` / `reclaimResidualJob` 完成 `destroying → exited` 后由 Outbox 或下一轮对账以 `exited` 证据收敛。
   - 实例仍在 `creating` / `connecting` / `initializing`、`online`（对 `STOPPING` 云容器仍在运行）或容器镜像记录缺失时不改状态，只记录告警（`skipped-no-evidence`）。
2. **复用既有处理**：对账不直接写 `cloudhosts`；调用 `CloudHostService.handleReady` / `handleTerminal`，沿用其分布式互斥、CAS、默认会话、退款、存储联动、会话结束与 Key 撤销逻辑；终态 `storage` 快照由镜像的 `storageId` / `storageArchiveStatus` / `storageArchiveId` / `storageArchiveSkipped` 经 `buildTerminalStorageState` 同口径组装。
3. **候选过滤与批次**：`status ∈ {STARTING, STOPPING}`、`deletedAt: null`、`containerId != null`、`updatedAt <= now - CLOUD_HOST_RECONCILE_AFTER_MS`（默认 120s，覆盖正常回调与 Outbox 首轮投递窗口），按更新时间升序 `limit 50`，单台受控并发（与模型下发相同的并发上限思路，如 ≤5），单台失败继续其他主机。**`containerId: null` 窗口边界**：候选仅覆盖 `containerId` 已回写的云容器；若 `create()` 在 `startHarness` 成功之后、CAS 回写 `containerId` 之前进程崩溃，该行不会被对账扫到，此窗口仍由 `cloud-controller` Outbox 按 `hostId` 回调（容器记录携带 `hostId`）与既有创建回滚路径兜底。
4. **跨租户系统查询**：候选与镜像查询显式在 `runWithWorkspace(undefined)` 下执行，避免被请求级工作区上下文收窄；处理时仍只走内部回调语义，不暴露任何用户侧查询。
5. **周期与锁**：`CLOUD_HOST_RECONCILE_INTERVAL_MS` 默认 60000（`<=0` 可关闭，便于测试/运维止损），每个副本各自定时但通过 `agent-api:lock:cloud-host-reconcile` 保证每轮仅一个副本实际扫描；执行期间续租，单轮超过 TTL 时续租失败记录告警。Redis 不可用时跳过本轮。
6. **与 Outbox 关系**：两者互不依赖、可同时工作；Outbox 正常可达时对账不做任何写入（无证据或状态已收敛），极端遗漏时由对账兜底。`revokeByHost` 的兜底由 `handleTerminal` 既有 `billingClient.revokeApiKeysByHost` 与 `stop/delete` 路径共同覆盖。

#### 5.1.3 模型下发跨副本 single-flight

```mermaid
sequenceDiagram
    participant R1 as 副本 A（收到刷新）
    participant R2 as 副本 B（并发收到刷新）
    participant Redis as Redis
    participant H as 运行中云容器

    R1->>Redis: Lua tryAcquireOrMarkPending(global, tokenA, ttl, pendingKey)
    Redis-->>R1: ACQUIRED（锁不存在则建锁并清旧 pending）
    R2->>Redis: Lua tryAcquireOrMarkPending(global, tokenB, ttl, pendingKey)
    Redis-->>R2: MARKED_PENDING（锁已存在则同一脚本内写 pending 标记）
    R2-->>R2: 立即返回（不扇出，不阻塞 HTTP 请求）
    R1->>R1: 启动续租，按最新配置执行全量扇出（并发 ≤5，同工作区 Memo 等既有优化不变）
    R1->>R1: 本轮结束，Lua releaseOrContinue(tokenA, lockKey, pendingKey)
    alt pending 存在
        R1->>Redis: delete pending 并保持锁（返回 CONTINUE）
        R1->>R1: 进入下一轮，按最新配置再次扇出
    else 无 pending
        R1->>Redis: delete lock（返回 RELEASED）
    end
    R1->>H: 每台运行中云容器仍各自收到最新清单
```

设计要点：

1. **覆盖范围**：`applyGlobalModelRefresh` 使用 `model-refresh:global`；`pushModelProvisionForTenant` 使用 `model-refresh:tenant:<tenantId>`。同一轮扇出内既有优化（按 `resourceWorkspaceId` 复用 `ModelProvision`、活跃会话批量查询、并发上限 5、单台失败隔离、逐台送达）保持不变。
2. **合并与补跑语义**：保留原进程内 single-flight 的「同 tick 合并、轮次中新触发结束后补跑」语义并扩展到跨副本。获取侧使用**单条原子 Lua `tryAcquireOrMarkPending`**（锁不存在则建锁并清旧 pending 返回 `ACQUIRED`；锁存在则同一脚本内写 pending 返回 `MARKED_PENDING`），释放侧使用**单条原子 Lua `releaseOrContinue`**（token 匹配且 pending 存在则删 pending 并继续持有锁，否则删锁释放），双侧共同闭合「获取失败→写 pending」与「检查→释放」的丢唤醒竞态，不丢失最终配置。非持有者不阻塞 HTTP 请求直接返回；持有者续租并在轮次结束补跑或释放。持有者若中途丢锁，记录 `lease-lost`，当前轮可完成既有推送，后续触发重新竞争锁，不重复创建锁。
3. **降级**：Redis 不可用时回退到既有进程内 single-flight 并将触发队列收敛，记录 `warn` 与降级计数；推送为 best-effort，不回滚配置保存。
4. **取消/等待**：保持现有 `POST /internal/model-config/refresh` 202 与后台异步执行口径，不新增同步等待接口。

#### 5.1.4 云存储对账与云容器互斥的分布式化

- **云存储巡检**：`scheduleCloudStorageReconcile(intervalMs)` 保持默认 5 分钟与最短 60 秒下界、启动即跑首个 tick 与 `unref` 语义；每个副本仍运行轻量定时器，但 tick 先非阻塞获取 `agent-api:lock:cloud-storage-reconcile`：
  - 获取成功：启动续租，执行 `reconcileARCHIVING()` 再执行 `reconcileRESTORING()`（保持既有顺序与错误告警），结束后释放锁；
  - 未获取：记录 `debug` 跳过本轮；
  - Redis 不可用：跳过本轮并 `warn`，避免多副本重复；下一周期自动重试。
  - 单条对账本身仍依赖既有归档/复原回调幂等与 CAS，锁只避免多副本重复扫描与重复请求控制面。
- **云容器互斥**：`CloudHostService` 的 `hostMutex` 与 `userMutex` 由 `KeyedMutex` 替换为 `DistributedKeyedMutex`（键分别为 `cloud-host:host:<id>`、`cloud-host:user:<userId>`），内部先本地排队再争用 Redis 锁；`stop`、`delete`、`handleReady`、`handleTerminal` 以及 `CloudHostReconciler` 均经由同一分布式 keyed 互斥实现：
  - 用户操作（`stop` / `delete` / `create`）等待有界（如 30s），超时抛内部锁超时错误并映射到既有错误路径（如 stop/delete 沿用 `control plane unavailable`，不新增公开文案）；
  - 回调处理等待预算小于 `cloud-controller` 回调客户端超时（如 ≤4s），超时返回 500 让 Outbox 重试，避免长时间挂住 HTTP 连接；
  - 取消/停止等流程的 CAS 条件与幂等收尾保持原样；分布式锁是协调层，不是正确性唯一依赖。

#### 5.1.5 超大 Service 拆分与内部 HTTP 客户端统一

```mermaid
flowchart LR
    subgraph 拆分前
        M1[cloud-storage-service.ts<br/>CRUD+回调+对账+展示+报价+接线]
        M2[cloud-host-service.ts<br/>生命周期+回调+展示+错误映射+锁]
        M3[storage-service.ts<br/>PVC+容器归档+操作单+巡检+Job清单]
        C1[CloudControllerClient<br/>request + requestWithError 重复底层]
    end
    subgraph 拆分后
        F1[CloudStorageService 门面] --> N11[CRUD/状态流转]
        F1 --> N12[Callbacks]
        F1 --> N13[Reconciler]
        F1 --> N14[Presenter]
        F2[CloudHostService 门面] --> N21[Lifecycle]
        F2 --> N22[Callbacks]
        F2 --> N23[Presenter]
        F2 --> L[DistributedKeyedMutex]
        F3[StorageService 门面] --> N31[PVC 管理]
        F3 --> N32[容器归档]
        F3 --> N33[存储操作单]
        F3 --> N34[巡检]
        C2[CloudControllerClient] --> T[单一 HTTP 核心<br/>超时/鉴权/请求头/JSON 解析]
        T --> E1[不可用错误映射]
        T --> E2[详细错误映射]
    end
```

设计要点：

1. **保留门面与导出面**：
   - `CloudStorageService` 类与 `cloudStorageService` 单例继续作为门面，原有公共方法、导出常量/纯函数（如归档文件名校验、报价降级、GraphQL 错误转换、`scheduleCloudStorageReconcile`）保持可从原模块引用；内部委托给 CRUD / Callbacks / Reconciler / Presenter 模块，外部调用方与既有单测无需改导入。
   - `CloudHostService` 类与 `cloudHostService` 单例继续作为门面，公共方法不变，内部委托 Lifecycle / Callbacks / Presenter，共享分布式互斥与依赖；错误映射文案逐字保留。
   - `cloud-controller` 的 `StorageService` 类、导出错误类型/常量与单例接线保持原样，内部委托 PVC 管理 / 容器归档 / 存储操作单 / 巡检模块；`status-sync` 与内部 REST 路由调用面不变。
2. **依赖方向与循环规避**：各职责模块共享只读的数据契约/类型与纯工具；Callbacks 只做幂等状态收敛与展示映射，Reconciler 依赖 Callbacks 入口，CRUD/Lifecycle 不反向依赖 Reconciler；展示映射集中在 Presenter，避免各模块重复映射导致口径漂移。
3. **行为零回归约束**：拆分是移动代码与收窄职责，不改变任何 CAS 过滤条件、状态迁移、错误文案、幂等判定、重试退避、并发锁范围与日志事件；拆分前已有单测与契约测试全部继续通过，新增测试覆盖模块入口等价与关键副作用。
4. **CloudControllerClient 统一底层**：抽出单一私有请求核心负责：未配置 baseUrl/token 时抛 `CloudControllerUnavailableError`、Bearer 鉴权与 `Content-Type`、`AbortController` 超时、`fetch` 网络异常归一、JSON 解析归一；错误映射参数区分两种既有策略：
   - 既有 `request()` 语义：任意非 2xx 统一抛 `CloudControllerUnavailableError`；
   - 既有 `requestWithError()` 语义：非 2xx 解析 `{ error, message }` 并抛 `CloudControllerRequestError(status, code, message)`，解析失败保留 `HTTP_<status>`。
   - 各公共方法继续使用其原策略与签名，`pushHarnessModels` / 工作负载 / 存储等调用方错误处理零变化；新增底层单测覆盖超时、网络错误、非 JSON 响应、两种错误映射与请求头一致性。

### 5.2 风险与应对

| 风险 | 影响 | 应对 |
|------|------|------|
| 容器状态 CAS 后、Outbox 入队前进程崩溃 | 回执缺失 | 对账巡检以容器镜像真实状态兜底；入队失败保留既有钩子重试 |
| Outbox 重复投递或租约过期被重复认领 | 目标端重复处理 | 目标端 `handleReady` / `handleTerminal` / `revokeByHost` 幂等 + CAS；`eventId` 唯一防重复入队 |
| 死信隔离导致回调不再自动投递 | 云容器可能停留中间态 | 对账兜底收敛 agent-api 侧状态；终态凭据撤销由 agent-api 终态处理路径同步撤销；死信告警可观测 |
| 同主机就绪/终态并发乱序 | 终态先到后不建默认会话（正确）或副作用顺序异常 | 按 `(target, hostId)` 的顺序屏障（同毫秒按事件优先级与 `_id`）+ 目标端幂等状态判断；`admin-api` 撤销不被阻塞 |
| 对账误判正常启动/停止/销毁中 | 云容器被错误推进，甚至提前释放存储 | 仅依据 `cloudcontainers` 明确已收口状态（`online` / `exited` / `failed`）行动；`destroying` 视为销毁进行中跳过并告警；中间态/证据缺失跳过；陈旧阈值覆盖正常回调窗口 |
| 目标地址未配置导致 Outbox 堆积 | 本地/测试环境持续入队或死信告警 | 客户端 `!configured` 时对应回调不入队（保持现状 no-op 语义）；启动告警保留 |
| 对账跨租户查询绕过工作区插件 | 数据越权风险 | 系统任务显式清空 ALS，仅调用内部处理函数；不向用户暴露结果，不修改可见性口径 |
| 分布式锁租约过期被其他副本进入 | 并发处理同一云容器 | 续租心跳；等待/执行有界；Mongo CAS 与幂等收尾保证最终一致；丢锁记录告警 |
| Redis 不可用 | 用户操作失败或后台任务停摆 | 用户互斥/模型下发降级进程内协调；后台巡检跳过本轮恢复后续跑；记录降级指标 |
| 模型刷新获取/释放竞态丢唤醒 | 最终配置漏推 | 获取侧 `tryAcquireOrMarkPending` 与释放侧 `releaseOrContinue` 均为单条原子 Lua 脚本，双侧闭合竞态窗口 |
| 拆分引入隐式行为变化或循环依赖 | 回归缺陷 | 门面保持导出面与调用契约；依赖单向；既有测试全量回归 + 模块化测试增量 |
| `CloudControllerClient` 统一错误映射导致错误类型变化 | 上层错误文案/分支回归 | 显式保留两种错误映射策略并按方法沿用；单测覆盖两套语义 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| 生命周期回调可靠性方案 | 仅 agent-api 定期对账兜底 | 持久化 Outbox + agent-api 对账双保险 | 双保险 | Outbox 保证正常事件最终必达且低延迟；对账覆盖入队前崩溃/死信等极端缺口，符合验收「自动收敛、无永久卡死」 |
| 是否复用 `billingoutbox` | 复用同一集合（新增 eventType） | 独立 `cloudcallbackoutbox` 集合 | 独立集合 | 计费 Outbox 面向 MQ 事件且多服务共享 schema，生命周期回调面向 HTTP 重试/顺序/目标服务，语义不同；独立集合单一写方、互不影响 |
| Outbox 投递方式 | 进程内退避重试（现状） | 租约认领 + 指数退避 + 死信 | 租约投递器 | 多副本下不重复认领、进程重启自动续投、可观测可告警 |
| 终态上下文获取时机 | 补投时重新读取最新容器 | 入队时固化 payload 快照 | 入队快照 | 归还失败原因/存储归档状态与事件发生时刻一致，避免重试漂移 |
| 中间态对账触发依据 | 超时即强制流转 | 仅依据 `cloudcontainers` 真实状态证据 | 证据驱动 | 避免误杀正常慢启动/停止流程；与现有状态机口径一致 |
| 去重/互斥协调实现 | 新增 Redlock/第三方库 | 现有 Redis 单实例 `SET NX PX` + Lua 安全释放/续租 | 现有 Redis 自研轻量原语 | 无新基础设施/依赖；满足单云容器串行、后台单飞需求；Mongo CAS 兜底正确性 |
| 锁不可用降级 | 所有路径 fail-closed | 用户操作/模型下降低级进程内；后台巡检 fail-closed 跳过 | 分层降级 | 用户操作不因协调设施短暂故障整体不可用；后台巡检优先避免多副本重复 |
| 模型刷新并发合并 | 仅跳过后续触发 | 分布式 single-flight + pending 补跑（获取/释放双侧原子 Lua） | 带补跑的 single-flight | 保留既有「轮次中变更结束后生效」语义，避免丢最终配置与丢唤醒竞态 |
| 顺序屏障作用域 | 仅按 `hostId`（阻塞跨目标投递） | 按 `(target, hostId)` 且仅约束 agent-api 生命周期回调 | `(target, hostId)` | 保证 `billing.revoke-by-host` 独立投递不被 `agent-api` 重试阻塞；同毫秒按事件优先级与 `_id` 确定顺序 |
| 对账终态证据 | 含 `destroying`（直接收敛） | 仅 `exited` / `failed` 已收口终态 | `exited` / `failed` | `destroying` 归档未开始且旧 Pod 可能仍写盘，提前终态会过早释放存储；等待实际收口 |
| 超大 Service 拆分方式 | 直接拆散调用方/改导出 | 保留原门面与导出、内部按职责模块化 | 保留门面 | 控制重构风险，调用方与既有测试零感知，行为零回归 |
| `CloudControllerClient` 错误映射 | 统一为一种错误类型 | 统一底层传输 + 按方法保留两种错误映射 | 保留双策略 | 满足去重同时不改合同与上层错误分支语义 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | MongoDB | 新增 `cloudcallbackoutbox`；复用 `cloudhosts` / `cloudcontainers` / `cloudstorages` |
| 依赖 | Redis（ioredis，现有实例与 `getRedisClient()`） | 分布式锁、待补跑标记；不新增实例/不改变现有缓存键 |
| 依赖 | 现有多副本服务部署形态 | `cloud-controller` 与 `agent-api` 均可多副本，无状态假设 |
| 依赖 | 既有内部回调认证 `INTERNAL_API_TOKEN` | 不改变鉴权方式，不新增端点 |
| 约束 | 不改对外/内部契约 | GraphQL / OpenAPI / WebSocket / `/internal/*` 路径与响应形态保持不变 |
| 约束 | 幂等是最终防线 | 所有锁与 Outbox 设计允许重复；不得假设 Redis 锁绝对可靠 |
| 约束 | 对账复用既有状态处理 | 不旁路写 `cloudhosts`，不新增状态/字段，不改变退款、会话、存储与计费口径 |
| 约束 | 观测规范 | pino 原生签名、错误进 `err`、禁止 `console`（含 migrations），不记录凭据/请求头/敏感 payload |
| 约束 | 配置校验 | 新增正整数配置项缺省走默认、非法显式值 fail-fast（沿用现有配置解析口径） |
| 约束 | 零数据迁移 | 不新增存量回填；历史中间态云容器由对账自动收敛 |

#### 6.2.1 新增环境变量配置汇总

| 变量 | 所属服务 | 默认值 | 说明 |
|---|---|---|---|
| `CLOUD_CALLBACK_POLL_INTERVAL_MS` | cloud-controller | 2000 | 生命周期回调 Outbox 投递轮询间隔（正整数） |
| `CLOUD_CALLBACK_LEASE_MS` | cloud-controller | 30000 | Outbox 租约时长（正整数；到期可被其他副本重新认领） |
| `CLOUD_CALLBACK_MAX_ATTEMPTS` | cloud-controller | 60 | 可重试失败的最大尝试次数，达到后置 `failed=true` 隔离 |
| `CLOUD_CALLBACK_BACKOFF_MAX_MS` | cloud-controller | 60000 | 指数退避上限（附 ±20% 抖动） |
| `CLOUD_HOST_RECONCILE_INTERVAL_MS` | agent-api | 60000 | 中间态云容器对账周期（`<=0` 关闭，便于测试/运维止损） |
| `CLOUD_HOST_RECONCILE_AFTER_MS` | agent-api | 120000 | 中间态陈旧阈值，仅处理超过该时长的 `STARTING` / `STOPPING` 云容器 |
| `CLOUD_HOST_RECONCILE_BATCH_SIZE` | agent-api | 50 | 单轮对账扫描批次上限（正整数） |
| `DISTRIBUTED_LOCK_TTL_MS` | agent-api | 30000 | 分布式锁默认租约 TTL（正整数；各键可按需覆盖） |
| `DISTRIBUTED_LOCK_RENEW_INTERVAL_MS` | agent-api | 10000 | 持有期间续租心跳间隔（默认 TTL/3；正整数） |
| `DISTRIBUTED_LOCK_WAIT_MS` | agent-api | 30000 | 用户操作类 keyed 互斥等待超时（正整数） |
| `DISTRIBUTED_LOCK_CALLBACK_WAIT_MS` | agent-api | 4000 | 回调处理类 keyed 互斥等待超时（正整数，小于回调客户端 5s 超时） |
| `MODEL_REFRESH_PENDING_TTL_MS` | agent-api | 300000 | 模型刷新待补跑标记有效期（正整数） |

> 既有 `CLOUD_STORAGE_RECONCILE_MS`（agent-api，默认 300000、最短 60000）口径保持不变，仅接入分布式巡检锁。

## 7. 项目结构

本次不新增业务服务目录；模块落位（具体文件与改动清单由下游「实现方案」节点给出）：

```text
servers/cloud-controller/src/
├── models/        # 新增 CloudCallbackOutbox 模型（cloudcallbackoutbox）
├── services/      # 新增 CallbackOutboxDispatcher；回调客户端扩展单次请求/错误分类
│                  # StorageService 拆分为 PVC 管理 / 容器归档 / 存储操作单 / 巡检 + 门面
└── index.ts       # 钩子改为 Outbox 入队；投递器启动/停机排空与索引同步

servers/agent-api/src/
├── services/      # 新增 DistributedLock / DistributedKeyedMutex 原语与采集指标日志
│                  # 新增 CloudHostReconciler；CloudStorageService / CloudHostService 按职责拆分 + 门面
│                  # cloud-host-model-push 分布式 single-flight；CloudControllerClient 统一 HTTP 核心
├── routes/        # 内部回调/模型刷新路由行为不变（必要时仅调整装配）
└── index.ts       # 启动云容器对账巡检；云存储对账调度接入分布式锁

docs/knowledges/domain/
├── 00-领域模型库-索引.md / 01-通用语言-术语表.md / 02-上下文地图.md
├── 40-云资源与Harness/     # CloudCallbackOutbox、对账与多副本协同口径
├── 70-模型网关/            # 运行期下发跨副本 single-flight
└── 80-计费与计量/          # 生命周期回调 Outbox 与计费 Outbox 边界
```

## 8. 测试策略

本节点只定义验证维度，测试矩阵、用例清单与执行编排由下游「实现方案」节点展开：

- **Outbox 契约与投递层**：入队幂等（重复 eventId 忽略）、`ready` / `terminal` / `revokeByHost` 载荷快照、租约认领互斥、按 `(target, hostId)` 顺序屏障（`agent-api` 故障不阻塞 `admin-api` 撤销、同毫秒 `ready` 先于 `terminal`/`_id` 兜底、屏障命中释放对齐 `nextAttemptAt`）、目标客户端未配置不入队、可重试/不可重试错误分类、退避与最大尝试死信、进程重启后续投、启动索引同步 fail-fast、停机排空。
- **状态对账层**：`STARTING` + `online` → `handleReady`；仅 `STARTING/STOPPING` + 已收口终态 `exited`/`failed`（含 `mustFailure`）→ `handleTerminal` 且存储快照映射一致；`destroying` 视为销毁进行中跳过不提前释放存储；中间态/证据缺失不改状态；`containerId: null` 窗口边界说明；陈旧阈值与批次过滤；单台失败隔离；与实时回调并发时串行幂等；跨租户查询不越权。
- **分布式锁与多副本协同层**：`SET NX PX` 互斥、安全释放只删自身 token、续租与丢锁告警、等待超时；模型刷新 `tryAcquireOrMarkPending` / `releaseOrContinue` 原子脚本覆盖获取/释放竞态、并发只执行一轮、轮次中触发补跑；云存储巡检每轮只一个副本执行、长执行续租、Redis 不可用降级/跳过；云容器 `host`/`user` 互斥跨实例串行、Redis 不可用回退进程内。
- **重构等价层**：拆分后的三个 Service 门面在既有单测与关键副作用断言（含无返回值写操作、CAS 条件、错误文案、导出工具）下与拆分前行为一致；`CloudControllerClient` 两种错误映射策略与超时/网络/非 JSON 响应语义不回归。
- **集成/API 层**：Internal 回调端点幂等与状态码语义回归；模型刷新 202 与异步执行不变；多副本模拟下无重复巡检/推送；服务重启窗口内回调最终收敛。

## 9. 非功能需求

### 9.1 性能

| 指标 | 目标 |
|------|------|
| Outbox 入队 | 单次 Mongo 写入开销，不阻塞容器生命周期主流程；唯一索引冲突按幂等忽略 |
| Outbox 投递 | 默认轮询 2s、批量受控（如 ≤50 条/轮）、单条失败按指数退避上限 60s；恢复后有限时间内补投 |
| 中间态对账 | 默认 60s 周期、仅扫描中间态云容器、批次上限（如 50 台）与受控并发，不随历史全量数据线性放大 |
| 多副本巡检/推送 | 云存储巡检实际执行次数不随副本数增长；模型下发实际扇出轮次按触发合并，每台云容器仍只收到每轮一次推送 |
| 分布式锁 | 单 key 获取一次 Redis RTT + Lua 释放/续租；本地排队降低同进程 Redis 竞争；等待与租约均有界 |
| 重构后热路径 | 门面转发为进程内调用；不新增数据库查询或 HTTP 请求（对账除证据读取外无额外写入） |

### 9.2 安全

- 所有内部回调继续校验 `INTERNAL_API_TOKEN`；不新增免鉴权入口，不改变内部令牌传递方式。
- `cloudcallbackoutbox` 仅保存业务标识、状态、原因与存储归档摘要，不保存任何凭据、密钥、请求头、用户输入或模型配置。
- 分布式锁键仅包含内部资源标识（云容器 ID、用户 ID、租户 ID、固定范围名），值为随机 token，不包含可被用于越权的信息；锁命中不作为授权依据。
- 对账巡检为平台内部系统任务，跨租户查询显式清空工作区上下文但不放松任何用户侧可见性与权限校验；结果不回显给用户。
- 日志遵循 `contracts/observability.md` 与 `common-rules.md`：pino 原生签名、错误进 `err`、不打印敏感载荷/请求头/凭据；`src` 与 migrations 禁止 `console`。

### 9.3 可观测性

- 新增日志统一使用 `logger.child({ component })`（如 `callback-outbox`、`callback-outbox-dispatcher`、`cloud-host-reconcile`、`distributed-lock`、`cloud-storage-reconcile`），字段包含 `eventType` / `hostId` / `containerId` / `attempts` / `lockedKey`（脱敏后仅 key 名）/ `err` 等，不拼接字符串。
- 指标/聚合日志覆盖：Outbox 待投递数与最老年龄、投递成功/失败/死信数；锁等待超时数、续租失败/丢锁数、Redis 不可用降级次数；对账收敛条数与跳过错失证据数；模型刷新合并/补跑轮次。
- 不逐条高频成功投递或成功锁操作开 span；如需追踪，仅在投递批次/对账 tick/刷新轮次入口记录一次 span 与聚合属性（条数、是否降级、耗时）。
- 运维可据告警阈值（最老待投递年龄、死信数、对账长时间跳过、锁持续争用）发现问题。

## 10. 验收标准

- [ ] 新增 `cloudcallbackoutbox` 集合与 `CallbackOutboxDispatcher`：`ready` / `terminal` / `revokeByHost` 入队幂等（目标未配置不入队）、租约认领、按 `(target, hostId)` 顺序屏障（`admin-api` 撤销独立不阻塞、同毫秒确定性排序、屏障命中对齐 `nextAttemptAt`）、指数退避与死信隔离、重启续投与停机排空；启动索引同步 fail-fast。
- [ ] `cloud-controller` 生命周期钩子不再依赖进程内短重试投递回调，目标服务短暂不可达超过原窗口后恢复可自动收敛；计费 Outbox 行为不变。
- [ ] `agent-api` 新增 `STARTING` / `STOPPING` 中间态云容器定期对账，仅依据已收口证据（`online` 或 `exited` / `failed`，`destroying` 视为销毁进行中跳过）复用 `handleReady` / `handleTerminal`，含存储快照组装、批次与失败隔离、与回调并发串行幂等；`containerId: null` 窗口由 Outbox 与创建回滚兜底。
- [ ] 新增 Redis 分布式锁原语（`SET NX PX` + 安全释放 + 续租 + 有界等待），`CloudHostService` 的 `hostMutex` / `userMutex` 已迁移并保留既有错误路径与降级策略。
- [ ] 模型下发实现跨副本 single-flight：全局与租户维度获取侧 `tryAcquireOrMarkPending` 与释放侧 `releaseOrContinue` 均为原子 Lua，获取/释放竞态不丢唤醒；并发触发合并、轮次中触发补跑、Redis 不可用降级；每台运行中云容器仍各自收到推送且既有并发/失败隔离语义不变。
- [ ] 云存储对账调度每轮仅一个副本执行，执行期间续租，Redis 不可用跳过本轮并恢复后续跑。
- [ ] `cloud-storage-service.ts`、`cloud-host-service.ts`、`cloud-controller/storage-service.ts` 按 §2.3 职责拆分并保留原门面/导出/行为，既有单测与契约行为零回归。
- [ ] `CloudControllerClient` 重复底层请求实现统一，保留两种既有错误映射策略与全部公共方法语义。
- [ ] 无对外契约、状态机、权限、计费口径与错误文案变更；存量数据无需手工迁移。
- [ ] 领域模型文档已同步（40 / 70 / 80 / 01 术语表 / 02 上下文地图 / 00 索引）；现有与新增测试通过；任务拆解、测试矩阵与上线单由后续「实现方案」节点补齐。

## 11. 相关文档

- [关联 PRD：云容器生命周期可靠性与多副本协同优化](../../product/draft/20261221-cloud-container-lifecycle-reliability.md)
- [关联 Issue：Deliay/z-agent-gear#853](https://github.com/Deliay/z-agent-gear/issues/853)（关联汇总 Issue：#843）
- [Cloud Controller WS 与内部 REST 契约](../../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../../contracts/observability.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [模型网关上下文概览](../../knowledges/domain/70-模型网关/00-上下文概览.md)
- [计费与计量上下文概览](../../knowledges/domain/80-计费与计量/00-上下文概览.md)
- [通用语言 · 术语表](../../knowledges/domain/01-通用语言-术语表.md)
- [上下文地图](../../knowledges/domain/02-上下文地图.md)
- [工程文档规范](../AGENTS.md)
- [通用开发规范](../common-rules.md)
- [后端开发规范](../backend-rules.md)
- [前端开发规范](../frontend-rules.md)
- [UI/UX 设计规范](../ui-ux-standards.md)
