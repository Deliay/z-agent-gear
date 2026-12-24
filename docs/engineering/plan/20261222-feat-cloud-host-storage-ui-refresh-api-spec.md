---
description: 云容器新建、GitHub 设置弹窗与云存储异步状态体验修复（Issue #851）后端 API 集成测试 spec——在后端与契约零改动前提下，验证 agent-web 新消费面依赖的既有 GraphQL 契约与约束：cloudHost 启动/故障/软删/跨用户隔离、cloudHostSetupOperation 与重试错误口径、cloudHostSpecs 可见性/字段/排序、cloudHostStopImpact 与 stopCloudHost 强制停止错误、settingsOverview.cloudStorages 与 cloudStorages 主列表/已销毁/可挂载筛选一致性、cloudStorage 详情瞬态与失败子状态字段及状态更新读取、controllers.cloudHost 状态与版本投影、契约 introspection/鉴权零漂移；含范围、环境、数据准备、API-UIR1~8 用例与断言、失败判定与执行纪律
type: Permanent
tags: [agent-web, 云容器, 云存储, API 测试, 契约回归]
---

# 云容器新建、GitHub 设置弹窗与云存储异步状态体验修复 - API 集成测试 Spec（spec-cloud-host-storage-ui-refresh-api）

**功能名称**：云容器新建、GitHub 设置弹窗与云存储异步状态体验修复（Issue #851）
**关联 PRD**：[[../../product/draft/20261222-cloud-host-storage-ui-refresh.md]]（v1.1）
**关联实现计划**：[[20261222-feat-cloud-host-storage-ui-refresh.md]]（v1.0）
**关联技术提案**：[[../proposals/20261222-feat-cloud-host-storage-ui-refresh.md]]（v1.1）
**关联契约**：[[../../../contracts/cloud-host.graphql]]、[[../../../contracts/cloud-storage.graphql]]、[[../../../contracts/settings.graphql]]、[[../../../contracts/agent-controller.graphql]]（**本 spec 不引入契约变更**）
**关联 Issue**：[Deliay/z-agent-gear#851](https://github.com/Deliay/z-agent-gear/issues/851)（关联汇总 Issue：#843）
**Spec 版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-host-storage-ui-refresh`
**主 PR**：[Deliay/z-agent-gear#872](https://github.com/Deliay/z-agent-gear/pull/872)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md` 与 `contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`contracts/settings.graphql`、`contracts/agent-controller.graphql`。

> 本 spec 是 [[20261222-feat-cloud-host-storage-ui-refresh.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/cloud-host-storage-ui-refresh.test.ts` 落地 `API-UIR1~8`，夹具与 helper 收敛在 `tests/api/src/agent-api/cloud-host-storage-ui-refresh-support.ts`。
>
> **定位说明**：本需求**零后端改动**（零 schema、零 resolver、零模型、零迁移、零 Redis 键/索引变更）。本 spec 不是「新功能测试」，而是**云容器新建/进度、云存储条件刷新与控制器配置页新消费面的可执行回归契约**：锁定前端依赖的既有字段、状态枚举、瞬态/失败子状态、列表筛选口径、权限/租户隔离与错误文案，防止后续后端重构在无感知中破坏前端刷新链路；同时以「契约零漂移」用例守住「不需要改后端」这一结论。
>
> **复用与交叉说明**：既有 `tests/api/src/agent-api/cloud-host.test.ts`、`cloud-host-workload.test.ts`、`cloud-host-spec.test.ts`、`cloud-storage.test.ts`、`settings-overview.test.ts`、`cloud-host-list-query-performance.test.ts` 已覆盖相关业务细节。本 spec **复用其 helper / 夹具范式**，只围绕本次前端消费面做回归，不删除、不改写既有断言；若与既有用例有意交叉，只补本需求直接依赖的字段/筛选/隔离语义。
>
> **实现期校准**：如发现 GraphQL 枚举输出、错误文案或字段可空性与代码事实不符，以代码为准修订本文件，并在实现计划 §8.1 追加 F 条目、在 PR 中说明。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 云容器启动进度/升级结果查询字段、软删可见性、跨用户隔离、未认证 | GraphQL `cloudHost(id)`；MongoDB `cloudhosts` | API-UIR1 |
| GitHub 设置操作单字段/终态展示与重试错误口径 | GraphQL `cloudHostSetupOperation(id)`、`retryCloudHostSetupOperation(id)`；MongoDB `cloud_host_setup_operations` | API-UIR2 |
| 新建云容器规格可见性、字段类型/排序、不可见规格拒绝 | GraphQL `cloudHostSpecs`、`cloudHostSpecBillingQuote(specId)`；MongoDB `cloudhostspecs` | API-UIR3 |
| 停止确认影响范围字段与强制停止契约错误 | GraphQL `cloudHostStopImpact(id)`、`stopCloudHost(id, force)`；MongoDB `sessions`/`cloudstorages`/`cloudhosts` | API-UIR4 |
| 设置页聚合云存储分支与轻量云存储列表一致性、`onlyAttachable`/`includeDestroyed` 筛选、工作区隔离 | GraphQL `settingsOverview.cloudStorages`、`cloudStorages(onlyAttachable, includeDestroyed)`；MongoDB `cloudstorages` | API-UIR5 |
| 云存储详情瞬态/失败子状态字段、状态更新后的再次查询（模拟轮询收敛）、不可见返回 null | GraphQL `cloudStorage(id)`；MongoDB `cloudstorages` | API-UIR6 |
| 控制器配置页云容器状态与工作组件版本投影、本地控制器差异、跨用户隔离 | GraphQL `controllers { cloudHost { ... agentGearVersion } }`；MongoDB `controllers`/`cloudhosts` | API-UIR7 |
| 契约零漂移、鉴权与非法/不存在 ID 错误口径 | GraphQL introspection；未认证请求；非法 ID | API-UIR8 |

### 1.2 不在本 spec 范围

- **前端 UI 交互/轮询生命周期/弹窗状态**：`GithubSetupProgressDialog` 返回新建与轮询停止、`NewCloudHostDialog` 规格三态、`CloudStorageSection`/`CloudStorageDetailDialog` 条件轮询与收敛覆盖、`ControllerConfigPage` 串行调度与中间态刷新、`StopCloudHostDialog` 竞态防护——由实现计划 §5 的 `T-UIR-*` / `T-UIR-B*` 在 `apps/agent-web` 单测与浏览器测试覆盖。
- **「设置聚合绝不轮询」的前端调用时机**：`SETTINGS_OVERVIEW` 无 `pollInterval` 是前端选项断言（`T-UIR-SET1`），API 侧只验证其返回语义与直查一致；不通过 API 测试断言客户端调用频率。
- **真实 K8s / 真实 worker / 真实 Agent / 真实 GitHub 仓库**：本 spec 通过 MongoDB 直插夹具模拟状态（`cloudhosts`/`cloudstorages`/`cloud_host_setup_operations`/`controllers`/`sessions`/`cloudhostspecs`），不依赖 `HARNESS_ENABLED`、不创建真实容器、不触发真实归档/复原 Job；状态更新后再次查询用于验证读取契约，不验证 cloud-controller 作业收敛。
- **服务端业务状态机细节**：归档/复原/用量采集/销毁的 Job 调度、重试退避、回调幂等、计费扣费/退款与索引形态由既有 `cloud-storage*.test.ts`、`cloud-host-callback.test.ts`、`cloud-host-list-query-performance.test.ts` 覆盖；本 spec 不重复。
- **新增契约/新字段/批量查询优化/SSE 事件**：本次明确不做（提案 §3.1、§3.2）。
- **性能墙钟 SLA 与压力测试**：不设慢用例/压测；不验证 GraphQL 请求频率或响应耗时阈值。
- **`admin-api` / `controller-api` / `cloud-controller` / `packages/agent-controller`**：本期零改动，不在本 spec 范围。

### 1.3 零变更声明

本 spec 预期**不产生任何后端源码或契约改动**。若实现期发现必须修改 `servers/agent-api/**`、`contracts/**` 或其他后端/契约文件才能让用例通过，视为**超出技术方案边界**：停止实现，回到技术方案评审（实现计划 §3.2 红线）。本 spec 的通过标准是「在未改后端与契约的前提下全绿」。

## 2. 环境

### 2.1 编排与执行

> 仅允许使用 Aspire 编排（`tests/api/AGENTS.md` 口径），禁止直接使用 Docker 命令。

```bash
# 1) 启动服务并等待就绪（项目根目录）
aspire start
aspire wait admin-api agent-api
aspire wait controller-api

# 2) 查看 endpoint（端口以实际输出为准）
aspire describe agent-api

# 3) 执行本 spec（过滤串不带 `--`）
API_URL=http://localhost:<agent-api-port>/graphql \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<aspire 连接串，自签 TLS 需 tlsAllowInvalidCertificates=true> \
REDIS_URL=<redis-uri，若用例触及锁路径> \
pnpm --dir tests/api test src/agent-api/cloud-host-storage-ui-refresh.test.ts
```

- `tests/api` 已强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**（`common-rules.md` Test Pitfalls）。
- **隔离纪律**：每个用例独立 `createFrontUser`（或其派生夹具）建立独立用户/租户；每个用例使用唯一后缀（ObjectId/时间戳）生成 host/storage/controller/spec/operation 标识；夹具文档在 `finally` 清理（Mongo 文档、Redis 键，如触及）；禁止跨用例共享可变状态或依赖执行顺序。
- **状态模拟纪律**：夹具直写仅限本 spec §3 明确列出的集合与字段（模拟数据库既有事实）；不得通过直接修改接口待验证写后状态来冒充 API 调用，除非 §3 标注为「状态更新后的再次查询」的读取契约验证。
- **清理顺序**：先删本用例的直接夹具（`cloud_host_setup_operations`、`sessions`、`cloudstorages`、`cloudhosts`、`controllers`、`workingdirectories`/`controllerworkspaces`、`cloudhostspecs` 及可选 Redis 键），避免残留影响后续用例；清理失败输出可读上下文但不掩盖断言失败。
- **真实外部依赖禁用**：用例不调用 `createCloudHost` 真实创建（除特殊标注外），不依赖 `HARNESS_ENABLED`；不启动 mock GitHub/模型服务；不因缺 `HARNESS_ENABLED` 跳过核心断言。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser()` 开户（缺失整套显式失败，不静默 skip） |
| `MONGODB_URI` | **全部核心用例必需** | 直插/直读/更新 `cloudhosts`、`cloud_host_setup_operations`、`cloudstorages`、`controllers`、`controllerworkspaces`/`workingdirectories`、`sessions`、`cloudhostspecs` 并断言清理；缺失时全部用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 可选（仅触及停止锁/fixture 清理时需要） | 若 API-UIR4 执行 `stopCloudHost(force:false)` 触达分布式锁，需 Redis 连接可用；未配置时该子步骤按既有测试口径显式标注 skip，不影响 `cloudHostStopImpact` 读取断言。不在本 spec 断言 Redis 键值 |
| `CLOUD_STORAGE_ENABLED` | 可选（默认 `true`） | 为 `'false'` 时 API-UIR5/6 的云存储查询预期按服务端能力开关/空列表处理；相关用例显式 skip 并标注，不静默假绿（Aspire 默认 `true`） |
| `HARNESS_ENABLED` / `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` / `ADMIN_API_URL` / `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` | 不需要 | 本 spec 不创建真实 K8s 云容器、不调用 cloud-controller、不调用 admin-api、不涉及供应商/GitHub；规格夹具直插 `cloudhostspecs`（模拟 admin-api 既有规格目录） |
| 新增环境变量（测试套件自身） | **无** | 不引入测试专用开关；不使用隐式 `SKIP_*` |

### 2.3 测试文件与 helpers

- 新建：`tests/api/src/agent-api/cloud-host-storage-ui-refresh.test.ts`（用例 `API-UIR1~8`）。
- 新建：`tests/api/src/agent-api/cloud-host-storage-ui-refresh-support.ts`（复用既有 support + 本需求最小夹具 helper）；**不修改既有测试文件**。
- 优先复用 `tests/api/src/agent-api/cloud-host-list-query-performance-support.ts`：`createFrontUser`、`gql` / `gqlRaw` / `gqlError`、`waitFor` / `sleep`、`getDb` / `closeMongo`、`oid`、`seedController`、`seedCloudHost`、`seedWorkingDirectory`、`seedCloudStorage`、`seedCloudContainer`、`seedSession`、`seedCloudHostSpec`、`uniqueSuffix`、`createTeamWorkspaceFixture`（按需）；复用 `tests/api/src/agent-api/funding.ts` 的 `fundFrontUser`（仅若需要）。
- 本 spec 新增的最小 helper（置于 `cloud-host-storage-ui-refresh-support.ts`）：

| helper | 能力 | 用途 |
|---|---|---|
| `seedSetupOperation(db, input)` | 直插 `cloud_host_setup_operations`：`userId`、`tenantId`、`controllerId`、`hostId`、`kind`（按模型枚举 `githubSetup`/`installWorkload`）、`status`（`RUNNING`/`SUCCEEDED`/`FAILED`）、`steps`、`sessionId`、`error`、`createdAt`、`updatedAt`；返回 `_id` 字符串 | API-UIR2 |
| `seedControllerWorkspace(db, user, { controllerId, path? })` | 直插 `controllerworkspaces`（及可选 `workingdirectories`）为云容器提供 `workingDirectoryId`/`workspaceId` 归属与默认工作目录字段（复用 `seedWorkingDirectory` 的字段口径，必要时 legacy 集合） | API-UIR1/2/4 |
| `seedActiveSession(db, user, { controllerId, hostId? })` | 直插 `sessions`（`status:'running'`、归属/工作区一致，按现有 `seedSession` 扩展可选 title/acpServerType），用于构造停止影响范围的活动会话 | API-UIR4 |
| `readCloudStorageDoc(db, id)` / `updateCloudStorageStatus(db, id, patch)` | 直读/直写 `cloudstorages` 的状态、`currentArchive`、`currentRestore`、`failureReason`（仅用于夹具准备与「状态更新后再次查询」模拟轮询收敛） | API-UIR6 |
| `cleanupUiRefreshFixture(db, ids)` | 统一按 id 列表清理 `cloud_host_setup_operations`、`sessions`、`cloudstorages`、`cloudhosts`、`controllers`、`controllerworkspaces`/`workingdirectories`、`cloudhostspecs`；清理失败输出上下文 | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message`（必要时 `extensions.code`）；MongoDB 为夹具事实源；所有直写仅限 §3 列出的夹具/状态模拟并在用例注释注明；不打印完整 token、凭据或请求体；不用固定短 sleep 作为同步条件（本 spec 不等待外部作业，均为同步 GraphQL/DB 断言）。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/个人全局工作区 | `createFrontUser()` 每次独立；跨用户对照再创建用户 B；需要工作区隔离时用 `createTeamWorkspaceFixture()`（团队租户 + `global`/`normal` 工作区 + 成员）或用户 B | API-UIR1、3、5、6、7 |
| F2 | 云容器夹具 | `seedController(db, user, { type:'cloud', status:'online' })` + `seedWorkingDirectory`/`seedControllerWorkspace` + `seedCloudHost(db, user, { controllerId, status, failureReason, deletedAt, containerId, spec*, workingDirectoryId, workspaceId, resourceWorkspaceId })`；状态按场景 `STARTING`/`RUNNING`/`STOPPING`/`FAILED`/`STOPPED`；软删通过 `deletedAt`；`updatedAt` 可显式设置 | API-UIR1、2、4、7 |
| F3 | 设置操作单夹具 | `seedSetupOperation` 直插 `cloud_host_setup_operations`：`userId`/`tenantId` 与 host 一致、`controllerId`/`hostId` 指向 F2 host、`kind:'githubSetup'`、`status:'FAILED'`、`steps:[{key:'workload',status:'SUCCEEDED',detail:null},{key:'gitSetup',status:'FAILED',detail:'git clone failed'},{key:'session',status:'SKIPPED',detail:null}]`、`sessionId:null`、`error:'git clone failed'` | API-UIR2 |
| F4 | 规格夹具 | `seedCloudHostSpec(db, { name: unique, cpu, memoryGi, ephemeralStorageGi, hourlyCredits, whitelistEnabled, allowedTenantIds })`；公共规格可复用既有迁移预置（若存在） | API-UIR3 |
| F5 | 云存储夹具（瞬态/失败/稳定/已销毁） | `seedCloudStorage(db, user, overrides)` 直插 `cloudstorages`：`status` 覆盖 `CREATING`/`ATTACHING`/`ARCHIVED`/`ARCHIVING`/`RESTORING`/`DESTROYING`/`DESTROYED`/`CREATE_FAILED`；`currentArchive` 按 `{ archiveId, fileName, path, status:'FAILED'|'RUNNING'|'SUCCEEDED'|'PENDING', failureReason, ... }` 模型字段口径构造；`currentRestore` 按 `{ operationId, status:'FAILED'|'RUNNING'|..., failureReason, ... }` 构造；`attachedCloudHostId`/`attachedControllerId`/`resourceWorkspaceId`/`createdBy`/`sizeGi`/`billingRate` 按需；history 文档在 `finally` 清理 | API-UIR5、6、4 |
| F6 | 活动会话与挂载存储 | `seedActiveSession(db, user, { controllerId, hostId? })` 插入 2 条 `status:'running'` 会话给同一 `controllerId`；`seedCloudStorage` 插入 `status:'ATTACHED'`、`attachedCloudHostId:hostId`、`attachedControllerId:controllerId` 的存储并在 host `storageId` 指向它（供 `cloudHostStopImpact.storage` 摘要） | API-UIR4 |
| F7 | 控制器夹具（云/本地） | `seedController(db, user, { type:'cloud'|'local', status:'online' })`；云控制器配 F2 host（`controllerId` 关联）；本地控制器不配 host；跨用户用用户 B | API-UIR7 |

> 夹具字段以 `servers/agent-api/src/models/{cloud-host,cloud-host-setup-operation,cloud-storage,cloud-host-spec,controller,session}.ts` 与既有 `cloud-host-list-query-performance-support.ts` 为准；若模型存在额外必填字段，由 helper 统一补齐默认值，用例不各写一套。

## 4. 用例清单与断言

> **不变量（任一命中即失败）**：`cloudHost` 字段/软删/隔离语义不变；`cloudHostSetupOperation` 字段与错误口径不变；`cloudHostSpecs` 可见性/排序与不可见拒绝不变；`cloudHostStopImpact` 会话/存储摘要与 `stopCloudHost` 强制停止错误文案不变；`settingsOverview.cloudStorages` 与 `cloudStorages(onlyAttachable:false, includeDestroyed:false)` 同工作区逐字段一致且瞬态状态可见、已销毁排除；`cloudStorage(id)` 返回 `currentArchive`/`currentRestore`/`failureReason` 且更新后再次查询反映最新事实；`controllers.cloudHost` 投影最新状态/版本；契约 introspection 无缺失/无变更、未认证/未知/越权不泄露。

### 4.1 云容器与设置进度消费面（API-UIR1~2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-UIR1 | `cloudHost(id)` 启动/故障/软删/隔离契约（需 MONGODB_URI） | ① 用户 A 创建 F2 云容器 `STARTING`（`failureReason:null`, `deletedAt:null`），查询 `cloudHost(id)`（字段：`id name controllerId status failureReason deletedAt agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }`）；② 直写 DB `status:'FAILED'`、`failureReason:'容器启动超时'` 后再次查询；③ 直写 DB `deletedAt=new Date()`（软删）后再次查询；④ 用户 B 查询同一 `id`；⑤ 用户 A 查询合法但不存在的 ObjectId；⑥ 不带 token 查询 | ① 无 errors，`status==='STARTING'`、`controllerId` 与 seed 一致、`failureReason===null`、`deletedAt===null`，`agentGearVersion` 非空且含 `upgradeAvailable:boolean`、`autoUpdateIntervalMinutes:number`（版本字段可为 null）；② 无 errors，`status==='FAILED'`、`failureReason==='容器启动超时'`；③ 契约口径「软删除仍返回供只读回看」：无 errors、返回对象且 `deletedAt` 为非空字符串、`status==='FAILED'`；④ 无 errors、`data.cloudHost===null`；⑤ 无 errors、`data.cloudHost===null`；⑥ `errors[0].message==='Not authenticated'` |
| API-UIR2 | `cloudHostSetupOperation(id)` 字段/隔离与重试错误口径（需 MONGODB_URI） | ① 用户 A + F2 host + F3 失败操作单，查询 `cloudHostSetupOperation(id)`（字段：`id kind status steps { key status detail } sessionId error createdAt updatedAt`）；② 用户 B 查询同一 operationId；③ 用户 A 查询不存在的合法 ObjectId；④ 用户 A 对不存在的 operationId 调用 `retryCloudHostSetupOperation(id)`；⑤ 用户 B 对用户 A 的 operationId 调用 `retryCloudHostSetupOperation(id)`；⑥ 不带 token 调用查询与重试 mutation | ① 无 errors；`id` 匹配、`kind==='GITHUB_SETUP'`、`status==='FAILED'`、`steps` 按 seed 顺序返回 3 项且每项含 `key/status/detail`（`gitSetup.status==='FAILED'`、`detail==='git clone failed'`）、`sessionId===null`、`error==='git clone failed'`、`createdAt/updatedAt` 为非空字符串；② 无 errors、`data.cloudHostSetupOperation===null`（越界不泄露）；③ 无 errors、返回 `null`；④ 与⑤ `errors[0].message==='Operation not found'`（不存在/越界统一文案）；⑥ 查询与 mutation 均 `errors[0].message==='Not authenticated'` |

### 4.2 规格、停止确认与云存储刷新消费面（API-UIR3~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-UIR3 | `cloudHostSpecs` 可见性/字段/排序与不可见规格报价拒绝（需 MONGODB_URI） | ① 用户 A、B 独立创建；用 `seedCloudHostSpec` 插入两条白名单规格：S_A 仅 `allowedTenantIds:[A.tenantId]`（cpu 4/memory 8/eph 20/hourly 300）、S_B 仅 `allowedTenantIds:[B.tenantId]`（cpu 1/memory 2/eph 5/hourly 50）；② 用户 A 查询 `cloudHostSpecs { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits }`；③ 用户 B 查询同一 selection；④ 用户 B 用 S_A 的 id 查询 `cloudHostSpecBillingQuote(specId)`；⑤ 不带 token 查询 `cloudHostSpecs` | ② 无 errors；返回数组包含 S_A、不含 S_B；可见列表中各项字段齐全且类型正确（`cpu/memoryGi/ephemeralStorageGi` 为整数、`unlimited/isPreset` 为布尔、`hourlyCredits` 为数字）；按 `cpu`、`memoryGi`、`ephemeralStorageGi` 降序排列（同值次序稳定即可）；③ 无 errors；包含 S_B、不含 S_A；④ `errors[0].message==='spec not found'`；⑤ `errors[0].message==='Not authenticated'` |
| API-UIR4 | `cloudHostStopImpact` 影响范围字段与 `stopCloudHost(force:false)` 竞态错误（需 MONGODB_URI；子步骤⑤需 MONGODB_URI + Redis 可用） | ① 用户 A + F2 `RUNNING` host + F6 两条活动会话（`status:'running'`）+ F6 `ATTACHED` 存储（`sizeGi:10`、`usageBytes:2048`、`hourlyCredits:5`、`name:unique`）且 host `storageId` 指向存储；② 用户 A 查询 `cloudHostStopImpact(id)`（字段：`activeSessionCount sessionsWillBeLost sessions { id title status acpServerType } storage { id name sizeGi status usageBytes hourlyCredits }`）；③ 用户 B 查询同一 `id`；④ 不带 token 查询；⑤（Redis 可用时）用户 A 调用 `stopCloudHost(id, force:false)`；⑥ 直读 host 状态 | ② 无 errors；`activeSessionCount===2`、`sessionsWillBeLost===true`、`sessions.length===2` 且每条含 `id/title/status/acpServerType`（id 与 seed 会话一致、`status==='running'`）；`storage` 非空且 `{id,name,sizeGi:10,status:'ATTACHED',usageBytes:2048,hourlyCredits:5}` 逐字段匹配；③ 无 errors 或按既有归属错误返回（若服务端返回错误则 `errors[0].message==='Cloud host not found'`，不得返回他人数据）；④ `errors[0].message==='Not authenticated'`；⑤ `errors[0].message==='stopping this cloud host will permanently lose all active sessions'`；⑥ host 仍为 `RUNNING`、`stoppedAt` 为空（错误路径无状态副作用） |
| API-UIR5 | `settingsOverview.cloudStorages` 与 `cloudStorages` 主列表/已销毁/可挂载筛选一致性（需 MONGODB_URI；需 `CLOUD_STORAGE_ENABLED!=='false'`） | ① 用户 A（独立个人全局工作区）用 F5 直插 9 条云存储（带唯一后缀）：`CREATING`、`ATTACHING`、`ARCHIVED`、`ARCHIVING`（`currentArchive.status:'RUNNING'`）、`RESTORING`（`currentRestore.status:'RUNNING'`）、`DESTROYING`、`IDLE`、`DESTROYED`、`CREATE_FAILED`（共 9 条；`ARCHIVING`/`RESTORING` 失败态在 API-UIR6 覆盖）；② 用户 A 查询 `settingsOverview { cloudStorages { ...CloudStorageFields } }` 与 `cloudStorages(onlyAttachable:false, includeDestroyed:false) { ...CloudStorageFields }`（同一 selection，含 `id name sizeGi status currentArchive { id fileName status failureReason } currentRestore { id status failureReason } failureReason destroyedAt`）；③ 查询 `cloudStorages(onlyAttachable:false, includeDestroyed:true)`；④ 查询 `cloudStorages(onlyAttachable:true, includeDestroyed:false)`；⑤ 用户 B 查询 `cloudStorages(onlyAttachable:false, includeDestroyed:false)`；⑥ 若创建团队工作区夹具：用户 A 带不同 `x-workspace-id` 查询，断言只返回该工作区数据（可选子断言，缺失团队夹具容器时仅做用户级隔离） | ② 两个查询均无 errors；`settingsOverview.cloudStorages` 与直查列表**逐字段深等**（忽略顺序或按同排序断言，按既有 `T-SET1` 口径）；列表包含 `CREATING/ATTACHING/ARCHIVED/ARCHIVING/RESTORING/DESTROYING/IDLE` 全部 7 条、不包含 `DESTROYED` 与 `CREATE_FAILED`；每条云存储字段类型正确（`currentArchive`/`currentRestore` 可为 null，非空时含 status；`createdBy{id,name}` 非空）；③ 无 errors；包含全部 9 条（含 `DESTROYED`/`CREATE_FAILED`），是②的子集超集关系（②中 7 条仍在，新增 2 条）；④ 无 errors；仅包含 `IDLE`/`ARCHIVED` 两条（按契约 `onlyAttachable` 仅可挂载候选）；⑤ 无 errors；不包含用户 A 的任何存储 id；⑥ 跨工作区不返回其他工作区存储（不扩大可见范围） |
| API-UIR6 | `cloudStorage(id)` 详情瞬态/失败子状态字段、状态更新后再读取与不可见语义（需 MONGODB_URI；需 `CLOUD_STORAGE_ENABLED!=='false'`） | ① 用户 A 用 F5 直插两条存储：S1 `ARCHIVING` 且 `currentArchive:{ archiveId:'ar-1', fileName:'data.tar.gz2', path:'/archive/data', status:'FAILED', failureReason:'archive disk full' }`；S2 `RESTORING` 且 `currentRestore:{ operationId:'op-1', status:'FAILED', failureReason:'restore pvc pending' }`；② 用户 A 查询 `cloudStorage(id: S1)` 与 `cloudStorage(id: S2)`（selection 含 `status currentArchive { status failureReason sourcePvcReleased } currentRestore { id status failureReason } failureReason destroyedAt`）；③ 更新 S1 DB 为 `status:'ARCHIVED'`、`currentArchive.status:'SUCCEEDED'`、`currentArchive.failureReason:null`，再次查询 S1（模拟轮询收敛后的下一次读取）；④ 用户 B 查询 S1 与不存在的合法 ObjectId；⑤ 不带 token 查询 | ② 两次均无 errors；S1 `status==='ARCHIVING'`、`currentArchive.status==='FAILED'`、`currentArchive.failureReason==='archive disk full'`；S2 `status==='RESTORING'`、`currentRestore.status==='FAILED'`、`currentRestore.failureReason==='restore pvc pending'`；`failureReason` 字段存在（值可为 null）；③ 无 errors；S1 返回最新事实 `status==='ARCHIVED'`、`currentArchive.status==='SUCCEEDED'`、`currentArchive.failureReason===null`（证明再次读取反映更新，前端条件轮询可收敛）；④ 用户 B 对 S1 返回 `data.cloudStorage===null`（或按既有工作区隔离返回 null，不得返回他人数据）；不存在 ID 返回 `null`；⑤ `errors[0].message==='Not authenticated'` |

### 4.3 控制器投影与契约零漂移（API-UIR7~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-UIR7 | `controllers.cloudHost` 状态/版本投影与本地控制器差异（需 MONGODB_URI） | ① 用户 A：F7 云控制器 C1 + F2 host H1（`status:'STARTING'`, `failureReason:null`, `deletedAt:null`）；F7 本地控制器 C2；直插 `cloudcontainers` 镜像 C1 对应 `containerId`（可选，用于 `agentGearVersion` 组装，若版本字段依赖容器；无则断言字段存在且可空）；② 查询 `controllers { id type cloudHost { id status failureReason deletedAt agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes } } }`；③ 更新 H1 DB `status:'STOPPING'` 再查询；④ 更新 H1 DB `status:'RUNNING'`、`failureReason:null` 再查询；⑤ 用户 B 查询 `controllers`；⑥ 不带 token 查询 | ② 无 errors；找到 C1：`type==='cloud'`、`cloudHost.id===H1`、`status==='STARTING'`、`failureReason===null`、`deletedAt===null`、`agentGearVersion` 非空且含 `upgradeAvailable:boolean`/`autoUpdateIntervalMinutes:number`（版本可为 null）；找到 C2：`type==='local'`、`cloudHost===null`；③ C1 `cloudHost.status==='STOPPING'`；④ C1 `cloudHost.status==='RUNNING'`、`failureReason===null`（读取反映最新状态，支撑配置页中间态轮询收敛）；⑤ 用户 B 的 `controllers` 不含 C1/C2；⑥ `errors[0].message==='Not authenticated'` |
| API-UIR8 | 契约零漂移：introspection 字段集合、鉴权与非法 ID 错误口径（需 MONGODB_URI） | ① 用户 A 查询 introspection：`__type(name:"CloudHost"){ fields { name } }`、`__type(name:"CloudStorage"){ fields { name } }`、`__type(name:"CloudHostSetupOperation"){ fields { name } }`、`__type(name:"CloudHostStopImpact"){ fields { name } }`、`__type(name:"CloudHostSpec"){ fields { name } }`、`__type(name:"SettingsOverview"){ fields { name } }`，以及 `__type(name:"Query"){ fields { name } }`、`__type(name:"Mutation"){ fields { name } }`；② 未认证请求：`cloudHost(id:"507f1f77bcf86cd799439011")`、`cloudStorages`、`settingsOverview`、`controllers` 分别请求；③ 合法对象 ID 不存在的 `cloudStorage(id)` 与 `cloudHost(id)`；④ 用户 A 对不存在的 `cloudHostStopImpact(id)` 或非法格式 id 的调用（按既有实现口径断言错误/空值，不改契约） | ① 各类型均返回无 errors 且字段列表包含本 spec §1.1 用到的全部字段：`CloudHost` ⊇ `{id,name,controllerId,status,failureReason,deletedAt,agentGearVersion,spec,storage}`；`CloudStorage` ⊇ `{id,name,sizeGi,status,currentArchive,currentRestore,failureReason,destroyedAt,createdBy,attachedCloudHostId,archiveSpace}`；`CloudHostSetupOperation` ⊇ `{id,kind,status,steps,sessionId,error,createdAt,updatedAt}`；`CloudHostStopImpact` ⊇ `{activeSessionCount,sessionsWillBeLost,sessions,storage}`；`CloudHostSpec` ⊇ `{id,name,cpu,memoryGi,ephemeralStorageGi,unlimited,isPreset,hourlyCredits}`；`SettingsOverview` ⊇ `{cloudStorages}`；`Query` ⊇ `{cloudHost,cloudHostSpecs,cloudHostSetupOperation,cloudHostStopImpact,settingsOverview,controllers,cloudStorages,cloudStorage}`；`Mutation` ⊇ `{stopCloudHost,upgradeCloudHostAgentGear,retryCloudHostSetupOperation,archiveCloudStorage,restoreCloudStorageToArchive,retryCloudStorageArchive,refreshCloudStorageUsage,destroyCloudStorage}`；② 四个请求均 `errors[0].message==='Not authenticated'`；③ 均无 errors 且返回 null（或按既有契约空值，不得抛内部错误/500）；④ 不出现 `Cannot query field`、非空字段报错或 500；不存在的对象返回既有 `NOT_FOUND`/`null` 口径，不泄露内部堆栈；①~④ 全程无新增/删除字段导致的契约漂移 |

> **覆盖映射**：API-UIR1~2 → 计划 §3.2 backend 零改动声明、§3.3 `GithubSetupProgressDialog`/`NewCloudHostDialog`/`useCloudHostProvisioning` 消费面与 `T-UIR-PROG*`/`T-UIR-NEW*`；API-UIR3 → `NewCloudHostDialog` 规格选择与 `T-UIR-NEW1~4`；API-UIR4 → `StopCloudHostDialog` 消费面与 `T-UIR-STOP*`（强制停止错误口径对应 `force` 参数契约）；API-UIR5~6 → `CloudStorageSection`/`CloudStorageDetailDialog` 条件轮询与 `T-UIR-STORE*`/`T-UIR-DETAIL*`、`T-UIR-LIB1`；API-UIR7 → `ControllerConfigPage` `GET_CONTROLLERS` 条件轮询与 `T-UIR-CTRL6/7`；API-UIR8 → 计划 §3.1 契约零改动与 `graphql:check`。后端单测/既有 API 测试专属覆盖（归档/复原 Job、回调重试、计费、索引形态、状态机内部转移）见既有 `tests/api` 套件，不在本 spec 重复。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **查询字段/返回语义失败**：`cloudHost`、`cloudHostSetupOperation`、`cloudHostSpecs`、`cloudHostStopImpact`、`cloudStorages`、`cloudStorage`、`controllers`、`settingsOverview` 任一返回 `errors`、字段缺失/类型不符/非空字段报错、软删/越界/未知 ID 语义偏离（应 null 返回对象或泄露他人数据）、未认证未返回 `Not authenticated`。
2. **规格契约失败**：`cloudHostSpecs` 对非命中租户泄露白名单规格、对命中租户缺失规格、排序不符合 `cpu/memoryGi/ephemeralStorageGi` 降序、字段类型缺失；不可见规格报价未返回 `spec not found`。
3. **停止影响范围失败**：`cloudHostStopImpact` 的 `activeSessionCount`/`sessionsWillBeLost`/`sessions`/`storage` 字段缺失或与夹具不一致；`stopCloudHost(force:false)` 在存在活动会话时未返回逐字错误 `stopping this cloud host will permanently lose all active sessions` 或错误路径产生状态副作用（host 提前停止/`stoppedAt` 被写）。
4. **云存储列表/聚合一致性失败**：`settingsOverview.cloudStorages` 与 `cloudStorages(onlyAttachable:false, includeDestroyed:false)` 不一致（缺项/多项/字段值不同）；主列表未包含 `CREATING/ATTACHING/ARCHIVING/RESTORING/DESTROYING` 瞬态状态、错误包含 `DESTROYED`/`CREATE_FAILED`；`includeDestroyed:true` 未包含已销毁；`onlyAttachable:true` 返回非 `IDLE`/`ARCHIVED`；跨用户/工作区泄露存储。
5. **云存储详情瞬态/失败字段失败**：`cloudStorage(id)` 未返回 `currentArchive.status/failureReason` 或 `currentRestore.status/failureReason`、状态更新后再次查询仍返回旧状态、跨用户/未知 ID 返回数据或内部错误；`currentArchive`/`currentRestore` 为空的稳定态未正确返回 null。
6. **控制器投影失败**：`controllers.cloudHost` 未反映 `STARTING→STOPPING→RUNNING` 最新状态/`failureReason`/`deletedAt`，`agentGearVersion` 字段缺失，本地控制器误返回 `cloudHost`，用户 B 看到用户 A 控制器。
7. **契约零漂移/错误口径失败**：introspection 出现缺失字段、GraphQL `Cannot query field`、非空字段报错、500/内部错误泄露；`retryCloudHostSetupOperation` 不存在/越界未返回 `Operation not found`；鉴权错误文案变化。
8. **测试自身失败**：未使用独立用户/唯一后缀导致跨用例污染；未清理 Mongo 夹具；直接修改接口待验证写后状态冒充 API 调用（除 §4 API-UIR6 明确标注的状态更新后再读取）；缺必需环境变量却未显式 `it.skipIf` 并标注；用固定短 sleep 代替条件等待；并行执行 `tests/api` 与 `tests/e2e` 共享服务导致假失败；放宽断言/跳过失败用例/修改既有用例冒充通过；需要修改后端/契约才能通过却绕过（违反 §1.3 零变更声明）。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务；重跑前确认服务/Mongo/Redis 状态，必要时重启 Aspire。
- **隔离与清理**：每个用例独立用户/租户、独立 host/storage/controller/spec/operation 夹具与唯一后缀；夹具写入后必须在 `finally` 按 §2.1 顺序清理；清理失败输出可读上下文但不覆盖断言失败；跨用例不共享可变状态。
- **事实源**：GraphQL 返回值为被测契约事实源；MongoDB 为夹具与外键/状态修改的事实源（仅限 §3 列出的直写）；不引入第二套协议 mock、不依赖真实 K8s/worker/GitHub/模型服务。
- **执行顺序与证据**：按 `API-UIR1~8` 单文件运行（`pnpm --dir tests/api test src/agent-api/cloud-host-storage-ui-refresh.test.ts`）；报告中记录服务端点、Mongo/Redis 可用性与各用例通过/显式跳过（含原因），禁止静默假绿；最终通过证据附在 PR #872 描述或评论中。
- **零变更门禁**：执行 `git diff --stat -- contracts/ servers/` 必须为空；任一后端改动出现即视为超出本次范围，停止并回到方案评审。
