---
description: 云容器列表查询性能、规格价格展示与运行期模型下发扇出优化（Issue #846）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：请求级 DataLoader 与 Session.aggregate 批量活动会话统计、规格报价 L1+Redis 短期缓存与 single-flight、cloud-host-model-push 单轮按工作区 Memo 与活跃会话单次 $in 批量查询、cloudhosts/cloudstorages 复合索引幂等迁移 049（048 保留 #482 清理）、云存储 archive/restore/fork 写后返回复用、领域模型微调、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 云容器列表查询性能与模型下发扇出优化 - 实现方案

**功能名称**：云容器列表查询性能与模型下发扇出优化（Issue #846）
**关联提案**：[[../proposals/20261220-feat-cloud-host-list-query-performance.md]]
**关联 PRD**：[[../../product/draft/20261220-cloud-host-list-query-performance.md]]
**关联 Issue**：[Deliay/z-agent-gear#846](https://github.com/Deliay/z-agent-gear/issues/846)
**计划版本**：v1.0
**创建日期**：2026-12-20
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261220-cloud-host-list-query-performance`
**主 PR**：[Deliay/z-agent-gear#859](https://github.com/Deliay/z-agent-gear/pull/859)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`70-模型网关/00-上下文概览.md`、`80-计费与计量/00-上下文概览.md`。本计划**不新增领域事实**（无新限界上下文、聚合、字段、状态机、权限）；按上游审核待确认事项 4 在本节点顺手修正 `40-云资源与Harness/01-聚合与实体.md` 的 `CloudHost` 索引列表（移除重复 `{controllerId}` 行、补齐固定索引名）；实现期以代码为准复核，如发现偏差按 `common-rules.md` 的 Domain Model Sync 回写修正。

> 本计划是 [[../proposals/20261220-feat-cloud-host-list-query-performance.md]]（技术提案 v1.0，已评审通过）与 [[../../product/draft/20261220-cloud-host-list-query-performance.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261220-feat-cloud-host-list-query-performance-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/cloud-host-list-query-performance.test.ts` 与 `cloud-host-list-query-performance-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下六组改动：

1. **云容器列表读路径批量加载（backend）**：在 GraphQL 请求上下文创建请求级 DataLoader，批量加载 `CloudContainer`（`agentGearVersion` / `workloadInstalling`）、`CloudStorage`（摘要 + `currentArchive`）、`WorkingDirectory`（canonical + 旧集合兼容与归属校验）、`CloudHost`（`Controller.cloudHost`）与活动会话数；`CloudHostService.list()` 由逐台 `Session.countDocuments` 改为单次 `Session.aggregate` `$group`（显式补齐作用域条件并转换为 `ObjectId`）；`CloudHost.workloadInstalling` 对非 `STARTING` 云容器直接返回 `null`。
2. **规格报价短期缓存与并发合并（backend）**：`CloudHostSpecService` 的规格报价按 `(cpu, memoryGi, ephemeralStorageGi)` 归一为键，使用进程内 L1（有界 Map ≤500、TTL 60s）+ Redis L2（`SET ... EX 60`）+ 进程内按 key single-flight；失败不缓存、余额不缓存；`cloudHostSpecs` / `CloudHost.spec` / `cloudHostSpecBillingQuote` 共用同一报价入口，降级与错误语义不变。
3. **运行期模型清单下发去重（backend）**：`cloud-host-model-push` 单轮扇出内按 `resourceWorkspaceId` memo `ModelProvision` Promise（只在本轮生命周期内有效）；`providersSyncEnabled` 时收集目标 `controllerId` 后单次 `Session.find({controllerId: {$in: [...]}, ...})` 批量判定精简模式，按 `controllerId` 分组，逐台推送与失败隔离、并发上限 5 保持不变。
4. **索引声明与幂等迁移（backend / infra）**：清理 `cloudhosts` 重复 `{controllerId: 1}` 声明（保留字段级单一声明）；为 `cloudhosts` 增加命名复合索引 `cloud_host_workspace_deleted_created`、`cloud_host_status_deleted`，为 `cloudstorages` 增加 `cloud_storage_status_updated`；新增幂等迁移 `049-cloud-host-cloud-storage-query-indexes`（`ensureIndex`、固定索引名、无数据回填；`048` 编号保留给 #482 工作目录清理迁移）。
5. **云存储写操作直接复用写后返回（backend）**：`archive` / `restoreToArchive` 直接使用 `findOneAndUpdate(..., { returnDocument: 'after' })` 的返回文档映射响应；`fork` 直接使用 `CloudStorage.create(...)` 返回文档映射响应；移除成功路径无条件追加的 `findById`；仅保留既有错误/CAS 回退分支与原状态机语义。
6. **测试、文档与上线收口（qa / docs）**：补齐后端单测（查询次数、聚合 ObjectId/作用域、缓存 TTL/single-flight/失败不缓存、模型下发 memo/批量查询/轮次隔离、云存储写后无回读、迁移幂等与模型声明）、独立 API 集成测试 spec（`API-CHLP1~15`）与既有回归；同步修正领域模型索引列表；产出上线单与验收 checklist。

### 1.2 在范围

- **后端**：`servers/agent-api` 的 GraphQL loaders / resolvers / `AuthContext` / 请求上下文工厂、`CloudHostService` 活动会话数聚合、`CloudHostSpecService` 报价缓存、`cloud-host-model-push`、`cloud-storage-service` 写操作、`WorkingDirectory`/`CloudStorage` 批量读取支撑、`cloud-host`/`cloud-storage` 模型索引声明、迁移 `049` 与启动注册、相关单测。
- **契约与前端**：**零代码改动**（`contracts/cloud-host.graphql` 无变更、前端查询与生成物不变）；仅复核既有契约守卫与前端构建/单测回归。
- **数据**：无新增集合/字段/回填；仅新增 3 个命名复合索引并清理 1 处重复索引声明，通过幂等迁移落地。
- **文档**：本实现计划、独立 API 集成测试 spec；领域模型 `40-云资源与Harness/01-聚合与实体.md` 索引列表微调。
- **测试**：后端单测与契约守卫、独立 L3 API 套件（`API-CHLP1~15`）与既有 API 回归、L1 前端 `graphql:check`/`build` 与既有 L2 回归、既有云容器/云存储 L4 E2E 精选回归（无新增 UI 用例）。

### 1.3 不在范围

- **GraphQL schema / API 形态**：`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`servers/agent-api/src/graphql/schemas/*`、分页化 `myCloudHosts`、新增 REST/MCP 接口。
- **前端**：`apps/agent-web`、`apps/admin-web` 零改动（查询已选择 `CloudHostFields`，无新增字段/文案/布局/交互；不执行 `graphql:codegen` 变更）。
- **其它后端服务**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 零改动（详见 §3.2.2；`admin-api` 的 `cloudhosts` 只读模型不声明索引、`cloudstorages` 镜像不建索引，无需同步）。
- **规格报价范围（上游审核待确认 1，裁决 C1）**：`CloudStorageSummary.hourlyCredits`（`resolvers/cloud-storage.ts` 中按父对象 `WeakMap` 缓存的 `billingClient.getStorageQuote(sizeGi)`）**保持不在本 Issue 范围**，不改其缓存策略；如后续需要跨存储去重另立 Issue。
- **业务语义**：云容器/云存储状态机、生命周期、归属/权限/多租户可见性、计费金额/账单/规格分段小时计费、价格档位与 `admin-api` 计费逻辑；不新增价格变更事件/主动失效协议；不修改 `harness:models` 协议、推送并发上限/重试策略与 `cloud-controller` 侧逻辑。
- **数据回填/新配置**：不做数据迁移/回填；不新增环境变量、Secret、端口、频道、依赖包、Aspire/Compose manifest 变更或 `contracts/observability.md` 变更。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线与测试先行<br/>契约零改动核对 + 模型索引声明 + 迁移 049 测试<br/>T-CHLP-MODEL1 先红"]
    P1["Phase 1 请求级 Loader 与活动会话聚合<br/>cloud-host-loaders + CloudHostService.list aggregate<br/>T-CHLP-LOAD* / AGG* / RES* 先红"]
    P2["Phase 2 规格报价缓存<br/>spec-quote-cache L1+L2+single-flight<br/>T-CHLP-CACHE* 先红"]
    P3["Phase 3 模型下发轮次 Memo 与批量会话<br/>cloud-host-model-push 改造<br/>T-CHLP-PUSH* 先红"]
    P4["Phase 4 云存储写后返回复用<br/>archive/restore/fork 移除多余 findById<br/>T-CHLP-STORE* 先红"]
    P5["Phase 5 迁移 049 注册与领域模型微调<br/>index.ts 注册 + 01-聚合与实体索引列表<br/>幂等/默认名替换验证"]
    P6["Phase 6 QA 收口<br/>独立 API spec 落地 API-CHLP1~15 + 既有回归<br/>前端 L1/L2 回归 + E2E 精选回归 + 验收 checklist"]

    P0 --> P1
    P0 --> P2
    P0 --> P3
    P0 --> P4
    P0 --> P5
    P1 --> P6
    P2 --> P6
    P3 --> P6
    P4 --> P6
    P5 --> P6
```

- **Phase 0 先锁定可测接口与模型事实**：先补模型/迁移测试（`049` 列表断言、重复 `controllerId` 声明已清理、模型与迁移固定索引名一致、默认名旧索引替换、重复执行幂等、无数据回填）；契约零改动用既有 `schemas/cloud-host.test.ts` 守卫回归确认。
- **Phase 1 列表读路径**：先写 `cloud-host-loaders.test.ts`（批量/去重/请求隔离/降级/最新初始化容器/旧集合兼容）与 `cloud-host-service.test.ts` 聚合单测（N 台云容器只调用一次 `aggregate`、`$match` 显式为 `ObjectId` 且带作用域条件），再实现 `cloud-host-loaders.ts`、`cloud-host-service.ts`、`resolvers/cloud-host.ts`、`resolvers/auth.ts`、`index.ts`；resolver 测试同步改造（既有 mock 的 `Session.countDocuments`/`CloudHost.findOne` 断言按新 loader 路径更新）。
- **Phase 2 报价缓存**：先写 `cloud-host-spec-quote-cache.test.ts`（L1 命中/过期/有界淘汰、Redis L2 命中、single-flight、失败不缓存、Redis 异常降级、键/值不含身份信息）与服务测试，再实现 `cloud-host-spec-quote-cache.ts` 并接入 `CloudHostSpecService` 三个入口。
- **Phase 3 模型下发**：先写 `cloud-host-model-push.test.ts` 新用例（同工作区一次计算多次推送、不同工作区各算、单台失败隔离、共享 Promise 拒绝逐台捕获、会话批量 `$in` 单次查询、缺失 workspace/container 跳过、连续两轮不复用、并发上限 5），再改造 `cloud-host-model-push.ts`。
- **Phase 4 云存储写后返回**：先更新/新增 `cloud-storage-service.test.ts` 断言（`archive`/`restoreToArchive` 只调用一次 `findOneAndUpdate` 且无 `findById`；`fork` 使用 `CloudStorage.create` 返回文档且无 `findById`；失败分支与回滚不变），再改 `cloud-storage-service.ts`。
- **Phase 5 迁移与文档**：新增 `049-cloud-host-cloud-storage-query-indexes.ts` 并在 `index.ts` 启动迁移 base 列表注册（置于 `045` 之后、`046` 之前，保持顺序递增）；修正 `01-聚合与实体.md`。
- **Phase 6 收口**：按独立 API spec 落 `tests/api/src/agent-api/cloud-host-list-query-performance-support.ts` + `.test.ts`（`API-CHLP1~15`）；串行执行既有 `tests/api` 回归；执行前端 L1/L2 回归与云容器/云存储 E2E 精选回归（API 与 E2E 禁止并行同一套服务）。
- **发布顺序（§7.1）**：仅发布 `agent-api`（先模型/迁移/后端能力，无前端与其它服务顺序依赖；前端零改动）；回滚仅需回滚 `agent-api` 镜像，新增索引可保留（对旧代码无害），Redis 缓存键 TTL ≤60s 自然过期。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` | 零改动 | 复核确认无字段/类型/参数/可空性/枚举/错误码变更；`CloudHost`、`CloudStorageSummary`、`Controller.cloudHost`、`Query.cloudHostSpecs`、`Query.cloudHostSpecBillingQuote`、`Query.myCloudHosts` 保持现状。 | 提案 §3.1；PRD 功能点 1~5「不改变用户可见功能」 |
| `contracts/cloud-storage.graphql` | 零改动 | 云存储写操作返回类型与状态映射不变；本次仅移除服务层多余回读，不改变返回形态。 | 提案 §3.2/§5.1.4 |
| `contracts/observability.md` | 零改动 | 不新增字段字典/脱敏规则/频道；新增日志复用既有 pino 字段与 `err` 约定。 | 提案 §9.3；`common-rules.md` |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 零改动 | 手写 schema 与契约一致，无结构变更。 | `schemas/cloud-host.test.ts` 双写守卫 |
| `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | 零改动（回归守卫） | 现有契约逐字段对齐测试必须继续通过；不新增字段断言。 | 提案 §3.1「无 schema 变更」 |

**契约影响声明**：本次无任何 API 契约变更（GraphQL/REST/OpenAPI/MCP/WebSocket/Socket.IO/内部 REST），旧客户端与前端生成物无需适配；无 Breaking Change 风险。

### 3.2 backend

#### 3.2.1 agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/loaders/cloud-host-loaders.ts` | 新增 | 导出 `CloudHostLoaders` 与 `createCloudHostLoaders({ userId })`、`getCloudHostLoaders(context, userId)`（在请求 context 上惰性挂载，**禁止模块级单例**）。加载器：① `hostStorage`：按 `storageId` 批量 `CloudStorage.find({_id:{$in:...}}).select('name sizeGi status usageBytes currentArchive').lean()`（经 `cloudStorageService.getSummariesByIds`），返回 `{ summary, hasCurrentArchive }`（`summary` 保持 `CloudStorageSummary` 形状，`currentArchive` 仅内部用于 `storageRestoring`，不向 GraphQL 暴露）；无效 id/缺失返回 `null`；② `containerAgentGearVersion`：按 `containerId` 批量 `CloudContainer.find({_id:{$in:...}}).select('agentGearVersion')` 返回 `string \| null`；③ `workloadInstalling`：按 `hostId` 批量 `CloudContainer.find({hostId:{$in:...}, status:'initializing'}).sort({createdAt:-1}).lean()`，每主机取最新一条 `currentWorkloadName`，缺失返回 `null`；④ `workingDirectory`：复用/调用 `workingDirectoryService.findByIdsVisible(ids, userId)`（canonical + 旧集合 `controllerworkspaces` 兼容，内部保留 `legacyFindWorkingDirectories` 批量路径），闭包绑定请求 `userId`；返回目录视图（含 `userId`/`controllerId`/`path`）；⑤ `controllerCloudHost`：按 `controllerId` 批量 `CloudHost.findOne` 等价查询 `{ controllerId: {$in: ...}, ...actorFilter(userId), deletedAt: null }`，返回 `Map<controllerId, host doc>`（每控制器一条，按既有 `Controller.cloudHost` 口径）；⑥ `activeSessionCount`：按 `controllerId` 批量调用 `cloudHostService.countActiveSessionsByControllerIds(ids, userId)`（显式作用域 `ObjectId` 过滤 + `$group`）。每个 DataLoader 独立 `try/catch`，失败时记 `warn`（`{ err, loader, batchSize }`，pino 原生签名、错误进 `err`）并返回 `null` / `false` / `0` / 空 Map 降级；不逐实体打日志。 | 提案 §2.1/§3.1/§3.4/§5.1.1/§9.3；审核待确认 4 |
| `servers/agent-api/src/services/cloud-host-service.ts` | 修改 | ① 新增导出/方法 `countActiveSessionsByControllerIds(controllerIds: string[], userId: string): Promise<Map<string, number>>`：过滤有效 `controllerId` ObjectId 后构造匹配条件并显式转换为 `mongoose.Types.ObjectId`（**`Session.aggregate` 不执行 Mongoose 字符串→ObjectId 自动转换**）：有工作区上下文时 `{ controllerId: { $in: objectIds }, status: { $ne: 'ended' }, tenantId: new ObjectId(ctx.tenantId), workspaceId: new ObjectId(ctx.id) }`；无上下文时 `{ controllerId: { $in: objectIds }, status: { $ne: 'ended' }, userId: new ObjectId(userId), tenantId: new ObjectId(userId) }`（与 `Session.countDocuments` + 插件作用域等价且不扩大范围）；执行单次 `Session.aggregate([{ $match }, { $group: { _id: '$controllerId', count: { $sum: 1 } } }])`，返回字符串键 Map，未命中为 0。② `list(userId)`：主查询保持 `CloudHost.find({ ...actorFilter(userId), deletedAt: null }).sort({ createdAt: -1 }).lean()`；活动会话数改由 `countActiveSessionsByControllerIds` 单次聚合得到并映射回 `mapCloudHost`，移除逐台 `Session.countDocuments`（N=0 时不聚合）。③ `mapCloudHost` 不改字段集合（不新增 `userId`）；保留 `countActive` 供单机 `stop` 等路径使用。④ `defaultWorkingDirectory(host)` 保留兼容方法（供非 GraphQL 调用/单测），并抽出纯路径回退 helper 供 resolver loader 复用；归属校验规则不变（有上下文按 `controllerId`，无上下文按 `userId`）。⑤ `getAgentGearVersionInfo` 调整为由调用方可传入已加载的 `currentVersion`（或新增纯组装 helper），`latestVersion` 继续走 `getLatestAgentGearVersion()`，缺失/异常降级不变。 | 提案 §5.1.1/§4.1；审核待确认 2；代码事实 F2/F7/F14 |
| `servers/agent-api/src/services/cloud-host-spec-quote-cache.ts` | 新增 | 独立规格报价缓存模块（无 DB/GraphQL 依赖，便于单测）：常量 `SPEC_QUOTE_CACHE_TTL_SECONDS = 60`、`SPEC_QUOTE_L1_MAX_ENTRIES = 500`、键 `cloud-host-spec-quote:{cpu}:{memoryGi}:{ephemeralStorageGi}`（三个资源量先 `Number` 归一，非法/NaN 走原样错误路径）；缓存值仅 `{ hourlyCredits, tiers }`（`SpecQuoteWire` 的最小报价数据，不含 `specId`/`name`/`prices`/余额/任何用户或租户信息）。流程：L1 命中且未过期 → 返回；否则进程内按 key single-flight（`Map<string, Promise<...>>`，完成后 `finally` 清理）→ 等待者共享同一结果或错误；首次发起者查 Redis L2 `GET key`，命中则回填 L1（保留原 JSON 值）返回；未命中调用注入的 upstream `getSpecQuote`，成功写入 L1（有界淘汰最旧键）与 Redis（`SET key value EX 60`）；上游失败不写任何缓存并抛出原错误。Redis 读/写/解析失败仅 `warn`（`{ err, key }`）并降级到 L1/直连，不抛业务错。导出可测试的创建/重置入口（如 `createSpecQuoteCache({ fetcher, redis?, now? })` 或 `getSpecQuoteCached(spec)` + `resetSpecQuoteCacheForTest()`），默认使用 `billingClient.getSpecQuote` 与 `getRedisClient()`；不新增环境变量。 | 提案 §4.2.1/§5.1.2；PRD 功能点 2 |
| `servers/agent-api/src/services/cloud-host-spec-service.ts` | 修改 | `quoteHourlyCredits(spec)` 改走缓存模块取 `hourlyCredits`；`quoteResources(spec)` 并行执行「缓存报价（`hourlyCredits`/`tiers`）+ 实时 `billingClient.getAccount('tenant', tenantId)`」，报价失败按原错误抛出（余额查询失败仍返回 `availableBalance: null`），余额绝不进入缓存；`quoteById(id)` 可见性/`spec not found` 语义不变；`listVisible()` 的单规格失败逐项回退本地价目行为不变（仅底层 `getSpecQuote` 变为缓存入口）；`CloudHost.spec` 降级逻辑由 resolver 现有 catch 保持。 | 提案 §4.2.1/§5.1.2/§5.2；PRD 功能点 2 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.ts` | 修改 | ① 移除模块级 `hostStorageCache = new WeakMap` 与本地 `loadHostStorage`；改为从 `context.cloudHostLoaders`（缺失时通过 `getCloudHostLoaders(context, userId)` 在 context 上创建）取加载器。② `CloudHost.storage` 返回 loader 的 `summary`；`storageRestoring` 先判断 `parent.status !== 'STARTING'` 返回 `false`，否则用 loader 的 `hasCurrentArchive`（保持不额外暴露 GraphQL 字段）。③ `CloudHost.defaultWorkingDirectory`/`defaultWorkspace` 按 `parent.workingDirectoryId ?? parent.workspaceId` 调用 `workingDirectory` loader；归属校验保持原规则：有工作区上下文时要求目录 `controllerId === parent.controllerId`，无上下文时要求目录 `userId === (parent.userId ?? 请求 userId)`（请求 userId 由 loader 闭包提供）；不通过/缺失回退 `config.cloudHostDefaultWorkspace`。④ `CloudHost.agentGearVersion` 用 `containerAgentGearVersion` loader 取 `currentVersion` + `getLatestAgentGearVersion()` 取 `latestVersion`，装配 `upgradeAvailable`/`autoUpdateIntervalMinutes` 并保留整字段失败降级。⑤ `CloudHost.workloadInstalling` 先判断 `parent.status !== 'STARTING'` 直接返回 `null`（不调用 loader/不查集合），仅 `STARTING` 调 `workloadInstalling` loader；`hostId` 取 `String(parent.id ?? parent._id ?? '')`，空返回 `null`。⑥ `Query.cloudHost` 保持软删仍返回的语义，活动会话数改由 `context.cloudHostLoaders.activeSessionCount.load(controllerId)`；`Controller.cloudHost` 保持仅 `type=cloud` + 已登录才返回，改用 `controllerCloudHost` + `activeSessionCount` loader（不直接 `CloudHost.findOne`/`Session.countDocuments`）；`myCloudHosts` 仍调用 `cloudHostService.list(userId)`；`spec` 仍走 `cloudHostSpecService.quoteHourlyCredits`（已缓存），降级 fallback 不变。⑦ 清理不再使用的 `Session`/`CloudHost` 直接查询 import（按实际保留）。 | 提案 §3.1/§5.1.1/§5.1.2；F1/F7/F8/F12；审核待确认 4 |
| `servers/agent-api/src/graphql/resolvers/auth.ts` | 修改 | `AuthContext` 增加 `cloudHostLoaders?: CloudHostLoaders`（导入类型）；其余鉴权接口不变。 | 提案 §3.4；参考既有 `loaders?: WorkflowInstanceLoaders` |
| `servers/agent-api/src/index.ts` | 修改 | 导入 `createCloudHostLoaders`；Yoga `context` 两个分支（`requestAuth` 路径与兜底 `authenticateUser` 路径）在 `currentUser?.id` 存在时与 `workflowInstanceLoaders` 并列创建 `cloudHostLoaders: createCloudHostLoaders({ userId })`；未登录不创建。注册迁移 `049`：import `* as migration049...` 并加入 `runMigrations(selectStartupMigrations([...], ...))` 的 base 列表（紧随 `migration045`、早于 `046` 开头的门控迁移），不需要新门控。 | 提案 §3.4/§4.1；既有 `index.ts` loader 模式 |
| `servers/agent-api/src/services/working-directory.ts` | 修改（小） | 确认/复用 `findByIdsVisible(ids, userId)` 作为 loader 单源；如内部旧集合查询仍走私有 `legacyFind`，改为复用 `working-directory-compat.ts` 的 `legacyFindWorkingDirectories` 批量函数（保留 `controllerworkspaces` 旧集合批量兼容与合并优先级 `canonical > legacy`）；不改变 `findById`/写路径/映射字段。 | 提案 §5.1.1；审核待确认 4；F7 |
| `servers/agent-api/src/services/cloud-storage-service.ts` | 修改 | ① 新增 `getSummariesByIds(ids: string[])`：批量查 `CloudStorage.find({ _id: { $in: validObjectIds } }).select('name sizeGi status usageBytes currentArchive').lean()`，返回 `Map<id, { summary, hasCurrentArchive }>`；`getSummary(id)` 可复用或保持现状，返回形状不变。② `archive(id, userId)`：移除成功后无条件 `CloudStorage.findById(id)`，直接 `this.present(moved)`（`moved` 为空仍按 `storage is not archivable` 抛错；CAS 过滤条件、控制面异常回滚与旧 `currentArchive` 恢复逻辑完全不变）。③ `restoreToArchive(id, userId)`：移除成功后无条件 `findById`，直接 `this.present(moved)`（同步失败回滚/失败态写入逻辑不变）。④ `fork(id, input, userId)`：记录 `const created = await CloudStorage.create({...})` 返回文档（Mongoose 文档转 plain object），成功调用控制面后直接 `this.present(createdDoc)`，移除 `CloudStorage.findById(storageId)`；同步失败写入 `CREATE_FAILED` 与删除新 PVC 的清理逻辑不变。⑤ 其他既有 `updated ?? findById` 条件回退路径（`create`/`destroy`/`retryArchive` 等）**不在本次改动范围**，保持原语义。 | 提案 §4.1/§5.1.4；PRD 功能点 5；审核待确认 3；F5 |
| `servers/agent-api/src/services/cloud-host-model-push.ts` | 修改 | ① 新增单轮扇出上下文（在 `pushModelProvisionForTenant` / `pushModelProvisionForAllRunning` 调用内创建，轮次结束释放）：`workspaceMemo: Map<string, Promise<ModelProvision \| null>>` 与可选的批量会话映射 `Map<controllerId, sessions>`。② `resolveProvisionForHost` 改为 `resolveProvisionForWorkspace(round, workspaceId)`：首次访问某工作区时创建 Promise（`systemWorkspaceContext` → `runWithWorkspace(context, findAll models/providers + buildModelProvision)`）；`resourceWorkspaceId` 缺失仍按主机告警跳过；工作区上下文缺失返回 `null`（告警）；同工作区并发主机等待同一 Promise；**每个等待主机各自的 `pushToHost` try/catch 捕获共享 Promise 拒绝**，不向事件循环泄漏未处理拒绝、不影响其他工作区。③ 当 `config.providersSyncEnabled === true` 时，在逐台推送前收集目标主机中有效 `controllerId`（去重），在 `runWithWorkspace(undefined, ...)` 内执行**一次** `Session.find({ controllerId: { $in: ids }, status: { $ne: 'ended' }, externalSessionId: { $nin: [null, ''] } }).select('controllerId modelAccessMode').lean()`；按 `controllerId` 分组映射；单台精简判定保持「该 controllerId 存在活跃会话且全部 `modelAccessMode === 'protocol'` 才 `true`，否则 `false`」；平台开关关闭时不做该查询且全部 `minimal=false`。批量查询异常时 `warn` 并按全量（`minimal=false`）继续推送（计划期裁决 C8），不阻断整轮。④ 保留每主机独立 `try/catch`、缺失 `containerId`/`resourceWorkspaceId` 跳过并 `warn`、`delivered:false` 仅告警、并发上限 `MODEL_PUSH_CONCURRENCY = 5` 与原成功/失败隔离；`applyGlobalModelRefresh` single-flight 逻辑不变。 | 提案 §4.2.3/§5.1.3；PRD 功能点 3；代码事实 F4 |
| `servers/agent-api/src/models/cloud-host.ts` | 修改 | ① 删除 `cloudHostSchema.index({ controllerId: 1 });`（与字段级 `controllerId: { ..., index: true }` 重复），保留字段级单一声明。② 新增命名复合索引：`cloudHostSchema.index({ resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1 }, { name: 'cloud_host_workspace_deleted_created' })`、`cloudHostSchema.index({ status: 1, deletedAt: 1 }, { name: 'cloud_host_status_deleted' })`；其余字段/索引/插件不变。 | 提案 §4.1；领域模型 40-01；F6 |
| `servers/agent-api/src/models/cloud-storage.ts` | 修改 | 新增命名复合索引 `cloudStorageSchema.index({ status: 1, updatedAt: 1 }, { name: 'cloud_storage_status_updated' });`（与现有 6 个索引及 `ensureIndex` 约定一致）；字段/状态机/其他索引不变。 | 提案 §4.1；领域模型 40-01 |
| `servers/agent-api/src/migrations/049-cloud-host-cloud-storage-query-indexes.ts` | 新增 | 幂等索引迁移（`name = '049-cloud-host-cloud-storage-query-indexes'`，日志 `logger.child({ component: 'migration/049-cloud-host-cloud-storage-query-indexes' })`，无 `console`）：导出 `CLOUD_HOST_STORAGE_QUERY_INDEXES`（3 条：`cloudhosts` → `cloud_host_workspace_deleted_created` `{resourceWorkspaceId:1,deletedAt:1,createdAt:-1}`、`cloud_host_status_deleted` `{status:1,deletedAt:1}`；`cloudstorages` → `cloud_storage_status_updated` `{status:1,updatedAt:1}`），`run()` 对每条调用 `ensureIndex(collection, keys, options)`（固定索引名；已一致跳过；同键默认名旧索引由 `ensureIndex` 替换；非默认名冲突按既有逻辑暴露），不执行任何数据回填/字段变更，可重复执行；Mongo 连接未就绪 `warn` 跳过（沿用 045 模式）。 | 提案 §4.1/§5.1.4；领域模型 40-01；裁决 C5 |
| `servers/agent-api/src/graphql/loaders/cloud-host-loaders.test.ts` | 新增 | T-CHLP-LOAD1~8：同 tick 多个 id 合并单次批量查询（经 mock service 调用次数断言）；重复 id 去重；缺失/异常降级返回 `null`/`false`/`0` 且 `warn`（`{err, loader, batchSize}`）；两个 `createCloudHostLoaders` 实例互不共享缓存（请求隔离）；`workloadInstalling` 按 hostId 只取 `initializing` 且每个 host 取 `createdAt` 最新；`workingDirectory` 校验闭包 `userId` 兼容 `parent.userId ?? userId` 与旧集合回退；存储摘要隐藏 `currentArchive`；`activeSessionCount` 单次聚合分组映射。 | 提案 §5.1.1；测试矩阵 §5 |
| `servers/agent-api/src/services/cloud-host-service.test.ts` | 修改 | `list` 用例改断言单次 `Session.aggregate` 调用与 N 台映射；新增聚合 `$match` 显式 ObjectId/作用域（有上下文 `tenantId`+`workspaceId`、无上下文 `userId`+`tenantId`）/`status != ended`/分组映射 0；N=50 时 `Session.countDocuments` 不调用且 `aggregate` 只调用 1 次；`mapCloudHost` 字段不变；`defaultWorkingDirectory` 兼容回归；`getAgentGearVersionInfo` 兼容回归。 | 提案 §5.1.1/§8；T-CHLP-AGG1~5 |
| `servers/agent-api/src/services/cloud-host-spec-quote-cache.test.ts` | 新增 | T-CHLP-CACHE1~8：L1 命中/60s 过期（fake timers）/有界 500 淘汰最旧；Redis L2 命中回填 L1 且不调用上游；冷缓存同 key 10 并发只调用 1 次上游且结果一致（single-flight 完成后清理，下一轮可再次触发）；上游失败不写 L1/Redis、下一请求可重试；Redis 读写/JSON 异常仅 `warn` 不抛；键仅三元组（数值/字符串归一一致）、值不含身份字段；`getSpecQuote`/缓存值不包含 `availableBalance`。 | 提案 §4.2.1/§5.1.2/§8；PRD 功能点 2 |
| `servers/agent-api/src/services/cloud-host-spec-service.test.ts` | 修改 | 更新 billing mock 断言：`listVisible` 同规格多规格列表按缓存去重/逐项降级仍 820；`quoteHourlyCredits` 走缓存；`quoteResources`/`quoteById` 报价来自缓存但 `getAccount` 每次实时调用（连续调用 account 调用次数增加且返回新余额）；可见性/`spec not found`/余额失败 `null` 回归。 | 提案 §5.1.2；T-CHLP-CACHE |
| `servers/agent-api/src/services/cloud-host-model-push.test.ts` | 修改 | 新增/更新 T-CHLP-PUSH1~8：同工作区 2 台主机 `systemWorkspaceContext`/`findAllModels`/`findAllProviders`/`buildModelProvision` 各 1 次且两台均 `pushHarnessModels`；不同工作区各 1 次；单台推送抛错不影响同/其他工作区；共享 Promise reject 被各主机捕获不产生未处理拒绝；`providersSyncEnabled=true` 时 `Session.find` 单次 `$in` 查询并按 controllerId 分组（含无会话/部分 file-sync/全 protocol/缺 externalSessionId 过滤）；平台开关关闭零查询且 minimal=false；缺失 workspace/container 跳过告警；连续两轮调用重新计算（不复用上轮 memo）；并发上限 5 回归；批量会话查询失败降级全量并告警。既有 `applyGlobalModelRefresh` 单飞/补跑用例保持通过。 | 提案 §5.1.3；F4；裁决 C8 |
| `servers/agent-api/src/services/cloud-storage-service.test.ts` | 修改 | 更新 T-AR1/T-RS1/T-FORK2 等 mock 返回写后文档；新增断言 `archive` 成功后 `CloudStorage.findById` 不调用且返回 `findOneAndUpdate` 返回文档字段；`restoreToArchive` 同理；`fork` 后 `findById` 不调用且返回 `CloudStorage.create` 返回文档（`id`/`name`/`status:CREATING`/`forkedFromStorageId`）；失败（非 IDLE/无归档/非 forkable/控制面异常）与回滚（`updateOne`/取消状态）断言保持；既有回调/幂等/销毁/挂载测试回归。 | 提案 §5.1.4；F5；审核待确认 3 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.test.ts` | 修改 | 按 loader 化更新 mock（引入 `cloud-host-loaders` mock 或按请求 `createCloudHostLoaders`）；新增 T-CHLP-RES1~6：`myCloudHosts` 使用 service.list 结果；`cloudHost` 活动会话经 loader 且软删仍返回；`Controller.cloudHost` 工作区上下文 `actorFilter` 空过滤/无上下文 userId 过滤、local 返回 null、经 loader 一批解析；`workloadInstalling` 非 `STARTING` 直接返回 null 且不调用 loader（`STARTING` 调用并返回名称）；`storage`/`storageRestoring` 共享同 loader 结果且不暴露 `currentArchive`；`defaultWorkingDirectory` 经 loader 归属校验与默认路径回退；`agentGearVersion` 经 loader 当前版本 + 最新版本装配与异常降级；`CloudHost.spec` 调用缓存后的 `quoteHourlyCredits` 与降级不变。 | 提案 §3.1/§5.1.1；F1/F7/F12 |
| `servers/agent-api/src/index.migration-gating.test.ts` | 修改（回归/如有必要） | 保持 046/047 门控断言不变；如新增 049 在 base 列表的注册方式无法由该测覆盖，补独立最小断言或确保既有用例不回归。 | 现有测试结构 |

#### 3.2.2 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | `models/cloud-host.ts` 为只读模型（无 `index: true` / 无 schema 索引声明，启动 `createIndexes` 仅建 `_id`），`models/cloud-storage.ts` 镜像明确不建索引；计费/规格价目/查询逻辑不涉及本次缓存（缓存仅在 agent-api 调用侧）；无新内部 REST 契约。 |
| `servers/controller-api` | 零改动 | 不读取 `cloudhosts`/`cloudstorages` 新增索引，不涉及规格报价/模型清单扇出；`controllers` 仅由本服务写入与既有接口保持不变。 |
| `servers/cloud-controller` | 零改动 | `/internal/containers/:id/harness-models` 与 `ModelProvision` 协议不变；容器/存储生命周期逻辑不受影响。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 不涉及云容器列表查询、规格报价缓存或模型清单计算侧；`harness:models` 消费方无感。 |

### 3.3 frontend

#### 3.3.1 agent-web

零代码改动。理由：`contracts/cloud-host.graphql` 与 `contracts/cloud-storage.graphql` 无变更；`apps/agent-web/src/graphql/queries.ts` 的 `CLOUD_HOST_FIELDS` 已包含本次全部受影响的派生字段（`activeSessionCount`、`defaultWorkingDirectory`、`storage`、`storageRestoring`、`spec { hourlyCredits }`、`agentGearVersion`、`workloadInstalling`），`MY_CLOUD_HOSTS`、`CLOUD_HOST`、`GET_CONTROLLERS`、`CLOUD_HOST_SPECS`、`CLOUD_HOST_SPEC_BILLING_QUOTE` 查询与类型无需更新；PRD 明确不新增/删减页面、字段、文案与交互。回归命令：

```bash
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
```

（如实现阶段发现确需调整 GraphQL 文档/生成物，必须先改契约并说明原因；本计划审计结论为零改动。）

#### 3.3.2 admin-web

零改动：管理后台不消费云容器列表读模型/规格报价缓存/模型下发扇出链路，契约无变更，无生成物变化。

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/migrations/049-cloud-host-cloud-storage-query-indexes.ts` + `src/migrations/049-...test.ts` | 新增 | 幂等索引迁移与单测（见 §3.2.1 / §6）；无数据回填、无字段变更。 |
| `servers/agent-api/src/index.ts` | 修改 | 启动迁移 base 列表注册 `049`（见 §3.2.1）；无新配置项/开关。 |
| `servers/agent-api/src/config/index.ts` | 零改动 | 缓存 TTL 60s/L1 上限 500 作为模块常量，不新增环境变量；复用既有 `REDIS_URI`、`MONGODB_URI`、`CLOUD_HOST_DEFAULT_WORKSPACE`、`ADMIN_API_URL`、`INTERNAL_API_TOKEN`。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Data Volume/镜像/环境变量；无需重新 `aspire publish`。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增日志字段字典/脱敏规则/频道；新增 `warn` 复用既有 pino 原生字段（`err`/`component`）与 `logger.child`；禁止手改 vendor 副本。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；仅 `agent-api` 需发布；无迁移回滚脚本、无 Secret 变更。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261220-feat-cloud-host-list-query-performance.md` | 新增（本文件） | 本实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261220-feat-cloud-host-list-query-performance-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/agent-api/cloud-host-list-query-performance-support.ts` | 新增 | 本套件夹具/helper：复用 `createFrontUser`/`fundFrontUser`/`personalGlobalWorkspaceId`/`gql`/`gqlRaw`/`gqlError`/`waitFor`/`startMockServer` 与既有 cloud-controller 内部 REST 调用样板；新增 `seedCloudHost`、`seedWorkingDirectory`（canonical/legacy）、`seedCloudStorage`、`seedCloudContainer`、`seedSessions`、`seedCloudHostSpec`、`redisSetWithTtl`/`redisGet`/`redisTtl`/`redisDel`、`createHarnessContainer`（调 `POST /internal/containers` purpose=harness 并落 `cloudcontainersecrets`）、`postInternalAgent`（存档/复原回调与模型刷新）、`readContainerSecret`、`readIndexes`、`createTeamWorkspaceFixture`（团队工作区/成员直插样板，与 `workspace.test.ts` 同口径）。 |
| `tests/api/src/agent-api/cloud-host-list-query-performance.test.ts` | 新增 | 按 API spec 落地 `API-CHLP1~15`；不得以修改既有用例替代。 |
| 既有 API 回归（`tests/api/src/agent-api/cloud-host.test.ts`、`cloud-storage.test.ts`、`cloud-storage-archive-optimization.test.ts`、`cloud-host-spec.test.ts`、`cloud-host-billing-quote.test.ts`、`workspace.test.ts`、`model-config-push.test.ts`、`schema-index-invariants.test.ts`） | 修改（仅必要回归同步） | 不改变既有断言语义；如因 `myCloudHosts`/`cloudHost` 字段读取顺序或 storage 返回时序产生基线差异，先复核是否为本需求预期行为（写后返回/排序/空值）再最小同步；`schema-index-invariants.test.ts` 可补充新增索引断言或由新 API 套件覆盖。 |
| 前端回归 | 零新增测试 | 执行 L1 `graphql:check`/`build` 与既有 L2 `test:unit`；无 UI 变更不新增组件测试。 |
| 领域模型同步 | 修改 | `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md` 按审核待确认 4 / 裁决 C5 修正索引列表（移除重复 `{controllerId}` 行、补固定索引名）；其余 3 篇已随提案同步且无需新增事实。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **模型/迁移切片**：先写 `049-cloud-host-cloud-storage-query-indexes.test.ts`（导出名、`CLOUD_HOST_STORAGE_QUERY_INDEXES` 3 条固定名/键、模型 `schema.indexes()` 与迁移一致、`cloudhosts` 仅声明一个 `{controllerId:1}`、预置默认名同键索引 `resourceWorkspaceId_1_deletedAt_1_createdAt_-1` 被 `ensureIndex` 替换、重复 `run()` 索引集合不变、文档无变更）→ 修改 `models/cloud-host.ts`/`models/cloud-storage.ts`、新增迁移、注册 `index.ts`。
2. **Loader 切片**：先在 `cloud-host-loaders.test.ts` mock 各 service 方法断言批量调用次数/去重/请求隔离/降级 warn/最新初始化容器/旧集合目录；再实现 `cloud-host-loaders.ts`、`AuthContext.cloudHostLoaders`、`index.ts` 创建注入。
3. **聚合切片**：先写 `cloud-host-service.test.ts` 的 `list` 单次 `Session.aggregate` 与 `$match` ObjectId/作用域断言（含无上下文），再实现 `countActiveSessionsByControllerIds` 与 `list` 改造。
4. **Resolver 切片**：先改 `resolvers/cloud-host.test.ts` 为新 loader 路径断言（含 `workloadInstalling` 非 STARTING 零 loader 调用、storage/currentArchive 隐藏、目录归属/默认回退、版本装配、Controller/cloudHost 一致），再实现 `resolvers/cloud-host.ts` 与 `defaultWorkingDirectory`/版本装配 helper。
5. **报价缓存切片**：先写 `cloud-host-spec-quote-cache.test.ts`（L1/TTL/淘汰/L2/single-flight/失败不缓存/Redis 异常降级/键值纯净）与服务层余额实时断言，再实现缓存模块并接入 `cloud-host-spec-service.ts`。
6. **模型下发切片**：先写 `cloud-host-model-push.test.ts` 新用例（工作区 memo/共享 Promise 拒绝捕获/批量会话单次查询/缺少字段跳过/轮次隔离/失败隔离/批量查询失败降级），再实现 `cloud-host-model-push.ts` 单轮上下文。
7. **云存储写后返回切片**：先更新 `cloud-storage-service.test.ts` 断言 `findById` 不调用与返回写后文档、失败分支不变，再改 `cloud-storage-service.ts` 的 `archive`/`restoreToArchive`/`fork` 与 `getSummariesByIds`。
8. **L3 API 切片**：按独立 spec 落 `tests/api` 套件（先按 spec 编写用例；启动 Aspire 后将 RED 失败按真实缺陷修复实现，不放宽断言）；串行跑新增与既有 API 回归。
9. **L4/前端收口**：跑 L1 `graphql:check`/`build`、L2 `test:unit`、相关 E2E 精选回归（云容器/云存储黄金路径；不新增 UI 穷举；API 与 E2E 串行）。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `40-云资源与Harness`（CloudHost / CloudStorage 读模型） | 云容器列表/详情/控制器关联字段通过请求级 loader + 单次会话聚合组装读模型；`workloadInstalling` 仅 `STARTING` 可读；CloudStorage 写操作以写后事实文档直接映射响应；新增索引支撑工作区倒序/状态扫描/存储对账扫描。 | 聚合/字段/状态机/权限零变更；聚合规则留在 `CloudHostService`/`CloudStorageService`，resolver 只做加载委托与字段降级；loader 闭包绑定请求身份，不跨请求缓存用户数据；`cloudhosts`/`cloudstorages` 写方仍分别为 agent-api 独占（admin-api 只读镜像不改）。 |
| `70-模型网关`（运行期模型下发链路） | `cloud-host-model-push` 单轮内按 `resourceWorkspaceId` 复用 `ModelProvision` 计算与批量会话精简模式判定；逐台推送/失败隔离/并发上限保持。 | `ModelProvision` 是工作区可见模型/供应商的纯函数；memo 严格限定单轮调用，不持久化不跨轮；推送协议/`delivered:false` 语义/并发限流不变；工作区上下文显式清空后查询目标与活跃会话，不绕过租户/工作区边界。 |
| `80-计费与计量`（规格报价展示） | `CloudHostSpecService` 对规格报价做 ≤60s L1+Redis 缓存与 single-flight，余额实时查询；实际计费/账单/规格分段小时计费 zero 改动。 | 缓存值仅平台规格价格（无用户/租户/工作区/余额）；失败不缓存；缓存不参与扣费决策，价格刷新延迟上限 60s；不新增价格变更事件/协议。 |
| `50-会话与交互` / `30-控制器` / `20-工作区` | 仅复用只读关系：`Session.aggregate` 显式补齐 `controllerId/status/userId/tenantId/workspaceId` 过滤；`WorkingDirectory` 归属校验沿用控制器/用户规则；多租户可见性沿用 `actorFilter`/workspace-scope。 | 不修改 Session/Controller/Workspace 模型、索引、状态机或权限；aggregate 绕过插件时必须显式携带等价作用域（含 ObjectId 转换），禁止扩大可见范围；`Controller.cloudHost` 继续仅 `type=cloud` 且已登录可访问控制器返回。 |
| 其它上下文与子项目 | 零领域变更 | `admin-api`/`controller-api`/`cloud-controller`/`agent-controller`/前端零改动；无新增事件/频道/错误码/权限点。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:check` + `tsc`/`build`）、L2 前端 unit/browser（本次零 UI 改动仅回归）、L3 后端 API 集成（独立 spec `20261220-feat-cloud-host-list-query-performance-api-spec.md`，落地 `tests/api/src/agent-api/cloud-host-list-query-performance.test.ts`）、L4 精简 E2E（既有云容器/云存储黄金路径回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 契约双写守卫 | 现有 `CloudHost` 类型/Query/Mutation 与 `contracts/cloud-host.graphql` 逐字段一致（零变更回归） | `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas/cloud-host.test.ts` |
| 后端 unit | 模型索引与迁移 049 | T-CHLP-MODEL1：模型声明与迁移 3 条固定名/键一致；`cloudhosts` 无重复 `{controllerId:1}` 声明；幂等重复执行；默认名旧索引替换；非默认名冲突暴露；无数据改动 | `servers/agent-api/src/migrations/049-cloud-host-cloud-storage-query-indexes.test.ts` | `pnpm --dir servers/agent-api test -- run src/migrations/049-cloud-host-cloud-storage-query-indexes.test.ts` |
| 后端 unit | 请求级 Loaders | T-CHLP-LOAD1~8：批量合并/去重/请求隔离/单类失败降级 warn/最新初始化容器/目录旧集合兼容与归属/storage 摘要/active count 分组 | `servers/agent-api/src/graphql/loaders/cloud-host-loaders.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/loaders/cloud-host-loaders.test.ts` |
| 后端 unit | 云容器服务聚合 | T-CHLP-AGG1~5：单次 `aggregate` 替代 N 次 `countDocuments`；`$match` 显式 ObjectId + 作用域（context/no-context/ended）；分组计数映射 0；50 台仍 1 次聚合；`mapCloudHost`/目录/版本回归 | `servers/agent-api/src/services/cloud-host-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-service.test.ts` |
| 后端 unit | 报价缓存 | T-CHLP-CACHE1~8：L1 命中/60s 过期/500 有界淘汰；Redis L2 命中回填；single-flight 并发一次上游；失败不缓存；Redis 异常降级 warn；键仅三元组、值无身份/余额 | `servers/agent-api/src/services/cloud-host-spec-quote-cache.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-spec-quote-cache.test.ts` |
| 后端 unit | 规格服务接入 | `listVisible`/`quoteHourlyCredits`/`quoteResources`/`quoteById` 走缓存、逐项降级、余额实时、`spec not found`/失败语义不变 | `servers/agent-api/src/services/cloud-host-spec-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-spec-service.test.ts` |
| 后端 unit | 模型下发扇出 | T-CHLP-PUSH1~8：同工作区一次计算多台送达；不同工作区分别计算；单台失败隔离；共享 Promise 拒绝逐台捕获；会话单次 `$in` 与分组精简判定语义；缺 workspace/container 跳过；连续两轮不复用；并发上限 5 与批量查询失败降级 | `servers/agent-api/src/services/cloud-host-model-push.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-model-push.test.ts` |
| 后端 unit | 云存储写后返回 | T-CHLP-STORE1~4：archive/restoreToArchive 使用 `findOneAndUpdate` 返回文档且无 `findById`；fork 使用 `create` 返回文档且无 `findById`；失败/回滚/CAS/回调幂等回归 | `servers/agent-api/src/services/cloud-storage-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-storage-service.test.ts` |
| 后端 unit | Resolver 批量与短路 | T-CHLP-RES1~6：`myCloudHosts`/`cloudHost`/`Controller.cloudHost` 走 loader；`workloadInstalling` 非 STARTING 零查询；storage/storageRestoring 共享且隐藏内部字段；目录归属/默认回退；版本装配降级；Controller/cloudHost 一致 | `servers/agent-api/src/graphql/resolvers/cloud-host.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/resolvers/cloud-host.test.ts` |
| 后端 unit | 既有全量回归 | 既有 agent-api 单测全部通过；`no-console` 守卫通过；`cloud-host` 契约守卫通过；`workspace-isolation`/`tenant-isolation` 模型回归 | `servers/agent-api/src/**/*.test.ts` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build` |
| 前端 L1 | 静态契约/构建 | 契约零改动，`graphql:check` 与 `build`（`tsc -b`）通过；生成物无漂移 | `apps/agent-web/src/graphql/generated/*` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 | 既有回归 | 云容器列表/设置/创建对话框相关既有 unit/browser 测试保持通过（无新增 UI 断言） | `apps/agent-web/src/**/*.test.tsx` | `pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | 端到端可观察行为 | 独立 spec `API-CHLP1~15`：30 台完整字段/排序/软删；聚合口径与跨工作区/租户排除+ObjectId；`workloadInstalling` 短路；字段降级/目录兼容；鉴权/团队工作区/跨租户；`cloudHost`/`Controller.cloudHost` 一致；Redis L2 命中/键/TTL/值；跨用户复用/多规格/余额实时/invisible 拒绝；同工作区模型下发与单台失败隔离；跨工作区/租户隔离；连续两轮最新清单与缺失字段跳过；云存储写成功与回调收敛；失败/回滚/冲突；运行期索引与重复声明清理 | `tests/api/src/agent-api/cloud-host-list-query-performance.test.ts` + `-support.ts` | `pnpm --dir tests/api test -- run src/agent-api/cloud-host-list-query-performance.test.ts` |
| L3 API 回归 | 既有套件 | `cloud-host.test.ts`、`cloud-storage.test.ts`、`cloud-storage-archive-optimization.test.ts`、`cloud-host-spec.test.ts`、`cloud-host-billing-quote.test.ts`、`workspace.test.ts`、`model-config-push.test.ts`、`schema-index-invariants.test.ts` 保持通过 | `tests/api/src/agent-api/**` | `pnpm --dir tests/api test`（串行） |
| L4 E2E | 跨服务黄金路径回归 | 既有云容器/云存储核心路径（`cloud-host.spec.ts`、`cloud-host-readonly.spec.ts`、`cloud-storage.spec.ts`、`cloud-storage-archive-optimization.spec.ts` 等）与 `@smoke` 通过；不新增 UI 穷举用例（本次零 UI 变更） | `tests/e2e/src/cloud-host*.spec.ts`、`cloud-storage*.spec.ts` | `pnpm --dir tests/e2e run test:smoke` 与相关 spec（与 API 串行，禁止并行） |

**回归底线**：既有 `cloud-host.test.ts`（创建/列表/停止/删除/软删/默认目录/版本）、`cloud-host-spec.test.ts`（可见性/报价/快照）、`cloud-storage*.test.ts`（归档/复原/fork/回调/挂载/计费）、`workspace.test.ts`（`myCloudHosts` 工作区隔离）、`model-config-push.test.ts` 必须保持通过；不得为通过而弱化权限/隔离/回滚断言。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射

| 集合 | 字段 | 变动 | 约束/默认 | 读取/写入口径 | 索引 |
|---|---|---|---|---|---|
| `cloudhosts` | 无字段变更 | 无 | 无数据回填 | 写入口径不变（agent-api）；读路径 `myCloudHosts`/`cloudHost`/`Controller.cloudHost` 改批量 loader/聚合 | 清理重复 `{controllerId:1}` 声明（保留字段级单一 `controllerId` 索引）；新增 `cloud_host_workspace_deleted_created` = `{resourceWorkspaceId:1, deletedAt:1, createdAt:-1}`；新增 `cloud_host_status_deleted` = `{status:1, deletedAt:1}` |
| `cloudstorages` | 无字段变更 | 无 | 无数据回填 | 写路径 archive/restore/fork 写后直接映射；读 `getSummariesByIds` 批量摘要 | 新增 `cloud_storage_status_updated` = `{status:1, updatedAt:1}`；其余既有索引不变 |
| `sessions` | 无字段/索引变更 | 无 | 无 | 仅新增显式作用域 `ObjectId` 聚合查询（只读） | 既有 `{controllerId:1,status:1}` 等不变 |
| `cloudcontainers` / `workingdirectories` / `cloudhostspecs` | 无字段/索引变更 | 无 | 无 | 只读批量查询/缓存调用 | 不变 |
| `migrations`（账本） | 无字段变更 | 新增执行记录 `049-cloud-host-cloud-storage-query-indexes` | runner 自动写入 `executedAt` | 启动迁移 runner 执行一次；重复启动跳过 | 既有 unique/sparse 不变 |

### 6.2 迁移 `049` 执行顺序与幂等说明

```mermaid
flowchart LR
    A["1. 模型声明<br/>models/cloud-host.ts + models/cloud-storage.ts<br/>固定索引名与迁移逐条一致"] --> B["2. 迁移 049<br/>CLOUD_HOST_STORAGE_QUERY_INDEXES<br/>ensureIndex 三条"]
    B --> C["3. index.ts 启动注册<br/>base 列表位于 045 后、046 前<br/>runner 写 migrations 账本"]
    C --> D["4. 运行校验<br/>autoIndex=true(开发/测试) 与 false(生产) 索引形态一致<br/>无数据回填/可重复执行"]
```

1. **编号裁决（C5）**：`048` 已被 #482 工作目录兼容清理迁移预留在代码注释与计划中（`048-working-directory-contract`），本需求使用 **`049-cloud-host-cloud-storage-query-indexes`**，避免编号冲突；`index.ts` base 列表按 `...migration045, migration049, ...` 递增顺序注册（与门控 `046/047` 的 `selectStartupMigrations` 无关，不需要门控开关）。
2. **模型与迁移双写一致**：`models/cloud-host.ts` 与 `models/cloud-storage.ts` 声明固定索引名/键；迁移 `049` 的 `CLOUD_HOST_STORAGE_QUERY_INDEXES` 逐条镜像同一键与 `name`；`049` 单测校验模型 `schema.indexes()` 与迁移列表一致，并断言 `cloudhosts` 仅保留单一 `{controllerId:1}` 声明（无 schema 级重复声明）。
3. **幂等与默认名冲突**：全部通过 `ensureIndex`（`migrations/index-utils.ts`）执行：已存在同名同键同选项跳过；同键默认名索引（如 `resourceWorkspaceId_1_deletedAt_1_createdAt_-1`）被删除后按固定名重建；非默认名冲突按既有逻辑暴露；不执行 `dropIndex` 其他业务索引、不执行 `syncIndexes`；无数据回填/字段更新。
4. **升级顺序**：仅 `agent-api` 发布；滚动重启时每个实例启动执行 runner，`Migrations` 账本锁保证只执行一次，其余实例跳过；未执行前查询仍可运行（仅性能退化，无正确性问题）；重复部署/回退旧镜像不影响新增索引（旧代码忽略额外索引）。
5. **admin-api 只读模型**：`admin-api` 启动 `CloudHost.createIndexes()` 仅在模型未声明索引时建 `_id`，不会删除 agent-api 索引；`CloudStorageMirror` 不建索引；因此无需 `admin-api` 同 PR 改动。

## 7. 上线单

### 7.1 发布步骤（仅 agent-api；无契约/前端/其它服务顺序依赖）

1. **发布前准备**：
   - 备份 MongoDB（至少 `cloudhosts`、`cloudstorages` 集合；本次无数据回填，仅作审慎保护）。
   - 确认待发布镜像包含 `servers/agent-api` 改动、迁移 `049` 与领域文档修正；确认 `contracts/`、`apps/agent-web`、`apps/admin-web`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 无变更新增（按常规版本即可）。
   - 确认无新环境变量/Secret/端口/频道/依赖（见 §7.4）；确认 Redis 可用（不可用时缓存自动降级，不阻断）。
   - 本地/CI 通过：`pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test`，`pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build`，L3 新增 API spec 与既有回归、E2E 精选回归（API 与 E2E 串行）。
2. **部署 `agent-api` 新版本**：
   - 滚动重启 `agent-api` 实例；观察启动日志出现 `migration/049-cloud-host-cloud-storage-query-indexes` 执行完成且无 `migration failed`/`no-console`/配置错误；其余实例记录 `already executed, skipping`。
   - 验证 GraphQL schema 无变化（`cloudHostSpecs`/`myCloudHosts`/`cloudHost`/`cloudHostSpecBillingQuote` 字段与响应形状保持）；用只读查询/冒烟脚本验证：`myCloudHosts` 返回字段完整、`cloudHostSpecs` 返回价格、`cloudHostSpecBillingQuote` 返回实时余额。
   - 验证 MongoDB 索引：`cloudhosts` 存在 `cloud_host_workspace_deleted_created`/`cloud_host_status_deleted`，`{controllerId:1}` 仅一份；`cloudstorages` 存在 `cloud_storage_status_updated`。
   - 验证 Redis 缓存键前缀 `cloud-host-spec-quote:` 出现且 TTL ≤60s；Redis 异常时页面不报错（降级本地价目）。
3. **云存储写操作验证**：用现有测试存储/灰度环境验证 `archiveCloudStorage`/`restoreCloudStorageToArchive`/`forkCloudStorage` 返回状态与数据库一致、回调收敛与失败提示不变。
4. **模型下发验证**：保存模型/供应商配置后，抽查运行中云容器 `cloudcontainersecrets.modelProviders` 更新且单台失败不影响其他云容器（观察既有 warn 日志）。
5. **验收与归档**：串行执行 L3 新增 `API-CHLP1~15` + `tests/api` 全量回归；执行前端 L1/L2 回归与相关 E2E 回归；观察 §7.3 指标无异常后更新验收记录/领域模型回写（如有）。

### 7.2 回滚方案

| 阶段/场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| 仅发布 `agent-api` 后出现异常 | 回滚 `agent-api` 到上一版本镜像并滚动重启；无需回滚数据库或前端（契约/模型字段/前端零变更）。 | 新增索引对旧版本无害，可保留；如确需清理可人工 `dropIndex`（需评审、低风险）；无数据回填/状态变更需回退。Redis 缓存键 `cloud-host-spec-quote:*` 由 TTL ≤60s 自然过期，旧版本不读取，无需清理。 |
| 模型下发异常 | 回滚 `agent-api` 镜像；无法回滚已推送的 `cloudcontainersecrets.modelProviders`（下次配置变更自然收敛，与现状一致）；必要时使用既有平台开关 `ACP_PROVIDERS_SYNC_ENABLED`（既有变量）一键回退全量模式。 | 响应/推送协议无变更；回滚后恢复逐台计算/逐台会话查询，功能正常仅性能回退。 |
| 报价缓存展示陈旧/异常 | 回滚 `agent-api` 或等待 ≤60s 自然过期；实际计费/账单不受缓存影响（admin-api 仍按生效价目结算）；无主动失效接口。 | 缓存仅平台公开价格，不含用户/租户数据；回滚后直接请求 admin-api。 |
| 查询性能退化/索引异常 | 索引为性能增强，不影响正确性；若索引构建失败/冲突，按迁移日志定位非默认名冲突索引；必要时回滚镜像并人工按固定名重建。 | 无集合/字段/数据迁移；旧版本查询继续可用。 |

### 7.3 监控告警

- **接口性能与错误率**：监控 GraphQL `myCloudHosts`、`cloudHost`、`controllers`、`cloudHostSpecs`、`cloudHostSpecBillingQuote` P50/P95/P99 延迟与错误率；确认 N 台云容器列表延迟/DB 查询数与 N 解耦趋势（对比发布前）；关注 `cloudHost`/`Controller.cloudHost` 是否出现 500/非空字段错误。
- **加载器降级日志**：`cloud-host-loaders` 的 `warn`（`cloud host loader degraded` 或实现定名，字段 `loader`/`batchSize`/`err`）；按 loader 维度聚合告警，单类突发升高排查 Mongo 连接/索引/代码异常；确认不出现逐实体高频告警。
- **规格报价缓存**：Redis 键命中率/内存（`cloud-host-spec-quote:*`）；Redis 读写/解析异常 `warn`（`err`/`key`）；admin-api `/internal/billing/spec-quote` QPS 相对发布前下降趋势；`spec-hours-fallback` 降级告警率不异常升高；报价入口错误率/余额 `null` 分布不回归。
- **模型下发**：`cloud-host-model-push` 既有单台失败 `warn`（`model provision not delivered`/`push model provision failed`）与缺失 workspace/container `warn` 比例；新增工作区计算失败/复用 `debug` 汇总不报错；观察单轮扇出耗时/日志中 `cloudHostId` 覆盖与模型配置保存接口延迟；单轮计算数不超过工作区数（必要时通过 debug/指标验证）。
- **云存储写操作**：`archiveCloudStorage`/`restoreCloudStorageToArchive`/`forkCloudStorage` 错误率、延迟与状态分布；`storage_archive_requested`/`storage_restore_requested`/`storage_forked` 日志；`archive_reconcile_failed`/`restore_reconcile_failed` 告警不升高；云存储列表/云容器挂载摘要 GraphQL 错误率。
- **迁移与数据库**：启动日志 `migration/049-cloud-host-cloud-storage-query-indexes` 成功/失败（`err` 字段）；`cloudhosts`/`cloudstorages` 索引命中（可选 `$indexStats`）与慢查询（`reconcileARCHIVING`/`reconcileRESTORING`、`myCloudHosts` 排序）延迟；无迁移回填数据变动。
- **前端错误**：`agent-web` 全局错误/GraphQL 网络错误中云容器列表、规格报价、云存储操作失败率（应与发布前基线一致；无字段未知/契约错误）。

### 7.4 环境变量清单

| 变量 | 必需性 | 变更 | 说明 |
|---|---|---|---|
| `MONGODB_URI` / `MONGODB_URI` 连接参数 | 不变 | 无变更 | 复用既有；迁移 049 建索引与聚合/批量查询。 |
| `REDIS_URI` / `REDIS_CONNECTION_STRING` | 不变 | 无变更 | 复用既有 `getRedisClient()`；不可用时报价缓存降级 L1/直连，不阻断。 |
| `ADMIN_API_URL` / `INTERNAL_API_TOKEN` | 不变 | 无变更 | 复用既有内部计费/回调鉴权；规格报价契约不变。 |
| `CLOUD_HOST_DEFAULT_WORKSPACE` | 不变 | 无变更 | 复用既有默认工作目录回退值（默认 `/home/worker/workspace`）。 |
| `CLOUD_HOST_MODEL_BASE_URL` / `ACP_PROVIDERS_SYNC_ENABLED` / `CLOUD_STORAGE_ENABLED` 等既有变量 | 不变 | 无变更 | `ACP_PROVIDERS_SYNC_ENABLED` 仍控制精简模式批量查询是否启用；语义不变。 |
| 新增环境变量/Secret/功能开关 | **无** | 无 | 缓存 TTL 60s、L1 上限 500 为代码常量；无 `VITE_*` 变更、`aspire/AgentGear.AppHost` 与 manifest 零改动、`contracts/observability.md` 零改动。 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `servers/agent-api/src/graphql/resolvers/cloud-host.ts` 当前：`hostStorageCache = new WeakMap` 仅同请求内同一 parent 复用 `cloudStorageService.getSummary`；`CloudHost.workloadInstalling` 未判断 `status` 直接 `CloudContainer.findOne({hostId,status:'initializing'}).sort({createdAt:-1})`；`defaultWorkingDirectory` 直接查 `WorkingDirectory.findOne` + `legacyFindOneWorkingDirectory`；`agentGearVersion` 调 `cloudHostService.getAgentGearVersionInfo` 内直接查 `CloudContainer.findOne`；`Query.cloudHost` 与 `Controller.cloudHost` 直接 `CloudHost.findOne` + `Session.countDocuments`。 | 按提案 §5.1.1 改为请求级 loader + `workloadInstalling` 非 `STARTING` 短路；`Controller.cloudHost` 经 loader 批量；resolver 保持字段降级与返回形状；现有 resolver 测试 mock 的 `Session.countDocuments`/`CloudHost.findOne` 需随实现更新。 |
| F2 | `servers/agent-api/src/services/cloud-host-service.ts` `list(userId)`：`CloudHost.find({...actorFilter(userId),deletedAt:null}).sort({createdAt:-1})` 后 `Promise.all(hosts.map(host => Session.countDocuments({controllerId: host.controllerId, ...actorFilter(userId), status: {$ne:'ended'}})))`；`countActive(host)` 同样用于 `stop` 等单机路径。 | 按提案 §5.1.1 改为 `countActiveSessionsByControllerIds` 单次 `Session.aggregate`；`countActive` 单机路径保持。 |
| F3 | `models/session.ts` 的 `controllerId`/`userId`/`tenantId`/`workspaceId` 均为 `ObjectId`；`applyTenantScope` 仅在显式/继承 `userId` 时注入 `tenantId`，`applyWorkspaceScope` 注入 `workspaceId` 等 Query 钩子，**均不作用于 `aggregate`**；`Session` 无聚合自动类型转换；`workspace-scope` 独占型资源 `workspaceId: {$in: [context.id]}`；无上下文时 `actorFilter(userId) = {userId}` 且 tenant 插件注入 `tenantId=userId`。 | 按审核待确认 2 / 裁决 C2：聚合 `$match` 显式 `ObjectId` 转换并对有上下文补 `tenantId`+`workspaceId`，无上下文补 `userId`+`tenantId=userId`；确保统计口径与原 `countDocuments` 等价且不越权。 |
| F4 | `servers/agent-api/src/services/cloud-host-model-push.ts` 当前：`resolveProvisionForHost(host)` 每台调用 `systemWorkspaceContext` + `findAll` + `buildModelProvision`；`resolveMinimalForHost(host)` 每台 `Session.find({controllerId, status:{$ne:'ended'}, externalSessionId:{$nin:[null,'']}})`；`listRunningHosts` 用 `runWithWorkspace(undefined, ...)`；`runWithLimit` 并发 5；`applyGlobalModelRefresh` 已有 single-flight/补跑；`host.resourceWorkspaceId`/`containerId` 缺失时 `warn` 跳过。 | 按提案 §5.1.3 改单轮 `Map<workspaceId, Promise<ModelProvision \| null>>` 与单次批量会话查询；保留所有既有日志/跳过/并发/交付语义；`Session.find` 的 `controllerId` 字符串可被 Mongoose 转换（非 aggregate）。 |
| F5 | `services/cloud-storage-service.ts`：`archive` 第 805 行 `findOneAndUpdate(..., {returnDocument:'after'})` 后第 860 行无条件 `CloudStorage.findById(id)`；`restoreToArchive` 第 920 行写入后第 999 行无条件 `findById`；`fork` 第 1056 行 `CloudStorage.create({...})` 后第 1138 行无条件 `findById`；`retryArchive`/`create`/`destroy` 为 `updated ?? findById` 条件回退。 | 按审核待确认 3 / 裁决 C3：`archive`/`restoreToArchive` 直接用 `moved`；`fork` 直接用 `CloudStorage.create` 返回文档；其余条件回退/失败分支不动；更新 `cloud-storage-service.test.ts` 的 mock（尤其 `fork` 需返回含 `_id` 等字段的文档）。 |
| F6 | `models/cloud-host.ts`：`controllerId` 字段带 `index: true`，且第 122 行又有 `cloudHostSchema.index({ controllerId: 1 })` 重复声明；尚无 `resourceWorkspaceId/deletedAt/createdAt` 与 `status/deletedAt` 复合索引。`models/cloud-storage.ts` 无 `{status,updatedAt}` 索引。`src/migrations` 当前最高 `045`（`046/047` 已存在为 #482 迁移，`048` 被多处注释预留给 #482 清理），`ensureIndex` 支持同键默认名替换与幂等跳过。 | 按提案 §4.1 / 裁决 C5：移除重复 schema 级 `controllerId` 声明；新增固定名复合索引两处；新增迁移 `049` 并在 `index.ts` base 注册；模型与迁移清单一致、可重复执行、无回填。 |
| F7 | `services/working-directory.ts` 的 `findByIdsVisible(ids,userId)` 已批量合并 canonical 与旧集合（`legacyFind` 私有），返回字段含 `id/userId/controllerId/name/path/...`；`working-directory-compat.ts` 已有 `legacyFindWorkingDirectories` 批量函数；`CloudHostService.mapCloudHost` 返回 DTO **不含 `userId`**；现有 `defaultWorkingDirectory` 在有 workspace context 时过滤 `{_id, controllerId: host.controllerId}`，无上下文过滤 `{_id, userId: host.userId}`。 | 按审核待确认 4 / 裁决 C4：WorkingDirectory loader 绑定请求 `userId`，兼容 `parent.userId ?? userId`；resolver 逐主机校验目录 `controllerId`（有上下文）或 `userId`（无上下文）；保留旧集合批量兼容（走 `legacyFindWorkingDirectories`）；不因 Batching 放宽归属校验。 |
| F8 | `src/index.ts` Yoga context 在两分支按 `currentUser.id` 创建既有 `loaders: createWorkflowInstanceLoaders({ userId })`；`AuthContext` 已有可选 `loaders?: WorkflowInstanceLoaders`；`resolvers/index.ts` 手工展开 `cloudHostResolvers.CloudHost`/`Controller`；现有 `resolvers/cloud-host.test.ts` 的 mock 不包含 loaders。 | 按提案 §3.4：新增 `cloudHostLoaders` 请求级字段并同步创建；resolver 缺失 context loaders 时在 context 对象上惰性创建（绝不模块级单例）；测试按新路径更新。 |
| F9 | `CloudHostSpecService` 当前全部直接调用 `billingClient.getSpecQuote`；`listVisible` 对每个 doc `quoteHourlyCredits().catch(fallback)`；`quoteResources` 并行 `getSpecQuote` + `getAccount`，失败按原错误抛出，余额失败 `null`；`resolvers/cloud-host.ts` `spec` 捕获全部异常返回 `fallbackSpecHourlyCredits`。`resolvers/cloud-storage.ts` 的 `CloudStorageSummary.hourlyCredits` 仍用按 parent 的 `WeakMap` 调 `getStorageQuote(sizeGi)`。 | 按提案 §5.1.2 接入缓存入口并保持降级/错误语义；按裁决 C1 **不改** `resolvers/cloud-storage.ts`/`getStorageQuote` 缓存（不在范围）。 |
| F10 | `server/cloud-storage-service.ts` `reconcileARCHIVING` 扫描 `{status:'ARCHIVING', updatedAt:{$lte:threshold}}`、`reconcileRESTORING` 扫描 `{status:{$in:['RESTORING','CREATING']}, 'currentRestore.status':{$in:['PENDING','RUNNING']}, updatedAt:{$lte:threshold}}`；`cloud_storage_status_updated` 支撑状态+更新时间前缀扫描；`cloudhosts` 新索引支撑 `CloudHost.find({resourceWorkspaceId, deletedAt:null}).sort({createdAt:-1})` 与 `{status, deletedAt:null}` 扫描（模型推送 `listRunningHosts`）。 | 索引键/排序方向与查询匹配：`resourceWorkspaceId:1, deletedAt:1, createdAt:-1`；`status:1, deletedAt:1`；无需修改查询条件。 |
| F11 | `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md` 当前 CloudHost 索引列表同时出现「单列 controllerId」与「`{controllerId}`」重复行，且两个新增复合索引未写固定名（CloudStorage 已写 `cloud_storage_status_updated`）；其余领域模型文档已由提案同步。 | 按审核待确认 4 / 裁决 C10 在本节点修正领域文档索引列表（移除重复行、补 `cloud_host_workspace_deleted_created`/`cloud_host_status_deleted` 固定名）；不新增领域事实。 |
| F12 | `cloudStorageService.getSummary` 返回 `{id,name,sizeGi,status,usageBytes,currentArchive}`，其中 `currentArchive` 仅内部用于 `storageRestoring`；GraphQL `CloudStorageSummary` 不含此字段。`mapCloudHost` 返回 `storageId` 供 resolver 使用。 | Loader 批量结果保持 `summary` 与 `hasCurrentArchive` 分离，resolver `storage` 只返回 summary 字段，不向 GraphQL 暴露额外字段。 |
| F13 | `apps/agent-web/src/graphql/queries.ts` 的 `CLOUD_HOST_FIELDS` 已选择 `CloudHost` 全部受影响字段，`CLOUD_HOST_SPECS`/`CLOUD_HOST_SPEC_BILLING_QUOTE`/`MY_CLOUD_HOSTS`/`CLOUD_HOST` 与 `GET_CONTROLLERS` 查询不变；契约无变更；`apps/agent-web` 与 `apps/admin-web` 无涉及 `CloudStorageSummary.hourlyCredits` 新行为。 | 前端/生成物零改动；仅执行 L1/L2 回归验证。 |
| F14 | `tests/api` 具备 `createFrontUser`、`fundFrontUser`、`personalGlobalWorkspaceId`、`gql`/`waitFor` 样板；`cloud-storage-archive-optimization.test.ts` 展示 InMemory cloud-controller 下需测试投递 archive/restore 回调并更新 `cloudstorageoperations`；`cloud-controller` 运行 `K8S_ENABLED=false` 但使用 Mongo repositories，`/internal/containers/:id/harness-models` 在容器 `connecting` 时先持久化 `cloudcontainersecrets.modelProviders` 再返回 `{delivered:false, reason:'offline'}`；`model-config-push.test.ts` 使用 mock server + `createProvider`/`toggleModel`；`admin-api` 无 cloudhosts/cloudstorages 索引写方职责。 | API spec 采用 DB 直插夹具 + Redis/`cloudcontainersecrets` 可观察事实 + 真实 GraphQL/内部 REST；模型下发用租户级 mutation 触发（避免全局扇出污染共享测试环境），轮询 `waitFor`；不对 admin-api HTTP 计数做 API 断言（unit 覆盖）。 |
| F15 | `servers/agent-api/src/migrations/startup-migrations.ts` 仅对 `046/047` 做门控；`index.ts` 的 base 数组已按顺序列出 `001..045`；`runner.ts` 以 `Migrations` 账本 + 进程锁幂等执行，失败仅 error 日志不阻断启动。 | 迁移 `049` 作为无门控迁移加入 base（紧随 045）；沿用 runner 账本与日志口径；单测直接调用 `run()` 验证幂等。 |

### 8.2 计划期裁决（含上游审核 4 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **`CloudStorageSummary.hourlyCredits` 是否纳入本 Issue**（审核待确认 1） | **不纳入**：保持 `resolvers/cloud-storage.ts` 现有按 parent 的 `WeakMap` 与 `billingClient.getStorageQuote(sizeGi)` 行为，不改存储报价缓存；本 Issue 仅验收规格报价 `getSpecQuote` 与 N 解耦。如需 1~30Gi 存储报价跨请求/跨存储复用，另立 Issue/后续迭代。 | 与原 Issue #846 范围及 PRD 功能点 2 一致，避免扩大缓存键/失效/计费只读语义评审面；落点 §1.3、§3.2.1、API spec 不在范围。 |
| C2 | **`Session.aggregate` 的 ObjectId 转换与作用域条件**（审核待确认 2） | 新增 helper `countActiveSessionsByControllerIds(controllerIds, userId)`：仅接受有效 ObjectId 字符串并显式构造 `mongoose.Types.ObjectId` 数组；`$match` 有上下文 = `{controllerId: {$in: oidIds}, status: {$ne:'ended'}, tenantId: new ObjectId(ctx.tenantId), workspaceId: new ObjectId(ctx.id)}`；无上下文 = `{controllerId: {$in: oidIds}, status: {$ne:'ended'}, userId: new ObjectId(userId), tenantId: new ObjectId(userId)}`；`$group` 按 `controllerId` 计数，未命中 0。 | `Session.aggregate` 绕过 Mongoose 租户/工作区插件且不做字符串→ObjectId 隐式转换；不显式转换会导致 `activeSessionCount` 恒 0，不补作用域会越权计数。落点：`cloud-host-service.ts`、`cloud-host-loaders.ts`、单测 T-CHLP-AGG*、API-CHLP2。 |
| C3 | **云存储写操作的写后返回复用语措与范围**（审核待确认 3） | `archive`（`findOneAndUpdate` 返回 `moved`）与 `restoreToArchive`（同）直接使用写后文档；`fork` 直接复用 `CloudStorage.create` 返回文档（不是 `findOneAndUpdate`）；仅移除这三处成功路径的无条件 `findById`，`retryArchive`/`create`/`destroy` 等既有 `updated ?? findById` 条件回退与失败/回滚分支保持。前置 `CloudStorage.findOne` 校验/权限/CAS 过滤不变；同步失败回滚 `updateOne` 不变。 | 提案 §1.3/§4.1/§5.1.4 的「`findOneAndUpdate` 路径」表述已由代码事实精确化为三类；避免误删条件回退造成行为差异。落点：`cloud-storage-service.ts`、`cloud-storage-service.test.ts`、API-CHLP13/14。 |
| C4 | **`WorkingDirectory` 批量加载与上下文 `userId` 归属**（审核待确认 4） | loader 在 `createCloudHostLoaders({ userId })` 闭包绑定请求 `userId`；resolver 取 `parent.userId ?? 请求 userId` 作为无上下文归属回退；逐主机校验：有工作区上下文要求 `directory.controllerId === parent.controllerId`，无上下文要求 `directory.userId === 归属 userId`；保留旧集合 `controllerworkspaces` 批量兼容（`working-directory-compat.ts` 的 `legacyFindWorkingDirectories`），canonical 优先合并；默认路径回退 `config.cloudHostDefaultWorkspace`。 | `CloudHostService.mapCloudHost` DTO 不含 `userId`，不能依赖 `parent.userId`；不改变既有归属校验（有上下文按控制器、无上下文按用户），避免批量化放大可见性。落点：`cloud-host-loaders.ts`、`cloud-host-service.ts`、`resolvers/cloud-host.ts`、T-CHLP-LOAD/RES、API-CHLP4。 |
| C5 | **迁移编号与索引固定名 / 领域文档索引格式**（审核待确认 4） | 迁移编号使用 `049-cloud-host-cloud-storage-query-indexes`（`048` 保留 #482 工作目录清理）；固定索引名：`cloud_host_workspace_deleted_created`、`cloud_host_status_deleted`、`cloud_storage_status_updated`；`cloudhosts` 的 `controllerId` 保留字段级默认索引（不新增固定名迁移），仅删除 schema 级重复声明；同步修正 `40-云资源与Harness/01-聚合与实体.md` 移除重复 `{controllerId}` 行并补固定名。 | 避免与 #482 预留迁移号冲突；固定名与模型/迁移/领域文档三处一致，满足 `ensureIndex` 默认名替换与生产 `autoIndex=false`；落点：`models/cloud-host.ts`、`models/cloud-storage.ts`、迁移 `049`、`01-聚合与实体.md`、T-CHLP-MODEL1、API-CHLP15。 |
| C6 | **请求级 Loader 创建位置与降级日志口径** | `index.ts` 在已登录请求的 GraphQL context 创建 `cloudHostLoaders`（含 `requestAuth` 与兜底两分支），与既有 `loaders` 并列；`AuthContext.cloudHostLoaders` 可选，resolver 在缺失时通过 `getCloudHostLoaders` 在 context 对象上惰性创建（请求对象生命周期，禁止模块级缓存）；每个 DataLoader 独立 catch，记录 `warn` `{ err, loader, batchSize }`（pino 原生签名，错误进 `err`，不逐实体打日志）并返回降级值。 | 提案 §2.1/§3.4/§5.1.1/§9.3；避免跨用户串用缓存、单位测试直接调 resolver 时不崩；落点：`index.ts`、`resolvers/auth.ts`、`cloud-host-loaders.ts`、`resolvers/cloud-host.ts`。 |
| C7 | **规格报价缓存数据结构、TTL/容量与失败语义** | 缓存键 `cloud-host-spec-quote:{cpu}:{memoryGi}:{ephemeralStorageGi}`（数值归一）；缓存值仅 `{ hourlyCredits, tiers }`；L1 有界 ≤500、TTL 60s；Redis `SET ... EX 60`；进程内 single-flight 完成后清理；失败（含 Redis 异常之外的上游失败）不写入缓存并按调用方既有降级/报错处理；Redis 读/写/解析异常仅 `warn` 降级；`availableBalance` 永不缓存；不新增环境变量。 | 提案 §4.2.1/§5.1.2；键/值不含身份信息可跨用户安全复用；落点：`cloud-host-spec-quote-cache.ts`、`cloud-host-spec-service.ts`、T-CHLP-CACHE*、API-CHLP7/8。 |
| C8 | **模型下发批量会话查询失败与共享 Promise 拒绝处理** | 当 `providersSyncEnabled === true` 时批量 `Session.find` 在轮次开始执行一次；若该查询抛错，记录 `warn`（`err`）并按全量模式（`minimal=false`）继续逐台推送，避免模型变更整体丢失；共享 `workspaceMemo` Promise 若 rejected，每个等待主机在自身 `pushToHost` try/catch 中捕获并 `warn` 跳过（不向事件循环泄漏未处理拒绝、不影响其他工作区）；memo 严格限定单次调用周期。 | 提案 §5.1.3/§5.2 风险表；保障「单台/单工作区失败不影响其他云容器」与配置不丢失；落点：`cloud-host-model-push.ts`、T-CHLP-PUSH*、API-CHLP9~11。 |
| C9 | **API 集成测试可观察面与回归边界** | L3 新套件覆盖真实 GraphQL/Redis/`cloudcontainersecrets`/Mongo 索引可观察结果；HTTP/DB 查询次数计数与纯缓存 fail/Redis 宕机分支由后端 unit 锁定（API 不直接伪造计数）；模型下发以租户级 GraphQL 模型变更触发（避免全局刷新污染共享环境），使用 `waitFor` 轮询 `cloudcontainersecrets.modelProviders`；不新增 UI/E2E 用例（无 UI 变更），仅回归既有云容器/云存储 E2E。 | `frontend-testing-architecture.md` 分层原则与 `tests/api/AGENTS.md` 串行/共享环境约束；落点：API spec §1.2/§2/§4、§5。 |
| C10 | **领域模型与文档同步范围** | 上游已同步 4 篇领域模型；本节点仅按审核待确认 4 修正 `40-云资源与Harness/01-聚合与实体.md` 的索引列表格式（去重 `{controllerId}`、补固定名），不新增/修改聚合/字段/状态机/权限；实现后发现任何领域文档与代码事实不一致时以代码为准回写并在 PR 说明。 | `common-rules.md` Domain Model Sync；不扩大领域变更面；落点：`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`、§3.5/§8.1 F11。 |

## 9. 验收 checklist

- [ ] **契约零改动**：`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`servers/agent-api/src/graphql/schemas/cloud-host.ts` 无 diff；`schemas/cloud-host.test.ts` 守卫通过；无 Breaking Change。
- [ ] **请求级 Loader**：`cloud-host-loaders.ts` 每请求新建并绑定 `userId`；`CloudContainer`（`agentGearVersion`/`workloadInstalling`）、`CloudStorage`（摘要+隐藏 `currentArchive`）、`WorkingDirectory`（canonical+旧集合兼容+归属校验）、`CloudHost`（`Controller.cloudHost`）、活动会话数均按 tick 批量/去重；单类失败 `warn` 并降级不阻断列表；请求间无缓存串用。
- [ ] **活动会话数聚合**：`CloudHostService.list()` 仅一次 `Session.aggregate` `$group`；`$match` 显式 ObjectId 且带 `status != ended` 与租户/工作区（有上下文）或 `userId`+`tenantId`（无上下文）条件；N=50 时 DB 查询次数常数级（单测断言）；`myCloudHosts`、`cloudHost`、`Controller.cloudHost` 活动会话数一致；跨工作区/跨租户同 `controllerId` 会话不计入。
- [ ] **字段语义与短路**：`workloadInstalling` 非 `STARTING` 返回 `null` 且零容器查询（单测断言），`STARTING` 返回最新 `initializing` 容器 `currentWorkloadName`；`DefaultWorkingDirectory` 缺失回退默认路径；`storage`/`storageRestoring` 行为与现状一致；旧版无规格快照 `spec=null`；缺失容器 `agentGearVersion.currentVersion=null`；列表整体不因单个辅助字段失败报错。
- [ ] **规格报价缓存**：键仅 `(cpu, memoryGi, ephemeralStorageGi)`、值仅 `{hourlyCredits,tiers}`；L1 有界 ≤500/TTL 60s；Redis L2 `EX 60` 且读写异常 `warn` 降级；同 key 并发 single-flight；失败不缓存；`availableBalance` 实时不缓存；`cloudHostSpecs` / `CloudHost.spec` / `cloudHostSpecBillingQuote` 价格一致、独立报价入口不可见/不存在仍 `spec not found`、列表逐项降级仍回退本地价目。
- [ ] **模型下发**：单轮内同一 `resourceWorkspaceId` 的 `ModelProvision` 只计算一次（`systemWorkspaceContext`/`findAll`/`buildModelProvision` 次数断言）；不同工作区各自计算且每台 RUNNING 未软删主机均收到推送；单台推送失败/共享 Promise 拒绝不影响其他主机或工作区；`providersSyncEnabled` 时活跃会话判定合并为单次 `$in` 查询且精简/全量判定语义不变（无会话/任一非 protocol/开关关闭/缺 `externalSessionId` 过滤一致）；缺失 workspace/container 跳过并告警；连续两轮不复用旧清单；并发上限 5 与 `applyGlobalModelRefresh` 单飞/补跑回归通过。
- [ ] **云存储写后返回**：`archive`/`restoreToArchive` 不再无条件 `findById`（直接使用 `findOneAndUpdate` 返回文档）；`fork` 不再无条件 `findById`（直接使用 `CloudStorage.create` 返回文档）；返回状态/进度/字段与数据库写后状态一致；未命中/状态冲突/控制面异常提示与回滚（`IDLE`/旧 `currentArchive`、`RESTORING+FAILED`、`CREATE_FAILED`+清理 PVC）语义不变；`getSummariesByIds` 保持摘要形状与缺失降级。
- [ ] **索引与迁移 049**：`cloudhosts` 重复 schema 级 `{controllerId:1}` 声明已清理（字段级单一声明保留）；`cloud_host_workspace_deleted_created`、`cloud_host_status_deleted`、`cloud_storage_status_updated` 在模型与迁移 `049` 中固定名/键一致；迁移通过 `ensureIndex` 幂等执行、兼容默认名同键旧索引、重复执行无副作用、无数据回填；`index.ts` 启动 base 列表注册 `049`；生产 `autoIndex=false` 与开发/测试索引形态一致；`049` 单测通过。
- [ ] **后端测试**：`servers/agent-api` 新增/修改单测全绿（T-CHLP-MODEL/LOAD/AGG/RES/CACHE/PUSH/STORE 全部覆盖）；既有全量单测、`no-console` 守卫、`workspace-isolation`/`tenant-isolation` 回归通过；`pnpm --dir servers/agent-api run build` 通过。
- [ ] **前端与契约回归**：`apps/agent-web`、`apps/admin-web` 无代码改动；`pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` 通过；既有 L2 `test:unit`（及按需 `test:browser`）通过。
- [ ] **L3 API 集成**：独立 spec `docs/engineering/plan/20261220-feat-cloud-host-list-query-performance-api-spec.md` 落地 `tests/api/src/agent-api/cloud-host-list-query-performance.test.ts` + `-support.ts`；`API-CHLP1~15` 全部通过（缺失 env 的依赖用例显式 skip 并标注）；既有 `tests/api` 全量回归通过（与 E2E 串行）。
- [ ] **L4 E2E 回归**：既有云容器/云存储相关 spec 与 `@smoke` 串行回归通过；未新增冗余 UI 穷举用例。
- [ ] **领域模型与文档**：上游 4 篇领域模型同步保持有效；`40-云资源与Harness/01-聚合与实体.md` 索引列表已修正（无重复 `{controllerId}` 行、固定索引名齐全）；如实现中发现偏差已按代码事实回写；本计划与独立 API spec 已提交 `feature/20261220-cloud-host-list-query-performance` 分支；无手工历史文档清单更新。
- [ ] **上线单**：发布步骤（仅 agent-api、迁移 049 启动校验）、回滚方案（回滚镜像、索引/Redis 键无害处理、既有开关止损）、监控告警（接口延迟/错误、加载器降级、报价缓存/Redis、模型下发、存储写操作、迁移与索引）、环境变量清单（无新增）评审确认。
- [ ] **PR 联动**：本节点产物提交后使用 `linkPullRequest` 关联主 PR [#859](https://github.com/Deliay/z-agent-gear/pull/859) 到当前工作流节点；如收到评审意见逐条处理并回复。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261220-cloud-host-list-query-performance.md]]
- 关联技术提案：[[../proposals/20261220-feat-cloud-host-list-query-performance.md]]
- 独立 API 集成测试 spec：[[20261220-feat-cloud-host-list-query-performance-api-spec.md]]
- 领域模型：[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]、[[../../knowledges/domain/70-模型网关/00-上下文概览.md]]、[[../../knowledges/domain/80-计费与计量/00-上下文概览.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../../engineering/frontend-testing-architecture.md]]
- 代码入口：`servers/agent-api/src/graphql/resolvers/cloud-host.ts`、`src/graphql/loaders/cloud-host-loaders.ts`、`src/services/cloud-host-service.ts`、`src/services/cloud-host-spec-service.ts`、`src/services/cloud-host-spec-quote-cache.ts`、`src/services/cloud-host-model-push.ts`、`src/services/cloud-storage-service.ts`、`src/services/working-directory.ts`、`src/models/cloud-host.ts`、`src/models/cloud-storage.ts`、`src/migrations/049-cloud-host-cloud-storage-query-indexes.ts`、`src/index.ts`、`tests/api/src/agent-api/cloud-host-list-query-performance.test.ts`
- 契约：`contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql`、`contracts/observability.md`

```bash
# 后端（unit + build）
pnpm --dir servers/agent-api test -- run src/migrations/049-cloud-host-cloud-storage-query-indexes.test.ts
pnpm --dir servers/agent-api test -- run src/graphql/loaders/cloud-host-loaders.test.ts src/services/cloud-host-model-push.test.ts src/services/cloud-host-spec-quote-cache.test.ts src/services/cloud-host-spec-service.test.ts src/services/cloud-host-service.test.ts src/services/cloud-storage-service.test.ts src/graphql/resolvers/cloud-host.test.ts
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# 前端（零代码改动，L1/L2 回归）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit

# L3 API（Aspire 编排；串行；见 tests/api/AGENTS.md）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test -- run src/agent-api/cloud-host-list-query-performance.test.ts
pnpm --dir tests/api test

# L4 E2E（串行，禁止与 tests/api 并行同一套服务；见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:smoke
```
