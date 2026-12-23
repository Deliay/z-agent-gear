---
description: 云容器巡检与归档回调稳定性优化（Issue #844）后端 API 集成测试 spec——范围、环境、数据准备、API-SCS1~9 用例清单与断言、失败判定与执行纪律；覆盖 cloudcontainers 新字段与 5 个复合/部分索引及迁移 005、周期巡检按需扫描与卡死 destroying 回收、归档候选过滤与无饥饿、容器级归档回调送达持久化/补发/已送达不重投、新归档重置送达标记、列表单次状态核对可观察行为、删除幂等与销毁触发归档、内部 REST 与 GraphQL 契约回归
type: Permanent
tags: [云容器, cloud-controller, 巡检, 归档回调, 索引, API 测试]
---

# 云容器巡检与归档回调稳定性优化 - API 集成测试 Spec（spec-cloud-controller-scan-and-callback-stability-api）

**功能名称**：云容器巡检与归档回调稳定性优化（Issue #844）
**关联 PRD**：[[../../product/draft/20261222-cloud-controller-scan-and-callback-stability.md]]
**关联实现计划**：[[20261222-feat-cloud-controller-scan-and-callback-stability.md]]
**关联技术提案**：[[../proposals/20261222-feat-cloud-controller-scan-and-callback-stability.md]]
**关联 Issue**：[Deliay/z-agent-gear#844](https://github.com/Deliay/z-agent-gear/issues/844)
**Spec 版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-controller-scan-and-callback-stability`
**主 PR**：[Deliay/z-agent-gear#869](https://github.com/Deliay/z-agent-gear/pull/869)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（核心不变量第 16 / 22 条）、`40-云资源与Harness/01-聚合与实体.md`（`CloudContainer.storageArchiveCallbackDeliveredAt`、5 个索引与归档回调送达不变量）、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`。

> 本 spec 是 [[20261222-feat-cloud-controller-scan-and-callback-stability.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` 落地 `API-SCS1~9`，夹具与 helper 收敛在 `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability-support.ts`。
> 契约口径以提案 §3（API 契约，零变更）/ §4（数据模型）/ §6（非功能）与 PRD §3.2 验收标准为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/agent-api/cloud-container-lifecycle-reliability-support.ts`（`getDb`/`closeMongo`/`waitFor`/`oid`/`readIndexes`/`seedCloudStorage`/`postCloudController`/`deleteCloudControllerContainer`/`createFrontUser`）、`tests/api/src/agent-api/cloud-host-list-query-performance-support.ts`（`HAS_MONGO`/`gql`/`gqlRaw`/`gqlError`/`API_URL`/`CLOUD_CONTROLLER_URL`/`CLOUD_CONTROLLER_INTERNAL_TOKEN`/`INTERNAL_API_TOKEN`）、`tests/api/src/cloud-controller/cloud-storage-archive-optimization.test.ts`（内部 REST 调用与 Mongo 直读样板）。只新增本需求夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| `cloudcontainers` 新字段默认值、5 个固定命名复合/部分索引与迁移 `005` 账本 | MongoDB `cloudcontainers`（`storageArchiveCallbackDeliveredAt` 默认 `null`、`listIndexes`、`cloud_controller_migrations`）；cloud-controller 启动迁移 | API-SCS1 |
| 周期巡检按需扫描与卡死 `destroying`/超时终态回收、历史终态不参与 | cloud-controller 15s 周期巡检（`StatusSyncService`）；MongoDB `cloudcontainers` 状态/字段变化 | API-SCS2 |
| 归档待启动候选过滤（`connectedAt`/`storagePvcName`/`storageArchiveSkipped`）、未连接/跳过行不占批次、归档失败回调送达 | cloud-controller 15s 周期巡检 + 归档执行（`StorageInspector`/`ContainerArchiveManager`）；agent-api `/internal/cloud-storages/:id/archives`；MongoDB `cloudcontainers` | API-SCS3 |
| 未送达归档**成功**终态回调补发、送达标记持久化、已送达历史不重复核对/通知 | cloud-controller 15s 周期巡检；agent-api 归档回调；MongoDB `cloudcontainers`/`cloudstorages` | API-SCS4 |
| 新归档尝试重置 `storageArchiveCallbackDeliveredAt` 并重新通知新归档结果 | 内部 REST `POST /internal/containers/:id/archive`；cloud-controller 归档执行与回调；MongoDB `cloudcontainers` | API-SCS5 |
| `ContainerService.list()` 合并状态核对的可观察回写、`creating` 宽限与响应契约（无新字段暴露） | 内部 REST `GET /internal/containers?hostId=...`；MongoDB `cloudcontainers` | API-SCS6 |
| 删除容器幂等与销毁后云存储自动归档触发（归档状态推进/送达标记写入） | 内部 REST `POST /internal/containers`、`DELETE /internal/containers/:id`；MongoDB `cloudcontainers` | API-SCS7 |
| 内部 REST 鉴权/错误码/响应字段零变更与 GraphQL 云容器/云存储查询零回归 | cloud-controller `/internal/*`；agent-api `/graphql` | API-SCS8 |
| 未送达归档**失败**终态回调补发、已送达失败历史不重复通知 | cloud-controller 15s 周期巡检；agent-api 归档回调；MongoDB `cloudcontainers`/`cloudstorages` | API-SCS9 |

### 1.2 不在本 spec 范围

- **精确查询次数、查询计划与索引命中 `explain`**：`findByStatuses`/`findExistingJobReferences`/`findActiveByStorageId`/`findInflightArchiveByStorageId`/`findInflightArchives`/`findArchiveStartCandidates`/`findUndeliveredArchiveCallbacks` 的调用次数、空集合/单侧空/非法 ObjectId 短路、排序与 limit、`markArchiveCallbackDelivered` CAS 精确条件与旧 `archiveId` 迟到回调拒绝、Mongo 与 InMemory 同语义、独立批次上限（50）的精确配额与防饥饿由后端单测 `container-repository.test.ts` / `storage-service.test.ts` 锁定（`T-CSS-REPO*`/`T-CSS-AR*`/`T-CSS-INSP*`）；本 spec 只验证跨服务真实可观察结果。
- **周期巡检单飞防重入的精确并发行为**（重叠轮次跳过、异常释放、无新 span）、`checked`/`changed` 精确计数、`sweepTerminalJobs` 不查询空 `listJobs`、`WorkloadDispatcher` 看门狗仅查 `initializing`：由 `status-sync.test.ts` / `workload-dispatcher.test.ts`（`T-CSS-SS*`/`T-CSS-WD*`）锁定；API 侧只观察巡检实际推进结果（API-SCS2/3/4/5/9）。
- **`ContainerService.list()` 单次 `listJobs()` / 零 `getJob()` 的调用计数**：由 `container-service.test.ts`（`T-CSS-LIST*`）锁定；API 侧验证列表回写口径、`creating` 不误判与响应字段回归（API-SCS6/8）。
- **`RealK8sClient.deleteJob()` 404 归一为非 404 错误重试/传播策略回退**：由 `k8s-client.test.ts` / `k8s-job-manager.test.ts` / `container-service.test.ts`（`T-CSS-K8S*`/`T-CSS-DEL*`）锁定；Aspire 以 `K8S_ENABLED=false`（InMemory K8s）运行，无法从外部构造真实 K8s 404，API 侧验证删除幂等、错误码与销毁后自动归档触发（API-SCS7/8）。
- **真实 K8s 集群 / 真实 worker 握手 / 真实 agent / 真实归档 Job 完成**：不在自动化范围；归档相关 API 用例通过种子终态/进行中记录与失败快速路径（缺失 `storageWorkspaceId`）驱动，不等待 `ARCHIVE_TIMEOUT_MS`（默认 30 分钟）。
- **重启进程**：本 spec 不重启 Aspire 服务；"重启后不重复通知"由持久化事实验证（已送达行的 `storageArchiveCallbackDeliveredAt` 持久存在，且后续巡检不再对其发起回调——用云存储文档保持未推进作为可观察证据）与单测"同一 repo 新建 `StorageService` 实例"共同锁定。
- **前端 UI / L2 browser / L4 E2E 新增用例**：本次零 UI 改动、零契约变更，不新增 UI/E2E 用例，仅既有回归。
- **数据迁移/回填**：无新数据迁移；只验证索引与迁移账本建立，不验证历史 001~004 迁移与任何字段回填。
- **其它服务改动**：`agent-api`/`admin-api`/`controller-api`/`agent-controller` 本次零代码改动，不新增针对其新增接口的用例。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 端口以 aspire describe agent-api / cloud-controller 为准
API_URL=http://localhost:<agent-api-port>/graphql \
CLOUD_CONTROLLER_URL=http://localhost:<cloud-controller-port> \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<internal-api-token> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
pnpm --dir tests/api test -- run src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- **默认服务配置**：cloud-controller `K8S_ENABLED=false`（InMemory K8s）、15s 周期巡检（`SCAN_INTERVAL_MS` 内部固定 15000）、`CONNECT_TIMEOUT_MS=300000`、`ARCHIVE_TIMEOUT_MS=1800000`；agent-api 既有归档回调路由可用。所有异步收敛统一 `waitFor`（轮询 300~500ms，单用例超时 60s~120s），**不用固定短 sleep 作为通过条件**。
- **巡检轮次证明（信号主机/信号容器）**：负向断言（"已送达行在后续巡检中未被再次回调"）不能靠固定 sleep。做法：先等待正向可观察结果（如未送达容器 A 的 `storageArchiveCallbackDeliveredAt` 写入、云存储转入 `ARCHIVED/ARCHIVING`），记录目标行 B 的 `deliveredAt`/云存储文档；随后直插一条"信号容器"（`status:'destroying'` 的 `cloudcontainers` 行，或 `status:'connecting'` 且 `updatedAt` 很久以前的行），用 `waitFor` 等待其被巡检迁移为 `exited`/`failed`；信号收敛即证明至少又完成了一轮巡检（该轮已检索/评估所有待处理范围），再断言 B 的云存储文档与 `deliveredAt` 保持不变。信号容器在清理时一并删除。
- **测试隔离**：每个用例使用唯一后缀（时间戳 + 随机串）构造 container `name`/`hostId`/`storageId`/`archiveId`/`storagePvcName`；夹具文档直插后必须在 `finally` 按本用例 `_id` 或唯一名称前缀清理；禁止跨用例共享可变状态；`cloudstorage` 夹具使用独立 `createFrontUser` / `personalGlobalWorkspaceId`（租户/工作区互不复用）。禁止清理非本用例创建的文档。
- **清理顺序**：先等待本用例产生的异步归档任务快速收口（失败快速路径在秒级完成）；再删除本用例 `cloudcontainers`/`cloudstorages` 文档；对经 `POST /internal/containers` 创建的容器先 `DELETE /internal/containers/:id`（或在 `finally` 直接删本用例文档并保留唯一名称，避免影响其它用例）；清理失败输出可读上下文但不掩盖断言失败。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `MONGODB_URI` | 所有用例必需 | 直读/直写 `cloudcontainers`/`cloudstorages`/`cloud_controller_migrations` 与 `indexes()` 断言；缺失时全部用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` | API-SCS5/6/7/8 需要（内部 REST 调用）；API-SCS1/2/3/4/9 仅依赖运行中的 cloud-controller 周期巡检（不直调 HTTP） | cloud-controller 基础地址（不带尾斜杠）与内部 REST Bearer token；缺失时对应用例显式 skip 并标注「(需 CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)」 |
| `API_URL` / `INTERNAL_API_TOKEN` | API-SCS4/8/9 需要（`createFrontUser` 夹具与 GraphQL 契约回归）；API-SCS3/5 的回调由 cloud-controller 自身 `AGENT_API_URL` 发起，不直接依赖测试进程变量 | agent-api GraphQL 地址与前台开户/内部鉴权 token；缺失时对应用例显式 skip 并标注 |
| `CLOUD_STORAGE_ENABLED` | 可选（默认 `true`） | 为 `'false'` 时 API-SCS4/9 的云存储状态推进断言显式 skip 并标注；不影响容器 `deliveredAt` 断言可执行部分 |
| `ADMIN_API_URL` / `REDIS_URL` / `CREDENTIAL_ENCRYPTION_KEY` / `CLOUD_HOST_MODEL_BASE_URL` / `HARNESS_ENABLED` / `GITHUB_*` | 不需要 | 本需求不涉及管理后台、Redis、模型下发、GitHub 或创建真实 K8s 云容器 |
| 新增测试专用环境变量 | **无** | 被测服务不新增环境变量；本 spec 不新增开关 |

### 2.3 helpers（置于 `cloud-controller-scan-and-callback-stability-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `HAS_MONGO` / `getDb` / `closeMongo` / `oid` / `waitFor`（复用） | Mongo 连接、ObjectId 构造、轮询收敛（超时输出用例 ID 与当前文档值） | 全部 |
| `readIndexes(db, 'cloudcontainers')`（复用） | 列出集合索引 `{name,key,unique,partialFilterExpression}` | API-SCS1 |
| `createFrontUser()` / `personalGlobalWorkspaceId(db, userId)`（复用） | 独立前台用户与个人全局工作区 | API-SCS4/8/9 夹具 |
| `seedCloudStorage(db, {userId,tenantId,...})`（复用并支持 `name` 唯一后缀、`status:'ATTACHED'`、`currentArchive:null`、`billingRate:'FULL'`） | 直插 `cloudstorages`，返回 storageId；清理按本用例 storageId 删除 | API-SCS4/9 |
| `seedInspectionContainer(db, overrides)`（新增） | 直插 `cloudcontainers` 完整字段：`_id`（可选）、`name`（唯一后缀）、`namespace:'zag-cloud'`、`purpose`、`image`、`status`、`hostId`、`exitReason`、`connectedAt`、`storageId`、`storagePvcName`、`storageWorkspaceId`、`storageSizeGi`、`storageArchiveStatus`、`storageArchiveId`、`storageArchiveFileName`、`storageArchiveUsageBytes`、`storageArchiveStartedAt`、`storageArchiveFinishedAt`、`storageArchiveFailure`、`storageArchiveSkipped`、`storageArchiveCallbackDeliveredAt`（缺省 `null`）、`createdAt`/`updatedAt`（显式可控）；返回 containerId | API-SCS2~7/9 |
| `readContainer(db, id)` / `readStorage(db, id)`（新增） | 直读单个文档（`_id` 转 ObjectId；不存在返回 null） | API-SCS1~7/9 |
| `postCloudController(path, init?)`（复用） / `deleteCloudControllerContainer(id)`（复用） | 带 `CLOUD_CONTROLLER_INTERNAL_TOKEN` 调 `GET/POST/DELETE /internal/*` | API-SCS5/6/7/8 |
| `postAgentInternal`（复用） / `gql` / `gqlRaw` / `gqlError`（复用） | GraphQL 查询与内部鉴权请求；断言 `errors` 为空/错误码 | API-SCS8 |
| `cleanupInspectionFixtures(db, {containerIds, storageIds})`（新增） | 按本用例 id 删除 `cloudcontainers`/`cloudstorages` 文档；按需保留错误上下文输出 | 全部 |
| `uniqueSuffix()`（复用/新增） | 生成本用例唯一后缀 | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message`/`extensions.code`；MongoDB 为持久化事实源；所有直写仅限本 spec §3 明确列出的夹具并在用例注释注明模拟语义；`waitFor` 超时即失败并输出用例 ID/目标字段/当前文档值；不打印完整 token/secret/请求体。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/个人全局工作区 | `createFrontUser()` 每个用例独立；`personalGlobalWorkspaceId(db, userId)` 取个人全局工作区 | API-SCS4/8/9（存储夹具与 GraphQL 回归） |
| F2 | CloudContainer 夹具 | `seedInspectionContainer(db, overrides)` 直插 `cloudcontainers`：`status` 支持 `creating/connecting/initializing/online/exited/destroying/failed`；归档字段 `storageId`（24 位 hex 字符串）、`storagePvcName:'zag-storage-<storageId>'`、`storageWorkspaceId`（有效 oid 或 `null`）、`connectedAt`（Date 或 `null`）、`storageArchiveStatus`（`null/pending/running/succeeded/failed`）、`storageArchiveId`、`storageArchiveFileName`（`<suffix>.tar.gz2`）、`storageArchiveUsageBytes`、`storageArchiveStartedAt`/`FinishedAt`、`storageArchiveFailure`、`storageArchiveSkipped`、`storageArchiveCallbackDeliveredAt`；`updatedAt` 显式控制（超时/顺序/陈旧判断） | API-SCS2~7/9 |
| F3 | CloudStorage 夹具 | `seedCloudStorage(db, {userId, tenantId, status:'ATTACHED', currentArchive:null, billingRate:'FULL', ...})`；名称唯一后缀；`tenantId`/`resourceWorkspaceId`/`createdBy`/`pvcName`/`billingStartedAt` 等由 helper 补全 | API-SCS4/9（`CLOUD_STORAGE_ENABLED !== 'false'`） |
| F4 | 内部 REST 创建容器夹具 | `POST /internal/containers {purpose:'idle'}`（返回 201 `{id,...}`）→ `DELETE /internal/containers/:id` 清理；或直插后 `UPDATE cloudcontainers` 设置 `purpose:'harness'`/`status:'online'`/`connectedAt`/存储字段（等价 harness 落库） | API-SCS7/8 |
| F5 | 巡检信号容器夹具 | `seedInspectionContainer(db, {status:'destroying', updatedAt:now})` 或 `{status:'connecting', updatedAt: new Date(now - 10*60_000)}`；等待其被巡检推进为 `exited`/`failed` 以证明后续轮次已执行，清理时同 F2 删除 | API-SCS4/9（负向不重投证明） |
| F6 | 归档候选干扰行夹具 | `seedInspectionContainer` 批量插入：① 55 条 `status:'failed'`、`storageId` 非空、`storagePvcName` 非空、`connectedAt:null`、`storageArchiveStatus:null`、`updatedAt = now - 20min`（未连接失败行，不被 `cloud_container_archive_start` 部分索引收录）；② 1 条 `status:'exited'`、`connectedAt` 非空、`storagePvcName` 非空、`storageArchiveSkipped:true`、`storageArchiveStatus:null`、`updatedAt = now - 20min`（显式跳过行） | API-SCS3 |

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**`cloudcontainers` 5 个固定命名索引存在且键/`partialFilterExpression` 与提案 §4.1 逐字一致，既有 `name` 唯一索引与单列索引保留，迁移账本记录 `005` 已执行，新字段默认 `null` 且不进入任何对外响应**；**周期巡检仅处理对应状态/字段范围：`destroying` 卡死行必须迁移 `exited`，陈旧 `connecting` 超时行迁移 `failed`，历史无 Job 引用的 `exited`/`failed` 行不被改写、不触发额外查询/副作用；`creating` 宽限期不误判**；**归档待启动候选仅限 `exited`/`failed` + `storageId`/`storagePvcName`/`connectedAt` 非空 + `storageArchiveStatus:null` + `storageArchiveSkipped≠true`，未连接/跳过行不占批次、不饥饿；失败/成功终态回调送达后 `storageArchiveCallbackDeliveredAt` 持久化写入，已送达历史不再重投或改变云存储状态**；**任何新归档尝试进入 `pending` 时重置 `storageArchiveCallbackDeliveredAt=null`，新归档结果仍会通知并写入新的送达时间（旧送达时间不被复用）**；**`ContainerService.list()` 保留状态回写与 `creating` 宽限，终态记录不改写，内部 REST/GraphQL 字段形态零变化**；**`DELETE /internal/containers/:id` 幂等（重复删除 200 无 5xx/错误），销毁挂载存储且已连接容器自动触发归档，归档推进/送达标记落地**。

### 4.1 数据模型与巡检（API-SCS1~3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SCS1 | `cloudcontainers` 新字段默认值、5 个索引与迁移 005 账本（需 MONGODB_URI） | ① `indexes = await readIndexes(db, 'cloudcontainers')`；② 查 `cloud_controller_migrations` 中 `{name:'005-cloudcontainers-inspection-indexes'}`；③ `POST /internal/containers {purpose:'idle'}` 创建容器，读 `readContainer(db, id)`；清理 `DELETE` + 删文档 | ① 存在 `cloud_container_host_created`（key `{hostId:1,createdAt:-1}`）、`cloud_container_status_updated`（key `{status:1,updatedAt:1}`）、`cloud_container_archive_inflight`（key `{storageArchiveStatus:1,updatedAt:1}`；`partialFilterExpression` 为 `{storageId:{$type:'string'},storageArchiveStatus:{$in:['pending','running']}}`）、`cloud_container_archive_start`（key `{status:1,storageArchiveStatus:1,connectedAt:1}`；partial 为 `{storageId:{$type:'string'},connectedAt:{$type:'date'},storagePvcName:{$type:'string'}}`）、`cloud_container_archive_callback`（key `{status:1,storageArchiveStatus:1,storageArchiveCallbackDeliveredAt:1}`；partial 为 `{storageId:{$type:'string'},storageArchiveStatus:{$in:['succeeded','failed']}}`）；② 迁移账本存在 `005-cloudcontainers-inspection-indexes` 且 `executedAt` 为近期 Date；③ `name` 唯一索引（`unique===true`）与 `status`/`tenantId`/`workspaceId`/`hostId`/`storageId` 单列索引仍在（按 key 签名断言，不要求默认名逐字）；④ 新建容器文档存在 `storageArchiveCallbackDeliveredAt===null`（缺省落库为 null）；⑤ 索引数量无缺失（允许 Mongo `_id_` 等内建索引），无重复同名/错误 partial 定义 |
| API-SCS2 | 周期巡检按需范围：卡死 `destroying` 回收、陈旧 `connecting` 超时、历史终态不参与、`creating` 宽限（需 MONGODB_URI） | 用唯一 `hostId` 直插 5 条 `cloudcontainers`：① `C_destroy` `status:'destroying'`、`updatedAt:now`，无关联 Job（InMemory K8s 中不存在）；② `C_conn` `status:'connecting'`、`updatedAt: now - 10*60_000`（超过 `CONNECT_TIMEOUT_MS=300000`）；③ `C_failed_hist` `status:'failed'`、`exitReason:'hist-fail'`、`updatedAt: now - 10*60_000`、无存储字段；④ `C_exited_hist` `status:'exited'`、`exitReason:'hist-exit'`、`updatedAt: now - 10*60_000`；⑤ `C_creating_fresh` `status:'creating'`、`updatedAt:now`。等待 `waitFor` 条件：`C_destroy.status==='exited'` 且 `C_conn.status==='failed'`（单用例超时 60s，轮询 500ms）；随后读取全部 5 条 | ① `C_destroy`：`status==='exited'`、`exitedAt` 非空、`exitReason==='强制销毁（Job 已不存在）'`、`tokenHash===null`；② `C_conn`：`status==='failed'`、`exitReason==='回连超时'`；③ `C_failed_hist` / `C_exited_hist`：`status`、`exitReason`、`updatedAt` 与插入时逐字一致（无状态/字段改写，无额外副作用）；④ `C_creating_fresh`：`status==='creating'` 且无 `exitReason`；⑤ 无新增文档、无异常状态（不产生孤儿 failed 文档）；清理 5 条文档 |
| API-SCS3 | 待启动归档候选过滤与无饥饿：55 条未连接失败行 + 1 条跳过行不阻塞合法候选，失败回调送达标记写入（需 MONGODB_URI） | 插入 F6 干扰行（55 条未连接失败 + 1 条跳过，`updatedAt = now - 20min`，名称带唯一后缀）；插入 1 条合法候选 `C_ok`：`status:'exited'`、`storageId:oid()`、`storagePvcName:'zag-storage-<storageId>'`、`connectedAt:new Date(now-60_000)`、`storageWorkspaceId:null`（触发快速失败路径「归档参数缺失」，不创建长挂 Job）、`storageArchiveStatus:null`、`storageArchiveSkipped:null`、`storageArchiveCallbackDeliveredAt:null`、`updatedAt:now`；等待 `waitFor` `C_ok.storageArchiveStatus==='failed' && C_ok.storageArchiveCallbackDeliveredAt instanceof Date`（超时 60s，轮询 500ms）；读取 `C_ok` 与全部干扰行/跳过行 | ① `C_ok`：`storageArchiveStatus==='failed'`、`storageArchiveFailure==='归档参数缺失'`、`storageArchiveId` 非空、`storageArchiveCallbackDeliveredAt` 为近期 Date、`storageArchiveFinishedAt` 非空；② 55 条未连接干扰行：`storageArchiveStatus===null`、`storageArchiveCallbackDeliveredAt===null`、`storageArchiveStatus` 无任何推进、`storageArchiveId===null`；③ 跳过行：`storageArchiveStatus===null`、`storageArchiveCallbackDeliveredAt===null`、`storageArchiveSkipped===true` 保持；④ 合法候选在 1~2 个 15s 巡检周期内被处理（证明未被 >50 条干扰行挤占批次）；清理 57 条 `cloudcontainers` 文档 |

### 4.2 归档回调送达持久化与不重复通知（API-SCS4、5、9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SCS4 | 未送达**成功**终态回调补发、送达标记持久化与已送达历史不重投（需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN；云存储状态断言需 `CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A（`createFrontUser`）+ 工作区 W；用 `seedCloudStorage` 创建 `SA`（`status:'ATTACHED'`、`currentArchive:null`、`billingRate:'FULL'`、`attachedCloudHostId` 唯一 hostId）与 `SB`（同形态）；插入 `C_A`：`status:'exited'`、`storageId:SA`、`storagePvcName:'zag-storage-'+SA`、`storageWorkspaceId:W`、`connectedAt:new Date(now-3600_000)`、`storageArchiveStatus:'succeeded'`、`storageArchiveId:'arch-ok-<suffix>'`、`storageArchiveFileName:'<suffix>.tar.gz2'`、`storageArchiveUsageBytes:123`、`storageArchiveStartedAt:new Date(now-600_000)`、`storageArchiveFinishedAt:new Date(now-300_000)`、`storageArchiveFailure:null`、`storageArchiveCallbackDeliveredAt:null`、`updatedAt:now`；插入 `C_B`：同形态但 `storageId:SB`、`storageArchiveId:'arch-old-<suffix>'`、`storageArchiveCallbackDeliveredAt:new Date(now-10*600_000)`、`updatedAt:new Date(now-5*600_000)`；`waitFor` `readContainer(db,C_A).storageArchiveCallbackDeliveredAt instanceof Date` 且 `readStorage(db,SA).status==='ARCHIVED'`、`billingRate==='HALF'`、`currentArchive.status==='SUCCEEDED'`、`currentArchive.archiveId==='arch-ok-<suffix>'`（超时 90s，轮询 500ms）；记录 `tA = C_A.storageArchiveCallbackDeliveredAt` 与 `SB` 文档快照；再插入信号容器 `C_sig`（`status:'destroying'`、`updatedAt:now`）并 `waitFor` 其 `status==='exited'`（证明至少完成新一轮巡检）；最后重读 `C_A`/`C_B`/`SA`/`SB` | ① `C_A`：`storageArchiveCallbackDeliveredAt instanceof Date` 且为近期（晚于本用例开始时间）、`storageArchiveStatus==='succeeded'`、`storageArchiveId` 未变；② `SA`：`status==='ARCHIVED'`、`billingRate==='HALF'`、`currentArchive.status==='SUCCEEDED'`、`currentArchive.archiveId==='arch-ok-<suffix>'`、`currentArchive.usageBytes===123`、`currentArchive.containerId===C_A`（回调补发真实送达 agent-api 并推进存储状态）；③ `C_sig` 已 `exited` 证明一轮新巡检已执行；④ 该新巡检后 `C_A.storageArchiveCallbackDeliveredAt` 与 `tA` 完全相等（未被覆盖/重写）、`SA` 文档关键字段不再变化；⑤ `C_B`：`storageArchiveCallbackDeliveredAt` 保持插入值（`getTime()` 相等）、`storageArchiveStatus==='succeeded'`；`SB`：`status==='ATTACHED'`、`billingRate==='FULL'`、`currentArchive===null`（若再发回调应转为 `ARCHIVED`，保持不变证明已送达行未被再次核对/通知）；⑥ 无 5xx/异常新增文档；清理 `C_A/C_B/C_sig` 与 `SA/SB` |
| API-SCS5 | 新归档尝试重置送达标记并送达新归档结果（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | 直插 `C_C`：`status:'exited'`、`storageId:oid()`、`storagePvcName:'zag-storage-<storageId>'`、`connectedAt` 非空、`storageWorkspaceId:null`（新归档尝试快速失败，便于秒级收敛）、`storageArchiveStatus:'succeeded'`、`storageArchiveId:'arch-old-<suffix>'`、`storageArchiveFileName:'old-<suffix>.tar.gz2'`、`storageArchiveStartedAt/FinishedAt` 非空、`storageArchiveFailure:null`、`storageArchiveCallbackDeliveredAt: oldAt`（`now - 24h`）、`updatedAt:now`；记录 `startedAt = Date.now()`；调用 `POST /internal/containers/<C_C>/archive`，body `{archiveId:'arch-new-<suffix>', fileName:'new-<suffix>.tar.gz2'}`；读取立即响应的状态码/JSON；`waitFor` `C_C.storageArchiveStatus==='failed' && C_C.storageArchiveId==='arch-new-<suffix>' && C_C.storageArchiveCallbackDeliveredAt instanceof Date` 且其时间戳 `> startedAt`（超时 60s，轮询 500ms）；清理 `C_C` | ① `POST .../archive` 返回 200 `{accepted:true, archiveId:'arch-new-<suffix>'}`；② 新归档尝试先进入 `pending/running`（若在轮询首帧仍可见）且 `storageArchiveCallbackDeliveredAt===null`（旧标记被重置）——若快速失败已完成则以③的新时间戳为准；③ 最终 `C_C.storageArchiveStatus==='failed'`、`storageArchiveFailure==='归档参数缺失'`、`storageArchiveId==='arch-new-<suffix>'`、`storageArchiveFileName==='new-<suffix>.tar.gz2'`；④ `C_C.storageArchiveCallbackDeliveredAt` 为近期 Date 且严格晚于 `startedAt`（**不等于/不早于旧 `oldAt`**），证明旧送达标记未拦截新尝试、新归档终态已通知并 CAS 写入新送达时间；⑤ 无 5xx/异常新增文档 |
| API-SCS9 | 未送达**失败**终态回调补发、已送达失败历史不重投（需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN；云存储断言需 `CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A + 工作区 W；`seedCloudStorage` 创建 `SC`（`status:'ATTACHED'`、`currentArchive:null`）与 `SD`（同形态）；插入 `C_F1`（未送达失败）：`status:'exited'`、`storageId:SC`、`storagePvcName`、`storageWorkspaceId:W`、`connectedAt`、`storageArchiveStatus:'failed'`、`storageArchiveId:'arch-fail-<suffix>'`、`storageArchiveFileName`、`storageArchiveFailure:'inflate failed'`、`storageArchiveStartedAt/FinishedAt`、`storageArchiveCallbackDeliveredAt:null`、`updatedAt:now`；插入 `C_F2`（已送达失败）：同形态 `storageId:SD`、`storageArchiveId:'arch-fail-old-<suffix>'`、`storageArchiveFailure:'older failure'`、`storageArchiveCallbackDeliveredAt: past`、`updatedAt: now - 5*600_000`；`waitFor` `C_F1.storageArchiveCallbackDeliveredAt instanceof Date` 且 `readStorage(db,SC).status==='ARCHIVING'`、`currentArchive.status==='FAILED'`、`currentArchive.archiveId==='arch-fail-<suffix>'`、`currentArchive.failureReason==='inflate failed'`（超时 90s，轮询 500ms）；插入信号容器 `C_sig_fail`（`status:'destroying'`）并 `waitFor` 其 `exited` 证明新一轮巡检执行；重读全部 | ① `C_F1`：`storageArchiveCallbackDeliveredAt` 为近期 Date、`storageArchiveId` 未变；② `SC`：`status==='ARCHIVING'`、`currentArchive.status==='FAILED'`、`currentArchive.archiveId==='arch-fail-<suffix>'`、`currentArchive.failureReason==='inflate failed'`；③ `C_F2`：`storageArchiveCallbackDeliveredAt` 保持 `past` 值不变；`SD`：`status==='ATTACHED'`、`currentArchive===null`（若重投失败回调应收敛为 `ARCHIVING/FAILED`，保持不变证明已送达失败历史未重复通知）；④ `SC` 关键字段在信号轮次后不再变化；⑤ 清理 `C_F1/C_F2/C_sig_fail` 与 `SC/SD` |

### 4.3 列表、删除幂等与契约回归（API-SCS6~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SCS6 | `ContainerService.list()` 状态核对可观察回写、`creating` 宽限与字段契约（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | 用唯一 `hostId` 直插 4 条 `cloudcontainers`（均为 `purpose:'harness'`、无对应 InMemory Job）：① `C_creating` `status:'creating'`、`updatedAt:now`；② `C_connecting` `status:'connecting'`、`updatedAt:now`；③ `C_online` `status:'online'`、`updatedAt:now`；④ `C_exited` `status:'exited'`、`exitReason:'done'`、`updatedAt:now`；调用 `GET /internal/containers?hostId=<hostId>`；读取响应 JSON 与 Mongo 文档 | ① HTTP 200，返回数组按本用例 `id` 过滤后恰有 4 条；② `C_creating`：`status==='creating'`、无 `exitReason`（在 Job 尚未创建完成宽限内不误判失败）；③ `C_connecting`：`status==='failed'`、`exitReason==='Job 已回收'`；④ `C_online`：`status==='failed'`、`exitReason==='Job 已回收'`；⑤ `C_exited`：`status==='exited'`、`exitReason==='done'` 保持不变（终态不触发核对/不改写）；⑥ 响应条目字段集合与既有内部 REST 契约一致：包含既有字段（`id`/`name`/`namespace`/`status`/`purpose`/`image`/`storageId`/`storageArchiveStatus`/`storageArchiveId` 等），**不包含** `storageArchiveCallbackDeliveredAt` 或任何新增字段；⑦ Mongo 中 ②③ 的状态回写已持久化；清理 4 条文档 |
| API-SCS7 | 删除幂等与销毁挂载存储后自动归档触发（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | ① `POST /internal/containers {purpose:'idle'}` → 201 取 `id1`；调用 `DELETE /internal/containers/<id1>` → 记录响应；再次 `DELETE /internal/containers/<id1>` → 记录响应；② `POST /internal/containers {purpose:'idle'}` → 201 取 `id2`；直接 `updateOne` `cloudcontainers`：`purpose:'harness'`、`hostId` 唯一、`status:'online'`、`connectedAt:new Date()`、`storageId:oid()`、`storagePvcName:'zag-storage-<storageId>'`、`storageWorkspaceId:null`（快速失败路径）、`storageArchiveStatus:null`、`storageArchiveCallbackDeliveredAt:null`；调用 `DELETE /internal/containers/<id2>`（不带 `storageArchive:false`）→ 记录响应；`waitFor` `readContainer(db,id2).storageArchiveCallbackDeliveredAt instanceof Date`（超时 60s，轮询 500ms）；清理 `id1`/`id2` 文档 | ① 第一次 `DELETE id1`：200 `{success:true, id:<id1>, deletedJob:true}`（或既有语义 `deletedJob` 布尔），容器 `status` 最终 `exited`；② 第二次 `DELETE id1`：仍 200、无 5xx、`status:'exited'`、`deletedJob===false`（终态幂等，不重复删除/报错）；③ `DELETE id2`：200，`status:'exited'`（Job 正常删除），且 `storageArchiveSkipped` 不为 true、`storageArchiveStatus` 不为 null（自动归档被触发）；④ `waitFor` 后 `id2.storageArchiveStatus==='failed'`、`storageArchiveFailure==='归档参数缺失'`、`storageArchiveCallbackDeliveredAt` 为近期 Date（销毁成功后未跳过 `prepareStorageArchive`，归档尝试执行并写入送达标记）；⑤ 无 `DELETE` 500 或未捕获错误；清理 `id1`/`id2` |
| API-SCS8 | 内部 REST 鉴权/错误码/响应字段零变更 + GraphQL 契约回归（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN；GraphQL 子断言需 API_URL + INTERNAL_API_TOKEN） | ① `GET /internal/containers` 无 token / 错误 token → 记录状态码；② `POST /internal/containers` 合法 token + `{purpose:'workflow'}` → 记录状态码/响应；③ `DELETE /internal/containers/nope` → 记录状态码；④ `POST /internal/containers/<validOid>/archive` body `{archiveId:'bad id', fileName:'x'}` 与 `{archiveId:'ok', fileName:'../evil'}` → 记录状态码/响应；⑤ `DELETE /internal/containers/<validOid>` body `{storageArchive:'no'}` → 记录状态码/响应；⑥ `GET /internal/containers/<validOid>/archive`（不存在容器）→ 记录状态码/响应；⑦ 创建独立用户并 GraphQL 查询既有云容器/云存储字段（如 `myCloudHosts { id name status }`、`cloudStorages { id name status }` 或既有等价查询）→ 断言无 `errors`；⑧ 读取 `GET /internal/containers` 首条记录的 key 集合 | ① 无/错误 token → 401 `{error:'UNAUTHORIZED'}`（或既有鉴权响应形态逐字一致）；② `purpose:'workflow'` → 400 且 `message==='该任务类型暂未开放'`（既有文案）；③ `DELETE /internal/containers/nope` → 404 `{error:'NOT_FOUND'}`；④ 非法 archiveId/fileName → 400 `{error:'INVALID_BODY'}`；⑤ 非布尔 `storageArchive` → 400 `{error:'INVALID_BODY'}`；⑥ 不存在容器 archive 查询 → 404 `{error:'NOT_FOUND'}`；⑦ GraphQL 无 errors、无 `Cannot query field`/非空字段错误（契约零变更）；⑧ `GET /internal/containers` 响应条目不含 `storageArchiveCallbackDeliveredAt`，字段集合与既有契约一致；`GET /internal/containers/<id>/archive` 响应字段仍为 `{archiveId,fileName,status,usageBytes,startedAt,finishedAt,failureReason}`（无新增 `deliveredAt`）；⑨ 所有失败请求无 DB 写入/状态变化、无 500 内部错误泄露；清理创建的容器/用户 |

> 覆盖映射：API-SCS1 → 计划 §3.2.1 模型/迁移、裁决 C8、§6；API-SCS2 → 计划 §3.2.1 `status-sync.ts`/`workload-dispatcher.ts`、裁决 C1/C5；API-SCS3 → 计划 §3.2.1 `container-repository.ts`/`inspector.ts`、裁决 C2/C4；API-SCS4/5/9 → 计划 §3.2.1 `container-archive.ts`/`inspector.ts`/`shared.ts`/仓储 CAS、裁决 C3/C4；API-SCS6 → 计划 §3.2.1 `container-service.ts list()`、裁决 C6；API-SCS7 → 计划 §3.2.1 `k8s-client.ts`/`container-service.ts`、裁决 C7；API-SCS8 → 计划 §3.1 契约零改动与路由零改动审计。单测专属覆盖（精确查询次数、空集合/单侧空/ObjectId 过滤、Mongo/InMemory 同语义、独立批次 50 精确配额、CAS 竞态、单飞并发、`checked` 计数、RealK8s 404 三类形态、K8sJobManager 不重试、Service 行为等价）见计划 §5 测试矩阵。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **数据模型/索引/迁移失败**：`cloudcontainers` 缺少 5 个固定命名索引之一，或键、`partialFilterExpression` 与提案 §4.1 不一致（使用 `$eq:null`/`$ne:null` 或错误字段）；既有 `name` 唯一索引或单列索引丢失；`cloud_controller_migrations` 无 `005-cloudcontainers-inspection-indexes` 记录；新容器文档 `storageArchiveCallbackDeliveredAt` 未默认 `null`（或字段声明错误）；迁移改写了业务文档；`storageArchiveCallbackDeliveredAt` 出现在 `/internal/containers` 或任何对外响应。
2. **巡检范围失败**：卡死 `destroying` 行未迁移 `exited` 或 `exitReason` 不符合既有文案；陈旧 `connecting` 未迁移 `failed`/`回连超时`；历史无 Job 的 `exited`/`failed` 行被改写状态/字段（或计数/回写副作用）；`creating` 宽限内被误判失败；巡检间隔内未产生任何状态推进（等待超时）；出现未处理异常/500/新增异常状态/孤儿记录。
3. **归档候选与回调失败**：未连接失败行或 `storageArchiveSkipped:true` 行被启动归档、被改写 `storageArchiveStatus`、或占用批次导致合法候选 >1 个巡检周期（30s+）未处理；合法候选归档失败路径未进入 `failed`/未写 `storageArchiveFailure`/未调用回调；未送达终态（成功/失败）回调未补发（云存储状态未推进）或 `storageArchiveCallbackDeliveredAt` 未写入/不是近期时间；已送达历史在后续巡检中被再次回调（云存储状态被推进/变化，或 `deliveredAt` 被重写/改变）；重启等价下已送达记录重复通知；回调 404/异常被错误地标记为成功或阻塞其他记录；`archive_callback_mark_failed` 导致标记缺失且未告警（测试侧以 `deliveredAt` 必须写入断言）。
4. **新归档尝试失败**：`POST /internal/containers/:id/archive` 返回非 200 或错误 `archiveId`；新归档 `pending/running` 阶段 `storageArchiveCallbackDeliveredAt` 未重置为 `null`（若可观察）；新归档结果最终未写入新的 `storageArchiveCallbackDeliveredAt`（等于旧值或早于测试开始时间）——说明旧送达标记拦截了新尝试或新回调未送达；`storageArchiveId`/`storageArchiveFileName` 未更新为新尝试值。
5. **列表/删除/契约失败**：`GET /internal/containers` 返回不含核心字段/多出 `storageArchiveCallbackDeliveredAt`/字段类型变化；`creating` 被误判 `failed`；`connecting`/`online` 无 Job 未按既有口径回写 `failed`/`Job 已回收`；终态记录被改写；重复 `DELETE` 返回非 200/5xx 或产生重复删除副作用；销毁挂载存储容器后未触发归档（`storageArchiveStatus` 仍为 `null`/`storageArchiveSkipped:true`）或未写入送达标记；内部 REST 鉴权/错误码/文案与既有契约偏离；GraphQL 出现 `errors`/`Cannot query field`/非空字段错误；失败请求产生 DB 写入或泄露内部 500 错误。
6. **测试自身失败**：未使用唯一后缀/独立用户导致跨用例污染；未清理 Mongo 文档导致后续用例误命中；依赖用例缺必需环境变量却未显式 `it.skipIf` 并标注；用固定短 sleep 代替 `waitFor` 做收敛断言；负向"不重复通知"未用信号容器证明新一轮巡检已执行即断言；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言/跳过失败用例/改既有用例冒充通过；直写目标接口待验证写后状态来替代 API 调用（白名单外直写）；打印完整 token/secret/请求体。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务。重跑前确认服务/Mongo 状态，必要时重启 Aspire。
- **隔离**：每个用例独立用户/独立唯一后缀/独立夹具；承接链路在单用例内完成；用例结束在 `finally` 清理本用例 Mongo 文档（按 id 或唯一名称前缀），不删除非本用例数据；清理失败输出可读上下文。
- **事实源**：内部 REST / GraphQL 为被测接口；MongoDB（`cloudcontainers`/`cloudstorages`/`cloud_controller_migrations`/`indexes`）为持久化事实源；缺失 `MONGODB_URI` 时全部用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」；缺 `CLOUD_CONTROLLER_URL`/`CLOUD_CONTROLLER_INTERNAL_TOKEN`/`API_URL`/`INTERNAL_API_TOKEN` 时对应用例或子断言显式 skip 并标注缺失变量，不静默假绿。
- **直写白名单**：仅限本 spec §3 所列夹具（`seedInspectionContainer`/`seedCloudStorage`/`seedInspectionContainer` 信号容器与干扰行、内部 REST 创建容器后按需 `updateOne` 设置 harness/存储字段、`personalGlobalWorkspaceId` 与 `createFrontUser` 准备）；不直写目标接口待验证的写后状态来替代 API/巡检调用（例如不直插 `deliveredAt` 冒充已送达回调；不直插 `status:'exited'` 冒充巡检回收完成，而是由真实周期巡检推进后断言）。
- **敏感信息**：不打印/断言完整 token/secret/请求体；测试输出遵循 `contracts/observability.md` 脱敏口径。
- **执行顺序**：按 `API-SCS1~9` 顺序执行便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例（可先 RED），修复实现后必须全量通过；通过标准 = 本 spec 全部非 skip 用例通过 + 既有 `tests/api` 全量回归通过 + 前端 L1/L2 回归与 E2E 精选回归通过（串行）。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `cloudcontainers` 新字段 default null、5 个复合/部分索引与迁移 `005`（计划 §3.2.1、裁决 C8、§6.1/6.2） | API-SCS1 |
| 周期巡检按需范围、卡死 `destroying` 回收、超时迁移、历史终态不参与、`creating` 宽限（计划 §3.2.1 `status-sync.ts`/`workload-dispatcher.ts`、裁决 C1/C5） | API-SCS2 |
| 归档巡检三类查询独立批次（50）、候选与 `maybeStartArchive` 对齐、未连接/跳过不饥饿、归档失败回调与送达 CAS（计划 §3.2.1 `container-repository.ts`/`inspector.ts`/`container-archive.ts`、裁决 C2/C3/C4） | API-SCS3、API-SCS9 |
| 未送达成功/失败终态回调补发、送达标记持久化、已送达历史不重投（重启等价）（计划 §3.2.1、裁决 C3/C4） | API-SCS4、API-SCS9 |
| 新归档尝试（手动/重试）进入 `pending` 重置 `storageArchiveCallbackDeliveredAt`、新结果仍通知并写新时间（计划 §3.2.1、裁决 C3） | API-SCS5 |
| `ContainerService.list()` 单次 `listJobs` 可观察状态回写、`creating` 宽限、终态跳过与响应字段零新增（计划 §3.2.1 `container-service.ts`、裁决 C6） | API-SCS6 |
| 删除幂等与销毁后云存储自动归档不被跳过（计划 §3.2.1 `k8s-client.ts`/`container-service.ts`、裁决 C7） | API-SCS7（RealK8s 404 精确分类由 `T-CSS-K8S*`/`T-CSS-DEL*` 单测覆盖） |
| 内部 REST/GraphQL 契约零变更、错误码与鉴权回归、无新字段暴露（计划 §3.1、§3.2.1 路由零改动审计） | API-SCS8 |
| 单测专属断言（精确查询计数、空集合/单侧空/ObjectId 过滤、Mongo/InMemory 同语义、CAS 精确条件与迟到旧 `archiveId` 拒绝、独立批次精确配额、单飞并发与异常释放、`checked` 计数、RealK8s 404、K8sJobManager 不重试/回退、服务行为等价） | 不在本 spec；由计划 §5 后端 unit（`T-CSS-REPO*`/`SS*`/`WD*`/`AR*`/`INSP*`/`LIST*`/`K8S*`/`DEL*`/`MODEL*`/`MIG*`）覆盖 |
