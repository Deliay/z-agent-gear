---
description: 云容器列表查询性能、规格价格展示与运行期模型下发扇出优化（Issue #846）后端 API 集成测试 spec——范围、环境、数据准备、API-CHLP1~15 用例清单与断言、失败判定与执行纪律；覆盖 myCloudHosts/cloudHost/Controller.cloudHost 批量字段与活动会话聚合 ObjectId/作用域、workloadInstalling 非 STARTING 短路、字段降级与旧目录兼容、多租户/工作区隔离、规格报价 Redis L2 命中/键 TTL 值/跨用户复用/余额实时、模型下发同工作区与跨工作区隔离/轮次更新/失败隔离、云存储 archive/restore/fork 写后返回与失败回滚、索引与重复声明清理
type: Permanent
---

# 云容器列表查询性能与模型下发扇出优化 - API 集成测试 Spec（spec-cloud-host-list-query-performance-api）

**功能名称**：云容器列表查询性能与模型下发扇出优化（Issue #846）
**关联 PRD**：[[../../product/draft/20261220-cloud-host-list-query-performance.md]]
**关联实现计划**：[[20261220-feat-cloud-host-list-query-performance.md]]
**关联技术提案**：[[../proposals/20261220-feat-cloud-host-list-query-performance.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-20
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261220-cloud-host-list-query-performance`
**主 PR**：[Deliay/z-agent-gear#859](https://github.com/Deliay/z-agent-gear/pull/859)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`70-模型网关/00-上下文概览.md`、`80-计费与计量/00-上下文概览.md` 与 `contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`contracts/agent-session.graphql`。

> 本 spec 是 [[20261220-feat-cloud-host-list-query-performance.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/cloud-host-list-query-performance.test.ts` 落地 `API-CHLP1~15`，夹具与 helper 收敛在 `tests/api/src/agent-api/cloud-host-list-query-performance-support.ts`。
> 契约口径以 `contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql` 与技术提案 §3（API 契约设计）/ §4（数据模型）/ §5（核心流程）为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/support/front-users.ts`（`createFrontUser`、`agentApiBaseUrl`）、`tests/api/src/agent-api/funding.ts`（`fundFrontUser`）、`tests/api/src/support/workspace-fixtures.ts`（`personalGlobalWorkspaceId`）、`tests/api/src/agent-api/cloud-storage-archive-optimization.test.ts`（归档/复原回调投递与 `cloudstorageoperations` 收口样板）、`tests/api/src/agent-api/model-config-push.test.ts` / `mock-server.ts`（mock 模型服务 + `createProvider` 触发租户级下发）、`tests/api/src/cloud-controller/internal-api.test.ts`（`POST /internal/containers` harness 容器创建与 `cloudcontainersecrets` 夹具）；只新增本需求夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 云容器列表完整字段、N 台批量、排序/软删/空值降级 | GraphQL `myCloudHosts { ...CloudHostFields }`；MongoDB `cloudhosts`/`workingdirectories`/`controllerworkspaces`/`cloudstorages`/`cloudcontainers` | API-CHLP1、4、6 |
| 活动会话数聚合口径与跨工作区/租户隔离、ObjectId 匹配 | GraphQL `myCloudHosts`、`cloudHost(id)`、`controllers { cloudHost { activeSessionCount } }`；MongoDB `sessions` | API-CHLP2 |
| `workloadInstalling` 仅 `STARTING` 短路且取最新初始化容器 | GraphQL `cloudHost(id)` / `myCloudHosts`；MongoDB `cloudcontainers` | API-CHLP3 |
| 鉴权、多租户/工作区可见性、团队工作区、软删语义与 `Controller.cloudHost` 一致性 | GraphQL `myCloudHosts`/`cloudHost`/`controllers`；团队工作区 `x-workspace-id` 上下文；MongoDB 工作区/成员夹具 | API-CHLP5、6 |
| 规格报价缓存键/TTL/值、Redis L2 命中、跨用户安全复用、多规格、余额实时与不可见规格拒绝 | GraphQL `cloudHostSpecs`、`cloudHost(id) { spec { hourlyCredits } }`、`cloudHostSpecBillingQuote`；Redis `cloud-host-spec-quote:*`；MongoDB `cloudhostspecs`/`billingaccounts` | API-CHLP7、8 |
| 模型清单下发同工作区复用、逐台送达、失败隔离、跨工作区/租户隔离、连续两轮最新清单、缺失标识跳过 | GraphQL 模型/供应商变更 mutation（租户级触发）；cloud-controller `cloudcontainersecrets.modelProviders`；MongoDB `cloudhosts`/`cloudcontainers`/`cloudworkloads` | API-CHLP9、10、11 |
| 云存储 archive/restore/fork 写后返回、回调收敛、列表/摘要回归、失败/状态冲突/回滚 | GraphQL `archiveCloudStorage`、`restoreCloudStorageToArchive`、`forkCloudStorage`、`cloudStorage`/`cloudStorages`；agent-api 内部回调端点；MongoDB `cloudstorages`/`cloudstorageoperations` | API-CHLP12、13 |
| 索引迁移运行结果、重复 `{controllerId:1}` 声明清理与既有索引保留 | MongoDB `cloudhosts`/`cloudstorages` `listIndexes` | API-CHLP14 |
| 既有契约字段/别名/错误文案与回归边界 | GraphQL 上述查询与 `cloudHostStopImpact`/`cloudHostBillingQuote` | API-CHLP15 |

### 1.2 不在本 spec 范围

- **查询次数/HTTP 次数精确计数**：`myCloudHosts` 的 DB 查询次数与 N 解耦、`getSpecQuote` 上游调用次数与 N 解耦、`Session.find` 合并为一次 `$in`、`ModelProvision` 只计算一次等，由后端单测 `T-CHLP-AGG*`/`CACHE*`/`PUSH*`/`LOAD*`/`REST*` 在 mock 层精确断言；本 spec 只验证跨服务可观察结果（字段正确性、Redis 缓存键/TTL/复用、`cloudcontainersecrets` 送达内容、索引形态）。
- **缓存失败分支与 Redis 宕机**：上游计费失败不缓存、Redis 读写/解析异常降级、L1 有界淘汰/TTL 过期、single-flight 并发合并由 `cloud-host-spec-quote-cache.test.ts` 单测覆盖；本 spec 不停止 admin-api/Redis 制造故障。
- **前端 UI/布局/文案/交互**：本次零 UI 改动，无新增 L2/L4 UI 用例；仅既有回归。
- **迁移重复执行幂等、默认名索引替换、非默认名冲突**：由 `049-cloud-host-cloud-storage-query-indexes.test.ts` 单测直接调用迁移 `run()` 覆盖；本 spec 仅断言运行期最终索引形态。
- **`CloudStorageSummary.hourlyCredits`（`getStorageQuote`）缓存**：按计划期裁决 C1 不在本 Issue 范围，本 spec 不新增其缓存断言（仅回归现有存储摘要字段）。
- **真实 K8s/真实 worker/真实 Agent/真实仓库/GitHub**：容器与工作负载使用 cloud-controller `K8S_ENABLED=false` InMemory K8s + Mongo repositories；模型下发利用离线容器仍持久化 `modelProviders` 的可观察事实；不等待真实 worker ack。
- **性能墙钟 SLA 压测**：不设 `RUN_SLOW` 慢用例；N=30 仅验证正确性与可完成性。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# ports 以 aspire describe agent-api / cloud-controller 为准
API_URL=http://localhost:<agent-api-port>/graphql \
CLOUD_CONTROLLER_URL=http://localhost:<cloud-controller-port> \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<internal-api-token> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/cloud-host-list-query-performance.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 每个用例独立用户（`createFrontUser`）、独立云容器/控制器/容器/存储/规格夹具（带唯一后缀；Redis 缓存键使用全局唯一规格三元组避免与其它用例/前序运行冲突）；禁止跨用例共享可变状态；承接流程（创建→回调→复原/fork；模型变更→轮询送达→再变更）在单用例内完成。
- 真实 Agent 不参与；云存储操作经 cloud-controller InMemory K8s 接口，归档/复原回调由测试按既有 `cloud-storage-archive-optimization.test.ts` 方式投递至 agent-api 内部端点；模型下发容器使用 cloud-controller 内部 REST 创建（`status=connecting` 即返回 `delivered:false, reason:'offline'` 但已落库 `cloudcontainersecrets.modelProviders`）。
- 模型变更触发使用**租户级** GraphQL mutation（`toggleModel`/`createCustomModel` 等），不调用全局 `/internal/model-config/refresh`，避免影响共享环境中其他测试租户的云容器；轮询用 `waitFor` 至多 60s，禁止以固定短 sleep 作为通过条件。
- 用例结束清理创建的 Mongo 文档、Redis 键、cloud-controller 容器（`DELETE /internal/containers/:id`）、mock server 与 provider/规格夹具；清理失败不影响断言但需输出可读上下文。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户、agent-api 内部回调端点（archives/restores）鉴权、models 相关内部路径复用 |
| `MONGODB_URI` | **核心用例必需** | 直读/直写 `cloudhosts`/`sessions`/`workingdirectories`/`controllerworkspaces`/`cloudstorages`/`cloudcontainers`/`cloudhostspecs`/`cloudcontainersecrets`/`cloudworkloads`/`workspaces` 夹具与索引断言；缺失时依赖用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | API-CHLP7/8 必需 | 预置/读取 `cloud-host-spec-quote:*` 缓存键、TTL 与值纯净性断言；缺失时相关用例显式 skip 并标注「(需 REDIS_URL)」 |
| `CLOUD_CONTROLLER_URL` | 模型下发/存储用例必需 | cloud-controller 基础地址（不带 `/graphql`/尾斜杠）：`POST/DELETE /internal/containers` 创建/清理 harness 容器 |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | 模型下发/存储用例必需 | cloud-controller 内部 REST Bearer token（与 Aspire `internal-api-token` 同源）；缺失时相关用例显式 skip 并标注 |
| `CLOUD_STORAGE_ENABLED` | 可选（默认 `true`） | 为 `'false'` 时存储相关用例 skip（与既有 `cloud-storage*.test.ts` 同口径） |
| `HARNESS_ENABLED` / `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` | 不需要 | 不通过 `createCloudHost` 创建真实 K8s 云容器/不调 admin GraphQL/不需要真实仓库；provider 创建复用既有 `createProvider` + mock server 样板（若环境缺少供应商所需的加密配置，相关模型下发用例显式 skip 并标注缺失变量，不静默假绿）；规格夹具直插 `cloudhostspecs`（模拟 admin-api 已有规格，不改 admin-api 数据契约） |
| 新增环境变量 | **无** | 实现不新增必需/可选 env；本 spec 不引入环境开关 |

### 2.3 helpers（置于 `cloud-host-list-query-performance-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `createFrontUser()` / `fundFrontUser()` / `personalGlobalWorkspaceId()`（复用） | 独立前台用户（personal 租户/全局工作区）、计费余额、个人全局工作区 id | 全部 |
| `gql` / `gqlRaw` / `gqlError`（复用/本地最小实现） | GraphQL POST；`gql` 断言无 errors；`gqlError` 返回 `{message, code, errors}`；`gqlRaw` 支持自定义 `x-workspace-id` 请求头 | 全部 |
| `getDb` / `connectMongoIfNeeded` / `closeMongo` / `oid` / `waitFor` / `sleep`（复用/本地） | Mongo 连接、ObjectId 构造、轮询收敛 | 全部 |
| `seedCloudHost(db, user, overrides)` | 按真实模型字段直插 `cloudhosts`：`_id/userId/tenantId/name/harnessKeys/status/controllerId/keyId/workingDirectoryId/workspaceId(legacy 同值)/resourceWorkspaceId/containerId/storageId/spec*/createdAt/updatedAt/deletedAt`，支持 `STARTING/RUNNING/STOPPED/FAILED`、软删、旧版无 spec、缺失目录/存储/容器 | API-CHLP1~6 |
| `seedWorkingDirectory(db, user, { id?, controllerId, path, legacyOnly? })` | canonical 插入 `workingdirectories`；`legacyOnly` 仅插旧集合 `controllerworkspaces`（同 `_id`），用于旧集合批量兼容 | API-CHLP1、4 |
| `seedCloudStorage(db, user, overrides)` / `seedCloudContainer(db, overrides)` | 直插 `cloudstorages`（含 `currentArchive`/`currentRestore`/状态/大小）与 `cloudcontainers`（`hostId/status/agentGearVersion/currentWorkloadName/createdAt`） | API-CHLP1、3、4、12~14 |
| `seedSession(db, user, overrides)` | 直插 `sessions`（`controllerId/status/userId/tenantId/workspaceId/externalSessionId/modelAccessMode`），支持同 `controllerId` 不同 `workspaceId`/`tenantId` 对照与 `ended` 对照 | API-CHLP2、9~11 |
| `seedCloudHostSpec(db, overrides)` / `deleteCloudHostSpec(db, id)` | 直插 `cloudhostspecs`（含唯一规格三元组、`whitelistEnabled/allowedTenantIds`；模拟已有规格目录）并清理 | API-CHLP7、8 |
| `redisSetWithTtl(key, value, ttlSeconds)` / `redisGet` / `redisTtl` / `redisDel`（新增，`ioredis`） | 预置/读取/断言 Redis 规格报价缓存键与 TTL、清理用例键 | API-CHLP7、8 |
| `createTeamWorkspaceFixture()` | 直插团队租户 + `global`/`normal` 工作区 + `tenantmembers`/`workspacemembers`（admin/developer/非成员与 `x-workspace-id` 访问），口径对齐 `workspace.test.ts` 既有夹具 | API-CHLP5 |
| `createHarnessContainer(cloudControllerBase, token, input)` / `deleteContainer` | 调 cloud-controller `POST /internal/containers`（`purpose:'harness'`，带 `hostId/refId/userId/tenantId/hostName/harnessTypes:['opencode']/containerApiKeyId/expiresAt/agentGearMinVersion/secrets/workloadPlan`）创建容器并返回 `{id}`；清理调 `DELETE /internal/containers/:id` | API-CHLP9~11 |
| `ensureHarnessWorkload(db)` | 查询/插入一条合法 `workloadKind:'harness'` 的 `cloudworkloads` 夹具（或复用既有 `opencode` 预置行）满足容器创建校验 | API-CHLP9~11 |
| `createMockModelServer()` / `createProvider` / `toggleModel` / `deleteProvider` | 复用 `mock-server.ts` 与既有 `model-config-push.test.ts` 的 GraphQL 操作：创建带唯一模型名的 provider，触发租户级模型下发；清理 provider 并关闭 mock | API-CHLP9~11 |
| `readContainerSecret(containerId)` | 轮询/直读 `cloudcontainersecrets` 文档的 `modelProviders`（JSON 字符串）与旧字段 | API-CHLP9~11 |
| `postAgentInternal(path, body)` / `archiveCallback` / `restoreCallback` / `markCloudStorageOperationsSucceeded` | 带 `INTERNAL_API_TOKEN` 调 agent-api 内部回调端点，或直写 `cloudstorageoperations` 状态（InMemory 下模拟 archiver Job 收口） | API-CHLP12、13 |
| `readIndexes(collection)` | 连接 MongoDB 列出集合索引 `{name, key, unique, partialFilterExpression}` | API-CHLP14 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误用例断言 `errors[0].message` 可读文案（必要时附带 `extensions.code`）；DB/Redis/cloud-controller secrets 为持久化事实源，GraphQL/内部回调返回为被测输出；所有直写仅限本 spec 明确列出的夹具（历史/直接 seed 模拟既有数据或受控回调）并在用例注释注明模拟语义；`waitFor` 超时即失败并输出用例 ID/实际上下文。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/个人全局工作区 | `createFrontUser()` 每次独立；用户 B 独立创建；团队工作区用 `createTeamWorkspaceFixture()`（含 admin/developer/非成员） | 全部；API-CHLP5 |
| F2 | CloudHost 夹具 | `seedCloudHost` 直插 `cloudhosts`：30 台（API-CHLP1）与定向场景主机（状态/软删/旧版/缺目录/缺存储/缺容器/跨控制器）；`createdAt` 显式递增保证排序断言稳定；`resourceWorkspaceId`=当前可见工作区 id、`tenantId`=用户租户 id、`controllerId`/`keyId` 为有效 ObjectId；`workingDirectoryId` 与旧 `workspaceId` 同值 | API-CHLP1~6、9~11 |
| F3 | 工作目录（canonical + 旧集合） | `seedWorkingDirectory`：canonical 正常目录；`legacyOnly:true` 仅插 `controllerworkspaces`；构造另一控制器所属目录与不存在的目录 id | API-CHLP1、4、6 |
| F4 | 云存储/容器夹具 | `seedCloudStorage`（`currentArchive`/`currentRestore`/`status`/`sizeGi`/名称唯一）；`seedCloudContainer`（`hostId`、`status:'initializing'`/`online`、`currentWorkloadName`、`agentGearVersion`、`createdAt` 递增） | API-CHLP1、3、4、12~14 |
| F5 | 会话夹具 | `seedSession`：每控制器多状态（`idling`/`running`/`connecting`/`ended`）、无活动会话、同 `controllerId` 但不同 `workspaceId` 与不同 `tenantId` 的对照行；`externalSessionId` 与 `modelAccessMode` 可指定（模型下发用） | API-CHLP2、9~11、15 |
| F6 | 规格夹具 | `seedCloudHostSpec`：公有唯一三元组规格（如 `cpu:7,memoryGi:13,ephemeralStorageGi:17`、`9/19/23`，每次运行通过随机/时间衍生避免与缓存冲突，但键公式为数值三元组需保证未被前序使用；建议选取 1..64/1..256/0..512 范围内高随机值并在用例前 `redisDel` 对应键）；白名单开启且空名单的不可见规格 | API-CHLP7、8、15 |
| F7 | Redis 缓存夹具 | `redisSetWithTtl('cloud-host-spec-quote:{cpu}:{memoryGi}:{ephemeralStorageGi}', JSON.stringify({hourlyCredits, tiers}), ttl)` 预置缓存；用例前后 `redisDel` 清理键 | API-CHLP7、8 |
| F8 | 模型/供应商 fixture | `startMockServer([{id: uniqueModelName, contextLength: ...}])` + GraphQL `createProvider`（`name/type:'OpenAI'/endpoint:'http://127.0.0.1:<port>/v1'/credentialType:'api_key'/credentialValue:'sk-test-fake-key'`），返回 providerId/modelId；通过 `toggleModel`/`createCustomModel` 等租户级 mutation 触发推送；结束 `deleteProvider` + `mock.close()` | API-CHLP9~11 |
| F9 | cloud-controller harness 容器 fixture | `ensureHarnessWorkload(db)` + `createHarnessContainer(...)`（`hostId` 唯一、`secrets` 合法最小字段、`workloadPlan` 至少 1 条）；容器创建后落 `cloudcontainers` 与 `cloudcontainersecrets`；清理 `DELETE /internal/containers/:id` 并删 DB 文档、`cloudworkloads` 临时行（如创建） | API-CHLP9~11 |
| F10 | 云存储流程夹具 | 经真实 GraphQL `createCloudStorage` 创建 IDLE 存储（funded user），或直插 `cloudstorages` 模拟无控制面 PVC 的失败/回滚场景；回调经 `postAgentInternal('/internal/cloud-storages/:id/archives'|'restores')` 投递；`cloud-storage-archive-optimization.test.ts` 中 `cloudstorageoperations` 收口步骤复用于复原/fork 前置 | API-CHLP12、13 |

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**列表字段口径与单台/现状一致，软删云容器不出现在 `myCloudHosts` 与 `Controller.cloudHost`，`cloudHost(id)` 软删仍返回**；**`activeSessionCount` 只统计可见作用域内 `status != ended` 会话（ObjectId 匹配、跨工作区/租户不计入）且三个入口一致**；**`workloadInstalling` 非 `STARTING` 恒 `null`、`STARTING` 取最新 `initializing` 容器的 `currentWorkloadName`**；**规格报价缓存键仅资源三元组、值仅 `{hourlyCredits,tiers}` 无身份/余额信息、TTL ≤60s、Redis 命中生效、跨用户安全复用、余额实时**；**模型下发同一工作区各主机得到同一份 workspace 清单、不同工作区/租户不串用、单台失败/缺失标识不影响其他主机、连续两轮不复用旧清单**；**云存储写操作返回与落库状态一致、失败不误报成功、回滚/状态冲突语义不变**；**新增索引存在且固定名/键正确、`cloudhosts` 仅一份 `{controllerId:1}` 索引**。

### 4.1 云容器列表读取、聚合与隔离（API-CHLP1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHLP1 | `myCloudHosts` 30 台完整字段、排序、软删过滤（需 MONGODB_URI） | 用户 A + 独立 30 个 cloud 控制器/云容器夹具（`seedCloudHost`；状态含 `STARTING`/`RUNNING`/`STOPPED`/`FAILED`；`createdAt` 递增；1 台额外软删 `deletedAt` 非空；规格快照使用公有预设或唯一规格；每台有关联 canonical 目录、存储、容器、会话）；调 GraphQL `myCloudHosts` 选择 `id name controllerId status harnessTypes harnessKeys defaultSessionId activeSessionCount containerId createdAt readyAt stoppedAt failureReason deletedAt workingDirectoryId hasDefaultWorkingDirectory defaultWorkspace hasDefaultWorkspace defaultWorkingDirectory workloadInstalling storage { id name sizeGi status usageBytes hourlyCredits } storageRestoring spec { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits } agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }` | 无 GraphQL errors；返回数量 30（不含软删）；按 `createdAt` 倒序；每台 `activeSessionCount`、`defaultWorkingDirectory`、`storage`（id/name/sizeGi/status/usageBytes/hourlyCredits 数值正确且与 DB 一致）、`spec.hourlyCredits > 0`、`agentGearVersion` 四字段类型正确、`workloadInstalling` 按状态（非 STARTING 为 `null`，STARTING 对应最新初始化名）；`defaultWorkspace === defaultWorkingDirectory`、`hasDefaultWorkspace === hasDefaultWorkingDirectory`；所有字段无 `null` 破坏非空字段（`defaultWorkingDirectory`/`hasDefaultWorkingDirectory`/`storageRestoring`/`agentGearVersion` 非空形状） |
| API-CHLP2 | 活动会话数单次聚合口径与跨工作区/租户隔离、ObjectId 匹配（需 MONGODB_URI） | 用户 A 两台主机 H1/H2（不同 `controllerId`）；H1 对应 controller1 插入会话 3 条未结束（`idling`/`running`/`connecting`）+ 1 条 `ended`；再插入同 controller1 但 `workspaceId` 为另一工作区（同租户其他 workspace id）的未结束会话 1 条、以及 `tenantId` 为其他租户、同 controllerId 的未结束会话 1 条；H2 对应 controller2 插入 1 条未结束会话；查询 `myCloudHosts { id activeSessionCount }`、`cloudHost(id:H1/H2) { activeSessionCount }`、`controllers { id cloudHost { id activeSessionCount } }` | 无 errors；H1 三入口 `activeSessionCount` 均为 3（非 0，证明 ObjectId 显式转换生效；已结束、跨工作区、跨租户会话均不计入）；H2 三入口均为 1；`cloudHost` 单台与列表/控制器视图一致；无会话主机返回 0（可在 API-CHLP1 夹具中隐含，H1/H2 均可断言） |
| API-CHLP3 | `workloadInstalling` 仅 `STARTING` 短路并取最新初始化容器（需 MONGODB_URI） | 插入 STARTING 主机 H_start 与 3 条 `cloudcontainers`：`{hostId:H_start, status:'initializing', currentWorkloadName:'w-old'/'w-new'/'w-mid', createdAt:t1/t2/t3}`；另插入 RUNNING 主机 H_run、STOPPED 主机 H_stop、FAILED 主机 H_fail，各自关联 1 条 `status:'initializing'` 且 `currentWorkloadName` 非空的容器（用于证明旧行为会误返回）；调 `myCloudHosts` 与 `cloudHost(id)` | 无 errors；H_start 返回 `workloadInstalling === 'w-new'`（`createdAt` 最大）；H_run/H_stop/H_fail 均返回 `workloadInstalling === null`（即使存在 initializing 容器）；全表无其它主机受影响；再新增一条更新的 `initializing` 容器（`createdAt:t4`，名称 `w-newest`）后查询 H_start 返回 `w-newest`（读路径非缓存陈旧） |
| API-CHLP4 | 辅助字段缺失/旧集合/归属校验与降级不阻断主体（需 MONGODB_URI） | 用户 A 构造主机组合：① H_good：canonical 目录 W（`controllerId=H.controllerId`）+ 存储 S（`currentArchive` 非空、status `STARTING` -> `storageRestoring=true`）；② H_legacy：仅旧集合 `controllerworkspaces` 中目录 W_legacy（`legacyOnly:true`）；③ H_other_dir：`workingDirectoryId` 指向属于另一个控制器目录；④ H_missing：指向不存在目录 id + 不存在 storageId + 旧版无 `specCpu` + `containerId` 指向不存在容器；⑤ H_no_wd：`workingDirectoryId=null`；⑥ H_non_starting_archive：`RUNNING` 且关联含 `currentArchive` 的存储；调 `myCloudHosts` 选全字段 | 无 GraphQL errors，整页不失败；H_good：`defaultWorkingDirectory=W.path`、`hasDefaultWorkingDirectory=true`、`storage` 字段与 DB 一致、`storageRestoring=true`；H_legacy：`defaultWorkingDirectory=W_legacy.path`（旧集合批量兼容生效）；H_other_dir/H_no_wd/H_missing：`defaultWorkingDirectory` 回退默认路径（`process.env.CLOUD_HOST_DEFAULT_WORKSPACE \|\| '/home/worker/workspace'`），不泄露其他控制器目录路径；H_missing：`storage=null`、`storageRestoring=false`、`spec=null`、`agentGearVersion.currentVersion=null`（latest 可为 null 或字符串，类型正确）；H_non_starting_archive：`storageRestoring=false`；其他主机字段不受影响 |
| API-CHLP5 | 未登录、跨租户/跨工作区隔离、团队工作区可见性与软删语义（需 MONGODB_URI） | ① 无 token 调 `myCloudHosts`/`cloudHost(id)`/`controllers`；② 用户 B（独立租户）用 A 的主机 id 调 `cloudHost`、`myCloudHosts`、`controllers`；③ `createTeamWorkspaceFixture` 团队租户 admin A + 成员 B + 非成员 C：在 normal 工作区插入主机 H_team（`resourceWorkspaceId=normalWs`）并分别在 `x-workspace-id: normalWs`/全局工作区上下文下查询 `myCloudHosts`/`cloudHost(H_team)`；④ 软删主机 H_deleted（`deletedAt` 非空）查询 `myCloudHosts`、`controllers { cloudHost { id } }`、`cloudHost(id:H_deleted)`；⑤ 本地控制器调用 `controllers { cloudHost { id } }` | ① 返回 `Not authenticated`；② B 的 `myCloudHosts` 不含 A 主机、`cloudHost` 返回 `null`、`controllers` 不含 A 控制器；③ normal 工作区上下文中 A/B 成员可见 H_team 且字段正确、C 不可见（`null`/不含）；全局工作区上下文不返回 normal 工作区主机；④ `myCloudHosts` 与 `Controller.cloudHost` 均不含 H_deleted，`cloudHost(id)` 仍返回该主机且 `deletedAt` 非空（既有留档契约）；⑤ 本地控制器 `cloudHost` 为 `null`；所有失败/隔离请求无 DB 变更 |
| API-CHLP6 | `cloudHost(id)` 与 `Controller.cloudHost` 字段一致性及回归（需 MONGODB_URI） | 用户 A 1 台 RUNNING 主机 H（关联目录/存储/容器/规格快照、2 条未结束会话 + 1 条 ended、`initializing` 容器名 `init-x`）与 1 个 `type=cloud` 控制器；查询 `cloudHost(id:H)`、`controllers { id type cloudHost { all fields } }`、`myCloudHosts` | 三处对应字段一致：`activeSessionCount===2`、`defaultWorkingDirectory===目录 path`、`defaultWorkspace` 同值、`hasDefaultWorkingDirectory` 同值、`storage` 同值、`storageRestoring` 同值、`spec.hourlyCredits` 同值、`agentGearVersion` 同值、`workloadInstalling===null`（RUNNING 即使有 initializing 容器）；`Controller.cloudHost` 仅 `type=cloud` 返回；`cloudHostStopImpact(id).activeSessionCount===2` 回归；无 errors |

### 4.2 规格报价缓存与实时余额（API-CHLP7~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHLP7 | 规格报价 Redis L2 命中、缓存键/TTL/值形状与三入口一致（需 MONGODB_URI + REDIS_URL） | 生成唯一三元组（`cpu=7,memoryGi=13,ephemeralStorageGi=17` 为示例，实际取未占用高随机值）并直插公有 `cloudhostspecs` 规格 S（`whitelistEnabled:false`）；提前 `redisDel(key)` 后 `redisSetWithTtl('cloud-host-spec-quote:7:13:17', JSON.stringify({hourlyCredits:123.45,tiers:[{label:'cache-probe',amountCredits:123.45}]}), 45)`；用户 A 调 `cloudHostSpecs { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits }`、`cloudHostSpecBillingQuote(specId:S) { hourlyCredits tiers { label amountCredits } availableBalance }`、以及预置一台快照为 `specCpu:7/specMemoryGi:13/specEphemeralStorageGi:17` 的云容器 `myCloudHosts { spec { hourlyCredits } }`；读取 Redis `GET key` 与 `TTL key` | 无 errors；规格 S 的 `hourlyCredits===123.45`（证明 L2 Redis 缓存被读取且未用 admin-api 默认价覆盖）；`cloudHostSpecBillingQuote.hourlyCredits===123.45` 且 `tiers` 含 `{label:'cache-probe',amountCredits:123.45}`；云容器 `spec.hourlyCredits===123.45`；Redis `TTL key > 0 && <= 60`（且不超过预置 45 的合理窗口）；Redis 原始值 JSON 仅含 `hourlyCredits`/`tiers` 最小报价数据，不包含 `tenantId`/`userId`/`workspaceId`/`availableBalance` 等身份或余额字段；使用后清理 Redis key 与规格夹具 |
| API-CHLP8 | 跨用户安全复用、同规格多主机/多规格隔离、余额实时与不可见规格拒绝（需 MONGODB_URI + REDIS_URL） | 两个独立租户用户 A/B；生成两个可见唯一规格 S1/S2（不同三元组）并分别预置 Redis 缓存价（S1=111.11，S2=222.22，TTL 45）；直插 5 台快照为 S1 的云容器与 1 台快照为 S2 的云容器（用户 A）；用户 A/B 分别调 `cloudHostSpecs` 与 `myCloudHosts { spec { hourlyCredits } }`；再直插不可见白名单规格 S3（`whitelistEnabled:true, allowedTenantIds:[]`，唯一三元组）；用户 A 调 `cloudHostSpecBillingQuote(specId:S3)` 与 `cloudHostSpecs`；读取 Redis `keys`/值检查身份字段；修改用户 A 的 `billingaccounts`（用 `fundFrontUser` 或直写固定可预期余额）后两次调 `cloudHostSpecBillingQuote(specId:S1)`（两次之间改变余额） | 无 errors（除预期 S3 拒绝）；A/B 的 `cloudHostSpecs` 对应 S1/S2 价格分别 111.11/222.22（跨用户一致复用、无权限串用）；A 的 5 台 S1 主机 `spec.hourlyCredits` 均 111.11、S2 主机 222.22；Redis 缓存值原始文本不含任一用户/租户/工作区 id 或 `availableBalance`；S3 查询 `cloudHostSpecBillingQuote` 返回 GraphQL error `spec not found`，`cloudHostSpecs` 不含 S3，且 S3 三元组对应 Redis key 不存在（未缓存不可见报价）；用户 A 连续两次 `cloudHostSpecBillingQuote(S1)` 的 `hourlyCredits` 保持 111.11（来自缓存），`availableBalance` 分别等于两次实时账户可用余额（余额变化实时反映，未缓存）；清理缓存键与规格文档 |

### 4.3 运行期模型清单下发（API-CHLP9~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHLP9 | 同工作区多台运行中云容器下发、同一清单结果与单台失败隔离（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | 用户 A；启动 mock 模型服务并先创建 provider P（模型名 `chlp-a-<suffix>`），此时无运行中主机；`ensureHarnessWorkload` 后 `createHarnessContainer` 创建 3 个容器 C1/C2/C3（`userId/tenantId=A`，`hostId` 唯一）；直插 4 台 `cloudhosts` RUNNING 未软删：H1(containerId=C1)、H2(containerId=C2)、H3(containerId=不存在 ObjectId，模拟单台失败)、H4(containerId=C3 但 `resourceWorkspaceId:null` 模拟存量缺失)，全部 `resourceWorkspaceId=personalGlobalWorkspaceId(A)`（H4 除外）、`tenantId=A.tenantId`、`userId=A.userId`；H5 为对应 C3 但 `status:'STOPPED'` 不应下发；记录各容器 secret 初始值；调 GraphQL 模型变更 mutation（如 `toggleModel(modelId)` 使能/禁用或 `createCustomModel`）触发租户级下发；`waitFor` 轮询 `cloudcontainersecrets` 中 `containerId ∈ [C1,C2,C3]` 的 `modelProviders` 含 `chlp-a-<suffix>` | mutation 无 errors；C1、C2 的 `modelProviders` JSON 解析后均包含模型 `chlp-a-<suffix>`，且 C1 与 C2 的 provision 内容一致（同工作区同一清单）；C3 容器不被推送（对应 H4 缺失工作区跳过 / H5 非 RUNNING 不推送），但其 secret 无新模型写入或保持原值；H3 不存在容器失败不影响 C1/C2 更新；整个调用无 GraphQL 错误（单台失败按既有告警隔离）；无新 `cloudhosts`/工作区数据被改写 |
| API-CHLP10 | 不同工作区/租户模型清单隔离不串用（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | 用户 A 与用户 B（独立租户），各自创建 mock provider 与模型 `chlp-a2-<suffix>` / `chlp-b2-<suffix>`（先创建 provider，后建主机避免创建期触发）；各自 `createHarnessContainer` 创建 CA / CB（用户 A/B 各自 `userId/tenantId`）；各自插入 1 台 RUNNING 主机 HA/HB（`resourceWorkspaceId` 分别为 A/B 的 `personalGlobalWorkspaceId`，`containerId` 指向 CA/CB）；记录初始 secret；仅对用户 A 调模型变更 mutation；`waitFor` CA 的 `modelProviders` 更新；等待后读取 CB；再仅对用户 B 调模型变更 mutation；`waitFor` CB 更新 | A 的变更仅更新 CA：CA provision 包含 `chlp-a2-<suffix>` 且不包含 `chlp-b2-<suffix>`；CB 在 A 变更后保持初始内容（未被 A 的工作区清单覆盖/写入），且不包含 A 的模型名；随后 B 的变更更新 CB：CB provision 包含 `chlp-b2-<suffix>` 且不包含 `chlp-a2-<suffix>`；两次 mutation 均无 errors；无跨租户文档/secret 被修改（除各自目标容器） |
| API-CHLP11 | 连续两轮配置变更使用最新清单（不复用旧轮次）与缺失标识跳过（需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | 用户 A；先创建 provider P（模型 `chlp-r1-<suffix>`）；创建容器 C 与 RUNNING 主机 H（`resourceWorkspaceId=personalGlobalWorkspaceId(A)`）+ 另一台 RUNNING 主机 H_missing（`containerId:null` 或缺失）与 H_no_ws（`resourceWorkspaceId:null`）；第一轮：调 `createCustomModel(providerId, name:'chlp-r2-<suffix>', contextLength:4096)`（或既有租户级模型变更 mutation）触发下发；`waitFor` C 的 `modelProviders` 含 `chlp-r1-<suffix>` 且含 `chlp-r2-<suffix>`（若首轮触发时机在 provider 创建后先只含 r1，则按实现先记录首轮内容，再第二轮新增 r2）；第二轮：再新增/切换一个模型 `chlp-r3-<suffix>`（或禁用 `chlp-r2`）触发下发；`waitFor` C 的 `modelProviders` 更新为最新配置（含新增模型/不含被禁用模型） | 每轮 mutation 无 errors、返回正常；缺失 `containerId`/`resourceWorkspaceId` 的存量主机被跳过且不影响 C 更新（无抛错）；第一轮后 C secret 反映第一轮清单；第二轮后 C secret 反映第二轮最新清单（不沿用第一轮旧 JSON、不缺失新增模型）；`modelProviders` 与旧字段投影（若实现写入）保持可解析 JSON；清理规范（删除 provider/容器/主机/临时 workload） |
| API-CHLP12 | 云存储写操作成功路径返回写后状态、回调收敛与列表/摘要回归（需 MONGODB_URI + INTERNAL_API_TOKEN；`CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A 充值；GraphQL `createCloudStorage` 创建 IDLE 存储 S（10Gi）；`archiveCloudStorage(S)` → 断言响应与 DB：状态 `ARCHIVING`、`currentArchive.status='PENDING'`（或实现写后返回的同一 DB 值）、`currentArchive.operationId` 为 24hex；投递 archive SUCCEEDED 回调（携带 DB `archiveId/operationId/fileName/path/usageBytes/sourcePvcReleased:true`）→ `waitFor` `cloudStorage(S)` 为 `ARCHIVED`、`currentArchive.status='SUCCEEDED'`、`hourlyCredits` 为全价一半；直写 `cloudstorageoperations` 将源存储归档操作置 `succeeded`（复用 InMemory 收口样板）；`forkCloudStorage(S,{name: unique})` → 断言响应为写后状态：`status='CREATING'`、`name/sizeGi=10/forkedFromStorageId=S.id`；投递 fork restore SUCCEEDED 回调 → `waitFor` fork 存储为 `IDLE`；将源 S 直写为 `IDLE`、`currentRestore:null`（复用既有测试夹具，等价重新可复原）→ `restoreCloudStorageToArchive(S)` → 响应 `status='RESTORING'`、`currentRestore.status='PENDING'`、`currentRestore.id` 为 24hex；投递 restore SUCCEEDED 回调 → `waitFor` S 为 `IDLE`、`currentRestore=null`；查询 `cloudStorages` 与 `cloudStorage(id)` | 各 mutation 无 errors；每次返回状态/字段与对应 Mongo 文档写后状态一致（无旧值/误报）；归档回调收敛 `ARCHIVED` 且费率 HALF；fork 新存储 IDLE 且 `forkedFromStorageId===S`、源存储内容不受影响；复原回调收敛 `IDLE` 且 `currentRestore=null`；`cloudStorages` 列表包含 S 与 fork 存储且状态字段一致；`cloudStorage` 返回 `hourlyCredits/h` 等字段与现状一致；无 `500`/`internal error` |
| API-CHLP13 | 云存储写操作失败/状态冲突/控制面异常回滚语义（需 MONGODB_URI + INTERNAL_API_TOKEN；`CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A 充值；创建存储 S（IDLE）后调 `archiveCloudStorage(S)` 成功进入 `ARCHIVING`；① 第二次 `archiveCloudStorage(S)`；② 新建无归档存储 S2（IDLE）调 `restoreCloudStorageToArchive(S2)`；③ 对 S2 调 `forkCloudStorage(S2,{name:unique})`；④ 不存在的存储 id 调 `archiveCloudStorage('000...')`/`destroyCloudStorage`；⑤ 直插一条属于用户 A 工作区、`status:'IDLE'`、`currentArchive:null` 的 `cloudstorages` 文档 S3（不创建 cloud-controller 侧 PVC），调 `archiveCloudStorage(S3)`；⑥ 直插 S4（`status:'IDLE'`, `createdBy=A`, `currentArchive:{archiveId,status:'SUCCEEDED',path:'/nonexistent.tar.gz2',...}` 合法字段，无 cloud-controller 存储），调 `restoreCloudStorageToArchive(S4)` | ① GraphQL error `storage is not archivable`，S 仍 `ARCHIVING`；② error `storage has no archive`，S2 状态/字段不变；③ error `storage is not forkable`，S2 状态/字段不变、无新存储文档；④ error `storage not found`，无 DB 写入；⑤ 返回 GraphQL error（可读文案，如 `storage not found`/`control plane unavailable`，不误报成功），随后直读 S3 文档状态回滚为 `IDLE` 且 `currentArchive` 恢复为 `null`（无残留 `ARCHIVING`/占位）；⑥ 返回 GraphQL error（可读文案 `storage has no archive` 或既有映射），直读 S4 状态为 `RESTORING` 且 `currentRestore.status==='FAILED'`、未误报成功/未清除失败记录；无新增/误删其他存储文档 |

### 4.4 索引与回归（API-CHLP14~15）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHLP14 | 运行期索引形态、固定名与重复 `{controllerId:1}` 声明清理（需 MONGODB_URI） | `readIndexes('cloudhosts')` 与 `readIndexes('cloudstorages')`（agent-api 已启动并执行迁移 049） | `cloudhosts` 存在 `cloud_host_workspace_deleted_created`，key 为 `{resourceWorkspaceId:1, deletedAt:1, createdAt:-1}`；存在 `cloud_host_status_deleted`，key 为 `{status:1, deletedAt:1}`；key 签名 `{controllerId:1}` 的索引数量**恰好为 1**（无重复声明/无两个不同名同键索引）；`cloudstorages` 存在 `cloud_storage_status_updated`，key 为 `{status:1, updatedAt:1}`；既有 `cloud_storage_workspace_status`、`uniq_cloud_storage_workspace_name`、`uniq_cloud_storage_attached_host`、`cloud_storage_tenant`、`cloud_storage_status_billing`、`cloud_storage_fork_source` 仍存在；新增索引非 unique/无 partialFilterExpression；集合文档数量与索引创建无关（不要求/不产生数据回填） |
| API-CHLP15 | 既有契约字段/别名/错误文案与回归边界（需 MONGODB_URI；价格项依赖 admin-api） | 用户 A：① `cloudHostSpecs` 查预制公开规格含 `8C 16G 20G` 且 `hourlyCredits=820`（如 admin-api 可用）；② `cloudHostSpecBillingQuote(specId:不存在ObjectId)` → `spec not found`；③ `cloudHost(id:'not-an-id')` → `null`；④ `cloudHostBillingQuote { createCredits perMinuteCredits availableBalance }`（若计费可用则 `createCredits=5, perMinuteCredits=1, availableBalance` 为数字或 null）；⑤ 无 token 调 `cloudHostSpecs`/`cloudHostSpecBillingQuote`/`myCloudHosts`/`cloudHost`；⑥ 查询 `myCloudHosts` 字段集合包含旧别名 `harnessTypes`/`defaultWorkspace`/`hasDefaultWorkspace` 且不包含新增契约外字段；软删云容器不再出现于列表但 `cloudHost(id)` 仍可查（与 API-CHLP5 交叉验证） | ① 预制价格与现状一致（820），字段集合与现状一致；② 错误文案 `spec not found`；③ 非法 id 返回 `null` 且不抛错；④ 创建报价字段与现状一致（`createCredits=5`/`perMinuteCredits=1`，余额实时或 `null`）；⑤ 未登录均返回 `Not authenticated` 且无 DB 写入；⑥ 响应字段与 `contracts/cloud-host.graphql` 现状一致、旧别名与 canonical 同值；无 GraphQL 500/内部错误 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **列表字段/降级失败**：`myCloudHosts` 30 台出现缺失/错误字段、非预期 `null`/GraphQL 非空字段错误、排序非 `createdAt` 倒序、软删主机出现；`defaultWorkingDirectory` 未回退默认路径/泄露其他控制器目录；`storage` 摘要字段与 DB 不一致或暴露 `currentArchive`；旧集合目录兼容失效；单类辅助字段缺失导致整页失败。
2. **活动会话数失败**：`activeSessionCount` 恒为 0、未显式 ObjectId 转换导致计数错误、已结束会话被计入、跨工作区/跨租户同 `controllerId` 会话被计入（越权）、或 `myCloudHosts`/`cloudHost`/`Controller.cloudHost` 三入口不一致。
3. **安装状态失败**：非 `STARTING` 主机返回非空 `workloadInstalling`（即使关联了 `initializing` 容器）或 STARTING 未取 `createdAt` 最新初始化容器名称/返回旧名。
4. **鉴权/隔离失败**：未登录未返回 `Not authenticated`；跨用户/跨租户/团队非成员可见他人主机或控制器；normal/global 工作区可见集混淆；软删语义错误（列表/Controller 出现或 `cloudHost(id)` 丢失留档）。
5. **规格报价缓存失败**：Redis 键名非 `cloud-host-spec-quote:{cpu}:{memoryGi}:{ephemeralStorageGi}`；预置 L2 缓存未被读取/被覆盖；TTL 为 -1/0 或 >60s；缓存值包含用户/租户/工作区/余额信息或结构超出最小报价数据；不可见规格报价未拒绝或写入缓存；跨用户价格不一致/串用；`availableBalance` 被缓存（余额变化后未实时反映）。
6. **模型下发失败**：同工作区有效主机未在 `waitFor` 超时内更新 `cloudcontainersecrets.modelProviders`；同工作区两台主机 provision 内容不一致；不同租户/工作区串用模型清单（A 的模型出现在 B 的 secret 或仅触发 A 时 B 被改写）；新增/第二轮配置后 secret 仍为旧清单；单台无效容器/缺失 workspace 导致整轮报错或其他主机未被送达；非 RUNNING/软删主机被下发。
7. **云存储写操作失败**：`archive`/`restoreToArchive`/`fork` 返回状态/字段与 Mongo 写后文档不一致（旧值、缺失、误报成功）；成功回调后状态不收敛或费率错误；失败场景返回错误文案偏离既有契约或产生部分状态/新存储文档残留；控制面异常未回滚 `ARCHIVING→IDLE`/未恢复旧 `currentArchive` 或复原失败未保持 `RESTORING+FAILED`；`cloudStorages` 列表/摘要回归失败。
8. **索引失败**：新增 3 个固定名索引缺失/键不一致/多余 unique/partial 选项；`cloudhosts` 仍存在两个 `{controllerId:1}` 键索引；既有 `cloudstorages` 索引被删除；迁移未执行（运行期缺索引）。
9. **测试自身失败**：未使用独立用户/夹具/唯一资源后缀导致跨用例污染；Redis 键未使用唯一规格三元组或未清理导致误命中/误通过；依赖用例缺必需环境变量却未显式 skip 并标注；用固定短 sleep 代替 `waitFor`/未轮询收敛；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言/跳过失败用例冒充通过；直写白名单外数据伪造接口写入或绕过被测 API。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务。重跑前确认服务/Mongo/Redis 状态，必要时重启 Aspire。
- **隔离**：每个用例独立 `createFrontUser`、独立夹具/容器/存储/规格/provider 与唯一名称；需要承接的链路在单用例内完成；用例结束清理 Mongo 文档、Redis 键、cloud-controller 容器（`DELETE`）、mock server/provider/临时 workload；清理用 `finally` 保证执行。
- **事实源**：GraphQL 与内部回调为被测接口；MongoDB（`cloudhosts`/`cloudstorages`/`cloudcontainersecrets`/索引）与 Redis 缓存键为持久化事实源；缺失 `MONGODB_URI` 时依赖 DB 用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」；缺 `REDIS_URL`/`CLOUD_CONTROLLER_*` 时对应用例同样显式 skip 并标注缺失变量，不静默早退。
- **直写白名单**：仅限本 spec §3 所列夹具（用 `seedCloudHost`/`seedWorkingDirectory`/`seedCloudStorage`/`seedCloudContainer`/`seedSession`/`seedCloudHostSpec` 模拟既有/边界数据、团队工作区夹具、`cloudstorageoperations` 收口、受控余额设置、缓存预置与清理）；**不直写目标接口待验证的写后状态来替代 API 调用**（例如不直插云存储 `ARCHIVING` 冒充 archive 返回；失败回滚场景 S3/S4 属明确标注的“模拟无控制面 PVC 存储”前置夹具）。
- **确定性**：异步收敛统一用 `waitFor`（模型下发/存储回调/状态变更超时 30s~60s），轮询间隔 200~500ms，超时失败输出用例 ID/目标字段/当前 DB 值；不使用固定短 sleep 作为通过条件；F6 规格三元组每次运行须唯一且清理 Redis 键，避免 L1/L2 缓存跨用例污染。
- **敏感信息**：不打印/断言完整 token/secret/请求体；mock provider credential 使用固定假值且不落日志；测试输出遵循 `contracts/observability.md` 脱敏口径。
- **执行顺序**：按 `API-CHLP1~15` 顺序执行便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例（可先 RED），修复实现后必须全量通过；通过标准 = 本 spec 全部非 skip 用例通过 + 既有 `tests/api` 全量回归通过 + 前端 L1/L2 回归与 E2E 精选回归通过（串行）。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `myCloudHosts` 批量字段完整与 N 台规模（计划 §1.1/§3.2.1、§4.1） | API-CHLP1、4、6 |
| 活动会话数单次聚合、显式 ObjectId 与作用域隔离（计划 §3.2.1、§4.2、裁决 C2） | API-CHLP2、6、15 |
| `workloadInstalling` 非 STARTING 短路与最新初始化容器（计划 §3.2.1、§4.1） | API-CHLP3、6 |
| 请求级 Loader 字段降级、旧目录兼容与归属校验（计划 §3.2.1、§8.1 F1/F7/F12、裁决 C4） | API-CHLP4、6 |
| 鉴权、多租户/工作区可见性、软删语义与 `Controller.cloudHost`（计划 §3.2.1） | API-CHLP5、6、15 |
| 规格报价缓存键/TTL/值、Redis L2、single-flight 可观察复用、余额实时、不可见规格（计划 §3.2.1、§6、裁决 C7） | API-CHLP7、8、15 |
| 模型下发同工作区复用/逐台送达/失败隔离/跨工作区隔离/轮次更新/缺失跳过（计划 §3.2.1、§8.1 F4、裁决 C8） | API-CHLP9、10、11 |
| 云存储写无回读成功路径、回调收敛、失败/冲突/回滚（计划 §3.2.1、§8.1 F5、裁决 C3） | API-CHLP12、13 |
| 索引迁移 049、固定名/键、重复 `{controllerId:1}` 清理、既有索引保留（计划 §3.2.1、§6、裁决 C5） | API-CHLP14 |
| 既有契约/回归边界与错误文案（计划 §3.1/§5 回归底线） | API-CHLP15、既有 `tests/api` 套件 |
| 单测专属断言（查询次数、HTTP 次数、缓存失败/Redis 宕机、批量会话单次查询、迁移默认名替换/幂等、模型计算次数） | 不在本 spec；由计划 §5 后端 unit（T-CHLP-AGG*/LOAD*/CACHE*/PUSH*/STORE*/MODEL1）覆盖 |
