---
description: 云容器销毁超时、终态存储同步与设置操作并发竞态修复（Issue #845）后端 API 集成测试 spec——范围、环境、数据准备、API-CHDS1~12 用例清单与断言、失败判定与执行纪律；覆盖停止成功/销毁 404 失败保持 STOPPING、终态存储对账使用 CAS 前 containerId 与幂等/无存储回归、并发重试原子 CAS 与步骤保留、GitHub 设置同容器并发互斥与唯一冲突文案、跨用户/工作区越界、部分唯一索引运行期形态/DB 约束/迁移账本、单步失败不覆盖 SKIPPED、内部 REST 基础能力与既有错误文案兼容
type: Permanent
---

# 云容器销毁超时、终态存储同步与设置操作并发竞态修复 - API 集成测试 Spec（spec-cloud-host-destroy-timeout-and-setup-race-api）

**功能名称**：云容器销毁超时、终态存储同步与设置操作并发竞态修复（Issue #845）
**关联 PRD**：[[../../product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md]]
**关联实现计划**：[[20261222-fix-cloud-host-destroy-timeout-and-setup-race.md]]
**关联技术提案**：[[../proposals/20261222-fix-cloud-host-destroy-timeout-and-setup-race.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-host-destroy-timeout-and-setup-race`
**主 PR**：[Deliay/z-agent-gear#871](https://github.com/Deliay/z-agent-gear/pull/871)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md` 与 `contracts/cloud-host.graphql`、`contracts/cloud-controller-websocket.md`。

> 本 spec 是 [[20261222-fix-cloud-host-destroy-timeout-and-setup-race.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts` 落地 `API-CHDS1~12`，夹具与 helper 收敛在 `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race-support.ts`。
> 契约口径以 `contracts/cloud-host.graphql`、`contracts/cloud-controller-websocket.md` 与技术提案 §3（API 契约设计）/§4（数据模型）/§5（核心流程）为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/support/front-users.ts`（`createFrontUser`）、`tests/api/src/agent-api/funding.ts`（`fundFrontUser`）、`tests/api/src/support/workspace-fixtures.ts`（`personalGlobalWorkspaceId`）、`tests/api/src/agent-api/cloud-host-callback.test.ts`（回调端点与 `seedHost` 样板）、`tests/api/src/agent-api/cloud-host-workload.test.ts`（操作单/宿主/账号夹具样板）、`tests/api/src/cloud-controller/internal-api.test.ts`（cloud-controller 内部 REST 调用样板）；只新增本需求夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 停止云容器成功路径（销毁容器、收敛 STOPPED、清空 containerId、结束会话） | GraphQL `stopCloudHost(id, force)`；MongoDB `cloudhosts`/`sessions`；cloud-controller 内部 REST 容器夹具 | API-CHDS1 |
| 销毁失败（内部 404）保持既有错误文案与 STOPPING 状态，不被孤儿清理 `ignoreNotFound` 误影响 | GraphQL `stopCloudHost`；MongoDB `cloudhosts` | API-CHDS2 |
| 终态回调在 CAS 清空 `containerId` 前捕获并使用销毁前标识完成云存储对账（ARCHIVED/HALF） | 内部回调 `POST /internal/cloud-hosts/:id/terminal`；MongoDB `cloudhosts`/`cloudcontainers`/`cloudstorages` | API-CHDS3 |
| 重复终态回调幂等、无存储宿主回归、`stopLocked` 先置空时的 `lastContainerId` 兜底 | 内部 terminal 回调；MongoDB `cloudhosts`/`cloudstorages`/`cloudcontainers` | API-CHDS4 |
| 工作负载安装并发重试 `FAILED → RUNNING` 原子 CAS：单胜者、败者文案、不入队重复、步骤重置 | GraphQL `retryCloudHostSetupOperation(id)`；MongoDB `cloud_host_setup_operations` | API-CHDS5 |
| GitHub 设置重试并发 CAS：单胜者、保留 SUCCEEDED/SKIPPED 步骤并重置其余 | GraphQL `retryCloudHostSetupOperation(id)`；MongoDB `cloud_host_setup_operations` | API-CHDS6 |
| 同云容器并发 GitHub 项目设置互斥：至多一条 RUNNING、冲突请求得到既有明确提示 | GraphQL `setupCloudHostGithubProject`；MongoDB `cloud_host_setup_operations`/`cloudhosts`/`githubaccounts`/`githubinstallations` | API-CHDS7 |
| GitHub 设置唯一冲突重试映射与跨用户/工作区越界（`Operation not found`） | GraphQL `retryCloudHostSetupOperation` / `setupCloudHostGithubProject`；MongoDB 操作单/宿主/团队工作区夹具 | API-CHDS8 |
| 部分唯一索引运行期形态、DB 唯一约束组合与迁移 050 账本、既有索引保留 | MongoDB `cloud_host_setup_operations` `listIndexes`/直插；`migrations` 账本 | API-CHDS9 |
| 失败收尾单步更新：不覆盖 SUCCEEDED/SKIPPED 步骤；非瞬态 404 立即失败、错误脱敏、可再重试 | GraphQL `retryCloudHostSetupOperation` + 轮询 `cloudHostSetupOperation`；MongoDB 操作单/`cloudcontainers`） | API-CHDS10 |
| 孤儿清理依赖的 cloud-controller 内部 REST 能力：`GET /internal/containers?hostId=` 过滤、`DELETE` 404 与终态幂等 | cloud-controller 内部 REST | API-CHDS11 |
| 既有 GraphQL 字段/Schema、错误文案与权限口径回归 | GraphQL `cloudHostSetupOperation`、`retryCloudHostSetupOperation`、`setupCloudHostGithubProject`、`cloudHost` | API-CHDS12 |

### 1.2 不在本 API spec 范围

- **销毁超时 180s、`destroyContainer` 失败分类与脱敏日志字段**：无法在共享集成环境稳定等待 180s 或注入网络故障；由后端单测 `T-845-CFG1~3`、`T-845-CCL1~10` 覆盖（包含 fake timers、测试 logger、禁止 token 泄露断言）。API-CHDS2 只验证正常停止路径 404 仍失败。
- **孤儿容器清理触发与补偿行为**：需要构造「`startHarness` 已送达云端但响应超时/5xx/解析失败」的不确定失败，共享 `agent-api` 固定连接真实 `cloud-controller` 无法按用例注入；由 `T-845-ORPHAN1~10`、`T-845-ORPHAN-L1~6` 在 mock 客户端与注入调度器下精确覆盖；API-CHDS11 仅验证所依赖的云端接口能力不变。
- **`pollBatch` 瞬态错误重试/退避/日志降频与名称不变减写**：需要注入网络/5xx/408/429/超时与可控 `getWorkloadLogs` 序列；由 `T-845-POLL1~10` 单测（fake timers/sleep mock）覆盖；API-CHDS10 只验证非瞬态 404 立即失败与单步失败语义。
- **`updateStep` / `fail` 并发不同步骤的互不覆盖**：并发时序需直接对 service/Mongo 更新调用断言，由 `T-845-STEP1~4` 单测覆盖；API 层通过 API-CHDS10 验证失败收尾不覆盖其他步骤的可观察结果。
- **迁移 050 存量冲突收敛与重复执行幂等**：迁移已随服务启动执行，共享环境无法在运行期重置索引/构造迁移前存量冲突；由 `050-cloud-host-setup-github-running-index.test.ts`（MongoMemoryServer）覆盖；API-CHDS9 验证运行期最终索引形态、DB 约束与迁移账本记录。
- **前端 UI/布局/文案/交互**：本次零 UI 改动，无新增 L2/L4 UI 用例；仅既有回归。
- **真实 K8s / 真实 worker / 真实 GitHub**：容器使用 cloud-controller `K8S_ENABLED=false` InMemory K8s + Mongo 仓储；不调用真实 GitHub（账号/仓库授权用直插夹具）、不等待真实 worker ack；不触发真实仓库 clone。
- **性能墙钟 SLA 压测**：不设 `RUN_SLOW` 慢用例；API-CHDS10 的「立即失败」仅以远低于瞬态退避总时长的 `waitFor` 窗口（≤10s）作过程约束。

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
HARNESS_ENABLED=true \
pnpm --dir tests/api test -- run src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 每个用例独立用户（`createFrontUser`）、独立控制器/云容器/操作单/存储/容器夹具（带唯一后缀）；禁止跨用例共享可变状态；承接流程（创建容器→停止；终态回调→存储对账；重试→失败收敛）在单用例内完成。
- 真实 Agent 不参与；终态回调经 agent-api 内部端点 `POST /internal/cloud-hosts/:hostId/terminal`（Bearer `INTERNAL_API_TOKEN`），口径复用 `cloud-host-callback.test.ts`；cloud-controller 容器操作经内部 REST（Bearer `CLOUD_CONTROLLER_INTERNAL_TOKEN`）。
- 用例结束在 `finally` 清理创建的 Mongo 文档（`cloudhosts`/`controllers`/`controllerworkspaces`/`sessions`/`cloud_host_setup_operations`/`cloud_host_github_bindings`/`cloudstorages`/`cloudcontainers`/`githubaccounts`/`githubinstallations`/`billing*` 如产生）与 cloud-controller 容器（`DELETE /internal/containers/:id` 或直删 `cloudcontainers` 夹具文档）；清理失败不影响断言但输出可读上下文。
- `retryCloudHostSetupOperation` 会异步入队 runner；用例通过 `waitFor` 轮询 GraphQL `cloudHostSetupOperation` 或 MongoDB 收敛，不用固定短 sleep 作为通过条件；测试结束清理前等待在飞 runner 收敛或确保其仅操作本用例夹具。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户与 agent-api 内部回调端点鉴权 |
| `MONGODB_URI` | **全部核心用例必需** | 直读/直写 `cloudhosts`/`sessions`/`cloud_host_setup_operations`/`cloudstorages`/`cloudcontainers`/`controllers`/`controllerworkspaces`/`githubaccounts`/`githubinstallations`/`migrations` 夹具与索引断言；缺失时整组显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `CLOUD_CONTROLLER_URL` | API-CHDS1、3、4、11 必需 | cloud-controller 基础地址（不带 `/graphql`/尾斜杠）：内部容器创建/删除与列表 |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | API-CHDS1、3、4、11 必需 | cloud-controller 内部 REST Bearer token（与 Aspire `internal-api-token` 同源） |
| `HARNESS_ENABLED` | 可选（建议 `true`） | 云容器工作负载/设置操作 GraphQL 入口在 harness 关闭时可能禁用；缺省沿用既有 `cloud-host-workload.test.ts` 口径，相关用例缺变量时显式 skip 并标注，不静默假绿 |
| `REDIS_URL` / `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` | 不需要 | 本套件不测缓存、不调 admin GraphQL、不调用真实 GitHub；失败路径不触发真实退款/账户操作（或仅直读不依赖余额） |
| 新增环境变量 | **无** | 实现不新增必需/可选集成测试 env；`CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 由服务默认值使用，不在本 spec 注入 |

### 2.3 helpers（置于 `cloud-host-destroy-timeout-and-setup-race-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `createFrontUser()` / `personalGlobalWorkspaceId()`（复用） | 独立前台用户（personal 租户/全局工作区） | 全部 |
| `gql` / `gqlRaw` / `gqlError` | GraphQL POST；`gql` 断言无 errors 取 `data`；`gqlError` 返回 `{ message, errors }`；`gqlRaw` 支持自定义 `x-workspace-id` 请求头 | 全部，尤其 API-CHDS8 团队工作区上下文 |
| `getDb` / `connectMongoIfNeeded` / `closeMongo` / `oid` / `waitFor` | Mongo 连接、ObjectId 构造、轮询收敛（超时输出用例 ID/当前 DB 值） | 全部 |
| `seedHostFixture(db, user, overrides)` | 直插 `controllers`/`controllerworkspaces`/`cloudhosts`：支持 `status`（`RUNNING`/`STOPPED`）、`containerId`（可指向真实容器/伪 id/不存在 id）、`storageId`、`readyAt`、`githubAccountId`、`resourceWorkspaceId`、`deletedAt` 等，返回 `{ hostId, controllerId, keyId, workspaceId, cleanup }` | API-CHDS1~10、12 |
| `seedCloudSetupOperation(db, user, overrides)` | 直插 `cloud_host_setup_operations`：kind（`installWorkload`/`githubSetup`）、status（`FAILED`/`RUNNING`/`SUCCEEDED`）、controllerId/hostId/containerId/workloadId/accountId/repoFullName/targetPath/steps/error/createdAt/updatedAt，返回操作单 id 与清理函数 | API-CHDS5、6、8、10、12 |
| `seedCloudStorageFixture(db, user, overrides)` | 直插 `cloudstorages`：`status`（`ATTACHED`/`IDLE`/`ARCHIVED`）、`storageId`、`lastContainerId`、`currentArchive`（含 `archiveId/status/containerId/operationId/fileName/path/usageBytes`）、`attachedCloudHostId`、`sizeGi/name/nameKey/pvcName/tenantId/resourceWorkspaceId/createdBy` | API-CHDS3、4 |
| `seedCloudContainerFixture(db, overrides)` | 直插 `cloudcontainers` 只读镜像：`_id`（与 host.containerId 对应）、`name/namespace/status/purpose/hostId/userId/tenantId/harnessTypes/storageArchiveStatus/storageArchiveId/storageArchiveFileName/storageArchiveUsageBytes/storageArchiveStartedAt/storageArchiveFinishedAt/image/createdAt/updatedAt`，用于构造 archive 对账证据（cloud-controller `GET /internal/containers/:id/archive` 读取） | API-CHDS3、4 |
| `seedGithubAccountFixture(db, user, repos)` | 直插 `githubaccounts` + `githubinstallations`（含两个授权仓库 `owner/repo`、`owner/repo2`），口径对齐 `cloud-host-workload.test.ts` | API-CHDS7、8 |
| `createInternalContainer(baseUrl, token, body)` / `deleteInternalContainer(baseUrl, token, id)` | cloud-controller `POST /internal/containers`（如 `purpose:'idle'` 或复用 harness 最小载荷）/`DELETE /internal/containers/:id` | API-CHDS1、11 |
| `postAgentInternal(path, body)` | 带 `INTERNAL_API_TOKEN` 调 agent-api 内部回调端点（ready/terminal） | API-CHDS3、4 |
| `readIndexes(collection)` / `readMigrationLedger(name)` | 列出集合索引 `{name,key,unique,partialFilterExpression}`、读 `migrations` 账本记录 | API-CHDS9 |
| `cleanupFixtures(db, ...)` | 按控制器/宿主/存储/容器/账号精确清理本用例文档（仅匹配本用例生成的 ObjectId/唯一后缀） | 全部 `finally` |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误用例断言 `errors[0].message` 逐字可读文案（`control plane unavailable` / `仅失败的操作可以重试` / `该云容器正在执行 Github 项目设置` / `Operation not found` 等）；MongoDB 与 cloud-controller 内部 REST 为持久化事实源；所有直写仅限本 spec §3 列出的夹具并在用例注释注明模拟语义；`waitFor` 超时即失败并输出用例 ID/实际上下文。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/个人全局工作区 | `createFrontUser()` 每次独立；用户 B 独立创建；团队工作区场景复用 `workspace.test.ts` 直插样板（团队租户 + 成员 + `x-workspace-id`） | 全部；API-CHDS8 |
| F2 | CloudHost 夹具 | `seedHostFixture`：控制器 `type:'cloud'`、`controllerworkspaces`、`cloudhosts`；`resourceWorkspaceId`=当前可见工作区、`tenantId`=用户租户、`controllerId`/`keyId` 为有效 ObjectId；`readyAt` 默认非空（未就绪场景显式 `null`）；`containerId` 可指向真实容器或伪 id | API-CHDS1~4、5~10、12 |
| F3 | 云存储/容器镜像夹具 | `seedCloudStorageFixture`：`status:'ATTACHED'`、`lastContainerId` 置空或指向不同 id（验证 pre-CAS 标识来源）、`currentArchive` 与容器证据 `archiveId` 一致；`seedCloudContainerFixture`：`_id` 为 pre-CAS containerId、`status:'online'`、`storageArchiveStatus:'succeeded'`、`storageArchiveId`/fileName/usageBytes 完整 | API-CHDS3、4 |
| F4 | 设置操作单夹具 | `seedCloudSetupOperation`：失败安装/GitHub 操作单、步骤状态矩阵（`SUCCEEDED`/`FAILED`/`PENDING`/`SKIPPED` 带 detail）；`containerId` 指向不存在 ObjectId 以触发确定云容器 404 非瞬态失败；`updatedAt` 显式设置避免排序歧义 | API-CHDS5、6、8、10、12 |
| F5 | GitHub 账号/仓库夹具 | `seedGithubAccountFixture`：`githubaccounts`（`userId`/`tenantId`/`workspaceId` 与当前用户工作区一致）+ `githubinstallations`（`repos` 含 `owner/repo`、`owner/repo2`） | API-CHDS7、8 |
| F6 | cloud-controller 容器夹具 | `createInternalContainer` 创建 `purpose:'idle'` 容器（可被 DELETE 200 销毁）；或 `seedCloudContainerFixture` 直插只读镜像用于 archive 对账与 GET 列表过滤；清理时 DELETE 幂等或删除夹具文档 | API-CHDS1、3、4、11 |
| F7 | 迁移/索引断言夹具 | 无额外夹具：读取运行期 `cloud_host_setup_operations` 索引；`migrations` 账本查询 `name:'050-cloud-host-setup-github-running-index'`；直插测试记录后用例 `finally` 删除 | API-CHDS9 |

> 直写白名单：仅 §3 夹具（模拟历史/失败/冲突/账号授权/云容器归档证据与受控回调前置）；**不直写目标接口待验证的写后状态替代 API 调用**（例如不直插 `STOPPED` 冒充 stop 返回、不直插 `RUNNING` 冒充重试结果）。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**`stopCloudHost` 销毁失败保持既有「control plane unavailable」与 `STOPPING`（不因孤儿清理 `ignoreNotFound` 放宽正常停止路径）**；**活跃终态回调存储对账使用 CAS 前 `host.containerId`，重复回调幂等且无存储宿主不报错**；**并发重试同一失败操作仅一个成功并入队，败者得到「仅失败的操作可以重试」且不重复执行**；**同一控制器同时至多一条 `RUNNING` 的 `githubSetup`，创建/重试冲突返回「该云容器正在执行 Github 项目设置」**；**步骤失败收尾不覆盖 `SUCCEEDED`/`SKIPPED` 步骤**；**部分唯一索引名称/键/unique/partial 条件与迁移声明精确一致，既有索引保留**；**跨用户/跨工作区不可见操作统一 `Operation not found`，不泄露存在性**。

### 4.1 云容器停止与终态存储联动（API-CHDS1~4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHDS1 | `stopCloudHost` 正常停止成功并清空容器标识（需 MONGODB_URI + CLOUD_CONTROLLER_URL/TOKEN + INTERNAL_API_TOKEN；`HARNESS_ENABLED=true`） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H（`controllerId`/`keyId`/`workspaceId`/`resourceWorkspaceId` 完整、`containerId` 待定）；调 cloud-controller `POST /internal/containers` 创建 `purpose:'idle'` 容器 C，并把 H.containerId 更新为 C.id；直插一条属于 H.controllerId 的未结束 `sessions` 文档；调 `stopCloudHost(id:H, force:true)` | mutation 无 errors；返回 `status='STOPPED'`、`containerId=null`；Mongo `cloudhosts` 对应文档 `status='STOPPED'`、`containerId=null`、`stoppedAt` 非空；该控制器会话全部 `status='ended'`；cloud-controller 侧 C 已进入销毁/终态（若仍存在 `DELETE` 幂等 200）；无其他用户/宿主文档被修改 |
| API-CHDS2 | `stopCloudHost` 销毁失败保持既有错误文案与 `STOPPING`（需 MONGODB_URI + CLOUD_CONTROLLER_URL/TOKEN） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H，`containerId` 设为合法但不存在的 ObjectId（cloud-controller `DELETE` 返回 404 `NOT_FOUND`）；调 `stopCloudHost(id:H, force:true)` | GraphQL 返回 error 且 `errors[0].message === 'control plane unavailable'`（既有口径）；Mongo 文档 `status='STOPPING'`、`containerId` 仍为原伪 id 未被清空、无 `stoppedAt`；不出现 `STOPPED`/`FAILED`；无未捕获异常/500 |
| API-CHDS3 | 活跃宿主终态回调使用 CAS 前 `containerId` 完成云存储对账（需 MONGODB_URI + CLOUD_CONTROLLER_URL/TOKEN + INTERNAL_API_TOKEN） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H：`readyAt` 非空、`containerId=C1`（有效 ObjectId 字符串）、`storageId=S`；`seedCloudStorageFixture` 建 S：`status:'ATTACHED'`、`attachedCloudHostId=H`、`lastContainerId=null`（或指向另一无关 id）、`currentArchive:{archiveId:'arch-chds3', containerId:C1, status:'PENDING', ...}`；`seedCloudContainerFixture` 直插 `_id=ObjectId(C1)`、`hostId=H`、`status:'online'`、`storageArchiveStatus:'succeeded'`、`storageArchiveId:'arch-chds3'`、`storageArchiveFileName:'archive-chds3.tar.gz2'`、`storageArchiveUsageBytes:1234`；调 `POST /internal/cloud-hosts/{H}/terminal` body `{ status:'stopped', storage:{ id:S } }`（`archiveStatus` 缺省/null） | 回调 HTTP 200，返回体 `status='STOPPED'`、`containerId=null`；Mongo `cloudhosts` `status='STOPPED'`、`containerId=null`；`waitFor` Mongo `cloudstorages` S：`status='ARCHIVED'`、`billingRate='HALF'`、`currentArchive.status='SUCCEEDED'`、`currentArchive.archiveId='arch-chds3'`、`attachedCloudHostId=null`（证明对账使用了 CAS 前 `C1`，未因 `containerId=null` 回退 `lastContainerId` 而误释放为 IDLE）；无 GraphQL/回调 500 |
| API-CHDS4 | 终态回调幂等、无存储宿主与 `lastContainerId` 兜底回归（需 MONGODB_URI + CLOUD_CONTROLLER_URL/TOKEN + INTERNAL_API_TOKEN） | 独立用户 A；① 宿主 H1 RUNNING 无 `storageId`、`containerId=C-dummy`；连续两次 `POST /internal/cloud-hosts/{H1}/terminal` `{status:'stopped'}`；② 宿主 H2 已 `STOPPED`、`containerId=null`、`storageId=S2`；`seedCloudStorageFixture` S2 `status:'ATTACHED'`、`lastContainerId=C2`、`currentArchive:{archiveId:'arch-chds4', containerId:C2, status:'PENDING'}`；`seedCloudContainerFixture` C2 `storageArchiveStatus:'succeeded'`、`storageArchiveId:'arch-chds4'`、fileName/usageBytes 完整；调 `POST /internal/cloud-hosts/{H2}/terminal` `{status:'stopped', storage:{ id:S2 }}` | ① 两次回调均 HTTP 200；H1 Mongo `status='STOPPED'`、`containerId=null`；第二次不产生 GraphQL/回调错误、无重复会话/存储错误（无存储宿主不调用存储服务、不报错）；② H2 回调 HTTP 200；`waitFor` S2 `status='ARCHIVED'`、`currentArchive.status='SUCCEEDED'`（`stopLocked` 已置空 `containerId` 时由 `lastContainerId` 兜底成立）；重复投递 S2 回调后 S2 仍 `ARCHIVED`、不产生额外操作/错误 |

### 4.2 设置操作并发重试、唯一约束与单步更新（API-CHDS5~8、10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHDS5 | 并发重试同一失败工作负载安装操作仅一个成功（需 MONGODB_URI；`HARNESS_ENABLED=true`） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H（`containerId` 指向不存在 ObjectId）；`seedCloudSetupOperation` 建 `kind:'installWorkload'`、`status:'FAILED'`、`hostId:H`、`controllerId:H.controllerId`、`workloadId` 为有效 ObjectId、`steps:[{key:'workload',status:'FAILED',detail:'failed'}]` 的操作单 OP；并发两次 `Promise.all([gql(RETRY,{id:OP},token), gql(RETRY,{id:OP},token)])` | 恰好 1 次无 errors 且返回 `id=OP`、`status='RUNNING'`、`steps[0]` 为 `{key:'workload',status:'PENDING',detail:null}`；另 1 次 error 且 `errors[0].message === '仅失败的操作可以重试'`；Mongo 最终仅 1 条 OP 文档（无重复/无新增操作单）；等待 runner 收敛后 OP 为 `FAILED` 或 `SUCCEEDED`（本夹具不存在容器应为 `FAILED`），但期间只发生一次重试入队（可观察 `steps[0]` 状态迁移不被第二次请求重置/覆盖）；无 `Operation not found` 或数据库原始错误 |
| API-CHDS6 | GitHub 设置并发重试保留 SUCCEEDED/SKIPPED 步骤（需 MONGODB_URI；`HARNESS_ENABLED=true`） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H（`containerId` 指向不存在 ObjectId）；`seedCloudSetupOperation` 建 `kind:'githubSetup'`、`status:'FAILED'`、`steps:[{key:'workload',status:'SUCCEEDED',detail:'Github'},{key:'gitSetup',status:'FAILED',detail:'old failure'},{key:'session',status:'SKIPPED',detail:'多 Harness 不自动创建会话'}]`，补齐 `accountId`/`repoFullName:'owner/repo'`/`targetPath:'/home/worker/workspace/owner/repo'`；并发两次 `retryCloudHostSetupOperation(id)` | 恰好 1 次无 errors 且返回 `status='RUNNING'`，`steps` 中 `workload` 仍 `SUCCEEDED`/detail `'Github'`、`session` 仍 `SKIPPED`/detail `'多 Harness 不自动创建会话'`、`gitSetup` 重置为 `PENDING`/detail `null`；另 1 次 error 为 `仅失败的操作可以重试`（或不得为原始数据库错误）；Mongo 中该控制器无第二条 RUNNING githubSetup；等待 runner 收敛后操作单可 `FAILED`（容器 404），但 `workload` 仍 `SUCCEEDED`、`session` 仍 `SKIPPED`（失败收尾不覆盖其他步骤） |
| API-CHDS7 | 同一云容器并发发起 GitHub 项目设置最多一个 RUNNING（需 MONGODB_URI；`HARNESS_ENABLED=true`） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H（`containerId` 指向合法不存在 ObjectId 或真实容器，`githubAccountId:null`）；`seedGithubAccountFixture` 建账号与授权仓库 `owner/repo`、`owner/repo2`；并发两次 `setupCloudHostGithubProject`（同一 `controllerId`、同一 `accountId`、`repoFullName` 分别为 `owner/repo` 与 `owner/repo2`，`targetPath:'/home/worker/workspace'`，`createSession:false`） | 恰好 1 次无 errors 并返回操作单 `status='RUNNING'`、`kind='GITHUB_SETUP'`；另 1 次 error 且 `errors[0].message === '该云容器正在执行 Github 项目设置'`（若按实现竞争窗口命中账号锁定以外的唯一约束也必须是该文案；不得出现 `E11000`/`duplicate key`/`internal error`）；Mongo `cloud_host_setup_operations` 该控制器 `kind:'githubSetup',status:'RUNNING'` 文档数量恰好 1；`cloudhosts.githubAccountId` 等于该账号 id（既有锁定语义不变）；无第三条/第二条 RUNNING 记录 |
| API-CHDS8 | GitHub 重试与已有 RUNNING 冲突映射 + 跨用户/工作区越界（需 MONGODB_URI；`HARNESS_ENABLED=true`） | 权限：用户 A（团队工作区 normal 上下文成员）与用户 B（独立租户）、用户 C（同团队非成员或不同工作区上下文），按 `workspace.test.ts` 样板直插团队租户/成员/工作区；宿主 H 归属 A 并位于 normal 工作区，`seedCloudSetupOperation` 建失败 githubSetup OP（hostId=H）；① 先 `seedCloudSetupOperation` 建另一条 `kind:'githubSetup',status:'RUNNING'` 同 controllerId 记录 RUNNING-OP；A 调 `retryCloudHostSetupOperation(OP)`；② 清理 RUNNING-OP 后，B 用 B token 调 `retryCloudHostSetupOperation(OP)`；③ 团队成员在全局工作区上下文（`x-workspace-id` 指向全局工作区）调 `retryCloudHostSetupOperation(OP)`；④ 非成员 C 调 `retryCloudHostSetupOperation(OP)` | ① error 且 `errors[0].message === '该云容器正在执行 Github 项目设置'`；OP Mongo 仍 `status='FAILED'`/原 error 不变、步骤未被重置/未被覆盖；RUNNING-OP 仍在、无第二条 RUNNING；②③④ error 均为 `Operation not found`（不泄露存在性/不泄露宿主归属），OP 与宿主无任何 DB 变更；清理后 A 正常上下文可重试（可选正向断言：能返回 RUNNING 或受唯一索引允许） |
| API-CHDS9 | 部分唯一索引运行期形态、DB 约束组合与迁移 050 账本（需 MONGODB_URI） | 读取 `listIndexes('cloud_host_setup_operations')` 与 `migrations` 集合：`readMigrationLedger('050-cloud-host-setup-github-running-index')`；直插测试记录（同一 controllerId 两条 RUNNING githubSetup 期望第二条 11000；同 controllerId 两条 RUNNING installWorkload 允许；同 controllerId 一条 RUNNING + 一条 SUCCEEDED githubSetup 允许；不同 controllerId 各一条 RUNNING githubSetup 允许），`finally` 清理 | 索引 `cloud_host_setup_github_running` 存在：`key` 等于 `{controllerId:1, kind:1}`、`unique:true`、`partialFilterExpression` 等于 `{kind:'githubSetup', status:'RUNNING'}`；既有 `controllerId_1_status_1` 与 `userId_1_createdAt_-1` 索引仍存在；迁移账本存在 `name:'050-cloud-host-setup-github-running-index'` 记录（含 `executedAt`）；第二条 RUNNING githubSetup 插入被 MongoDB 以 `code=11000` 拒绝；其他组合全部成功插入且无约束误伤；文档无字段结构变化（测试记录已清理） |
| API-CHDS10 | 失败收尾单步更新不覆盖 SUCCEEDED/SKIPPED；非瞬态错误立即失败且可重试（需 MONGODB_URI；`HARNESS_ENABLED=true`） | 独立用户 A；`seedHostFixture` 建 RUNNING 宿主 H，`containerId` 指向不存在 ObjectId；`seedCloudSetupOperation` 建 `kind:'githubSetup'`、`status:'FAILED'`、`steps:[{key:'workload',status:'SUCCEEDED',detail:'Github'},{key:'gitSetup',status:'FAILED',detail:'old'},{key:'session',status:'SKIPPED',detail:'多 Harness 不自动创建会话'}]`，补齐 githubSetup 所需字段；记录开始时间；调 `retryCloudHostSetupOperation(OP)`；`waitFor`（≤10s 轮询 `cloudHostSetupOperation(OP)`）至 `status='FAILED'` | retry 调用无 errors 且立即返回 `RUNNING`；随后 `waitFor` 在 ≤10s 内收敛为 `FAILED`（非瞬态 cloud-controller 404 立即失败，未被当作瞬态长时间退避；错误摘要脱敏、长度 ≤512、不含 token/堆栈/Authorization）；`steps` 中 `workload` 保持 `SUCCEEDED`/detail `'Github'`，`session` 保持 `SKIPPED`/detail `'多 Harness 不自动创建会话'`，`gitSetup` 为 `FAILED`/detail 为可读脱敏错误；Mongo 操作单仅目标步骤变化，其他步骤 detail 未被旧快照覆写；再次调用 retry 可返回 RUNNING（可重试语义保持）或若测试环境 runner 仍占用冲突则按既有规则；无 GraphQL 500/内部异常 |

### 4.3 内部接口基础能力与契约回归（API-CHDS11~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CHDS11 | 孤儿清理依赖的 cloud-controller 内部 REST 能力回归（需 MONGODB_URI + CLOUD_CONTROLLER_URL/TOKEN） | ① `GET /internal/containers?hostId=<唯一H1>` 与 `?hostId=<唯一H2>`：分别 `seedCloudContainerFixture` 插入两个 hostId 不同的容器镜像；② `DELETE /internal/containers/<不存在id>`；③ `POST /internal/containers` 创建 `purpose:'idle'` 容器 C，再连续两次 `DELETE /internal/containers/{C.id}` | ① 各自查询 HTTP 200 且仅返回对应 hostId 的容器（另一 hostId 不出现；证明按 hostId 过滤可用于孤儿清理且不跨宿主）；② HTTP 404 且 `error='NOT_FOUND'`；③ 首次删除 HTTP 200、响应 `success:true`（可含 `deletedJob` 布尔）；第二次删除仍 HTTP 200（终态幂等）；无新增/修改契约字段（不因本次改动改变内部 REST 响应形态） |
| API-CHDS12 | 既有 GraphQL 字段/错误文案与权限口径回归（需 MONGODB_URI；`HARNESS_ENABLED=true`） | 独立用户 A、B；① 无 token 调 `cloudHostSetupOperation(id)`/`retryCloudHostSetupOperation(id)`；② A 用不存在的 ObjectId 调 `retryCloudHostSetupOperation`；③ A 对自己 `status:'RUNNING'` 操作单调 `retryCloudHostSetupOperation`；④ A 调 `cloudHostSetupOperation(OP)` 查询 `id kind status steps { key status detail } sessionId error createdAt updatedAt`；⑤ A 调 `setupCloudHostGithubProject` 传非法仓库格式/非法前缀（`targetPath:'relative/path'`、`repoFullName:'not-a-repo'`）；⑥ B 用 A 的宿主/操作单调 `retryCloudHostSetupOperation` 与 `cloudHostSetupOperation` | ① error `Not authenticated`（既有口径）；② error `Operation not found`；③ error `仅失败的操作可以重试`；④ 无 errors，字段集合与既有契约一致（含 `GITHUB_SETUP`/`INSTALL_WORKLOAD` 枚举映射、steps detail 可空），无新增/缺失必填字段；⑤ error 分别为既有 `仓库格式应为 owner/repo` 与 `前缀地址必须以 / 或 ~ 开头`；⑥ B 对 A 操作 `retryCloudHostSetupOperation` error `Operation not found`，`cloudHostSetupOperation` 返回 `null`（或既有不可见口径）且无 DB 写入；全程无 GraphQL 500/内部错误 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **停止路径失败**：`stopCloudHost` 成功场景未返回 `STOPPED` / `containerId` 未清空 / 会话未结束；失败场景未保持 `STOPPING` 或 `containerId` 被误清空、错误文案偏离 `control plane unavailable`、出现未捕获异常/500。
2. **终态存储联动失败**：active 终态回调后存储仍为 `IDLE`/`ATTACHED` 未按预期收敛 `ARCHIVED`（证明未使用 CAS 前 containerId 或错误回退 `lastContainerId`）；`billingRate` 非 `HALF`；`currentArchive.status` 非 `SUCCEEDED`；重复回调产生错误或重复状态变更；无存储宿主回调报错/产生无关存储写入。
3. **重试并发失败**：并发重试出现 2 次成功、失败方文案不是 `仅失败的操作可以重试`、失败方仍触发入队导致重复状态迁移/重复执行；胜者响应步骤未保留 `SUCCEEDED`/`SKIPPED` 或未将其他步骤重置 `PENDING`；最终出现重复操作单；出现原始 Mongo E11000/内部错误文案。
4. **GitHub 设置互斥失败**：同控制器并发创建/重试产生 2 条 RUNNING githubSetup 或 claim 成功 2 次；冲突提示不是 `该云容器正在执行 Github 项目设置`；失败操作被错误改为 RUNNING；账号锁定语义被破坏。
5. **越界/权限失败**：跨用户/跨工作区/团队非成员可见或可重试他人操作（未返回 `Operation not found`），或未登录未返回 `Not authenticated`；越界请求造成任何 DB 写入。
6. **索引/迁移失败**：`cloud_host_setup_github_running` 缺失/键或 partial/unique 不一致；既有索引缺失；DB 未拒绝第二条同控制器 RUNNING githubSetup 或误伤 installWorkload/SUCCEEDED/不同控制器；迁移账本缺少 050 记录。
7. **单步失败/非瞬态失败**：失败收尾覆盖 `SUCCEEDED`/`SKIPPED` 步骤或 detail；非瞬态 404 后长时间不收敛（超过 `waitFor` 10s 窗口）；错误摘要含 token/堆栈/超 512；操作无法再次重试或被错误标记 SUCCEEDED。
8. **内部接口/回归失败**：`GET /internal/containers?hostId=` 返回其他 hostId 容器或过滤失效；`DELETE` 未知容器非 404 或不幂等；GraphQL 字段/错误文案偏离既有契约；出现 GraphQL 500/内部错误。
9. **测试自身失败**：未使用独立用户/夹具/唯一后缀导致跨用例污染；依赖用例缺必需环境变量却未显式 skip 并标注；用固定短 sleep 代替 `waitFor`；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言/跳过失败用例冒充通过；直写白名单外数据伪造接口写入或绕过被测 API（含直接改 `cloudhosts` 状态冒充 stop/retry/terminal 结果）。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务。重跑前确认服务/Mongo/cloud-controller 状态，必要时重启 Aspire。
- **隔离**：每个用例独立 `createFrontUser`、独立宿主/控制器/操作单/存储/容器/账号夹具与唯一名称；需要承接的链路在单用例内完成；用例结束在 `finally` 清理 Mongo 文档与 cloud-controller 容器；清理失败只输出可读上下文。
- **事实源**：GraphQL 与内部回调为被测接口；MongoDB（`cloudhosts`/`sessions`/`cloud_host_setup_operations`/`cloudstorages`/`cloudcontainers`/索引/`migrations`）与 cloud-controller 内部 REST 为持久化/能力事实源；缺失 `MONGODB_URI` 时整组显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」；缺 `CLOUD_CONTROLLER_*`/`INTERNAL_API_TOKEN`/`HARNESS_ENABLED` 时对应用例显式 skip 并标注缺失变量，不静默早退。
- **直写白名单**：仅限 §3 所列夹具（宿主/操作单/存储/云容器镜像/账号仓库/团队工作区夹具、受控终态回调与容器创建删除）；不直写目标接口待验证的写后状态替代 API 调用。
- **确定性**：异步收敛统一用 `waitFor`（终态回调/重试/失败收敛超时 10s~30s，轮询间隔 100~300ms），超时失败输出用例 ID/目标字段/当前 DB 值；不使用固定短 sleep 作为通过条件；并发重试用同一 `Promise.all` 同时发起，避免人为先后顺序；runner 异步入队用例等待其收敛（或确认不再影响清理）后再清理夹具，避免污染下一用例。
- **敏感信息**：不打印/断言完整 token/secret/请求体；错误摘要断言不含 `Authorization`/`Bearer `/`token=` 等敏感片段与堆栈；日志/DB 断言遵循 `contracts/observability.md` 脱敏口径。
- **执行顺序**：按 `API-CHDS1~12` 顺序执行便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例（可先 RED），修复实现后必须全量通过；通过标准 = 本 spec 全部非 skip 用例通过 + 既有 `tests/api` 全量回归通过 + 前端 L1/L2 回归与 E2E 精选回归通过（串行）。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| 销毁超时失败路径兼容与停止状态机（计划 §3.2.1、§8.1 F1~F3、C1；耗时/日志单测见 T-845-CCL） | API-CHDS1、2、11、12 |
| 终态 `previousContainerId` 快照传递、存储对账分支与幂等（计划 §3.2.1 `callbacks.ts`、§8.1 F4/F5、C3） | API-CHDS3、4 |
| `retryInstall`/`retry` 原子 CAS 单胜者、败者文案、步骤保留重置（计划 §3.2.1、§8.1 F6、C5） | API-CHDS5、6、10 |
| GitHub 设置同容器并发互斥、创建/重试唯一冲突映射、宿主可见性/越界（计划 §3.2.1、§8.1 F6/F11、C4） | API-CHDS7、8、12 |
| 部分唯一索引运行期形态、DB 约束组合、迁移 050 账本与既有索引（计划 §3.2.1、§6、§8.1 F11/F12、C9） | API-CHDS9 |
| `updateStep`/`fail` 单步原子更新、不覆盖 SUCCEEDED/SKIPPED、非瞬态错误快速失败（计划 §3.2.1、§5 测试矩阵、C8） | API-CHDS10 |
| 孤儿清理/轮询瞬态重试/减写/销毁 180s 配置与脱敏日志（计划 §3.2.1、§5 测试矩阵） | 不在本 spec（API-CHDS11 回归所依赖内部接口）；由 T-845-CFG/CCL/ORPHAN/ORPHAN-L/POLL/IDX 单测覆盖 |
| 既有字段/错误文案/GraphQL 契约零变更与权限口径（计划 §3.1、§3.2.1、§8.1 F14） | API-CHDS2、8、12 + 既有 `tests/api` 回归 |
