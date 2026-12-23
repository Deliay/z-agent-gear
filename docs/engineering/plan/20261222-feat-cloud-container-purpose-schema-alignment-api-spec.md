---
description: 容器运行时实例用途识别与内部数据一致性修复（Issue #848）后端 API 集成测试 spec——范围、环境、数据准备、API-CPSA1~8 用例清单与断言、失败判定与执行纪律；覆盖 admin-api 在线用途映射 HARNESS/Harness 展示口径、GraphQL 枚举与仅 IDLE 启动限制、admin-api/agent-api 只读 CloudContainer 镜像读取与 cloudcontainers 索引纪律、agent-api 云容器/云存储内部回调共享 Bearer 鉴权与双鉴权端点回归、CloudHost 公开错误白名单大小写变体透传与工作目录错误码回归
type: Permanent
tags: [云容器, GraphQL 枚举, 只读镜像, 内部鉴权, 错误白名单, API 测试]
---

# 容器运行时实例用途识别与内部数据一致性修复 - API 集成测试 Spec（spec-cloud-container-purpose-schema-alignment-api）

**功能名称**：容器运行时实例用途识别与内部数据一致性修复（Issue #848）
**关联 PRD**：[[../../product/draft/20261222-cloud-container-purpose-schema-alignment.md]]
**关联实现计划**：[[20261222-feat-cloud-container-purpose-schema-alignment.md]]
**关联技术提案**：[[../proposals/20261222-feat-cloud-container-purpose-schema-alignment.md]]
**关联 Issue**：[Deliay/z-agent-gear#848](https://github.com/Deliay/z-agent-gear/issues/848)
**Spec 版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-container-purpose-schema-alignment`
**主 PR**：[Deliay/z-agent-gear#868](https://github.com/Deliay/z-agent-gear/pull/868)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`docs/knowledges/domain/02-上下文地图.md`（只读镜像与用途映射/内部鉴权/错误收敛口径）与 `contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`。

> 本 spec 是 [[20261222-feat-cloud-container-purpose-schema-alignment.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts` 落地 `API-CPSA1~8`，夹具与 helper 收敛在 `tests/api/src/admin-api/cloud-container-purpose-schema-alignment-support.ts`。
> 契约口径以 `contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md` 与技术提案 §3（API 契约设计）/§4（数据模型）/§5（核心流程）为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/admin-api/helpers.ts`（`adminGql` / `adminGqlRequest` / `ensureAdminLogin`）、`tests/api/src/support/front-users.ts`（`createFrontUser` / `agentApiBaseUrl`）、`tests/api/src/agent-api/funding.ts`（`fundFrontUser`）、`tests/api/src/support/workspace-fixtures.ts`（`personalGlobalWorkspaceId`）、`tests/api/src/agent-api/cloud-container-lifecycle-reliability-support.ts`（`postAgentInternalRaw`/`postAdminInternalRaw`/`postCloudController`/`deleteCloudControllerContainer`/`ensureHarnessWorkload`/`createHarnessContainerForHost`/`readIndexes`）、`tests/api/src/agent-api/cloud-host-list-query-performance-support.ts`（`seedCloudHost`/`seedCloudContainer`/`seedCloudStorage`/`seedController`/`gql`/`gqlError`/`waitFor`/`getDb`/`oid`）、`tests/api/src/agent-api/working-directory-cloud-container-support.ts`（`registerFakeController`/`createWorkingDirectory`）。只新增本需求夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| `admin-api` 在线容器列表用途映射：`cloud-controller` 返回 `purpose:'harness'` → GraphQL `purpose: HARNESS`；含 `IDLE` 回归与控制面在线状态 | admin-api GraphQL `adminCloudContainers { id name status purpose refId createdAt connectedAt exitedAt exitReason currentWorkloadName workloads { id name } }`、`adminCloudContainerControlPlane { online message }`；cloud-controller 内部 REST `POST/DELETE /internal/containers` | API-CPSA1、8 |
| `admin-api` GraphQL 契约枚举可接收/返回 `HARNESS`，`adminStartCloudContainer` 仍仅接受 `IDLE`（`HARNESS`/`WORKFLOW` 等返回既有「该任务类型暂未开放」且不调用控制面/不写入容器） | admin-api GraphQL `adminStartCloudContainer(purpose: CloudContainerPurpose!, ...)`、`adminCloudContainers`；MongoDB `cloudcontainers` 文档计数 | API-CPSA2、8 |
| `admin-api` / `agent-api` 只读 `CloudContainer` 镜像读取口径：`agentGearVersion`、`workloadInstalling`、`mustFailure`/ObjectId 工作负载字段/timestamps 仓库读取；读取不修改 `cloudcontainers` 文档；`cloudcontainers` 索引形态保持写入方声明、无只读侧新增/冲突索引 | agent-api GraphQL `myCloudHosts` / `cloudHost(id)`；MongoDB `cloudhosts`/`cloudcontainers`/`cloudworkloads` 文档与 `listIndexes('cloudcontainers')` | API-CPSA3 |
| `agent-api` 云容器内部回调统一 Bearer 鉴权：`POST /internal/cloud-hosts/:id/ready` / `terminal` 无/错误/空 token → 401 `UNAUTHORIZED` 且不进入业务；合法 token 保持 200/幂等 | agent-api 内部 REST `/internal/cloud-hosts/:id/{ready,terminal}`；MongoDB `cloudhosts`/`sessions` | API-CPSA4、8 |
| `agent-api` 云存储内部回调统一 Bearer 鉴权：`POST /internal/cloud-storages/:storageId/{archives,usage,restores}` 无/错误 token → 401 且不进入业务；合法 token 后既有 400/404 校验语义不变 | agent-api 内部 REST `/internal/cloud-storages/:storageId/{archives,usage,restores}`；MongoDB `cloudstorages` | API-CPSA5、8 |
| `github-credential` / `commit-identity` 双鉴权端点行为不变（服务令牌路径可用、拒绝状态 401、未知/无绑定 404/`unset` 语义保持不变；Controller key 分支由既有 API/route 回归覆盖） | agent-api 内部 REST `/internal/cloud-hosts/:controllerId/{github-credential,commit-identity}`；MongoDB `cloudhosts`/`controllers` | API-CPSA6 |
| `CloudHost` 公开错误白名单大小写变体原样透传；移除不可达分支不改变工作目录领域错误码/文案 | agent-api GraphQL `cloudHostIssuesLinkages(controllerId)`、`upgradeCloudHostAgentGear(controllerId)`、`createWorkingDirectory`、`toggleWorkingDirectory`/`setWorkingDirectoryDefaultBranch`；MongoDB `workingdirectories` | API-CPSA7 |
| 管理端/前台鉴权守卫与契约字段回归；内部端点既有 404/400 响应与无敏感泄露、拒绝请求无 DB 写入 | admin-api `/graphql`、agent-api `/graphql` 与内部 REST | API-CPSA8 |

### 1.2 不在本 spec 范围

- **控制面不可达的进程级降级**：`admin-api` 控制面离线降级读取 `cloudcontainers` 落库文档需要改变服务连通性/重启 Aspire，不在共享 API 套件强制制造；由后端单测确定性覆盖（`servers/admin-api/src/graphql/resolvers/cloud-container.test.ts` 的 `ControlPlaneUnavailableError` + stored doc `purpose:'harness'`、`cloud-controller-client.test.ts` 的 `mapCloudContainer` stored doc/未知回落）。本 spec 验证在线映射及同一映射入口的 API 可观察结果。
- **未知 GraphQL 枚举兜底**：`cloud-controller` 只接受白名单用途，无法通过真实内部 REST 创建未知用途；`mapCloudContainer` 未知 purpose/status 安全回落由单元测试覆盖。
- **内部错误（不在公开名单）收敛**：通过真实 API 不易稳定触发未预期异常；`toCloudHostGraphQLError` 对未知错误（如 `MongoServerError`/`UPGRADE_SECRET_LEAK`）收敛为 `internal error` 由 `presenter.test.ts` 与既有 `cloud-host-service.test.ts` 单测覆盖。API 层只验证名单内大小写变体与已知业务错误透传、工作目录错误码不变。
- **Controller key 双鉴权全链路**：需预置真实 Controller key 哈希/缓存与 Redis 状态，且不会产生额外业务价值；由既有 `tests/api/src/agent-api/github.test.ts`、`github-project-token.test.ts` 与 `servers/agent-api/src/routes/internal-cloud-host.test.ts`（Controller key 分支）回归锁定；本 spec 验证服务令牌路径、拒绝状态与端点可达性。
- **只读镜像声明本身（`autoIndex:false`/字段类型）**：无法仅通过 HTTP 观察 Mongoose schema 声明；由 `admin-api`/`agent-api` `models/cloud-container.test.ts` 单测锁定；本 spec 只验证运行期读取结果、`cloudcontainers` 索引形态与无冲突/无写入副作用。
- **前端 UI/L2 页面展示与启动对话框选项**：由 `apps/admin-web` 单元测试（L2）覆盖（`Harness` 文案展示、启动对话框仅 `IDLE`）；本 spec 不重复 UI 用例。
- **真实 K8s / 真实 worker / 真实 Agent / GitHub 真实签发**：cloud-controller 以 `K8S_ENABLED=false` + InMemory K8s 运行；harness 容器创建/销毁通过内部 REST 完成，不等待真实 worker 注册；`github-credential` 不触发真实 GitHub token 签发（无绑定/未知主机路径即可验证双鉴权不误拦截）。
- **性能墙钟 SLA / 压测**：不设慢用例；所有收敛用 `waitFor`，不以固定短 sleep 作通过条件。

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
pnpm --dir tests/api test -- run src/admin-api/cloud-container-purpose-schema-alignment.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 重跑前确认 Aspire 服务、Mongo、Redis 状态；必要时重启 Aspire；不修改服务进程级环境变量。
- 用例依赖独立用户 `createFrontUser` + 唯一后缀（ObjectId/时间戳）构造 hostId/controllerId/containerId/storageId/name；夹具文档与 cloud-controller 容器在 `finally` 清理；禁止跨用例共享可变状态；承接链路（创建容器→查询→销毁；错误请求→状态不变→合法请求）在单用例内完成。
- 对已存在的共享服务数据：不删除/修改非本用例创建的集合文档；不执行 `db.dropDatabase()`、不调用 `syncIndexes` 等破坏共享状态操作；只读索引断言使用 `listIndexes`。
- `github-credential`/`commit-identity` 用例不创建真实 GitHub 绑定/不触发外网调用；`cloudHost` 查询使用直插 host/controller 夹具，不依赖真实 worker。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `ADMIN_API_URL` | 必需（API-CPSA1/2/8） | admin-api GraphQL 地址（默认 `http://localhost:10003/graphql`） |
| `CLOUD_CONTROLLER_URL` | 必需（API-CPSA1/2/3；container 创建/清理） | cloud-controller 基础地址（不带 `/graphql`/尾斜杠） |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | 必需（同 `CLOUD_CONTROLLER_URL` 用例） | cloud-controller 内部 REST Bearer token（与 Aspire `internal-api-token` 同源） |
| `INTERNAL_API_TOKEN` | 必需（全部用例开户与 internal REST；以及 `ADMIN_API_URL` 辅助） | agent-api/admin-api/cloud-controller 内部鉴权与用户开户；缺失时用例显式 skip/失败并标注，不静默假绿 |
| `ADMIN_INITIAL_PASSWORD` | 管理端登录辅助需要（按 `admin-api/helpers.ts` 既有口径） | admin 初始口令（`ensureAdminLogin` 首次归一化改密时使用；已归一化环境可缺省） |
| `MONGODB_URI` | 必需（API-CPSA1~8 夹具/状态/索引断言） | 直读/直写 `cloudhosts`/`cloudcontainers`/`cloudworkloads`/`cloudstorages`/`sessions`/`workingdirectories`/`billingaccounts` 及 `listIndexes`；缺失时相关用例显式 `it.skipIf(!HAS_MONGO)` 并标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 可选（仅既有 helper/双鉴权 Controller key 回归外部依赖，本 spec 新用例不直接读写 Redis） | 若缺失不影响本 spec 核心断言；Controller key 既有套件按其原有 skip 口径执行 |
| `CLOUD_STORAGE_ENABLED` | 可选（默认 `true`） | 为 `'false'` 时 API-CPSA5 的存储回调业务分支显式 skip 并标注 |
| `HARNESS_ENABLED` / `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` | 不需要 | 不调用 `createCloudHost`、不启动真实 K8s/worker、不调用真实 GitHub；harness 容器经 cloud-controller 内部 REST 创建并落库 InMemory 状态 |
| 新增环境变量（测试套件自身） | **无** | 被测服务本次新增环境变量为零；本 spec 不引入测试专用开关 |

### 2.3 helpers（置于 `cloud-container-purpose-schema-alignment-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `adminGql` / `adminGqlRequest` / `ensureAdminLogin`（复用 `admin-api/helpers.ts`） | 管理员登录态（自动归一化改密）、GraphQL 请求（`data`/`errors`） | API-CPSA1/2/8 |
| `createFrontUser` / `fundFrontUser` / `personalGlobalWorkspaceId`（复用） | 独立前台用户（personal 租户/全局工作区）、计费余额、个人全局工作区 id | API-CPSA3~8 |
| `gql` / `gqlError` / `getDb` / `oid` / `waitFor` / `sleep`（复用 `cloud-host-list-query-performance-support.ts`） | agent-api GraphQL 请求、错误提取（`message`/`code`）、Mongo 连接、ObjectId、轮询收敛 | API-CPSA3~8 |
| `seedController` / `seedCloudHost` / `seedCloudContainer` / `seedCloudStorage`（复用/包装） | 直插 `controllers`/`controllerworkspaces`/`cloudhosts`/`cloudcontainers`/`cloudstorages`：可指定 `status`、`harnessTypes`、`workspaceId`/`resourceWorkspaceId`、`containerId`、`createdAt/updatedAt`、`agentGearVersion`、`currentWorkloadName` 等 | API-CPSA3~8 |
| `postAgentInternalRaw` / `postAdminInternalRaw` / `postCloudController` / `deleteCloudControllerContainer`（复用生命周期 support） | 带/不带 Bearer 调用内部 REST；创建/删除 cloud-controller 容器；返回原始 `Response` 供状态码/JSON 断言 | API-CPSA1/2/4/5/6/8 |
| `ensureHarnessWorkload` / `createHarnessContainerForHost`（复用） | 确保 `cloudworkloads` 存在合法 harness 工作负载；`POST /internal/containers` 创建 `purpose:'harness'` 容器（带 `hostId/hostName/harnessTypes/containerApiKeyId/expiresAt/agentGearMinVersion/secrets/workloadPlan`）并返回容器 id | API-CPSA1、2 |
| `createIdleContainer`（新增薄封装） | `POST /internal/containers` `{purpose:'idle'}` 创建普通容器并返回 `{id,...}`；清理 `DELETE /internal/containers/:id` | API-CPSA1、2 |
| `readIndexes(db, collection)`（复用/本地等价） | `collection.indexes()` 转 `{name, key, unique, expireAfterSeconds, partialFilterExpression}` | API-CPSA3 |
| `readCloudContainer(db, id)` / `snapshotDoc`（新增薄封装） | 直读/快照 `cloudcontainers` 文档用于只读不修改与拒绝请求无副作用断言 | API-CPSA3、4、5 |
| `CREATE_WORKING_DIRECTORY` / `createWorkingDirectory` / `registerFakeController`（复用 `working-directory-cloud-container-support.ts`） | 注册 fake 控制器、创建重复/正常工作目录；GraphQL 错误码断言 | API-CPSA7 |
| `cleanupFixtures(db, ids)` | 统一删除本用例创建的 `cloudhosts`/`cloudcontainers`/`cloudstorages`/`sessions`/`controllers`/`controllerworkspaces`/`workingdirectories`/`cloudworkloads` 临时工作负载 | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message`（必要时 `extensions.code`）；MongoDB/内部 REST 响应为事实源；所有直写仅限本 spec §3 明确列出的夹具并在用例注释注明模拟语义；`waitFor` 超时即失败并输出用例 ID、目标字段与当前文档值；不打印完整 token/secret/请求体/Authorization 头。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/个人全局工作区 | 每用例 `createFrontUser()` 独立创建；需要余额时 `fundFrontUser`；工作区 id 用 `personalGlobalWorkspaceId(db, userId)` | 全部用例 |
| F2 | cloud-controller 容器夹具 | `ensureHarnessWorkload(db)` 获取/插入 `cloudworkloads` 工作负载对象（`workloadKind:'harness'`/合法 `_id` 与脚本定义）；`createHarnessContainerForHost` 以 `purpose:'harness'` + 唯一 `hostId`/`userId`/`tenantId` + `hostName/harnessTypes:['opencode']/containerApiKeyId/expiresAt/agentGearMinVersion/secrets:{hostEndpoint,hostKey,modelApiKey,modelBaseUrl,modelIds,modelContextLengths,defaultWorkspace}/workloadPlan:[{workloadId,params:{},implicit:false,required:false}]` 创建；普通容器用 `createIdleContainer({purpose:'idle'})` 创建；结束 `DELETE /internal/containers/:id` 并清理临时 `cloudworkloads` 行 | API-CPSA1、2 |
| F3 | CloudHost/Controller/Workspace 夹具 | `seedCloudHost(db, user, overrides)` 直插 `cloudhosts`：`_id/userId/tenantId/name/harnessKeys/harnessTypes/status/controllerId/keyId/workspaceId/workingDirectoryId/resourceWorkspaceId/containerId/defaultSessionId/createDefaultSession/readyAt/stoppedAt/deletedAt/createdAt/updatedAt`；按场景指定 `STARTING`/`RUNNING`、`containerId` 与 `controllerId` 有效 ObjectId；`seedController` 插 `controllers`/`controllerworkspaces` 支持 ready 默认会话与 internal 路由查询；`seedCloudHost` 可用 `personalGlobalWorkspaceId` 作为 `resourceWorkspaceId` | API-CPSA3、4、6、7、8 |
| F4 | `cloudcontainers` 只读镜像夹具 | `seedCloudContainer(db, overrides)` 直插 `cloudcontainers`：`_id`（与 host `containerId` 对应的 ObjectId）、`hostId`、`purpose:'harness'|'idle'`、`status`、`currentWorkloadName`、`agentGearVersion`、`mustFailure`、`workloadIds:[ObjectId]`、`workloadPlan:[{workloadId:ObjectId,params:{},implicit:false,required:false}]`、`createdAt/updatedAt`；用于验证 agent-api 只读读取与不修改文档；`workloadInstalling` 场景同一 hostId 插两条 `status:'initializing'`、`createdAt` 递增的容器（名称 old/new） | API-CPSA3 |
| F5 | `cloudstorages` 夹具 | `seedCloudStorage(db, user, overrides)` 直插 `cloudstorages`（`status:'ATTACHED'` 或 `IDLE`、`attachedCloudHostId`、`attachedControllerId`、`resourceWorkspaceId`、`tenantId`/`createdBy`、`sizeGi:10`、`currentArchive:null`、`currentRestore:null` 等），记录快照；用于 API-CPSA5 拒绝/校验/保持状态不变 | API-CPSA5、8 |
| F6 | 工作目录/假控制器夹具 | `registerFakeController(token, opts)` 注册 fake 控制器（复用既有 socket fake 样板）；`createWorkingDirectory(token, controllerId, path)` 创建目录，重复同 path 触发 `Working directory already exists`；不存在/无权限引用触发 `Working directory not found`；`clearWorkingDirectories` 清理 | API-CPSA7 |
| F7 | 索引观察夹具 | `readIndexes(db, 'cloudcontainers')` 只读查询；不断言/不删除写入方索引；记录 key 签名集合与 `unique` 标记；不写 `cloudcontainers` 索引 | API-CPSA3 |

> 清理顺序：先删除 cloud-controller 容器（会触发自身 outbox/回调，按需清理对应 outbox 文档）与本用例的 `cloudhosts`/`cloudcontainers`/`cloudstorages`/`workingdirectories`/`sessions`/`controllers`/`controllerworkspaces`，再删除临时 `cloudworkloads` 行；清理失败输出可读上下文但不掩盖断言失败。禁止删除/重置共享集合中非本用例数据。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**`purpose:'harness'` 经 admin-api 在线代理映射为 `HARNESS`（不回落 `IDLE`），`idle` 仍为 `IDLE`**；**GraphQL 枚举接受 `HARNESS`，但 `adminStartCloudContainer` 仅允许 `IDLE`：非 `IDLE` 返回既有「该任务类型暂未开放」且不调用控制面、不新增容器**；**只读服务不写 `cloudcontainers`、不新增索引/唯一约束，读取 `agentGearVersion`/`workloadInstalling` 字段正确且文档不变**；**内部云容器/云存储回调无/错误/空 token 一律 401 `UNAUTHORIZED` 不进入业务；合法 token 后既有 200/400/404/幂等语义不变；双鉴权端点服务令牌路径不被误拦截**；**公开错误大小写变体原样透传，工作目录错误码保持不变，不泄露凭证或内部错误细节**。

### 4.1 admin-api 用途映射与启动限制（API-CPSA1~2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPSA1 | admin-api 在线列表映射 `harness → HARNESS` 与 `idle → IDLE` 回归（需 MONGODB_URI + ADMIN_API_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | `ensureAdminLogin()` 取管理员 token；`createFrontUser()` 取独立 user（`userId`/`tenantId`）；`ensureHarnessWorkload(db)`；`createHarnessContainerForHost` 创建 `purpose:'harness'`、唯一 `hostId` 容器 **H**（记录返回 id/name）；`createIdleContainer` 创建 `purpose:'idle'` 容器 **I**；调 admin GraphQL `adminCloudContainers { id name status purpose refId createdAt connectedAt exitedAt exitReason currentWorkloadName workloads { id name } }` 与 `adminCloudContainerControlPlane { online message }`；`finally` `DELETE /internal/containers/{H,I}` 清理并删除本用例临时工作负载/文档 | 无 GraphQL errors；`adminCloudContainerControlPlane` 为 `{online:true,message:null}`；列表中 **H** 记录 `id===H.id` 且 `purpose==='HARNESS'`（绝不等于 `'IDLE'`），`name===H.name`，`status` 为 legacy 状态枚举之一（`CREATING/CONNECTING/INITIALIZING/ONLINE` 等合法值），`workloads`/`currentWorkloadName` 可正常返回（无 `Cannot return null` 错误）；**I** 记录 `id===I.id` 且 `purpose==='IDLE'`；无其他列表项被错误改写为 `HARNESS`/`IDLE`（至少确认 H/I 各自映射正确）；响应 JSON 不含 `secrets`/token/内部字段 |
| API-CPSA2 | GraphQL 枚举包含 `HARNESS`；`adminStartCloudContainer` 仍仅允许 `IDLE` 且拒绝非 `IDLE` 不产生副作用；匿名守卫回归（需 MONGODB_URI + ADMIN_API_URL + CLOUD_CONTROLLER_URL） | `ensureAdminLogin()`；记录 `hasMongo ? db.collection('cloudcontainers').countDocuments({}) : null` 作为基线；① 管理员调 `adminStartCloudContainer(purpose: HARNESS)`；② 管理员调 `adminStartCloudContainer(purpose: WORKFLOW)`；③ 管理员调 `adminStartCloudContainer(purpose: IDLE)`（成功路径）；④ 无 token 调 `adminCloudContainers` 与 `adminStartCloudContainer(purpose: HARNESS)`；清理成功启动的 IDLE 容器；如未校验 DB 计数则用 `adminCloudContainers` 行数配合文档计数断言 | ①② 均无 schema 校验错误（不是 `Variable "$purpose" got invalid value "HARNESS"` / `Unknown enum value`），`errors[0].message === '该任务类型暂未开放'`（逐字），`data` 无返回；①② 完成前后 `cloudcontainers` 文档计数不变且不存在由该请求新建的容器记录（控制面不被调用）；③ 无 errors，返回容器 `purpose==='IDLE'`、存在有效 `id`，清理 `adminDestroyCloudContainer`（或 DELETE cloud-controller）；④ 无 token 两条均返回 `Not authenticated` 且无 DB 写入 |

### 4.2 只读镜像读取与索引形态（API-CPSA3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPSA3 | `cloudcontainers` 索引保持写入方声明且只读读取 `agentGearVersion` / `workloadInstalling` 正常、镜像文档不被修改（需 MONGODB_URI + API_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN） | ① `readIndexes(db,'cloudcontainers')` 读取索引；② `createFrontUser()` 用户 A；`seedController` + `seedCloudHost` 创建：H_run（`status:'RUNNING'`、`containerId` 指向镜像文档 C_run、`resourceWorkspaceId=personalGlobalWorkspaceId`、`tenantId`/`userId` 归属 A）与 H_start（`status:'STARTING'`、`containerId` 指向镜像 C_start），均含有效 `workingDirectoryId/workspaceId`；插 `cloudcontainers` 文档：C_run `_id=H_run.containerId`、`status:'online'`、`agentGearVersion:'2.30.0'`、`mustFailure:false`、`workloadIds:[ObjectId]`、`workloadPlan:[{workloadId:ObjectId,...}]`、`createdAt/updatedAt`；C_start `_id=H_start.containerId`、`status:'initializing'`、`currentWorkloadName:'init-new'`、`createdAt:new Date()`，另插同 hostId 的较早 `initializing` 文档 `currentWorkloadName:'init-old'`、`createdAt:new Date(now-60000)`；记录相关 `cloudcontainers` 文档快照（sanitize 后 deep equal 比较）；③ 用 A token 调 agent GraphQL `myCloudHosts { id status workloadInstalling agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes } containerId }` 与 `cloudHost(id: H_start.id) { id status workloadInstalling agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes } }`；④ 再次 `readIndexes` 与快照对比 | ① 索引集合包含写入方既有索引：`_id_`、`name_1`（`unique:true`）、`status_1`、`tenantId_1`、`workspaceId_1`、`hostId_1`、`storageId_1`（非唯一）及写入方 Issue #844 巡检部分索引 `cloud_container_host_created`、`cloud_container_status_updated`、`cloud_container_archive_inflight`、`cloud_container_archive_start`、`cloud_container_archive_callback`（均非唯一）；除 `_id_`/`name_1` 外无 `unique:true` 索引；不存在键含 `workloadIds` 的索引；同一键签名不出现重复索引/非写入方声明的额外索引（只读服务未创建索引）；④ 索引形态与 ① 一致（读取前后无 DDL/索引变化）；②③ H_run 的 `agentGearVersion.currentVersion === '2.30.0'`，`workloadInstalling` 为 `null`（非 `STARTING` 短路，尽管存在 `initializing` 镜像文档）；H_start 的 `workloadInstalling === 'init-new'`（取最新 `createdAt` 的初始化容器名称，不返回 `init-old`），`agentGearVersion.currentVersion` 为 `null` 或字符串（类型合法，无报错）；所有响应无 GraphQL errors；④ `cloudcontainers` 文档内容与快照一致（只读服务未改写 `purpose/status/agentGearVersion/mustFailure/workloadIds/workloadPlan/字段集合`）；清理 H_run/H_start/C_run/C_start/created extra doc/controller/workspace/sessions |

### 4.3 内部回调共享鉴权与双鉴权回归（API-CPSA4~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPSA4 | 云容器内部回调 `ready` / `terminal` 统一 Bearer 鉴权（缺失/错误/空 token 拒绝；有效 token 保持业务与幂等）（需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN） | 用户 A；`seedController`/`seedLegacyWorkspace`/`seedCloudHost(status:'STARTING', harnessTypes:['OPENCODE'], createDefaultSession:true, workspaceId/workingDirectoryId 指向 legacy workspace)` 取 host H；记录 H 快照与 `sessions` 计数；① 调 `POST /internal/cloud-hosts/{H}/ready`（无 `Authorization`、`Authorization: Bearer wrong-token`、`Authorization: Bearer ` 空值）与 `/terminal`（无/错误 token，body `{status:'stopped'}`）；② 有效 `INTERNAL_API_TOKEN` 调 `/ready`；③ 有效 token 再调 `/ready` 验证幂等 | ① 每个请求均返回 HTTP `401`，JSON 严格 `{error:'UNAUTHORIZED'}`；`cloudhosts` 文档快照与 `sessions` 计数不变（`status` 仍 `STARTING`、`defaultSessionId===null`、未创建会话；不进入业务 handler）；② 返回 HTTP `200`，H 转为 `RUNNING`、`readyAt` 非空、`defaultSessionId` 非空，该 controllerId 对应默认会话恰好 1 条；③ 再次返回 200，会话数仍为 1、`defaultSessionId` 不变；清理 host/controller/workspace/session |
| API-CPSA5 | 云存储内部回调 `archives`/`usage`/`restores` 统一 Bearer 鉴权与既有业务错误语义回归（需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN；`CLOUD_STORAGE_ENABLED !== 'false'`） | 用户 A；`seedCloudStorage` 创建存储 S（记录快照）；① 分别调 `POST /internal/cloud-storages/{S}/archives`（body `{archiveId:'a1',status:'RUNNING'}`）、`/usage`（body `{usageBytes:1}`）、`/restores`（body `{operationId:'op-1',status:'RUNNING'}`），各自不带 `Authorization` 与带 `Bearer wrong-token`；② 有效 `INTERNAL_API_TOKEN` 调 `/archives` body 缺 `archiveId` → 400；`/usage` body `{usageBytes:-1}` → 400；`/restores` body `{operationId:'op-1',status:'DONE'}` → 400；③ 有效 token 调 `/usage` 到一个不存在的合法 ObjectId `storageId` → 404 | ① 2 个鉴权变体 × 3 端点均返回 HTTP `401`、JSON `{error:'UNAUTHORIZED'}`；S 文档快照全部字段不变（无 `ARCHIVING`/`RESTORING`/归档/复原副作用，无 `cloudstorageoperations` 新增）；② 返回 `400` 且 JSON `{error:'INVALID_BODY'}`（既有校验逻辑可达，中间件未误拦合法 token）；③ 返回 `404` 且 JSON `{error:'NOT_FOUND'}`；无 500；清理 S 与相关文档 |
| API-CPSA6 | 双鉴权端点 `github-credential` / `commit-identity` 服务令牌与拒绝语义回归（需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN） | 用户 A；`seedController`/`seedCloudHost` 创建带有效 controllerId 的 host H（不创建 GitHub 绑定）；① `POST /internal/cloud-hosts/{H.controllerId}/commit-identity`：无 token、错误 token、有效 `INTERNAL_API_TOKEN`；② `POST /internal/cloud-hosts/{H.controllerId}/github-credential`：无 token、错误 token、有效 `INTERNAL_API_TOKEN`；③ `POST /internal/cloud-hosts/{randomValidObjectId}/github-credential`：有效 `INTERNAL_API_TOKEN` | ① 无/错误 token → 401 `{error:'UNAUTHORIZED'}`；有效 token → 200，JSON 仅含 `mode`（`'agent_only'` 或 `'unset'`，环境决定）且无个人 custom 字段/无 secret；② 无/错误 token → 401 `{error:'UNAUTHORIZED'}`；有效 token → 404 `{error:'NO_BINDING'}`（服务令牌被双鉴权承认，进入既有业务分支，未被共享服务间中间件误拦截）；③ 有效 token → 404 `{error:'NOT_FOUND'}`（认证通过后对象不存在语义）；响应不包含 token/Authorization/请求体；清理 host/controller |

### 4.4 公开错误白名单与契约回归（API-CPSA7~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPSA7 | 公开错误大小写变体原样透传；移除不可达分支不改变工作目录错误码（需 MONGODB_URI + API_URL） | 用户 A：① 调 agent GraphQL `query($controllerId: ID!) { cloudHostIssuesLinkages(controllerId: $controllerId) { id } }` 传有效但不存在的 `ObjectId`；② 调 `mutation($controllerId: ID!) { upgradeCloudHostAgentGear(controllerId: $controllerId) { accepted } }` 传有效但不存在的 `ObjectId`；③ 注册 fake 控制器（`registerFakeController`），用 `createWorkingDirectory` 创建路径 P 成功，再次创建同 controllerId+路径 P；④ 调 `toggleWorkingDirectory(id: randomValidObjectId)`（或既有 `detectGitRepo` 带不存在 `workingDirectoryId`）触发不存在错误 | ① GraphQL errors 存在且 `errors[0].message === 'cloud host not found'`（**小写原样**，不是 `internal error`）；② `errors[0].message === 'Cloud host not found'`（**大写原样**，不是 `internal error`）；③ 第二次错误 `message === 'Working directory already exists'` 且 `extensions.code === 'WORKING_DIRECTORY_ALREADY_EXISTS'`，`workingdirectories` 集合未新增重复文档；④ 错误 `message === 'Working directory not found'` 且 `extensions.code === 'WORKING_DIRECTORY_NOT_FOUND'`；所有失败请求无 500、不泄露内部栈/文档明文；清理目录/控制器 |
| API-CPSA8 | 鉴权守卫、契约字段与既有内部端点错误语义回归（需 MONGODB_URI + API_URL + ADMIN_API_URL + INTERNAL_API_TOKEN + CLOUD_CONTROLLER_INTERNAL_TOKEN） | ① 无 token 调 admin GQL `adminCloudContainers`/`adminCloudContainerControlPlane`/`adminStartCloudContainer(purpose: HARNESS)`，及 agent GQL `myCloudHosts`/`cloudHost(id)`；② 管理员调 admin GQL `adminCloudContainers` 选择完整契约字段（`id name status purpose refId createdAt connectedAt exitedAt exitReason workloads { id name } currentWorkloadName billingAccountId billingStartedAt installedWorkloads { workloadId name installedAt source }`）；③ 有效 `INTERNAL_API_TOKEN` 调 `POST /internal/cloud-hosts/{randomValidObjectId}/ready` 与 `/terminal` body `{status:'running'}`（无 host）；④ `seedController`/`seedCloudHost` 有效 host H 后用有效 token 调 `/terminal` body `{status:'running'}`；⑤ 有效 `INTERNAL_API_TOKEN` 调 `POST /internal/cloud-storages/{randomValidObjectId}/archives` body `{status:'RUNNING'}` | ① 全部返回 `Not authenticated` 且无 DB 写入；② 无 GraphQL errors，字段完整返回、无 `Cannot query field`/非空字段错误，`purpose` 合法枚举（`IDLE/HARNESS/ADMIN_TASK/WORKFLOW/SESSION`），响应不含内部/秘密字段；③ 两者均 `404` 且 JSON `{error:'NOT_FOUND'}`；④ 返回 `400` 且 JSON `{error:'INVALID_BODY'}`（有效 host 才能触达 body 校验，行为与现状一致），H 文档状态/字段不变；⑤ 返回 `400` 且 JSON `{error:'INVALID_BODY'}`（归档 body 校验先于对象查询）；所有失败请求无 500、响应体不含 token/堆栈/请求头；清理夹具 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **用途映射失败**：`adminCloudContainers` 中 `purpose:'harness'` 容器返回 `IDLE`/缺失/其他值，或 `idle` 容器被误映射为 `HARNESS`；`adminCloudContainerControlPlane.online` 与在线状态不一致；`mapCloudContainer` 同入口导致 `workloads`/`currentWorkloadName` GraphQL 错误；响应泄露 secrets/token/内部字段。
2. **枚举/启动限制失败**：GraphQL 请求 `adminStartCloudContainer(purpose: HARNESS)` 出现枚举校验错误（说明契约/运行时 schema 未补 `HARNESS`）或返回成功/创建容器/调用控制面；非 `IDLE` 拒绝文案不是逐字「该任务类型暂未开放」；`IDLE` 启动回归失败；匿名守卫未返回 `Not authenticated` 或未认证请求产生写入。
3. **只读镜像读取/索引失败**：读取 `agentGearVersion.currentVersion`/`workloadInstalling` 缺失或值错误（未取最新 `createdAt` `initializing` 容器，非 `STARTING` 仍返回非空）；只读查询修改 `cloudcontainers` 文档（字段/值变化）；`cloudcontainers` 索引出现只读服务新增的索引/额外 `unique` 索引/`workloadIds` 索引/重复键签名，或写入方既有索引缺失/被删；查询出现 GraphQL 错误/500。
4. **云容器内部鉴权失败**：`ready`/`terminal` 无 token、错误 token、空 `Bearer ` 任一请求未返回 401、响应体不是 `{error:'UNAUTHORIZED'}`、仍进入业务（host 状态变化/创建默认会话/`defaultSessionId` 非空）；合法 token 被误拒（401/403）或既有 200/幂等语义变化（重复 ready 建多个会话、重复 ready 报错）；响应/日志泄露 token/Authorization 头。
5. **云存储内部鉴权/校验失败**：`archives`/`usage`/`restores` 无/错误 token 任一未返回 401 或产生 `cloudstorages`/`cloudstorageoperations` 副作用；合法 token 后既有 400 `INVALID_BODY`/404 `NOT_FOUND` 语义变化，或出现 500/泄露内部错误。
6. **双鉴权回归失败**：`commit-identity`/`github-credential` 无/错误 token 未返回 401，或有效 `INTERNAL_API_TOKEN` 被共享中间件误拦（返回 401/403），或既有 `unset`/`NOT_FOUND`/`NO_BINDING` 状态码/响应体形态变化；`commit-identity` 回显个人 custom 字段或 secret。
7. **错误白名单/工作目录回归失败**：`cloud host not found` 或 `Cloud host not found` 被收敛为 `internal error` 或大小写被改写；`Working directory already exists` / `Working directory not found` 的 `message` 或 `extensions.code` 变化，或重复目录产生额外文档/5xx；未知内部错误信息（堆栈/DB 错误/密钥）泄露给调用方。
8. **契约/既有错误码回归失败**：无 token 请求未返回 `Not authenticated`；合法 admin GraphQL 字段缺失/非空字段错误/出现契约外字段；内部端点未知对象/非法 body 返回非既有 404/400 或 500；失败请求修改数据库状态。
9. **测试自身失败**：未使用独立用户/唯一后缀导致跨用例污染；夹具/cloud-controller 容器/Mongo/工作目录未在 `finally` 清理；依赖用例缺必需环境变量却未显式 skip 并标注；用固定短 sleep 代替 `waitFor`/直接读 DB 伪造接口写后状态；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言、跳过失败用例或修改既有用例冒充通过；对共享生产/测试数据执行破坏性清理。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务。
- **隔离**：每用例独立 `createFrontUser`、独立 host/controller/workspace/container/storage/working-directory 夹具与唯一名称/后缀；承接链路在单用例内完成；`finally` 清理本用例创建的 Mongo 文档、cloud-controller 容器、fake 控制器/工作目录；清理失败输出可读上下文但不掩盖主断言失败。
- **事实源**：内部 REST / GraphQL 为被测接口；MongoDB（`cloudcontainers`/`cloudhosts`/`cloudstorages`/`sessions`/`workingdirectories` 文档与 `cloudcontainers` 索引）为持久化事实源；缺失 `MONGODB_URI` 时依赖用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」；缺 `CLOUD_CONTROLLER_*`/`ADMIN_API_URL`/`INTERNAL_API_TOKEN` 时对应用例显式 skip 并标注缺失变量，不静默假绿。
- **直写白名单**：仅限 §3 所列夹具（用户开户、`cloudworkloads` harness 夹具、`cloudhosts`/`controllers`/`controllerworkspaces`/`cloudcontainers`/`cloudstorages`/`workingdirectories` 前置数据、GitHub 无关的 fake 控制器）；**不直写目标接口待验证的写后状态替代 API 调用**（如不直插 `cloudhosts` RUNNING 冒充 `/ready` 结果，不直插 `cloudstorages` ARCHIVING 冒充存储回调；API-CPSA3 的 `cloudcontainers` 镜像仅作为只读夹具）。
- **确定性**：容器创建/销毁、回调查询等异步收敛统一使用 `waitFor`（超时 30s~60s，轮询 200~500ms，失败输出用例 ID/目标字段/当前文档值）；不以固定短 sleep 作为通过条件。
- **敏感信息**：不打印/断言完整 token、所有 Authorization 头、请求体、GitHub 凭据或内部 secrets；失败输出仅发状态码、错误摘要与非敏感 ID。
- **执行顺序**：按 `API-CPSA1~8` 顺序执行便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例（可先 RED），修复后非 skip 用例全部通过，并串行执行既有 API 回归与相关 E2E 黄金路径回归（禁止并行）。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `contracts/admin-cloud-container.graphql` + 运行时 schema `HARNESS` 枚举与契约守卫（计划 §3.1、§3.2.1、§8 F1/F9、裁决 C10） | API-CPSA1、2、8 |
| `admin-api` `PURPOSE_TO_GQL`/`GQL_TO_PURPOSE`/`mapCloudContainer` 在线映射与 `IDLE` 回归（计划 §3.2.1、§8 F1/F2） | API-CPSA1、2 |
| `adminStartCloudContainer` 仍仅接受 `IDLE`，`HARNESS`/非 `IDLE` 拒绝且不调用控制面（计划 §3.2.1、§8 F3、裁决 C10） | API-CPSA2、8 |
| `admin-api`/`agent-api` 只读 `CloudContainer` 镜像字段/类型/timestamps 读取与 `cloudcontainers` 索引纪律（计划 §3.2.1/§3.2.2、§6、§8 F4/F5/F9） | API-CPSA3（schema 声明本身由模型单测覆盖） |
| `agent-api` 共享内部 Bearer 鉴权中间件接入云容器 `ready`/`terminal` 与云存储回调（计划 §3.2.2、§8 F6、裁决 C5） | API-CPSA4、5、8 |
| 双鉴权端点 `github-credential`/`commit-identity` 语义保持（计划 §3.2.2、§8 F6、裁决 C2/C5） | API-CPSA6（Controller key 分支由既有 API/route 回归覆盖） |
| `CloudHost` 公开错误白名单大小写变体原样透传、移除不可达分支、工作目录错误码不变（计划 §3.2.2、§8 F7、裁决 C6） | API-CPSA7 |
| 鉴权守卫、契约字段、内部端点既有 404/400 语义与无泄露回归（计划 §1.2、§3.1、§5） | API-CPSA1、2、4、5、6、8 及既有 `tests/api` 回归 |
| 单测专属断言（schema 声明、`autoIndex:false`/无索引、降级/未知用途回落、未知内部错误收敛、双鉴权 Controller key 全分支、前端 `Harness` 文案/启动选项） | 不在本 spec；由计划 §5 单元/前端测试矩阵覆盖 |
