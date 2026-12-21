---
description: 云容器生命周期可靠性与多副本协同优化（Issue #853）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：cloud-controller 生命周期回调 Outbox（cloudcallbackoutbox）与租约投递/顺序屏障/退避死信、StorageService 按职责拆分与门面保留、agent-api 中间态云容器对账 CloudHostReconciler、Redis 分布式锁与分布式 keyed 互斥、模型下发跨副本 single-flight（双侧原子 Lua）、CloudStorageService / CloudHostService 拆分、CloudControllerClient 统一 HTTP 核心、配置项与索引声明、领域模型与代码事实核对、测试矩阵、上线单与验收 checklist
type: Permanent
tags: [云容器, Outbox, 分布式锁, 重构, 可观测性, 实现方案]
---

# 云容器生命周期可靠性与多副本协同优化 - 实现方案

**功能名称**：云容器生命周期可靠性与多副本协同优化（Issue #853）
**关联提案**：[[../proposals/20261221-feat-cloud-container-lifecycle-reliability.md]]
**关联 PRD**：[[../../product/draft/20261221-cloud-container-lifecycle-reliability.md]]
**关联 Issue**：[Deliay/z-agent-gear#853](https://github.com/Deliay/z-agent-gear/issues/853)（关联汇总 Issue：#843）
**计划版本**：v1.0
**创建日期**：2026-12-21
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261221-cloud-container-lifecycle-reliability`
**主 PR**：[Deliay/z-agent-gear#863](https://github.com/Deliay/z-agent-gear/pull/863)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`70-模型网关/00-上下文概览.md`、`80-计费与计量/00-上下文概览.md`。本计划**不新增领域事实**（不新增限界上下文、不改变 CloudHost / CloudContainer / CloudStorage 状态机、字段语义与权限）；实现期按 `common-rules.md` 的 Domain Model Sync 以代码为准复核，如发现偏差回写并说明。

> 本计划是 [[../proposals/20261221-feat-cloud-container-lifecycle-reliability.md]]（技术提案 v1.0，已评审通过）与 [[../../product/draft/20261221-cloud-container-lifecycle-reliability.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261221-feat-cloud-container-lifecycle-reliability-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts` 与 `tests/api/src/agent-api/cloud-container-lifecycle-reliability-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下七组改动：

1. **生命周期回调持久化 Outbox（cloud-controller / backend）**：新增 `cloudcallbackoutbox` 集合（`eventId` 唯一、快照 `payload`、租约认领、指数退避与死信隔离），`onReady` / `onDestroyed` 钩子的 `ready` / `terminal` / `revokeByHost` 回调改为入队；新增 `CallbackOutboxDispatcher`，按 `(target, hostId)` 顺序屏障（仅约束 `target='agent-api'`）、`ready` 先于 `terminal`（同毫秒按事件优先级与 `_id`）、屏障命中释放并对齐 `nextAttemptAt`，`admin-api` 的 `billing.revoke-by-host` 独立投递不被阻塞；目标客户端未配置不入队；启动 `syncIndexes` fail-fast、停机有界排空；客户端改单次请求 + 可分类结果，移除生命周期路径进程内嵌套短重试（计费 Outbox 口径不变）。
2. **中间态云容器定期对账（agent-api / backend）**：新增 `CloudHostReconciler`，按 `CLOUD_HOST_RECONCILE_INTERVAL_MS` 周期（分布式巡检锁单副本执行）扫描超陈旧阈值的 `STARTING` / `STOPPING` 且 `containerId` 非空云容器，在显式清空工作区上下文后只读 `cloudcontainers` 镜像，按明确证据复用 `handleReady` / `handleTerminal` 收敛：`online` 仅收口 `STARTING` 就绪；`exited`（非 `mustFailure`）→ `stopped`、`failed` 或 `mustFailure=true` → `failed`；`destroying` 视为销毁进行中跳过；其余中间态/证据缺失跳过并告警；批次上限、受控并发（≤5）、单台失败隔离；只读镜像显式补声明 `mustFailure` 字段。
3. **Redis 分布式锁与分布式 keyed 互斥（agent-api / backend）**：新增 `DistributedLock` / `DistributedKeyedMutex` 原语（`SET NX PX` + 随机 token + Lua 安全释放/续租 + 有界等待 + 分层降级）；`CloudHostService` 的 `hostMutex` / `userMutex` 迁移到 `agent-api:lock:cloud-host:host:<hostId>` / `:user:<userId>`，用户操作等待 30s 超时映射既有 `control plane unavailable`，回调处理等待 4s（小于客户端 5s 超时）超时回 500 交 Outbox 重试，Redis 不可用回退进程内 `KeyedMutex` 并告警。
4. **模型下发跨副本 single-flight（agent-api / backend）**：`applyGlobalModelRefresh` 与 `pushModelProvisionForTenant` 改为基于 Redis 的跨副本 single-flight：获取侧单条原子 Lua `tryAcquireOrMarkPending`、释放侧单条原子 Lua `releaseOrContinue`，pending TTL 统一 `PX` 毫秒（`MODEL_REFRESH_PENDING_TTL_MS`，默认 300000）；并发触发合并、轮次中触发结束后补跑一轮按最新配置重算；Redis 不可用回退既有进程内 single-flight；单轮内工作区 memo / 批量会话 / 并发 5 / 单台失败隔离保持不变。
5. **云存储对账调度分布式化（agent-api / backend）**：`scheduleCloudStorageReconcile` 每个副本保留轻量定时器，tick 先非阻塞获取 `agent-api:lock:cloud-storage-reconcile`（TTL 60s，每 20s 续租），仅获取成功者执行 `reconcileARCHIVING()` → `reconcileRESTORING()` 后释放；已有副本执行则 debug 跳过，Redis 不可用跳过本轮并 warn；默认 5 分钟 / 最短 60s / 启动即跑首个 tick / `unref` 语义不变。
6. **超大 Service 拆分与 HTTP 客户端统一（backend / 重构）**：
   - `cloud-storage-service.ts` → CRUD / Callbacks / Reconciler / Presenter + 门面；
   - `cloud-host-service.ts` → Lifecycle / Callbacks / Presenter + 门面；
   - `cloud-controller/storage-service.ts` → PVC 管理 / 容器归档 / 存储操作单 / 巡检 + 门面；
   - `CloudControllerClient` 抽出单一私有 HTTP 核心，保留 `request()`（不可用错误统一）与 `requestWithError()`（保留状态码/错误码）两套错误映射策略与全部公共方法签名。
   - 门面保留原类名、单例、公共方法、导出常量/纯函数与错误类型，既有调用方与测试零感知，行为零回归。
7. **测试、文档与上线收口（qa / docs）**：补齐 cloud-controller / agent-api 单测（Outbox 入队幂等/顺序屏障/退避死信/重启续投/停机排空、对账证据与跳过、锁获取释放续租降级与原子脚本、模型刷新补跑、云存储巡检单飞、拆分等价、HTTP 两种错误映射）、独立 L3 API spec（`API-CCRL1~12`）与既有回归；复核领域模型；产出上线单与验收 checklist。

### 1.2 在范围

- **cloud-controller**：新增 `models/callback-outbox.ts`、`services/callback-outbox-repository.ts`、`services/callback-outbox-dispatcher.ts`、`services/callback-delivery.ts`；改造 `agent-api-client.ts`、`admin-billing-client.ts` 单次分类请求；`index.ts` 钩子入队、启动索引同步与投递器启停/排空；`config/index.ts` 4 个新配置项；`storage-service.ts` 拆分为模块 + 门面。
- **agent-api**：新增 `services/distributed-lock.ts`、`services/distributed-keyed-mutex.ts`、`services/cloud-host-reconciler.ts`；改造 `config/index.ts`（8 个新配置项）、`models/cloud-container.ts`（只读镜像补 `mustFailure`）、`services/cloud-host-model-push.ts`、`services/cloud-controller-client.ts`、`services/cloud-host-service.ts`（门面 + `services/cloud-host/*`）、`services/cloud-storage-service.ts`（门面 + `services/cloud-storage/*`）、`index.ts`（启动对账调度与既有云存储对账入口保持）。
- **契约与前端**：**零代码改动**（GraphQL / OpenAPI / WebSocket / 内部 REST 路径与字段形态无变更；`apps/agent-web`、`apps/admin-web` 无页面/文案/交互变更；仅复核 L1/L2 回归）。
- **数据**：新增 `cloudcallbackoutbox` 集合及 4 个索引（启动 `syncIndexes` 建立）；现有集合零字段/索引变更、零数据迁移/回填（`cloudcontainers.mustFailure` 为既有写方字段，仅 agent-api 只读镜像显式声明）。
- **配置**：新增 12 个环境变量（cloud-controller 4 + agent-api 8），均带默认值与校验；不新增 Secret、端口、频道、依赖包、Aspire/Compose manifest 或 `contracts/observability.md` 变更。
- **测试与文档**：本实现计划、独立 API 集成测试 spec、`tests/api` 新套件与既有 API/单测回归、领域模型复核、上线单。

### 1.3 不在范围

- **对外/内部契约**：任何 GraphQL schema（`contracts/*.graphql`、`servers/agent-api/src/graphql/schemas/*`）、开放 API、WebSocket 协议、`/internal/*`（含 `/internal/cloud-hosts/:hostId/ready|terminal`、`/internal/billing/api-keys/revoke-by-host`、`/internal/model-config/refresh`）路径/请求/响应形态与错误码；不新增管理后台操作或用户接口。
- **业务语义**：`CloudHost` / `CloudContainer` / `CloudStorage` 状态机、归属/权限/多租户/工作区可见性、计费金额/退款/规格定价与账单口径；不新增价格/配置事件。
- **存储回调改造**：`cloud-controller` 存储归档/用量/复原回调的既有 `postWithRetry`（0/250/1000/3000ms）与 `callbackDeliveredAt` 巡检重投保持现状，仅保留客户端既有方法签名/行为。
- **其它互斥点**：`agent-api` 中工作流、工作群组、会话、审批、OAuth、GitHub 服务等 `KeyedMutex` 使用点不迁移；`cloud-controller` 自身进程内 `KeyedMutex` 不变。
- **基础设施**：不新增 Redis 实例/连接池/Redlock/集群化改造，不引入新第三方依赖；`aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` 零改动（新配置项均有默认值）。
- **前端 UI**：`apps/agent-web`、`apps/admin-web` 零改动，无新增 L2/L4 UI 用例；仅既有回归。
- **数据迁移**：无 migration 脚本/编号新增（`cloud-controller` 现有 `001~004` 不变），无存量回填；历史中间态云容器由对账自动收敛。
- **任务外验证**：真实 K8s / 真实 worker / 真实多副本集群压测不在自动化测试范围（多副本互斥、Redis 宕机分支与精确执行次数由后端单测锁定；部署侧按上线单观察指标）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线与契约/配置先行<br/>契约零改动核对 + 12 项配置解析测试 + CloudContainer.mustFailure 声明测试<br/>T-CCRL-CFG* / MODEL1 先红"]
    P1["Phase 1 cloud-controller 回调 Outbox<br/>模型/索引 + repository + 客户端单次分类 + dispatcher + 钩子接入/启停<br/>T-CCRL-OB* / CLIENT* / HOOK* 先红"]
    P2["Phase 2 cloud-controller StorageService 拆分<br/>PVC / 容器归档 / 存储操作单 / 巡检模块 + 门面<br/>既有 storage-service.test 回归 + 模块等价测试"]
    P3["Phase 3 agent-api 锁原语与互斥迁移<br/>DistributedLock + DistributedKeyedMutex + CloudHostService 接入 + 超时映射<br/>T-CCRL-LOCK* / HOST-MUTEX* 先红"]
    P4["Phase 4 agent-api 模型下发单飞与云存储巡检分布式化<br/>双侧原子 Lua + 待补跑 + 巡检锁<br/>T-CCRL-PUSH-SF* / RECON-LOCK* 先红"]
    P5["Phase 5 agent-api 中间态对账<br/>CloudHostReconciler + 模型证据组装 + index 调度接入<br/>T-CCRL-REC* 先红"]
    P6["Phase 6 agent-api Service 拆分与 HTTP 核心统一<br/>CloudHostService / CloudStorageService / CloudControllerClient 门面与模块<br/>既有单测全量回归 + T-CCRL-SPLIT* / HTTP* 先红"]
    P7["Phase 7 QA 与文档收口<br/>L3 新套件 API-CCRL1~12 + 全量回归 + 领域模型复核 + 上线单检查<br/>API 与 E2E 串行"]

    P0 --> P1
    P0 --> P3
    P1 --> P2
    P1 --> P7
    P2 --> P6
    P3 --> P4
    P3 --> P5
    P4 --> P5
    P5 --> P7
    P6 --> P7
```

- **Phase 0 先锁定接口/配置/模型事实**：补充配置解析单测（12 项默认/覆盖/fail-fast/关闭语义）与 `CloudContainer` 镜像 `mustFailure` 声明单测（无需真实 DB）；复核契约零改动（现有 schema 守卫测试回归）。
- **Phase 1 cloud-controller Outbox 先行**：先写 `callback-outbox.test.ts`（字段默认值/4 索引固定名/唯一索引/TTL 30 天）、`callback-outbox-repository.test.ts`（重复 `eventId` 忽略 11000、原子租约认领、顺序屏障前序查询/对齐、投递成功/退避/死信更新、待投递统计）与 `callback-outbox-dispatcher.test.ts`（可注入 clock/random/客户端，覆盖分类、退避抖动、顺序屏障、admin 独立、未配置不入队、启动恢复/停机排空）；再改客户端与 dispatcher、`index.ts` 钩子接入与启动 `syncIndexes` fail-fast / 停机排空。计费 `billingPublisher` 行为零改动。
- **Phase 2 StorageService 拆分**：先锁定门面行为不回归（既有 `storage-service.test.ts` 不改断言语义，新增 `services/storage/*.test.ts` 断言模块职责与共享状态等价），再移动代码；严禁借拆分改 CAS/超时/重试/Job manifest/回调行为。
- **Phase 3 锁原语**：先写 `distributed-lock.test.ts`（fake Redis 执行真实 Lua 逻辑或真实 Redis 单测：SET NX PX 互斥、token 安全释放不删他人、续租失败/丢锁告警、有界等待超时、`tryAcquireOrMarkPending`/`releaseOrContinue` 各状态与获取/释放竞态、`backend-unavailable` 分类）与 `distributed-keyed-mutex.test.ts`（本地排队 + 跨实例互斥、非可重入错误保留、等待超时、Redis 不可用回退本地）；再改 `CloudHostService` 互斥与超时映射（callback 4s / user 30s）。
- **Phase 4 模型下发与巡检**：更新 `cloud-host-model-push.test.ts` 增加分布式 single-flight（双实例并发合并/轮次中补跑/丢锁/Redis 不可用回退/连续轮次最新配置，mock Redis 协调器或注入 in-memory 实现；保留既有工作区 memo / 批量会话 / 并发上限断言）；新增 `scheduleCloudStorageReconcile` 分布式锁单测（tick 仅获取者执行、未获取 debug 跳过、Redis 不可用 warn 跳过、续租、结束释放、默认/最小周期不变）。
- **Phase 5 对账**：先写 `cloud-host-reconciler.test.ts`（候选过滤/陈旧阈值/批次/`containerId:null` 排除、跨租户无上下文查询、证据映射 `online→ready`、`exited`/`failed`/`mustFailure` → terminal、`destroying` 跳过、中间态/缺失跳过、storage 快照组装、单台失败隔离、并发≤5、锁未获取/Redis 不可用跳过、锁释放）；再实现 `cloud-host-reconciler.ts`、`models/cloud-container.ts` 与 `index.ts` 调度接入。
- **Phase 6 拆分与 HTTP 核心**：先新增 `cloud-controller-client.test.ts` 底层用例（超时 fake timers、网络错误、非 JSON 响应、两种错误映射、请求头一致、未配置不发请求）；再更新两 Service 门面与模块测试（`cloud-host-service.test.ts` / `cloud-storage-service.test.ts` 全量回归 + 新增模块入口等价测试，显式断言无返回值写操作、CAS、错误文案、导出工具）。
- **Phase 7 收口**：按独立 API spec 落 `tests/api` 新套件；串行跑 agent-api / cloud-controller / admin-api / controller-api / packages 单测与 build；串行跑 L3 全量回归与 L4 精选回归（API 与 E2E 禁止并行同一套服务）。
- **发布顺序（§7.1）**：先发布 `cloud-controller`（先建集合/索引、启动 Outbox 投递器，兼容既有 agent-api 回调端点），再发布 `agent-api`（对账、锁、拆分；兼容已有 cloud-controller 调用）；两者均为滚动发布无害；回滚按 §7.2。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` | 零改动 | GraphQL schema 与字段/错误码无变更；`CloudHost`、`CloudStorageSummary` 等保持不变。 | 提案 §3.1；PRD 功能点 5「零变更」 |
| `contracts/cloud-storage.graphql` / 其它 `contracts/*.graphql` | 零改动 | 不新增/修改接口与返回形态；内部对账与锁不影响对外契约。 | 提案 §3.1 |
| `contracts/cloud-controller-websocket.md` | 零改动 | cloud-controller 内部 REST 端点路径/请求/响应不变，仅调用方投递机制从进程内重试改为 Outbox 单次请求；存储回调保持现状。 | 提案 §3.1 / §3.2 |
| `contracts/observability.md` | 零改动 | 不新增字段字典/脱敏规则/频道；新增日志复用既有 pino 原生字段（`component`、`event`、`hostId`、`containerId`、`eventType`、`attempts`、`err` 等）与 `logger.child`。 | 提案 §9.3；`common-rules.md` |
| `servers/agent-api/src/graphql/schemas/*.ts` 与 `*.test.ts` | 零改动 | 手写 schema 无结构变更；现有 schema 守卫回归通过。 | 提案 §3.1 |

**契约影响声明**：本次无任何 API 契约变更（GraphQL / REST / OpenAPI / MCP / WebSocket / Socket.IO / 内部 REST），旧客户端与前端生成物无需适配；无 Breaking Change 风险。

### 3.2 backend

#### 3.2.1 cloud-controller（生命周期回调 Outbox + 存储服务拆分）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/cloud-controller/src/models/callback-outbox.ts` | 新增 | 定义 `CallbackOutbox` 模型（集合 `cloudcallbackoutbox`，`timestamps: false`）：字段 `eventId`(String, required)、`target`(enum `agent-api`/`admin-api`, required)、`eventType`(enum `cloud-host.ready`/`cloud-host.terminal`/`billing.revoke-by-host`, required)、`hostId`(String, required)、`containerId`(String, required)、`payload`(Mixed, required)、`delivered`(Boolean, default false)、`deliveredAt`(Date, default null)、`attempts`(Number, default 0)、`nextAttemptAt`(Date, default `() => new Date()` 或入队显式写 createdAt)、`lastError`(String, default null)、`claimedAt`(Date, default null)、`claimedBy`(String, default null)、`failed`(Boolean, default false)、`createdAt`(Date, default Date.now)。唯一索引仅通过 `schema.index({ eventId: 1 }, { unique: true, name: 'uniq_cloud_callback_event' })` 声明（不在字段定义上重复 `unique:true`，避免 Mongoose 额外生成默认名 `eventId_1` 索引）；命名索引：`cloud_callback_claim` `{delivered:1, failed:1, nextAttemptAt:1, createdAt:1}`；`cloud_callback_target_host_order` `{target:1, hostId:1, delivered:1, failed:1, createdAt:1}`；`cloud_callback_delivered_ttl` `{deliveredAt:1}` `{expireAfterSeconds: 2592000}`。不挂租户/工作区插件；启动 `syncIndexes` 失败 fail-fast（与 `BillingOutbox` 同口径）。 | 提案 §4.1；领域模型 40-01 CloudCallbackOutbox；审核通过结论 |
| `servers/cloud-controller/src/models/callback-outbox.test.ts` | 新增 | 断言 schema 默认值、枚举、`collection: 'cloudcallbackoutbox'`、4 索引固定名/键/唯一/TTL `2592000`；重复 `eventId` 的索引声明仅一份。 | 提案 §4.1；§8 |
| `servers/cloud-controller/src/services/callback-delivery.ts` | 新增 | 共享投递契约：`CallbackTarget`、`CallbackEventType`、`CallbackDeliveryResult`（`{ ok: true }` 或 `{ ok: false; retryable: boolean; status?: number; error: string }`）、`classifyHttpStatus(status)`（2xx 成功；`408/429/5xx` 可重试；其余 4xx 不可重试）、`buildEventId`（`cloud-host.ready:<hostId>:<containerId>` / `cloud-host.terminal:<hostId>:<containerId>` / `billing.revoke-by-host:<hostId>:<containerId>`）、`truncateLastError`（截断至 ≤500 字符且不含凭据/请求头）、`eventPriority`（`ready=0`、`terminal=1`）、纯函数 `computeBackoffMs(attempts, maxMs, random)`（base 1000ms 指数增长、上限由配置 `callbackBackoffMaxMs`、±20% 抖动）。无 IO，便于单测。 | 提案 §3.2 / §5.1.1；审核通过结论 |
| `servers/cloud-controller/src/services/callback-delivery.test.ts` | 新增 | 状态码分类边界（200/204 成功、400/401/403/404/422 不可重试、408/429/500/503 可重试）、eventId 规则、lastError 截断、优先级、退避增长/上限/抖动范围（注入固定 random 断言可复现）、不泄露敏感字符串。 | 提案 §3.2 / §5.1.1 |
| `servers/cloud-controller/src/services/agent-api-client.ts` | 修改 | 保留既有 `notifyReady` / `notifyTerminal`（行为不变：非 2xx/超时抛错，供既有测试与兼容方法）与存储回调 `notifyStorageArchive` / `notifyStorageUsage` / `notifyStorageRestore`（`postWithRetry` 0/250/1000/3000ms 完全不变）；新增单次分类方法 `deliverReadyOnce(hostId)` / `deliverTerminalOnce(hostId, status, reason?, storage?)`：未配置返回 `{ ok: false, retryable: false }` 或由调用方按 `configured` 跳过；单次请求（同一 `AbortController` 超时 `AGENT_API_TIMEOUT_MS`、Bearer、JSON 头）捕获 HTTP 状态/网络/超时/响应读取错误，返回 `CallbackDeliveryResult`（2xx 成功；超时/网络/5xx/408/429/读取解析异常 retryable=true；其它 4xx retryable=false），不抛出且错误消息只含方法与状态码，不含 token/body。 | 提案 §3.2 / §5.1.1；PRD 功能点 1 |
| `servers/cloud-controller/src/services/agent-api-client.test.ts` | 修改（新增用例） | 新增单次分类用例：200/204 成功不抛错；400/404 不可重试；408/429/500 retryable；超时 retryable；网络错误 retryable；响应读取异常 retryable；未配置 no-op；现有 notifyReady/notifyTerminal 与存储回调重试回归不变。 | 提案 §3.2 |
| `servers/cloud-controller/src/services/admin-billing-client.ts` | 修改 | 保留既有 `revokeByHost(cloudHostId)`（未配置 no-op，失败抛错）回归；新增 `deliverRevokeByHostOnce(cloudHostId)` 单次分类方法，复用同一请求构建/超时/Bearer，返回 `CallbackDeliveryResult`（语义同上；非法 ID 由服务端 400 归为不可重试；未配置调用方不入队）。 | 提案 §3.2 / §5.1.1；PRD 功能点 2 |
| `servers/cloud-controller/src/services/admin-billing-client.test.ts` | 修改（新增用例） | 新增单次分类用例（200/400/429/503/超时/网络错误/未配置）与既有 `revokeByHost` 回归。 | 提案 §3.2 |
| `servers/cloud-controller/src/services/callback-outbox-repository.ts` | 新增 | 定义 `CallbackOutboxRecord`、`CallbackOutboxRepository` 接口及 `MongoCallbackOutboxRepository` / `InMemoryCallbackOutboxRepository`：`enqueue(record)`（唯一索引冲突 11000 幂等忽略，其余抛出；`nextAttemptAt = createdAt`）；`claim(limit, claimant, leaseMs, now)`（原子 `findOneAndUpdate` 过滤 `delivered:false, failed:false, nextAttemptAt:{$lte:now}, $or:[{claimedAt:null},{claimedAt:{$lte:now - leaseMs}}]`，按 `createdAt:1,_id:1` 排序，写入 `claimedAt/claimedBy`；新集合所有文档 `failed` 默认 `false`，使用等值条件让 `cloud_callback_claim` 复合索引保持等值前缀最优）；`findEarlierPending(target, hostId, record)`（限 `target='agent-api'`；查同 `(target, hostId)` 下 `delivered:false, failed:false` 且排序早于当前：`createdAt <` 或同 `createdAt` 且 `(priority < 或同 priority 且 _id <)`；用索引 `cloud_callback_target_host_order`）；`markDelivered(eventId, now)`（CAS `{delivered:false}` 置 `delivered:true, deliveredAt, nextAttemptAt, lastError:null, claimedAt:null, claimedBy:null`，返回是否成功）；`markRetry(eventId, {attempts,nextAttemptAt,lastError,failed}, now)`（清认领、写 `attempts` / `nextAttemptAt` / `lastError` / `failed`，CAS 仅处理自身认领或 pending 行）；`releaseWithAlignment(eventId, nextAttemptAt, claimedBy?)`（屏障命中：清 `claimedAt/claimedBy` 并 `nextAttemptAt = max(前序.nextAttemptAt, now)`，仅当仍由本认领者持有）；`getStats()`（未投递数量、最老未投递 createdAt/年龄、死信数，供轮次聚合日志）。 | 提案 §4.1 / §5.1.1；审核通过结论（顺序屏障与索引） |
| `servers/cloud-controller/src/services/callback-outbox-repository.test.ts` | 新增 | 单元测试（Mongo Memory Server 或 InMemory 等价）：重复 `eventId` 忽略、租约内不可重复认领/过期可重新认领、`nextAttemptAt` 到期认领、顺序屏障前序判定含同毫秒优先级与 `_id`、`releaseWithAlignment` 对齐、`markDelivered` CAS、`markRetry` 死信、统计聚合；明确 `admin-api` 不参与前序屏障。 | 提案 §4.1 / §5.1.1 / §8 |
| `servers/cloud-controller/src/services/callback-outbox-dispatcher.ts` | 新增 | `CallbackOutboxDispatcher`：构造参数 `{ repository, agentApiClient, adminBillingClient, logger, intervalMs, leaseMs, maxAttempts, backoffMaxMs, now?, random?, concurrency? }`（默认读取 `config`，组件日志 `logger.child({component:'callback-outbox-dispatcher'})`）。`relayOnce()`：防重入（本实例轮次串行）；认领 ≤50 条；按顺序处理每条：① 若 `target==='agent-api'`，查前序未投递且未隔离记录，命中则 `releaseWithAlignment(eventId, max(earlier.nextAttemptAt, now))` 并记 debug/warn 后跳过，不污染 `attempts`；② 调客户端单次投递（ready/terminal→agent-api；revoke→admin-api；payload 直接取自记录快照）；③ 成功 `markDelivered`；④ `retryable && attempts+1 < maxAttempts` → `markRetry` 写指数退避 `nextAttemptAt`、`attempts+1`、`lastError`，记 `deliver-failed` warn；⑤ 不可重试或达到最大尝试 → `markRetry` 置 `failed:true`，记 `dead-letter` error；单条异常 catch 隔离并继续其他记录。轮次结束聚合日志（待投递数/最老年龄/成功/失败/死信数；最老年龄超阈值记 `backlog-alert` warn，阈值固定如 120000ms 可由构造项注入）。`start()`：立即异步跑首轮，按 `setTimeout` 调度下一轮（`unref`，失败指数退避但不停止）；`stop(timeoutMs = leaseMs)`：置停止标记、清定时器、等待在途轮次有界完成，超时保留租约由后续实例过期认领。不逐条成功打 `info`（成功仅 debug/聚合）。 | 提案 §3.2 / §5.1.1；PRD 功能点 1/2 |
| `servers/cloud-controller/src/services/callback-outbox-dispatcher.test.ts` | 新增 | 覆盖：入队未配置客户端不入队；`ready`/`terminal`/`revoke` 载荷快照（含 `reason` 缺省省略、`storage` 空省略、`archiveSkipped:true` 才携带）；成功置 delivered 清租约；可重试退避（注入 now/random 断言 nextAttemptAt 与 ±20% 范围、上限）；达到 `maxAttempts` 置 failed；不可重试 4xx 立即 failed 且同轮其他主机/其他目标继续投递；顺序屏障：同主机 `ready` 前序未投递时 `terminal` 被释放且 nextAttemptAt 对齐前序（不早于 now），`admin-api` 不被 `agent-api` 阻塞，同毫秒 `ready` 优先于 `terminal`，同事件按 `_id`；租约过期（模拟重启）被重新认领；`start/stop` 排空有界；聚合日志字段与不逐条 info 断言（mock logger）。 | 提案 §5.1.1 / §8；PRD 功能点 1/2 |
| `servers/cloud-controller/src/config/index.ts` | 修改 | `AppConfig` 新增 4 项并用 `toPositiveIntStrict` 解析（缺省默认、空白默认、非法/<=0/小数 fail-fast）：`callbackPollIntervalMs`（`CLOUD_CALLBACK_POLL_INTERVAL_MS`，2000）、`callbackLeaseMs`（`CLOUD_CALLBACK_LEASE_MS`，30000）、`callbackMaxAttempts`（`CLOUD_CALLBACK_MAX_ATTEMPTS`，60）、`callbackBackoffMaxMs`（`CLOUD_CALLBACK_BACKOFF_MAX_MS`，60000）。 | 提案 §5.1.1.7 / §6.2.1；裁决 C4 |
| `servers/cloud-controller/src/config/index.test.ts` | 修改 | 新增 4 项默认值、合法覆盖、非法值（`abc`/`0`/`-1`/`1.5`）fail-fast 断言。 | 裁决 C4 |
| `servers/cloud-controller/src/index.ts` | 修改 | ① 删除 `retryHarnessCallback` 及生命周期路径的进程内嵌套重试（存储回调重试仍在客户端）；② `onReady`：计费入队保持独立 try/catch 与原失败抛出规则；harness 且 `hostId` 且 `agentApiClient.configured` 时 `await callbackOutboxEnqueue({ target:'agent-api', eventType:'cloud-host.ready', hostId, containerId: container.id, payload:{} })`，失败记 `callbackError` 由外层 `emitHook` 既有 3 次重试兜底，未配置不入队；③ `onDestroyed`：计费入队不变；计算 `status = harnessTerminalStatus(...)` 与 `terminalStorage = buildTerminalStorageState(...)` 同现有逻辑；`agentApiClient.configured` 时入队 `cloud-host.terminal`（`payload = { status, ...(reason !== undefined ? { reason } : {}), ...(terminalStorage ? { storage: terminalStorage } : {}) }`，快照在钩子时固化）；`adminBillingClient.configured` 时入队 `billing.revoke-by-host`（`payload={cloudHostId: container.hostId}`）；两项各自 try/catch 独立，任一失败记 `callbackError` 但另一项仍入队，未配置对应目标不入队；④ 确保钩子失败重试不会重复入队副作用（eventId 唯一幂等）；⑤ 启动：在 `BillingOutbox.syncIndexes()` 同位置执行 `await CallbackOutbox.syncIndexes()`（失败 `logger.warn({component:'callback-outbox', err})` 后 `throw err` fail-fast，保证 `eventId` 唯一索引可用），随后创建并 `start()` `CallbackOutboxDispatcher`（在 `billingPublisher.start()` 后，迁移与索引同步之后）；⑥ 停机：在 `containerService.drainBillingHooks()`、`storageService.drainArchiveTasks()`、`billingPublisher.stop()` 后调用 `await dispatcher.stop()` 有界排空，再关闭 io/http/mongoose；⑦ 启动告警保持（未配置 AGENT_API_URL/ADMIN_API_URL 原 warn 不改）。 | 提案 §5.1.1；PRD 功能点 1/2；审核通过结论 |
| `servers/cloud-controller/src/harness-lifecycle.test.ts` | 修改 | 保留 `harnessTerminalStatus` 用例；移除 `retryHarnessCallback` 用例（函数已删除，重试语义由 dispatcher 测试覆盖）；可新增 `buildEventId`/payload 快照构造测试。 | 提案 §5.1.1 |
| `servers/cloud-controller/src/services/storage/shared.ts` | 新增 | 拆分共享只读类型/常量/纯工具：`ArchiveCallbackPayload`、`RestoreCallbackPayload`、`UsageCallbackPayload`、`StorageCallbackClient`、`StorageServiceConfig`、`StartStorageInput`、`PrepareResult`、错误类型（`StorageContainerNotFoundError` 等保留在门面重导出或从本文件导出）、`parseUsageBytes`、`isPermanentCallbackFailure`、`toLabelValue`、`jobSuffix`、`randomSuffix`、`ARCHIVE_RESULT_PREFIX`、`ARCHIVABLE_CONTAINER_STATUSES` 等，避免模块循环依赖。 | 提案 §5.1.5；PRD 功能点 5 |
| `servers/cloud-controller/src/services/storage/pvc-manager.ts` | 新增 | 承载 PVC 管理职责（从 `storage-service.ts` 迁移）：`createStorage`、`getStorage`、`hasActiveContainer`、`deleteStorage`、`prepareForStart`、`recreateStoragePvc`、`cleanup`、`trackCleanupJob`、`awaitCleanup`、`spawnCleanupJob`、`deleteSourcePvcWithRetry`、`deleteJobBestEffort`、`isSourcePvcReleased`；复用 shared 常量/错误与注入的 repo/k8s/storageManager/logger；行为（PVC 命名/容量/幂等/404 处理/并发）逐字段保持。 | 提案 §2.3 / §5.1.5；PRD 功能点 5 |
| `servers/cloud-controller/src/services/storage/container-archive.ts` | 新增 | 承载容器归档与用量职责：`startArchive`、`maybeStartArchive`、`runArchive`、`executeArchive`、`finishArchiveFailure`、`buildArchiveJobManifest`、`archiveJobName`、`archivePodSelector`、`refreshUsage`、`runUsageJob`、`buildUsageJobManifest`、`callbackArchive`、`callbackUsage`、`findInflightArchive`；保持归档 CAS（`storageArchiveStatus` pending/running/skipped 判断）、Job manifest/脚本、源 PVC 释放、回调幂等/重投与超时语义不变；通过共享 runtime state 记录 `runningArchiveContainers`、`callbackDelivered`、任务集合。 | 提案 §2.3 / §5.1.5 |
| `servers/cloud-controller/src/services/storage/storage-operation.ts` | 新增 | 承载存储操作单职责：`startStorageArchive`、`startStorageRestore`、`getOperation`、`runStorageOperation`、`executeStorageArchive`、`executeStorageRestore`、`finishStorageOperationFailure`、`repostStorageCallback`、`callbackRestore`、`findInflightOperation`、`buildRestoreJobManifest`、`storageOperationPodSelector`、`usagePodSelector`、`cleanupPodSelector`；保持 `operationId` 幂等、`uniq_storage_op_inflight` CAS、`InvalidOperationIdError`/`OperationRunningError`、Job manifest、回调重投语义不变。 | 提案 §2.3 / §5.1.5 |
| `servers/cloud-controller/src/services/storage/inspector.ts` | 新增 | 承载巡检职责：`reconcileStorageOperations`、`reconcileArchives`（含 `resumeArchive`、`timeoutArchive`、`repostArchiveCallback`、`waitForJob`，依赖 container-archive / storage-operation 暴露的入口）；保持超时/重投/回调幂等与顺序不变。 | 提案 §2.3 / §5.1.5 |
| `servers/cloud-controller/src/services/storage-service.ts` | 修改（门面） | 保留 `StorageService` 类、所有导出常量/错误类型/函数与单例接线；构造共享 runtime state（`archiveMutex`、`tasks` 集合、`runningArchiveContainers`/`runningOperations`/`callbackDelivered`/`cleanupInFlight`、配置、logger、now/sleep）并组合上述 4 模块；所有既有公开方法（`createStorage`/`getStorage`/`hasActiveContainer`/`deleteStorage`/`prepareForStart`/`recreateStoragePvc`/`startArchive`/`maybeStartArchive`/`refreshUsage`/`cleanup`/`startStorageArchive`/`startStorageRestore`/`getOperation`/`reconcileStorageOperations`/`reconcileArchives`/`drainArchiveTasks`/`isSourcePvcReleased`）委托模块，签名/返回值/错误/日志/并发语义逐项等价；不反向依赖调用方。 | 提案 §5.1.5；PRD 功能点 5 |
| `servers/cloud-controller/src/services/storage-service.test.ts` | 修改（回归 + 新增模块等价） | 既有全部用例不改断言语义通过；新增 `services/storage/*.test.ts` 或本文件新用例：门面委托后关键副作用（CAS、Job 创建、回调调用次数、无返回值写操作、`archiveMutex` 串行、`drainArchiveTasks`、`reconcileArchives` 重投/超时）与拆分前等价；`storage-service.ts` 导出面完整（类/错误/常量/纯函数）。 | 提案 §5.1.5 / §8 |

#### 3.2.2 agent-api（对账 + 分布式协同 + Service 拆分 + HTTP 统一）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 8 项配置到 `config` 对象：新增严格解析 helper `toPositiveIntStrict(value, envName, fallback)`（缺省/空白取默认；显式非数字/<=0/小数 fail-fast 抛 `Invalid <ENV>: expected a positive integer`）与 `toIntegerStrict`（用于 `CLOUD_HOST_RECONCILE_INTERVAL_MS`，允许 `<=0` 关闭，非整数/非数字显式值 fail-fast）。变量：`cloudHostReconcileIntervalMs`（`CLOUD_HOST_RECONCILE_INTERVAL_MS`，默认 60000，`<=0` 关闭）、`cloudHostReconcileAfterMs`（`CLOUD_HOST_RECONCILE_AFTER_MS`，120000）、`cloudHostReconcileBatchSize`（`CLOUD_HOST_RECONCILE_BATCH_SIZE`，50）、`distributedLockTtlMs`（`DISTRIBUTED_LOCK_TTL_MS`，30000）、`distributedLockRenewIntervalMs`（`DISTRIBUTED_LOCK_RENEW_INTERVAL_MS`，10000）、`distributedLockWaitMs`（`DISTRIBUTED_LOCK_WAIT_MS`，30000）、`distributedLockCallbackWaitMs`（`DISTRIBUTED_LOCK_CALLBACK_WAIT_MS`，4000）、`modelRefreshPendingTtlMs`（`MODEL_REFRESH_PENDING_TTL_MS`，300000）；既有 `CLOUD_STORAGE_RECONCILE_MS` 口径不变。 | 提案 §5.1.2/§5.1.3/§5.1.4/§6.2.1；裁决 C2/C4 |
| `servers/agent-api/src/config/index.test.ts` | 修改 | 新增 8 项默认值/覆盖/非法显式值 fail-fast 用例（`cloudHostReconcileIntervalMs` 允许 `0` 与负数关闭、非数字/小数 fail-fast；其它正整项 `0`/`-1`/`abc`/`1.5` fail-fast）；原可选布尔用例回归。 | 裁决 C4 |
| `servers/agent-api/src/models/cloud-container.ts` | 修改 | 只读镜像显式声明 `mustFailure: { type: Boolean, default: false }`（保留 `strict: false` 兼容其它写方字段，零迁移）；其余字段/索引不变。 | 提案 §4.1；上游审核待确认 1 / 裁决 C1 |
| `servers/agent-api/src/models/cloud-container.test.ts` | 新增（或并入现有模型测试） | 断言 schema 声明 `mustFailure` 默认 false、`strict:false` 保留、集合名 `cloudcontainers`、写入/读取不新增索引。 | 裁决 C1 |
| `servers/agent-api/src/services/distributed-lock.ts` | 新增 | Redis 分布式锁原语（复用 `getRedisClient()`，默认前缀 `agent-api:lock:`）：Lua 脚本 `RELEASE_SCRIPT`（token 匹配才 DEL）、`RENEW_SCRIPT`（token 匹配才 PEXPIRE）、`TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT`（`lockKey` 不存在则 `SET lockKey token PX ttlMs` 并 `DEL pendingKey` 返回 `ACQUIRED`；存在则 `SET pendingKey 1 PX pendingTtlMs` 返回 `MARKED_PENDING`，**统一毫秒 `PX`** 承接 `MODEL_REFRESH_PENDING_TTL_MS`）、`RELEASE_OR_CONTINUE_SCRIPT`（token 匹配时：pending 存在则 `DEL pendingKey` 保持锁返回 `CONTINUE`；否则 `DEL lockKey` 返回 `RELEASED`；token 不匹配返回 `LOST`）。导出 `DistributedLock` 类：`acquire(key, {ttlMs, waitMs, renewIntervalMs})`（`SET key token NX PX ttlMs`，本地退避+抖动等待直到 `waitMs`；超时抛 `LockAcquireTimeoutError`；获取后按 `renewIntervalMs`（默认 TTL/3 或配置）Lua 续租，续租失败/锁丢失记 `lease-renew-failed`/`lease-lost` 并置 handle.lost，业务结束仍按 token 安全释放；日志组件 `distributed-lock`）、`tryAcquire(key, {ttlMs, renewIntervalMs})`（非阻塞返回 handle 或 null）、`tryAcquireOrMarkPending(key, pendingKey, {ttlMs, pendingTtlMs, renewIntervalMs})`（返回 `{ status:'ACQUIRED', handle } \| { status:'MARKED_PENDING' }`）、`releaseOrContinue(handle, pendingKey)`（返回 `CONTINUE`/`RELEASED`/`LOST`，`CONTINUE` 时不释放 handle 续租继续持有）、`withLock(key, task, options)`；Redis 连接/命令异常：尝试阶段抛 `LockBackendUnavailableError`（记 `backend-unavailable`），续租异常记 `lease-renew-failed` 不抛业务、释放异常仅告警；token 使用 `crypto.randomBytes(16).toString('hex')`；键仅内部资源 ID，不含凭据。可注入 redis 客户端/clock/random/timer 便于单测（支持 in-memory fake）。 | 提案 §4.2 / §5.1.3；审核通过结论；裁决 C2/C8 |
| `servers/agent-api/src/services/distributed-lock.test.ts` | 新增 | 使用真实 Redis（或与 Lua 语义等价的 in-memory fake，若使用真实 Redis 需显式 skip 标记）覆盖：互斥不覆盖他人锁、安全释放只删自身 token、续租延长 TTL、续租丢锁告警不破坏业务、等待超时抛 `LockAcquireTimeoutError`、非阻塞未获取返回 null、`tryAcquireOrMarkPending` ACQUIRED（清旧 pending）/MARKED_PENDING（写 pending 且 PX 毫秒 TTL 落在 (0,pendingTtlMs]）、`releaseOrContinue` CONTINUE（删 pending 保锁）→ 下一轮 → RELEASED（删锁）、LOST（不删锁）、获取/释放竞态顺序（先释放后 pending 无丢唤醒；先写 pending 后释放返回 CONTINUE）；Redis 不可用分类 `LockBackendUnavailableError`。 | 提案 §4.2 / §5.1.3 / §8；审核通过结论 |
| `servers/agent-api/src/services/distributed-keyed-mutex.ts` | 新增 | `DistributedKeyedMutex`：构造 opts `{ keyBuilder?, ttlMs, renewIntervalMs, waitMs, fallbackToLocal, redis?, logger }`；`runExclusive(key, task, { waitMs?, lockKey? })` 先在进程内 `KeyedMutex` 按 key 排队（保留既有 `AsyncLocalStorage` 非可重入检测与 `KeyedMutex re-entrant lock detected for key: ...` 错误语义，命中本地队列后不再争用 Redis），再经 `DistributedLock.acquire` 争用 Redis 跨副本锁（`waitMs` 有界），执行 task 期间持有并续租、结束安全释放；`lockKey` 默认 `cloud-host:host:<id>` / `user:<userId>`（由调用方传 key 已是后缀，构造器统一拼前缀 `agent-api:lock:`；cloud-host-service 使用 `cloud-host:host:<id>`、`cloud-host:user:<userId>`）；Redis 不可用（`LockBackendUnavailableError` 或 `getRedisClient` 异常）：记 `backend-unavailable` + `fallback-local` warn 并回退本地 `KeyedMutex` 执行（仅协调精度降级，CAS/幂等兜底）；等待 Redis 锁超时抛 `LockAcquireTimeoutError`；`runDetached` 保留本地等待语义供兼容。支持注入默认定时/等待参数并按调用覆写 `waitMs`。 | 提案 §4.2 / §5.1.4；裁决 C5 |
| `servers/agent-api/src/services/distributed-keyed-mutex.test.ts` | 新增 | 覆盖：同 key 本地排队串行、同实例不同 key 并行、跨两个 `DistributedKeyedMutex` 实例（共享 fake Redis）同 key 互斥、释放后下一个获取、等待超时抛错、重入同 key 抛既有错误、Redis 不可用回退本地且记录 `fallback-local`/`backend-unavailable`、默认/覆写 `waitMs` 生效、键名 `agent-api:lock:cloud-host:host:<id>` / `cloud-host:user:<id>` 正确。 | 提案 §5.1.4；裁决 C5 |
| `servers/agent-api/src/services/cloud-host-reconciler.ts` | 新增 | 新增对账模块：常量 `CLOUD_HOST_RECONCILE_LOCK_KEY = 'cloud-host-reconcile'`（经 `DistributedLock` 生成 `agent-api:lock:cloud-host-reconcile`）、`RECONCILE_CONCURRENCY = 5`、`RECONCILE_LOCK_TTL_MS = 60000`、`RECONCILE_RENEW_INTERVAL_MS = 20000`。导出纯函数 `resolveReconcileAction(hostStatus, container, now)` 与 `buildReconcilerTerminalStorage(container)`（与 cloud-controller `buildTerminalStorageState` 同口径：`id/archiveStatus/archiveId?/archiveSkipped?`，仅 `archiveSkipped===true` 携带该字段；未挂载/无 storageId 返回 null）。`CloudHostReconciler` 类（依赖注入 `cloudHostService`/`lock`/`now`/logger，默认使用单例与 `getRedisClient`；logger child `cloud-host-reconcile`）：`reconcileOnce()`：① `lock.tryAcquire(CLOUD_HOST_RECONCILE_LOCK_KEY,{ttlMs:60000,renewIntervalMs:20000})`，未获取记 debug skip；Redis 不可用（`LockBackendUnavailableError`）warn 跳过本轮；② `runWithWorkspace(undefined, ...)` 下查候选 `CloudHost.find({ status:{$in:['STARTING','STOPPING']}, deletedAt:null, containerId:{$nin:[null,'']} , updatedAt:{$lte:new Date(now-afterMs)} }).sort({updatedAt:1}).limit(batchSize).select('_id status containerId storageId ...').lean()`（复用既有 `cloud_host_status_deleted` 索引，不新增索引）；③ 过滤有效 ObjectId `containerId`，在 `runWithWorkspace(undefined)` 下单次批量查 `CloudContainer.find({_id:{$in:...}}).select('_id status exitReason mustFailure storageId storageArchiveStatus storageArchiveId storageArchiveSkipped').lean()`；④ 批次内受控并发（≤5）逐台处理，单台 try/catch 记 `host-reconcile-failed` 继续：按 `resolveReconcileAction`：`STARTING`+`online` → `cloudHostService.handleReady(id)`；`STARTING`/`STOPPING`+`exited`/`failed`（`exited` 且非 `mustFailure` → `stopped`；`failed` 或 `mustFailure===true` → `failed`；`reason=exitReason ?? undefined`；`storage=buildReconcilerTerminalStorage(container)`）→ `cloudHostService.handleTerminal(id, {status, reason?, storage?})`；`destroying` 或其它中间态（creating/connecting/initializing；STOPPING+online；镜像缺失/非法 containerId）不改写，记 `skipped-no-evidence`（destroying 额外 warn），返回统计并记 `host-reconciled`（`fromStatus/toStatus/evidence`）；⑤ `finally` 释放巡检锁；返回 `{scanned, ready, terminal, skipped, failed}` 或等价统计。不以任何方式直接写 `cloudhosts`，不向用户暴露跨租户结果。`startCloudHostReconciler(intervalMs, deps?)`：`intervalMs<=0` 不启动（返回 null/debug）；否则立即注册周期 `setInterval`（unref），每次 `void reconciler.reconcileOnce().catch(err => logger.error({event:'tick-failed', err}, ...))`；返回 handle/timer（供测试 stop）。 | 提案 §5.1.2；PRD 功能点 3；审核通过结论（终态证据/containerId null/索引复用）；裁决 C3/C9/C10 |
| `servers/agent-api/src/services/cloud-host-reconciler.test.ts` | 新增 | 覆盖：候选过滤（仅 `STARTING/STOPPING`、`deletedAt:null`、`containerId` 非空且非 null、`updatedAt <= now-afterMs`、批次上限、按 updatedAt 升序）；`containerId:null` 不被扫描；跨租户主机均被扫描且查询在无工作区上下文执行（mock/断言 `runWithWorkspace` 清空）；证据映射 `STARTING+online→handleReady`；`STARTING+exited`（非 mustFailure）→ `handleTerminal({status:'stopped'})`；`STARTING/STOPPING+failed` 或 `exited+mustFailure=true` → `failed` + reason；`stopping+exited`→`stopped`；`destroying` 不调用 handleTerminal（且 warn）；`creating/connecting/initializing`、`STOPPING+online`、镜像缺失/非法 id 不调用处理并记 `skipped-no-evidence`；storage 快照映射（`storageId`/`archiveStatus`/`archiveId`/仅 true 携带 `archiveSkipped`、无 storageId 为 null）；并发≤5；单台 `handleReady`/`handleTerminal` 抛错不影响同批其他主机并计入 failed；锁未获取跳过、Redis 不可用跳过并 warn、结束后释放锁；`handleTerminal` 锁等待超时按单台失败隔离；`startCloudHostReconciler(0)` 不启动。（CloudHostService 与 CloudContainer 模型 mock；锁用 fake。） | 提案 §5.1.2 / §8；裁决 C3/C9/C10 |
| `servers/agent-api/src/services/cloud-host-model-push.ts` | 修改 | 保持 `MODEL_PUSH_CONCURRENCY=5`、单轮 `workspaceMemo`、providerSync 批量会话查询、单台失败隔离、缺失字段跳过、`pushModelProvisionForAllRunning` 等对外语义。① 抽离全局/租户触发协调：`applyGlobalModelRefresh()` 通过 `DistributedLock` 以 `lockKey='model-refresh:global'`、`pendingKey='agent-api:model-refresh:pending:global'`（注意键前缀：lock 最终 `agent-api:lock:model-refresh:global`，pending 最终 `agent-api:model-refresh:pending:global`，构造协调器时显式传完整键）执行 `runSingleFlight`：获取侧 `tryAcquireOrMarkPending`；`ACQUIRED` 后启动续租，循环执行 `runGlobalRefreshOnce()`（含 `pushModelProvisionForAllRunning` + `invalidateAllAcpOptions` + `providers-sync-push` best-effort），每轮结束 `releaseOrContinue(handle,pendingKey)`：`CONTINUE` → 继续下一轮按最新配置重算；`RELEASED` → 结束；`LOST` → 记 `lease-lost` 结束；轮次异常 catch warn 后仍按 pending 决定是否继续；持有者中途丢锁不破坏当前轮，后续触发重新竞争。② `pushModelProvisionForTenant(tenantId)` 同构使用 `lockKey='model-refresh:tenant:<tenantId>'`、`pendingKey='agent-api:model-refresh:pending:tenant:<tenantId>'`：每轮重新 `listRunningHosts({tenantId})` + `runModelPushRound(hosts)`，保留空 tenantId 立即返回；获取失败 `MARKED_PENDING` 立即返回不阻塞调用方（对应 GraphQL mutation fire-and-forget 不等多轮）。③ pending TTL 由 `config.modelRefreshPendingTtlMs` 以毫秒 `PX` 传入 Lua；lock TTL 使用 `config.distributedLockTtlMs`（或每键默认 30000），续租间隔 `config.distributedLockRenewIntervalMs`。④ Redis 不可用：记 `backend-unavailable`/`fallback-local` warn 并回退既有进程内 single-flight（全局布尔变量/租户 `Map<tenantId, {running,pending}>`，同 tick 合并 + 轮次中补跑）；推送为 best-effort 不回滚配置保存。⑤ 不改变 `POST /internal/model-config/refresh` 202 异步口径与 router。 | 提案 §5.1.3；PRD 功能点 4；审核通过结论；裁决 C2/C8 |
| `servers/agent-api/src/services/cloud-host-model-push.test.ts` | 修改 | 保留全部既有 T-CP1~3 / T-CHLP-PUSH1~8 用例并适配分布式协调器（mock `distributed-lock` 的协调器/注入 in-memory fake Redis，使既有 single-flight 合并/补跑断言在分布式路径下等价验证）；新增：并发两个协调器实例（共享 fake Redis）同时触发只执行一轮；轮次中触发记录 pending 并在结束后按最新配置补跑；`releaseOrContinue` CONTINUE 循环重算列表/配置、RELEASED 清理锁；pending TTL 以毫秒 `PX` 写入（断言 fake 记录）；丢锁 `LOST` 记 `lease-lost` 且不重复删锁；Redis 不可用回退进程内 single-flight 并记 `fallback-local`；租户维度按 tenantId 独立锁互不阻塞；`pushModelProvisionForTenant` 空 tenant 不触达协调器。 | 提案 §5.1.3 / §8；审核通过结论 |
| `servers/agent-api/src/services/cloud-controller-client.ts` | 修改 | 抽出单一私有请求核心 `requestCore<T>(path, init, onHttpError)`：未配置 baseUrl/token → 抛 `CloudControllerUnavailableError`（不发 fetch）；统一 `Content-Type: application/json`、`Authorization: Bearer <token>`（合并/保留 `init.headers` 覆盖顺序与现状一致）、`AbortController` 超时（`DEFAULT_TIMEOUT_MS=30000`）、fetch 网络异常/超时归一、成功响应 JSON 解析异常归一 `CloudControllerUnavailableError`。错误映射策略参数化：`'unavailable'`（既有 `request()` 语义：任意非 2xx、网络/超时/解析失败统一抛 `CloudControllerUnavailableError`，不改 message `control plane unavailable`）；`'detailed'`（既有 `requestWithError()` 语义：非 2xx 解析 `{ error, message }` 抛 `CloudControllerRequestError(status, code?, message?)`，解析失败保留 `HTTP_<status>`；2xx JSON 解析失败抛 `CloudControllerUnavailableError`）。所有公共方法（`startHarness`/`refreshHarnessSpecs`/`listContainers`/`destroyContainer`/`pushHarnessModels`/`startRuntimeWorkload`/`startRuntimeScript`/日志/存储/工作负载/升级等）签名与错误策略保持逐方法不变（`request` 方法使用 `'unavailable'`，`requestWithError` 方法使用 `'detailed'`）；既有导出错误类与 `cloudControllerClient` 单例不变。 | 提案 §5.1.5；PRD 功能点 5；裁决 C11 |
| `servers/agent-api/src/services/cloud-controller-client.test.ts` | 修改 | 新增底层用例：未配置不发 fetch 抛 Unavailable；网络错误/超时（fake timers 验证 AbortController）归一；2xx 非 JSON 解析失败归一；`request` 策略 4xx/5xx 均抛 Unavailable；`requestWithError` 策略 4xx/5xx 解析 `{error,message}` 为 `CloudControllerRequestError(status,code,message)`、非 JSON body 回退 `HTTP_<status>`、空 message 行为保持；请求头一致（Bearer + Content-Type + 自定义 headers）；既有公共方法回归。 | 提案 §5.1.5 / §8 |
| `servers/agent-api/src/services/cloud-host/`（新增目录）：`shared.ts` / `lifecycle.ts` / `callbacks.ts` / `presenter.ts` | 新增 | 按提案 §2.3 拆分 `cloud-host-service.ts` 职责（保持内部模块依赖单向：`shared` 无反向依赖；`callbacks` 依赖 `presenter` + `shared`；`lifecycle` 依赖 `presenter` + `shared`，不依赖 `callbacks` 实现；`presenter` 只做映射/错误转换）：`shared.ts` 定义 `CloudHostServiceDeps`、`Doc`、类型/常量（`ACTIVE_STATUSES`、`HARNESS_*`、`CLOUD_HOST_AGENT_GEAR_MIN_VERSION`、`MIN_HARNESS_SPECS_WORKER_VERSION`、版本解析 helper）与共享工具；`lifecycle.ts` 承载 `getCapabilities`/`create`/`stop`/`stopImpact`/`delete`/`list`/`countActiveSessionsByControllerIds`/`upgradeCloudHostAgentGear`/`findRawHost*`/`findOwnedRawHostByController`/`defaultWorkingDirectory`/`getAgentGearVersionInfo`/`reclaimStartedContainer` 等查询与生命周期编排，全部 CAS/校验/扣费退款/事件顺序/错误文案保持不变；`callbacks.ts` 承载 `handleReadyLocked`/`handleTerminalLocked`/`refundUnreadyHost`/`confirmStorageAttached`/`syncStorageOnTerminal`（幂等、早退补副作用、默认会话、退款、存储联动与 Key 撤销逐条保持）；`presenter.ts` 承载 `mapCloudHost`、`resolveDefaultWorkingDirectoryPath`、`mapAgentGearUpgradeError`、`toCloudHostGraphQLError` 与公开错误白名单/前缀。 | 提案 §2.3 / §5.1.5；PRD 功能点 5；裁决 C11 |
| `servers/agent-api/src/services/cloud-host-service.ts` | 修改（门面） | 保留 `CloudHostService` 类、`cloudHostService` 单例、全部既有公共方法与导出常量/纯函数/类型（`CLOUD_HOST_AGENT_GEAR_MIN_VERSION`、`MIN_HARNESS_SPECS_WORKER_VERSION`、`HARNESS_MIN_AGENT_GEAR_VERSION`、`resolveAgentGearMinVersion`、`resolveDefaultWorkingDirectoryPath`、`mapAgentGearUpgradeError`、`toCloudHostGraphQLError`、各接口/类型）；`hostMutex` / `userMutex` 改为 `DistributedKeyedMutex`：`userMutex` 键 `cloud-host:user:<userId>`（等待 `config.distributedLockWaitMs`）、`hostMutex` 键 `cloud-host:host:<id>`（`stop`/`delete` 等待 `distributedLockWaitMs`；`handleReady`/`handleTerminal` 等待 `distributedLockCallbackWaitMs`）；构造支持依赖注入 `deps.hostMutex` / `deps.userMutex` / `deps.lockDeps`（测试用 fake/本地回退）；`stop`/`delete`/`create` 捕获 `LockAcquireTimeoutError` 映射为既有 `control plane unavailable`（不改公开文案/白名单）；`handleReady`/`handleTerminal` 超时不吞、向上抛出由路由返回 500 供 Outbox 重试、由 Reconciler 单台隔离（同时保留 `withSpan` 名称与属性）；门面方法委托对应模块并保持调用日志/副作用/返回值一致。 | 提案 §5.1.4 / §5.1.5；PRD 功能点 4/5；裁决 C5/C11 |
| `servers/agent-api/src/services/cloud-host-service.test.ts` + `services/cloud-host/*.test.ts` | 修改 / 新增 | 既有全部用例（create/stop/delete/callbacks/cloud storage attachment/list/stopImpact）不改断言语义通过（默认注入无 Redis 的本地回退或 mock 分布式锁，避免测试触达真实 Redis）；新增互斥测试：stop/delete/handleReady/handleTerminal 使用 `agent-api:lock:cloud-host:host:<id>`、create 使用 `:user:<userId>`；用户等待超时映射 `control plane unavailable`；回调等待超时抛错（供 500）；Redis 不可用回退本地并记日志；拆出 `cloud-host/*.test.ts` 锁定模块入口等价（无返回值写操作、CAS 过滤、错误文案、存储联动/退款/默认会话）。 | 提案 §5.1.4/§5.1.5 / §8；裁决 C5/C11 |
| `servers/agent-api/src/services/cloud-storage/`（新增目录）：`shared.ts` / `crud.ts` / `callbacks.ts` / `reconciler.ts` / `presenter.ts` | 新增 | 按提案 §2.3 拆分：`shared.ts` 定义类型（`ArchiveCallbackInput`、`UsageCallbackInput`、`RestoreCallbackInput`、`AttachStorageInput`、`CloudStorageServiceDeps`）、`Doc`、常量 `CLOUD_STORAGE_NAME_MAX`/`SIZE_*`/`ARCHIVE_SPACE_CAPACITY_GI`/`ARCHIVING_RECONCILE_AFTER_MS`、`iso`/`str` 与共享工具、`assertWorkspaceWritable` 调用；`crud.ts` 承载 `create`/`list`/`get`/`getSummary`/`getSummariesByIds`/`destroy`/`retryArchive`/`refreshUsage`/`attachStorage`/`markAttached`/`releaseStorage`/`detachToIdle`/`markArchiving`/`recordContainer`/`archive`/`restoreToArchive`/`fork`（所有状态机/CAS/计费/控制面调用/回滚/错误文案逐项保持）；`callbacks.ts` 承载 `handleRestoreCallback`/`handleArchiveCallback`/`handleUsageCallback`（幂等/archiveId 周期/终态单调/计费费率切换不变）；`reconciler.ts` 承载 `reconcileFromTerminal`/`reconcileARCHIVING`/`reconcileRESTORING`（查询条件/阈值/limit 20/逐条失败隔离不变）；`presenter.ts` 承载 `mapArchive`/`mapRestore`/`mapStorage`/`present`/`presentMany`（返回形状/隐藏字段不变）。 | 提案 §2.3 / §5.1.5；PRD 功能点 5 |
| `servers/agent-api/src/services/cloud-storage-service.ts` | 修改（门面） | 保留 `CloudStorageService` 类、`cloudStorageService` 单例及全部既有导出常量/纯函数/类型（`sanitizeArchiveName`、`archiveTimestamp`、`buildArchiveFileName`、`assertStorageName`、`assertStorageSize`、`isArchiveTerminal`、`isRestoreTerminal`、`fallbackStorageQuote`、`toCloudStorageGraphQLError`、`scheduleCloudStorageReconcile`、`ARCHIVING_RECONCILE_AFTER_MS` 等）；内部组合 CRUD/Callbacks/Reconciler/Presenter 并共享依赖（controllerClient/billing/logger）；`scheduleCloudStorageReconcile(intervalMs, deps?)` 接入分布式巡检锁：per-replica 定时器（默认/最短 60s、启动即跑首个 tick、`unref` 不变）；每次 tick 先 `lock.tryAcquire('cloud-storage-reconcile', {ttlMs:60000, renewIntervalMs:20000})`（键 `agent-api:lock:cloud-storage-reconcile`）：获取成功启动续租并顺序执行 `reconcileARCHIVING()` → `reconcileRESTORING()`（保持错误告警）再 `finally` 释放；未获取记 debug 跳过；Redis 不可用（`LockBackendUnavailableError`）记 warn 跳过本轮，下轮重试；支持注入 lock/logger 便于单测；门面方法委托模块，签名/返回/日志/并发语义等价。 | 提案 §5.1.4 / §5.1.5；PRD 功能点 4/5；裁决 C8/C11 |
| `servers/agent-api/src/services/cloud-storage-service.test.ts` + `services/cloud-storage/*.test.ts` | 修改 / 新增 | 既有全部用例不改断言语义通过；新增 `scheduleCloudStorageReconcile` 分布式锁用例（定时器 fake timers 或注入 interval=0? 注：函数下界 60s，可注入 fake lock/logger 直接调用返回的 tick 或导出 `runCloudStorageReconcileTick` 供测试）：获取锁成功才依次执行 ARCHIVING→RESTORING 并释放；未获取 debug 跳过不执行；Redis 不可用 warn 跳过不执行；执行中续租/长耗时保持锁、结束后可再次获取；下界/默认周期/unref 回归；新增模块等价测试覆盖拆分后 CAS/回调/对账/展示映射与写后返回。 | 提案 §5.1.4/§5.1.5 / §8；裁决 C8/C11 |
| `servers/agent-api/src/index.ts` | 修改 | 导入 `startCloudHostReconciler`；在 `app.listen` 回调中（既有 `scheduleCloudStorageReconcile(config.cloudStorageReconcileMs)` 旁）调用 `startCloudHostReconciler(config.cloudHostReconcileIntervalMs)`（`intervalMs <= 0` 内部不启动，timer `unref`）；启动顺序保持：Mongo 连接/迁移 → Redis 初始化（失败仅 warn 不阻断）→ `app.listen` 注册后台调度；不改动路由挂载与上下文工厂；`cloudStorageService`/`cloudHostService` 导入路径不变（门面）。 | 提案 §7；PRD 功能点 3/4 |
| `servers/agent-api/src/routes/internal-cloud-host.ts` / `internal-cloud-storage.ts` / `internal-model-config.ts` | 零改动（审计） | 内部端点路径/鉴权/请求解析/响应码不变；`handleReady`/`handleTerminal` 抛出的锁等待超时由现有 catch 分支返回 500 `INTERNAL_ERROR`（满足 Outbox 重试预算）；`POST /internal/model-config/refresh` 202 与 `setImmediate` 异步口径不变；存储回调路由不变。仅需回归测试确认。 | 提案 §3.1 / §5.1.4 |
| `servers/agent-api/src/routes/internal-cloud-host.test.ts` / `internal-model-config.test.ts` | 修改（仅必要回归） | 保持既有断言语义；如门面拆分/互斥注入影响 mock，按新注入路径最小更新；新增 1 条锁等待超时向上抛出映射 500 的回归（可 mock service 抛 `LockAcquireTimeoutError`）。 | 提案 §5.1.4 |

#### 3.2.3 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | `POST /internal/billing/api-keys/revoke-by-host` 已存在且按 `cloudHostId` 幂等返回 `{success:true,revoked}`（非法 ID 400 `INVALID_BODY`、异常 500）；本次仅由 `cloud-controller` Outbox 单次投递调用，请求/响应形态与鉴权不变；admin-api 对 `cloudcallbackoutbox` 无读写职责（该集合由 cloud-controller 独占写）。不新增模型/迁移/索引。 |
| `servers/controller-api` | 零改动 | 不参与云容器生命周期回调、Outbox、对账或 agent-api 分布式锁；控制器连接/会话中继契约不变。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 工作容器与回调/对账链路无协议变更；`/worker` 连接、工作负载与模型下发消费协议不变。 |

### 3.3 frontend

#### 3.3.1 agent-web

零代码改动。理由：本次无任何 GraphQL / REST 契约变更，无页面、字段、文案、视觉样式或交互变化（PRD §3.4 明确「没有新的页面交互，所有页面与现有操作流程逐字保持零回归」）；`docs/engineering/ui-ux-standards.md` 无适用改动（无新增 UI 组件/布局/颜色/字号）。受影响页面（云容器区域、设置中心云容器列表、创建对话框、云容器详情/会话、云存储列表、模型与供应商设置）仅因后端状态可靠收敛而受益，前端轮询/查询与展示口径不变。回归命令：

```bash
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
```

#### 3.3.2 admin-web

零改动：管理后台不涉及云容器生命周期回调、对账、模型下发扇出或 agent-api 分布式锁；契约无变更、生成物无变化；无需 `graphql:codegen`。回归可执行 `pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test`（按 CI 常规）。

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/cloud-controller/src/models/callback-outbox.ts` + `index.ts` 启动 `syncIndexes` | 新增 / 修改 | 新增集合 `cloudcallbackoutbox` 与 4 索引；cloud-controller 启动在 DB 连接/迁移与 `BillingOutbox.syncIndexes()` 后执行 `CallbackOutbox.syncIndexes()`（失败 fail-fast，保证唯一索引可用）；无独立 migration 脚本。 |
| `servers/cloud-controller/src/config/index.ts` + `servers/agent-api/src/config/index.ts` | 修改 | 新增 12 项环境变量（见 §7.4），均有默认值且校验严格；无需修改 Aspire/Compose manifest（默认值即可运行；生产按需覆盖）。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Volume/镜像/Secret；新配置项有默认值，不改变部署拓扑；无需 `aspire publish` 产物更新（如团队环境需要调参由部署变量覆盖）。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增日志字段字典/脱敏规则/频道；新增日志使用 pino 原生签名、`logger.child({component})`、错误进 `err`、禁止 `console`（含 migrations）；禁止手改 vendor 副本。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；发布顺序 `cloud-controller` → `agent-api`；无数据回填/迁移回滚脚本；无 Secret 变更。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261221-feat-cloud-container-lifecycle-reliability.md` | 新增（本文件） | 本实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261221-feat-cloud-container-lifecycle-reliability-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/agent-api/cloud-container-lifecycle-reliability-support.ts` | 新增 | 本套件夹具/helper：复用 `tests/api/src/support/front-users.ts`、`funding.ts`、`workspace-fixtures.ts` 的 `createFrontUser`/`fundFrontUser`/`personalGlobalWorkspaceId`/`agentApiBaseUrl` 与 `cloud-host-callback.test.ts` 的直插云容器/工作区/控制器/主机及清理样板、`cloud-host-list-query-performance-support.ts` 的 `gql`/`gqlRaw`/`gqlError`/`waitFor`/`getDb`/`oid`/`createHarnessContainer`/`seedCloudHost`/`seedController` 等；新增 `seedCloudCallbackOutbox`、`readCloudCallbackOutbox`、`readIndexes`、`redisConnect`/`redisGet`/`redisDel`/`redisTtl`/`redisSetWithPx`、`seedCloudContainer`（含 `status`/`mustFailure`/`exitReason`/`storage*` 字段）、`seedCloudStorage`（含 `status`/`attachedCloudHostId`/`currentArchive`/`attached*`）、`postCloudController`（`DELETE /internal/containers/:id` + auth）、`postAgentInternal`（带 `INTERNAL_API_TOKEN`）、`waitForOutboxDelivered`/`waitForOutboxFailed`、`cleanupHostFixture`/`cleanupOutbox`/`cleanupRedisKeys`。 |
| `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts` | 新增 | 按 API spec 落地 `API-CCRL1~12`；不得以修改既有用例替代。 |
| 既有 API 回归（`tests/api/src/agent-api/cloud-host-callback.test.ts`、`cloud-host.test.ts`、`cloud-storage*.test.ts`、`model-config-push.test.ts`、`cloud-host-list-query-performance.test.ts`、`schema-index-invariants.test.ts`、`tests/api/src/cloud-controller/internal-api.test.ts`、`billing-events.test.ts`、`worker-handshake.test.ts` 等） | 修改（仅必要回归同步） | 不改变既有断言语义；新增集合/索引不影响既有 schema/index 不变量断言（若 `schema-index-invariants.test.ts` 枚举集合需按实际补充 `cloudcallbackoutbox` 只读校验则最小同步）；确认既有内部回调/模型推送/存储回调行为零回归。 |
| 后端单测全量 | 执行 | agent-api、cloud-controller、admin-api、controller-api 全量 Vitest + `build`；`no-console` 守卫（含 migrations）通过；`workspace-isolation`/`tenant-isolation` 回归通过；`harness-lifecycle.test.ts` 同步更新。 |
| 前端回归 | 零新增测试 | 执行 L1 `graphql:check`/`build` 与既有 L2 `test:unit`（无 UI 变更不新增组件测试）。 |
| L4 E2E 回归 | 零新增用例 | 既有云容器/云存储核心路径与 `@smoke` 精选回归（`tests/e2e/src/cloud-host*.spec.ts`、`cloud-storage*.spec.ts`），与 API 套件串行执行、禁止并行同一套服务。 |
| 领域模型复核 | 修改（仅如发现偏差） | 复核上游已同步 7 份文档：`docs/knowledges/domain/00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`70-模型网关/00-上下文概览.md`、`80-计费与计量/00-上下文概览.md`；实现期以代码为准，如字段/索引/键名/口径与文档不一致则回写并在 PR 说明。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **配置与模型事实切片**：先写 cloud-controller `config/index.test.ts` 4 项与 agent-api `config/index.test.ts` 8 项（默认/覆盖/非法 fail-fast/关闭语义）及 `models/callback-outbox.test.ts`（字段/索引/唯一/TTL）、`models/cloud-container` `mustFailure` 声明断言；再实现配置与模型声明。
2. **Outbox 模型/仓储切片**：先写 `callback-delivery.test.ts`（分类/退避/边界）与 `callback-outbox-repository.test.ts`（唯一幂等/租约/前序屏障/对齐/统计），再实现 `callback-delivery.ts`、`callback-outbox.ts`、`callback-outbox-repository.ts`。
3. **Outbox 投递器与钩子切片**：先写 `callback-outbox-dispatcher.test.ts`（顺序屏障/admin 独立/退避死信/重启续投/停机排空/未配置不入队/聚合日志）与客户端单次分类测试，再实现 dispatcher、客户端方法、`index.ts` 钩子入队与启停接线，最后删 `retryHarnessCallback` 并更新 `harness-lifecycle.test.ts`。
4. **StorageService 拆分切片**：先补充门面等价测试（共享状态/CAS/回调/无返回值写操作/导出面），再创建 `services/storage/*` 并逐方法迁移，保持既有 `storage-service.test.ts` 全程 GREEN；必要时小步移动（先 shared → PVC → 归档 → 操作单 → 巡检 → 门面委托）。
5. **分布式锁切片**：先写 `distributed-lock.test.ts`（Lua 语义、续租/释放/超时/竞态、pending PX）与 `distributed-keyed-mutex.test.ts`（跨实例互斥/本地排队/回退/超时），再实现两原语并接入 `CloudHostService`（先测 `cloud-host-service.test.ts` 新断言：锁键/超时映射/回退，再改门面互斥）。
6. **模型下发与云存储巡检单飞切片**：先改/扩 `cloud-host-model-push.test.ts`（双实例合并、补跑、LOST、Redis 不可用回退、pending PX）与云存储调度锁测试（单轮仅获取者执行/跳过/续租/释放），再实现模型推送分布式 single-flight 与 `scheduleCloudStorageReconcile` 锁包装。
7. **中间态对账切片**：先写 `cloud-host-reconciler.test.ts`（全部证据/跳过/storage 快照/并发/失败隔离/锁），再实现 `cloud-host-reconciler.ts`、`index.ts` 调度接入与 `cloud-container` `mustFailure`。
8. **HTTP 核心与两 Service 拆分切片**：先写 `cloud-controller-client.test.ts` 底层断言（超时/网络/非 JSON/双错误策略/请求头），再抽 `requestCore`；随后为 `CloudStorageService` / `CloudHostService` 模块拆分先补充等价测试，再移动代码并保留门面导出/单例/错误文案。
9. **L3 API 切片**：按独立 spec 编写 `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts`（可先 RED），启动 Aspire 后按真实缺陷修复实现，不放宽断言；串行跑新增与既有 API 回归。
10. **收口切片**：跑全量后端 build/test（按各项目 `package.json` 现有脚本）、前端 L1/L2 回归、L4 精选回归（串行）；复核领域模型文档。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `40-云资源与Harness`（云容器 / 容器运行时实例 / CloudCallbackOutbox） | `cloudcallbackoutbox` 为 `cloud-controller` 独占写的持久化回调待投递聚合（`eventId` 唯一幂等、快照 `payload`、租约认领、顺序屏障、退避死信）；`agent-api` 新增 `CloudHostReconciler` 以 `cloudcontainers` 只读镜像为证据驱动，复用 `handleReady`/`handleTerminal` 收敛中间态云容器，不直接写 `cloudhosts`；`CloudHostService` / `CloudStorageService` 拆分保持聚合方法边界与 CAS/幂等语义不变。 | 不新增/修改 CloudHost / CloudContainer / CloudStorage 聚合字段、状态机、归属与权限；`CloudCallbackOutbox` 仅存业务标识/状态/原因/存储摘要，不含任何凭据/请求头/敏感载荷；`payload` 为事件快照，补投不重读易变字段；对账系统任务显式清空工作区上下文但只经内部处理函数操作，结果不回显用户；`destroying` 不得作为可收口终态，避免提前释放存储；`containerId:null` 不进入对账候选（由 Outbox 与创建回滚兜底）。 |
| `70-模型网关`（运行期模型下发） | `applyGlobalModelRefresh` / `pushModelProvisionForTenant` 扩展为跨副本 single-flight（全局/租户维度，双侧原子 Lua + 待补跑标记）；单轮内工作区 memo / 活跃会话批量查询 / 并发上限 5 / 单台失败隔离保持。 | `ModelProvision` 仍为工作区可见模型/供应商纯函数计算结果；锁与 pending 仅协调元数据不含凭据/用户数据；pending TTL 毫秒口径；持有者丢锁不破坏当前轮；推送 best-effort 不回滚配置保存；`POST /internal/model-config/refresh` 202 异步口径不变。 |
| `80-计费与计量`（计费 Outbox 与生命周期回调边界） | 计费事件仍唯一走既有 `billingoutbox`（producer/eventId/published/claimed/repairOf 不变）；生命周期回调与终态关键撤销走新 `cloudcallbackoutbox`，两者独立、不共享幂等键与投递通道；终态退款/计费口径与幂等由既有 `handleTerminal`/`billingClient` 保持。 | 不改变计费事件载荷、退款规则、账单金额与出账口径；`cloudcallbackoutbox` 不承载计费事件；`onDestroyed` 计费入队与回调入队各自独立 try/catch，计费失败语义保持现状。 |
| `30-控制器` / `50-会话与交互` / `20-工作区` | 仅只读复用关系：`CloudHostReconciler` 查询显式清空工作区上下文、跨租户仅处理系统对账；终态/就绪仍经 `handleReady`/`handleTerminal` 走既有默认会话创建、会话结束、租户/工作区作用域与权限。 | 不修改 Session/Controller/Workspace 模型、索引、状态机或权限；分布式锁键仅含内部资源标识（cloudHostId/userId/tenantId/固定范围名），锁不作为授权依据；跨租户对账不扩大任何用户可见性。 |
| 其它上下文与子项目 | 零领域变更（admin-api / controller-api / agent-controller / 前端零代码改动；无新增事件/频道/错误码/权限点）。 | 保持契约与事件边界：无新增领域事件/MQ/WebSocket；新增日志事件仅为日志字段。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:check` + `tsc`/`build`）、L2 前端 unit/browser（本次零 UI 改动仅回归）、L3 后端 API 集成（独立 spec `20261221-feat-cloud-container-lifecycle-reliability-api-spec.md`，落地 `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts`）、L4 精简 E2E（既有云容器/云存储黄金路径回归）。多副本并发精确次数、Redis 宕机/续租失败分支与拆分等价性由单元测试锁定；L3 验证跨服务可观察事实（Mongo 集合/索引、`cloudhosts` 状态与副作用、Redis 键与锁/pending 语义、送达结果）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 配置与模型声明 | 12 项新配置默认/覆盖/fail-fast/`<=0` 关闭；`cloudcallbackoutbox` 字段/4 索引/unique/TTL；`CloudContainer` `mustFailure` 默认 false 与 `strict:false` | `servers/cloud-controller/src/config/index.test.ts`、`servers/cloud-controller/src/models/callback-outbox.test.ts`、`servers/agent-api/src/config/index.test.ts`、`servers/agent-api/src/models/cloud-container.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/config/index.test.ts src/models/callback-outbox.test.ts`；`pnpm --dir servers/agent-api test -- run src/config/index.test.ts src/models/cloud-container.test.ts` |
| 后端 unit | Outbox 分类/仓储/投递器 | T-CCRL-CB1~12：eventId 幂等、分类边界、退避上限/±20%、租约认领互斥/过期重认领、顺序屏障（`(target,hostId)`、同毫秒优先级/`_id`、对齐 `nextAttemptAt`、`admin-api` 不被阻塞）、死信、未配置不入队、载荷快照（reason 缺省/存储字段/archiveSkipped）、启动恢复/停机排空、聚合日志（不逐条 info）；客户端单次分类与既有回调回归 | `servers/cloud-controller/src/services/callback-delivery.test.ts`、`callback-outbox-repository.test.ts`、`callback-outbox-dispatcher.test.ts`、`agent-api-client.test.ts`、`admin-billing-client.test.ts`、`harness-lifecycle.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/services/callback-delivery.test.ts src/services/callback-outbox-repository.test.ts src/services/callback-outbox-dispatcher.test.ts src/services/agent-api-client.test.ts src/services/admin-billing-client.test.ts src/harness-lifecycle.test.ts` |
| 后端 unit | StorageService 拆分等价（cloud-controller） | 既有 `T-CC-AR*`/`T-CC-U1`/`T-CC-D1`/`T-CC-RS1`/`T-CC-AR4`/`T-AR4`/`T-RS4`/`T-OP*`/`T-SKIP4b` 全部通过；模块入口等价、导出面完整、共享状态/互斥/回调重投/无返回值写操作 | `servers/cloud-controller/src/services/storage-service.test.ts`、`services/storage/*.test.ts` | `pnpm --dir servers/cloud-controller test` |
| 后端 unit | 分布式锁与 keyed 互斥 | T-CCRL-LOCK1~10：互斥/安全释放/续租/丢锁告警/等待超时；`tryAcquireOrMarkPending` ACQUIRED 清旧 pending/MARKED_PENDING 写 pending（PX 毫秒）/`releaseOrContinue` CONTINUE→RELEASED/LOST/双侧竞态；`DistributedKeyedMutex` 本地排队/跨实例互斥/重入错误保留/超时/Redis 不可用回退本地并告警；`CloudHostService` 锁键与超时映射 | `servers/agent-api/src/services/distributed-lock.test.ts`、`distributed-keyed-mutex.test.ts`、`cloud-host-service.test.ts`、`cloud-host/*.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/distributed-lock.test.ts src/services/distributed-keyed-mutex.test.ts src/services/cloud-host-service.test.ts src/services/cloud-host` |
| 后端 unit | 模型下发 single-flight | T-CCRL-PUSH-SF1~8 + 既有 T-CP*/T-CHLP-PUSH*：双实例并发只跑一轮、轮次中触发补跑重算、CONTINUE/RELEASED/LOST、pending TTL PX、Redis 不可用回退进程内、租户维度隔离、工作区 memo/批量会话/并发 5/失败隔离回归 | `servers/agent-api/src/services/cloud-host-model-push.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-model-push.test.ts` |
| 后端 unit | 云存储对账分布式化 | T-CCRL-RECON-LOCK1~5：仅获取锁者执行 ARCHIVING→RESTORING、未获取 debug 跳过、Redis 不可用 warn 跳过、执行期续租、结束释放、默认/最小周期/unref 回归；既有 `T-OP2`/`reconcile*` 回归 | `servers/agent-api/src/services/cloud-storage-service.test.ts`、`services/cloud-storage/*.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-storage-service.test.ts` |
| 后端 unit | 中间态对账 | T-CCRL-REC1~10：候选过滤/陈旧阈值/批次/`containerId:null` 排除/无工作区上下文；证据 `online→ready`、`exited`/`failed`/`mustFailure`→terminal（含 reason 与 storage 快照）、`destroying` 跳过、中间态/缺失跳过与告警；并发≤5、单台失败隔离；锁未获取/不可用/释放；`start(0)` 禁用 | `servers/agent-api/src/services/cloud-host-reconciler.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-reconciler.test.ts` |
| 后端 unit | Service 拆分与 HTTP 统一 | T-CCRL-HTTP1~6：未配置/超时/网络/非 JSON/两种错误映射/请求头一致；`CloudHostService` / `CloudStorageService` 既有全量断言（create/stop/delete/callbacks/存储联动/归档/复原/fork/回调幂等/门面导出与错误文案）零回归 | `servers/agent-api/src/services/cloud-controller-client.test.ts`、`cloud-host-service.test.ts`、`cloud-storage-service.test.ts`、`services/cloud-host/*.test.ts`、`services/cloud-storage/*.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-controller-client.test.ts src/services/cloud-host-service.test.ts src/services/cloud-storage-service.test.ts` |
| 后端全量回归 | 其余服务 | agent-api / cloud-controller / admin-api / controller-api / agent-controller 全量单测、build（按各项目 `package.json` 现有脚本）、`no-console` 守卫、租户/工作区隔离回归、契约守卫 | 各服务 `src/**/*.test.ts` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`；`pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build`；`pnpm --dir servers/admin-api test && pnpm --dir servers/controller-api test`；`pnpm --dir packages/agent-controller test` |
| 前端 L1/L2 | 静态契约与既有回归 | 契约零改动，`graphql:check`/`build` 通过；既有 `agent-web` unit/browser 通过；`admin-web` build/test 回归（无新增 UI 断言） | `apps/agent-web/src/**`、`apps/admin-web/src/**` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test:unit`；`pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test` |
| L3 API 集成 | 跨服务可观察行为 | 独立 spec `API-CCRL1~12`：Outbox 入库/认领/投递/顺序屏障/死信/租约续投/索引、销毁钩子入队、对账证据收敛（含 destroying 跳过/storage 快照/跨租户）、模型刷新单飞可观察面与锁清理、并发回调幂等与锁释放、内部端点契约回归 | `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts` + `-support.ts` | `pnpm --dir tests/api test -- run src/agent-api/cloud-container-lifecycle-reliability.test.ts` |
| L3 API 回归 | 既有套件 | `cloud-host-callback.test.ts`、`cloud-host.test.ts`、`cloud-storage*.test.ts`、`model-config-push.test.ts`、`cloud-host-list-query-performance.test.ts`、`schema-index-invariants.test.ts`、`tests/api/src/cloud-controller/*.test.ts` 等保持通过 | `tests/api/src/**` | `pnpm --dir tests/api test`（串行） |
| L4 E2E | 跨服务黄金路径回归 | 既有云容器/云存储核心路径（`cloud-host.spec.ts`、`cloud-host-readonly.spec.ts`、`cloud-storage.spec.ts`、`cloud-storage-archive-optimization.spec.ts` 等）与 `@smoke` 通过；不新增 UI 用例（本次零 UI 变更） | `tests/e2e/src/cloud-host*.spec.ts`、`cloud-storage*.spec.ts` | `pnpm --dir tests/e2e run test:smoke` 与相关 spec（与 API 串行，禁止并行） |

**回归底线**：既有 `cloud-host-callback.test.ts`（内部回调鉴权/幂等/终态/退款/存储权限）、`cloud-host.test.ts`、`cloud-storage*.test.ts`（归档/复原/fork/回调/挂载/计费）、`model-config-push.test.ts`（租户级推送 202/异步/best-effort）、`cloud-controller/internal-api.test.ts` 与 `billing-events.test.ts`（计费 Outbox 语义）、各服务 `no-console` 守卫与 `workspace-isolation`/`tenant-isolation` 必须保持通过；不得为通过而弱化权限/隔离/幂等/计费断言。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射

| 集合 | 字段 | 变动 | 约束/默认 | 读取/写入口径 | 索引 |
|---|---|---|---|---|---|
| `cloudcallbackoutbox` | `eventId` / `target` / `eventType` / `hostId` / `containerId` / `payload` / `delivered` / `deliveredAt` / `attempts` / `nextAttemptAt` / `lastError` / `claimedAt` / `claimedBy` / `failed` / `createdAt` | **新增集合** | 见 §3.2.1 模型；`eventId` 唯一；`timestamps:false` | 仅 `cloud-controller` 写（钩子入队 + dispatcher 更新）；`agent-api` / `admin-api` 零读写；payload 快照不含凭据/请求头 | `uniq_cloud_callback_event` `{eventId:1}` unique；`cloud_callback_claim` `{delivered:1,failed:1,nextAttemptAt:1,createdAt:1}`；`cloud_callback_target_host_order` `{target:1,hostId:1,delivered:1,failed:1,createdAt:1}`；`cloud_callback_delivered_ttl` `{deliveredAt:1}` TTL `expireAfterSeconds:2592000` |
| `cloudhosts` | 无字段变更 | 无 | 无数据回填 | 写入口径不变；对账经既有 `handleReady`/`handleTerminal` CAS；候选查询复用 `cloud_host_status_deleted` 索引 | 不变（不新增索引；`cloud_host_status_deleted` 已覆盖 `status ∈ STARTING/STOPPING + deletedAt:null` 候选） |
| `cloudcontainers` | 无字段变更（`mustFailure` 已由 cloud-controller 写方存在） | 无 | 无迁移 | cloud-controller 独占写；agent-api 只读镜像新增显式声明 `mustFailure: {type:Boolean, default:false}`（`strict:false` 保留），对账读取 `status`/`exitReason`/`mustFailure`/`storageArchive*` | 不变（不新增索引） |
| `cloudstorages` / `sessions` / `controllers` / `controllerworkspaces` | 无字段/索引变更 | 无 | 无 | 只读/既有写入口径不变（对账触发存储联动/会话收尾走既有服务） | 不变 |
| `billingoutbox` | 无字段/索引变更 | 无 | 无 | 计费事件唯一走既有 outbox/publisher/relay；语义与索引不变 | 不变 |
| `cloud_controller_migrations` | 无新增记录 | 无 | 既有 runner 账本 | 本次无新迁移文件/编号；启动仍按既有 `001~004` 执行 | 不变 |

### 6.2 Redis 键与协调数据

| 键 | 类型 / 值 | 用途 | 写入/读取方 | 生命周期 |
|---|---|---|---|---|
| `agent-api:lock:cloud-host:host:<hostId>` | String 随机 token | 同一云容器生命周期串行（stop/delete/handleReady/handleTerminal/对账） | `DistributedKeyedMutex` / `DistributedLock` | `SET NX PX` TTL `DISTRIBUTED_LOCK_TTL_MS`（30000），执行期间每 `DISTRIBUTED_LOCK_RENEW_INTERVAL_MS`（10000）Lua 续租；结束 Lua compare-and-del 释放；等待超时 `DISTRIBUTED_LOCK_WAIT_MS`（用户操作 30000）/`DISTRIBUTED_LOCK_CALLBACK_WAIT_MS`（回调 4000） |
| `agent-api:lock:cloud-host:user:<userId>` | String 随机 token | 同一用户创建云容器串行 | 同上 | 同上（等待 `DISTRIBUTED_LOCK_WAIT_MS`） |
| `agent-api:lock:model-refresh:global` / `agent-api:lock:model-refresh:tenant:<tenantId>` | String 随机 token | 全局/租户模型刷新跨副本 single-flight | `cloud-host-model-push` 经 `DistributedLock.tryAcquireOrMarkPending`/`releaseOrContinue` | TTL 30000 / 续租 10000；无 pending 时 `releaseOrContinue` 删锁 |
| `agent-api:model-refresh:pending:global` / `agent-api:model-refresh:pending:tenant:<tenantId>` | String `"1"` | 轮次中到达的新触发待补跑标记 | 获取侧同一 Lua `SET pendingKey 1 PX <MODEL_REFRESH_PENDING_TTL_MS>`；释放侧同脚本检查删除 | TTL 默认 300000（毫秒 `PX`，裁决 C2）；被释放侧删除或自然过期 |
| `agent-api:lock:cloud-storage-reconcile` | String 随机 token | 云存储超时巡检单轮独占 | `scheduleCloudStorageReconcile` 经 `DistributedLock.tryAcquire` | TTL 60000 / 续租 20000；结束释放；未获取/Redis 不可用跳过本轮 |
| `agent-api:lock:cloud-host-reconcile` | String 随机 token | 云容器中间态对账单轮独占 | `CloudHostReconciler` | TTL 60000 / 续租 20000；结束释放；未获取/Redis 不可用跳过本轮 |

> 所有锁键仅保存协调 token/标记，不保存用户数据/凭据；键名仅含内部资源标识。既有缓存键/通道语义不变。

### 6.3 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 代码/模型声明<br/>callback-outbox.ts（4 索引）+ config 解析<br/>cloud-container mustFailure 只读声明"] --> B["2. cloud-controller 启动<br/>mongoose.connect → 既有迁移 001~004<br/>→ BillingOutbox.syncIndexes() → CallbackOutbox.syncIndexes()（fail-fast）"]
    B --> C["3. cloud-controller 运行<br/>CallbackOutboxDispatcher.start()（首轮立即调度，2s 轮询；停机有界排空）"]
    A --> D["4. agent-api 启动<br/>mongoose.connect → 既有迁移（含 049 等，本次无新迁移）<br/>→ Redis 连接（失败仅 warn）→ app.listen"]
    D --> E["5. agent-api 调度<br/>scheduleCloudStorageReconcile（分布式锁包装 TTL 60s/续租 20s）<br/>startCloudHostReconciler（interval<=0 不启动；timer unref）"]
    C --> F["6. 运行期校验<br/>cloudcallbackoutbox 4 索引存在且 unique/TTL 正确；无存量数据变更；回滚仅镜像"]
```

1. **无新增 migration 脚本**：`cloud-controller` 既有迁移账本 `cloud_controller_migrations` 仅含 `001~004`，本次不新增编号；`agent-api` 既有迁移 `001~049` 不变（`049` 已由 #846 引入）；不执行任何数据回填/字段更新。
2. **`cloudcallbackoutbox` 索引建立**：模型声明固定索引名/键/TTL；`index.ts` 启动在 DB 连接、迁移与 `BillingOutbox.syncIndexes()` 之后调用 `await CallbackOutbox.syncIndexes()`，异常记 `component:'callback-outbox'` warn 后重新抛出（fail-fast），与 `BillingOutbox` 同口径，保证 `eventId` 唯一索引可用后再启动投递器；生产 `autoIndex=false` 也由 `syncIndexes` 建立。
3. **投递器启动与恢复**：索引同步成功后才 `CallbackOutboxDispatcher.start()`；启动首轮立即认领（含租约已过期的历史未投递记录，模拟重启续投），随后按 `CLOUD_CALLBACK_POLL_INTERVAL_MS` 轮询；停机 `stop()` 停止调度并等待在途轮次有界完成，未完成记录保留租约到期后被其他实例认领。
4. **agent-api 后台调度**：`scheduleCloudStorageReconcile` 与 `startCloudHostReconciler` 在 `app.listen` 回调启动，不阻塞对外就绪；`CLOUD_HOST_RECONCILE_INTERVAL_MS<=0` 不注册定时器；定时器 `unref`；无工作区上下文系统任务查询，不影响请求级上下文。
5. **升级/回滚幂等**：滚动发布时多实例均执行 `syncIndexes`（幂等）；历史中间态云容器无需迁移，由 `CloudHostReconciler` 在升级后周期内自动收敛；回滚旧 `agent-api`/`cloud-controller` 不影响新集合/索引（旧代码忽略额外集合/索引）。

## 7. 上线单

### 7.1 发布步骤（先 `cloud-controller`，后 `agent-api`；无契约/前端/其它服务顺序依赖）

1. **发布前准备**：
   - 备份 MongoDB（至少 `cloudhosts`、`cloudcontainers`、`cloudstorages` 集合；本次无数据回填/字段写入，仅作审慎保护）；确认 Redis 可用（不可用时用户操作/模型下发回退本地协调，后台巡检跳过，服务不整体不可用）。
   - 确认待发布镜像包含 `servers/cloud-controller`（Outbox/投递器/拆分）与 `servers/agent-api`（对账/锁/模型刷新/巡检/拆分/HTTP 统一）改动；确认 `contracts/`、`apps/agent-web`、`apps/admin-web`、`servers/admin-api`、`servers/controller-api`、`packages/agent-controller` 无变更；确认新配置项均有默认值（§7.4）。
   - 本地/CI 通过：`cloud-controller` 与 `agent-api` 的 `test` + `build`，其它服务单测/构建，前端 L1 `graphql:check`/`build` + L2 `test:unit`，L3 新增 `API-CCRL1~12` 与既有 `tests/api` 全量回归（串行），L4 精选 E2E（与 API 串行）。
2. **部署 `cloud-controller` 新版本**：
   - 滚动重启 `cloud-controller` 实例；观察启动日志出现 `CallbackOutbox.syncIndexes()` 成功、无 `callback-outbox` syncIndexes 失败或配置校验错误；未配置 `AGENT_API_URL`/`ADMIN_API_URL` 的本地/测试环境应只出现原启动告警且不下发/不入队。
   - 校验 MongoDB：`cloudcallbackoutbox` 集合存在且创建 `uniq_cloud_callback_event`（unique）、`cloud_callback_claim`、`cloud_callback_target_host_order`、`cloud_callback_delivered_ttl`（`expireAfterSeconds=2592000`）；无既有集合改动。
   - 触发一次云容器就绪/销毁（灰度或测试环境）：确认对应 `cloudcallbackoutbox` 文档入队、投递成功后 `delivered=true`、`deliveredAt` 非空、`claimedAt/claimedBy=null`；确认 `billingoutbox` 仍产生 `container.ready`/`container.destroyed` 事件且计费行为无变化；确认 `admin-api` 的 `revoke-by-host` 独立于 agent-api 投递。
   - 观察 `cloud-controller` 日志 `callback-outbox` / `callback-outbox-dispatcher` 无高频错误与死信突增；`cloud-controller` 多副本下 `claimedBy` 认领互斥生效。
3. **部署 `agent-api` 新版本**：
   - 滚动重启 `agent-api` 实例；观察启动日志无配置解析 fail-fast；确认既有迁移无新增执行失败；`CloudHostReconciler` 与 `scheduleCloudStorageReconcile` 定时器启动（无异常告警）；Redis 不可用环境应只出现降级 warn 且服务仍就绪。
   - 验证 GraphQL 契约与响应零变化：`myCloudHosts`、`cloudHost`、`controllers`、`cloudStorages`、模型与供应商设置查询/保存返回与发布前一致；`POST /internal/model-config/refresh` 仍返回 202 `{accepted:true}`；内部回调 `/internal/cloud-hosts/:id/ready|terminal` 行为/错误码不变。
   - 验证 redis 键：正常运行后 `agent-api:lock:cloud-host:host:*`、`agent-api:lock:cloud-host:user:*`、`agent-api:lock:model-refresh:*`、`agent-api:model-refresh:pending:*`、`agent-api:lock:cloud-storage-reconcile`、`agent-api:lock:cloud-host-reconcile` 不长期残留（除持有中）；模型配置变更后最终 `cloudcontainersecrets.modelProviders` 更新为最新清单且每台运行中云容器收到推送。
   - 验证对账：抽查（或等待周期+阈值）存量/构造的 `STARTING`/`STOPPING` 历史中间态云容器依据 `cloudcontainers` 证据自动收敛到 `RUNNING`/`STOPPED`/`FAILED`，`destroying` 不被误推进、存储不被提前释放；无证据主机仅告警不改写；`containerId:null` 不被扫描。
4. **验收与归档**：串行执行 L3 新增 `API-CCRL1~12` + `tests/api` 全量回归；执行前端 L1/L2 回归与相关 E2E 回归；观察 §7.3 指标无异常后更新验收记录/领域模型回写（如有）；PR 按评审意见逐条处理。

### 7.2 回滚方案

| 阶段/场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| `cloud-controller` 发布后异常（Outbox 投递/钩子/拆分回归） | 回滚 `cloud-controller` 到上一版本镜像并滚动重启；新增 `cloudcallbackoutbox` 集合与索引对旧版本无害可保留；无数据回填需回退。回滚后旧版本恢复进程内短重试回调路径，期间未投递新 Outbox 记录由回滚后旧回调路径/对账与人工排查处理（如需清理可人工保留 `failed`/pending 记录供排查，不自动删）。 | 无契约变更；回滚前记录未投递/死信数量，避免遗漏影响中间态主机；`agent-api` 对账仍可兜底收敛。 |
| `agent-api` 发布后异常（对账/锁/模型刷新/拆分回归） | 回滚 `agent-api` 到上一版本镜像并滚动重启；无需回滚数据库/前端（契约/模型字段/前端零变更）。分布式锁/pending 键带 TTL（30s/300s）自然过期，旧版本不读取，无需清理；可按需保留 Redis 键等待过期。 | 对账与锁均为协调/自愈增强，旧版本行为正常但失去多副本去重/对账兜底；新 `mustFailure` 声明与新增配置项对旧代码无害；无数据回填需回退。 |
| 模型下发异常 | 回滚 `agent-api` 镜像；无法回滚已推送的 `cloudcontainersecrets.modelProviders`（下次配置变更自然收敛，与现状一致）；必要时使用既有平台开关 `ACP_PROVIDERS_SYNC_ENABLED` 回退。 | 推送协议/consumer 无变更；回滚后恢复进程内 single-flight，最终配置由后续触发补推。 |
| 中间态对账误判/异常 | 通过既有配置项 `CLOUD_HOST_RECONCILE_INTERVAL_MS<=0` 关闭对账（需重启带该 env）或回滚 `agent-api`；已收敛的主机状态为真实证据对应结果，不回滚历史状态（不可逆业务收敛），结合日志 `host-reconciled`/`skipped-no-evidence` 排查。 | 对账只依据 `online`/`exited`/`failed` 明确证据，不处理 `destroying`；误判风险已通过证据限制与复用 `handleTerminal` 幂等/退款口径控制；存储联动走既有逻辑。 |
| Redis 不可用/锁异常 | 无需回滚：用户操作/模型下发自动回退进程内协调（日志 `backend-unavailable`/`fallback-local`），后台巡检跳过本轮并恢复后继续；如确认必须完全停用新协调，可回滚 `agent-api`/`cloud-controller` 镜像。 | 协调不可用不影响 Mongo CAS/幂等最终正确性；需关注多副本重复巡检的临时放大。 |
| `cloudcallbackoutbox` 死信/积压 | 不自动删除；依据 `lastError`/`attempts` 与日志 `dead-letter`/`backlog-alert` 排查，待目标服务/地址恢复后人工重试或将记录恢复为 pending（或由 `CloudHostReconciler` 自动收敛 `agent-api` 侧状态）；不可重试 4xx 多为目标地址/数据问题。 | 死信仅隔离不阻塞其他事项；`admin-api` 撤销独立投递；对账覆盖终态收敛与 `handleTerminal` 内置 Key 撤销兜底。 |

### 7.3 监控告警

- **Outbox 投递（cloud-controller）**：日志 `callback-outbox` / `callback-outbox-dispatcher` 的聚合轮次字段（待投递数量、最老未投递年龄 ms、成功/失败/死信数）；单条失败 `warn`（`deliver-failed`，字段 `eventType`/`hostId`/`containerId`/`attempts`/`err`），死信 `error`（`dead-letter`），最老年龄超阈值（默认 120s）`backlog-alert` warn；`relay-tick-failed`/`startup syncIndexes failed` error。告警建议：最老待投递年龄 > 2 分钟或死信数 > 0；死信突增/持续积压排查目标服务可达性/地址配置/鉴权。确认不逐条成功投递打 `info`。
- **Outbox 副作用与计费**：`billingoutbox` 既有发布成功率/积压/`failed` 不因新 Outbox 变化；`agent-api` 内部回调 ready/terminal 的 4xx/5xx 比例与耗时（应无新增 400 死信突增）；`admin-api` `revoke-by-host` 调用成功率；`cloudhosts` 中间态数量趋势（`STARTING`/`STOPPING` 超阈值存量应下降）。
- **中间态对账（agent-api）**：`cloud-host-reconcile` 日志 `tick-failed`（error）、`host-reconciled`（info，含 `fromStatus`/`toStatus`/`evidence`）、`host-reconcile-failed`（warn，含 `hostId`/`err`）、`skipped-no-evidence`（warn/debug，按 `containerStatus` 聚合）；`destroying` 长时间停留告警；收敛条数与跳过数趋势；确认无批量误判/大量无证据告警。
- **分布式锁**：`distributed-lock` 日志 `acquire-timeout`（warn，含 key 名/等待时长）、`backend-unavailable`/`fallback-local`（warn，Redis 异常降级）、`lease-renew-failed`/`lease-lost`（warn/error，续租失败或租约丢失）；按 key 前缀聚合；等待超时率与锁持有耗时（回调锁等待不应持续接近 4s 导致大量 500）；Redis 可用性/延迟/连接数。
- **模型下发**：`cloud-host-model-push` 既有单台失败 `warn`、缺失 workspace/container `warn` 比例；跨副本 single-flight 合并/补跑轮次（debug/info 聚合字段）与 `lease-lost`/`fallback-local`；每台运行中云容器仍收到每轮一次推送；模型配置保存接口延迟不因锁等待显著上升；`agent-api:lock:model-refresh:*` / `pending:*` 不长期残留。
- **云存储巡检**：`cloud-storage-reconcile` tick 跳过（debug）、Redis 不可用跳过（warn）；`archive_reconcile_failed`/`restore_reconcile_failed` 告警率不升高；多副本实际执行次数不随副本数放大（日志/指标聚合）。
- **接口与前端回归**：GraphQL 云容器/云存储/模型配置错误率延迟与发布前基线一致；内部回调端点状态码分布不变；`agent-web`/`admin-web` 无新字段/契约错误；`no-console` 守卫、配置解析 fail-fast、启动日志无错误。

### 7.4 环境变量清单

| 变量 | 所属服务 | 必需性 | 默认值 | 说明 / 校验 |
|---|---|---|---|---|
| `CLOUD_CALLBACK_POLL_INTERVAL_MS` | cloud-controller | 可选 | `2000` | 回调 Outbox 投递轮询间隔；正整数严格解析，非法显式值 fail-fast |
| `CLOUD_CALLBACK_LEASE_MS` | cloud-controller | 可选 | `30000` | Outbox 租约时长（到期可被其他副本重新认领）；正整数严格解析 |
| `CLOUD_CALLBACK_MAX_ATTEMPTS` | cloud-controller | 可选 | `60` | 可重试最大尝试次数，达到置 `failed=true` 隔离；正整数严格解析 |
| `CLOUD_CALLBACK_BACKOFF_MAX_MS` | cloud-controller | 可选 | `60000` | 指数退避上限（附 ±20% 抖动）；正整数严格解析 |
| `CLOUD_HOST_RECONCILE_INTERVAL_MS` | agent-api | 可选 | `60000` | 中间态云容器对账周期；整数（`<=0` 关闭，非数字/小数显式值 fail-fast） |
| `CLOUD_HOST_RECONCILE_AFTER_MS` | agent-api | 可选 | `120000` | 中间态陈旧阈值，仅处理超过该时长的 `STARTING`/`STOPPING`；正整数严格解析 |
| `CLOUD_HOST_RECONCILE_BATCH_SIZE` | agent-api | 可选 | `50` | 单轮对账扫描批次上限；正整数严格解析 |
| `DISTRIBUTED_LOCK_TTL_MS` | agent-api | 可选 | `30000` | 分布式锁默认租约 TTL；正整数严格解析 |
| `DISTRIBUTED_LOCK_RENEW_INTERVAL_MS` | agent-api | 可选 | `10000` | 持有期间续租心跳间隔；正整数严格解析 |
| `DISTRIBUTED_LOCK_WAIT_MS` | agent-api | 可选 | `30000` | 用户操作类 keyed 互斥等待超时；正整数严格解析 |
| `DISTRIBUTED_LOCK_CALLBACK_WAIT_MS` | agent-api | 可选 | `4000` | 回调处理类 keyed 互斥等待超时（应小于 `AGENT_API_TIMEOUT_MS` 默认 5000）；正整数严格解析 |
| `MODEL_REFRESH_PENDING_TTL_MS` | agent-api | 可选 | `300000` | 模型刷新待补跑标记有效期（Lua `SET ... PX` 毫秒）；正整数严格解析 |
| `CLOUD_STORAGE_RECONCILE_MS`（既有） | agent-api | 可选 | `300000` | 口径不变（最短 60000）；仅接入分布式巡检锁 |
| `AGENT_API_URL` / `ADMIN_API_URL`（既有） | cloud-controller | 可选 | 空 | 未配置对应回调/撤销不入队并保持原启动告警 |
| `AGENT_API_TIMEOUT_MS`（既有） | cloud-controller | 可选 | `5000` | 回调客户端单次请求超时（Outbox 重试与回调锁等待预算依据） |
| 新增 Secret/端口/依赖/开关 | 无 | — | — | 无新增 Secret、端口、频道、依赖包、`VITE_*`；`aspire/AgentGear.AppHost` 与 manifest 零改动；`contracts/observability.md` 零改动 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `servers/cloud-controller/src/index.ts` 当前：`onReady`/`onDestroyed` 钩子中 `agentApiClient.notifyReady` / `notifyTerminal` / `adminBillingClient.revokeByHost` 经 `retryHarnessCallback`（延迟 `[0,250,1000,3000]ms`）再叠加 `ContainerService.emitHook` 3 次重试；`billingPublisher.enqueue` 与回调各自独立 try/catch；目标未配置时客户端 no-op。 | 按提案 §5.1.1 / 裁决 C7 改为入队 `cloudcallbackoutbox`，单次请求分类与重试收敛到 dispatcher；未配置不入队；计费 enqueue 语义保持不变；删除 `retryHarnessCallback` 并更新 `harness-lifecycle.test.ts`。 |
| F2 | `servers/cloud-controller/src/models/billing-outbox.ts`：`billingoutbox` 集合有 `eventId` 唯一、`claimedAt/claimedBy/failed/repairOf` 等；`index.ts` 启动在迁移后 `BillingOutbox.syncIndexes()` 失败即 throw fail-fast；`BillingEventPublisher` 已有租约认领/退避/死信/顺序停止；`ContainerService.emitHook` 为 `onReady`/`onDestroyed` 提供 3 次钩子重试并在 `drainBillingHooks` 排空。 | 新 Outbox 独立建模不复用 `billingoutbox`；沿用 `syncIndexes` fail-fast、租约认领、停机排空模式；新集合新增 4 固定名索引；不触碰计费 publisher/relay。 |
| F3 | `AgentApiClient`：`notifyReady`/`notifyTerminal` 走 `post()` → `request()`，非 2xx 抛 `Error`、超时 `AbortError` 转错误；存储回调 `postWithRetry` 4 次延迟 `[0,250,1000,3000]`；`buildTerminalStorageState(storageId,{archiveStatus,archiveId,archiveSkipped})` 输出 `{id,archiveStatus,archiveId}` 且仅 `archiveSkipped===true` 携带。`AdminBillingClient.revokeByHost` 单次请求非 2xx 抛错、未配置 no-op。 | 保留既有方法/行为；新增单次分类投递方法供 dispatcher 使用；存储回调重试不动；payload 快照与现有请求体逐字段一致（reason 仅定义时携带、storage 仅非空携带、archiveSkipped 仅 true 携带）。 |
| F4 | `servers/cloud-controller/src/config/index.ts` 已用 `toPositiveIntStrict(value, envName, fallback)`（缺省/空白默认、非法/<=0 小数抛 `Invalid <ENV>`），现有 `outboxRelayIntervalMs` 等沿用；`agent-api/src/config/index.ts` 现有 `toPositiveInt`/`toNonNegativeInt` 为宽松回退，但本需求约束要求新增正整数配置非法显式值 fail-fast。 | 按提案 §6.2 / 裁决 C4：cloud-controller 4 项复用 `toPositiveIntStrict`；agent-api 新增强严格解析 helper（正整项 fail-fast，`CLOUD_HOST_RECONCILE_INTERVAL_MS` 允许整数 `<=0` 关闭、非法非数字/小数 fail-fast）；不以宽松 helper 吞错。 |
| F5 | `servers/agent-api/src/models/cloud-container.ts` 只读镜像当前字段含 `status`/`exitReason`/`storageArchiveStatus`/`storageArchiveId`/`storageArchiveSkipped` 等，schema `strict:false` 但**未显式声明 `mustFailure`**；`cloudhosts` 模型已声明 `cloud_host_status_deleted` `{status:1,deletedAt:1}` 索引。 | 按上游审核待确认 1 / 裁决 C1 显式补 `mustFailure` 声明（保留 strict:false，零迁移）；按待确认 3 / 裁决 C3 对账候选复用 `cloud_host_status_deleted`，不新增索引。 |
| F6 | `servers/cloud-controller/src/services/container-service.ts`：`markOnline` 首次 online 依次 CAS（置 `billingStartedAt`、`initCompletedAt`）后 `emitHook('onReady')`；`markExited`/`destroy` 终态 CAS 后先 `prepareStorageArchive`（写 `storageArchiveStatus`）再 `finalizeTerminal` → `emitHook('onDestroyed')`；`harnessTerminalStatus(status,mustFailure)` 在 `index.ts`；`destroying` 为销毁进行中瞬态（Job 删除/回收中），可由 `reclaimResidualJob` 迁到 `exited`。agent-api 侧无 `buildTerminalStorageState` 复用文件。 | 对账按 F6 事实：`creating/connecting/initializing/online(对 STOPPING)` 与 `destroying` 均跳过；仅在 `cloudcontainers` 给出 `online`（STARTING）或已收口 `exited`/`failed` 时经 `handleReady`/`handleTerminal` 收敛；storage 快照在 agent-api 内新增同口径纯函数（字段来源 `cloudcontainers` 只读镜像）；`containerId:null` 不入候选（已确认）。 |
| F7 | `servers/agent-api/src/services/cloud-host-service.ts`：`userMutex`/`hostMutex` 为进程内 `KeyedMutex`；`create` 包在 `userMutex.runExclusive('user:'+userId)`，`stop`/`delete`/`handleReady`/`handleTerminal` 包在 `hostMutex.runExclusive('host:'+id)`；`handleReady` 直接委托 `handleReadyLocked`，`handleTerminal` 委托 `handleTerminalLocked`；`stop`/`delete` 内控制面错误映射 `control plane unavailable`；`handleReadyLocked` 早退终态/STOPPING 返回映射、`STARTING` 合并建默认会话与 CAS；`handleTerminalLocked` 早退补退款/存储/会话/撤销、终态 CAS 后收尾。 | 按提案 §5.1.4 / 裁决 C5 替换为 `DistributedKeyedMutex`：`hostMutex` 键 `cloud-host:host:<id>`、`userMutex` 键 `cloud-host:user:<userId>`；用户操作等待 `DISTRIBUTED_LOCK_WAIT_MS`（超时映射 `control plane unavailable`），回调等待 `DISTRIBUTED_LOCK_CALLBACK_WAIT_MS`（超时不吞，路由 500 / 对账单台隔离）；既有 CAS/幂等/错误文案不变；拆分后门面保留原方法与导出。 |
| F8 | `servers/agent-api/src/services/cloud-host-model-push.ts`：当前 `applyGlobalModelRefresh` 用模块级 `globalRefreshRunning`/`globalRefreshPending`/`globalRefreshStarted` 做进程内 single-flight（同 tick 合并且 `await Promise.resolve()` 让出微任务，轮次中触发补跑）；`pushModelProvisionForTenant` 直接 `listRunningHosts({tenantId})` + `runModelPushRound` 无 single-flight；已有单轮 `workspaceMemo`、`preloadSessionsForRound`、并发 5、单台失败隔离。 | 按提案 §5.1.3 / 裁决 C2：全局与租户均改为 Redis 分布式 single-flight（`tryAcquireOrMarkPending` + `releaseOrContinue` 双侧原子 Lua，pending `PX` 毫秒）；保留同 tick 合并语义（持有者轮次开始前仍可让出微任务以合并同 tick 触发，或由 pending 标记承接轮次中触发）；Redis 不可用回退进程内（含租户维度）；单轮内部优化与协议不变。 |
| F9 | `servers/agent-api/src/services/cloud-storage-service.ts`：`reconcileARCHIVING` 扫 `{status:'ARCHIVING', updatedAt<=threshold}` limit 20，逐条处理失败隔离；`reconcileRESTORING` 扫 `{status:{$in:['RESTORING','CREATING']},'currentRestore.status':{$in:['PENDING','RUNNING']},updatedAt<=threshold}` limit 20；`scheduleCloudStorageReconcile(intervalMs)` 当前每副本无锁直接跑 `reconcileARCHIVING→reconcileRESTORING`，启动即跑 + `setInterval(Math.max(intervalMs,60_000))` + `unref`。`resolvers/cloud-storage.ts` 仅用 `cloudStorageService` 门面方法/`get` 等。 | 按提案 §5.1.4 / 裁决 C8：保持既有查询/阈值/顺序与周期语义，仅在 tick 外包 `tryAcquire('cloud-storage-reconcile',{ttlMs:60000,renewIntervalMs:20000})`，未获取/Redis 不可用跳过并记录；拆分后 `scheduleCloudStorageReconcile` 仍在原模块导出（门面调用 reconciler 模块与锁）；无新增索引/迁移。 |
| F10 | `servers/agent-api/src/services/cloud-controller-client.ts`：`request()` 与 `requestWithError()` 各自实现 baseUrl/token 未配置检查、AbortController 超时 30s、Bearer/Content-Type、fetch 网络异常归一 `CloudControllerUnavailableError`、非 2xx 处理（`request()` 统一 Unavailable；`requestWithError()` 解析 `{error,message}` 抛 `CloudControllerRequestError` 回退 `HTTP_<status>`）、JSON 解析异常归一 Unavailable；`pushHarnessModels`/工作负载/存储/日志/升级/容器等方法分别调用两者。 | 按提案 §5.1.5 / 裁决 C11 抽单一私有核心并保留 `'unavailable'`/`'detailed'` 策略；不改变任何公共方法签名/错误类型/默认超时/请求头/单例与既有错误类。 |
| F11 | 三个超大 Service 现状：`servers/agent-api/src/services/cloud-storage-service.ts` 1874 行（导出纯函数/常量 + `CloudStorageService` + `scheduleCloudStorageReconcile` + 错误转换）；`cloud-host-service.ts` 1509 行（导出常量/版本解析/`CloudHostService`/错误映射/`resolveDefaultWorkingDirectoryPath`）；`cloud-controller/src/services/storage-service.ts` 2045 行（大量导出错误类/常量/纯函数 + `StorageService`，被 `routes/internal-api.ts`、`container-service.ts`、`index.ts` 与既有测试引用）。 | 拆分必须保留门面与原导出符号（含 `InvalidOperationIdError`/`OperationRunningError`/`StoragePvcConflictError`/`buildArchiveFileName`/`sanitizeArchiveName`/`parseUsageBytes`/`buildArchiveScript`/`STORAGE_APP_VALUE` 等、`CloudHost`/`CloudStorage` 导出常量/类型/函数/单例），仅模块内部职责重排；测试只按等价断言更新注入/导入，不改业务断言语义。 |
| F12 | `servers/agent-api/src/index.ts`：`app.listen` 回调中已调用 `scheduleCloudStorageReconcile(config.cloudStorageReconcileMs)` 与 `startAgentGearVersionRefresh()` 等；Redis 初始化失败只在 try/catch 中 warn，不阻断 listen；`internalCloudHostRouter`/`internalModelConfigRouter` 挂载与行为不变（`internal-cloud-host.ts` 的 ready/terminal catch 返回 500 `INTERNAL_ERROR`）。 | `startCloudHostReconciler(config.cloudHostReconcileIntervalMs)` 在 `app.listen` 回调加入（与既有调度并列，timer unref）；`scheduleCloudStorageReconcile` 调用签名不变；不将 Redis 可用性作为启动硬前提（Redis 不可用时各后台 tick 自动跳过并告警）。 |
| F13 | 测试/环境事实：`tests/api` 强制串行（`fileParallelism:false`）、`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`；`cloud-host-callback.test.ts` 提供直插 `cloudhosts`/`controllers`/`controllerworkspaces` 与内部回调清理样板；`cloud-host-list-query-performance-support.ts` 已有 `gql`/`waitFor`/`createHarnessContainer`/`seedCloudHost` 等 helper；`cloud-controller` 运行 `K8S_ENABLED=false` + Mongo repositories；现有 `worker-handshake.test.ts` 说明外部无法取得合法一次性 token 完成在线回调，`billing-events.test.ts` 说明可直写容器状态后触发销毁但就绪链路难以外部触发。 | API spec 采用 DB 直插夹具（`cloudcallbackoutbox` 待投递记录、`cloudhosts`、`cloudcontainers`、`cloudstorages`、`controllers`、`controllerworkspaces`）与真实服务（cloud-controller dispatcher、agent-api reconciler/回调/锁、admin-api revoke）可观察结果；`ready`/`terminal` 钩子入队用 `DELETE /internal/containers/:id`（harness 销毁触发 `onDestroyed`）与直插 Outbox 记录互补；对账周期较长采用 `waitFor` 长超时（单用例 180s）或测试环境覆盖 `CLOUD_HOST_RECONCILE_INTERVAL_MS`；不尝试模拟真实 K8s/worker。 |
| F14 | 前沿 #846 已落地：`cloud-host-loaders`/聚合/`getSummariesByIds`/写后返回/`049` 迁移/`cloud_host_status_deleted`/`cloud_host_workspace_deleted_created`/`cloud_storage_status_updated` 已在当前分支代码；领域模型 `01-聚合与实体` 已列出 `CloudCallbackOutbox` 字段/索引与 `mustFailure`（CloudContainer 表已有字段行）。 | 本计划基于当前分支代码事实（非旧主干）设计；不重复已完成改动，不新增迁移/索引；领域模型复核重点关注 CloudCallbackOutbox 字段默认/索引名/顺序屏障口径与实际代码一致、`CloudContainer` 只读镜像 `mustFailure` 声明不影响领域字段语义、`CloudHost` 列表索引保持。 |
| F15 | `cloud-controller` 目前无独立 App 启动测试（仅有 `harness-lifecycle.test.ts` 等单测）；`storage-service.test.ts` 通过 `StorageService` 构造直接测试，无 `index.ts` 启动测试；`agent-api` config 测试为动态 import 模式。 | 新增 `callback-outbox.test.ts`/dispatcher 单测（仓储/客户端/flush 可注入，不依赖真实启动）；`index.ts` 的启停接线靠构建类型与 L3 API 集成验证（服务真实启动）；配置解析用现有 `loadConfig(env)` 静态单测（cloud-controller）与动态 import/可测 helper（agent-api）覆盖。 |

### 8.2 计划期裁决（含上游审核 3 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **CloudContainer 只读镜像显式声明 `mustFailure`**（上游审核待确认 1） | **采纳**：在 `servers/agent-api/src/models/cloud-container.ts` 显式声明 `mustFailure: { type: Boolean, default: false }`，保留 `strict:false` 与既有字段/索引；无需迁移。对账读取 `mustFailure === true` 与 `cloud-controller` `harnessTerminalStatus` 口径一致（`failed` 或 `mustFailure=true` → `failed`）。 | 保证 TypeScript 类型与终态映射口径一致；领域模型已列该字段，零迁移。落点 §3.2.2 模型、`cloud-host-reconciler.ts`、单测 T-CCRL-REC*。 |
| C2 | **模型刷新 pending TTL 单位统一毫秒 `PX`**（上游审核待确认 2） | **采纳**：`tryAcquireOrMarkPending` Lua 使用 `SET pendingKey 1 PX <pendingTtlMs>`，参数来自 `MODEL_REFRESH_PENDING_TTL_MS`（默认 300000），不使用秒级 `EX`；锁 TTL 同样 `PX`；测试断言写入 TTL 为毫秒且范围 `(0, pendingTtlMs]`。 | 避免秒/毫秒换算截断（300s vs 300000ms）与 0/1 TTL 风险；与 `CLOUD_CALLBACK_*` 毫秒配置口径一致。落点 §3.2.2 `distributed-lock.ts` / `cloud-host-model-push.ts`、T-CCRL-LOCK* / PUSH-SF*。 |
| C3 | **中间态对账候选索引复用**（上游审核待确认 3） | **采纳**：候选查询 `CloudHost.find({ status: {$in:['STARTING','STOPPING']}, deletedAt:null, containerId:{$nin:[null,'']}, updatedAt:{$lte:...}})` 复用既有 `cloud_host_status_deleted`（`{status:1, deletedAt:1}`）索引；不新增索引/迁移；`sort({updatedAt:1})` + `limit(batchSize)` 在少量中间态候选上执行。 | 满足「零迁移/避免不必要写放大」，领域模型索引列表无需新增；落点 §3.2.2 `cloud-host-reconciler.ts`、§6.1/§6.3、T-CCRL-REC1。 |
| C4 | **新增配置解析口径** | cloud-controller 4 项使用既有 `toPositiveIntStrict`（缺省/空白默认，非法/<=0/小数显式值 fail-fast）；agent-api 7 个正整数项使用同等严格解析 fail-fast；`CLOUD_HOST_RECONCILE_INTERVAL_MS` 用严格整数解析，`<=0` 关闭（不启动定时器），非数字/小数显式值 fail-fast。所有新项均有默认值，Aspire/manifest 无需改。 | 提案 §6.2 约束「新增正整数配置项缺省走默认、非法显式值 fail-fast」；避免运维错误值静默落回默认；落点 §3.2.1/§3.2.2 config 改动、config 单测。 |
| C5 | **锁等待超时错误映射与降级边界** | 用户操作（create/stop/delete）`host`/`user` 互斥等待 `DISTRIBUTED_LOCK_WAIT_MS`（30s），超时抛内部 `LockAcquireTimeoutError`，在门面/调用路径映射为既有 `control plane unavailable`（不新增公开文案/错误码）；回调 `handleReady`/`handleTerminal` 等待 `DISTRIBUTED_LOCK_CALLBACK_WAIT_MS`（4s < 客户端 5s 超时），超时向上抛出，内部路由既有 catch 返回 500 `INTERNAL_ERROR` 供 Outbox 重试，Reconciler 对单台失败隔离；Redis 不可用时用户互斥/模型下发回退本地 `KeyedMutex`/进程内 single-flight 并记 `backend-unavailable`+`fallback-local`；后台巡检（`cloud-storage-reconcile`/`cloud-host-reconcile`）跳过本轮并 warn，下轮恢复。本地 `KeyedMutex` 非可重入错误语义保留。 | 提案 §5.1.4 / §5.2 风险表；不破坏错误文案与 HTTP 协议；Mongo CAS/幂等兜底正确性；落点 `distributed-keyed-mutex.ts`、`cloud-host-service.ts`、`internal-cloud-host.ts`（零改）、单测 T-CCRL-LOCK* / HOST-MUTEX*。 |
| C6 | **顺序屏障实现与同毫秒确定性** | 屏障仅对 `target='agent-api'`；判定同 `(target, hostId)` 下存在更早且 `delivered:false, failed:false` 的记录，排序键 `(createdAt asc, eventPriority ready=0 < terminal=1, _id asc)`（`revoke-by-host` 不参与且 `target='admin-api'` 无屏障）；命中时释放当前认领并 `nextAttemptAt = max(前序.nextAttemptAt, now)`，不增加 `attempts`；claim 按 `createdAt asc, _id asc` 取批；不要求跨副本同时认领的完美串行，由屏障检查 + 目标端幂等保证结果；同毫秒优先 `ready`。 | 审核通过结论与提案 §3.2/§5.1.1；避免长退避前序导致后序每轮重复认领占满配额与其他主机饥饿，并确保 `admin-api` 撤销独立不阻塞；落点 `callback-outbox-repository.ts`（`cloud_callback_target_host_order` 索引）、dispatcher、T-CCRL-CB*。 |
| C7 | **Outbox payload 快照、未配置语义、错误分类与退避/死信** | ready payload `{}`；terminal payload `{status, ...(reason !== undefined ? {reason} : {}), ...(terminalStorage ? {storage: terminalStorage} : {})}`（storage 外形与 `buildTerminalStorageState` 一致，仅 `archiveSkipped===true` 携带）；revoke payload `{cloudHostId: hostId}`；快照不含凭据/请求头。目标客户端未配置（`AGENT_API_URL`/`ADMIN_API_URL` 为空）时对应事项不入队（保持 no-op 与启动告警）。投递结果分类：2xx 成功；网络/超时/5xx/408/429/读取解析异常可重试；其余 4xx 不可重试。可重试失败 `attempts+1`，退避 `min(backoffMax, 1000 * 2^(attempts-1)) * (0.8 + random*0.4)`（±20% 抖动），达到 `maxAttempts` 置 `failed=true`；不可重试立即 `failed=true`；`lastError` 截断 ≤500 字符不含敏感信息；`markDelivered` 清认领与 lastError；死信/待投递记录不自动删除（`deliveredAt` TTL 30 天仅清理已投递）。 | 提案 §3.2/§5.1.1；保持既有请求体形状逐字段等价；与 `billingoutbox` 独立；落点 `callback-delivery.ts`、dispatcher、clients、单测 T-CCRL-CB*。 |
| C8 | **可观测性与测试可注入性** | 日志组件：`callback-outbox` / `callback-outbox-dispatcher`、`distributed-lock`、`cloud-host-reconcile`、`cloud-storage-reconcile`；全部 pino 原生签名（`logger.warn({ err, ... }, 'msg')`）、错误进 `err`、禁止 `console`；成功投递仅 debug/聚合轮次日志，单条失败 warn、死信 error；轮次聚合含待投递数/最老年龄/成功-失败-死信计数。dispatcher / lock / reconciler / schedule 提供可注入 clock、random、timer/客户端或依赖，单测不依赖真实多副本/真实长时间等待；不逐条开高频 span（仅批次/tick/轮次入口如需）。 | 提案 §3.3/§9.3；`common-rules.md` 日志规范；可测性与 L3 确定性；落点各模块与单测。 |
| C9 | **对账调度启动位置、周期与证据边界** | `startCloudHostReconciler(intervalMs)` 在 agent-api `app.listen` 回调启动（与 `scheduleCloudStorageReconcile` 并列，不阻塞就绪）；`intervalMs <= 0` 不启动；定时器 `unref`；周期运行 `reconcileOnce` 并 catch `tick-failed` error；锁定 `agent-api:lock:cloud-host-reconcile`（TTL 60s/续租 20s，`tryAcquire` 非阻塞）。证据严格限定：`STARTING+online→handleReady`；`STARTING/STOPPING + exited/failed` → `handleTerminal`（`exited` 且非 `mustFailure`→`stopped`，`failed` 或 `mustFailure=true`→`failed`，reason 取 `exitReason ?? undefined`）；`destroying` 视为销毁进行中跳过（可 warn）不调 `handleTerminal`；其它中间态/镜像缺失/STOPPING+online 跳过 `skipped-no-evidence`；候选不含 `containerId:null`；`runWithWorkspace(undefined)` 显式清空上下文；单次批量查镜像、单台失败隔离、并发≤5、批次上限 50。对账不直接写 `cloudhosts`。 | 提案 §5.1.2、审核通过结论（终态证据/containerId null）、PRD 功能点 3；避免提前释放存储；落点 `cloud-host-reconciler.ts`、`index.ts`、单测 T-CCRL-REC*、L3 API-CCRL7/8/9。 |
| C10 | **模型刷新 single-flight 语义与降级** | 全局与租户维度均使用 Redis 双侧原子 Lua（`tryAcquireOrMarkPending`/`releaseOrContinue`）；获取到锁后按轮执行（全局 `runGlobalRefreshOnce`；租户每轮重新 `listRunningHosts({tenantId})` + `runModelPushRound`），每轮结束 `releaseOrContinue`：`CONTINUE` 继续下一轮（按最新配置重算），`RELEASED` 退出，`LOST` 记 `lease-lost` 退出；非持有者 `MARKED_PENDING` 立即返回不阻塞调用方；Redis 不可用回退进程内 single-flight（全局/租户 Map）并告警；保留 `POST /internal/model-config/refresh` 202 + `setImmediate` 异步（不改 router）；租户推送为 best-effort 不回滚保存；每台运行中云容器每轮仍各自收到推送（工作区 memo/批量会话/并发 5/失败隔离不变）。 | 提案 §5.1.3、审核通过结论、PRD 功能点 4；闭合获取/释放丢唤醒竞态；落点 `distributed-lock.ts`、`cloud-host-model-push.ts`、单测 T-CCRL-PUSH-SF*、L3 API-CCRL10。 |
| C11 | **Service 拆分门面/依赖方向与 HTTP 双策略** | 三个 Service 拆分保留原类名/单例/全部公共方法与导出常量/纯函数/错误类型；调用方与既有测试导入路径不变；模块依赖单向（shared → presenter → callbacks/lifecycle；shared → crud/callbacks/reconciler/presenter；shared → 4 模块 → 门面），共享 runtime state 保证互斥/任务集合/回调去重语义等价；拆分只移动代码不改 CAS/状态机/错误文案/重试/超时/Job manifest。`CloudControllerClient` 唯一私有 HTTP 核心保留 `request()` 统一 Unavailable 与 `requestWithError()` 保留状态码/错误码两套策略，公共方法签名/超时/请求头/单例不变。 | 提案 §5.1.5、PRD 功能点 5；控制重构风险与零回归；落点 `servers/cloud-controller/src/services/storage/*`、`servers/agent-api/src/services/cloud-host/*`、`cloud-storage/*`、`cloud-controller-client.ts`、相关测试。 |
| C12 | **测试分层与 API 可观察面边界** | 多副本并发精确次数、Redis 宕机/续租失败/丢锁、Outbox 冷启动 unit 路径、拆分等价与配置解析由后端单测锁定；L3 API 套件聚焦真实服务可观察事实（`cloudcallbackoutbox` 集合/索引/状态、`cloudhosts` 收敛与副作用、`cloudstorages` 联动、`cloudcontainersecrets` 推送、Redis 锁/pending 键清理与 pending 写入、内部回调契约）；不新增 L2/L4 UI 用例（无 UI 变更）仅回归；API 与 E2E 串行禁止并行；`cloud-host-reconcile` 周期默认 60s/阈值 120s，L3 对应用例使用长 `waitFor`/单用例超时或测试环境覆盖变量，避免固定短 sleep。 | `frontend-testing-architecture.md` / `tests/api/AGENTS.md` / `tests/e2e/AGENTS.md`；保证 L3 稳定不拖慢不误报；落点独立 API spec 与 `-support.ts`。 |

## 9. 验收 checklist

- [ ] **契约零改动**：`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`、`servers/agent-api/src/graphql/schemas/*` 无 diff；schema 守卫测试通过；无 Breaking Change。
- [ ] **cloudcallbackoutbox 与 Outbox 投递器**：新集合字段/默认/4 索引（`uniq_cloud_callback_event` unique、`cloud_callback_claim`、`cloud_callback_target_host_order`、`cloud_callback_delivered_ttl` TTL 30 天）与模型一致；重复 `eventId` 幂等忽略；`ready`/`terminal`/`revokeByHost` payload 快照正确（reason 缺省省略、storage 空省略、仅 `archiveSkipped:true` 携带）；租约认领互斥、过期可重认领、重启续投；按 `(target,hostId)` 顺序屏障（同毫秒 `ready` 先于 `terminal`、`_id` 兜底、屏障命中释放并对齐 `nextAttemptAt`、`admin-api` 撤销独立不阻塞）；可重试退避（base 1s、指数、上限 60s、±20% 抖动）与最大尝试/不可重试 4xx 死信隔离；目标客户端未配置不入队；启动 `CallbackOutbox.syncIndexes()` fail-fast；停机有界排空；日志聚合不逐条成功 info。
- [ ] **钩子改造与计费零回归**：`onReady`/`onDestroyed` 的计费入队（`billingoutbox`）语义与失败抛出规则不变；生命周期回调/撤销改为入队，不再依赖 `retryHarnessCallback` 进程内短重试（函数删除/测试更新）；计费与两项回调各自独立 try/catch；目标不可达恢复后自动补投并收敛。
- [ ] **中间态对账**：`CloudHostReconciler` 候选仅 `STARTING`/`STOPPING`、`deletedAt:null`、`containerId` 非空、`updatedAt <= now - CLOUD_HOST_RECONCILE_AFTER_MS`、批次≤50、按 updatedAt 升序、受控并发≤5、单台失败隔离；证据严格：`STARTING+online→handleReady`、`STARTING/STOPPING+exited(非 mustFailure)→stopped`、`+failed` 或 `mustFailure=true→failed`（reason 传递）、`destroying` 跳过不提前释放存储、其它中间态/STOPPING+online/镜像缺失不改写并记录 `skipped-no-evidence`；storage 快照由镜像 `storageId/storageArchiveStatus/storageArchiveId/storageArchiveSkipped` 同口径组装；`containerId:null` 不入候选；跨租户无工作区上下文执行、不直接写 `cloudhosts`、不向用户暴露；`CLOUD_HOST_RECONCILE_INTERVAL_MS<=0` 关闭；Redis 不可用跳过本轮 warn；`index.ts` 启动调度接入且 timer `unref`。
- [ ] **分布式锁与互斥**：`DistributedLock` `SET NX PX`、随机 token 安全释放只删自身、续租与 `lease-renew-failed`/`lease-lost` 告警、等待超时 `LockAcquireTimeoutError`、`backend-unavailable` 分类；`DistributedKeyedMutex` 本地排队保留非可重入错误语义、跨实例互斥、Redis 不可用回退本地（`fallback-local`）；`CloudHostService` `userMutex` → `agent-api:lock:cloud-host:user:<userId>`（等待 30s 超时映射 `control plane unavailable`）、`hostMutex` → `:host:<hostId>`（用户操作 30s 超时映射既有 `control plane unavailable`；回调 `handleReady`/`handleTerminal` 4s 超时抛出由路由 500 供 Outbox 重试、对账单台隔离）；既有 CAS/幂等/错误文案不变。
- [ ] **模型下发跨副本 single-flight**：全局与租户维度获取侧 `tryAcquireOrMarkPending`、释放侧 `releaseOrContinue` 均为单条原子 Lua；pending TTL 使用 `PX` 毫秒承接 `MODEL_REFRESH_PENDING_TTL_MS`；并发触发合并为单轮有效扇出；轮次中触发结束后补跑一轮按最新配置重算；`CONTINUE`/`RELEASED`/`LOST` 分支正确；Redis 不可用回退进程内 single-flight 并告警；每台运行中云容器仍各自收到最新清单；工作区 memo/批量会话/并发 5/单台失败隔离/跳过缺失字段回归；`POST /internal/model-config/refresh` 202 异步口径不变。
- [ ] **云存储对账分布式化**：`scheduleCloudStorageReconcile` 默认 5 分钟/最短 60s/启动即跑/`unref` 不变；tick 仅获取 `agent-api:lock:cloud-storage-reconcile`（TTL 60s/续租 20s）者执行 `reconcileARCHIVING→reconcileRESTORING` 并释放；未获取 debug 跳过；Redis 不可用 warn 跳过、恢复后继续；既有 `reconcile*` 查询/顺序/limit/失败隔离不变。
- [ ] **超大 Service 拆分与 HTTP 统一**：`cloud-storage-service.ts` / `cloud-host-service.ts` / `cloud-controller/storage-service.ts` 拆分为 §3.2 模块 + 原门面；原类名/单例/公共方法/导出常量/纯函数/错误类型全部保留；依赖单向无循环；既有单测与契约行为零回归（含无返回值写操作、CAS、错误文案、Job manifest、回调幂等/重投、并发互斥、`drainArchiveTasks`）；`CloudControllerClient` 单一 HTTP 核心保留 `'unavailable'`/`'detailed'` 两套错误映射与全部公共方法语义；超时/网络/非 JSON/请求头单测覆盖。
- [ ] **配置与模型声明**：12 项环境变量默认/覆盖/严格解析/`<=0` 关闭语义与单测一致；`CloudContainer` 只读镜像 `mustFailure` 显式声明保留 `strict:false`、零迁移；无新增索引/迁移/回填；`aspire`/`deploy`/`packages/observability` 零改动；新增日志符合 pino 原生签名/脱敏/禁 `console`。
- [ ] **后端与前端回归**：`servers/cloud-controller`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`packages/agent-controller` 单测/build 通过（按各项目 `package.json` 现有脚本；`no-console` 守卫含 migrations、`workspace-isolation`/`tenant-isolation` 回归）；`apps/agent-web`、`apps/admin-web` 零代码改动，L1 `graphql:check`/`build` 与既有 L2 回归通过；无契约外字段/文案变化。
- [ ] **L3 API 集成**：独立 spec `docs/engineering/plan/20261221-feat-cloud-container-lifecycle-reliability-api-spec.md` 落地 `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts` + `-support.ts`；`API-CCRL1~12` 全部通过（缺失 env 依赖用例显式 skip 并标注）；既有 `tests/api` 全量回归通过（与 E2E 串行禁止并行）。
- [ ] **L4 E2E 回归**：既有云容器/云存储相关 spec 与 `@smoke` 串行回归通过；未新增冗余 UI 穷举用例。
- [ ] **领域模型与文档**：上游 7 份领域模型同步保持有效（`CloudCallbackOutbox` 字段/索引/顺序屏障/终态证据/PX 口径/锁键与代码一致；`CloudContainer.mustFailure` 字段语义无误）；实现中发现偏差已按代码事实回写并在 PR 说明；本计划与独立 API spec 已提交 `feature/20261221-cloud-container-lifecycle-reliability` 分支；无手工历史文档清单更新。
- [ ] **上线单**：发布步骤（先 cloud-controller 再 agent-api、集合/索引校验、钩子/对账/推送/契约冒烟）、回滚方案（镜像回滚/关闭对账开关/Redis 键 TTL 自然过期/死信排查）、监控告警（Outbox 积压/死信、对账跳过/失败、锁超时/降级/丢锁、模型下发、云存储巡检、接口错误率）、环境变量清单（12 项新增 + 既有相关）评审确认。
- [ ] **PR 联动**：本节点产物提交后使用 `linkPullRequest` 关联主 PR [#863](https://github.com/Deliay/z-agent-gear/pull/863) 到当前工作流节点；如收到评审意见逐条处理并回复。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261221-cloud-container-lifecycle-reliability.md]]
- 关联技术提案：[[../proposals/20261221-feat-cloud-container-lifecycle-reliability.md]]
- 独立 API 集成测试 spec：[[20261221-feat-cloud-container-lifecycle-reliability-api-spec.md]]
- 领域模型：[[../../knowledges/domain/00-领域模型库-索引.md]]、[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/02-上下文地图.md]]、[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]、[[../../knowledges/domain/70-模型网关/00-上下文概览.md]]、[[../../knowledges/domain/80-计费与计量/00-上下文概览.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../../engineering/frontend-testing-architecture.md]]
- 代码入口：`servers/cloud-controller/src/models/callback-outbox.ts`、`src/services/callback-delivery.ts`、`src/services/callback-outbox-repository.ts`、`src/services/callback-outbox-dispatcher.ts`、`src/services/agent-api-client.ts`、`src/services/admin-billing-client.ts`、`src/services/storage-service.ts`、`src/index.ts`、`src/config/index.ts`；`servers/agent-api/src/services/distributed-lock.ts`、`distributed-keyed-mutex.ts`、`cloud-host-reconciler.ts`、`cloud-host-model-push.ts`、`cloud-controller-client.ts`、`cloud-host-service.ts`、`cloud-storage-service.ts`、`services/cloud-host/*`、`services/cloud-storage/*`、`src/models/cloud-container.ts`、`src/config/index.ts`、`src/index.ts`；`tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts`
- 契约：`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`

```bash
# cloud-controller（unit + build）
pnpm --dir servers/cloud-controller test -- run src/models/callback-outbox.test.ts src/services/callback-delivery.test.ts src/services/callback-outbox-repository.test.ts src/services/callback-outbox-dispatcher.test.ts src/services/agent-api-client.test.ts src/services/admin-billing-client.test.ts src/services/storage-service.test.ts src/harness-lifecycle.test.ts
pnpm --dir servers/cloud-controller test
pnpm --dir servers/cloud-controller run build

# agent-api（unit + build）
pnpm --dir servers/agent-api test -- run src/config/index.test.ts src/models/cloud-container.test.ts src/services/distributed-lock.test.ts src/services/distributed-keyed-mutex.test.ts src/services/cloud-host-reconciler.test.ts src/services/cloud-host-model-push.test.ts src/services/cloud-controller-client.test.ts src/services/cloud-host-service.test.ts src/services/cloud-storage-service.test.ts
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build

# 其它后端子项目回归
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# 前端（零代码改动，L1/L2 回归）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test

# L3 API（Aspire 编排；串行；见 tests/api/AGENTS.md）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test -- run src/agent-api/cloud-container-lifecycle-reliability.test.ts
pnpm --dir tests/api test

# L4 E2E（串行，禁止与 tests/api 并行同一套服务；见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:smoke
```


