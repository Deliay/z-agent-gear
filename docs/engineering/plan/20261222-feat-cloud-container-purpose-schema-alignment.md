---
description: 容器运行时实例用途识别与内部数据一致性修复（Issue #848）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：admin-api GraphQL CloudContainerPurpose 补齐 HARNESS 与双向映射、admin-api/agent-api 只读 CloudContainer 镜像对齐写入方（autoIndex:false、移除索引/唯一约束、timestamps:true、字段类型与关键字段补齐）、agent-api 共享内部 Bearer 鉴权中间件与 CloudHost 公开错误白名单收敛、admin-web 枚举消费兼容、领域模型同步、测试矩阵、数据模型与上线单
type: Permanent
tags: [云容器, GraphQL 枚举, 只读镜像, 内部鉴权, 错误白名单, 实现方案]
---

# 容器运行时实例用途识别与内部数据一致性修复 - 实现方案

**功能名称**：容器运行时实例用途识别与内部数据一致性修复（Issue #848）
**关联提案**：[[../proposals/20261222-feat-cloud-container-purpose-schema-alignment.md]]
**关联 PRD**：[[../../product/draft/20261222-cloud-container-purpose-schema-alignment.md]]
**关联 Issue**：[Deliay/z-agent-gear#848](https://github.com/Deliay/z-agent-gear/issues/848)（关联汇总 Issue：#843）
**计划版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-container-purpose-schema-alignment`
**主 PR**：[Deliay/z-agent-gear#868](https://github.com/Deliay/z-agent-gear/pull/868)（base: `main`；本实现方案、独立 API spec 与领域模型小修随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` 与 `40-云资源与Harness/01-聚合与实体.md`（不变量 #16、对外契约表、口径陷阱 #3、只读镜像消费口径）。本计划按审核待确认 5 补列 `docs/knowledges/domain/02-上下文地图.md`「同库共享集合」中 `admin-api` 只读 `cloudcontainers` 事实；**不新增限界上下文、聚合字段、状态机、领域事件、权限或计费口径**。

> 本计划是已评审 [[../proposals/20261222-feat-cloud-container-purpose-schema-alignment.md]]（技术提案 v1.0）与 [[../../product/draft/20261222-cloud-container-purpose-schema-alignment.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261222-feat-cloud-container-purpose-schema-alignment-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts` 与 `-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下五组改动：

1. **管理端用途映射与契约完整（admin-api / contract / frontend）**：`contracts/admin-cloud-container.graphql` 与 `admin-api` 运行时 schema 的 `CloudContainerPurpose` 追加 `HARNESS`；`admin-api` `PURPOSE_TO_GQL` / `GQL_TO_PURPOSE` 补齐 `harness ↔ HARNESS`，`mapCloudContainer()` 同时服务控制面在线代理与控制面不可达落库降级，未知用途仍回落 `IDLE`、未知状态仍回落 `FAILED`；`adminStartCloudContainer` 业务校验仍仅接受 `IDLE`（非 `IDLE` 保留「该任务类型暂未开放」且不调用控制面）；`admin-web` 类型、展示文案与 GraphQL 生成物补齐 `HARNESS`（展示为 `Harness`），启动对话框仍仅提供 `IDLE`。
2. **只读 `CloudContainer` 镜像对齐写入方（agent-api / admin-api / backend）**：`agent-api` 与 `admin-api` 只读镜像显式 `autoIndex: false`、不声明任何索引或唯一约束，启用 `timestamps: true`，保留 `strict: false`，字段名称与类型对齐 `cloud-controller` 写入模型（`purpose` 含 `harness`、`workloadIds` 为 `[ObjectId]`、`workloadPlan.workloadId` 为 `ObjectId`、归属字段为 String、补齐 `agentGearVersion` / `agentGearMinVersion` / `harnessTypes` / `expiresAt` / 规格快照 / 存储证据 / `mustFailure` 等关键字段），不触发只读侧自动建索引、不修改集合结构与数据。
3. **内部回调服务间鉴权统一（agent-api / backend）**：提取共享内部 Bearer 鉴权模块（`timingSafeEquals` + `requireInternalBearer` 中间件），统一挂载到云容器 `ready` / `terminal` 与云存储 `archives` / `usage` / `restores` 内部回调路由；保持恒定时间比较、空配置拒绝、401 `{"error":"UNAUTHORIZED"}`、不记录凭证明文；`github-credential` / `commit-identity` 双鉴权端点继续保留服务令牌或 Controller key 语义并复用共享恒定时间比较函数，不被服务间中间件误拦截。
4. **公开错误白名单收敛（agent-api / backend）**：`CLOUD_HOST_PUBLIC_ERRORS` 按大小写不敏感规范键去重匹配并保留原始抛出文案（消除 `Cloud host not found` / `cloud host not found` 重复维护且保持两处文案原样透传）；移除不在名单内、永远不可达的 `Working directory already exists` 特判分支；保留 `Working directory not found` 的 `WORKING_DIRECTORY_NOT_FOUND` 映射、前缀白名单与其他业务错误原样透传，未列入公开名单的错误继续收敛为 `internal error`。
5. **文档、测试与发布收口（qa / docs）**：按独立 API spec 落地 `API-CPSA*` 集成用例；补齐 `admin-api` / `agent-api` / `admin-web` 单元与契约测试；复核并补列领域模型 `02-上下文地图.md`；无数据迁移、无新增环境变量/依赖/服务；产出上线单与验收 checklist。

### 1.2 在范围

- **contract**：`contracts/admin-cloud-container.graphql` 枚举追加 `HARNESS`。
- **backend**
  - `admin-api`：用途双向映射、运行时 schema 枚举、只读 `CloudContainer` 镜像对齐、对应单测。
  - `agent-api`：只读 `CloudContainer` 镜像对齐、共享内部 Bearer 鉴权模块 + 云容器/云存储回调路由接入、公开错误白名单收敛 + 单测。
- **frontend**
  - `admin-web`：手写 `graphql/types.ts` 枚举、`components/cloud-containers/labels.ts` 展示文案、`graphql:codegen` 生成物同步、页面/对话框测试；启动选项保持仅 `IDLE`。
- **docs**：本实现方案、独立 API 集成测试 spec；领域模型 `02-上下文地图.md` 补充 `admin-api` 只读 `cloudcontainers` 行。
- **测试**：后端单测 + 契约 schema 守卫 + 前端 L1 `graphql:check`/`build` 与 L2 `test:unit` + 新增 L3 `tests/api` 套件 + 既有回归（API/E2E 串行）。

### 1.3 不在范围

- **开放非 IDLE 启动能力**：`adminStartCloudContainer` 仍仅允许 `IDLE`；不开放 `HARNESS` / `ADMIN_TASK` / `WORKFLOW` / `SESSION` 启动入口，不新增页面、字段、交互、文案（除展示映射 `HARNESS → Harness`）。
- **修改写入方 `cloud-controller`**：不改 `cloud-controller` 写入模型、索引维护、生命周期、状态机、内部 REST 路径/请求/响应/错误码、容器规格/计费/归属口径；不改 `cloudcontainers` 集合结构，不新增/删除集合或索引，不做存量数据迁移/回填。
- **其它 API 契约**：`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`contracts/admin-cloud-workload.graphql`、`contracts/observability.md`、`contracts/cloud-controller-websocket.md` 零改动；不新增 GraphQL 字段/Query/Mutation/错误码。
- **其它后端子项目**：`servers/controller-api`、`servers/agent-controller`（`packages/agent-controller`）零改动；`servers/cloud-controller` 仅作为事实基准零改动。
- **其它内部路由鉴权迁移**：`agent-api` 中 `internal-users` / `internal-tenants` / `internal-model-config` / `internal-harness-registry` 等既有重复鉴权实现不在本次收敛范围，避免扩大影响面；`event-callback` / `github-webhook` 原始字节验签链路不改。
- **存储镜像既有漂移**：`admin-api` `cloudstorages` 镜像缺 `RESTORING` 不在本次修复范围；`cloudhosts` 只读镜像不调整索引策略（不在本次变更内）。
- **前端 `agent-web`**：不消费管理端云容器契约，零改动；无新增 L4 全栈 E2E UI 用例（仅既有黄金路径回归）。
- **基础设施与配置**：无新增/修改环境变量、Secret、端口、频道、依赖包、Aspire/Compose manifest、迁移脚本或可观测性字段字典；不重启/重启编排改动。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线与契约/模型测试先行<br/>contract enum + 运行时 schema 契约测试<br/>admin/agent 只读模型声明测试 先红"]
    P1["Phase 1 admin-api 用途映射与启动限制回归<br/>PURPOSE_TO_GQL/GQL_TO_PURPOSE + mapCloudContainer<br/>online/降级共用入口 T-IA 测试先红"]
    P2["Phase 2 只读镜像对齐<br/>admin-api/agent-api CloudContainer schema 选项/字段/类型<br/>T-MODEL* 先红"]
    P3["Phase 3 agent-api 共享内部鉴权<br/>internal-auth 模块 + 云容器/云存储路由接入<br/>T-IAUTH* 先红；双鉴权端点回归"]
    P4["Phase 4 agent-api 公开错误白名单收敛<br/>大小写不敏感去重匹配 + 移除不可达分支<br/>T-ERR* 先红；工作目录错误回归"]
    P5["Phase 5 admin-web 枚举消费兼容<br/>手写 types/labels + graphql:codegen 生成物<br/>L1 graphql:check/build + L2 页面/对话框用例"]
    P6["Phase 6 QA 与文档收口<br/>L3 API-CPSA1~8 落地 + 全量回归<br/>领域模型 02 补列 + 上线单检查"]

    P0 --> P1
    P0 --> P2
    P0 --> P5
    P1 --> P5
    P2 --> P6
    P3 --> P6
    P4 --> P6
    P5 --> P6
```

- **Phase 0 先锁定契约与模型事实**：先写/改 `contracts/admin-cloud-container.graphql` 的 `HARNESS`，并新增 `schemas/cloud-container.contract.test.ts`、`models/cloud-container.test.ts` 使之先红；契约测试同时锁定枚举值域与运行时 schema 逐字段一致。
- **Phase 1 admin-api 映射先行**：先扩展 `cloud-controller-client.test.ts`（`harness → HARNESS`、`HARNESS → harness`、降级 stored doc、未知回落）与 `resolvers/cloud-container.test.ts`（降级 Harness、启动 `HARNESS` 拒绝、控制面不调用），再修改映射表与 schema 枚举。resolver 主体无需改动，继续守住「仅 IDLE」。
- **Phase 2 只读镜像**：`admin-api` / `agent-api` 模型测试先锁定 schema options、字段类型、默认值与零索引声明，再改两个 `models/cloud-container.ts`；不写迁移。
- **Phase 3 共享鉴权**：先写 `routes/internal-auth.test.ts` 与既有路由测试的 401/双鉴权断言，再新增 `routes/internal-auth.ts` 替换 `internal-cloud-host.ts` / `internal-cloud-storage.ts` 的重复实现；保留双鉴权端点路由顺序/行为。
- **Phase 4 错误白名单**：先写 presenter 错误映射单测（大小写变体原样透传、不可达分支移除、`WORKING_DIRECTORY_NOT_FOUND` 保留、未知错误收敛），再改 `services/cloud-host/presenter.ts`。
- **Phase 5 admin-web**：在契约变更提交后执行 `graphql:codegen` 更新生成物；同步手写 `types.ts` 与 `labels.ts`，补页面/对话框单位测试，验证 `graphql:check` 与 `build`。
- **Phase 6 L3/回归**：按独立 API spec 落 `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts` + support；串行执行后端/前端/API 回归（**禁止与 `tests/e2e` 并行同一套服务**）。
- **发布顺序（§7.1）**：`admin-web`（先兼容新枚举展示）→ `admin-api`（契约与映射）→ `agent-api`（鉴权/镜像/错误白名单，独立可发布）；`cloud-controller` 与 `controller-api` 保持不变。回滚见 §7.2。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/admin-cloud-container.graphql` | 修改 | `enum CloudContainerPurpose` 追加 `HARNESS`（顺序：`IDLE / HARNESS / ADMIN_TASK / WORKFLOW / SESSION`）；保留既有 `CloudContainer` 字段、Query/Mutation、`adminStartCloudContainer` 仍仅支持 `IDLE` 的契约注释；不新增字段/错误码。 | 提案 §3.1；PRD 功能点 1/3 |
| `contracts/cloud-controller-websocket.md` | 零改动 | 写入方 `/internal/containers` 协议、`purpose` 枚举（含 `harness`）、内部回调鉴权与错误码无变更；`cloud-controller` 继续作为唯一写入方。 | 提案 §3.2 / §4.1 |
| `contracts/observability.md` | 零改动 | 不新增字段字典/日志事件/脱敏规则/频道；新增/调整代码继续使用 pino 原生签名与既有 `component`/`err` 约定，不输出凭据。 | 提案 §8.3；`common-rules.md` |
| `contracts/cloud-host.graphql` / `contracts/cloud-storage.graphql` / `contracts/admin-cloud-workload.graphql` | 零改动 | 本次只读镜像与错误白名单收敛不改变对外字段、别名、查询/变更或错误码；`CloudHost`/`CloudStorage` 既有行为回归通过。 | 提案 §1.3 / §3 |
| `servers/admin-api/src/graphql/schemas/cloud-container.ts` | 修改 | 与契约逐字段对齐，`CloudContainerPurpose` 追加 `HARNESS`；其余字段、`CloudContainerStatus`、Query/Mutation 不变。 | 提案 §3.1；`docs/engineering/AGENTS.md` 契约先行 |
| `servers/admin-api/src/graphql/schemas/cloud-container.contract.test.ts` | 新增 | 运行时 typedef 与 `contracts/admin-cloud-container.graphql` 的 `CloudContainer` / `CloudContainerInstalledWorkload` / `CloudContainerControlPlane` / 两个枚举 / Query / Mutation 字段逐项对齐；断言 `CloudContainerPurpose` 值域含 `HARNESS` 且与契约完全一致。 | 提案 §3.1；契约守卫惯例 |
| `servers/agent-api/src/graphql/schemas/*` | 零改动 | 本次 `cloud-host` GraphQL schema 无字段/枚举/错误码变化，现有 `schemas/cloud-host.test.ts` 回归即可。 | 提案 §1.3 |

**契约影响声明**：对外仅追加式枚举值 `CloudContainerPurpose.HARNESS`，无 Breaking Change；旧客户端不查询/不使用该值时兼容，新 `admin-web` 消费该值时正确展示 `Harness`。内部 REST 路径/请求/响应/错误码均无变更。

### 3.2 backend

#### 3.2.1 admin-api

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/services/cloud-controller-client.ts` | 修改 | `PURPOSE_TO_GQL` 追加 `harness: 'HARNESS'`；`GQL_TO_PURPOSE` 追加 `HARNESS: 'harness'`；`mapCloudContainer()` 保持同源映射（在线 `list`/`start` 与降级 `findStoredCloudContainers` 共用，均返回 `purpose: 'HARNESS'`）；未知用途仍回落 `IDLE`、未知状态仍回落 `FAILED`；`toInternalPurpose` 未知值仍小写透传交控制面校验。 | 提案 §3.1 / §3.2 / §5.1；PRD 功能点 1 |
| `servers/admin-api/src/graphql/schemas/cloud-container.ts` | 修改 | `enum CloudContainerPurpose` 追加 `HARNESS`（见 §3.1）。 | 提案 §3.1 |
| `servers/admin-api/src/graphql/resolvers/cloud-container.ts` | 零改动 | 既有 `if (args.purpose !== 'IDLE') throw new GraphQLError('该任务类型暂未开放')` 已覆盖新枚举 `HARNESS` 的拒绝且不调用控制面；在线/降级共用 `mapCloudContainer` 无需改 resolver 逻辑。新增测试锁定行为。 | 提案 §5.1；PRD 功能点 1/3 |
| `servers/admin-api/src/models/cloud-container.ts` | 修改 | 只读镜像对齐写方：① schema options 改为 `{ collection: 'cloudcontainers', timestamps: true, autoIndex: false, strict: false }`；② `name` 保留 String/required 但移除 `unique: true`；③ `workloadIds` 改为 `[mongoose.Schema.Types.ObjectId]`（默认 `[]`），`workloadPlan.workloadId` 保持 ObjectId；④ 补齐写方关键字段：`workspaceId`、`harnessTypes: [String]`、`agentGearMinVersion`、`agentGearVersion`、`controllerKeyId`、`containerApiKeyId`、`expiresAt`、`mustFailure: Boolean default false`、`initTrigger`、`initCompletedAt`、`storageStorageClass`、`storageArchiveSkipped`；既有 `hostId/hostName/userId/tenantId/image/spec*/installedWorkloads` 保留并统一类型/默认值（归属 String、时间 Date/null、缺失数组 `[]`）；不声明任何 `index`/`unique`/`schema.index()`（不移除/创建写入方索引），保留 `findStoredCloudContainers()` 按 `createdAt: -1` 只读查询。 | 提案 §4.1 / §5.2；PRD 功能点 2；裁决 C4 |
| `servers/admin-api/src/services/cloud-controller-client.test.ts` | 修改 | 新增/覆盖：`mapCloudContainer({purpose:'harness'})` → `HARNESS`（含 stored Mongo doc `_id` + Date 形态）；`list()` 返回 harness 实例映射；`toInternalPurpose('HARNESS') === 'harness'` 且 `start('HARNESS')` 请求体 `purpose:'harness'`；未知 purpose 仍 `IDLE`、未知 status 仍 `FAILED`；既有 `ADMIN_TASK → admin-task` 等用例回归。 | 提案 §3.1 / §5.1；T-IA |
| `servers/admin-api/src/graphql/resolvers/cloud-container.test.ts` | 修改 | 新增：控制面不可达时 stored doc `purpose:'harness'` 降级返回 `purpose:'HARNESS'`（与在线路径一致）；`adminStartCloudContainer(purpose:'HARNESS')` 抛「该任务类型暂未开放」且 `cloudControllerClient.start` 不被调用；`WORKFLOW`/`SESSION` 既有拒绝与 `IDLE` 代理回归；鉴权守卫回归。 | 提案 §5.1；PRD 功能点 1/3 |
| `servers/admin-api/src/models/cloud-container.test.ts` | 新增 | 断言 `collection === 'cloudcontainers'`、`schema.options.autoIndex === false`、`schema.options.timestamps === true`、`schema.options.strict === false`；schema 声明索引列表仅含 `_id`（无 `index`/`unique` 声明；`name` 路径无 `unique`）；`workloadIds` caster 为 ObjectId、`workloadPlan.workloadId` 为 ObjectId；`mustFailure` 默认 false、归属/版本/存储关键字段存在且历史缺失读取不阻断；构造文档不触发写操作。 | 提案 §4.1 / §5.2；裁决 C4 |
| `servers/admin-api/src/graphql/schema.test.ts` | 修改（小） | 若已有断言结构，补充 `CloudContainerPurpose` 含 `HARNESS`（或由新增 contract 测试覆盖，保持既有平台守卫通过）。 | 提案 §3.1 |

#### 3.2.2 agent-api

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/cloud-container.ts` | 修改 | 只读镜像对齐写方：① schema options `{ collection: 'cloudcontainers', autoIndex: false, timestamps: true, strict: false }`；② 移除 `hostId` / `tenantId` / `workspaceId` 的字段级 `index: true`，且不声明任何 `schema.index()` / `unique`；③ `purpose` 使用 `enum: ['idle','harness','admin-task','workflow','session']`（保留安全默认 `'idle'`），`status` 默认 `'creating'` 并对齐写方状态值（读取容错由 `strict:false`/默认值保障）；④ `workloadIds: [ObjectId]`、`workloadPlan` 子文档 `workloadId: ObjectId`（`params Mixed`、`implicit/required Boolean` default false）；⑤ 补齐写方关键字段：`name`（String，无 unique）、`namespace`、`refId`、`image`、`agentGearMinVersion`、`billingStartedAt`、`specId/specName/specCpu/specMemoryGi/specEphemeralStorageGi`、`storageStorageClass`、`initTrigger`、`initCompletedAt`；保留既有 `hostId/controllerKeyId/containerApiKeyId/userId/tenantId/workspaceId/harnessTypes/agentGearVersion/expiresAt/hostName/exitReason/connectedAt/exitedAt/billingAccountId/currentWorkloadName/installedWorkloads/storage*/mustFailure`，`mustFailure` 默认 false。 | 提案 §4.1 / §5.2；PRD 功能点 2；裁决 C4 |
| `servers/agent-api/src/models/cloud-container.test.ts` | 修改 | 断言 `autoIndex:false`、`timestamps:true`、`strict:false`、`collection:'cloudcontainers'`；`schema.indexes()` 为空（无 hostId/tenantId/workspaceId 字段级索引与 schema 级索引）；`workloadIds` caster ObjectId、`workloadPlan.workloadId` ObjectId；关键字段存在与默认值（`mustFailure=false`、数组默认 `[]`、历史缺失 null 兼容）；`new CloudContainer(...)` 不产生额外约束/写入。 | 提案 §4.1 / §5.2；裁决 C4 |
| `servers/agent-api/src/routes/internal-auth.ts` | 新增 | 共享内部 Bearer 鉴权模块：导出纯函数 `timingSafeEquals(actual: string, expected: string): boolean`（长度不等直接 false，`crypto.timingSafeEqual` 恒定时间比较）；导出 `isInternalBearerAuthorized(req: Request): boolean`（`config.internalApiToken` 为空/缺失直接 false；读取 `Authorization` 必须为字符串并与 `Bearer ${token}` 按字节长度 + 恒定时间比较）；导出 Express 中间件 `requireInternalBearer(req, res, next)`（失败统一 `401 {"error":"UNAUTHORIZED"}`，不进入业务、不记录请求头/凭证明文，不新增日志字段）。 | 提案 §5.3 / §8.2；PRD 功能点 3；裁决 C5 |
| `servers/agent-api/src/routes/internal-cloud-host.ts` | 修改 | 删除本地 `authorized()` 与本地 `timingSafeEquals()`；引入 `requireInternalBearer` 与 `timingSafeEquals`：① `github-credential`、`commit-identity` 仍保留在前、继续走 `authenticateCredentialRequest` 双鉴权逻辑（服务令牌用共享 `timingSafeEquals`，Controller key 走既有 `lookupKey` + bcrypt 路径），不被服务间中间件拦截；② `/:id/ready` 与 `/:id/terminal` 使用 `requireInternalBearer` 作为路由级中间件（或等价地仅对这两条路由生效，保持原中间件实际覆盖范围）；③ 保持 401 `UNAUTHORIZED`、404 `NOT_FOUND`、400 `INVALID_BODY`、500 `INTERNAL_ERROR` 与幂等语义不变，不打印凭证明文。 | 提案 §5.3；PRD 功能点 3；裁决 C2/C5 |
| `servers/agent-api/src/routes/internal-cloud-storage.ts` | 修改 | 删除本地 `authorized()` 与 `crypto` 导入；路由器统一 `.use(requireInternalBearer)` 挂载共享中间件；`archives/usage/restores` 业务解析、400/404/500 与幂等语义不变。 | 提案 §5.3；PRD 功能点 3；裁决 C5 |
| `servers/agent-api/src/services/cloud-host/presenter.ts` | 修改 | ① `CLOUD_HOST_PUBLIC_ERRORS` 去除大小写重复维护：只保留单一规范条目（如 `'cloud host not found'`），匹配时对 message 做规范化（`toLowerCase()`）后与规范化集合比较，命中时 `throw new GraphQLError(message)` 保留**原始大小写文案**（`Cloud host not found` 与 `cloud host not found` 均原样透传）；② 移除不可达的 `Working directory already exists` 特判分支；③ 保留 `Working directory not found` → `extensions.code = 'WORKING_DIRECTORY_NOT_FOUND'`（按规范化匹配也得保留对应 code）、前缀白名单（`startsWith` 规则不变）与 `GraphQLError` 直接透传；④ 未命中公开名单或前缀的错误继续 `throw new GraphQLError('internal error')`，不新增公开文案/错误码。 | 提案 §3.3 / §5.3；PRD 功能点 3；裁决 C6 |
| `servers/agent-api/src/routes/internal-auth.test.ts` | 新增 | 覆盖：`timingSafeEquals` 等长相等/不等/长度不等/空串；`config.internalApiToken` 空配置时一律拒绝；无 `Authorization`/非字符串/非 Bearer/空 token/错误 token → 中间件 `401 {"error":"UNAUTHORIZED"}` 且 `next` 不调用；正确 `Bearer <token>` 放行；不输出/不记录令牌（可用 mock res/next 断言响应体和无日志泄露）。 | 提案 §5.3 / §8.2；PRD 功能点 3 |
| `servers/agent-api/src/routes/internal-cloud-host.test.ts` | 修改 | 更新/补充：无/错误/空 token 在 ready/terminal 返回 401 且 `handleReady`/`handleTerminal` 不调用、响应体统一 `{error:'UNAUTHORIZED'}`；有效 token 保持既有 200/404/400/幂等断言；`github-credential` / `commit-identity` 双鉴权（服务 token 与 Controller key 路径、401/403/404/200 unset 语义）回归不变。 | 提案 §5.3；PRD 功能点 3 |
| `servers/agent-api/src/routes/internal-cloud-storage.test.ts` | 修改 | 更新/补充：无/错误 token 在 `archives`/`usage`/`restores` 返回 401 `{error:'UNAUTHORIZED'}` 且 service handler 不被调用；有效 token 的 200/400/404 与 payload 转发断言全部回归。 | 提案 §5.3；PRD 功能点 3 |
| `servers/agent-api/src/services/cloud-host/presenter.test.ts` | 新增 | 覆盖：`Cloud host not found` 与 `cloud host not found` 均原样透传（保留各自大小写、不被收敛为 internal error）；公开名单内其他大小写/前缀示例回归；`Working directory already exists` 经 presenter 收敛为 `internal error`（不再有不可达特判分支），而 `working-directory-alias` `mapWorkingDirectoryError` 仍生成 `WORKING_DIRECTORY_ALREADY_EXISTS`；`Working directory not found` 保留 `WORKING_DIRECTORY_NOT_FOUND`；未列入名单的内部错误 → `internal error`；`GraphQLError` 直接透传。 | 提案 §3.3 / §5.3；PRD 功能点 3；裁决 C6 |

#### 3.2.3 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/controller-api` | 零改动 | 不读写 `cloudcontainers`，不涉及管理端用途映射、内部云容器/云存储回调或 `CloudHost` 错误白名单；本地控制器协议与权限不变。 |
| `servers/cloud-controller` | 零改动 | 本次以其写入模型/枚举/索引为事实基准，不修改 `CloudContainer` 写入模型、`/internal/*` 路由、回调用客户端或存储逻辑；不重建集合/索引。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 不消费管理端 `CloudContainerPurpose` 枚举，亦不涉及内部鉴权错误映射；`Harness` 用途实例由 cloud-controller 管理，无 CLI 变更。 |

### 3.3 frontend

#### 3.3.1 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/graphql/types.ts` | 修改 | `export type CloudContainerPurpose = 'IDLE' | 'HARNESS' | 'ADMIN_TASK' | 'WORKFLOW' | 'SESSION'`（手写类型与契约同步）。 | 提案 §5.1；审核待确认 4 |
| `apps/admin-web/src/components/cloud-containers/labels.ts` | 修改 | `CONTAINER_PURPOSE_LABELS` 追加 `HARNESS: 'Harness'`（专有名词标准大小写）；其余用途文案保持现状，`PURPOSE_OPTIONS` 不在此文件。 | 提案 §5.1；PRD 功能点 1；`ui-ux-standards.md` 术语一致性 |
| `apps/admin-web/src/graphql/generated/schema.ts` | 修改（生成物） | 通过 `pnpm --dir apps/admin-web run graphql:codegen` 重新生成，`CloudContainerPurpose` 追加 `'HARNESS'`；禁止手改生成物。 | `frontend-rules.md` L1 契约防线；审核待确认 4 |
| `apps/admin-web/src/graphql/generated/operations.ts` | 修改（生成物） | 与上同批 codegen 生成，枚举联合类型含 `'HARNESS'`；`graphql:check` + `tsc -b` 作为门禁。 | `frontend-rules.md` L1；审核待确认 4 |
| `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx` | 零改动 | `PURPOSE_OPTIONS = ['IDLE']` 保持现状，启动对话框仍仅提供 idle；不因枚举补齐开放 Harness 入口。新增测试锁定该行为。 | 提案 §5.1；PRD 功能点 1/3 |
| `apps/admin-web/src/pages/CloudContainersPage.tsx` | 零改动 | 页面使用 `CONTAINER_PURPOSE_LABELS[container.purpose]` 展示用途，补齐 labels/类型后自动正确展示 `Harness`，无布局或交互改动。 | 提案 §5.1 |
| `apps/admin-web/src/pages/__tests__/CloudContainersPage.test.tsx` | 修改 | 新增用例：列表夹具含 `purpose: 'HARNESS'` 容器时页面展示 `Harness`（不展示 `idle`），其他用途（`IDLE`/`ADMIN_TASK`/`WORKFLOW`/`SESSION`）展示文案回归；不新增交互流程。 | PRD 验收标准；L2 unit |
| `apps/admin-web/src/components/__tests__/StartContainerDialog.test.tsx` | 修改 | 新增断言：启动对话框 `任务类型` 选择项仍仅包含 `idle`（不出现 `Harness`/`后台任务`/`工作流`/`独立会话`），提交仍为 `IDLE`；既有参数/依赖/必须标记用例回归。 | 提案 §5.1；PRD 功能点 1/3 |

```bash
pnpm --dir apps/admin-web run graphql:codegen
pnpm --dir apps/admin-web run graphql:check
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run test:unit
```

#### 3.3.2 admin-web 注意点

- `graphql:codegen` 依赖 `contracts/admin-*.graphql`，必须在 §3.1 契约变更完成后执行；`schema.ts` / `operations.ts` 为生成物，不得手工编辑。
- 手写 `src/graphql/types.ts` 不在 codegen 输出范围，必须单独同步；`Record<CloudContainerPurpose, string>` 映射在新增联合成员后会触发 TS 穷举检查，确保 labels 同步补齐。

#### 3.3.3 agent-web

零改动。理由：`apps/agent-web` 不查询 `adminCloudContainers` / `adminStartCloudContainer`，不消费 `contracts/admin-cloud-container.graphql` 或 `CloudContainerPurpose`；本次后端只读镜像/鉴权/错误白名单不改变 agent-web 任何 GraphQL 字段、文案或交互。无需执行 codegen，仅保留既有回归。

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Volume/镜像构建参数/配置项；无需重新 `aspire publish`。 |
| `servers/*/src/config/index.ts` 与部署环境变量 | 零改动 | 不新增环境变量、Secret 或配置解析；复用既有 `INTERNAL_API_TOKEN`、`CLOUD_CONTROLLER_URL`、`MONGODB_URI`、`REDIS_URL`（双鉴权 Controller key 缓存既有依赖）。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增日志字段/脱敏/指标；不手改 vendor 副本；现有 pino `logger` 继续使用。 |
| 数据库与迁移 | 零改动 | 不新增/修改集合字段、索引与迁移脚本（不修改 `admin-api`/`agent-api`/`cloud-controller` `migrations/`）；`cloudcontainers` 结构与索引由 `cloud-controller` 唯一维护。 |
| `docs/knowledges/domain/02-上下文地图.md` | 修改（小） | §「同库共享集合」示例行补列 `admin-api 只读 cloudhosts/cloudstorages/cloudcontainers`（审核待确认 5，与当前代码事实及本需求一致）；不新增上下文或聚合。 |
| `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md` | 零改动（上游已同步） | 上游 commit `365ea898` 已补不变量 #16、对外契约表、口径陷阱 #3 与只读镜像消费口径；实现如发现代码事实偏差再按 Domain Model Sync 回写。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261222-feat-cloud-container-purpose-schema-alignment.md` | 新增（本文件） | 本实现方案；随本 PR 提交。 |
| `docs/engineering/plan/20261222-feat-cloud-container-purpose-schema-alignment-api-spec.md` | 新增 | 独立 API 集成测试 spec；随本 PR 提交。 |
| `tests/api/src/admin-api/cloud-container-purpose-schema-alignment-support.ts` | 新增 | 本套件夹具/helper：复用 `admin-api/helpers.ts`（`adminGql`/`ensureAdminLogin`）、`support/front-users.ts`（`createFrontUser`）、`agent-api/funding.ts`、`support/workspace-fixtures.ts`（`personalGlobalWorkspaceId`）、`cloud-controller/internal-api.test.ts` 的 harness 容器创建样板（`POST/DELETE /internal/containers`、`ensureHarnessWorkload`/`createHarnessContainer`）、`agent-api/working-directory-cloud-container-support.ts`（创建目录/控制器夹具）；新增 `seedCloudHost`、`seedCloudContainer`、`readIndexes`、`postAgentInternal` 等最小 helper。 |
| `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts` | 新增 | 按独立 spec 落地 `API-CPSA1~8`；不得以修改既有用例替代。 |
| 后端既有单测回归 | 运行 | `admin-api` 全部单测与 build；`agent-api` 全部单测与 build；`cloud-controller` / `controller-api` 既有相关单测回归（不改代码）。 |
| 前端回归 | 运行 | `admin-web` L1 `graphql:check` + `build`（`tsc -b`）+ L2 `test:unit`；`agent-web` 可选 `build` 回归。 |
| 既有 API 回归 | 运行（串行） | `tests/api/src/admin-api/cloud-container.test.ts`、`tests/api/src/cloud-controller/internal-api.test.ts`、`tests/api/src/agent-api/cloud-host-callback.test.ts`、`working-directory-cloud-container.test.ts`、`github.test.ts`、`github-project-token.test.ts`、`cloud-host-list-query-performance.test.ts`、`schema-index-invariants.test.ts`。 |
| 既有 E2E 回归 | 运行（与 API 串行，不并行） | `tests/e2e/src/admin-cloud-container.spec.ts`、`admin-cloud-workload.spec.ts`（黄金路径回归，无新增 UI E2E）。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **契约与枚举切片**：先改契约并新增 `schemas/cloud-container.contract.test.ts`（断言 `CloudContainerPurpose` 值域与契约逐字段一致），运行 RED 后改运行时 schema，再跑 GREEN。
2. **admin-api 用途映射切片**：先改 `cloud-controller-client.test.ts`（`harness ↔ HARNESS`、stored doc、未知回落）与 `resolvers/cloud-container.test.ts`（降级 Harness、HARNESS 启动拒绝且不调控制面），再改 `PURPOSE_TO_GQL` / `GQL_TO_PURPOSE`；resolver 保持不动以验证既有业务限制未被放宽。
3. **只读镜像切片**：先在 `admin-api` / `agent-api` 新增/修改 `models/cloud-container.test.ts`（`autoIndex:false`、`timestamps:true`、`strict:false`、零索引声明、ObjectId 类型、关键字段/默认值），再改两个模型文件；不引入迁移。
4. **共享内部鉴权切片**：先新增 `routes/internal-auth.test.ts`（空配置/缺失/错误/正确 token 与恒定时间比较）及路由测试 401 断言，再新增 `internal-auth.ts` 并让 `internal-cloud-host.ts` / `internal-cloud-storage.ts` 接入；双鉴权端点行为回归保持在 GREEN。
5. **错误白名单切片**：先新增 `services/cloud-host/presenter.test.ts`（大小写变体原样透传、不可达分支移除、`WORKING_DIRECTORY_NOT_FOUND` 保留、未知错误收敛），再改 `presenter.ts`；确认 `working-directory-alias` 的 `WORKING_DIRECTORY_ALREADY_EXISTS` 回归不变。
6. **前端消费切片**：先改契约并执行 `graphql:codegen` 生成类型，再同步手写 `types.ts` / `labels.ts`；先补/改页面与对话框测试（RED：HARNESS 展示缺失或类型未覆盖），再通过实现与生成物使测试/`graphql:check`/`build` GREEN。
7. **L3 API 切片**：按独立 spec 落 `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts`（先按 spec 写用例，在服务环境跑出 RED 后按真实缺陷修复实现，不放宽断言）；最后串行跑新增 + 既有回归。
8. **收口**：运行 `no-console` 守卫/既有单测、前端 L1/L2、API 回归与 E2E 精选回归；同步领域模型小修与上线检查。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `40-云资源与Harness`（CloudContainer 只读镜像与用途投影） | `admin-api` 将写入方用途值 `harness` 投影为 GraphQL `HARNESS`；`admin-api` / `agent-api` 只读镜像与 `cloud-controller` 写方对齐字段、类型、时间字段与索引纪律。 | `cloud-controller` 仍是 `cloudcontainers` 唯一写入方与索引维护方；只读服务不写、不建索引、不声明唯一约束；`CloudContainer` 字段语义/状态机/归属/计费口径零变更；未知用途/状态仅安全兜底。 |
| `40-云资源与Harness`（管理端契约投影） | `contracts/admin-cloud-container.graphql` 与运行时 schema 追加 `HARNESS`；`adminStartCloudContainer` 的业务校验（仅 `IDLE`）保持在聚合/应用服务边界，不因投影能力扩展而放宽。 | 契约仅追加向后兼容枚举；`admin-web` 只消费枚举做展示，不承载启动规则；不新增字段或跨租户查询，管理端鉴权边界不变。 |
| `90-密钥与工具` / 内部服务边界（鉴权与错误收敛） | 共享内部 Bearer 鉴权模块统一服务间回调入口；双鉴权端点保留既有凭据语义；`CloudHost` 公开错误映射按公开白名单收敛。 | 鉴权失败 fail-closed、恒定时间比较、不记录凭证；公开错误只透传明确业务文案并保留原始大小写，其他内部错误统一收敛；不新增免鉴权入口或错误码。 |
| `50-会话与交互` / `30-控制器` / `20-工作区` / `70-模型网关` / `80-计费与计量` | 零领域改动；`cloud-host/presenter.ts` 仅修正错误映射，不改变工作目录/会话/计费/模型展示字段与错误码。 | `Working directory` 领域继续由 `working-directory-alias.ts` 独立映射 `WORKING_DIRECTORY_ALREADY_EXISTS`/`WORKING_DIRECTORY_NOT_FOUND`；本次不改其语义或权限。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:check` + `tsc`/`build`）、L2 前端 unit/browser、L3 后端 API 集成（独立 spec `20261222-feat-cloud-container-purpose-schema-alignment-api-spec.md`，落地 `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts`）、L4 精简 E2E（既有 golden path 回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 契约 schema 双写守卫 | 运行时 `CloudContainerPurpose` 含 `HARNESS` 且与 `contracts/admin-cloud-container.graphql` 逐字段一致；`adminStartCloudContainer` 参数类型含枚举 | `servers/admin-api/src/graphql/schemas/cloud-container.contract.test.ts` | `pnpm --dir servers/admin-api test -- run src/graphql/schemas/cloud-container.contract.test.ts` |
| 后端 unit | admin-api 用途映射与启动限制 | `harness → HARNESS`（在线/降级 stored doc）、`HARNESS → harness`、`toInternalPurpose` 未知透传、未知 status/purpose 兜底；`adminStartCloudContainer(HARNESS/WORKFLOW/SESSION)` 拒绝且不调用控制面；`IDLE` 代理回归 | `servers/admin-api/src/services/cloud-controller-client.test.ts`、`src/graphql/resolvers/cloud-container.test.ts` | `pnpm --dir servers/admin-api test -- run src/services/cloud-controller-client.test.ts src/graphql/resolvers/cloud-container.test.ts` |
| 后端 unit | admin-api 只读镜像 | `autoIndex:false`、`timestamps:true`、`strict:false`、无索引/无 unique 声明、`workloadIds:[ObjectId]`、`workloadPlan.workloadId` ObjectId、关键字段/默认值与 `mustFailure` | `servers/admin-api/src/models/cloud-container.test.ts` | `pnpm --dir servers/admin-api test -- run src/models/cloud-container.test.ts` |
| 后端 unit | agent-api 只读镜像 | `autoIndex:false`、`timestamps:true`、`strict:false`、`schema.indexes()` 为空（移除 hostId/tenantId/workspaceId index）、ObjectId 工作负载字段、关键写方字段补齐与默认值 | `servers/agent-api/src/models/cloud-container.test.ts` | `pnpm --dir servers/agent-api test -- run src/models/cloud-container.test.ts` |
| 后端 unit | 共享内部 Bearer 鉴权 | `timingSafeEquals` 等长/不等/长度差；空配置拒绝；缺失/非 Bearer/空/错误 token → 401 `UNAUTHORIZED` 不调用 next；正确 token 放行；不打印凭据 | `servers/agent-api/src/routes/internal-auth.test.ts` | `pnpm --dir servers/agent-api test -- run src/routes/internal-auth.test.ts` |
| 后端 unit | 云容器/云存储回调路由 | 无/错误 token 401 且 handler 不调用；有效 token 既有 200/400/404/幂等回归；双鉴权端点服务 token/Controller key 回归 | `servers/agent-api/src/routes/internal-cloud-host.test.ts`、`src/routes/internal-cloud-storage.test.ts` | `pnpm --dir servers/agent-api test -- run src/routes/internal-cloud-host.test.ts src/routes/internal-cloud-storage.test.ts` |
| 后端 unit | 公开错误白名单 | `Cloud host not found` / `cloud host not found` 原样透传；`Working directory not found` 保留 code；`Working directory already exists` 在 presenter 收敛 `internal error` 而工作目录别名映射仍 `WORKING_DIRECTORY_ALREADY_EXISTS`；未知错误收敛；前缀白名单回归 | `servers/agent-api/src/services/cloud-host/presenter.test.ts`、`src/services/cloud-host-service.test.ts`（回归） | `pnpm --dir servers/agent-api test -- run src/services/cloud-host/presenter.test.ts src/services/cloud-host-service.test.ts` |
| 后端 build/守卫 | 编译与日志守卫 | `tsc` 全量通过；`no-console` 守卫（含测试/迁移）通过；`no-console` 不因新文件违例 | 各服务 `npm run build` / `test` | `pnpm --dir servers/admin-api run build && pnpm --dir servers/agent-api run build && pnpm --dir servers/admin-api test && pnpm --dir servers/agent-api test` |
| 前端 L1 | 静态契约与生成物 | codegen 后无漂移；`graphql:check` 与 `build`（`tsc -b`）通过；`CloudContainerPurpose` 含 `HARNESS` | `apps/admin-web/src/graphql/generated/*`、`types.ts` | `pnpm --dir apps/admin-web run graphql:check && pnpm --dir apps/admin-web run build` |
| 前端 L2 unit | 页面与启动对话框 | 容器 `purpose: 'HARNESS'` 渲染 `Harness`（不渲染 `idle`）；其他用途文案回归；启动对话框选项仍仅 `IDLE` | `apps/admin-web/src/pages/__tests__/CloudContainersPage.test.tsx`、`src/components/__tests__/StartContainerDialog.test.tsx` | `pnpm --dir apps/admin-web run test:unit` |
| L3 API 集成 | 端到端可观察行为 | 独立 spec `API-CPSA1~8`：在线 harness→HARNESS 与 IDLE 回归；GraphQL 枚举可解析、HARNESS/非 IDLE 启动拒绝且无控制面副作用、匿名 401；只读镜像读取 `agentGearVersion`/`workloadInstalling` 与索引形态；internal cloud-host/cloud-storage 401 与有效 token 行为；双鉴权端点回归；公开错误大小写变体透传与工作目录错误码不变 | `tests/api/src/admin-api/cloud-container-purpose-schema-alignment.test.ts` + `-support.ts` | `pnpm --dir tests/api test -- run src/admin-api/cloud-container-purpose-schema-alignment.test.ts` |
| L3 API 回归 | 既有套件 | 既有 admin 云容器、cloud-controller 内部 API、agent-api 回调/工作目录/模型推送/索引守卫全部通过 | `tests/api/src/admin-api/cloud-container.test.ts`、`cloud-controller/internal-api.test.ts`、`agent-api/cloud-host-callback.test.ts`、`working-directory-cloud-container.test.ts`、`github.test.ts`、`github-project-token.test.ts`、`cloud-host-list-query-performance.test.ts`、`schema-index-invariants.test.ts` | `pnpm --dir tests/api test`（串行；禁止与 E2E 并行） |
| L4 E2E 回归 | 跨服务黄金路径 | `admin-cloud-container.spec.ts` / `admin-cloud-workload.spec.ts` 既有黄金路径通过；不新增 UI 用例（本次无页面/交互/文案结构变更） | `tests/e2e/src/admin-cloud-container.spec.ts`、`admin-cloud-workload.spec.ts` | 串行运行相应用例（与 API 分开） |

**回归底线**：既有 `cloud-container.test.ts`（IDLE 启动/非 IDLE 拒绝）、`cloud-controller/internal-api.test.ts`（harness 创建与内部契约）、`cloud-host-callback.test.ts`（ready/terminal 鉴权与幂等）、`working-directory-cloud-container.test.ts`（`Working directory already exists`/`not found` 文案与 code）、`github.test.ts`（`commit-identity` 双鉴权/恒 bot）、`github-project-token.test.ts`（`github-credential` 双鉴权）必须保持通过；不得弱化权限/隔离/错误语义断言。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射

| 集合 | 字段 / 类型 | 本次变动 | 约束/默认 | 写入/读取口径 | 索引 |
|---|---|---|---|---|---|
| `cloudcontainers`（`cloud-controller` 唯一写入方） | `purpose` enum `idle/harness/admin-task/workflow/session`；`workloadIds: [ObjectId]`；`workloadPlan.workloadId: ObjectId`；`createdAt/updatedAt`；存在 `agentGearVersion`/`agentGearMinVersion`/`harnessTypes`/`expiresAt`/`mustFailure`/storage 快照等写方字段 | 写入方模型与集合结构**零变更**；不改字段、不新增/删除索引、不迁移/回填 | 写入方 `name` unique 由 `cloud-controller` 维护；读取方仅声明字段 | `cloud-controller` 写入；`agent-api` / `admin-api` 只读引用，只读服务不写任何文档 | 既有写入方索引保持不变（`_id_`、`name` 唯一索引及写方字段索引）；只读侧 `autoIndex:false` 且不声明任何索引/唯一约束，不调用 `createIndexes`/`syncIndexes` |
| `admin-api` 只读镜像 `CloudContainer` | `autoIndex:false`、`timestamps:true`、`strict:false`；`workloadIds:[ObjectId]`、`workloadPlan.workloadId:ObjectId`；补齐 `workspaceId`/`harnessTypes`/`agentGearVersion`/`agentGearMinVersion`/`mustFailure`/规格/存储等关键字段；`name` 无 unique | 修改（仅 schema 声明，非数据迁移） | 字段默认 `null`/`[]`/`false` 兼容历史行；未知字段由 `strict:false` 容忍 | 仅 `findStoredCloudContainers()` 读（降级列表），`mapCloudContainer` 归一 `HARNESS` | 不声明任何索引；启动不自动建索引 |
| `agent-api` 只读镜像 `CloudContainer` | `autoIndex:false`、`timestamps:true`、`strict:false`；移除 `hostId`/`tenantId`/`workspaceId` 字段级索引；`purpose` enum 含 harness；`workloadIds:[ObjectId]`、`workloadPlan.workloadId:ObjectId`；补齐 `name`/`namespace`/`refId`/`image`/`agentGearMinVersion`/`workloadIds`/`workloadPlan`/`billingStartedAt`/spec 快照/`storageStorageClass`/`initTrigger`/`initCompletedAt` 等 | 修改（仅 schema 声明，非数据迁移） | 既有 `mustFailure` 保留默认 false；历史缺失字段读取按 `null`/`[]`/`false` 容忍 | 只读 `findOne`/`find` 用于活动会话、工作负载安装、版本、存储与对账读取；不写入 | 不声明任何索引；启动不自动建索引 |
| `cloudcontainers` 迁移账本 | 无字段/新增迁移 | 无 migration 文件、无编号变更 | — | 存量数据直接可读；零回填 | 不改动任何既有迁移 |

### 6.2 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 契约与运行时 schema<br/>contracts/admin-cloud-container.graphql + admin-api schema<br/>追加 HARNESS 枚举"] --> B["2. admin-api 映射<br/>PURPOSE_TO_GQL / GQL_TO_PURPOSE + mapCloudContainer"]
    B --> C["3. 只读镜像声明对齐<br/>admin-api / agent-api models/cloud-container.ts<br/>autoIndex:false + timestamps:true + strict:false + 无索引"]
    C --> D["4. 服务启动校验<br/>cloud-controller 保持写方索引基线<br/>只读服务不建/不删/不改 cloudcontainers 索引"]
    D --> E["5. 运行期验证<br/>API-CPSA：HARNESS 展示/启动限制/鉴权/错误/索引形态"]
```

1. **无迁移/无回填**：本次不新增 migration 文件、不修改 `admin-api`/`agent-api`/`cloud-controller` 既有迁移；`cloudcontainers` 既有文档（含历史缺字段/旧用途记录）直接可读，零迁移。
2. **模型声明顺序**：先契约/运行时 schema，再 `admin-api` 映射与两服务只读模型声明；模型声明只影响 Mongoose 读取归一，不改变集合结构。只读模型 `autoIndex:false` 后服务启动不会对共享集合执行自动建索引。
3. **索引归属**：`cloudcontainers` 索引创建/演进仅由 `cloud-controller` 启动/运维维护（写方模型声明）；`admin-api`、`agent-api` 不执行该集合的 `createIndexes`/`syncIndexes`，不尝试删除写方索引。
4. **发布顺序**：见 §7.1；`admin-web` 先兼容 `HARNESS` 文案 → `admin-api` 提供契约/映射 → `agent-api` 发布鉴权/镜像/白名单收敛；`cloud-controller`、`controller-api` 保持不动，可按既有节奏独立滚动。
5. **回滚**：无数据/索引回滚脚本；按 §7.2 回滚应用镜像即可，回滚后旧代码按既有映射回落 `IDLE`（缺陷回到旧表现但数据与索引不受影响）。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前校验：`contracts/admin-cloud-container.graphql` 与 `schemas/cloud-container.ts` 契约守卫通过；`admin-api` / `agent-api` build + 全部单测通过；`admin-web` `graphql:check` + `build` + `test:unit` 通过；`tests/api` 新增 `API-CPSA*` 与既有回归串行通过；`tests/e2e` 相关黄金路径回归（与 API 串行）。
   - 确认现有 `cloudcontainers` 索引形态正常（写入方 `cloud-controller` 已维护），部署环境已配置既有 `INTERNAL_API_TOKEN` / `CLOUD_CONTROLLER_URL` / `MONGODB_URI` / `REDIS_URL`（无新增变量）。
2. **发布 `admin-web`**：先发布新前端静态资源（旧后端不返回 `HARNESS` 时完全兼容；新前端已具备 `HARNESS → Harness` 展示能力）。
3. **发布 `admin-api`**：发布包含契约枚举 `HARNESS`、双向映射、只读镜像对齐的后端镜像；确认启动日志无 Mongo 索引冲突/重复键错误，管理员打开容器运行时实例页验证在线列表无异常。
4. **发布 `agent-api`**：发布包含共享内部鉴权、只读镜像对齐、公开错误白名单收敛的后端镜像；确认启动正常、内部回调鉴权与 `agent-api` GraphQL 云主机查询正常。
5. **发布后验证**（使用既有只读/管理入口，不制造生产脏数据）
   - 管理端 `adminCloudContainers` 返回的 Harness 承载实例 `purpose === 'HARNESS'` 且页面展示 `Harness`（非 `idle`）；`adminCloudContainerControlPlane` 在线时 `online=true`。
   - 非 `IDLE` 启动请求（含 `HARNESS`）仍返回「该任务类型暂未开放」，不会创建容器。
   - 内部云容器 `ready`/`terminal` 与云存储回调无 token/错误 token 返回 401 `UNAUTHORIZED`；合法服务调用与 `github-credential`/`commit-identity` 正常。
   - 工作目录重复/不存在仍返回既有文案与 `WORKING_DIRECTORY_ALREADY_EXISTS`/`WORKING_DIRECTORY_NOT_FOUND`；`Cloud host not found`/`cloud host not found` 均按原文透传。
   - 启动日志无 `cloudcontainers` 索引冲突、无凭证明文泄露；观察一个轮询周期无异常错误率抬升。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| `admin-web` 异常 | 回滚 `admin-web` 到上一版本镜像/静态包 | 若 `admin-api` 已发布并返回 `HARNESS`，旧前端会将 `HARNESS` 展示为空/未知（不崩溃、不影响查询）；优先与 `admin-api` 同批回滚，或先回滚 `admin-api` 再回滚 `admin-web`。 |
| `admin-api` 异常 | 回滚 `admin-api` 到上一版本镜像 | 旧版本 `PURPOSE_TO_GQL` 无 `harness`，Harness 实例重新显示为 `IDLE`（回到修复前行为）；无数据/索引变更，无需 DB 回滚；旧版本模型 `unique:true`/自动索引行为回归，但写入方索引已存在，重启后关注启动日志索引冲突即可。 |
| `agent-api` 异常 | 回滚 `agent-api` 到上一版本镜像 | 共享鉴权/白名单/只读镜像回到旧实现；集合结构、数据、索引未变，无需回滚数据；无向旧版本回滚的接口/数据不兼容。 |
| 前端/后端同步回滚顺序 | 先回滚 `admin-api`，再回滚 `admin-web`；`agent-api` 独立回滚 | 枚举追加为向后兼容变更，任意顺序不破坏既有查询/数据；无需回滚 `cloud-controller` 或 `controller-api`（零改动）。 |

### 7.3 监控告警

- **无新增指标/日志契约/告警规则**（遵循 `contracts/observability.md`）；复用既有 pino 结构化日志与现有监控面板。
- 上线后关注：
  - `admin-api` GraphQL 云容器列表/启动的 `INTERNAL_SERVER_ERROR` 与 `CONTROL_PLANE_UNAVAILABLE` 比例，以及降级告警 `cloud-controller 不可达，降级读取 Mongo 落库状态` 频次；
  - `agent-api` 内部回调 401/403 比例（`/internal/cloud-hosts/*/ready|terminal`、`/internal/cloud-storages/*/archives|usage|restores`、`github-credential`、`commit-identity`）异常突增；
  - `agent-api` `ready-failed` / `terminal-failed` 错误日志与 `GraphQL internal error` 比例；
  - 服务启动日志是否出现 `cloudcontainers` 索引冲突/重复键/`autoIndex` 相关错误（只读侧应无自动建索引操作）；
  - 业务侧核对管理端容器用途分布中 `HARNESS` 可见性，确认不再把 Harness 实例归到 `IDLE`。
- 告警阈值沿用现有平台规则；如上线后观察到内部回调 401 突增，优先检查调用方 `INTERNAL_API_TOKEN` 注入与共享中间件挂载范围，不降低鉴权强度。

### 7.4 环境变量清单

| 变量 | 变更 | 使用方 | 说明 |
|---|---|---|---|
| `INTERNAL_API_TOKEN` | 无变更（既有必需） | `admin-api`、`agent-api`、`cloud-controller` | 内部 REST 调用与共享内部 Bearer 鉴权 fail-closed 依据；缺失/空配置时内部回调一律 401；不得打印明文 |
| `CLOUD_CONTROLLER_URL` | 无变更（既有） | `admin-api` | 管理端内部代理 `/internal/containers`；本次不改变地址/超时行为 |
| `MONGODB_URI` | 无变更（既有必需） | 所有服务 | 共享 `cloudcontainers` 只读镜像连接；本次无迁移/索引变更 |
| `REDIS_URL` | 无变更（既有） | `agent-api` | `github-credential` 双鉴权 Controller key 查询缓存既有依赖；本次不改缓存键/TTL |
| 新增环境变量 | **无** | — | 无新增开关、无密钥变更；`aspire/AgentGear.AppHost`、`aspire/manifest`、`deploy` 零改动 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（基线 `feature/20261222-cloud-container-purpose-schema-alignment` @ `365ea898`） | 对计划的影响 |
|---|---|---|
| F1 | `servers/admin-api/src/services/cloud-controller-client.ts`：`PURPOSE_TO_GQL` 仅有 `idle/admin-task/workflow/session`，`GQL_TO_PURPOSE` 无 `HARNESS`；`mapCloudContainer` 未知用途回落 `IDLE`；契约与运行时 schema 枚举均缺 `HARNESS`；`admin-web` `types.ts` 与 `labels.ts` 缺 `HARNESS`。 | Phase 1 补双向映射与契约枚举；Phase 5 同步前端手写类型/文案与 codegen。 |
| F2 | `admin-api` `services/cloud-controller-client.ts` 的 `mapCloudContainer()` 被在线 `list/start` 与 `models/cloud-container.ts` 的 `findStoredCloudContainers()` 共用；resolver 降级路径直接映射 stored doc。 | 只改映射表即可同时修复在线与降级；补 resolver 降级用例锁定共用入口。 |
| F3 | `admin-api/src/graphql/resolvers/cloud-container.ts`：`adminStartCloudContainer` 已显式 `if (args.purpose !== 'IDLE') throw new GraphQLError('该任务类型暂未开放')`，且发生在调用 `cloudControllerClient.start` 之前。 | 业务限制无需改代码；新增 `HARNESS` 拒绝测试，确保不因枚举扩展开放启动。 |
| F4 | `servers/admin-api/src/models/cloud-container.ts`：已有 `timestamps: true`，但 `name` 带 `unique: true`、`workloadIds: [String]`，无 `autoIndex:false`/`strict:false`，缺 `workspaceId`/`agentGearVersion`/`agentGearMinVersion`/`harnessTypes`/`expiresAt`/`mustFailure`/部分存储字段。 | Phase 2 按写入方对齐字段/类型，移除唯一约束并显式 `autoIndex:false`、`strict:false`；补模型单测。 |
| F5 | `servers/agent-api/src/models/cloud-container.ts`：已保留 `strict:false` 与 `mustFailure`（#853 引入），但无 `timestamps:true`/`autoIndex:false`，`hostId`/`tenantId`/`workspaceId` 仍带 `index:true`，缺 `workloadIds`/`workloadPlan`/`agentGearMinVersion`/规格与部分写方字段。 | Phase 2 保留已有 `mustFailure` 并补声明对齐；移除字段级索引、启用 `timestamps` 与 `autoIndex:false`。 |
| F6 | `servers/agent-api/src/routes/internal-cloud-host.ts` 本地 `authorized()` 与 `timingSafeEquals()`；双鉴权路由 `github-credential`/`commit-identity` 注册在 `.use(authorized)` 之前，由 `authenticateCredentialRequest` 独立鉴权；`servers/agent-api/src/routes/internal-cloud-storage.ts` 另有本地 `authorized()`；其它内部路由（users/tenants/model-config/harness-registry）也有重复实现。 | Phase 3 新增共享 `internal-auth.ts`，只迁移云容器 `ready/terminal` 与云存储路由；双鉴权端点复用 `timingSafeEquals` 但保留独立鉴权语义；不扩大迁移到其它内部路由（裁决 C5）。 |
| F7 | `servers/agent-api/src/services/cloud-host/presenter.ts`：`CLOUD_HOST_PUBLIC_ERRORS` 同时含 `Cloud host not found` 与 `cloud host not found`；`Working directory already exists` 特判分支存在但该文案不在集合/前缀中，永远不可达；`Working directory not found` 在集合中并带 `WORKING_DIRECTORY_NOT_FOUND` 映射；`working-directory-alias.ts` 独立映射 `WORKING_DIRECTORY_ALREADY_EXISTS`。 | Phase 4 大小写不敏感规范键匹配并保留原始 message，移除不可达分支，保留 `Working directory not found` code 映射；补 presenter 测试与工作目录回归。 |
| F8 | 现有测试基线：`admin-api/src/services/cloud-controller-client.test.ts` 有 `mapCloudContainer` 未知回落/ADMIN_TASK 用例；`resolvers/cloud-container.test.ts` 有 WORKFLOW/SESSION 拒绝用例；`agent-api` 路由测试覆盖 401/双鉴权/400/404；`tests/api` 有 `admin-api/cloud-container.test.ts`、`cloud-controller/internal-api.test.ts`、`agent-api/cloud-host-callback.test.ts`、`working-directory-cloud-container.test.ts`、`github.test.ts`、`github-project-token.test.ts`。`admin-api/src/models/cloud-container.test.ts` 当前不存在。 | 按矩阵更新/新增对应单测；新增 `admin-api` 模型测试与 `presenter` 测试；API 集成新增独立 spec 文件。 |
| F9 | `servers/cloud-controller/src/models/cloud-container.ts` 为写方事实基准：`CONTAINER_PURPOSES` 含 `harness`、`name` unique、`timestamps:true`、`status/hostId/tenantId/workspaceId/storageId` 等字段索引、`workloadIds: [ObjectId]`、`workloadPlan.workloadId: ObjectId`、`mustFailure` 默认 false。 | `cloud-controller` 零改动；只读模型逐字段/类型对齐，不在只读侧声明索引。 |
| F10 | `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` 与 `01-聚合与实体.md` 已在 `365ea898` 同步 Issue #848 不变量 #16、契约表、口径陷阱 #3 与只读镜像消费口径；`02-上下文地图.md` 第 446 行仍只列 `admin-api 只读 cloudhosts/cloudstorages`。 | 本计划同步补列 `02-上下文地图.md`（审核待确认 5）；40 目录两文档零新增事实。 |
| F11 | `apps/admin-web` 同时维护手写 `src/graphql/types.ts` 与 codegen 生成的 `src/graphql/generated/{schema,operations}.ts`；`StartContainerDialog.tsx` 的 `PURPOSE_OPTIONS` 固定为 `['IDLE']`；`CloudContainersPage.tsx` 直接使用 `CONTAINER_PURPOSE_LABELS[container.purpose]`。 | Phase 5 生成物必须通过 `graphql:codegen` 再生成，手写类型与 labels 同步；启动选项保持零改动并补测试。 |

### 8.2 计划期裁决（含上游审核 5 项待确认事项）

| 裁决 | 事项 | 结论 |
|---|---|---|
| C1 | PRD §2.2 L66「永远命中的分支」笔误 | 按 PRD §1.1/§3.2 与提案 §1.1 语义理解为「**永远无法命中的分支**」；不阻塞实现，不回改已评审 PRD；实现按移除不可达分支执行。 |
| C2 | 提案 §2.1 架构图 `DUAL --> CC` 连线方向歧义 / §10 链接多一层 `../` | 以提案 §5.3 正文与 PRD §3.2 为准：双鉴权端点在 `agent-api` 内部，共享中间件只挂 `ready/terminal` 与云存储回调；实现不改提案锁定文档。计划与 spec 内链接使用 `../common-rules.md`/正确相对路径。 |
| C3 | 审核待确认 4：`admin-web` 手写类型与生成物同步 | `types.ts` 手写补 `HARNESS`，`labels.ts` 补 `'Harness'`；`generated/{schema,operations}.ts` 只由 `pnpm --dir apps/admin-web run graphql:codegen` 生成，CI 以 `graphql:check` + `build` 为门禁；不手改生成物。 |
| C4 | `mustFailure` 已在 `agent-api` 模型存在（#853）/ admin-api 模型缺关键字段 | `agent-api` 保留现有 `mustFailure`（默认 false）并补对齐测试；`admin-api` 只读镜像同步补 `mustFailure` 与其它关键写方字段；两服务均不引入迁移。 |
| C5 | 共享内部鉴权模块与挂载范围 | 新增 `servers/agent-api/src/routes/internal-auth.ts`，导出 `timingSafeEquals`、`isInternalBearerAuthorized`、`requireInternalBearer`；仅 `internal-cloud-host.ts` 的 `ready/terminal` 与 `internal-cloud-storage.ts` 全部路由挂载；`github-credential`/`commit-identity` 保留既有独立双鉴权路由但复用 `timingSafeEquals`；不迁移其它内部路由。 |
| C6 | 公开错误白名单匹配实现 | `CLOUD_HOST_PUBLIC_ERRORS` 规范化为单一大小写不敏感键集合（保留一条 `cloud host not found` 规范项），匹配时 `message.toLowerCase()` 命中后抛出**原始 message**；`Working directory not found` 规范匹配仍带 `WORKING_DIRECTORY_NOT_FOUND` code；删除 `Working directory already exists` 特判；前缀白名单与未知错误收敛 `internal error` 不变。 |
| C7 | 发布与回滚顺序 | 先 `admin-web`（兼容新枚举展示）→ 再 `admin-api` → `agent-api` 可独立；回滚先 `admin-api` 再 `admin-web`，`agent-api` 独立；无数据/索引迁移，无需回滚 `cloud-controller`/`controller-api`。 |
| C8 | 领域模型同步范围 | 上游已同步 `40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md`；本计划按审核待确认 5 补列 `docs/knowledges/domain/02-上下文地图.md` 同库共享集合示例为 `admin-api 只读 cloudhosts/cloudstorages/cloudcontainers`；不新增上下文/聚合/事件。 |
| C9 | 降级视图 API 集成测试边界 | 控制面不可达需改变进程级服务连通性，不在共享 `tests/api` 环境强制停服；降级映射由 `admin-api` 单测（`resolvers/cloud-container.test.ts` + `cloud-controller-client.test.ts` stored doc）确定性覆盖；API spec 验证在线映射与共享映射契约，并在「不在范围」注明，避免用固定 sleep/暴力停服制造不稳定用例。 |
| C10 | GraphQL 枚举与前端兼容 | 仅追加 `HARNESS`，旧客户端不查询新值兼容；不新增 GraphQL 字段/错误码；`adminStartCloudContainer` 契约参数类型虽可出现 `HARNESS`，业务校验继续仅允许 `IDLE`。 |

## 9. 验收 checklist

- [ ] `contracts/admin-cloud-container.graphql` 与 `admin-api` 运行时 `CloudContainerPurpose` 均包含 `HARNESS`，契约守卫测试逐字段一致且通过。
- [ ] `admin-api` `PURPOSE_TO_GQL` / `GQL_TO_PURPOSE` 覆盖 `harness ↔ HARNESS`；在线列表与降级 stored doc 的 Harness 实例均返回 `HARNESS`，不再回落 `IDLE`；未知用途仍安全回落 `IDLE`、未知状态回落 `FAILED`。
- [ ] `adminStartCloudContainer` 业务仍仅接受 `IDLE`；`HARNESS`/`WORKFLOW`/`SESSION` 均返回既有「该任务类型暂未开放」且不调用控制面；启动对话框可选项仍仅 `IDLE`。
- [ ] `admin-web` 手写类型、`CONTAINER_PURPOSE_LABELS`（`HARNESS: 'Harness'`）与 codegen 生成物同步；`graphql:check`、`build`（`tsc -b`）、`test:unit` 通过；列表测试展示 `Harness` 不展示 `idle`。
- [ ] `admin-api` 与 `agent-api` 只读 `CloudContainer` 镜像均显式 `autoIndex: false`、无任何索引/唯一约束声明、`timestamps: true`、`strict: false`；字段/类型对齐写入方（`workloadIds:[ObjectId]`、`workloadPlan.workloadId:ObjectId`、`purpose` 含 `harness`、关键写方字段齐全）；模型单测通过；运行期不产生索引冲突、不修改 `cloudcontainers` 数据。
- [ ] `agent-api` 云容器 `ready`/`terminal` 与云存储 `archives`/`usage`/`restores` 共用 `internal-auth.ts` 内部 Bearer 鉴权中间件；空配置/缺失/错误/空 token 均 401 `UNAUTHORIZED` 且不进入业务、不记录凭证明文；合法 token 行为不变。
- [ ] `github-credential` 与 `commit-identity` 双鉴权端点（服务令牌或 Controller key）既有通过/拒绝/404/`unset`/状态码语义保持不变；未被服务间中间件误拦截。
- [ ] `CLOUD_HOST_PUBLIC_ERRORS` 无大小写重复维护，`Cloud host not found` 与 `cloud host not found` 均按原始文案透传；`Working directory already exists` 不可达特判分支移除；工作目录领域 `WORKING_DIRECTORY_ALREADY_EXISTS`/`WORKING_DIRECTORY_NOT_FOUND` 映射回归不变；未知内部错误仍收敛为 `internal error`，无新增公开错误文案/错误码。
- [ ] 领域模型文档状态：`docs/knowledges/domain/40-云资源与Harness` 上游已同步且实现复核无偏差；`docs/knowledges/domain/02-上下文地图.md` 已补列 `admin-api` 只读 `cloudcontainers`；无新增限界上下文/聚合字段/状态机/权限。
- [ ] 新增 `tests/api` 独立套件按 spec 落地并通过 `API-CPSA1~8`；既有 `tests/api`、单元、L2、L4 精选回归按串行纪律通过（API 与 E2E 不并行）。
- [ ] 无数据迁移/回填；无新增环境变量、Secret、端口、依赖包或 Aspire/Compose manifest 变更；上线步骤/回滚/监控/环境变量清单已评审。

## 10. 相关文档与命令参考

### 10.1 相关文档

- [关联 PRD：容器运行时实例用途识别与内部数据一致性修复](../../product/draft/20261222-cloud-container-purpose-schema-alignment.md)
- [关联技术提案：容器运行时实例用途识别与内部数据一致性修复](../proposals/20261222-feat-cloud-container-purpose-schema-alignment.md)
- [独立 API 集成测试 Spec](./20261222-feat-cloud-container-purpose-schema-alignment-api-spec.md)
- [管理端云容器 GraphQL 契约](../../../contracts/admin-cloud-container.graphql)
- [Cloud Controller WS 与内部 REST 契约](../../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../../contracts/observability.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [上下文地图](../../knowledges/domain/02-上下文地图.md)
- [通用开发规范](../common-rules.md)、[后端开发规范](../backend-rules.md)、[前端开发规范](../frontend-rules.md)、[UI/UX 规范](../ui-ux-standards.md)

### 10.2 常用命令参考

```bash
# 后端单测与构建
pnpm --dir servers/admin-api test -- run src/graphql/schemas/cloud-container.contract.test.ts
pnpm --dir servers/admin-api test -- run src/services/cloud-controller-client.test.ts src/graphql/resolvers/cloud-container.test.ts
pnpm --dir servers/admin-api test -- run src/models/cloud-container.test.ts
pnpm --dir servers/admin-api test
pnpm --dir servers/admin-api run build
pnpm --dir servers/agent-api test -- run src/models/cloud-container.test.ts
pnpm --dir servers/agent-api test -- run src/routes/internal-auth.test.ts src/routes/internal-cloud-host.test.ts src/routes/internal-cloud-storage.test.ts
pnpm --dir servers/agent-api test -- run src/services/cloud-host/presenter.test.ts src/services/cloud-host-service.test.ts
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build

# 前端 L1/L2
pnpm --dir apps/admin-web run graphql:codegen
pnpm --dir apps/admin-web run graphql:check
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run test:unit

# L3 API 集成（仅用 Aspire 编排；串行，不与 E2E 并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CLOUD_CONTROLLER_URL=http://localhost:<cloud-controller-port> \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<internal-api-token> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/admin-api/cloud-container-purpose-schema-alignment.test.ts
```
