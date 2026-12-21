---
description: 云容器生命周期可靠性与多副本协同优化（Issue #853）后端 API 集成测试 spec——范围、环境、数据准备、API-CCRL1~12 用例清单与断言、失败判定与执行纪律；覆盖 cloudcallbackoutbox 入队/索引/租约认领/顺序屏障/退避死信/重启续投、销毁钩子入队、agent-api 中间态云容器对账（online/exited/failed/mustFailure/destroying 跳过/storage 快照/跨租户）、模型刷新分布式 single-flight 可观察面与 pending PX、并发回调幂等与分布式锁键释放、内部端点契约回归
type: Permanent
tags: [云容器, Outbox, 对账, 分布式锁, API 测试]
---

# 云容器生命周期可靠性与多副本协同优化 - API 集成测试 Spec（spec-cloud-container-lifecycle-reliability-api）

**功能名称**：云容器生命周期可靠性与多副本协同优化（Issue #853）
**关联 PRD**：[[../../product/draft/20261221-cloud-container-lifecycle-reliability.md]]
**关联实现计划**：[[20261221-feat-cloud-container-lifecycle-reliability.md]]
**关联技术提案**：[[../proposals/20261221-feat-cloud-container-lifecycle-reliability.md]]
**关联 Issue**：[Deliay/z-agent-gear#853](https://github.com/Deliay/z-agent-gear/issues/853)
**Spec 版本**：v1.0
**创建日期**：2026-12-21
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261221-cloud-container-lifecycle-reliability`
**主 PR**：[Deliay/z-agent-gear#863](https://github.com/Deliay/z-agent-gear/pull/863)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`（CloudCallbackOutbox / 对账 / 多副本口径）、`70-模型网关/00-上下文概览.md`、`80-计费与计量/00-上下文概览.md`、`02-上下文地图.md` 与 `contracts/cloud-controller-websocket.md`、`contracts/observability.md`。

> 本 spec 是 [[20261221-feat-cloud-container-lifecycle-reliability.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/cloud-container-lifecycle-reliability.test.ts` 落地 `API-CCRL1~12`，夹具与 helper 收敛在 `tests/api/src/agent-api/cloud-container-lifecycle-reliability-support.ts`。
> 契约口径以提案 §3（API 契约设计）/ §4（数据模型）/ §5（核心流程）与 PRD §3.2 验收标准为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/support/front-users.ts`（`createFrontUser`、`agentApiBaseUrl`）、`tests/api/src/agent-api/funding.ts`（`fundFrontUser`）、`tests/api/src/support/workspace-fixtures.ts`（`personalGlobalWorkspaceId`）、`tests/api/src/agent-api/cloud-host-callback.test.ts`（直插 host/controller/workspace 与内部回调清理样板、`chargeHost` 计费单样板）、`tests/api/src/agent-api/cloud-host-list-query-performance-support.ts`（`gql`/`gqlRaw`/`gqlError`/`waitFor`/`getDb`/`seedCloudHost`/`seedController`/`createHarnessContainer`/`ensureHarnessWorkload`/`readContainerSecret` 等）、`tests/api/src/agent-api/model-config-push.test.ts` / `mock-server.ts`（mock 模型服务 + provider/模型 mutation 触发租户级下发）、`tests/api/src/cloud-controller/internal-api.test.ts`（cloud-controller 内部 REST 调用与 harness 容器创建）。只新增本需求夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| `cloudcallbackoutbox` 落库/索引/租约认领/投递成功清理/重启续投 | MongoDB `cloudcallbackoutbox`（集合、`listIndexes`、文档状态）；cloud-controller 内置 `CallbackOutboxDispatcher` | API-CCRL1、4、5、6 |
| 生命周期回调入队（销毁钩子）与终态/撤销快照 | cloud-controller `DELETE /internal/containers/:id`（harness 容器销毁触发 `onDestroyed`）；MongoDB `cloudcallbackoutbox`；agent-api `/internal/cloud-hosts/:id/terminal` 与 admin-api `/internal/billing/api-keys/revoke-by-host` 投递结果 | API-CCRL2、6 |
| 顺序屏障（`(target,hostId)`、同毫秒 `ready` 优先、`_id` 兜底、`nextAttemptAt` 对齐）与 `admin-api` 独立投递 | cloud-controller dispatcher；MongoDB `cloudcallbackoutbox`；agent-api `cloudhosts`/`sessions` | API-CCRL4 |
| 不可重试 4xx 死信隔离且不阻塞其他事项/目标 | agent-api 404（未知/已软删主机）/admin-api 200；MongoDB `cloudcallbackoutbox` | API-CCRL3 |
| `ready` / `terminal` 投递的业务副作用与幂等（默认会话、终态原因、存储归档联动、撤销独立收敛） | agent-api `POST /internal/cloud-hosts/:id/ready|terminal`；admin-api revoke；MongoDB `cloudhosts`/`sessions`/`cloudstorages` | API-CCRL1、2、6、11 |
| 中间态云容器定期对账（证据驱动、`destroying` 跳过、storage 快照、跨租户、批次/失败隔离） | agent-api `CloudHostReconciler` 周期任务；MongoDB `cloudhosts`/`cloudcontainers`/`cloudstorages`/`sessions` | API-CCRL7、8、9 |
| 模型下发跨副本 single-flight 可观察面（租户推送最终送达、连续变更最新清单、锁/pending 键清理、持有者存在时写 pending 标记且 TTL 毫秒口径） | GraphQL 租户级模型/供应商变更 mutation；`POST /internal/model-config/refresh`；Redis `agent-api:lock:model-refresh:*` / `agent-api:model-refresh:pending:*`；MongoDB `cloudcontainersecrets` | API-CCRL10、12 |
| 云容器分布式 keyed 互斥可观察面（并发回调串行、副作用唯一、锁键释放） | agent-api 内部回调并发请求；Redis `agent-api:lock:cloud-host:host:<hostId>`；MongoDB `cloudhosts`/`sessions`/`billingaccounts` | API-CCRL11 |
| 内部端点/GraphQL 契约回归与错误码不变 | agent-api `/internal/cloud-hosts/*`、`/internal/model-config/refresh`、`/graphql`；admin-api `/internal/billing/api-keys/revoke-by-host` | API-CCRL12 |

### 1.2 不在本 spec 范围

- **多副本并发精确计数/Redis 宕机/续租失败/丢锁分支**：同一轮只有一个副本执行、跨实例互斥的精确执行次数、`lease-renew-failed`/`lease-lost`/`backend-unavailable`/`fallback-local` 降级、模型刷新 CLIENT 侧双侧 Lua 竞态与 pending 补跑轮次计数、`CloudControllerClient` 两种错误映射、配置解析 fail-fast、三个 Service 拆分等价、Outbox 仓储/退避抖动/客户端分类精确分支由后端单测锁定（`T-CCRL-CB*`/`LOCK*`/`PUSH-SF*`/`RECON-LOCK*`/`HTTP*`/`SPLIT*`）；本 spec 只验证跨服务真实可观察结果（Mongo/Redis/GraphQL/内部 REST/secret）。
- **目标客户端未配置（`AGENT_API_URL`/`ADMIN_API_URL` 为空）不入队**：需要重启 cloud-controller 改变进程级 env，由 `callback-outbox-dispatcher.test.ts` 单测覆盖；本 spec 不重启 Aspire 服务。
- **真实 K8s / 真实 worker 握手 / 真实 Agent**：cloud-controller 以 `K8S_ENABLED=false` + Mongo repositories 运行；外部无法取得一次性 token 完成合法 worker 握手（见 `worker-handshake.test.ts`），因此 `ready` 钩子入队与对账主要由 DB 直插夹具与真实内部回调/dispatcher 可观察面验证，销毁钩子入队通过 `DELETE /internal/containers/:id` 真实触发。
- **存储回调重试改造**：`notifyStorageArchive`/`notifyStorageUsage`/`notifyStorageRestore` 的 4 次退避重试与 `callbackDeliveredAt` 巡检保持现状，既有 `cloud-storage-archive-optimization.test.ts` 回归，不在本 spec 新增。
- **前端 UI / L2 browser / L4 E2E 新增用例**：本次零 UI 改动、零契约变更，不新增 UI/E2E 用例；仅既有回归。
- **数据迁移**：无新 migration/回填；仅验证 `cloudcallbackoutbox` 索引由启动 `syncIndexes` 建立；不测试既有 `001~049` 迁移。
- **性能墙钟 SLA**：不设压测/慢用例；`cloud-host-reconcile` 使用默认 60s 周期/120s 阈值，用例以 `waitFor` + 单用例超时（180s）等待收敛，不使用固定短 sleep 作为通过条件。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# ports 以 aspire describe agent-api / admin-api / cloud-controller 为准
API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CLOUD_CONTROLLER_URL=http://localhost:<cloud-controller-port> \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<internal-api-token> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/cloud-container-lifecycle-reliability.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- **默认服务配置**：cloud-controller `CLOUD_CALLBACK_POLL_INTERVAL_MS=2000`、`CLOUD_CALLBACK_LEASE_MS=30000`；agent-api `CLOUD_HOST_RECONCILE_INTERVAL_MS=60000`、`CLOUD_HOST_RECONCILE_AFTER_MS=120000`、`CLOUD_HOST_RECONCILE_BATCH_SIZE=50`；模型/锁 TTL 默认 30000/10000/pending 300000。对账用例等待对账周期 + 阈值窗口（默认约 2~3 分钟）；单用例显式设置超时 `180_000`ms 并使用 `waitFor`（轮询 500ms，超时输出用例 ID/目标字段/当前 DB 值）。如部署环境支持在启动 Aspire 前通过 env 覆盖 `CLOUD_HOST_RECONCILE_INTERVAL_MS=2000`/`CLOUD_HOST_RECONCILE_AFTER_MS=5000` 可加速本地调试，但测试断言不得依赖具体轮次时间，只依赖最终收敛/保持事实。
- **测试隔离**：每个用例独立 `createFrontUser` / `createTeamWorkspaceFixture`（按需）；每个用例使用唯一后缀（ObjectId/时间戳）构造 hostId/containerId/eventId/名称；夹具文档直插后必须在 `finally` 清理（Mongo 文档、cloud-controller 容器 `DELETE /internal/containers/:id`、mock server/provider、Redis 键）；禁止跨用例共享可变状态；承接流程（ready→terminal、blocked→unblocked、触发→轮询→再触发）在单用例内完成并清理。
- **对账等待纪律**：`API-CCRL8` 放置 `updatedAt` 略晚于所有边界主机（边界主机 `now - 10min`、信号主机 `now - 9min`）的可收敛「信号主机」，按 `updatedAt` 升序同批先评估边界主机，再用 `waitFor` 观察信号主机收敛以证明至少一轮对账已执行并评估完边界主机，随后断言 `destroying`/中间态主机保持未变，避免依赖固定 sleep 或额外等待轮询窗口。
- **清理顺序**：先删/停止 fixture 产生的 outbox 记录（避免 dispatcher 在清理后继续重试）、再删容器（`DELETE` 会产生新 outbox，清理时一并删除对应 eventId 或等其投递后删）、最后删 host/controller/workspace/storage/session/container 文档与 Redis 键；清理失败输出可读上下文但不掩盖断言失败。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `ADMIN_API_URL` | API-CCRL2/11/12 需要（admin-api 直调计费/撤销断言）；其它用例通过 cloud-controller 内部配置间接依赖 | admin-api GraphQL 基地址（用于 `/internal/billing/charges` 等内部端点与 GraphQL） |
| `CLOUD_CONTROLLER_URL` | API-CCRL6/10/12 需要（创建/清理 harness 容器、触发销毁钩子）；其余用例观察 outbox 投递必需但测试本身不直调 | cloud-controller 基础地址（不带 `/graphql`/尾斜杠） |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | API-CCRL6/10/12 需要 | cloud-controller 内部 REST Bearer token（与 Aspire `internal-api-token` 同源） |
| `INTERNAL_API_TOKEN` | 必需 | 前台开户 `createFrontUser`、agent-api 内部回调、admin-api 内部计费/撤销端点鉴权 |
| `MONGODB_URI` | 所有用例必需 | 直读/直写 `cloudcallbackoutbox`/`cloudhosts`/`cloudcontainers`/`cloudstorages`/`sessions`/`controllers`/`controllerworkspaces`/`cloudcontainersecrets`/`cloudworkloads`/`billingaccounts` 及索引断言；缺失时全部用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | API-CCRL10/11 需要（及 Redis 键断言）；缺失时对应用例显式 skip 并标注「(需 REDIS_URL)」 | ioredis 连接（Aspire `rediss://` 需 `NODE_EXTRA_CA_CERTS` 或 `NODE_TLS_REJECT_UNAUTHORIZED=0`）；读取/预置/清理锁与 pending 键、TTL |
| `CLOUD_STORAGE_ENABLED` | 可选（默认 `true`） | 为 `'false'` 时 API-CCRL2/8 的存储联动分支显式 skip 并标注 |
| `CLOUD_HOST_MODEL_BASE_URL` / `HARNESS_ENABLED` / `GITHUB_*` / `CREDENTIAL_ENCRYPTION_KEY` | 不需要 | 不创建真实 K8s 云容器（host 直插）、不调用 agent-api `createCloudHost`、不涉及仓库/GitHub；mock provider 凭据加密由 `agent-api` 服务端使用 Aspire 注入的自身配置完成（与既有 `model-config-push.test.ts` / `cloud-host-list-query-performance.test.ts` 一致），测试进程不读取 `CREDENTIAL_ENCRYPTION_KEY` |
| 新增环境变量（测试套件自身） | **无** | 被测服务新增 12 项变量均有默认值；本 spec 不新增测试专用开关 |

### 2.3 helpers（置于 `cloud-container-lifecycle-reliability-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `createFrontUser()` / `fundFrontUser()` / `personalGlobalWorkspaceId()`（复用） | 独立前台用户（personal 租户/全局工作区）、计费余额、个人全局工作区 id | 全部；API-CCRL9/10/11 |
| `gql` / `gqlRaw` / `gqlError`（复用 `cloud-host-list-query-performance-support.ts`） | GraphQL POST；`gql` 断言无 errors；`gqlError` 提取 message/code；`gqlRaw` 支持自定义头 | API-CCRL9/10/12 |
| `getDb` / `closeMongo` / `oid` / `waitFor` / `sleep`（复用） | Mongo 连接、ObjectId 构造、轮询收敛（支持 180s 超时与上下文字段） | 全部 |
| `seedCloudHost(db, user, overrides)`（扩展复用） | 直插 `cloudhosts`：`_id/name/userId/tenantId/controllerId/keyId/workspaceId/workingDirectoryId/resourceWorkspaceId/containerId/status/harnessTypes/harnessKeys/createDefaultSession/defaultSessionId/readyAt/stoppedAt/failureReason/storageId/tenantId/deletedAt/createdAt/updatedAt`；`updatedAt` 可显式设为陈旧时间；同时可通过 `seedController`/`seedLegacyWorkspace` 准备 `controllers` 与 `controllerworkspaces`（handleReady 默认会话需要 `workspaceId`/`workingDirectoryId`） | API-CCRL1~4、6~9、11、12 |
| `seedCloudContainer(db, overrides)` | 直插 `cloudcontainers` 只读镜像：`_id/hostId/purpose/status/exitReason/mustFailure/storageId/storageArchiveStatus/storageArchiveId/storageArchiveSkipped/tenantId/workspaceId/userId/createdAt/updatedAt`；`status` 支持 `creating/connecting/initializing/online/exited/failed/destroying` | API-CCRL7/8/9 |
| `seedCloudStorage(db, overrides)` | 直插 `cloudstorages`（`status:'ATTACHED'`, `attachedCloudHostId`, `attachedControllerId`, `resourceWorkspaceId`, `tenantId`, `createdBy`, `sizeGi`, `currentArchive:null` 等），用于终态 storage 快照联动断言与清理 | API-CCRL2/8 |
| `seedCloudCallbackOutbox(db, input)` / `deleteCloudCallbackOutbox(db, eventIds?)` | 直插 `cloudcallbackoutbox` 记录：`eventId`（调用方保证唯一/可按规则构造）、`target`、`eventType`、`hostId`、`containerId`、`payload`、`delivered:false`、`deliveredAt:null`、`attempts:0`、`nextAttemptAt`（可指定到期/未来）、`lastError:null`、`claimedAt:null`、`claimedBy:null`、`failed:false`、`createdAt`（可指定同毫秒）；清理按 `eventId` 前缀/列表 | API-CCRL1~6 |
| `readCloudCallbackOutbox(db, eventId)` / `waitForOutboxDelivered(db, eventId)` / `waitForOutboxFailed(db, eventId)` | 直读 outbox 文档；轮询至 `delivered===true && deliveredAt` 或 `failed===true`（超时输出当前文档） | API-CCRL1~6 |
| `readIndexes(db, collection)` | 列出集合索引 `{name,key,unique,expireAfterSeconds}` | API-CCRL5 |
| `redisGet` / `redisSetPx` / `redisTtl` / `redisDel` / `redisExists`（ioredis，惰性连接） | 读取/预置锁与 pending 键、断言 TTL/值、清理用例键 | API-CCRL10/11 |
| `postAgentInternal(path, body?, token?)` / `postAdminInternal(path, body?, token?)` | 带 Bearer `INTERNAL_API_TOKEN` 调 agent-api/admin-api 内部端点；返回 `Response`（供断言 status/JSON） | API-CCRL1/2/3/11/12 |
| `postCloudController(path, init?)` / `deleteCloudControllerContainer(id)` | 带 `CLOUD_CONTROLLER_INTERNAL_TOKEN` 调 cloud-controller 内部 REST；创建/删除 harness 容器 | API-CCRL6/10/12 |
| `ensureHarnessWorkload(db)` / `createHarnessContainer(base, token, input)`（复用 #846 support） | 确保合法 `workloadKind:'harness'` 的 `cloudworkloads` 行；调 `POST /internal/containers`（`purpose:'harness'`，带 `hostId/hostName/harnessTypes/expiresAt/secrets/workloadPlan` 等）创建容器并返回 `{id, ...}` | API-CCRL6/10/12 |
| `createMockModelServer()` / `createProvider` / `toggleModel` / `createCustomModel` / `deleteProvider`（复用 `mock-server.ts` + `model-config-push.test.ts` 样板） | 启动 mock 模型服务、GraphQL 创建 provider + 模型（唯一名称）、触发租户级模型变更下发与清理 | API-CCRL10 |
| `readContainerSecret(db, containerId)` | 轮询/直读 `cloudcontainersecrets` 的 `modelProviders` JSON 字符串 | API-CCRL10 |
| `chargeHost(db, userId, hostId)` / `readBillingBalance(db, userId)`（复用 `cloud-host-callback.test.ts` 样板） | 为直插 host 在 admin-api 创建真实 `cloud_host.create` 扣费，读取账户余额断言终态退款幂等一次 | API-CCRL11（及 API-CCRL7 可选） |
| `cleanupHostFixture(db, ids)` / `cleanupRedisKeys(keys)` | 统一清理 `sessions/cloudhosts/cloudcontainers/cloudstorages/controllers/controllerworkspaces/cloudcallbackoutbox/billing...` 与本用例 Redis 键 | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message`（必要时 `extensions.code`）；MongoDB/Redis 为持久化事实源；所有直写仅限本 spec §3 明确列出的夹具并在用例注释注明模拟语义；`waitFor` 超时即失败并输出用例 ID/目标字段/当前文档值；不打印完整 token/secret/请求体。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/个人全局工作区 | `createFrontUser()` 每次独立；用户 B 独立创建 | 全部；API-CCRL9 跨租户 |
| F2 | CloudHost 夹具 | `seedController` + `seedLegacyWorkspace`（插 `controllers`/`controllerworkspaces`）+ `seedCloudHost` 直插 `cloudhosts`：`status` 按场景 `STARTING/RUNNING/STOPPING/STOPPED/FAILED`；`createdAt/updatedAt` 显式控制（对账场景 `updatedAt = now - 10min` 超过默认 120s 阈值）；`containerId` 有效 ObjectId（对账/关联）或 `null`；`workspaceId`/`workingDirectoryId` 指向 `controllerworkspaces` 记录以支持 `handleReady` 默认会话规则（`harnessTypes:['OPENCODE']`、`createDefaultSession:true`）；可选 `readyAt`/`storageId`/`tenantId` | API-CCRL1~4、6~9、11、12 |
| F3 | CloudContainer 只读镜像夹具 | `seedCloudContainer` 直插 `cloudcontainers`：`_id` 与 host 的 `containerId` 一致；`hostId` 指向 host；`status` 按证据场景：`online`/`exited`/`failed`/`destroying`/`creating`/`connecting`/`initializing`；`exitReason`、`mustFailure`、`storageId`、`storageArchiveStatus`、`storageArchiveId`、`storageArchiveSkipped` 按场景；`tenantId`/`workspaceId`/`userId` 与 host 对应 | API-CCRL7、8、9 |
| F4 | CloudStorage 夹具 | `seedCloudStorage` 直插 `cloudstorages`：`status:'ATTACHED'`、`attachedCloudHostId: hostId`、`attachedControllerId`、`resourceWorkspaceId`、`tenantId`/`createdBy`、`sizeGi:10`、`billingRate:'FULL'`、`currentArchive:null`；host `storageId` 指向该存储、`readyAt` 非空（终态走 `markArchiving` 而非 release） | API-CCRL2、8（`CLOUD_STORAGE_ENABLED !== 'false'`） |
| F5 | CloudCallbackOutbox 夹具 | `seedCloudCallbackOutbox` 直插 `cloudcallbackoutbox`：按 eventId 规则构造（`cloud-host.ready:<hostId>:<containerId>` / `cloud-host.terminal:<hostId>:<containerId>` / `billing.revoke-by-host:<hostId>:<containerId>`）；`target`/`eventType`/`payload` 按场景；`nextAttemptAt` 到期（past）或未来（屏障阻断）；`claimedAt` 可置过期（重启续投）；`createdAt` 可置同毫秒；由真实 cloud-controller dispatcher 认领投递 | API-CCRL1~6 |
| F6 | 销毁钩子 harness 容器夹具 | `ensureHarnessWorkload(db)` + `createHarnessContainer` 创建 `purpose:'harness'` 容器（带 `hostId` 指向已插 host、`harnessTypes:['opencode']`、合法最小 `secrets`、`workloadPlan` 至少 1 条、`expiresAt` 未来），随后 `DELETE /internal/containers/:id` 触发销毁；清理删除容器及 outbox | API-CCRL6 |
| F7 | 模型/供应商 fixture | `startMockServer([{id: uniqueModelName, contextLength: 128000}])` + GraphQL `createProvider`（唯一名称、`type:'OpenAI'`、`endpoint:'http://127.0.0.1:<port>/v1'`、`credentialType:'api_key'`、`credentialValue:'sk-test-fake-key'`）；通过 `toggleModel` / `createCustomModel`（租户级 mutation）触发下发；清理 `deleteCustomModel`/`deleteProvider` + `mock.close()` | API-CCRL10 |
| F8 | Redis 键 fixture | `redisSetPx('agent-api:lock:model-refresh:tenant:<tenantId>', 'other-replica-token', 30000)` 模拟其他副本持有锁；读取/断言 `agent-api:lock:model-refresh:tenant:<tenantId>`、`agent-api:model-refresh:pending:tenant:<tenantId>`、`agent-api:lock:cloud-host:host:<hostId>`、`agent-api:lock:cloud-storage-reconcile`/`agent-api:lock:cloud-host-reconcile`（存在性/TTL）；`finally` 中 `redisDel` 清理本用例键 | API-CCRL10、11 |
| F9 | 计费夹具 | `fundFrontUser(userId, userId)` + `chargeHost(db, userId, hostId)`（admin-api `POST /internal/billing/charges` 创建 `cloud_host.create` 扣费），记录充值后/扣费后/终态后余额 | API-CCRL11（及可选 7） |

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**Outbox `eventId` 唯一幂等、`delivered` 成功只允许 false→true 且清空认领、`failed` 隔离不自动重试；顺序屏障仅约束 `(target='agent-api', hostId)`（`ready` 先于 `terminal`，同毫秒优先级 + `_id`，屏障命中释放且 `nextAttemptAt` 对齐前序不早于 now），`admin-api` 撤销独立不被阻塞**；**`onDestroyed` 均入队终态与撤销两项且载荷为事件快照（reason 缺省省略、storage 空省略、仅 `archiveSkipped:true` 携带），计费 `billingoutbox` 不受影响**；**对账只依据 `cloudcontainers` 已收口证据（`STARTING+online` 就绪证据、`exited`/`failed` + `mustFailure` 终态证据）调用既有处理，`destroying` 与其它中间态/缺失证据不改写，不提前释放存储，不直接旁路写 `cloudhosts`，跨租户无上下文执行**；**模型刷新并发/轮次中触发最终送达最新清单并清理锁与 pending，持有者存在时同脚本写 pending 标记（PX 毫秒 TTL ≤ `MODEL_REFRESH_PENDING_TTL_MS`）**；**并发同 host 回调串行幂等、退款/默认会话/会话结束不重复、请求结束后锁键释放**；**内部端点/GraphQL 契约与错误码不变**。

### 4.1 生命周期回调 Outbox 与内部回调（API-CCRL1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CCRL1 | 就绪 Outbox 投递 `STARTING→RUNNING`、默认会话与幂等（需 MONGODB_URI） | 用户 A 独立创建；`seedController` + `seedLegacyWorkspace` + `seedCloudHost(status:'STARTING', harnessTypes:['OPENCODE'], createDefaultSession:true, workspaceId=workspaceId, workingDirectoryId=workspaceId, containerId=unique, updatedAt=now)`；`seedCloudCallbackOutbox({eventId:'cloud-host.ready:<hostId>:<containerId>', target:'agent-api', eventType:'cloud-host.ready', hostId, containerId, payload:{}, nextAttemptAt: past})`；`waitForOutboxDelivered(eventId)`；再直调 `POST /internal/cloud-hosts/:hostId/ready` 一次验证幂等 | outbox 文档 `delivered===true`、`deliveredAt` 为近期 Date、`claimedAt===null`、`claimedBy===null`、`lastError===null`、`attempts===0`、`failed===false`；`cloudhosts` 文档 `status==='RUNNING'`、`readyAt` 非空、`defaultSessionId` 非空；`sessions` 中该 `controllerId` 会话恰好 1 条且未结束；再次内部 ready 返回 200，`sessions` 数量仍为 1、`defaultSessionId` 不变；可选断言 `agent-api:lock:cloud-host:host:<hostId>` 不存在 |
| API-CCRL2 | 终态 Outbox 快照投递（failed/reason/storage 归档联动）与模型 Key 撤销独立送达（需 MONGODB_URI；存储断言需 `CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A + host `RUNNING`（`readyAt` 非空）；若存储启用：`seedCloudStorage({status:'ATTACHED', attachedCloudHostId:hostId, attachedControllerId:controllerId, resourceWorkspaceId, tenantId, createdBy:userId})`，host `storageId` 指向它；`seedCloudCallbackOutbox` 两条同 hostId：① target `agent-api` eventType `cloud-host.terminal` `payload:{status:'failed', reason:'e2e terminal failure', storage:{id:storageId, archiveStatus:'pending', archiveId:'archive-e2e-1'}}`；② target `admin-api` eventType `billing.revoke-by-host` `payload:{cloudHostId:hostId}`；均 `nextAttemptAt: past`；`waitForOutboxDelivered` 两条；等待后直读 host/storage/session；再直调内部 terminal 同 payload 一次验证幂等 | 两条 outbox 均 `delivered===true`、`claimedAt===null`、`lastError===null`；`cloudhosts` 为 `status==='FAILED'`、`failureReason==='e2e terminal failure'`、`stoppedAt` 非空、`containerId===null`；存储启用时 `cloudstorages` 为 `status==='ARCHIVING'` 且 `currentArchive.archiveId==='archive-e2e-1'`（或实现写后对应归档占位，不得为 `ATTACHED`/`IDLE` 误释放）；该 controller 未结束会话为 0；再次内部 terminal 返回 200，host/存储状态与文档不产生第二次副作用（`currentArchive`/状态保持不变，不重复创建会话/退费，若 `billingaccounts` 可读无额外退款/扣费）；`billingoutbox` 中该容器（若由真实容器触发）无新增重复事件（此用例仅验证回调文档） |
| API-CCRL3 | 不可重试 4xx 死信隔离且不阻塞其他事项与其他目标（需 MONGODB_URI） | 用户 A + 有效 `STARTING` host H_good；另构造不存在的合法 ObjectId `missingHostId`（不在 `cloudhosts`）；直插 3 条 outbox：① target `agent-api` eventType `cloud-host.terminal` `hostId:missingHostId` `payload:{status:'stopped'}`；② target `admin-api` eventType `billing.revoke-by-host` `hostId:missingHostId` `payload:{cloudHostId:missingHostId}`；③ target `agent-api` eventType `cloud-host.ready` `hostId:H_good` 合法 `eventId`；均 `nextAttemptAt: past`；`waitForOutboxFailed(①)`、`waitForOutboxDelivered(②)`、`waitForOutboxDelivered(③)`；等待 ≈ 1 个轮询周期后重读 ① | ① 所在 agent-api 端点返回 404（不可重试）→ outbox ① `failed===true`、`delivered===false`、`lastError` 包含 `404`/错误摘要（截断、不含 Bearer/token/请求体）、`claimedAt===null`、`claimedBy===null`；② admin-api 目标 `delivered===true`、`deliveredAt` 非空（不被 ①/agent-api 失败阻塞）；③ 有效 host `delivered===true` 且 H_good 转为 `RUNNING`（失败事项不阻塞其他主机/目标）；重读 ① 保持 `failed===true`、`attempts` 不再增加（不无限重试） |
| API-CCRL4 | 顺序屏障、同毫秒确定性排序、`nextAttemptAt` 对齐与 `admin-api` 不被阻塞（需 MONGODB_URI） | 用户 A + `STARTING` host H（含默认会话前置目录）；令 `T = new Date()` 同一毫秒：**先插 Tm 再插 R**（确保 `Tm._id < R._id`，确定性验证事件优先级覆盖 `_id` 序）——直插 terminal 记录 Tm（`createdAt:T`, `nextAttemptAt: past`, `payload:{status:'stopped'}`），再插 ready 记录 R（`createdAt:T`, `nextAttemptAt: now+60s` 未来，`payload:{}`），并插 admin 撤销记录 Rv（`target:'admin-api'`, `eventType:'billing.revoke-by-host'`, `payload:{cloudHostId:H}`, `nextAttemptAt: past`, 同 host）；先等待 Rv 投递并观察 Tm 被屏障处理（记录对齐后的 `Tm.nextAttemptAt`），随后用 `updateMany({eventId:{$in:[R.eventId,Tm.eventId]}}, {$set:{nextAttemptAt:new Date(Date.now()-1000)}})`（或两次 `updateOne`）**同时将 R 与 Tm 的 `nextAttemptAt` 改为 past** 使两者真正到期（不依赖 `markDelivered` 自动唤醒后序记录）；`waitForOutboxDelivered(R)`、`waitForOutboxDelivered(Tm)`；读取 host/session/deliveredAt | ① 在 R 未到期期间：Rv `delivered===true`（`admin-api` 不被 `agent-api` 屏障/未投递阻塞）；Tm 未被投递（`delivered===false`），被认领后释放：`claimedAt===null`、`claimedBy===null`、`attempts===0`（或未增加，屏障不计失败）、`nextAttemptAt >= R.nextAttemptAt`（对齐前序且不早于当前时刻），host H 仍 `STARTING`；② R 与 Tm 同时改为 past 后：R 先投递 → host 先变 `RUNNING` 且有默认会话，随后 Tm 投递 → host 终态 `STOPPED`（`stoppedAt` 非空、`containerId===null`、`readyAt` 保留），`sessions` 中默认会话存在且 `status==='ended'`；③ 两条 `delivered===true`、`claimedAt===null`，且 `R.deliveredAt <= Tm.deliveredAt`；④ 尽管 `Tm._id < R._id`，同毫秒仍由 ready 优先级保证先投递（验证事件优先级 `ready < terminal` 覆盖 `_id` 序）；`updateMany` 后 `waitFor` 默认超时足够（两者均已到期，无需等待 60s） |
| API-CCRL5 | 租约过期（重启续投）重新认领、`eventId` 重复入队幂等与集合索引形态（需 MONGODB_URI） | 用户 A + `STARTING` host H；直插 ready outbox 记录 E（`eventId` 规则，`claimedAt = new Date(Date.now() - 10*60_000)` 过期，`claimedBy:'dead-replica'`, `nextAttemptAt: past`）；随后用 `db.collection('cloudcallbackoutbox').insertOne({...与 E 相同 eventId...})` 尝试重复插入并捕获错误；`waitForOutboxDelivered(E.eventId)`；`readIndexes(db,'cloudcallbackoutbox')` | ① 重复插入抛 Mongo duplicate key（`code===11000`）且集合中该 `eventId` 仅 1 条（唯一索引幂等基础）；② 过期租约记录被真实 dispatcher 重新认领并投递成功：`delivered===true`、`deliveredAt` 非空、`claimedAt===null`、`claimedBy===null`、`attempts===0`；host 转为 `RUNNING`；③ 索引断言：存在 `uniq_cloud_callback_event`（key `{eventId:1}`，`unique===true`）、`cloud_callback_claim`（key `{delivered:1,failed:1,nextAttemptAt:1,createdAt:1}`）、`cloud_callback_target_host_order`（key `{target:1,hostId:1,delivered:1,failed:1,createdAt:1}`）、`cloud_callback_delivered_ttl`（key `{deliveredAt:1}`, `expireAfterSeconds===2592000`）；不存在额外/缺失关键索引；无既有集合数据被改动 |
| API-CCRL6 | `onDestroyed` 钩子真实入队 terminal + revoke 快照、投递收敛与销毁重复幂等（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | 用户 A + `STARTING` host H（`containerId: null`、`updatedAt: now`，避免被 `CloudHostReconciler` 扫描或与容器关联干扰）；`ensureHarnessWorkload` 后 `createHarnessContainer` 创建 `purpose:'harness'`、`hostId:H` 的容器 C（返回 id，状态 `connecting` 或 `created`）；直读 `cloudcontainers` 记录当前 `exitReason`/`storageId`（应为 null 或已知）；调 `DELETE /internal/containers/C` 触发销毁；清理时删除容器；断言下列 | ① 接口返回 2xx（销毁成功）；② `cloudcallbackoutbox` 出现两条 `eventId` 唯一记录：`cloud-host.terminal:<H>:<C>`（target `agent-api`，eventType `cloud-host.terminal`）与 `billing.revoke-by-host:<H>:<C>`（target `admin-api`，eventType `billing.revoke-by-host`）；terminal `payload.status==='stopped'`（`exited` 且非 `mustFailure`）、无 `storage` 字段（未挂载存储），若销毁有 `exitReason` 则 `payload.reason` 与事件产生时容器 `exitReason` 一致（无则省略）；revoke `payload` 严格 `{cloudHostId:H}`（无额外凭据字段）；③ 等待两条 `delivered===true`，H 由 `STARTING` 收敛为 `STOPPED`（`stoppedAt` 非空）；④ 再次对已终态容器调用 `DELETE` 不新增同 `eventId` 文档（`countDocuments({eventId})===1`）；⑤ 清理 outbox 两条记录与容器/host 文档；若销毁还写入其它事件，仅断言本需求两条 |

### 4.2 中间态云容器定期对账（API-CCRL7~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CCRL7 | 对账证据收敛：`STARTING+online→RUNNING`（默认会话）、`STARTING+exited→STOPPED`、`STARTING+exited+mustFailure→FAILED`、`STOPPING+failed→FAILED`（需 MONGODB_URI） | 用户 A 独立创建 4 台 host（均 `updatedAt = now - 10*60_000` 超过默认 120s 阈值、`deletedAt:null`、有效 `containerId`、含 controller/legacy workspace 以支持默认会话）：① H_ready `STARTING` + mirror C1 `status:'online'`；② H_stop `STARTING` + mirror C2 `status:'exited'`, `mustFailure:false`, `exitReason:null`；③ H_fail `STARTING` + mirror C3 `status:'exited'`, `mustFailure:true`, `exitReason:'required workload failed'`；④ H_stopfail `STOPPING` + mirror C4 `status:'failed'`, `exitReason:'boom'`；插入 4 条 `cloudcontainers` 镜像（status 对应、timestamp 控制在阈值前）；`waitFor`（每用例超时 180s，轮询 500ms）直至四台 host 分别收敛（以 H_ready `RUNNING`、H_stop `STOPPED`、H_fail `FAILED`、H_stopfail `FAILED` 为收敛判据）；查询 `sessions` | ① H_ready：`status==='RUNNING'`、`readyAt` 非空、`defaultSessionId` 非空；该 `controllerId` 默认会话恰好 1 条；② H_stop：`status==='STOPPED'`、`stoppedAt` 非空、`containerId===null`；③ H_fail：`status==='FAILED'`、`failureReason==='required workload failed'`、`stoppedAt` 非空、`containerId===null`；④ H_stopfail：`status==='FAILED'`、`failureReason==='boom'`、`stoppedAt` 非空、`containerId===null`；⑤ 所有对账写入均来自现有状态处理结果（无旁路字段/多余会话；`cloudcontainers` 镜像未被 agent-api 修改）；清理 host/container/controller/workspace/session 与相关 outbox |
| API-CCRL8 | 对账边界：`destroying` 跳过不提前释放存储、storage 快照联动、中间态/缺失证据/`containerId:null`/未超阈值不处理（需 MONGODB_URI；存储分支需 `CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A 创建 1 台「信号主机」H_sig `STOPPING` + mirror `exited`（`updatedAt = now - 9*60_000`，略晚于边界主机，证明至少一轮对账已执行且同轮已评估所有更早边界主机）；同时创建边界主机（`updatedAt = now - 10*60_000`，均超过默认 120s 阈值）：① H_destroy `STOPPING` + mirror `destroying` + 挂载存储 S_d（`seedCloudStorage status:'ATTACHED', attachedCloudHostId:H_destroy`, host `storageId:S_d`, host `readyAt` 非空）；② H_store `STOPPING` + mirror `exited`（`storageId:S_store`, `storageArchiveStatus:'pending'`, `storageArchiveId:'arch-reconcile-1'`, `storageArchiveSkipped:false`）+ host 挂载 `S_store`（ATTACHED，`readyAt` 非空）；③ H_skip_connecting `STARTING` + mirror `connecting`；④ H_skip_online_stop `STOPPING` + mirror `online`；⑤ H_skip_missing `STARTING` + `containerId` 指向不存在 ObjectId（无 mirror 文档）；⑥ H_null_container `STARTING` + `containerId:null`；⑦ H_fresh `STARTING` + mirror `exited` + `updatedAt=now`（未超过阈值）；全部 `deletedAt:null`；等待 `waitFor` H_sig `STOPPED` 且 H_store `STOPPED` 后直接读取所有边界文档（候选按 `updatedAt` 升序、批次上限 50，H_sig 晚于边界主机，其收敛即证明边界主机已在同批被评估，无需额外等待轮询窗口） | ① H_sig 收敛 `STOPPED`（信号主机 `updatedAt` 略晚，证明对账轮次已实际运行且按 `updatedAt` 升序已先评估更早的边界主机，避免固定 sleep 判断）；② H_destroy 保持 `STOPPING`、`stoppedAt` 空，存储 S_d 仍 `ATTACHED`（未被提前 `releaseStorage`/改 `IDLE`）、未产生归档占位；③ H_store 收敛 `STOPPED`、`containerId===null`；存储 S_store 状态变为 `ARCHIVING`，`currentArchive.archiveId==='arch-reconcile-1'`（镜像 storage 快照同口径组装后经 `handleTerminal` 联动，未被误释放为 IDLE/ATTACHED）；④ H_skip_connecting/H_skip_online_stop/H_skip_missing/H_null_container/H_fresh 均保持原状态与字段不变（无 `stoppedAt`/`failureReason`/`containerId` 改写），无新增会话/存储/计费副作用；`cloudcontainers` 镜像未被修改；⑤ 清理时确保将测试 host/storage 状态复位或删除（仅删本用例新建文档） |
| API-CCRL9 | 跨租户/工作区对账自动收敛不越权（需 MONGODB_URI） | 用户 A 与用户 B（独立租户，独立 `createFrontUser`）各创建 1 台 `STARTING` host（A 的 host HA、B 的 host HB；均有效 containerId + mirror `online` + `updatedAt=now-10min`，A/B 各自 controller/legacy workspace）；不携带任何 `x-workspace-id`；等待 `waitFor` HA/HB 均 `RUNNING`；分别用 A token 查 `myCloudHosts`、`cloudHost(id:HB)`，用 B token 查 `myCloudHosts`、`cloudHost(id:HA)` | ① HA 与 HB 均收敛为 `RUNNING` 且各自有 `defaultSessionId`（校验时使用各自默认会话所属 `controllerId`/`userId` 归属正确，A/B 互不影响；证明系统任务显式清空工作区上下文后跨租户处理，不依赖请求上下文）；② A 的 `myCloudHosts` 仅含 HA 不含 HB，`cloudHost(id:HB)` 返回 `null`；B 的 `myCloudHosts` 仅含 HB 不含 HA，`cloudHost(id:HA)` 返回 `null`（对账不扩大可见性/不越权回显）；③ 会话/主机文档归属（`userId`/`tenantId`）各自正确，无跨租户关联；④ 无 GraphQL errors；清理两套 fixture |

### 4.3 多副本协同可观察面（API-CCRL10~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CCRL10 | 模型下发跨副本 single-flight 可观察面：租户推送最终送达最新清单、锁/pending 清理、持有者存在时写 pending（PX TTL ≤ 300s）、`/internal/model-config/refresh` 合约回归（需 MONGODB_URI + REDIS_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN + INTERNAL_API_TOKEN） | 用户 A（独立租户）；`startMockServer` 启动 mock（含唯一模型名 `ccrl-m1-<suffix>`）并 GraphQL `createProvider` 创建 provider/模型 P1（在创建主机前完成，避免创建期触发）；`ensureHarnessWorkload` + `createHarnessContainer` 创建容器 C（`userId/tenantId=A`、`hostId` 唯一）；直插 1 台 `RUNNING` 未软删 host H（`containerId:C`, `resourceWorkspaceId=A 的 personalGlobalWorkspaceId`, `tenantId/tenantId=A`, `controllerId` 有效）；记录初始 `cloudcontainersecrets.modelProviders`；① 触发租户级模型变更：`toggleModel(P1.modelId)`（禁用）再/或启用（或 `createCustomModel(P1, 'ccrl-m2-<suffix>')`），`waitFor` `readContainerSecret(C)` 的 `modelProviders` 包含最新模型清单（第一轮）；等待并断言 Redis 键；② 第二轮再新增模型 P3（`createCustomModel`）触发；`waitFor` secret 更新包含 P3；③ 模拟其他副本持有租户锁：`redisSetPx('agent-api:lock:model-refresh:tenant:<tenantId>', 'other-replica-token', 30000)`；触发一次租户级模型变更 mutation（保持请求正常返回）；`waitFor` Redis 存在 `agent-api:model-refresh:pending:tenant:<tenantId>` 并读取 TTL；随后 `redisDel` 清理两个键；④ 调 `POST /internal/model-config/refresh` 验证契约：无 token → 401、`{scope:'other'}` → 400 `INVALID_SCOPE`、`{scope:'global'}` → 202 `{accepted:true}`（合法全局刷新在串行套件内执行且等待全局锁键清理/不影响本用例租户密钥断言，必要时仅验证状态码/响应，随后等待 redis 锁键不残留）；清理 provider/模型/容器/host/secret 文档与 Redis 键 | ① 第一轮 mutation 无 GraphQL errors，`waitFor`（60s）内 `cloudcontainersecrets` 中 C 的 `modelProviders` JSON 可解析且包含 P1/最新模型名；等待后 `redisGet('agent-api:lock:model-refresh:tenant:<tenantId>')` 为 null、`agent-api:model-refresh:pending:tenant:<tenantId>` 为 null（轮次结束释放锁且无 pending 残留）；② 第二轮 mutation 后 secret 反映最新清单（包含 P3/不含被禁用模型，视操作而定），不沿用第一轮旧 JSON；再次锁/pending 清理；③ 预置其他副本锁后触发 mutation：mutation 正常返回无 errors（不阻塞 HTTP），Redis `agent-api:model-refresh:pending:tenant:<tenantId>` 存在，值非空，`TTL > 0` 且 `TTL <= 300`（对应 `PX 300000ms` 口径；同时允许 `pttl <= 300000`，不得为 -1 无过期或 >300s）；清理锁/pending 键后不存在；④ `/internal/model-config/refresh`：无 token 401、非法 scope 400 `INVALID_SCOPE`、合法 global 202 `{accepted:true}`，既有响应形态不变；清理 provider/容器/host/secret 与 Redis 键；mock provider 凭据加密由 agent-api 服务端完成，测试进程不依赖 `CREDENTIAL_ENCRYPTION_KEY` |
| API-CCRL11 | 云容器分布式互斥可观察面：并发终态回调串行幂等、退款一次、锁键释放（需 MONGODB_URI + REDIS_URL；退款断言需 ADMIN_API_URL + INTERNAL_API_TOKEN） | 用户 A；`createFrontUser` 后 `fundFrontUser`，记录充值后余额 B0；`seedController` + `seedLegacyWorkspace` + `seedCloudHost(status:'STARTING', createDefaultSession:true, harnessTypes:['OPENCODE'], ...)`；用 `chargeHost(db, userId, hostId)` 创建真实 `cloud_host.create` 扣费（记扣费后余额 B1 = B0 - 创建费）；并发发起两个 `POST /internal/cloud-hosts/:hostId/terminal`（body `{status:'failed', reason:'concurrent terminal'}`，均带 `INTERNAL_API_TOKEN`，`Promise.all`），必要时同时再发一次 ready 回调验证与终态并发顺序由 CAS 决定（若 ready 在终态后到达不建默认会话/保持 FAILED；本用例以终态并发为主）；等待两响应；等待 Redis 锁键不存在；直读 host/balance/sessions/outbox 相关（无 outbox 时为 null） | ① 两个并发 terminal 均返回 200（一个执行 CAS 收尾，另一个早期终态幂等补副作用），无 500；② `cloudhosts` 状态 `FAILED`、`failureReason==='concurrent terminal'`、`stoppedAt` 非空、`containerId===null`；③ 未就绪即终态退款幂等恰好一次：账户 `billingaccounts` 余额等于 B0（`cloud_host.create` 全额退回一次，未重复退款；若实现返回余额不可直读，则断言退款交易/账户余额与 B0 一致）；`sessions` 无重复副作用（该 controller 未结束会话 0，`defaultSessionId` 仍为 null/未新建会话）；④ 并发请求结束后 `redisExists('agent-api:lock:cloud-host:host:<hostId>')===false`（等待短暂重试确认锁已安全释放），Redis 中无本用例残留锁键；⑤ 重复再发一次 terminal 返回 200 且余额仍为 B0、状态不变 |
| API-CCRL12 | 内部端点、GraphQL 与错误码契约回归（需 MONGODB_URI；admin 直调需 ADMIN_API_URL + INTERNAL_API_TOKEN） | ① `POST /internal/cloud-hosts/<validId>/ready` / `terminal` 无 token/错误 token → 401 `UNAUTHORIZED`；② 合法 token + 未知/已软删 hostId → 404 `NOT_FOUND`；③ 合法 token + 有效 host + terminal body `{status:'running'}`（非法状态）→ 400 `INVALID_BODY`；④ `seedController/seedLegacyWorkspace/seedCloudHost(status:'RUNNING')` 后 GraphQL `myCloudHosts { id name status activeSessionCount containerId defaultSessionId hasDefaultWorkingDirectory defaultWorkingDirectory storageRestoring ... }` 与 `cloudHost(id)` 查询返回无 errors、字段集合与既有契约一致（无新增/缺失字段、旧别名 `workspaceId`/`defaultWorkspace` 同口径）；⑤ `POST /internal/model-config/refresh` 无 token 401、非法 scope 400（若 API-CCRL10 已覆盖可复用但不省略）；⑥ admin-api `POST /internal/billing/api-keys/revoke-by-host` 无 token 401、非法 body（非 ObjectId）400 `INVALID_BODY`、合法未知 host ObjectId 200 `{success:true, revoked:0}` 或既有幂等响应（若 `ADMIN_API_URL`/`INTERNAL_API_TOKEN` 缺失则跳过该子断言并标注）；⑦ 断言云容器/云存储 GraphQL 既有 schema 字段（如 `cloudHosts`/`cloudStorages` 查询）无 `Cannot query field`/非空字段错误 | ① 401/404/400 状态码与响应 `{error}` 字段与既有契约逐字一致（`UNAUTHORIZED`/`NOT_FOUND`/`INVALID_BODY`）；② 有效 host 的 GraphQL 字段类型/值正确（`activeSessionCount` 数字、状态一致、无新字段/无缺失）；③ `POST /internal/model-config/refresh` 401/400/202 契约不变；④ admin-api revoke-by-host 401/400/200 语义与幂等不变；⑤ 无 500/内部错误泄露；⑥ 所有失败请求无 DB 写入/状态变更 |

> 覆盖映射：API-CCRL1~6 → 计划 §3.2.1 cloud-controller Outbox / 钩子 / 仓储 / 索引；API-CCRL7~9 → 计划 §3.2.2 `CloudHostReconciler` 与 `cloud-container` `mustFailure` 声明 / 裁决 C1、C3、C9；API-CCRL10 → 计划 §3.2.2 `distributed-lock` / `cloud-host-model-push` / 裁决 C2、C10；API-CCRL11 → 计划 §3.2.2 `distributed-keyed-mutex` / `cloud-host-service` 互斥 / 裁决 C5；API-CCRL12 → 计划 §3.1 契约零改动与既有错误口径。后端单测专属覆盖（查询次数、精确多副本计数、Redis 宕机/续租丢锁分支、原子脚本边界、拆分等价、配置解析、HTTP 错误映射）见计划 §5 测试矩阵。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **Outbox 入队/索引失败**：`cloudcallbackoutbox` 集合/索引缺失、固定索引名/键/`unique`/`expireAfterSeconds=2592000` 不符；重复 `eventId` 未按唯一约束拒绝或产生重复入队；`onDestroyed` 未同时入队 terminal/revoke 或 `eventId` 规则不符；payload 包含多余字段（reason 未定义却出现、storage 为空却出现、`archiveSkipped` 非 true 被携带）或包含凭据/请求头；目标客户端未配置却入队（单测覆盖；API 环境如出现空目标堆积视为异常）。
2. **Outbox 投递/屏障/死信失败**：已投递记录 `delivered!==true`/`deliveredAt` 缺失/`claimedAt`/`claimedBy` 未清空/`lastError` 残留；租约内被重复认领或过期租约不重新认领；可重试失败未按退避（`nextAttemptAt` 未增长/超上限）/`attempts` 未递增/未达上限被隔离；不可重试 4xx 未置 `failed=true` 或无限重试；`admin-api` 撤销被 `agent-api` 屏障/失败阻塞；同 `(target,hostId)` `terminal` 先于 `ready` 投递或同毫秒未按 `ready` 优先/`_id` 兜底；屏障命中后 `nextAttemptAt` 未对齐前序（早于 now 或未 ≥ 前序 `nextAttemptAt`）或 `attempts` 被错误累加；重启/租约过期记录未被续投；死信记录被自动删除；计费 `billingoutbox` 语义被改变。
3. **业务副作用/幂等失败**：`ready` 未使 host `RUNNING`/未建默认会话/重复建会话；`terminal` 未按快照写终态/失败原因/未结束会话/存储联动错误（应 `ARCHIVING` 被误置 `ATTACHED`/`IDLE` 或提前释放）；重复回调/重复投递产生重复会话/重复退款/重复归档占位；未就绪终态退款失败/重复退款；跨租户/工作区可见性被对账或回调扩大。
4. **对账失败**：`STARTING+online` 未收敛 `RUNNING` 或默认会话规则异常；`exited`/`failed` 未按 `mustFailure` 映射 `STOPPED`/`FAILED` 或 `failureReason` 丢失；`destroying` 被提前推进为终态或存储被提前释放/归档占位写入；其它中间态/缺失镜像/`STOPPING+online`/`containerId:null`/未超阈值主机被修改；storage 快照字段映射与 `buildTerminalStorageState` 口径不一致；对账过程直接旁路写 `cloudhosts` 字段/创建多余会话/修改 `cloudcontainers` 镜像；单台异常导致同批其他主机不收敛或对账任务异常终止；跨租户只收敛部分主机或回显/越权访问其他租户数据；对账任务未实际执行（无信号主机收敛证明）却误判 `destroying` 保持为通过。
5. **模型下发/分布式协同失败**：模型变更 mutation 报错或阻塞；`cloudcontainersecrets.modelProviders` 未在 `waitFor` 内更新为最新清单/仍为旧 JSON/包含被禁用模型；锁键 `agent-api:lock:model-refresh:tenant:<tenantId>` 或 pending 键在轮次结束后残留（排除仍持有中的短暂窗口）；预置其他副本锁时 mutation 未正常返回或未写入 pending 键/`TTL<=0`/`TTL>300s`（PX 毫秒口径错误）；`/internal/model-config/refresh` 401/400/202 契约偏离；Redis 键名不符合提案 §4.2。
6. **并发互斥失败**：并发 terminal 出现 500/竞态异常；重复退款/重复会话/重复状态迁移；最终状态与 `failureReason` 不一致；请求结束后 `agent-api:lock:cloud-host:host:<hostId>` 未释放或残留；后续重复回调仍产生副作用。
7. **契约/错误码失败**：内部端点 401/400/404/200 响应体或错误码偏离既有契约；GraphQL 字段缺失/新增契约外字段/字段类型或旧别名口径变化/非空字段报错；admin-api revoke-by-host 状态码或幂等响应变化；任何 500 泄露内部错误。
8. **测试自身失败**：未使用独立用户/唯一后缀导致跨用例污染；未清理 Mongo/Redis/cloud-controller 容器/provider/mock 导致后续用例误命中；依赖用例缺必需环境变量却未显式 `it.skipIf` 并标注；用固定短 sleep 代替 `waitFor`/未轮询收敛；对账用例未用信号主机证明轮次已执行即断言 `destroying` 保持；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言/跳过失败用例/改既有用例冒充通过；直写目标接口待验证写后状态替代 API 调用（whitelist 外直写）。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务。重跑前确认服务/Mongo/Redis 状态，必要时重启 Aspire。
- **隔离**：每个用例独立 `createFrontUser`、独立 host/container/storage/outbox 夹具与唯一 eventId/名称后缀；承接链路在单用例内完成；用例结束在 `finally` 清理 Mongo 文档、Redis 键、cloud-controller 容器（`DELETE /internal/containers/:id`）、mock server/provider；清理失败输出可读上下文。
- **事实源**：内部 REST / GraphQL 为被测接口；MongoDB（`cloudcallbackoutbox`/`cloudhosts`/`cloudcontainers`/`cloudstorages`/`sessions`/`cloudcontainersecrets`/索引）与 Redis（锁/pending 键/TTL）为持久化事实源；缺失 `MONGODB_URI` 时全部用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」；缺 `REDIS_URL`/`CLOUD_CONTROLLER_*`/`ADMIN_API_URL` 时对应用例或子断言显式 skip 并标注缺失变量，不静默假绿。
- **直写白名单**：仅限本 spec §3 所列夹具（`seedCloudHost`/`seedCloudContainer`/`seedCloudStorage`/`seedCloudCallbackOutbox`/`seedController`/`seedLegacyWorkspace`/`ensureHarnessWorkload`、模计费充值/扣费、Redis 锁/pending 预置与清理、`cloudstorageoperations` 若需要）；不直写目标接口待验证的写后状态来替代 API 调用（例如不直插 `cloudcontainers` 冒充对账收敛，而是由真实 `CloudHostReconciler` 消费镜像证据；不直插 host 终态冒充回调已执行，而由真实 dispatcher/内部回调驱动）。
- **确定性**：异步收敛统一用 `waitFor`（Outbox 投递/屏障释放/对账收敛超时 45s~180s，轮询 200~500ms；屏障释放后等待 `attempts`/对齐断言用 `waitFor` 而非固定 sleep）；对账用例使用信号主机证明轮次执行；超时失败输出用例 ID/目标字段/当前 DB 值/Redis TTL；所有直插夹具显式指定 `createdAt`/`updatedAt`/`nextAttemptAt` 确保可复现。
- **敏感信息**：不打印/断言完整 token/secret/请求体；mock provider credential 用固定假值且不落日志；清理不删除非本用例创建的文档/键（按 `_id` 列表或唯一 eventId/前缀为 test suffix 清理）；测试输出遵循 `contracts/observability.md` 脱敏口径。
- **执行顺序**：按 `API-CCRL1~12` 顺序执行便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例（可先 RED），修复实现后必须全量通过；通过标准 = 本 spec 全部非 skip 用例通过 + 既有 `tests/api` 全量回归通过 + 前端 L1/L2 回归与 E2E 精选回归通过（串行）。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `cloudcallbackoutbox` 集合/字段/4 索引、`syncIndexes` 运行结果（计划 §3.2.1、§6.1/§6.3、裁决 C6/C7） | API-CCRL5 |
| Outbox 入队幂等、租约认领、重启续投、可重试/不可重试分类与死信隔离（计划 §3.2.1、裁决 C7） | API-CCRL1、3、5 |
| 顺序屏障 `(target,hostId)`、同毫秒优先级/`_id`、对齐 `nextAttemptAt`、`admin-api` 独立（计划 §3.2.1、审核通过结论、裁决 C6） | API-CCRL4 |
| 钩子入队 terminal/revoke 快照、计费 Outbox 不变（计划 §3.2.1、裁决 C7） | API-CCRL6（计费边界回归由既有 `billing-events.test.ts` 交叉验证） |
| 中间态对账证据收敛、storage 快照、`destroying` 跳过、中间态/缺失/`containerId:null`/阈值边界（计划 §3.2.2 `cloud-host-reconciler.ts`、裁决 C1/C3/C9） | API-CCRL7、8 |
| 对账跨租户无工作区上下文与可见性不扩大（计划 §3.2.2、裁决 C9） | API-CCRL9 |
| 模型下发跨副本 single-flight 可观察面、锁/pending 清理、pending PX 毫秒、`/internal/model-config/refresh` 202（计划 §3.2.2 `distributed-lock.ts`/`cloud-host-model-push.ts`、裁决 C2/C10） | API-CCRL10 |
| 云容器分布式 keyed 互斥、并发回调幂等、退款一次、锁键释放（计划 §3.2.2 `distributed-keyed-mutex.ts`/`cloud-host-service.ts`、裁决 C5） | API-CCRL11 |
| 内部端点/GraphQL 契约零变更与错误码回归（计划 §3.1、§3.2.2 路由零改动、裁决 C12） | API-CCRL12 |
| 单测专属断言（精确多副本计数、Redis 宕机/续租失败/丢锁、Lua 原子脚本/获取释放竞态、退避抖动、Service 拆分等价、HTTP 双错误策略、配置 fail-fast、未配置不入队） | 不在本 spec；由计划 §5 后端 unit（T-CCRL-CB*/LOCK*/PUSH-SF*/RECON-LOCK*/HTTP*/SPLIT*）覆盖 |

