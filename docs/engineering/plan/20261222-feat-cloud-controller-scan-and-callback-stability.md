---
description: 云容器巡检索引化与防重入、容器级归档回调送达持久化、列表状态核对合并与删除 404 幂等（Issue #844）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：cloudcontainers 新字段与 5 个复合/部分索引及幂等迁移 005、ContainerRepository 过滤查询与归档送达 CAS、StatusSyncService 单飞防重入与按需扫描、WorkloadDispatcher 看门狗按状态查询、StorageService 归档巡检拆分与送达持久化、ContainerService.list 单次 listJobs、RealK8sClient.deleteJob 404 幂等、TDD/DDD 落点、测试矩阵、数据模型与迁移顺序、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [云容器, cloud-controller, 索引, 巡检, 归档回调, 幂等, 实现方案]
---

# 云容器巡检与归档回调稳定性优化 - 实现方案

**功能名称**：云容器巡检与归档回调稳定性优化（Issue #844）
**关联提案**：[[../proposals/20261222-feat-cloud-controller-scan-and-callback-stability.md]]
**关联 PRD**：[[../../product/draft/20261222-cloud-controller-scan-and-callback-stability.md]]
**关联 Issue**：[Deliay/z-agent-gear#844](https://github.com/Deliay/z-agent-gear/issues/844)（关联汇总 Issue：#843）
**计划版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-controller-scan-and-callback-stability`
**主 PR**：[Deliay/z-agent-gear#869](https://github.com/Deliay/z-agent-gear/pull/869)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（核心不变量第 16 / 22 条）与 `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（`CloudContainer` 新增 `storageArchiveCallbackDeliveredAt`、5 个索引定义与归档回调送达不变量）。本计划**不新增领域事实**（不新增限界上下文、聚合、状态机或权限，不改变 CloudHost / CloudContainer / CloudStorage 既有字段语义与计费口径）；实现期按 `common-rules.md` 的 Domain Model Sync 以代码为准复核，如发现偏差回写并说明。

> 本计划是 [[../proposals/20261222-feat-cloud-controller-scan-and-callback-stability.md]]（技术提案 v1.0，已评审通过）与 [[../../product/draft/20261222-cloud-controller-scan-and-callback-stability.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261222-feat-cloud-controller-scan-and-callback-stability-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` 与 `cloud-controller-scan-and-callback-stability-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下五组改动：

1. **周期巡检防重入与索引化按需读取（cloud-controller / backend）**：`StatusSyncService` 周期巡检加入进程内单飞防重入（慢轮次跳过、异常结束也释放）；`scanTimeouts` / `scanHeartbeats` / `reconcile` 改为按状态集合或活跃 Job 引用查询；`sweepTerminalJobs` 拆为 `findByStatuses(['destroying'])` + 本轮活跃 Job 引用的 `findExistingJobReferences(containerIds, names)` 定点查询 `exited`/`failed`（`listJobs()` 为空短路），彻底消除周期路径的无条件 `findAll()`；`WorkloadDispatcher.onWatchdog` 仅查询 `initializing`；`checked` 仅统计 `destroying` 与本轮命中残留活跃 Job 的 `exited`/`failed`。
2. **容器级归档回调送达持久化与并发隔离（cloud-controller / backend）**：`cloudcontainers` 追加 `storageArchiveCallbackDeliveredAt`（默认 `null`，零数据迁移）；`StorageService` 归档巡检拆分为 `findInflightArchives()` / `findArchiveStartCandidates()` / `findUndeliveredArchiveCallbacks()` 三类独立查询与独立批次上限；待启动候选与 `maybeStartArchive()` 入口严格对齐（`connectedAt`、`storagePvcName` 非空、未跳过归档）；新归档尝试进入 `pending` 时同一次 CAS 重置送达标记；通知成功后以 `archiveId` + 归档终态 + 未送达条件 CAS 写入送达时间；移除进程内 `callbackDelivered` 集合。
3. **云容器列表状态核对合并（cloud-controller / backend）**：`ContainerService.list()` 对非终态记录合并为至多一次 `listJobs()` 内存索引匹配，消除逐容器 `getJob()`；保留状态回写、`creating` 宽限、终态跳过与错误传播语义；`restoreHarnessSecrets()` 启动期一次性读取保持 `findAll()` 不变。
4. **已回收任务删除幂等成功（cloud-controller / backend）**：`RealK8sClient.deleteJob()` 将 404 按幂等成功返回（与 `deletePersistentVolumeClaim()` 对齐），使 `K8sJobManager` 不再重试/回退传播策略，销毁收尾按成功继续并触发云存储自动归档；其他错误保持既有重试、失败返回与告警口径。
5. **数据模型、迁移、测试与文档收口（infra / qa / docs）**：`cloudcontainers` 新增 5 个命名复合/部分索引（模型声明 + 幂等建索引迁移 005）；补齐 cloud-controller 单测、独立 L3 API spec 与套件、既有 API/前端/E2E 回归；复核领域模型并产出上线单与验收 checklist。

### 1.2 在范围

- **cloud-controller**：`models/cloud-container.ts`（新字段 + 5 索引声明）、`migrations/005-cloudcontainers-inspection-indexes.ts`（新增）与 `index.ts` 注册、`repositories/container-repository.ts`（过滤查询与 CAS 方法，Mongo + InMemory 同语义）、`services/status-sync.ts`、`services/workload-dispatcher.ts`、`services/storage/shared.ts` / `container-archive.ts` / `inspector.ts` / `pvc-manager.ts` / `storage-operation.ts`、`services/container-service.ts`（仅 `list()`）、`services/k8s-client.ts`（仅 `RealK8sClient.deleteJob()`）。
- **数据**：`cloudcontainers` 追加 1 个字段（默认 `null`，零回填）与 5 个索引（`cloud_container_host_created`、`cloud_container_status_updated`、`cloud_container_archive_inflight`、`cloud_container_archive_start`、`cloud_container_archive_callback`）；既有索引全部保留。
- **配置**：**零新增环境变量**（无新配置项、无 Secret、无端口、无依赖包）。
- **契约与其它服务/前端**：GraphQL / OpenAPI / WebSocket / `/internal/*` 契约零变更；`agent-api`、`admin-api`、`controller-api`、`packages/agent-controller` 零代码改动；`apps/agent-web`、`apps/admin-web` 零代码改动；`contracts/**` 零改动；`aspire/**`、`deploy/**` 零改动。
- **测试与文档**：cloud-controller 新增/更新单测；`tests/api/src/cloud-controller/` 新增 L3 API 套件与 support；既有 `tests/api` 回归；前端 L1/L2 回归；既有云容器/云存储 E2E 精选回归；本计划、独立 API 集成测试 spec、领域模型复核。

### 1.3 不在范围

- **对外/内部契约**：任何 GraphQL schema 与字段（`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql` 等）、内部 REST（`servers/cloud-controller/src/routes/internal-api.ts`，含响应字段投影——**不得**把新字段 `storageArchiveCallbackDeliveredAt` 暴露到 `/internal/containers` 返回体）、WebSocket 事件（`contracts/cloud-controller-websocket.md`）、`/internal/cloud-storages/*` 回调契约、错误码与公开文案；`contracts/observability.md` 不新增字段字典。
- **业务语义**：云容器与云存储状态机、归属/权限/多租户隔离规则、计费金额/退款/规格定价/账单口径；`cloudstorageoperations.callbackDeliveredAt` 与存储级操作单链路；生命周期回调 `cloudcallbackoutbox` 与分布式锁（#853 已落地）不改动。
- **保留的既有读取**：`ContainerService.restoreHarnessSecrets()` 启动期一次性 `findAll()`；`ContainerService.list()` 的 `findAll()`（列表完整读取入口）；外部/内部全量查询接口。仅周期巡检、看门狗与存储内部判断路径移除 `findAll()`。
- **采集/迁移边界**：无新 migration 编号以外的数据变更（`005` 只建索引、不改任何文档）；无历史数据回填；无前端页面/文案/交互改动；无新增 Redis/缓存/Outbox/分布式锁；无新依赖、新服务、新 Volume、Aspire/Compose manifest 变更。
- **任务外验证**：真实 K8s 集群与真实 worker 握手/E2E 新用例不在自动化范围（`K8S_ENABLED=false` 的 InMemory 模式验证可观察行为；`RealK8sClient.deleteJob` 404 由单测锁定）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线锁定<br/>契约零改动核对 + 模型字段/索引声明 + 迁移 005 测试<br/>T-CSS-MODEL* / T-CSS-MIG* 先红"]
    P1["Phase 1 Repository 查询契约与 CAS<br/>Mongo + InMemory 过滤查询、归档送达 CAS、空集合短路<br/>T-CSS-REPO* 先红"]
    P2["Phase 2 StatusSync 防重入与按需扫描 + WorkloadDispatcher 看门狗<br/>T-CSS-SS* / T-CSS-WD* 先红"]
    P3["Phase 3 StorageService 归档巡检拆分与送达持久化<br/>shared/container-archive/inspector/pvc-manager/storage-operation<br/>T-CSS-AR* / T-CSS-INSP* 先红"]
    P4["Phase 4 list 单次 listJobs + deleteJob 404 幂等<br/>T-CSS-LIST* / T-CSS-K8S* / T-CSS-DEL* 先红"]
    P5["Phase 5 QA 与文档收口<br/>L3 新套件 API-SCS1~9 + 全量回归 + 领域模型复核 + 上线单检查<br/>API 与 E2E 串行"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P1 --> P4
    P2 --> P5
    P3 --> P5
    P4 --> P5
```

- **Phase 0 先锁定模型/索引/迁移事实**：先写 `models/cloud-container.test.ts`（字段默认 `null`、5 个命名索引键与 `partialFilterExpression`、既有单列/唯一索引声明不丢）与 `migrations/005-cloudcontainers-inspection-indexes.test.ts`（mock collection 断言固定索引名/键/部分过滤、幂等重复执行、不写文档）；实现模型字段/索引声明与迁移脚本，并在 `src/index.ts` 注册迁移（`runMigrations([...001~005])`）。
- **Phase 1 Repository 先行**：先写 `repositories/container-repository.test.ts`（MongoMemoryServer 或等价 Mongo 连接 + InMemory 双实现同语义）覆盖空集合短路、非法 ObjectId 过滤、单侧空集合、`$or` OR 语义、状态/存储/归档候选/未送达边界、CAS 命中与拒绝（旧 archiveId、已送达、非终态、空 archiveId）；再实现 `ContainerRepository` 接口、Mongo 与 InMemory 方法。Phase 1 是 P2/P3/P4 的共同前置。
- **Phase 2 状态巡检切片**：先写 `services/status-sync.test.ts` 新增用例（防重入跳过与异常释放、各扫描无 `findAll`、`destroying` + 活跃引用定点回收、`listJobs()` 为空不查库、孤儿识别包含终态记录、`checked` 口径）与 `workload-dispatcher.test.ts` 看门狗仅查 `initializing`；再改 `status-sync.ts` / `workload-dispatcher.ts`。
- **Phase 3 归档巡检与送达持久化切片**：先写 `services/storage-service.test.ts` 及模块测试新增用例（三类独立批次、候选与 `maybeStartArchive` 对齐、未连接/跳过不占位、新归档重置标记、成功/失败/超时回调后写标记、迟到旧 archiveId CAS 拒绝、重启后不重复通知、无 `findAll`）；再改 `storage/shared.ts` → `container-archive.ts` → `inspector.ts` → `pvc-manager.ts` / `storage-operation.ts`，全程保持既有 `T-CC-AR*` / `T-CC-U1` / `T-CC-D1` / `T-CC-RS1` / `T-AR4` / `T-RS4` / `T-OP*` / `T-SKIP4b` 断言 GREEN。
- **Phase 4 列表与删除幂等切片**：先写 `container-service.test.ts` 列表用例（N 非终态仅一次 `listJobs`、零 `getJob`、全终态不调用、创建中不误判、回写与错误传播）与 `k8s-client.test.ts` / `k8s-job-manager.test.ts` / `container-service.test.ts` 的 `deleteJob` 404 幂等与销毁后归档触发用例；再改 `container-service.list()` 与 `RealK8sClient.deleteJob()`。
- **Phase 5 收口**：按独立 API spec 落 L3 新套件；串行执行 cloud-controller 全量单测与 build、其它服务全量单测（应零改动）、前端 L1/L2 回归、L3 全量回归与 E2E 精选回归；复核领域模型；确认上线单与验收 checklist 全部勾选。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` / `contracts/cloud-storage.graphql` / 其它 `contracts/*.graphql` | 零改动 | 不新增/修改类型、字段、查询、mutation 与错误文案；`storageArchiveCallbackDeliveredAt` 是内部持久化事实，不外显。 | 提案 §3.1；PRD 功能点 5 |
| `contracts/cloud-controller-websocket.md` | 零改动 | `/internal/*` 请求/响应形态、状态码与幂等口径不变；归档回调接收端仍按 `archiveId` 幂等。 | 提案 §3.1 / §3.2 |
| `contracts/observability.md` | 零改动 | 不新增字段字典/脱敏规则/频道；新增日志复用 pino 原生字段与 `logger.child({component})`（错误进 `err` 字段，禁止 `console`）。 | 提案 §6.3；`common-rules.md` |
| `servers/cloud-controller/src/routes/internal-api.ts` | 零改动（审计） | 路由路径、鉴权、入参校验与 `mapContainer` 显式字段投影均不变；**不**新增 `storageArchiveCallbackDeliveredAt` 响应字段；`POST /internal/containers/:id/archive`、`GET /internal/containers`、`DELETE /internal/containers/:id` 行为保持。 | 提案 §3.1；本计划裁决 C3 |
| `servers/agent-api` 内部回调路由与 schema | 零改动（审计） | `/internal/cloud-storages/:storageId/archives|usage|restores`、`/internal/cloud-hosts/*` 协议与幂等语义不变；`agent-api` 已按 `archiveId` 幂等。 | 提案 §3.1 / §5.2 |

**契约影响声明**：本次无任何对外/内部 API 契约变更（GraphQL / REST / OpenAPI / WebSocket / Socket.IO / 内部 REST）；无 Breaking Change 风险；`ContainerRepository` 方法扩展仅为 `cloud-controller` 进程内接口契约，不穿越服务边界。

### 3.2 backend

#### 3.2.1 cloud-controller（全部后端改动均落在此子项目）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/cloud-controller/src/models/cloud-container.ts` | 修改 | ① schema 末尾追加 `storageArchiveCallbackDeliveredAt: { type: Date, default: null }`（历史行缺省按 `null` 容忍）；② 保留既有 `name` unique 与 `status`/`tenantId`/`workspaceId`/`hostId`/`storageId` 单列字段索引，新增 5 个显式命名索引（`cloudContainerSchema.index(...)`，定义与迁移 005 一致）：`cloud_container_host_created` `{hostId:1, createdAt:-1}`；`cloud_container_status_updated` `{status:1, updatedAt:1}`；`cloud_container_archive_inflight` `{storageArchiveStatus:1, updatedAt:1}` + `partialFilterExpression: { storageId: {$type:'string'}, storageArchiveStatus: {$in:['pending','running']} }`；`cloud_container_archive_start` `{status:1, storageArchiveStatus:1, connectedAt:1}` + `partialFilterExpression: { storageId: {$type:'string'}, connectedAt: {$type:'date'}, storagePvcName: {$type:'string'} }`；`cloud_container_archive_callback` `{status:1, storageArchiveStatus:1, storageArchiveCallbackDeliveredAt:1}` + `partialFilterExpression: { storageId: {$type:'string'}, storageArchiveStatus: {$in:['succeeded','failed']} }`；③ partialFilterExpression 仅用 `$type` / `$in` 合法语法，不使用 `$eq:null` / `$ne:null`。 | 提案 §4.1；领域模型 40-01；裁决 C8 |
| `servers/cloud-controller/src/models/cloud-container.test.ts` | 新增 | 断言新字段默认 `null`、集合名 `cloudcontainers`、5 个命名索引键/唯一/部分过滤条件与提案逐字一致、既有单列索引仍声明且不重复生成默认名索引。 | 提案 §4.1 / §6.1 |
| `servers/cloud-controller/src/migrations/005-cloudcontainers-inspection-indexes.ts` | 新增 | `name = '005-cloudcontainers-inspection-indexes'`；`logger.child({ component: 'migration/005-cloudcontainers-inspection-indexes' })`；仅对 `cloudcontainers` 调用 `collection.createIndex(key, { name, partialFilterExpression? })` 5 次，索引定义与模型声明逐字一致；不读写任何业务文档，重复执行安全（同名同定义幂等）；只记录固定结构化日志（`component`/`event`），无 `console`。 | 提案 §4.1；`common-rules.md` migrations 口径；裁决 C8 |
| `servers/cloud-controller/src/migrations/005-cloudcontainers-inspection-indexes.test.ts` | 新增 | mock `mongoose.connection.collection` 断言 5 次 `createIndex` 的精确 key/name/partialFilterExpression、无 `update*/delete*/insert*` 调用、重复 `run()` 无副作用、异常向上抛出由 runner 记录；日志走 pino。 | 提案 §4.1 / §6.3；`common-rules.md` |
| `servers/cloud-controller/src/index.ts` | 修改 | 在 `runMigrations([...])` 数组末尾注册 `migration005CloudcontainersInspectionIndexes`（位于 004 之后）；启动顺序保持 `mongoose.connect → runMigrations(001~005) → BillingOutbox.syncIndexes() → CallbackOutbox.syncIndexes() → restoreHarnessSecrets → billingPublisher.start → callbackOutboxDispatcher.start → statusSync.start → listen`；不新增配置、不新增服务生命周期。 | 提案 §4.1 / §6.3；裁决 C8 |
| `servers/cloud-controller/src/repositories/container-repository.ts` | 修改 | ① `CloudContainerEntity` 新增 `storageArchiveCallbackDeliveredAt: Date \| null`；`CreateContainerInput` 新增可选同名字段；`RawDoc` 与 `toEntity` 归一（缺省 `null`）；Mongo `create` 落库默认 `null`；InMemory `create/update` 同步维护该字段与克隆语义；② 接口新增固定语义方法（Mongo 与 InMemory 同语义同空值容忍、相同排序与 limit 语义）：<br>`findByStatuses(statuses)`：`status ∈ statuses`，空集合直接返回 `[]` 不查库；按 `updatedAt:1,_id:1` 稳定返回；<br>`findExistingJobReferences(containerIds, names)`：见裁决 C1；合法 ObjectId 过滤 + 名称去重 + 两侧集合**均为空**才短路；仅一侧为空时省略该侧 `$or` 分支；<br>`findActiveByStorageId(storageId)`：`storageId === value && status ∉ {exited, failed}`；<br>`findInflightArchiveByStorageId(storageId)`：`storageId === value && storageArchiveStatus ∈ {pending, running}`，取首条或 `null`；<br>`findInflightArchives(limit)`：`storageId: {$type:'string', $ne:''}` 且 `storageArchiveStatus: {$in:['pending','running']}`，按 `updatedAt:1,_id:1` 排序 limit；<br>`findArchiveStartCandidates(limit)`：`status: {$in:['exited','failed']}`、`storageId: {$type:'string', $ne:''}`、`storagePvcName: {$type:'string', $ne:''}`、`connectedAt: {$type:'date'}`、`storageArchiveStatus: null`、`storageArchiveSkipped: {$ne:true}`，按 `updatedAt:1,_id:1` 排序 limit；<br>`findUndeliveredArchiveCallbacks(limit)`：`storageId: {$type:'string', $ne:''}`、`storageArchiveId: {$type:'string', $ne:''}`、`status: {$in:['exited','failed']}`、`storageArchiveStatus: {$in:['succeeded','failed']}`、`storageArchiveCallbackDeliveredAt: null`，按 `updatedAt:1,_id:1` 排序 limit；<br>`markArchiveCallbackDelivered(containerId, archiveId, at)`：见裁决 C3，CAS 条件更新，返回是否更新成功。<br>③ 查询过滤器显式包含对应部分索引 `partialFilterExpression` 的子集条件（`$type`/`$in`），确保命中部分索引；不接受调用方任意过滤表达式。 | 提案 §3.2.1 / §4.1；PRD 功能点 1/2/3；裁决 C1/C2/C3/C4 |
| `servers/cloud-controller/src/repositories/container-repository.test.ts` | 新增 | 覆盖（Mongo 实现 + InMemory 实现双跑同断言）：`findByStatuses` 空集合不查库、仅返回匹配状态；`findExistingJobReferences` 两侧空短路、仅 id / 仅 name 单侧查询、OR 语义、非法 ObjectId 过滤、重复名称去重、无命中返回空；`findActiveByStorageId` 排除 `exited`/`failed`（含 `destroying` 活跃）；`findInflightArchiveByStorageId` 仅 pending/running；`findInflightArchives` / `findArchiveStartCandidates` / `findUndeliveredArchiveCallbacks` 的完整过滤边界（`storageId`/`storagePvcName`/`connectedAt` 缺失或空串排除、`storageArchiveSkipped:true` 排除、`storageArchiveId` 空排除、历史行缺省 `storageArchiveCallbackDeliveredAt` 按 `null` 命中）、排序与 limit、三类互不共享配额；`markArchiveCallbackDelivered` 正常写入、已送达拒绝、旧 `archiveId` 拒绝、非归档终态/非容器终态拒绝、空/空白 `archiveId` 直接返回 `false` 不写库；`storageArchiveCallbackDeliveredAt` 创建默认 null 与 update 重置。 | 提案 §3.2.1 / §4.1；裁决 C1/C2/C3/C4 |
| `servers/cloud-controller/src/services/status-sync.ts` | 修改 | ① `runInspectionTick()` 增加实例字段 `tickInFlight` 单飞防重入：已执行中则记录 `logger.debug({component:'status-sync', event:'inspection-tick-skipped'}, 'inspection tick skipped: previous tick still running')` 后直接返回（不开新 span、不排队）；`try { tickInFlight = true; await withSpan(...) } finally { tickInFlight = false; }` 确保单步异常与 span 异常都释放；各 `runScanStep` 隔离语义保持；② `scanTimeouts` → `repo.findByStatuses(['connecting','creating'])`，保持原判定与 `checked`/`changed` 计数；③ `scanHeartbeats` → `repo.findByStatuses(['online'])`，保持心跳/退回 connecting 逻辑；④ `reconcile(now)`：主循环用 `findByStatuses(['creating','connecting','initializing','online'])`（逐条保持 creating 宽限、按 containerId 或 `getJob(name)` 匹配、failed/succeeded/Job 已回收回写）；孤儿识别改为收集 `jobs` 的合法 `containerId`，`findExistingJobReferences(jobContainerIds, [])` 取已有记录（覆盖终态/`destroying` 记录，不误判孤儿），`knownIds` = 活跃记录 id ∪ 命中记录 id；末尾仍调用 `sweepTerminalJobs()`；⑤ `sweepTerminalJobs(stats)`：`jobs = listJobs()` 构建 `byContainerId`/`byName`；先 `findByStatuses(['destroying'])` 逐条 `countChecked` + `reclaimResidualJob`（无论 Job 是否存在）；再仅当 `jobs.length > 0` 时调用 `findExistingJobReferences(jobContainerIds, jobNames)`，筛选 `status ∈ {exited, failed}` 且命中本轮 Job 引用的记录逐条 `countChecked` + `reclaimResidualJob`；`jobs.length === 0` 时不发起该查询、不扫描历史终态；`changed += reclaimed.length` 口径不变；⑥ 周期路径不再调用 `findAll()`（`reconcile` / `sweepTerminalJobs` / `scanTimeouts` / `scanHeartbeats`）。 | 提案 §3.2.1 / §3.2.3；PRD 功能点 1；裁决 C1/C5 |
| `servers/cloud-controller/src/services/status-sync.test.ts` | 修改（新增用例） | 保留全部既有 T-Y*/T-CS4 用例语义通过；新增：慢巡检轮次未结束时第二次 tick 被跳过（不产生第二轮步骤/无重复 `listJobs`）且不新增 span；步骤抛错后防重入释放，下一轮正常执行；`scanTimeouts`/`scanHeartbeats` 仅触发对应状态查询（spy `findByStatuses`）；`reconcile` 不使用 `findAll`、孤儿判定包含终态已有记录（通过 `findExistingJobReferences`）；`sweepTerminalJobs` 对 `destroying` 与活跃 Job 命中的 `exited`/`failed` 执行回收，未命中历史终态不回收也不计入 `checked`；`listJobs()` 为空时不调用 `findExistingJobReferences` 且仍迁移卡死 `destroying`；`checked` 跨步骤去重与 `changed` 正确；旧锁死 `destroying` Job 已不存在仍迁移 `exited`。 | 提案 §3.2.1 / §3.2.3；PRD 功能点 1 验收标准 |
| `servers/cloud-controller/src/services/workload-dispatcher.ts` | 修改 | `onWatchdog(now)` 改为 `const records = await this.deps.containerRepository.findByStatuses(['initializing'])`（不再 `findAll()` 后过滤；其余 watchdog/forceDestroy/mustFailure 逻辑逐字不变）。 | 提案 §3.2.1 / §3.2.3；PRD 功能点 1 |
| `servers/cloud-controller/src/services/workload-dispatcher.test.ts` | 修改（新增用例） | 断言 `onWatchdog` 调用 `findByStatuses(['initializing'])` 且不调用 `findAll`；非 `initializing` 记录不被检查；既有 watchdog 超时/必须失败/重试收口语义回归。 | 提案 §3.2.3 |
| `servers/cloud-controller/src/services/storage/shared.ts` | 修改 | ① `StorageRuntimeState` 移除 `callbackDelivered: Set<string>`；② `StorageRuntime.findInflightArchive(storageId)` 改为委托 `repo.findInflightArchiveByStorageId(storageId)`；③ 新增导出常量 `ARCHIVE_RECONCILE_BATCH_SIZE = 50`（三类查询各自独立使用）；④ 新增 `StorageRuntime.markArchiveCallbackDelivered(containerId, archiveId)`：空/空白 `archiveId` 直接返回 `false`（不写库）；否则 `repo.markArchiveCallbackDelivered(containerId, archiveId, this.now())`，未更新时记录 `logger.warn({component:'cloud-storage', event:'archive_callback_mark_failed', containerId, archiveId}, 'failed to persist archive callback delivery')` 并返回 `false`；⑤ 其余回调/任务/互斥/Job 等待逻辑不变。 | 提案 §3.2.1 / §4.1；PRD 功能点 2；裁决 C3/C4 |
| `servers/cloud-controller/src/services/storage/container-archive.ts` | 修改 | ① `startArchive` 与 `maybeStartArchive` 两处进入 `pending` 的 CAS 写入 patch 均追加 `storageArchiveCallbackDeliveredAt: null`（首次归档、失败重试、手动重新归档都重置旧送达标记，与 `storageArchiveStatus` CAS 同一次写入）；② `executeArchive` 成功回调返回 `delivered` 后调用 `await this.rt.markArchiveCallbackDelivered(containerId, archiveId)` 替换 `callbackDelivered.add`；③ `finishArchiveFailure` 回调返回 `delivered` 后以 `updated.storageArchiveId ?? archiveId` 调用同一方法替换 `add`（空值不写）；④ 移除所有 `callbackDelivered` 引用；归档执行/Job manifest/超时/清理/用量逻辑不变。 | 提案 §3.2.1 / §4.1；PRD 功能点 2；裁决 C3 |
| `servers/cloud-controller/src/services/storage/inspector.ts` | 修改 | ① `reconcileArchives(now)` 替换 `findAll()` 循环为三段独立查询循环（各自 `ARCHIVE_RECONCILE_BATCH_SIZE = 50`、互不共享配额）：(a) `findInflightArchives(50)`：按既有逻辑判断 `storageArchiveStartedAt ?? updatedAt` 是否超 `archiveTimeoutMs` → `timeoutArchive` 计 `failed`；否则若未在 `runningArchiveContainers` 则加入并 `spawn resumeArchive` 计 `retried`；(b) `findArchiveStartCandidates(50)`：逐条 `maybeStartArchive(record.id)`，`started` 计 `retried`；(c) `findUndeliveredArchiveCallbacks(50)`：逐条 `repostArchiveCallback(record)`，回调成功后 `await rt.markArchiveCallbackDelivered(record.id, record.storageArchiveId)` 并计 `recalled`（CAS 未更新仅由 helper 告警，不回退已完成的回调事实）；② `timeoutArchive` 回调返回 `delivered` 后调用 `rt.markArchiveCallbackDelivered(updated.id, updated.storageArchiveId)` 替换集合 `add`；③ 移除全部 `callbackDelivered` 引用；`reconcileStorageOperations` 不变。 | 提案 §3.2.1 / §4.1；PRD 功能点 2；裁决 C3/C4 |
| `servers/cloud-controller/src/services/storage/pvc-manager.ts` | 修改 | `hasActiveContainer(storageId)` 改为 `(await this.rt.deps.repo.findActiveByStorageId(storageId)).length > 0`，不再 `findAll()`；其余 PVC 创建/删除/清理/准备逻辑不变。 | 提案 §3.2.1；PRD 功能点 1 |
| `servers/cloud-controller/src/services/storage/storage-operation.ts` | 修改 | `hasActiveContainer(storageId)` 改为委托 `repo.findActiveByStorageId(storageId)`（语义与既有「排除 exited/failed」一致），不再 `findAll()`；存储操作单台账/幂等/回调语义不变。 | 提案 §3.2.1；PRD 功能点 1 |
| `servers/cloud-controller/src/services/storage-service.test.ts` + 可选 `services/storage/*.test.ts` | 修改/新增 | 既有全部用例（`T-CC-AR*`/`T-CC-U1`/`T-CC-D1`/`T-CC-RS1`/`T-AR4`/`T-RS4`/`T-OP*`/`T-SKIP4b`）断言语义不改通过；新增：三类查询各自独立 limit（构造 >50 条无存储/未连接/已送达干扰行 + 合法候选，不饥饿，三类互不挤占）；候选条件与 `maybeStartArchive` 对齐（`connectedAt:null`、`storagePvcName:null/''`、`storageArchiveSkipped:true` 不启动且不占批次）；已送达终态不重投；新归档尝试（`startArchive`/`maybeStartArchive` 失败重试）重置 `storageArchiveCallbackDeliveredAt=null`；成功/失败/超时回调后 CAS 写入时间；旧 archiveId 迟到回调不污染新归档；模拟重启（同一 repo 新建 `StorageService`）后已送达历史不再调用 `notifyStorageArchive`；`deleteStorage`/`cleanup`/`startStorageArchive`/`startStorageRestore` 活跃容器判断改用 `findActiveByStorageId` 且不触发 `findAll`；归档巡检路径无 `callbackDelivered` 内存集合。 | 提案 §3.2.1 / §4.1 / §6.1；PRD 功能点 2；裁决 C3/C4 |
| `servers/cloud-controller/src/services/container-service.ts` | 修改 | 仅改 `list()`：先 `records = await repo.findAll()`；若存在非终态记录（`!isTerminalStatus(record.status)`）才**懒加载一次** `jobs = await jobManager.listJobs()` 并构建 `byContainerId`（job.containerId 非空）与 `byName`（job.name）索引；对每条记录：终态直接返回；非终态 `job = byContainerId.get(record.id) ?? byName.get(record.name)`，无 Job 且 `status !== 'creating'` → `markFailed(record.id, 'Job 已回收')`；Job `failed` → `markFailed(record.id, job.message ?? '容器异常退出')`；Job `succeeded` → `markExited(record.id, '容器正常退出')`；保持既有返回实体与回写口径；全部终态时不调用 `listJobs()`；`listJobs()` 抛错按既有语义向上传播；`restoreHarnessSecrets()` 与其它方法不改。 | 提案 §3.2.3 / §5.1；PRD 功能点 3；裁决 C6 |
| `servers/cloud-controller/src/services/container-service.test.ts` | 修改（新增用例） | 新增：N 台非终态记录 `list()` 仅调用一次 `listJobs()`、**零** `getJob()`（spy 断言）；全部终态与空列表不调用 `listJobs()`；Job 缺失时 `connecting/online/initializing` → `failed`、`creating` 不误判失败；Job failed/succeeded 回写；终态记录不参与核对且不被改写；`listJobs()` 异常向上抛出；响应实体归一含 `storageArchiveCallbackDeliveredAt` 默认 null（不进入对外路由契约）；既有全部用例回归通过。 | 提案 §3.2.3；PRD 功能点 3；裁决 C6 |
| `servers/cloud-controller/src/services/k8s-client.ts` | 修改 | `RealK8sClient.deleteJob(name, options)` 用 `try/catch` 包裹 `batchApi.deleteNamespacedJob`：`catch (err)` 若 `this.isNotFound(err)` 直接 `return`（幂等成功，与 `deletePersistentVolumeClaim` 对齐），否则 `throw err`；传播策略默认 `Foreground` 与 `DeleteJobOptions` 签名不变；`InMemoryK8sClient` 行为保持（缺失即无副作用成功）。 | 提案 §3.2.2；PRD 功能点 4；裁决 C7 |
| `servers/cloud-controller/src/services/k8s-client.test.ts` | 修改（新增用例） | 构造/注入 `RealK8sClient` 的 `batchApi` 与初始化状态（测试私有注入或 mock `@kubernetes/client-node`）：`deleteNamespacedJob` 抛 `{code:404}` / `{statusCode:404}` / `{response:{statusCode:404}}` 时均 resolve 不抛；抛 500/网络错误时 rethrow；验证只调用一次 API、不切换 propagationPolicy；既有 `notifyWatchDone` 回归。 | 提案 §3.2.2；裁决 C7 |
| `servers/cloud-controller/src/services/k8s-job-manager.test.ts` | 修改（新增用例） | 客户端 `deleteJob` 因 404 已归一为成功时：`K8sJobManager.deleteJob` 只调用一次（`Foreground`），不重试、不回退 `Background`；客户端持续抛非 404 时保留 3 次重试 + 传播策略回退与最终抛错语义（既有 T-K4 回归）。 | 提案 §3.2.2 / §5.1；裁决 C7 |
| `servers/cloud-controller/src/services/container-service.test.ts`（销毁/归档分支补充） | 修改（新增用例） | 目标 Job 已被回收（客户端 `deleteJob` 按 404 幂等成功或 InMemory 无 Job）：`destroy` 返回 `deletedJob:true`、状态 `exited`、`exitReason` 不追加「Job 删除失败」、不产生错误日志，且挂载存储且 `connectedAt` 非空时 `prepareStorageArchive`/`maybeStartArchive` 被触发（不被跳过）；非 404 删除失败仍走既有 `Job 删除失败` 原因与不归档分支；`reclaimResidualJob` 在 Job 已不存在时仍把 `destroying` 迁移 `exited` 并补触发归档；`deleteJobIfExistsDetailed` 幂等回归。 | 提案 §3.2.2；PRD 功能点 4 验收标准 |

#### 3.2.2 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/agent-api` | 零改动 | 归档回调接收端已按 `archiveId` 幂等、终态回调 404 由 cloud-controller 既有口径视为停止重试；无需新增/修改模型、服务、路由或迁移；`cloudcontainers` 只读镜像未显式声明新字段（`strict:false` 容忍，本需求不读取该内部字段）。 |
| `servers/admin-api` | 零改动 | 不参与云容器巡检、归档回调或列表状态核对；计费/退款/账单接口与口径不变。 |
| `servers/controller-api` | 零改动 | 不参与 cloud-controller 内部状态机与归档链路；控制器连接/会话协议不变。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 工作容器协议、环境变量与运行期行为无变更。 |
| `packages/observability` 与各运行时 `src/observability/**` | 零改动 | 不新增日志字段字典/脱敏规则（禁止手改 vendored 副本）；新增日志使用既有 pino 原生签名与字段。 |

### 3.3 frontend

#### 3.3.1 agent-web

零代码改动。理由：本次无任何 GraphQL/REST 契约变更，无页面、字段、文案、视觉样式或交互变化（PRD §3.4「没有新的页面交互，所有页面与现有操作流程逐字保持零回归」）；`docs/engineering/ui-ux-standards.md` 无适用改动。受影响的云容器列表/详情与云存储列表仅因后端稳定性提升而受益，展示口径不变。回归命令：

```bash
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
```

#### 3.3.2 admin-web

零代码改动：管理后台不涉及云容器巡检/归档回调/列表核对；契约与生成物无变化。回归：`pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test`（按 CI 常规）。

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/cloud-controller/src/migrations/005-cloudcontainers-inspection-indexes.ts` + `src/index.ts` 注册 | 新增 / 修改 | 幂等建索引迁移（5 个固定名复合/部分索引）；启动在既有 001~004 之后执行；仅 `createIndex`，不改文档、不回填、不改集合结构；失败由既有 runner 吞错记录并在下次启动重试（索引缺失不影响读写正确性，仅影响扫描效率）。 |
| `servers/cloud-controller/src/models/cloud-container.ts` | 修改 | 新字段默认值 + 5 索引声明（开发/test autoIndex 与迁移定义一致）；既有索引保留不重建。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**`、`servers/cloud-controller/src/config/index.ts` | 零改动 | 无新服务/端口/Volume/Secret/环境变量/依赖；无需 `aspire publish` 产物更新。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；仅发布 `cloud-controller`；无数据回填/回滚脚本；无 Secret/环境变量变更。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261222-feat-cloud-controller-scan-and-callback-stability.md` | 新增（本文件） | 本实现方案；随 PR #869 提交。 |
| `docs/engineering/plan/20261222-feat-cloud-controller-scan-and-callback-stability-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability-support.ts` | 新增 | 夹具/helper：复用 `tests/api/src/agent-api/cloud-container-lifecycle-reliability-support.ts` 的 `getDb`/`waitFor`/`oid`/`readIndexes`/`seedCloudStorage`/`postCloudController`/`deleteCloudControllerContainer` 与 `cloud-host-list-query-performance-support.ts` 的 `HAS_MONGO` 等；新增 `seedInspectionContainer(db, overrides)`（含 `connectedAt`/`storagePvcName`/`storageWorkspaceId`/`storageArchiveId`/`storageArchiveStartedAt`/`FinishedAt`/`UsageBytes`/`Failure`/`storageArchiveSkipped`/`storageArchiveCallbackDeliveredAt` 等完整字段与显式 `createdAt`/`updatedAt`）、`readContainer(db,id)`、`readStorage(db,id)`、`cleanupInspectionFixtures(db, ids)`（按 id/唯一名称前缀清理 `cloudcontainers`/`cloudstorages` 与容器 Job）。 |
| `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` | 新增 | 按 API spec 落地 `API-SCS1~9`；不得以修改既有用例替代。 |
| 既有 API 回归（`tests/api/src/cloud-controller/*.test.ts`、`tests/api/src/agent-api/cloud-host*.test.ts`、`cloud-storage*.test.ts`、`schema-index-invariants.test.ts` 等） | 回归 | 不改变既有断言语义；确认索引新增不影响既有索引不变量断言；确认内部 REST 契约回归。 |
| 后端单测全量 | 执行 | `cloud-controller` 全量 Vitest + build；`agent-api`/`admin-api`/`controller-api` 全量测试、`packages/agent-controller` 测试（应零改动全绿）；`no-console` 守卫（含迁移）通过。 |
| 前端回归 | 零新增测试 | 执行 L1 `graphql:check`/`build` 与既有 L2 `test:unit`（无 UI 变更不新增组件测试）。 |
| L4 E2E 回归 | 零新增用例 | 既有云容器/云存储核心路径与 `@smoke` 精选回归（`tests/e2e/src/cloud-host*.spec.ts`、`cloud-storage*.spec.ts`），与 API 套件串行执行、禁止并行同一套服务。 |
| 领域模型复核 | 修改（仅如发现偏差） | 复核上游已同步的 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md`；实现期以代码为准，如字段名/索引名/条件/CAS 口径与文档不一致则回写并在 PR 说明。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **模型/索引/迁移切片**：先写 `models/cloud-container.test.ts` 与 `migrations/005-cloudcontainers-inspection-indexes.test.ts`（字段默认值、5 索引键与部分过滤、幂等建索引、不改文档、pino 日志），再改模型、写迁移并在 `index.ts` 注册。
2. **Repository 契约切片**：先写 `repositories/container-repository.test.ts`（空集合短路 / 单侧空 / 非法 ObjectId / 候选边界 / 未送达边界 / CAS 条件；Mongo + InMemory 双实现同断言），再实现仓储接口与两实现；确认既有仓储调用方编译通过。
3. **巡检单飞与按需扫描切片**：先写 `status-sync.test.ts` 新增用例（重叠跳过、异常释放、无 `findAll`、按状态查询、孤儿识别含终态、终态残留仅活跃引用、`listJobs` 空短路、`checked` 口径）与 `workload-dispatcher.test.ts` 看门狗用例，再改 `status-sync.ts` / `workload-dispatcher.ts`。
4. **归档巡检拆分与送达持久化切片**：先写 `storage-service.test.ts` 新增用例（三类独立 limit / 候选对齐 / 未连接与跳过不饥饿 / 已送达不重投 / 新归档重置标记 / 成功失败超时写标记 / 旧 archiveId 迟到拒绝 / 模拟重启不重复通知 / 活跃容器与进行中归档查询无 `findAll`），再改 `storage/shared.ts` → `container-archive.ts` → `inspector.ts` → `pvc-manager.ts` / `storage-operation.ts`；全程既有归档/用量/清理/恢复/操作单用例 GREEN。
5. **列表单次 listJobs 切片**：先写 `container-service.test.ts` 列表用例（一次 `listJobs`、零 `getJob`、全终态不调用、creating 宽限、状态回写、错误传播），再改 `ContainerService.list()`。
6. **删除 404 幂等切片**：先写 `k8s-client.test.ts`（RealK8sClient 404/非 404）、`k8s-job-manager.test.ts`（不重试不回退）与 `container-service.test.ts`（销毁后继续并触发归档/失败分支保留），再改 `RealK8sClient.deleteJob()`。
7. **L3 API 切片**：按独立 spec 编写 `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` + support（可先 RED），启动 Aspire 后按真实可观察行为修复实现，不放宽断言；串行跑新增与既有 `tests/api` 回归。
8. **收口切片**：跑全量后端 build/test（按各项目现有脚本）、前端 L1/L2 回归、L4 精选回归（串行）；复核领域模型并勾选验收 checklist。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `40-云资源与Harness`（CloudContainer 聚合 / 容器运行时实例） | `CloudContainer` 追加 `storageArchiveCallbackDeliveredAt` 持久化事实（属于当前归档尝试终态的回调送达状态）；`ContainerRepository` 以固定语义查询/条件写入封装读取与 CAS，调用方不感知 Mongo 细节；`StatusSyncService` / `WorkloadDispatcher` / `StorageService` / `ContainerService` 通过仓储读取对应状态切片；`K8sClient.deleteJob` 将「目标不存在」归一为幂等成功，与 PVC 删除口径一致。 | 不新增聚合或状态机；不改变 CloudContainer / CloudStorage 生命周期状态迁移、归属与权限；`storageArchiveCallbackDeliveredAt` 仅保存时间戳，不含凭据/请求载荷；「通知成功后再写标记」保证 at-least-once 不漏通知；CAS 以 `archiveId` + 归档终态/容器终态 + 未送达为前置条件，旧尝试迟到回调不得污染新尝试；新归档尝试进入 `pending` 必须同次 CAS 重置标记；`cloudstorageoperations.callbackDeliveredAt` 与容器级送达字段相互独立，不混用。 |
| `cloud-controller` 进程内协调 | 周期巡检防重入为进程内布尔状态（`try/finally` 释放），不持久化、不跨副本；`callbackDelivered` 进程内集合被移除，送达事实以 MongoDB 为唯一事实源；归档执行互斥/任务集合仍为进程内在途协调，不承担跨重启事实。 | 不引入 Redis/分布式锁/Outbox/新缓存；多副本并发重投由 at-least-once + `agent-api` 按 `archiveId` 幂等兜底；跳过轮次不新增 span。 |
| `30-控制器` / `50-会话与交互` / `70-模型网关` / `80-计费与计量` / 其它上下文与子项目 | 零领域变更：admin-api / agent-api / controller-api / agent-controller / 前端零代码改动；无新增领域事件、MQ、WebSocket、错误码、权限点或计费/退款规则。 | `K8sClient` 404 幂等仅影响资源清理收尾与归档触发条件，不改变状态机与计费口径；不扩大任何数据可见范围。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:check` + `tsc`/`build`）、L2 前端 unit/browser（本次零 UI 改动仅回归）、L3 后端 API 集成（独立 spec `20261222-feat-cloud-controller-scan-and-callback-stability-api-spec.md`，落地 `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts`）、L4 精简 E2E（既有云容器/云存储黄金路径回归）。精确查询次数、索引使用边界的空集合/非法输入、CAS 竞态条件、RealK8sClient 404 分类与 Watchdog 行为由单元测试锁定；L3 验证跨服务可观察事实（Mongo 索引/字段、巡检状态收敛、归档回调送达与不重投、列表回写、内部 REST 契约）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 模型/索引/迁移 | `T-CSS-MODEL1~3`：新字段默认 null、5 索引固定名/键/partialFilterExpression 合法、既有索引保留；`T-CSS-MIG1~3`：迁移 005 幂等 createIndex、不改文档、日志结构化 | `servers/cloud-controller/src/models/cloud-container.test.ts`、`servers/cloud-controller/src/migrations/005-cloudcontainers-inspection-indexes.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/models/cloud-container.test.ts src/migrations/005-cloudcontainers-inspection-indexes.test.ts` |
| 后端 unit | Repository 查询契约与 CAS | `T-CSS-REPO1~15`：状态查询空集合短路、Job 引用两侧/单侧/空集合/ObjectId 过滤/OR、活跃与进行中归档、三类归档查询边界与 limit、未送达排除空 archiveId/已送达、CAS 正常/已送达/旧 archiveId/非终态/空 archiveId 拒绝、新字段默认与重置；Mongo + InMemory 同断言 | `servers/cloud-controller/src/repositories/container-repository.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/repositories/container-repository.test.ts` |
| 后端 unit | 状态巡检防重入与按需扫描 | `T-CSS-SS1~10`：单飞重叠跳过与异常释放；`scanTimeouts`/`scanHeartbeats` 状态查询；`reconcile` 无 `findAll`、孤儿识别含终态、`creating` 宽限；`sweepTerminalJobs` `destroying` + 活跃引用定点回收、`listJobs` 空不查库；`checked`/`changed` 口径；watch disconnect 重连回归；`T-CSS-WD1~2`：看门狗仅查 `initializing` 且无 `findAll` | `servers/cloud-controller/src/services/status-sync.test.ts`、`workload-dispatcher.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/services/status-sync.test.ts src/services/workload-dispatcher.test.ts` |
| 后端 unit | 归档巡检拆分与送达持久化 | `T-CSS-AR1~10` / `T-CSS-INSP1~8`：三类独立批次上限与互不挤占；候选与 `maybeStartArchive` 入口对齐（connectedAt/storagePvcName/skipped）；未连接失败行不饥饿；已送达不重投；新归档（首次/失败重试/手动）重置送达；成功/失败/超时回调后 CAS 写入；旧 archiveId 迟到写失败；模拟重启不重复回调；活跃容器/进行中归档判断无 `findAll`；`mark` 失败告警日志字段；既有 `T-CC-AR*`/`T-CC-U1`/`T-CC-D1`/`T-CC-RS1`/`T-AR4`/`T-RS4`/`T-OP*`/`T-SKIP4b` 回归 | `servers/cloud-controller/src/services/storage-service.test.ts`（及可选 `services/storage/*.test.ts`） | `pnpm --dir servers/cloud-controller test -- run src/services/storage-service.test.ts` |
| 后端 unit | 列表单次 listJobs | `T-CSS-LIST1~7`：N 非终态仅 1 次 `listJobs`、零 `getJob`；全终态/空不调用；creating 不误判；failed/succeeded/Job 已回收回写；终态跳过；`listJobs` 异常传播；既有容器服务用例回归 | `servers/cloud-controller/src/services/container-service.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/services/container-service.test.ts` |
| 后端 unit | deleteJob 404 幂等与销毁归档 | `T-CSS-K8S1~3`：RealK8sClient 三种 404 形态归一成功、非 404 抛出、仅一次 API；`T-CSS-DEL1~4`：K8sJobManager 404 不重试不回退、非 404 重试回退回归；强制销毁 Job 已回收仍 `deletedJob:true`、无错误、不跳过归档；其他失败保留既有分支 | `servers/cloud-controller/src/services/k8s-client.test.ts`、`k8s-job-manager.test.ts`、`container-service.test.ts` | `pnpm --dir servers/cloud-controller test -- run src/services/k8s-client.test.ts src/services/k8s-job-manager.test.ts src/services/container-service.test.ts` |
| 后端全量回归 | cloud-controller 与其它服务 | cloud-controller 全量单测 + `build`；`no-console` 守卫（含 migrations）；agent-api / admin-api / controller-api 全量测试（零改动应全绿）；`packages/agent-controller` 测试 | 各服务 `src/**/*.test.ts` | `pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build`；`pnpm --dir servers/agent-api test`；`pnpm --dir servers/admin-api test`；`pnpm --dir servers/controller-api test`；`pnpm --dir packages/agent-controller test` |
| 前端 L1/L2 | 静态契约与既有回归 | 契约零改动 `graphql:check`/`build` 通过；既有 `agent-web` unit/browser 通过；`admin-web` build/test 回归（无新增 UI 断言） | `apps/agent-web/src/**`、`apps/admin-web/src/**` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test:unit`；`pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test` |
| L3 API 集成 | 跨服务可观察行为 | 独立 spec `API-SCS1~9`：索引/字段初始化、巡检按需范围与卡死 `destroying` 回收、归档候选过滤与无饥饿、未送达回调补发与已送达不重投、新归档重置送达标记、列表单次状态核对可观察行为、删除幂等与归档触发、内部 REST 契约回归（无新字段暴露） | `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` + `-support.ts` | `pnpm --dir tests/api test -- run src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` |
| L3 API 回归 | 既有套件 | `tests/api/src/cloud-controller/*.test.ts`、`cloud-host*.test.ts`、`cloud-storage*.test.ts`、`schema-index-invariants.test.ts` 等保持通过 | `tests/api/src/**` | `pnpm --dir tests/api test`（串行） |
| L4 E2E | 跨服务黄金路径回归 | 既有云容器/云存储核心路径（`cloud-host.spec.ts`、`cloud-host-readonly.spec.ts`、`cloud-storage.spec.ts` 等）与 `@smoke` 通过；不新增 UI 用例 | `tests/e2e/src/cloud-host*.spec.ts`、`cloud-storage*.spec.ts` | `pnpm --dir tests/e2e run test:smoke` 与相关 spec（与 API 串行，禁止并行） |

**回归底线**：既有 `storage-service.test.ts`（归档/恢复/清理/操作单/跳过标记）、`status-sync.test.ts`（超时/心跳/终态回收/reconcile/宽限）、`workload-dispatcher.test.ts`、`container-service.test.ts`（生命周期/钩子/secret/外部契约）、`k8s-job-manager.test.ts`（传播策略回退）及 `tests/api` / 前端回归必须保持通过；不得为通过而弱化幂等/回收/归档/权限断言。

**命令参考**：

```bash
# 单元测试（cloud-controller）
pnpm --dir servers/cloud-controller test
pnpm --dir servers/cloud-controller run build

# 指定文件定向回归
pnpm --dir servers/cloud-controller test -- run src/repositories/container-repository.test.ts \
  src/services/status-sync.test.ts src/services/storage-service.test.ts src/services/container-service.test.ts

# L3 API（仅 Aspire 编排；串行；禁止与 tests/e2e 并行同一套服务）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
CLOUD_CONTROLLER_URL=http://localhost:<port> \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<internal-api-token> \
API_URL=http://localhost:<agent-api-port>/graphql \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
pnpm --dir tests/api test -- run src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts
```

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射

| 集合 | 字段 / 索引 | 变动 | 约束/默认 | 读取/写入口径 |
|---|---|---|---|---|
| `cloudcontainers` | `storageArchiveCallbackDeliveredAt` | **新增字段** | `Date \| null`，默认 `null`；历史行缺省按 `null` 处理 | 仅 `cloud-controller` 写：新归档尝试进入 `pending` 时同次 CAS 置 `null`；容器级归档终态回调成功后以 CAS 写入当前时间；`findUndeliveredArchiveCallbacks` 读取 `null` 行；**不**在 `/internal/containers` 或 GraphQL 对外暴露 |
| `cloudcontainers` | 既有 `name` unique；`status`、`tenantId`、`workspaceId`、`hostId`、`storageId` 单列 | 保留不变 | 不删除/不重建 | 既有查询与唯一性依赖保持 |
| `cloudcontainers` | `cloud_container_host_created`：`{hostId:1, createdAt:-1}` | **新增** | 无 partialFilter | 按主机查看容器历史（索引声明 + 迁移） |
| `cloudcontainers` | `cloud_container_status_updated`：`{status:1, updatedAt:1}` | **新增** | 无 partialFilter | `findByStatuses` 及状态扫描（超时/心跳/卡死销毁/对账活跃容器/初始化看门狗） |
| `cloudcontainers` | `cloud_container_archive_inflight`：`{storageArchiveStatus:1, updatedAt:1}` | **新增** | `partialFilterExpression: { storageId: {$type:'string'}, storageArchiveStatus: {$in:['pending','running']} }` | 支撑 `findInflightArchives`（超时收口/重启续跑）；查询显式带同子集条件（裁决 C2） |
| `cloudcontainers` | `cloud_container_archive_start`：`{status:1, storageArchiveStatus:1, connectedAt:1}` | **新增** | `partialFilterExpression: { storageId: {$type:'string'}, connectedAt: {$type:'date'}, storagePvcName: {$type:'string'} }` | 支撑 `findArchiveStartCandidates`；排除无存储/未连接历史行；跳过标记通过查询 `$ne:true` 过滤（裁决 C2） |
| `cloudcontainers` | `cloud_container_archive_callback`：`{status:1, storageArchiveStatus:1, storageArchiveCallbackDeliveredAt:1}` | **新增** | `partialFilterExpression: { storageId: {$type:'string'}, storageArchiveStatus: {$in:['succeeded','failed']} }` | 支撑 `findUndeliveredArchiveCallbacks` 与送达 CAS；查询显式带同子集条件 |
| `cloudstorageoperations` | `callbackDeliveredAt` 与既有索引 | 无 | 不变 | 存储级操作单链路保持现状，与容器级字段独立 |
| `cloudcallbackoutbox` / `billingoutbox` / `cloudhosts` / `cloudstorages` / `cloudhostreconcile` 等 | 无字段/索引变更 | 无 | 无 | 既有语义保持 |
| `cloud_controller_migrations` | 新增一条执行记录 `005-cloudcontainers-inspection-indexes` | 由既有 runner 写入 | 仅账本记录 | 幂等重跑安全 |

### 6.2 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 代码/模型声明<br/>cloud-container.ts 新字段 + 5 索引<br/>migration 005 幂等建索引"] --> B["2. cloud-controller 启动<br/>mongoose.connect → runMigrations(001~005)<br/>→ BillingOutbox.syncIndexes → CallbackOutbox.syncIndexes"]
    B --> C["3. 启动恢复与调度<br/>restoreHarnessSecrets（保留 findAll，一次性）<br/>→ billingPublisher.start → callbackOutboxDispatcher.start → statusSync.start（15s 单飞巡检）"]
    C --> D["4. 运行期校验<br/>cloudcontainers 5 索引存在且定义一致<br/>历史行 storageArchiveCallbackDeliveredAt 按 null 处理；无数据回填"]
    D --> E["5. 回滚校验<br/>旧版本忽略新字段/新索引；迁移账本额外记录无害"]
```

1. **零字段回填**：`storageArchiveCallbackDeliveredAt` 新字段默认 `null`，不执行 `updateMany`/回填脚本；历史终态归档行升级后按未送达处理，首次巡检最多补发一次并写入送达时间，之后重启不再重复。
2. **索引创建**：模型声明 5 个固定索引（开发/test 由 autoIndex 辅助）；生产由 `runMigrations` 中包含的 `005-cloudcontainers-inspection-indexes` 显式 `createIndex` 建立（不依赖模型 `syncIndexes`，与 `003` 存储操作单迁移同口径）；索引定义幂等（同名同定义重复执行安全），不修改任何文档、不阻塞业务读写（大集合由 Mongo 后台构建）。
3. **迁移失败语义**：既有 runner 逐迁移吞错并记录 `migration-failed`，不写账本，下次启动重试；索引缺失不影响功能正确性（仅退化为集合扫描），需观察日志并确认启动后索引存在。
4. **巡检启动顺序**：`statusSync.start()` 在索引/回调 Outbox 索引与 secret 恢复之后启动；进程内防重入从首轮开始生效；`restoreHarnessSecrets()` 保持启动期一次性 `findAll()`（不在本次范围）。
5. **回滚幂等**：回滚至旧版 `cloud-controller` 时，新字段/5 索引与迁移账本记录 `005` 均无害（旧代码不读取字段、不删除索引、只按 001~004 检查账本，仍能正常启动）；无需回滚数据或删除索引（如需清理仅人工 `dropIndex`，不改变业务数据）。

## 7. 上线单

### 7.1 发布步骤（仅发布 `cloud-controller`；无契约/前端/其它服务顺序依赖）

1. **发布前准备**：
   - 备份 MongoDB（至少 `cloudcontainers` 集合；本次无数据回填，仅作审慎保护）；确认 MongoDB 可用且具备建索引权限（若大集合建索引耗时，可预先在维护窗口评估或由启动迁移后台构建）。
   - 确认待发布镜像包含 `servers/cloud-controller` 改动（模型/迁移 005/仓储/巡检/归档/list/deleteJob）；确认 `contracts/`、`apps/agent-web`、`apps/admin-web`、`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`packages/agent-controller`、`aspire/**`、`deploy/**` 零变更；确认无新增环境变量。
   - CI/本地通过：`cloud-controller` `test` + `build`；其它服务单测全绿；前端 L1 `graphql:check`/`build` + L2 `test:unit`；L3 新增 `API-SCS1~9` + 既有 `tests/api` 全量回归（串行）；L4 精选 E2E（与 API 串行）。确认既有 `agent-api` 归档回调接收端已在线且按 `archiveId` 幂等。
2. **部署 `cloud-controller` 新版本**：
   - 滚动重启 `cloud-controller` 实例；观察启动日志出现 `migration-completed`（`005-cloudcontainers-inspection-indexes`）与迁移/Outbox syncIndexes 无 fatal 错误；无新增配置校验失败。
   - 校验 MongoDB：`cloudcontainers` 存在 5 个命名索引且键/`partialFilterExpression` 与 §6.1 一致；既有 `name` 唯一索引与单列索引仍在；无业务文档被迁移改写（可选对比前后文档计数与样本）。
   - 验证周期巡检：观察约 1~2 分钟日志无 `inspection-tick-failed`；`status.sync.tick` span `checked` 明显收敛（不再随历史容器总数增长）；kill/重启进程后历史已送达归档结果不产生重复回调风暴（`agent-api` 归档回调请求量平稳）。
   - 验证列表与删除：调用 `GET /internal/containers` 返回字段与发布前一致（无 `storageArchiveCallbackDeliveredAt` 新字段暴露）；对已终态容器重复 `DELETE /internal/containers/:id` 返回 200 且无错误告警。
   - 验证归档送达：抽查历史 `storageArchiveStatus ∈ {succeeded, failed}` 且 `storageArchiveCallbackDeliveredAt=null` 的记录在巡检后补齐送达时间（若回调暂时失败保留 `null` 继续重试；目标 404 停止重试并写入送达时间记录告警）；`storageArchiveId` 非空校验正常。
3. **验收与归档**：串行执行 L3 新增 `API-SCS1~9` + `tests/api` 全量回归；执行前端 L1/L2 回归与相关 E2E 精选回归；观察 §7.3 指标无异常后更新验收记录；PR 按评审意见逐条处理。

### 7.2 回滚方案

| 阶段/场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| `cloud-controller` 发布后异常（巡检/归档/list/deleteJob 回归） | 回滚 `cloud-controller` 到上一版本镜像并滚动重启；无需回滚数据库（新字段/5 索引与迁移账本 `005` 对旧版本无害可保留）。旧版本恢复原有巡检/归档/删除行为（包括进程内回调去重），无数据回填需回退。 | 契约零变更、无其它服务联动；回滚后历史送达持久化事实被旧代码忽略，重启仍可能按旧行为补发（已知旧行为），不影响数据正确性；已写入的 `storageArchiveCallbackDeliveredAt` 对新旧版本均无害。 |
| 索引构建异常/耗时 | 不阻断功能正确性；可临时暂停发布观察，索引未建立时查询退化为扫描；确认 `migration-failed` 日志与 Mongo 索引构建状态，必要时在低峰期重跑迁移（重启即可，幂等）。 | 大集合建索引可能占用 IO；迁移只增索引不改数据，可安全中断后重试。 |
| 归档回调补发量突增/死循环 | 先核对 `storageArchiveCallbackDeliveredAt` 是否成功写入与 `archive_callback_mark_failed` 日志；如因 Mongo 异常写标记失败，修复 Mongo 后自动收敛；必要时回滚镜像。 | 通知为 at-least-once，接收方 `agent-api` 按 `archiveId` 幂等；不得先写标记再通知（避免漏通知）。 |
| Job 删除 404 幂等异常 | 回滚 `cloud-controller` 镜像；已删除 Job 无法回滚（Job 本已不存在，无额外资源影响）；云存储归档状态由既有 `prepareStorageArchive` 与回调/对账收敛。 | 仅改变「目标不存在」失败分类，非 404 错误行为不变；回滚后恢复既有重试/告警。 |
| 迁移账本 | 不删除 `cloud_controller_migrations` 中 `005-*` 记录；如需重新建立索引可手动删除对应索引后由新版本重启重跑迁移（幂等）。 | 不删除任何集合或既有索引。 |

### 7.3 监控告警

- **周期巡检（cloud-controller）**：既有 `status.sync.tick` span 的 `checked`/`changed`（`checked` 应只统计本轮实际检查范围并随状态规模而非历史总量变化）；日志 `inspection-tick-failed`（error）、`inspection-tick-skipped`（debug，慢轮次跳过计数）、各步骤失败事件 `scan-timeouts-failed`/`scan-heartbeats-failed`/`terminal-sweep-failed`/`workload-watchdog-failed`/`storage-archive-scan-failed`/`storage-operation-scan-failed`；告警建议：`inspection-tick-failed` 出现即关注；`inspection-tick-skipped` 持续升高说明单轮巡检耗时逼近/超过 15s，排查慢存储/上游/Mongo。
- **MongoDB 查询与索引**：`cloudcontainers` 上周期查询是否命中复合/部分索引（slow query / `explain` 为 `COLLSCAN` 告警）；5 个索引存在性巡检；索引构建失败日志 `migration-failed`。
- **归档回调（cloud-controller）**：既有 `archive_callback_failed`（error，暂时失败继续重试）、`archive_callback_dropped`（warn，目标 404 停止重试）、`archive_failed`（error）、`archive_succeeded`（info）；新增 `archive_callback_mark_failed`（warn，CAS 未写入/持久化异常，需关注）；`agent-api` 归档回调请求量在服务重启后不应出现历史级洪峰（回调风暴回归指标）；`cloudcontainers` 中 `storageArchiveStatus ∈ {succeeded, failed} AND storageArchiveCallbackDeliveredAt=null` 的存量趋势应逐步收敛（长期高位或只增不减告警）。
- **列表与删除**：`GET /internal/containers` 延迟与错误率较发布前应持平或下降，无因状态核对导致的 K8s API 调用量随容器数线性增长；`Failed to delete job`/`Failed to reclaim orphaned job` 日志中「Job 已是 404」类错误消失（仅保留真实失败）；`cloudcontainers` 终态残留任务回收量稳定/下降。
- **契约与前端回归**：GraphQL / 内部 REST 错误率与发布前基线一致；无新增字段/契约报错；`no-console` 守卫、migration 日志结构化、启动配置解析通过。

### 7.4 环境变量清单

| 变量 | 所属服务 | 必需性 | 默认值 | 说明 / 变更 |
|---|---|---|---|---|
| 新增环境变量 | — | **无** | — | 本次不新增任何环境变量、Secret、端口、频道、依赖包或 `VITE_*` |
| 新增 Secret | — | **无** | — | 无 |
| `MONGODB_URI`（既有） | cloud-controller | 必需 | — | 不变；用于新字段/索引迁移 005 与仓储查询 |
| `K8S_ENABLED`（既有） | cloud-controller | 可选 | `true` | 不变；本地/测试为 `false`（InMemory K8s） |
| `ARCHIVE_TIMEOUT_MS`（既有） | cloud-controller | 可选 | `1800000` | 不变；归档进行中超时收口阈值 |
| `AGENT_API_URL` / `ADMIN_API_URL`（既有） | cloud-controller | 可选 | 空 | 不变；未配置时既有回调不入队/告警语义保持 |
| `INTERNAL_API_TOKEN`（既有） | cloud-controller | 必需 | — | 不变；内部 REST 鉴权 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | — | 零改动 | — | 无部署拓扑/编排/镜像参数改动 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `servers/cloud-controller/src/repositories/container-repository.ts` 现有接口仅 `create`/`findById`/`findByName`/`findAll`/`update`/`addHarnessType`；`CloudContainerEntity` 无 `storageArchiveCallbackDeliveredAt`；`UpdateContainerOptions` 已有 `fromStatuses`/`requireNullFields`/`matchFields` CAS 能力。 | 按提案 §3.2.1 新增 8 个固定语义查询/写入方法并按裁决 C3 复用/补充 CAS；实体/输入/RawDoc/toEntity/InMemory 同步新字段；`findAll()` 保留给既有完整读取入口。 |
| F2 | `models/cloud-container.ts` 仅有字段级 `index:true`（`status`/`tenantId`/`workspaceId`/`hostId`/`storageId`）与 `name` unique，无显式命名复合/部分索引；启动仅对 `BillingOutbox` 与 `CallbackOutbox` 调 `syncIndexes()`，未对 `CloudContainer` 调 `syncIndexes()`；迁移仅 `001~004`，其中 `003` 使用显式 `createIndex` 幂等建索引。 | 新增模型索引声明 + 迁移 `005` 显式 `createIndex`（不依赖 `syncIndexes`），在 `index.ts` 注册；保留既有索引；无数据回填。 |
| F3 | `services/status-sync.ts` `runInspectionTick` 无防重入；`reconcile`/`sweepTerminalJobs`/`scanTimeouts`/`scanHeartbeats` 均调用 `repo.findAll()` 后内存过滤；`sweepTerminalJobs` 对 `destroying` 无论 Job 是否存在都迁移，对 `exited`/`failed` 仅在 `byContainerId ?? byName` 命中时回收；`checked` 通过 `countChecked` 按 id 去重；`reconcile` 的孤儿识别依赖全量 `knownIds`。 | 按提案 §3.2.1/§3.2.3 改为状态/引用查询；`sweepTerminalJobs` 的 `checked` 只计 `destroying` 与活跃引用命中的 `exited`/`failed`；`reconcile` 孤儿 `knownIds` 由活跃记录 + `findExistingJobReferences(jobContainerIds, [])` 组成，避免终态记录被误判孤儿；单步吞错语义保留。 |
| F4 | `services/storage/shared.ts` `StorageRuntimeState.callbackDelivered: Set<string>`；`inspector.reconcileArchives` 一次 `findAll()` 混合处理待启动/进行中/终态回调；`container-archive` 成功/失败与 `inspector.timeoutArchive` 回调后 `callbackDelivered.add`；`shared.findInflightArchive`、`pvc-manager.hasActiveContainer`、`storage-operation.hasActiveContainer` 均用 `findAll()`。 | 按提案 §3.2.1/§4.1 移除集合、拆分三类查询与独立批次上限、候选对齐 `maybeStartArchive()` 入口（现有 `maybeStartArchive` 检查 `storageId`/`storagePvcName`/`storageArchiveSkipped`/`connectedAt`/archiveStatus）；回调送达改持久化 CAS；`timeoutArchive` 同样需写标记（原代码只 add 集合）。 |
| F5 | `container-service.ts` `list()` 对每条非终态记录调用 `jobManager.getJob(record.name)`（N+1）；`restoreHarnessSecrets()` 使用 `repo.findAll()`；`finalizeTerminal`/`destroy`/`reclaimResidualJob` 在 `deletedJob`/`deletion==='deleted'` 时触发 `prepareStorageArchive`。 | 仅改 `list()` 为懒加载一次 `jobManager.listJobs()` + `containerId`/`name` 双索引；`restoreHarnessSecrets()` 保持不动；销毁归档触发条件依赖 deleteJob 成功，F6 修复后 Job 已回收场景自然放行。 |
| F6 | `k8s-client.ts` `RealK8sClient.deletePersistentVolumeClaim` 已用 `isNotFound(err)` 幂等返回；`RealK8sClient.deleteJob` 直接调用 `batchApi.deleteNamespacedJob` 无 catch；`InMemoryK8sClient.deleteJob` 缺失 Job 时仅无副作用返回；`K8sJobManager.deleteJob` 默认 `Foreground`、失败重试 3 次后回退 `Background`。 | 仅给 `RealK8sClient.deleteJob` 增加 `isNotFound` 幂等返回；`K8sJobManager` 与 InMemory 保持；补单测锁定 404 三类错误形态与不重试语义。 |
| F7 | `routes/internal-api.ts` `mapContainer` 显式列出响应字段（未含新字段），`GET /internal/containers` 调用 `containerService.list()`；`POST /internal/containers/:id/archive` 调 `storageService.startArchive`；`DELETE /internal/containers/:id` 调 `containerService.destroy`。 | 路由零改动，新增字段不暴露；API 测试可经这些内部端点验证列表回写、新归档重置标记与删除幂等。 |
| F8 | `services/storage/container-archive.ts` `maybeStartArchive` 对 `storageArchiveStatus === null` 或 `'failed'` 均允许启动 `pending`，`startArchive` 对非 pending/running 的任意终态（含 succeeded/failed/null）允许启动；`inspector` 原逻辑只对 `archiveStatus===null` 自动补启动、对 `succeeded/failed` 走补发回调。 | 与提案一致：候选查询只取 `storageArchiveStatus=null`（自动补启动），`failed` 的手动重试走 `startArchive`、自动重试不改变既有行为；两者进入 `pending` 时都重置 `storageArchiveCallbackDeliveredAt`，避免旧送达标记拦截新尝试。 |
| F9 | 领域模型 `01-聚合与实体.md` 已声明 `storageArchiveCallbackDeliveredAt`、5 索引与送达 CAS 不变量；`00-上下文概览.md` 已同步巡检/归档/列表/deleteJob 口径；无新增上下文/聚合/状态机/权限。 | 本计划实现严格对齐上述事实；如实现中发现偏差（如字段/索引名、CAS 条件细节）按 `common-rules.md` 以代码为准回写领域模型并在 PR 说明。 |

### 8.2 计划期裁决（落实上游审核「待确认事项」与实现细节）

| 编号 | 裁决 | 原因 / 依据 |
|---|---|---|
| **C1** | `findExistingJobReferences(containerIds, names)`：先对 `containerIds` 过滤合法 ObjectId（`mongoose.isValidObjectId`）并去重，对 `names` 过滤空字符串并去重；**仅当两个有效集合都为空时短路返回 `[]` 且不发起数据库查询**；仅一侧为空时只生成另一侧过滤分支（不构造空 `$in: []`）；两侧均非空时使用 `$or: [{_id:{$in:validIds}}, {name:{$in:uniqueNames}}]`。InMemory 实现同语义（id 匹配或 name 匹配）。 | 落实上游审核待确认事项 1；避免单侧为空被误短路遗漏「仅有 name 无 containerId 标签」的 Job，同时防止非法 ObjectId 触发 CastError。 |
| **C2** | 三个归档部分索引对应查询过滤器必须显式包含 `partialFilterExpression` 子集条件：`findInflightArchives` 带 `storageId: {$type:'string', $ne:''}` + `storageArchiveStatus: {$in:['pending','running']}`；`findArchiveStartCandidates` 带 `storageId: {$type:'string', $ne:''}` + `connectedAt: {$type:'date'}` + `storagePvcName: {$type:'string', $ne:''}` + `status: {$in:['exited','failed']}` + `storageArchiveStatus: null` + `storageArchiveSkipped: {$ne:true}`；`findUndeliveredArchiveCallbacks` 带 `storageId: {$type:'string', $ne:''}` + `storageArchiveStatus: {$in:['succeeded','failed']}` + 其余条件。本次**不**将 `storageArchiveSkipped` 追加到 `cloud_container_archive_start` 索引键；被跳过的记录由查询 `$ne:true` 排除，不占批次。 | 落实上游审核待确认事项 2；保证查询优化器可命中部分索引；`storageArchiveSkipped:true` 属极低频分支，若后续高频再评估纳入索引键，避免当前无依据扩索引。 |
| **C3** | `markArchiveCallbackDelivered(containerId, archiveId, at)`：`archiveId` 为 `null`/`undefined`/空白时直接返回 `false` 不写库；否则精确匹配 `_id = containerId`（合法 ObjectId）、`status ∈ {exited, failed}`、`storageArchiveStatus ∈ {succeeded, failed}`、`storageArchiveCallbackDeliveredAt: null`、`storageArchiveId = archiveId`，命中才 `$set storageArchiveCallbackDeliveredAt: at`（并随 Mongoose timestamps 更新 `updatedAt`）返回 `true`，否则 `false`。仅在回调通知返回成功（含目标 404 按现有口径停止重试返回 `delivered=true`）后写入；写入失败/未命中仅告警不回滚回调事实；`storageArchiveCallbackDeliveredAt` 不进入对外响应投影。 | 落实上游审核待确认事项 3；与 `findUndeliveredArchiveCallbacks` 要求 `storageArchiveId` 非空一致；防止空 `archiveId` 旧回调误匹配新尝试；CAS 同时校验容器终态避免异常行写入。 |
| **C4** | 归档巡检三类查询统一默认批次上限 `ARCHIVE_RECONCILE_BATCH_SIZE = 50`（导出常量，不新增环境变量），三者各自独立 limit 且互不共享配额；排序统一 `updatedAt: 1, _id: 1`（最旧优先，保证无饥饿且测试确定）；`reconcileArchives` 的 `retried`/`failed`/`recalled` 计数口径保持：启动候选成功计 `retried`、续跑计 `retried`、超时失败计 `failed`、补发回调成功计 `recalled`（CAS 未更新只告警不改计数）。 | 提案 §3.2.1/§5.2 要求独立批次上限与防饥饿；参考 `storage-operation-repository` 既有 50 批次口径；不引入新配置以保持上线零 env 变更。 |
| **C5** | 巡检单飞范围覆盖整轮 `runInspectionTick`（所有状态扫描 + watchdog + 归档/操作单巡检），用 `try/finally` 释放；跳过轮次记 `debug` 日志 `{component:'status-sync', event:'inspection-tick-skipped'}`、不开新 span、不排队。`handleWatchDisconnect` 触发的 `reconcile` 是事件驱动路径，不纳入周期单飞，仍可执行（其 `sweepTerminalJobs` 与周期轮次共享同一仓储 CAS，不产生错误状态）。 | 提案 §3.2.3 明确「同一时刻至多一轮周期巡检」与低频日志/无新 span；watch 断连重连需及时对账，不应因巡检慢轮次被长期阻塞。 |
| **C6** | `ContainerService.list()`：仅当 `records` 存在至少一条非终态记录时懒加载一次 `jobManager.listJobs()`；按 `job.containerId` 与 `job.name` 建立双索引，匹配顺序 `byContainerId.get(record.id) ?? byName.get(record.name)` 与原 `getJob(record.name)` 语义兼容；终态记录不查 Job、不改写；空列表/全终态不触发 `listJobs()`；`listJobs()` 失败向上抛出保持既有错误语义；保留 `creating` 缺失 Job 不判失败的宽限。 | 提案 §3.2.3/§5.1；PRD 功能点 3 验收标准。 |
| **C7** | `deleteJob` 的 404 归一仅放在 `RealK8sClient.deleteJob`（复用 `isNotFound` 判定 `code/statusCode/response.statusCode === 404`），`K8sJobManager` 与 `InMemoryK8sClient` 不改；非 404 错误保持原有 3 次重试与 `Foreground→Background` 回退；`container-service` 的销毁/回收分支不改判定，因客户端返回成功即可自然触发归档。 | 提案 §3.2.2/§5.1；与 `deletePersistentVolumeClaim` 口径对齐，所有调用方一致受益。 |
| **C8** | 索引落地采用「模型声明 + 迁移 `005-cloudcontainers-inspection-indexes` 显式幂等 `createIndex`」双保证；迁移只建索引不改文档；保留既有字段级/唯一索引；不调用 `CloudContainer.syncIndexes()`、不新增环境变量/依赖；迁移在 `runMigrations` 中紧接 004 执行。 | 提案 §4.1/§5.1；与 `003` 迁移及领域模型声明一致；保证生产（`autoIndex=false` 可能性）与开发环境索引均存在。 |

## 9. 验收 checklist

### 9.1 契约与范围
- [ ] `contracts/**` 零改动；GraphQL / 内部 REST（含 `/internal/containers` 响应字段投影）/ WebSocket / 错误码 / 状态机 / 权限 / 计费口径零变更。
- [ ] `storageArchiveCallbackDeliveredAt` **未**出现在 `/internal/containers`、GraphQL 或任何对外响应中。
- [ ] `agent-api` / `admin-api` / `controller-api` / `agent-controller`、`apps/agent-web` / `apps/admin-web`、`aspire/**`、`deploy/**` 零改动；无新增环境变量/Secret/依赖。

### 9.2 数据模型与迁移
- [ ] `cloudcontainers` 模型声明 `storageArchiveCallbackDeliveredAt`（默认 `null`）与 5 个命名索引（键、`partialFilterExpression` 合法且与提案 §4.1 一致），既有索引保留。
- [ ] 迁移 `005-cloudcontainers-inspection-indexes` 幂等、仅建索引不改文档、pino 结构化日志、无 `console`；已注册到 `src/index.ts` 启动迁移列表且在 004 之后执行。
- [ ] 零数据回填；历史行缺失新字段按 `null` 处理并在首次补发后收敛。

### 9.3 后端实现
- [ ] `ContainerRepository` 全部新方法在 Mongo 与 InMemory 实现同语义；空集合/单侧空/非法 ObjectId/OR/排序/limit/CAS 条件均经单测锁定（`T-CSS-REPO*`）。
- [ ] `StatusSyncService` 单飞防重入生效且异常必释放；`scanTimeouts`/`scanHeartbeats`/`reconcile`/`sweepTerminalJobs` 与 `WorkloadDispatcher.onWatchdog` 周期路径无 `findAll()`；`sweepTerminalJobs` 仅处理 `destroying` 与本轮活跃 Job 命中的 `exited`/`failed`，`listJobs()` 为空不查库；`checked` 口径符合提案 §3.2.3。
- [ ] `StorageService` 三类归档查询独立批次（50）且互不挤占；候选与 `maybeStartArchive()` 入口对齐（`connectedAt`/`storagePvcName`/未跳过）；新归档进入 `pending` 同次 CAS 重置 `storageArchiveCallbackDeliveredAt=null`；成功/失败/超时回调后 CAS 写入送达时间；旧 `archiveId` 迟到回调写失败；进程内 `callbackDelivered` 集合已移除；重启后已送达历史不重复核对/通知；活跃容器/进行中归档判断无 `findAll()`。
- [ ] `ContainerService.list()` 非终态 N 台仅一次 `listJobs()`、零 `getJob()`；全终态不调用 K8s；`creating` 宽限与状态回写/错误传播语义保持；`restoreHarnessSecrets()` 保持不动。
- [ ] `RealK8sClient.deleteJob()` 404 幂等成功，`K8sJobManager` 不重试/不回退传播策略/不产生错误告警；销毁收尾继续并触发云存储自动归档；非 404 错误保持既有重试与告警。

### 9.4 测试与文档
- [ ] 计划 §5 后端单元测试全部 RED→GREEN 落地并通过；`cloud-controller` `test` + `build` 通过；其它服务全量单测通过（零改动）；`no-console` 守卫通过。
- [ ] 独立 API spec `20261222-feat-cloud-controller-scan-and-callback-stability-api-spec.md` 与 `tests/api/src/cloud-controller/cloud-controller-scan-and-callback-stability.test.ts` 落地，`API-SCS1~9` 全部通过；既有 `tests/api` 回归通过（与 E2E 串行）。
- [ ] 前端 L1 `graphql:check`/`build` + L2 `test:unit` 与既有 L4 精选 E2E 回归通过。
- [ ] 领域模型 `00-上下文概览.md` / `01-聚合与实体.md` 复核一致（如有偏差已回写并在 PR 说明）。
- [ ] 本计划与 API spec 随 PR #869 提交；PR 描述列出领域模型文档与零契约/零前端/零 env 变更结论；评审意见逐条处理。

### 9.5 上线与观察
- [ ] 发布前备份 `cloudcontainers`；发布后确认 `005` 迁移完成、5 索引存在且既有索引保留。
- [ ] 启动与运行日志无 `inspection-tick-failed` / `migration-failed`；`inspection-tick-skipped` 不持续升高；`status.sync.tick` 的 `checked` 不随历史总量膨胀。
- [ ] 重启后无历史归档回调风暴；`storageArchiveCallbackDeliveredAt` 未送达存量逐步收敛；`archive_callback_mark_failed` 无持续告警。
- [ ] `GET /internal/containers` 延迟/契约稳定、无 `storageArchiveCallbackDeliveredAt` 泄露；`DELETE` 目标已回收不再产生 `Failed to delete job` 错误与无效重试；销毁后云存储归档正常触发。
- [ ] 回滚方案（§7.2）已确认无需数据回滚；回滚仅换回旧镜像且新字段/索引无害。
