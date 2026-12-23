---
description: 云容器销毁超时、终态存储同步与设置操作并发竞态修复（Issue #845）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：agent-api 销毁独立长超时与脱敏告警、终态 previousContainerId 快照传递、设置操作 FAILED→RUNNING 原子 CAS / 部分唯一索引与迁移 050 / 单步原子更新、pollBatch 有限瞬态退避重试与按负载名减写、startHarness 不确定失败后的 best-effort 孤儿容器清理、领域模型微调、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 云容器销毁超时、终态存储同步与设置操作并发竞态修复 - 实现方案

**功能名称**：云容器销毁超时、终态存储同步与设置操作并发竞态修复（Issue #845）
**关联提案**：[[../proposals/20261222-fix-cloud-host-destroy-timeout-and-setup-race.md]]
**关联 PRD**：[[../../product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md]]
**关联 Issue**：[Deliay/z-agent-gear#845](https://github.com/Deliay/z-agent-gear/issues/845)（关联汇总 Issue：#843）
**计划版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-host-destroy-timeout-and-setup-race`
**主 PR**：[Deliay/z-agent-gear#871](https://github.com/Deliay/z-agent-gear/pull/871)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`。本计划**不新增领域概念、限界上下文、聚合字段、状态机、权限或计费口径**；按上游审核待确认事项 5 在本节点顺手补齐 `40-云资源与Harness/01-聚合与实体.md` 的 `CloudHostSetupOperation` 既有索引 `{ userId: 1, createdAt: -1 }`，并将迁移编号明确为 050；实现期以代码为准复核，发现偏差按 `common-rules.md` 的 Domain Model Sync 回写修正。

> 本计划是 [[../proposals/20261222-fix-cloud-host-destroy-timeout-and-setup-race.md]]（技术提案 v1.0，已评审通过）与 [[../../product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261222-fix-cloud-host-destroy-timeout-and-setup-race-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts` 与 `cloud-host-destroy-timeout-and-setup-race-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下五组修复与收口工作：

1. **销毁请求独立长超时与失败可观测（backend）**：`agent-api` 配置新增 `cloudControllerDestroyTimeoutMs`（读取 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS`，正整数，缺失/非法回落 `180000`）；`CloudControllerClient` 支持按次独立超时（仅 `destroyContainer` 使用 180s 独立超时，其余请求保持 30s），失败保留 `failureKind`/`status`/`code` 元数据并保持既有 `CloudControllerUnavailableError` 映射；销毁失败记录 pino 原生签名的脱敏 `warn` 事件 `destroy-container-failed`；为孤儿清理路径提供 `ignoreNotFound?: boolean`，404 视为成功且不产生误报告警。
2. **终态存储同步使用销毁前容器标识（backend）**：`handleTerminalLocked` 在终态 CAS 清空 `containerId` 前捕获 `previousContainerId`，显式传入 `syncStorageOnTerminal` / `reconcileFromTerminal`；重复终态回调延续既有幂等分支（当前宿主 `containerId` 或 `null`，由 `CloudStorage.lastContainerId` 兜底）。
3. **设置操作并发正确性与单步更新（backend / infra）**：`retry` / `retryInstall` 改为单文档原子 CAS（`FAILED → RUNNING`，`returnDocument: 'after'`，仅胜者入队，败者返回「仅失败的操作可以重试」）；`CloudHostSetupOperation` 声明并迁移 `cloud_host_setup_github_running` 部分唯一索引（`{controllerId:1, kind:1}` unique，`partialFilterExpression: { kind:'githubSetup', status:'RUNNING' }`）与存量冲突收敛；创建/重试唯一冲突映射既有文案「该云容器正在执行 Github 项目设置」；`githubService.retry` 补齐宿主可见性校验；`updateStep` / `fail` 改为按步骤 key 单步原子定位更新；并发重试/唯一冲突输出结构化事件。
4. **轮询瞬态容错与减写（backend）**：`pollBatch` 对网络/超时/5xx/408/429（以及非配置缺失的 `CloudControllerUnavailableError`）允许最多 4 次连续瞬态失败退避重试（1s/2s/4s/8s，成功清零，受 `stepTimeoutMs` 总预算约束并截断退避），非瞬态 4xx 与配置缺失立即失败；仅当 `running.workloadName` 相对本次轮询上次已写入值变化时调用 `updateStep`，并控制结构化日志频次。
5. **创建失败孤儿容器清理补偿（backend）**：`startHarness` 因不确定失败（网络/超时/5xx/响应解析异常，以及无元数据的未知异常）进入既有退款与本地回滚分支后，按本次 `cloudHostId` 作为 `hostId` 调用 `listContainers` 查找并 best-effort 幂等销毁可能已创建的容器（`destroyContainer(containerId, { ignoreNotFound: true })`）；使用独立深模块实现有界重试与脱敏汇总日志，默认异步 detached 不阻塞主失败响应；可确认未创建的失败（配置缺失、4xx 等）与 `startHarness` 前置步骤失败不触发清理。
6. **测试、文档与上线收口（qa / docs）**：补齐后端单测（配置、客户端、终态快照、重试 CAS、部分唯一索引与迁移 050、单步更新、轮询容错/减写、孤儿清理）、独立 L3 API 集成测试 spec 与套件（`API-CHDS1~12`）、既有回归、前端 L1/L2 回归与 E2E 精选回归；同步领域模型索引清单与 PRD 文字校正；产出上线单与验收 checklist。

### 1.2 在范围

- **后端**：`servers/agent-api` 的 `config/index.ts`、`services/cloud-controller-client.ts`、`services/cloud-host/callbacks.ts`、`services/cloud-host/shared.ts`、`services/cloud-host/lifecycle.ts`、`services/cloud-host/orphan-cleanup.ts`（新增）、`services/cloud-host-workload-service.ts`、`services/cloud-host-github-service.ts`、`models/cloud-host-setup-operation.ts`、`migrations/050-cloud-host-setup-github-running-index.ts`（新增）与 `src/index.ts` 迁移注册；对应单测。
- **数据**：`cloud_host_setup_operations` 新增 1 个部分唯一索引；迁移先收敛同控制器多条 `RUNNING` 的 `githubSetup` 存量冲突再幂等建索引；无新增集合/字段/回填（仅冲突记录状态收敛）。
- **文档**：本实现计划、独立 API 集成测试 spec；领域模型 `40-云资源与Harness/01-聚合与实体.md` 索引列表补齐；PRD 笔误与流程文案小修。
- **测试**：后端 unit、独立 L3 API 套件（`API-CHDS1~12`）与既有 API 回归、L1 前端静态契约/构建与既有 L2 回归、E2E 精选回归（无新增 UI 用例）。
- **部署**：仅 `agent-api` 镜像发布；新增一个可选环境变量 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS`（默认 180000，部署不注入即用默认值）。

### 1.3 不在范围

- **契约变更**：`contracts/cloud-host.graphql`、`contracts/cloud-controller-websocket.md`、`contracts/observability.md`、`servers/agent-api/src/graphql/schemas/*` 零改动；不新增/修改 GraphQL 字段、枚举、错误文案、内部 REST 路径/报文/错误码；不修改 `contracts/`。
- **前端**：`apps/agent-web`、`apps/admin-web` 零代码改动（PRD 明确不新增/调整页面、字段、文案与交互；无需 `graphql:codegen` 变更）。
- **其它后端服务**：
  - `servers/cloud-controller` 零改动（复用现有 `DELETE /internal/containers/:id` 的 404/幂等语义、`GET /internal/containers?hostId=...` 过滤、`GET /internal/containers/:id/workload-logs`；不修改销毁预算/停机/删 Job 重试/状态机）。
  - `servers/admin-api` 零改动（`admin-api` 已有同名 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 配置，本次不改其代码/行为；不涉及代理转发）。
  - `servers/controller-api`、`packages/agent-controller` 零改动。
- **业务语义**：云容器/云存储/设置操作状态机、权限与多租户/工作区边界、计费与退款口径、`#853` 引入的 Redis 分布式锁/Outbox/中间态对账机制不变；不引入持久化清理队列/Outbox、新集合、Redis key、第三方依赖。
- **`stopLocked` 范围（裁决 C3）**：保持 `stopLocked` 在销毁成功后立即置 `STOPPED` + `containerId: null` 的现状；后续终态回调在已终态幂等分支依赖 `CloudStorage.lastContainerId` 兜底，不扩大到 `stopLocked` 内同步存储归档/释放。
- **Aspire / Compose manifest**：`aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` 零改动（`agent-api` 未注入时默认 180000；运维可按环境注入同名变量；不要求重新 `aspire publish`）。
- **共享观测模块**：`packages/observability/**` 与各运行时 `src/observability/**` 零改动（不新增字段字典/脱敏路径/频道；新增日志复用既有字段与 `pino` 原生签名）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线与契约守卫<br/>确认零契约变更 + 先写配置/客户端/模型迁移 RED 测试"]
    P1["Phase 1 销毁超时/失败分类/告警 + 孤儿清理内核<br/>config + CloudControllerClient + orphan-cleanup + lifecycle 接入"]
    P2["Phase 2 终态存储容器标识快照<br/>callbacks.ts previousContainerId"]
    P3["Phase 3 设置操作并发与单步更新<br/>模型索引声明 + 迁移 050 + retry CAS + 唯一冲突映射 + updateStep/fail"]
    P4["Phase 4 轮询瞬态容错与减写<br/>pollBatch 退避重试 + workloadName 比较"]
    P5["Phase 5 集成 API 套件与回归收口<br/>API-CHDS1~12 + 既有回归 + 前端 L1/L2 + E2E 精选"]
    P6["Phase 6 文档与领域模型收口<br/>领域模型索引补齐 + PRD 文字校正 + 上线单核对"]

    P0 --> P1
    P0 --> P2
    P0 --> P3
    P0 --> P4
    P1 --> P5
    P2 --> P5
    P3 --> P5
    P4 --> P5
    P5 --> P6
```

- **Phase 0 先锁定可测接口与失败分类契约**：确认 GraphQL/内部 REST/observability 契约零改动用既有 schema 守卫回归；先写 `cloud-controller-client.test.ts` 与 `config` 测试（独立超时、失败元数据、脱敏日志、`ignoreNotFound`），并更新既有 `cloud-host-service.test.ts` 的 mock `CloudControllerUnavailableError` 为带可选元数据的类；先写迁移 050 测试（索引声明一致、冲突收敛、幂等、无冲突不改数据）。
- **Phase 1 销毁与孤儿清理（TDD）**：在 `cloud-controller-client.test.ts` 覆盖默认 180s/其他 30s/失败分类/脱敏/404 忽略；新增 `orphan-cleanup.test.ts` 覆盖不确定失败判定、有界重试、404 视为成功、零结果静默、失败只告警、scope 仅 hostId；再实现配置、客户端、`orphan-cleanup.ts` 与 `lifecycle.ts` 接入（保留失败元数据、回滚退款后调度 detached 清理）。
- **Phase 2 终态快照（TDD）**：先在 `cloud-host-service.test.ts` 增加 active CAS 后 `reconcileFromTerminal(storageId, previousContainerId)`、各存储分支、重复回调幂等、无存储宿主用例，再改 `callbacks.ts`。
- **Phase 3 设置操作并发（TDD）**：先写迁移 050 与模型测试、`cloud-host-workload-service.test.ts`/`cloud-host-github-service.test.ts` 的并发 CAS/唯一冲突/单步更新/宿主可见性用例，再改模型、迁移、`index.ts` 注册、两个 service；迁移编号 `050` 接在 049 之后（048 保留给 #482 工作目录清理）。
- **Phase 4 轮询容错（TDD）**：先在 `cloud-host-workload-service.test.ts` 用假时钟/sleep/getWorkloadLogs mock 写瞬态分类、连续 4 次失败后恢复、第 5 次失败、非瞬态 4xx、步骤超时截断、名称不变零写库/变化写一次/终态更新/日志降噪用例，再改 `pollBatch`（必要时抽纯 helper 便于测试）。
- **Phase 5 集成与回归**：按独立 API spec 落 `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race-support.ts` + `.test.ts`（`API-CHDS1~12`）；串行执行 `tests/api` 既有套件回归；执行前端 L1 `graphql:check`/`build`、L2 `test:unit`/`test:browser` 与云容器/云存储/工作负载 E2E 精选回归（API 与 E2E 禁止并行同一套服务）。
- **Phase 6 文档收口**：应用领域模型 `01-聚合与实体.md` 索引补齐与 PRD 笔误/流程文案校正；核对 §7 上线单与 §8 验收 checklist。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` | 零改动 | 复核确认 `stopCloudHost`、`retryCloudHostSetupOperation`、`installCloudHostWorkload`、`setupCloudHostGithubProject`、`cloudHostSetupOperation`、`CloudHost` 等类型/参数/字段/错误语义均无变化；错误文案仍由 resolver/service 既有字符串返回。 | 提案 §3.1「无 schema 变更」；PRD §4.3 |
| `contracts/cloud-controller-websocket.md` | 零改动 | 复用既有 `DELETE /internal/containers/:id`（404 NOT_FOUND、终态幂等 200）、`GET /internal/containers?hostId=...`（按 hostId 过滤）、`GET /internal/containers/:id/workload-logs`；不新增路径/查询参数/响应字段。 | 提案 §3.2；代码事实 F3/F10 |
| `contracts/observability.md` | 零改动 | 不新增字段字典/脱敏路径/环境变量契约；新增日志仅使用既有 `component`、`event`（扩展字段）、`err`、`durationMs` 等字段并遵守 pino 原生签名与 `REDACT_PATHS`。 | 提案 §9.3；`common-rules.md` 日志规范 |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 零改动 | 手写 schema 与契约一致，无结构变更；`schemas/cloud-host.test.ts` 逐字段守卫回归通过。 | 提案 §3.1；既有双写守卫 |
| `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | 零改动（回归守卫） | 保持契约双写对齐测试通过，不新增字段断言。 | 提案 §3.1 |

**契约影响声明**：本次无任何对外 API 契约变更（GraphQL / REST / OpenAPI / MCP / WebSocket / Socket.IO / 内部 REST），旧客户端与前端生成物无需适配；无 Breaking Change 风险。`CloudControllerClient.destroyContainer` 新增的 `ignoreNotFound?: boolean` 仅为本服务内部 TypeScript 方法选项，不改变 HTTP 请求路径/报文。

### 3.2 backend

#### 3.2.1 agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 `cloudControllerDestroyTimeoutMs: toPositiveInt(process.env.CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS, 180_000)`（与 `admin-api` 同名；非法/缺省/空白回落 180000；不得改用 fail-fast 的 `toPositiveIntStrict`）。位置靠近 `cloudControllerUrl` 配置。其余 `cloudHostSetupStepTimeoutMs`、`cloudHostSetupStaleMs` 不变。 | 提案 §5.1.1/§6.2.1；PRD 功能点 1；代码事实 F1 |
| `servers/agent-api/src/services/cloud-controller-client.ts` | 修改 | ① 定义并导出 `CloudControllerFailureKind = 'config' \| 'network' \| 'timeout' \| 'http' \| 'parse'`；`CloudControllerUnavailableError` 构造支持可选 `meta?: { failureKind?: CloudControllerFailureKind; status?: number; code?: string }` 并保留为只读属性（默认构造兼容既有 `new CloudControllerUnavailableError()` 调用）；`CloudControllerRequestError` 增加 `failureKind: 'http'`。② 构造参数支持独立 `destroyTimeoutMs`（第 4 参或 options；默认 `config.cloudControllerDestroyTimeoutMs ?? 180_000`，测试可注入），保留既有 `(baseUrl, token, timeoutMs)` 前 3 参签名兼容。③ 重构私有 `requestCore` 支持按次参数 `{ timeoutMs?: number; strategy: 'unavailable' \| 'detailed'; ignoreHttpStatuses?: number[] }`，每次请求独立 `AbortController` + `setTimeout` 并在 `finally` 清理；在配置缺失/网络/超时/非 2xx/解析失败各分支构造对应 `failureKind` 元数据并抛既有错误类型（`unavailable` 策略仍抛 `CloudControllerUnavailableError`，`detailed` 策略非 2xx 仍抛 `CloudControllerRequestError`）；当状态命中 `ignoreHttpStatuses` 时视为成功返回（解析失败可忽略）且不记告警。④ `destroyContainer(id, options?: { storageArchive?: boolean; ignoreNotFound?: boolean })`：使用独立 `destroyTimeoutMs`；记录起始时间，失败 catch 时以 `logger.child({ component: 'cloud-controller-client' })` 输出 pino 原生签名 `warn({ event: 'destroy-container-failed', containerId: id, storageArchive: options?.storageArchive ?? true, durationMs, failureKind, ...(status?{status}:{}), ...(code?{code}:{}), err }, 'destroy container failed')`（不含 token/headers/body/完整 URL），再原样抛出既有错误；`ignoreNotFound === true` 时把 404 交给 `ignoreHttpStatuses` 视为成功且不输出告警；缺省/`false` 保持原错误行为。⑤ `startHarness` / 其他方法仍走默认 `timeoutMs`（30s）且新错误元数据自动带出，不改变既有请求报文。 | 提案 §5.1.1/§9.2/§9.3；PRD 功能点 1/5；裁决 C1/C2；代码事实 F2/F3 |
| `servers/agent-api/src/services/cloud-host/shared.ts` | 修改 | `CloudHostServiceDeps` 增加可选 `scheduleBackground?: (task: () => Promise<void>) => void`（默认 `(task) => { void task(); }`），`CloudHostRuntime` 暴露 `scheduleBackground`（或由 lifecycle 构造注入），供孤儿清理 detached 调度保持可测试与非阻塞；不改变既有字段/方法。 | 提案 §5.1.5；裁决 C7 |
| `servers/agent-api/src/services/cloud-host/orphan-cleanup.ts` | 新增 | 深模块导出：① `isUncertainStartHarnessFailure(err: unknown): boolean`：`CloudControllerUnavailableError` 的 `failureKind` 为 `network`/`timeout`/`parse` 或 `http && status >= 500` 返回 true；`config` 或 `http && status < 500`（明确 4xx）返回 false；无元数据的错误/未知异常返回 true（调用点位于 `startHarness` 调用内，先按结果不确定处理）；`CloudControllerRequestError` 4xx 返回 false、5xx 返回 true。② `cleanupOrphanContainers(input: { client: CloudControllerClient; cloudHostId: string; logger: ObservationLogger; sleep?: (ms:number)=>Promise<void> }): Promise<void>`：按 `{ hostId: cloudHostId }` 调用 `listContainers`（最多 2 次尝试、短退避 500ms；失败捕获）；`foundCount === 0` 时记录一次 `info` 汇总日志并返回（无 warn/无销毁调用）；对每个查到容器调用 `destroyContainer(containerId, { ignoreNotFound: true })`（最多 2 次尝试、短退避 500ms，404 视为成功）；单容器失败不中断其他容器；最终汇总 `start-harness-orphan-cleanup`：无失败 `info`，有失败 `warn`（含 `cloudHostId`、`foundCount`、`destroyedCount`、`failedCount`、`err?`），所有异常内部捕获绝不抛出；导出有界常量 `ORPHAN_CLEANUP_MAX_ATTEMPTS = 2`、`ORPHAN_CLEANUP_BACKOFF_MS = 500`。 | 提案 §5.1.5/§9.3；PRD 功能点 5；裁决 C2/C7；代码事实 F9/F10 |
| `servers/agent-api/src/services/cloud-host/lifecycle.ts` | 修改 | ① 删除 `startHarness(...).catch(() => { throw new CloudControllerUnavailableError(); })` 的元数据吞噬：改为 `.catch((err) => { throw err instanceof CloudControllerUnavailableError \|\| err instanceof CloudControllerRequestError ? err : new CloudControllerUnavailableError(undefined, { failureKind: 'network' }); })` 或直接保留原错误并仅在最外层映射（不得丢失 `failureKind`/`status`/`code`）；保持对外 `CloudControllerUnavailableError` → `control plane unavailable` 映射不变（`CloudControllerRequestError` 4xx 仍可在既有映射下处理，若需保持旧行为可包装但保留元数据属性）。② 在 `catch (err)` 的 `!containerStarted` 分支中：记录 `const shouldCleanupOrphans = startHarnessFailure !== null && isUncertainStartHarnessFailure(startHarnessFailure)`，其中 `startHarnessFailure` 仅在 `startHarness` 调用实际抛错时赋值（前置 `createCloudHostApiKey` 等失败保持 null，绝不触发）；在退款、`rollback`、挂载存储释放（含既有 catch 告警）全部执行完成后，若 `shouldCleanupOrphans`，调用 `this.rt.scheduleBackground(() => cleanupOrphanContainers({ client: this.rt.controllerClient, cloudHostId, logger: this.rt.logger }))`（回调内再 `catch` 兜底，不改变主错误、退款与回滚结果）；`reclaimStartedContainer` 既有逻辑保持不变。③ 现有 `stopLocked` 保持现状（不扩大到销毁后同步存储归档/释放）；仅确保 `destroyContainer` 抛出的错误仍映射 `control plane unavailable`。 | 提案 §5.1.1/§5.1.5；PRD 功能点 1/5；裁决 C2/C3/C7；代码事实 F1/F8/F9 |
| `servers/agent-api/src/services/cloud-host/callbacks.ts` | 修改 | ① `handleTerminalLocked` 在 active 分支执行终态 `findOneAndUpdate` 之前，从 `host` 捕获 `const previousContainerId = host.containerId ? String(host.containerId) : null;`。② `syncStorageOnTerminal` 新增显式参数 `containerId: string \| null`（替代从 `host.containerId` 读取）；active 分支传 `previousContainerId`；已终态幂等分支传 `host.containerId ? String(host.containerId) : null`；各分支（未就绪 release、`archiveSkipped` detachToIdle、`pending/running` markArchiving、归档终态/默认 `reconcileFromTerminal(storageId, containerId)`）保持既有行为，仅标识来源显式化；无存储宿主早退不变。③ 不改变退款、会话结束、凭据撤销与 CAS 清空 `containerId` 语义。 | 提案 §5.1.2；PRD 功能点 2；裁决 C3；代码事实 F4 |
| `servers/agent-api/src/services/cloud-host-workload-service.ts` | 修改 | ① 新增内部 helper `buildResetSteps(steps)`（保留 `SUCCEEDED`/`SKIPPED` 及其 `detail`，其余 `PENDING`/`detail: null`）。② `retryInstall(opId, userId)`：保留既有预检查（`findOne({_id: opId, ...actorFilter(userId)})` 不存在 → `Operation not found`；宿主可见性校验 `CloudHost.findOne({_id: op.hostId, ...actorFilter(userId)})` 不存在 → `Operation not found`；读前状态非 `FAILED` → `仅失败的操作可以重试`）；然后以 `CloudHostSetupOperation.findOneAndUpdate({ _id: opId, status: 'FAILED', ...actorFilter(userId) }, { $set: { status: 'RUNNING', error: null, steps: buildResetSteps(operation.steps) } }, { returnDocument: 'after' }).lean()` 原子 CAS；返回 `null` → 记录 `setup-operation-retry-conflict`（`reason:'concurrent_cas'`，`info`/`warn` 低频）并抛「仅失败的操作可以重试」且不 `enqueue`；返回文档 → 仅由成功者 `this.enqueue(opId)` 并直接 `mapOperation(updated)`（移除二次 `updateOne` + `findById`）。③ `updateStep(opId, key, patch)`：改为单条 `CloudHostSetupOperation.updateOne({ _id: opId, 'steps.key': key }, { $set: { ...(patch.status !== undefined ? { 'steps.$.status': patch.status } : {}), ...(patch.detail !== undefined ? { 'steps.$.detail': patch.detail } : {}) } })`，不再 `findById` 整组数组覆写；无匹配自然 no-op。④ `fail(opId, err, stepKey = 'workload')`：保留脱敏 `sanitizeOperationError`（512）与 `operation-failed` warn，但改为单次 `updateOne({ _id: opId }, { $set: { status: 'FAILED', error: message, 'steps.$[step].status': 'FAILED', 'steps.$[step].detail': message }, ...(等待) }, { arrayFilters: [{ 'step.key': stepKey, 'step.status': { $nin: ['SUCCEEDED', 'SKIPPED'] } }] })`（若数组过滤器导致无匹配步骤仍更新操作单状态/错误；保持 Mongoose `updateOne` 支持 arrayFilters），不再整数组覆写，保留成功/跳过步骤。⑤ `pollBatch` 改造见下条。⑥ 常量导出（便于测试注入/断言）：`POLL_TRANSIENT_MAX_RETRIES = 4`、`POLL_TRANSIENT_BACKOFF_MS = [1000, 2000, 4000, 8000] as const`。 | 提案 §5.1.3/§5.1.4；PRD 功能点 3/4；裁决 C5/C6/C8；代码事实 F6/F7 |
| `servers/agent-api/src/services/cloud-host-workload-service.ts`（`pollBatch` 细化） | 修改 | ① 瞬态判定 helper（导出或私有可测）`isTransientPollError(err)`：`CloudControllerRequestError` 且 `status >= 500 \|\| status === 408 \|\| status === 429` 为瞬态；`CloudControllerUnavailableError` 且 `failureKind !== 'config'` 为瞬态（含 network/timeout/http/parse/无元数据）；`fetch`/`AbortError`/网络类普通异常且非业务 `Error`？实现上要求仅对控制器错误/网络异常分类：未知普通 `Error` 若为 `CloudControllerUnavailableError` 以外默认非瞬态（避免把本地业务错误当瞬态）；`timeout`/`aborted` 的 `CloudControllerUnavailableError` 为瞬态；配置缺失非瞬态。② 循环维护 `let consecutiveTransient = 0; let hasLoggedRetry = false; let lastReportedWorkloadName: string \| null = null;`：每轮先检查截止时间（若已到期抛既有「等待工作负载执行超时」）；`try { logs = await getWorkloadLogs(containerId) } catch (err)`：瞬态且 `consecutiveTransient < POLL_TRANSIENT_MAX_RETRIES` 时 `consecutiveTransient += 1`，计算 `delay = backoff[consecutiveTransient-1]`，查看 `remaining = deadline - now()`：若 `remaining <= 0` 抛「等待工作负载执行超时」，`delay = Math.min(delay, remaining)`；记录一次 `poll-batch-transient-retry`（首次/耗尽等低频，字段 `opId`、`containerId`、`stepKey`、`attempt`、`maxAttempts`、`delayMs`、`err` 脱敏/错误进 err），`await this.sleep(delay)`，`continue`；非瞬态或已达上限（第 5 次连续瞬态失败）记录一次 `warn` 后抛出既有错误（瞬态耗尽抛 `CloudControllerUnavailableError` 以便 `describeControllerError`/上层语义保持控制面不可用；非瞬态原样抛出）；成功响应立即 `consecutiveTransient = 0`（并可记录恢复 debug/ info 低频，避免刷屏）。③ 成功拿到日志后：`running = relevant.find(log => log.status === 'running')`；仅当 `running` 且 `running.workloadName !== lastReportedWorkloadName` 才 `await updateStep(opId, stepKey, { detail: running.workloadName })` 并更新 `lastReportedWorkloadName = running.workloadName`；名称未变不写库；后续 pending/终态/失败/超时语义保持既有（终态时成功返回/失败抛可读错误、超时抛「等待工作负载执行超时」）。 | 提案 §5.1.4；PRD 功能点 4；裁决 C6；代码事实 F8 |
| `servers/agent-api/src/services/cloud-host-github-service.ts` | 修改 | ① 构造或模块内建立 `logger = rootLogger.child({ component: 'cloud-host-github' })`（替换 `initializeWorkspace` 等处的直接 rootLogger 告警，保持日志字段；不改变行为）。② `createOperation`：在 `CloudHostSetupOperation.create` 外层捕获 Mongo 重复键错误（`err.code === 11000` 且 `err.keyPattern`/`keyValue` 指向 `controllerId`+`kind` 或索引名 `cloud_host_setup_github_running`；兼容仅有 message 含索引名的情况）；命中映射 `Error('该云容器正在执行 Github 项目设置')`（不泄露 E11000），并清理本次未创建的副作用（本路径账户锁定 CAS 可能已绑定 `githubAccountId`，保持既有锁定语义不回滚，仅不产生 operation；若需要可记录 `setup-operation-retry-conflict` reason `duplicate_running`）；其他错误原样抛出。保留既有 `KeyedMutex` 与 `findOne` 预检查快路径。③ `retry(opId, userId)`：先按操作单 `findOne({_id: opId, ...actorFilter(userId)})` 不存在 → `Operation not found`；补齐宿主可见性校验 `CloudHost.findOne({ _id: operation.hostId, ...actorFilter(userId) }).select('_id').lean()` 不存在 → `Operation not found`（与 `retryInstall` 一致，覆盖团队工作区/租户纵深防御）；读前状态非 `FAILED` → `仅失败的操作可以重试`；构造 resetSteps 后执行 `findOneAndUpdate({ _id: opId, status: 'FAILED', ...actorFilter(userId) }, { $set: { status: 'RUNNING', error: null, steps: resetSteps } }, { returnDocument: 'after' }).lean()`；`null` → 记录 `setup-operation-retry-conflict`（`reason:'concurrent_cas'`）抛「仅失败的操作可以重试」且不入队；命中 `11000`（同控制器已有其他 RUNNING githubSetup）→ 记录 `setup-operation-retry-conflict`（`reason:'duplicate_running'`）抛「该云容器正在执行 Github 项目设置」，操作保持 `FAILED`；成功 → `this.enqueue(opId)` 并直接 `mapOperation(updated)`（移除二次 updateOne/findById）。 | 提案 §3.3/§3.4/§5.1.3；PRD 功能点 3；裁决 C4/C5；代码事实 F6 |
| `servers/agent-api/src/models/cloud-host-setup-operation.ts` | 修改 | 新增固定名部分唯一索引声明：`cloudHostSetupOperationSchema.index({ controllerId: 1, kind: 1 }, { name: 'cloud_host_setup_github_running', unique: true, partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' } });`；保留既有两个索引 `{ userId: 1, createdAt: -1 }`（字段级 `userId index` 现有默认索引保留且不冲突）与 `{ controllerId: 1, status: 1 }` 及 tenant-scope 插件；字段/枚举不变。 | 提案 §4.1/§5.1.3；PRD 功能点 3；领域模型 40-01；代码事实 F11 |
| `servers/agent-api/src/migrations/050-cloud-host-setup-github-running-index.ts` | 新增 | 幂等迁移（`name = '050-cloud-host-setup-github-running-index'`，`logger.child({ component: 'migration/050-cloud-host-setup-github-running-index' })`，禁止 `console`）。导出 `GITHUB_RUNNING_INDEX = { collection: 'cloud_host_setup_operations', keys: { controllerId: 1, kind: 1 }, options: { name: 'cloud_host_setup_github_running', unique: true, partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' } } }`。`run()`：① db 未就绪 `warn` 跳过（沿用 049 模式）；② 存量冲突收敛：使用聚合按 `{ controllerId, kind: 'githubSetup', status: 'RUNNING' }` 分组 count>1（也兼容 controllerId null 分组排除），对每组按 `updatedAt desc, createdAt desc, _id desc` 保留第一条，其余按 `_id` 逐条 `updateOne`：`$set: { status: 'FAILED', error: '操作已中断，请重试' }` + `$set` 或 update pipeline/arrayFilters 将 `steps.$[s].status` 由 `RUNNING` 置为 `FAILED`（`arrayFilters: [{ 's.status': 'RUNNING' }]`，保留 `detail` 原值；若 Mongoose/collection 需分开更新则先 `$set` status/error 再更新 steps，保证原子幂等）；记录 `info` 日志收敛数量；③ 调用既有 `ensureIndex(db.collection('cloud_host_setup_operations'), keys, options)`（固定名；已一致跳过；同名不同定义/默认名旧索引按 `index-utils` 处理；无冲突时不改任何业务数据）；④ 汇总 `info` 日志。可重复执行，不新增字段/集合，不删除既有索引。 | 提案 §4.1/§5.1.3；PRD 功能点 3/§4.3；裁决 C9；代码事实 F11/F12 |
| `servers/agent-api/src/index.ts` | 修改 | 导入 `* as migration050CloudHostSetupGithubRunningIndex from './migrations/050-cloud-host-setup-github-running-index.js'`；注册到 `runMigrations(selectStartupMigrations<Migration>([...], m046, m047, ...))` 的 base 列表，置于 `migration049CloudHostCloudStorageQueryIndexes` 之后（保持顺序递增；无需新门控）。 | 提案 §4.1；代码事实 F12 |
| `servers/agent-api/src/services/cloud-controller-client.test.ts` | 修改 | 新增 T-845-CCL1~10：`destroyContainer` 默认超时 180s（fake timers 验证 30s 不 abort、180s abort）且 `listContainers` 等仍 30s；可注入 `destroyTimeoutMs`；配置缺失不 fetch 且抛 `CloudControllerUnavailableError` 带 `failureKind:'config'`；网络/超时/非 2xx/非 JSON 2xx 分别带 `network`/`timeout`/`http`(+status/code)/`parse` 元数据且错误类型不变；`destroyContainer` 失败使用测试 logger 断言 `destroy-container-failed` 字段（`component`、`containerId`、`storageArchive`、`durationMs`、`failureKind`、`status?`、`code?`、`err`）且序列化全部日志不含 token/Authorization/请求体/完整 URL 查询；`ignoreNotFound:true` 对 404 正常 resolve 且不产生 warn；缺省/`false` 对 404 仍抛 `CloudControllerUnavailableError` 并记录告警；`startHarness` 非 2xx/4xx/5xx 保留元数据。 | 提案 §5.1.1/§8；T-845-CCL |
| `servers/agent-api/src/config/index.test.ts`（如无则新增，或并入既有 config 测试） | 新增/修改 | T-845-CFG1~3：缺省/空白 → `180000`；合法正整数（如 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS=90000`）→ 90000；`'abc'`/`'0'`/`'-1'`/小数回落 `180000`（使用 `vi.resetModules` + env stub 重新 import config）；不改变其他超时默认。 | 提案 §5.1.1/§6.2.1；PRD 功能点 1 |
| `servers/agent-api/src/services/cloud-host/orphan-cleanup.test.ts` | 新增 | T-845-ORPHAN1~10：`isUncertainStartHarnessFailure` 对 network/timeout/parse/http 5xx/未知错误为 true，对 config/http 4xx/`CloudControllerRequestError` 4xx 为 false；不确定失败按 `{hostId}` 调用 `listContainers` 并对每个结果调用 `destroyContainer(id, { ignoreNotFound: true })`；`foundCount=0` 时 `info` 汇总且无销毁调用/无 warn；404 视为成功不增加 failedCount；单容器销毁失败继续其他容器并输出一次 `warn` 含 counts/`err`，不抛出；list 失败有界重试后告警不抛出；有界重试次数/退避常量正确（注入 fake sleep 断言）；仅查询本次 `cloudHostId` 不触碰其他 hostId；日志字段脱敏不含凭据；调用失败不产生未处理拒绝。 | 提案 §5.1.5/§9.3；PRD 功能点 5；裁决 C2/C7 |
| `servers/agent-api/src/services/cloud-host-service.test.ts` | 修改 | ① 更新 `CloudControllerUnavailableError` mock 支持可选 `meta`（`failureKind`/`status`/`code`）并保持既有测试断言。② 新增 T-845-ORPHAN-L1~6：`startHarness` 抛 `CloudControllerUnavailableError({failureKind:'timeout'/'network'/'http',status:503})` 或未知错误 → 既有退款/回滚/存储释放完成后调度 `cleanupOrphanContainers`（注入 `scheduleBackground` 同步捕获）并仍抛 `control plane unavailable`；4xx（如 400 INVALID_HARNESS / 409 STORAGE_IN_USE）/`config` 失败 → 不调度清理；`billingClient.createCloudHostApiKey` 等前置失败 → 不调度清理；清理本身 reject/抛出不影响主失败/退款结果；`destroyContainer` 404 仍映射 control plane 且保持 STOPPING。③ 新增 T-845-CB1~6：active terminal 回调 CAS 前捕获 `previousContainerId` 并断言 `reconcileFromTerminal(STORAGE_ID, 'container-1')`（即使 CAS 返回文档 `containerId:null`）；未就绪 release / archiveSkipped detachToIdle / pending markArchiving 各分支保持不变；重复终态回调传当前容器标识（或 null 由回收器兜底）且不重复 CAS；无存储宿主不调用存储服务；CAS 返回 `containerId:null` 时仍传旧值。 | 提案 §5.1.2/§5.1.5/§8；T-845-ORPHAN/CB |
| `servers/agent-api/src/services/cloud-host-workload-service.test.ts` | 修改 | 更新既有 `fail` 断言为单步原子更新形式（`updateOne` 带 `$set.status/$set.error` 与 `arrayFilters`，不再断言整组 `steps` 覆写）；新增 T-845-RETRY1~5（CAS 单胜者/败者文案/不二次入队/保留 SUCCEEDED/SKIPPED 重置其余/不存在与非 FAILED 文案；模拟 `findOneAndUpdate` 返回 null 与更新后文档）；T-845-STEP1~4（`updateStep` 只调用单次 `updateOne` 且 `$set` 仅目标步骤字段、无 `findById`；`fail` 不覆盖 SUCCEEDED/SKIPPED、脱敏截断 512、保持 operation FAILED/error；无匹配步骤 no-op/仍更新操作状态）；T-845-POLL1~10（瞬态网络/超时/5xx/408/429/`CloudControllerUnavailableError`（非 config）允许退避重试；第 1~4 次连续瞬态成功恢复清零；第 5 次连续失败抛既有不可用语义；config/4xx 立即失败不重试；退避 1/2/4/8s 且按剩余预算截断、预算耗尽抛「等待工作负载执行超时」；`running.workloadName` 不变不调用 `updateStep`、变化只调用一次、切换名称再更新、终态成功/失败/超时语义保持；瞬时重试日志首次/耗尽低频字段）。 | 提案 §5.1.3/§5.1.4/§8；T-845-RETRY/STEP/POLL |
| `servers/agent-api/src/services/cloud-host-github-service.test.ts` | 修改 | 新增 T-845-GH1~8：`createOperation` 捕获 11000（索引名/keyPattern）映射「该云容器正在执行 Github 项目设置」且不泄露 E11000/不返回原始错误；非目标 11000 原样抛出；`retry` 非 FAILED → 「仅失败的操作可以重试」、不存在/非本人/宿主不可见 → `Operation not found`（mock `CloudHost.findOne` 返回 null 验证宿主可见性防御）；CAS `findOneAndUpdate` 过滤 `_id + status:'FAILED'`、`returnDocument:'after'`、单胜者入队；CAS null 抛「仅失败的操作可以重试」且不 `enqueue`；CAS 抛 11000 映射「该云容器正在执行 Github 项目设置」且保持原失败文档；保留 SUCCEEDED/SKIPPED 步骤重置其余；`setup-operation-retry-conflict` 日志字段（`opId`、`kind`、`reason`）。 | 提案 §5.1.3；PRD 功能点 3；裁决 C4/C5 |
| `servers/agent-api/src/migrations/050-cloud-host-setup-github-running-index.test.ts` | 新增 | T-845-IDX1~6（MongoMemoryServer）：导出名与常量固定索引名/键/partial/unique；模型 `schema.indexes()` 与迁移一条一致；既有 `{userId:1,createdAt:-1}` 与 `{controllerId:1,status:1}` 保留；预置同 controllerId 多条 RUNNING githubSetup（含不同 updatedAt 与 RUNNING/SUCCEEDED 步骤）执行迁移后仅保留最新一条（`updatedAt` 最大，平局按 `createdAt`/`_id`），其余 `FAILED` + error「操作已中断，请重试」+ RUNNING 步骤 FAILED，SUCCEEDED/SKIPPED 步骤不变；无冲突数据时不修改任何文档；重复执行幂等索引集合与文档不变；索引落库后直接尝试插入第二条 RUNNING githubSetup 报 11000，而不同控制器/installWorkload/非 RUNNING 可插入；预置默认名同键旧索引或同名不同选项时按 `ensureIndex` 替换；`autoIndex=false` 场景（不 init 模型索引）迁移后索引存在。 | 提案 §4.1/§5.1.3；裁决 C9；代码事实 F11/F12 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.test.ts` | 修改（回归） | 如 resolver mock 对 `retryCloudHostSetupOperation`/`setupCloudHostGithubProject` 的 service mock 或错误映射断言受影响则最小同步；确认既有错误文案透传（`Operation not found`/「仅失败的操作可以重试」/「该云容器正在执行 Github 项目设置」）与参数不变。 | 提案 §3.1/§3.3 |

#### 3.2.2 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 已有 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 配置与 `destroyTimeoutMs` 实现（`config/index.ts:45`、`cloud-controller-client.ts:198`），行为对齐参照，不改代码/契约；不涉及 `cloud_host_setup_operations` 索引。 |
| `servers/controller-api` | 零改动 | 不涉及云容器销毁客户端、设置操作单或工作负载轮询；无新接口。 |
| `servers/cloud-controller` | 零改动 | 复用既有 `DELETE /internal/containers/:id`（404 NOT_FOUND、终态幂等 200）、`GET /internal/containers?hostId=...` 过滤与 `GET /internal/containers/:id/workload-logs`；不修改销毁预算/优雅停机/删除 Job 重试/容器状态机/归档逻辑。 |
| `packages/agent-controller`（agent-gear） | 零改动 | 不涉及云容器销毁/终态存储/设置操作单/轮询客户端逻辑；无协议变化。 |

### 3.3 frontend

#### 3.3.1 agent-web

零代码改动。理由：`contracts/cloud-host.graphql` 无变更，前端查询/生成物无需更新；PRD 明确不新增/删减页面、字段、文案与交互（停止操作等待上限由后端配置决定；设置重试与安装进度展示行为自动受益）。回归命令：

```bash
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
```

（如实现阶段发现确需调整 GraphQL 文档/生成物，必须先改契约并说明原因；本计划审计结论为零改动。）

#### 3.3.2 admin-web

零改动：管理后台不消费云容器停止/设置操作/轮询行为，契约无变更，无生成物变化；执行 `pnpm --dir apps/admin-web run build` 与既有回归即可。

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/migrations/050-cloud-host-setup-github-running-index.ts` + `050-...test.ts` | 新增 | 幂等迁移（存量冲突收敛 + 固定名部分唯一索引），见 §3.2.1 / §6；日志 `component: 'migration/050-cloud-host-setup-github-running-index'`，禁止 `console`。 |
| `servers/agent-api/src/index.ts` | 修改 | 启动迁移 base 列表注册 `050`（位于 `049` 之后）。 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 `cloudControllerDestroyTimeoutMs`（`CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS`，默认 180000，非法/缺失回落）。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 不新增服务/端口/Data Volume/镜像；`agent-api` 未显式注入该 env 时使用代码默认 180000；如需按环境调优可在部署配置注入 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS`，不要求重新 `aspire publish`。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增字段字典/脱敏规则/频道；`destroy-container-failed`、`start-harness-orphan-cleanup`、`poll-batch-transient-retry`、`setup-operation-retry-conflict` 仅复用既有 pino 字段（`component`/`err`/`durationMs` 等）与 `logger.child` / 原生签名；禁止手改 vendor 副本。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；仅 `agent-api` 需发布；迁移 050 随启动自动执行；无 Secret 变更。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261222-fix-cloud-host-destroy-timeout-and-setup-race.md` | 新增（本文件） | 本实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261222-fix-cloud-host-destroy-timeout-and-setup-race-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race-support.ts` | 新增 | 本套件夹具/helper：复用 `createFrontUser`/`fundFrontUser`/`personalGlobalWorkspaceId`/`gql`/`gqlRaw`/`gqlError`/`waitFor`/`startMockServer` 与既有 `cloud-host-callback.test.ts`/`cloud-host-workload.test.ts` 的 seed/回调/容器样板；新增 `seedCloudHostFixture`（可指定 status/containerId/storageId/readyAt/githubAccountId）、`seedCloudSetupOperation`（kind/status/controllerId/hostId/containerId/steps 等）、`seedCloudStorageFixture`、`seedCloudContainerFixture`（cloud-controller 只读镜像，含 `storageArchiveStatus`/`storageArchiveId` 等）、`createInternalContainer`/`deleteInternalContainer`（cloud-controller `POST/DELETE /internal/containers`）、`postAgentInternal`（ready/terminal 回调）、`readIndexes`、`readMigrationLedger`、`cleanupFixtures`。 |
| `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts` | 新增 | 按独立 API spec 落地 `API-CHDS1~12`；不得以修改既有用例替代。 |
| 既有 API 回归（`tests/api/src/agent-api/cloud-host.test.ts`、`cloud-host-callback.test.ts`、`cloud-host-workload.test.ts`、`workspace.test.ts`、`tests/api/src/cloud-controller/internal-api.test.ts`、`cloud-storage.test.ts` 等） | 修改（仅必要回归同步） | 不改变既有断言语义；如因新索引/新错误映射/日志产生基线差异，先复核是否符合本需求预期再最小同步。 |
| 后端全量单测与构建/lint | 无新增文件（执行） | `pnpm --dir servers/agent-api test`、`pnpm --dir servers/agent-api run build`、`pnpm --dir servers/agent-api run lint`；`no-console` 守卫、契约守卫、迁移测试全绿。 |
| 前端回归 | 零新增测试 | 执行 L1 `graphql:check`/`build` 与既有 L2 `test:unit`/`test:browser`；无 UI 变更不新增组件测试。 |
| 领域模型与 PRD 文档 | 修改 | `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md` 补齐 `CloudHostSetupOperation` 既有索引 `{ userId: 1, createdAt: -1 }` 并明确迁移编号 050；`docs/product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md` 修正第 146 行「长期成瘾占用」→「长期滞留占用」并澄清流程 1 中存储收尾由终态收尾联动完成（文字校正，不改变需求口径）。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **配置与客户端切片**：先写 config 解析与 `CloudControllerClient` 测试（独立 180s/其他 30s、失败分类元数据、脱敏 `destroy-container-failed`、`ignoreNotFound` 404 成功且无告警），再实现 `config/index.ts` 与 `cloud-controller-client.ts`；最后重构 `requestCore` 参数化保持既有详细/不可用策略测试全绿。
2. **孤儿清理切片**：先写 `orphan-cleanup.test.ts`（不确定失败判定、hostId 范围、有界重试、404 成功、零结果静默、失败只告警、日志脱敏）与 `cloud-host-service.test.ts` 生命周期接入用例（注入 `scheduleBackground` 同步调度），再实现 `orphan-cleanup.ts`、`shared.ts` 注入点与 `lifecycle.ts` 接入。
3. **终态快照切片**：先写 `cloud-host-service.test.ts` 回调用例（active CAS 后 `reconcileFromTerminal(storageId, 'container-1')`、CAS 返回 `containerId:null` 仍传旧值、各分支与重复回调幂等），再改 `callbacks.ts` 的 `previousContainerId` 捕获与签名传递。
4. **设置操作模型/迁移切片**：先写 `050-...test.ts`（导出常量、模型声明一致、冲突收敛保留最新、步骤 RUNNING→FAILED、幂等、无冲突不改数据、唯一约束行为、默认名替换、既有索引保留）与注册检查，再改模型、新增迁移、注册 `index.ts`。
5. **原子重试与单步更新切片**：先写 workload/github service 测试（并发 CAS 单胜者、失败方文案与不入队、步骤保留/重置、11000 映射、宿主可见性、`updateStep`/`fail` 单次定位更新且不覆写其他步骤），再改两个 service。
6. **轮询容错与减写切片**：先写 `pollBatch` 测试（瞬态分类、最多 4 次退避 1/2/4/8s、成功清零、第 5 次失败、配置/4xx 立即失败、超时截断、名称不变零写库/变化写一次、日志降频），再实现 `pollBatch` 与 helper。
7. **L3 API 切片**：按独立 API spec 落 `tests/api` 套件（先按 spec 写用例；启动 Aspire 后将 RED 失败按真实缺陷修复实现，不放宽断言）；串行跑新增与既有 API 回归。
8. **L4/前端收口**：执行前端 L1/L2 回归与云容器/云存储/工作负载 E2E 精选回归（API 与 E2E 禁止并行同一套服务）；跑全量后端单测/构建/lint 与 `no-console` 守卫。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `40-云资源与Harness`（CloudHost / CloudStorage） | 云容器销毁独立长超时与失败可观测由 `CloudControllerClient` 边界承接；终态回调在聚合状态迁移前快照 `containerId` 并显式驱动存储收尾；创建失败回滚后基于本次 `hostId` 做 best-effort 云容器补偿，不改变 CloudHost/CloudStorage 状态机。 | `CloudHost`/`CloudStorage` 聚合归属与状态机不变；`handleTerminalLocked` 仍以 Mongo CAS 为最终正确性边界；存储收尾规则以 `CloudStorageService` 既有契约为准；孤儿清理仅针对本次新建 `cloudHostId`，不跨用户/租户扫描；错误与告警脱敏。 |
| `40-云资源与Harness`（CloudHostSetupOperation） | 设置操作单以单文档原子 CAS（`FAILED→RUNNING`）裁决重试唯一性；`cloud_host_setup_github_running` 部分唯一索引作为 GitHub 设置运行中互斥最终边界；步骤更新按 key 单步定位原子更新；轮询瞬态容错与名称变化减写保持操作单状态机与错误语义。 | 操作单状态机（`RUNNING/SUCCEEDED/FAILED`）与步骤状态枚举不变；同控制器同 kind 运行中约束只作互斥、不作授权；`actorFilter` + 宿主可见性校验（含 `githubService.retry` 纵深防御）不得放宽；CAS/位置更新不绕过 tenant-scope；迁移幂等兼容滚动发布。 |
| `30-控制器`（cloud-controller 内部接口消费） | 复用既有内部 REST `DELETE /internal/containers/:id`、`GET /internal/containers?hostId=...`、`GET /internal/containers/:id/workload-logs`；仅客户端超时/失败分类/日志与重试策略变化。 | 不改内部 REST 契约与容器状态机；`INTERNAL_API_TOKEN` 鉴权不变；不把 404 当成功扩散到非清理路径；告警不输出 token/headers/body。 |
| `50-会话与交互` / `80-计费与计量` / 其它上下文与子项目 | 仅复用既有只读关系与既有副作用：终态结束会话/退款/撤销 Key 顺序不变；创建失败退款与回滚结果不变。 | 不修改 Session/计费/退款/权限模型与接口；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller`/前端零改动；无新增事件/频道/错误码。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:check` + `tsc`/`build`）、L2 前端 unit/browser（本次零 UI 改动仅回归）、L3 后端 API 集成（独立 spec `20261222-fix-cloud-host-destroy-timeout-and-setup-race-api-spec.md`，落地 `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts`）、L4 精简 E2E（既有云容器/云存储/工作负载黄金路径回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 契约双写守卫 | 现有 `CloudHost` 类型/Query/Mutation 与 `contracts/cloud-host.graphql` 逐字段一致（零变更回归） | `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas/cloud-host.test.ts` |
| 后端 unit | 销毁超时配置 | T-845-CFG1~3：默认/合法值/非法值回落 180000；其他超时不受影响 | `servers/agent-api/src/config/index.test.ts` | `pnpm --dir servers/agent-api test -- run src/config/index.test.ts` |
| 后端 unit | 云控制器客户端 | T-845-CCL1~10：独立 180s 与其余 30s；失败分类元数据（config/network/timeout/http/parse）；脱敏结构化告警字段且不含 token/headers/body；`ignoreNotFound` 404 成功无告警、默认仍失败；`startHarness` 保留元数据 | `servers/agent-api/src/services/cloud-controller-client.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-controller-client.test.ts` |
| 后端 unit | 孤儿清理模块 | T-845-ORPHAN1~10：不确定失败判定；hostId 范围；有界重试；404 成功；零结果静默；失败仅 warn 不抛；计数与脱敏字段 | `servers/agent-api/src/services/cloud-host/orphan-cleanup.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host/orphan-cleanup.test.ts` |
| 后端 unit | 云容器生命周期与终态 | T-845-ORPHAN-L1~6 + T-845-CB1~6：回滚退款后 best-effort 清理调度；4xx/config/前置失败不清理；清理失败不影响主错误；终态 CAS 前捕获 `previousContainerId` 并传递各分支；重复回调幂等；无存储宿主回归 | `servers/agent-api/src/services/cloud-host-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-service.test.ts` |
| 后端 unit | 工作负载安装/轮询/单步更新 | T-845-RETRY1~5 + T-845-STEP1~4 + T-845-POLL1~10：CAS 单胜者与败者文案；保留成功/跳过步骤；`updateStep`/`fail` 单步原子定位且不覆写其他步骤；瞬态分类/4 次退避/成功清零/第 5 次失败/配置与 4xx 立即失败/总超时截断；名称变化减写；终态语义与日志降频 | `servers/agent-api/src/services/cloud-host-workload-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-workload-service.test.ts` |
| 后端 unit | GitHub 设置并发与冲突 | T-845-GH1~8：创建/重试 11000 映射既有文案；`retry` 宿主可见性校验；CAS 单胜者仅入队一次；败者/非失败文案；步骤保留/重置；冲突日志字段 | `servers/agent-api/src/services/cloud-host-github-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/cloud-host-github-service.test.ts` |
| 后端 unit | 模型索引与迁移 050 | T-845-IDX1~6：固定名/键/partial/unique 模型与迁移一致；存量冲突收敛（保留最新、其余 FAILED+RUNNING 步骤 FAILED）；无冲突不改数据；幂等；唯一约束行为；默认名替换；既有索引保留；迁移账本 | `servers/agent-api/src/migrations/050-cloud-host-setup-github-running-index.test.ts` | `pnpm --dir servers/agent-api test -- run src/migrations/050-cloud-host-setup-github-running-index.test.ts` |
| 后端 unit | 全量回归与守卫 | 既有 agent-api 单测全部通过；`no-console` 守卫（含 migrations）；契约守卫；构建与 lint | `servers/agent-api/src/**/*.test.ts` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api run lint` |
| 前端 L1 | 静态契约/构建 | 契约零改动，`graphql:check` 与 `build`（`tsc -b`）通过；生成物无漂移 | `apps/agent-web/src/graphql/generated/*` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 | 既有回归 | 云容器列表/设置/创建对话框相关既有 unit/browser 测试保持通过（无新增 UI 断言） | `apps/agent-web/src/**/*.test.tsx` | `pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser` |
| 前端 admin | 构建回归 | 管理后台构建通过（零改动） | `apps/admin-web/**` | `pnpm --dir apps/admin-web run build` |
| L3 API 集成 | 端到端可观察行为 | 独立 spec `API-CHDS1~12`：停止成功/销毁 404 失败保持 STOPPING；终态存储对账使用 CAS 前 containerId 且重复幂等/无存储回归；并发重试单胜者与步骤保留；GitHub 设置同容器并发互斥与冲突文案；跨用户/工作区越界；部分唯一索引形态与迁移账本；单步失败不覆盖 SKIPPED；内部接口 GET hostId/DELETE 404 幂等；既有错误文案与字段兼容 | `tests/api/src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts` + `-support.ts` | `pnpm --dir tests/api test -- run src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts` |
| L3 API 回归 | 既有套件 | `cloud-host.test.ts`、`cloud-host-callback.test.ts`、`cloud-host-workload.test.ts`、`cloud-storage*.test.ts`、`workspace.test.ts`、`tests/api/src/cloud-controller/internal-api.test.ts` 保持通过 | `tests/api/src/**` | `pnpm --dir tests/api test`（串行） |
| L4 E2E | 跨服务黄金路径回归 | 既有云容器/云存储/工作负载核心路径与 `@smoke` 通过；无新增 UI 穷举用例（本次零 UI 变更） | `tests/e2e/src/cloud-host*.spec.ts`、`cloud-storage*.spec.ts`、工作负载相关 spec | `pnpm --dir tests/e2e run test:smoke` 与相关 spec（与 API 串行，禁止并行） |

### 5.1 独立 API spec 覆盖映射摘要

| 计划模块 | API spec 用例 |
|---|---|
| 销毁超时/失败路径与停止状态机 | API-CHDS1、2、11、12（超时 180s 配置、耗时测量与脱敏告警字段由 T-845-CFG/CCL unit 覆盖） |
| 终态 `previousContainerId` 与存储对账幂等 | API-CHDS3、4 |
| 重试原子 CAS、步骤保留/重置、GitHub 唯一冲突与宿主越界 | API-CHDS5、6、7、8、10、12 |
| 部分唯一索引运行期形态、DB 约束与迁移账本 | API-CHDS9（迁移存量冲突收敛幂等由 T-845-IDX unit 覆盖） |
| 孤儿清理与轮询瞬态重试/减写 | 不在 API spec：分别由 T-845-ORPHAN/ORPHAN-L 与 T-845-POLL unit 精确断言；API-CHDS11 回归内部接口基础能力 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型变更

仅 `cloud_host_setup_operations` 新增索引，无字段增删改：

| 索引名 | 键 | 选项 | 说明 |
|---|---|---|---|
| `cloud_host_setup_github_running`（新增） | `{ controllerId: 1, kind: 1 }` | `unique: true`，`partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' }` | 同一控制器同时至多一条 RUNNING 的 GitHub 设置；`installWorkload` 与非 `RUNNING` 行不受约束。 |
| 既有 `{ controllerId: 1, status: 1 }` | — | 普通 | 保留。 |
| 既有 `{ userId: 1, createdAt: -1 }` | — | 普通 | 保留（领域模型文档同步补齐）。 |

`cloudhosts`、`cloudstorages`、`cloudcontainers` 等无结构/索引变更；`CloudHost.containerId` 终态置空语义不变，仅终态副作用改用 CAS 前快照。

### 6.2 迁移 050 执行顺序（生产 `autoIndex=false` / 滚动发布）

1. **编号与注册**：迁移文件 `servers/agent-api/src/migrations/050-cloud-host-setup-github-running-index.ts`，`name = '050-cloud-host-setup-github-running-index'`（049 已占用、048 保留给 #482）；在 `src/index.ts` base 迁移列表 `049` 之后注册。启动时 `runMigrations` 通过 Mongo 迁移账本与锁保证单实例执行。
2. **预检查（部署前可选，只读）**：对 `cloud_host_setup_operations` 按 `{ controllerId, kind:'githubSetup', status:'RUNNING' }` 分组检查是否存在 count>1；确认无同名/同键冲突索引（如存在手工索引按 `ensureIndex` 规则处理/暴露）。
3. **存量冲突收敛（先于建索引）**：迁移 `run()` 在 db 未就绪时 `warn` 跳过；按控制器分组找出多条 `RUNNING githubSetup`，每组按 `updatedAt` 降序、`createdAt` 降序、`_id` 降序保留最新一条；其余记录置 `status: 'FAILED'`、`error: '操作已中断，请重试'`，并把其中仍为 `RUNNING` 的步骤置 `FAILED`（保留 `SUCCEEDED`/`SKIPPED` 及其他详情），逐条幂等执行；输出收敛数量 `info` 日志。无冲突时零数据写入。
4. **幂等建索引**：调用 `ensureIndex(collection, { controllerId: 1, kind: 1 }, { name: 'cloud_host_setup_github_running', unique: true, partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' } })`；索引完全一致则跳过；同名不同定义或默认名同键索引按既有 `index-utils` 替换；非默认名冲突暴露由运维处理。模型声明使用同一名称/键/partial 条件，dev `autoIndex=true` 与迁移幂等兼容。
5. **重复执行/滚动发布**：迁移账本记录后重启跳过；手工调用迁移 `run()` 再次执行仍幂等（冲突已被收敛，索引已存在跳过）。新实例完成 11000 友好映射；旧实例在索引建立后也受唯一约束保护（极低概率并发下可能透出原始 E11000，属已知滚动窗口风险，升级完成即恢复既有文案）。
6. **回滚顺序**：回滚 `agent-api` 镜像即可；**默认保留该部分唯一索引**（对旧代码数据安全，仅阻止重建立重复运行记录）；若确需彻底恢复旧行为，须在新镜像已切换后手工 `dropIndex('cloud_host_setup_github_running')` 并删除迁移账本中 `name:'050-cloud-host-setup-github-running-index'` 记录（否则下次部署不会重建索引）；已收敛的 `FAILED` 记录不回滚（数据安全、用户可手动重试）。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**：确认目标环境 `agent-api` 当前版本与迁移账本（是否已执行到 049）；可选只读查询统计 `cloud_host_setup_operations` 重复 RUNNING githubSetup 数量；确认 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 如需调优已在部署配置准备（未设置则默认 180000）；无需前端/其它服务发布，无需改 Secret/manifest。
2. **部署 `agent-api`**：发布包含本次改动的 `agent-api` 镜像。启动日志确认迁移 `050-cloud-host-setup-github-running-index` 执行完成（`migration completed`）且无 `migration failed`；如存量冲突数量 >0 查看收敛 `info` 日志。
3. **部署后核验**：
   - MongoDB 校验 `cloud_host_setup_operations` 索引存在 `cloud_host_setup_github_running`（key `{controllerId:1,kind:1}`、unique、partialFilterExpression `{kind:'githubSetup',status:'RUNNING'}`），且既有 `{userId:1,createdAt:-1}` 与 `{controllerId:1,status:1}` 仍在。
   - 功能冒烟：停止一台较慢云容器等待 >30s 正常完成；停止失败时用户文案仍为既有「控制面不可用」且云容器保持 `STOPPING`；终态回调后云存储归档/释放结果正确；并发重试/并发 GitHub 设置得到单胜者与既有明确提示；安装进度轮询稳定；创建失败回滚退款行为不变。
   - 日志核验：`destroy-container-failed` 告警包含 `containerId`/`durationMs`/`failureKind` 等业务字段且不含任何 token/Authorization/请求体；`start-harness-orphan-cleanup`、`poll-batch-transient-retry`、`setup-operation-retry-conflict` 字段符合脱敏规范。
4. **观察窗口**：观察至少一个业务高峰周期，确认销毁失败告警量、重试冲突分布、轮询重试/耗尽与孤儿清理告警均符合预期，无 5xx/状态机异常回归。

### 7.2 回滚方案

- 触发条件：迁移失败导致启动异常；`cloud_host_setup_operations` 唯一索引异常阻断 GitHub 设置；停止/终态/重试路径出现不可接受的回归。
- 回滚动作：仅回滚 `agent-api` 镜像到上一版本；前端/其它服务未变更无需回滚；索引与已收敛数据默认保留（旧版本可正常读写；唯一索引仍阻止重复 RUNNING 记录；极低概率旧版本并发创建/重试冲突可能透出原始 E11000，如确认需完整恢复旧行为，按 §6.2 第 6 步先切换镜像再删除索引并清理迁移账本记录）。
- 数据修复：已收敛为 `FAILED`「操作已中断，请重试」的存量冲突记录无需回滚（用户可重试）；如误收敛需人工按备份/日志评估恢复，不在自动回滚中执行。

### 7.3 监控与告警

| 事件 / 指标 | 级别 | 建议告警 / 看板 |
|---|---|---|
| `destroy-container-failed` | warn | 按 `component=cloud-controller-client` 与 `failureKind` 聚合计数；5 分钟内失败数超过阈值告警；排查 `status`/`code` 与 `durationMs`；确认无敏感字段。 |
| `start-harness-orphan-cleanup`（有 `failedCount>0` / list 失败） | warn | 按 `cloudHostId` 可追踪；短时多次告警提示 `cloud-controller` 不可用或清理失败；`info` 汇总用于核对清理数量。 |
| `poll-batch-transient-retry`（耗尽 / 连续重试） | warn | 关注耗尽次数与 `attempt=4`；持续上升提示云端控制面/网络异常；重试/恢复日志控制频次避免噪音。 |
| `setup-operation-retry-conflict` | info/warn | 按 `kind`/`reason`（concurrent_cas/duplicate_running）统计；异常飙升提示客户端重复提交或前端/入口并发问题。 |
| 既有 `operation-failed` / `control plane unavailable` | warn/error | 与基线对比，确保失败语义/错误文案未变；结合 HTTP 5xx/4xx 告警观察。 |

### 7.4 环境变量清单

| 环境变量 | 服务 | 默认值 | 变更 / 说明 |
|---|---|---|---|
| `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` | `agent-api` | `180000` | **新增读取**；正整数，缺失/非法（NaN/≤0/小数？解析用 `toPositiveInt` 非严格，非法回落 180000；仅作用于 `destroyContainer`），与 `admin-api` 同名配置对齐；部署不注入即用默认值。 |
| `INTERNAL_API_TOKEN` | `agent-api` / `cloud-controller` / `admin-api` | 必填（既有） | 不变；内部 REST Bearer 鉴权，日志绝不输出。 |
| `MONGODB_URI` | `agent-api` | 既有 | 不变；迁移 050 与模型读取使用。 |
| `CLOUD_HOST_SETUP_STEP_TIMEOUT_MS` | `agent-api` | `600000` | 不变；约束 `pollBatch` 总等待与退避预算。 |
| `CLOUD_HOST_SETUP_STALE_MS` | `agent-api` | `1800000` | 不变；操作单陈旧标记口径不变。 |
| `CLOUD_CONTROLLER_URL` | `agent-api` | 既有 | 不变；销毁/list/destroy 清理均复用。 |
| 其他 `HARNESS_ENABLED` / `CLOUD_STORAGE_ENABLED` / `LOG_LEVEL` / `OTEL_*` | 各服务 | 既有 | 不变。 |

> 不新增 Secret、端口、数据库连接或第三方依赖；不修改 `aspire/AgentGear.AppHost` 与 `aspire/manifest`（如需在部署层显式配置该 env，可在部署配置追加同名变量，代码默认行为不变）。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前主分支 `eedc1548` 为准）

| # | 事实 | 位置 / 证据 | 对计划的影响 |
|---|---|---|---|
| F1 | `agent-api` 尚无 `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 解析；`admin-api` 已存在同名配置与默认 180s。 | `servers/agent-api/src/config/index.ts`；`servers/admin-api/src/config/index.ts:45`；`servers/admin-api/src/services/cloud-controller-client.ts:54-199` | 新增 `config.cloudControllerDestroyTimeoutMs`，默认 180000；仅销毁使用。 |
| F2 | `CloudControllerClient` 全局固定 30s 超时（`DEFAULT_TIMEOUT_MS=30_000`），`requestCore` 对网络/超时/非 2xx/解析失败在 `unavailable` 策略下统一抛无元数据的 `CloudControllerUnavailableError`。 | `servers/agent-api/src/services/cloud-controller-client.ts:188-254` | 需按次超时、保留 failureKind/status/code 元数据；既有错误类型不变。 |
| F3 | `destroyContainer` 走 `unavailable` 策略且无独立超时/日志；`cloud-controller` `DELETE /internal/containers/:id` 未知容器返回 404 `NOT_FOUND`，终态容器重复删除返回 200。 | `cloud-controller-client.ts:323-336`；`servers/cloud-controller/src/routes/internal-api.ts:1372-1411`；`tests/api/src/cloud-controller/internal-api.test.ts` T-IC4 | 新增 `ignoreNotFound` 仅孤儿清理使用；正常停止 404 仍失败；客户端失败日志统一在 destroyContainer 记录。 |
| F4 | `handleTerminalLocked` 的 active CAS `$set.containerId=null`，随后 `syncStorageOnTerminal(current, ...)` 从 `current.containerId` 取值（恒为 null）。 | `servers/agent-api/src/services/cloud-host/callbacks.ts:133-150,186-221` | CAS 前捕获 `previousContainerId` 并显式传参。 |
| F5 | `stopLocked` 销毁成功后立即 CAS `STOPPED` + `containerId: null`；终端回调随后进入已终止幂等分支；存储 reconciler 在 `containerId` 为空时回退 `CloudStorage.lastContainerId`。 | `lifecycle.ts:686-699`；`callbacks.ts:120-131`；`cloud-storage/reconciler.ts:18-25` | 裁决 C3：保持 `stopLocked` 现状，不扩范围；重复终态回调沿用兜底。 |
| F6 | `retryInstall` 与 `CloudHostGithubService.retry` 均为先读状态再无条件 `updateOne` + 二次 `findById`；GitHub 创建使用进程内 `KeyedMutex` + `findOne` 预查询；`github retry` 仅有操作单 `actorFilter` 未见宿主可见性校验。 | `cloud-host-workload-service.ts:285-311`；`cloud-host-github-service.ts:147-225` | 改为 `findOneAndUpdate` CAS（`_id + status:'FAILED' + actorFilter`），仅胜者入队；GitHub retry 补宿主可见性；捕获 11000 映射文案。 |
| F7 | `updateStep` / `fail` 读取整组 `steps` 后映射并 `$set: { steps }` 整数组覆写；`fail` 先 `findById` 再 update。 | `cloud-host-workload-service.ts:436-463` | 改为单位置操作符/`arrayFilters` 单步原子更新；失败收尾保留 SUCCEEDED/SKIPPED。 |
| F8 | `pollBatch` 直接 `await getWorkloadLogs`，任何异常立即抛；每轮有 `running` 即调用 `updateStep` 写 detail；循环末尾才检查 `deadline`。 | `cloud-host-workload-service.ts:403-434` | 增加瞬态分类、最多 4 次退避重试与预算截断、名称比较减写；日志降频。 |
| F9 | `createLocked` 调用 `startHarness` 处 `.catch(() => { throw new CloudControllerUnavailableError(); })` 抹平失败差异；失败回滚分支无孤儿容器清理。 | `lifecycle.ts:343-376,409-448` | 保留失败元数据；仅实际 `startHarness` 抛错且结果不确定时调度清理；前置步骤失败不触发。 |
| F10 | 客户端 `listContainers({hostId})` 已存在；`cloud-controller` `GET /internal/containers` 支持 `hostId`/`userId` 过滤。 | `cloud-controller-client.ts:315-321`；`internal-api.ts:840-858` | 清理直接复用，无契约/云端改动。 |
| F11 | `CloudHostSetupOperation` 现仅声明 `userId` 字段索引、`{userId:1,createdAt:-1}`、`{controllerId:1,status:1}`，无部分唯一索引；仅挂 `applyTenantScope` 无 workspace-scope；领域模型文档漏列 `{userId:1,createdAt:-1}`。 | `models/cloud-host-setup-operation.ts:35-65`；领域模型 `40-云资源与Harness/01-聚合与实体.md:210-229` | 新增 `cloud_host_setup_github_running` 声明与迁移 050；补齐领域模型既有索引；service 层补宿主可见性防御。 |
| F12 | 迁移 runner 按账本跳已执行迁移；`index.ts` base 列表当前到 `049`，`048` 无文件（保留 #482）。 | `migrations/runner.ts:28-57`；`servers/agent-api/src/index.ts:79,258-300`；`migrations/049-...ts` | 新迁移编号 `050`，注册在 049 之后。 |
| F13 | `cloud-host-workload` 已有 child logger；`cloud-host` 运行时已有 child logger；`cloud-host-github` 部分告警直接使用 rootLogger。 | `cloud-host-workload-service.ts:118`；`cloud-host/shared.ts:222-224`；`cloud-host-github-service.ts:416` | github 服务统一 child logger `component: 'cloud-host-github'`；客户端 client 日志 `component: 'cloud-controller-client'`。 |
| F14 | 既有单测 mock `CloudControllerUnavailableError` 为空类且 `T-CH-B3` 等以普通 `Error('boom')` 模拟 `startHarness` 失败并期望 `control plane unavailable`；既有 `fail` 测试断言 `$set.steps` 数组。 | `cloud-host-service.test.ts:73-77,715-728,812-834`；`cloud-host-workload-service.test.ts:394-447` | 单测需同步更新 mock 与断言；实现保持用户侧错误文案不变。 |

### 8.2 计划期裁决（响应上游审核非阻断建议）

| 编号 | 上游待确认事项 | 计划期裁决 |
|---|---|---|
| C1 | 孤儿清理调用 `destroyContainer` 遇 404 的处理口径 | **采纳**：`destroyContainer` 增加可选 `ignoreNotFound?: boolean`（内部 TS 选项，不改 REST）；仅孤儿清理传 `true`：404 视为成功、不计失败、不输出 `destroy-container-failed` 告警；`stopCloudHost` 等既有路径缺省 `false`，404 仍抛 `CloudControllerUnavailableError` 并记录告警。 |
| C2 | `startHarness` 失败分类透传，避免前置异常/确定性 4xx 误触发清理 | **采纳**：`CloudControllerUnavailableError`/`CloudControllerRequestError` 保留 `failureKind`/`status`/`code`；`lifecycle.ts` 不再吞噬元数据；仅 `startHarness` 调用实际失败且 `isUncertainStartHarnessFailure(err)` 为 true 时触发清理；前置步骤失败（如模型 Key 创建）不触发；确定性 4xx（如 400 INVALID_HARNESS/409 STORAGE_IN_USE）与配置缺失跳过清理、无多余告警/销毁调用。 |
| C3 | `stopLocked` 先于 `handleTerminalLocked` 完成时 `containerId` 已置空边界 | **确认保持现状**：不修改 `stopLocked`；重复终态回调走已有幂等分支，存储对账依赖 `CloudStorage.lastContainerId` 兜底（`reconciler.ts:18-25`）；仅在 PRD 流程 1 连线文案澄清「存储归档/释放由终态收尾联动完成」，不改变状态机与需求口径。 |
| C4 | `CloudHostGithubService.retry` 宿主工作区可见性防御纵深 | **采纳**：`github.retry` 增加与 `retryInstall` 一致的 `CloudHost.findOne({ _id: op.hostId, ...actorFilter(userId) })` 宿主可见性校验，缺失统一 `Operation not found`；GraphQL resolver 既有前置校验保留，不改变对外文案。 |
| C5 | 文档笔误与索引清单补齐 | **采纳**：修正 PRD 第 146 行「长期成瘾占用」→「长期滞留占用」并微调流程 1 连线文案；领域模型 `01-聚合与实体.md` 补齐 `CloudHostSetupOperation` 既有索引 `{ userId: 1, createdAt: -1 }` 与迁移 050 口径；不弱化 PRD 中必要的可观测错误边界表述。 |
| C6 | `pollBatch` 瞬态重试口径 | **明确**：允许最多 4 次**连续瞬态失败**（每次失败后按 1s/2s/4s/8s 退避再查询；第 5 次连续失败立即失败），任意成功响应立即清零；退避受 `stepTimeoutMs` 剩余时间截断，剩余 ≤0 抛「等待工作负载执行超时」；配置缺失 `failureKind='config'` 不重试；非瞬态 4xx 立即失败；错误语义沿用既有控制面不可用/可读文案。 |
| C7 | 孤儿清理执行编排 | **明确**：新增 `orphan-cleanup.ts` 深模块；默认通过 `scheduleBackground` detached 执行（不阻塞/不拉长创建失败响应），有界尝试（list 与单容器 destroy 各最多 2 次、退避 500ms，404 视为成功）；`foundCount=0` 静默 `info`；任何失败仅汇总 `warn` 且不抛；测试可注入调度器与 sleep 实现确定性。 |
| C8 | `updateStep` / `fail` 单步更新实现方式 | **明确**：`updateStep` 使用 `{ _id, 'steps.key': key }` + `$set steps.$.status/detail`；`fail` 使用 `$set` 操作单 `status/error` + `arrayFilters` 更新 `steps.$[step]`（条件 `step.key=stepKey` 且 `step.status ∉ {SUCCEEDED, SKIPPED}`），单次 `updateOne` 完成；不引入版本字段、不整组覆写、无匹配步骤时操作单仍置失败。 |
| C9 | 迁移 050 存量冲突收敛规则 | **明确**：按 `controllerId` 分组（`kind:'githubSetup', status:'RUNNING'`），每组保留 `updatedAt desc, createdAt desc, _id desc` 第一条，其余置 `FAILED` + `error='操作已中断，请重试'` + RUNNING 步骤置 `FAILED`（保留 SUCCEEDED/SKIPPED/detail）；再调用既有 `ensureIndex`；重复执行幂等；无冲突零数据写入。 |
| C10 | 日志组件与脱敏命名 | **明确**：`cloud-controller-client`（`destroy-container-failed`）、`cloud-host`（`start-harness-orphan-cleanup`）、`cloud-host-workload`（`poll-batch-transient-retry`）、`cloud-host-github`（`setup-operation-retry-conflict`）；统一 `logger.child({ component })` 与 pino 原生 `logger.<level>(obj, msg)`，错误进 `err`，不输出 token/headers/body/URL 查询；不新增共享观测模块字段字典，保持 `contracts/observability.md` 零改动。 |

## 9. 验收 checklist

### 9.1 后端与契约

- [ ] `agent-api` `CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS` 缺省/非法回落 `180000`，合法值生效；仅 `destroyContainer` 使用 180s 独立超时，其他内部请求仍 30s（T-845-CFG/CCL）。
- [ ] 销毁失败（配置缺失/网络/超时/非 2xx/解析）保持既有 `CloudControllerUnavailableError` 与用户侧「控制面不可用」映射，记录脱敏 `destroy-container-failed` 告警且无 token/headers/body（T-845-CCL、API-CHDS2）。
- [ ] `ignoreNotFound:true` 404 视为成功且无告警；普通 `stopCloudHost` 404 仍失败并保持 `STOPPING`（T-845-CCL、API-CHDS2）。
- [ ] `handleTerminalLocked` CAS 前捕获 `previousContainerId` 并显式传给 `syncStorageOnTerminal`；终止存储对账使用销毁前容器标识；重复回调幂等、无存储宿主回归（T-845-CB、API-CHDS3/4）。
- [ ] `retryInstall` / `retry` 使用 `FAILED → RUNNING` 原子 CAS，returnDocument after，仅胜者入队；并发败者返回「仅失败的操作可以重试」且不覆盖赢家；保留 SUCCEEDED/SKIPPED 步骤并同次迁移重置其余（T-845-RETRY、API-CHDS5/6）。
- [ ] 模型声明与迁移 050 一致创建 `cloud_host_setup_github_running` 部分唯一索引（`{controllerId:1,kind:1}` unique partial `{kind:'githubSetup',status:'RUNNING'}`），存量冲突收敛幂等、无冲突不改数据、兼容 `autoIndex=false`、既有索引保留（T-845-IDX、API-CHDS9）。
- [ ] GitHub 设置创建/重试唯一冲突映射「该云容器正在执行 Github 项目设置」不泄露 11000；`retry` 补齐宿主可见性校验；跨用户/工作区返回 `Operation not found`（T-845-GH、API-CHDS7/8/12）。
- [ ] `updateStep` / `fail` 按步骤 key 单步原子定位更新，不整组覆写；并发不同步骤不互相覆盖，失败收尾不覆盖 SUCCEEDED/SKIPPED（T-845-STEP、API-CHDS10）。
- [ ] `pollBatch` 对网络/超时/5xx/408/429（非 config）最多 4 次连续退避重试、成功清零、受步骤总超时截断、第 5 次连续失败按既有不可用语义失败；非瞬态 4xx/config 立即失败；名称与上次写入相同不写库、变化写一次、终态更新保持（T-845-POLL）。
- [ ] `startHarness` 不确定失败（network/timeout/parse/5xx/未知）在退款、回滚、存储释放后调度 detached `listContainers({hostId})` + `destroyContainer(id,{ignoreNotFound:true})` 清理；无结果静默、失败仅 warn 不改变主错误/退款、不阻塞响应；4xx/config/前置失败不触发；仅按本次 hostId 查询（T-845-ORPHAN/ORPHAN-L）。
- [ ] 无 GraphQL schema、内部 REST 契约、状态机、权限、计费/退款口径、既有错误文案、前端页面变更；`contracts/`、其他服务、manifest 零改动；`no-console` 守卫通过（含 migrations）。

### 9.2 文档与测试

- [ ] `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md` 与 `01-聚合与实体.md` 与代码一致（含 `CloudHostSetupOperation` 既有 `{userId:1,createdAt:-1}` 索引与迁移 050 口径）。
- [ ] PRD 文字校正（第 146 行笔误与流程 1 连线文案）已提交，不改变需求口径。
- [ ] 后端新增单测与全量 `servers/agent-api` 单测、`build`、`lint` 通过。
- [ ] 独立 API spec `docs/engineering/plan/20261222-fix-cloud-host-destroy-timeout-and-setup-race-api-spec.md` 与落地套件 `API-CHDS1~12` 全量通过（含串行既有 API 回归）。
- [ ] 前端 L1 `graphql:check`/`build`、L2 `test:unit`/`test:browser`、admin-web 构建与既有 E2E 精选回归通过（API 与 E2E 串行）。
- [ ] 上线单 §7 发布前检查、部署后核验项与回滚/监控项已在发布记录中勾选。

## 10. 命令参考

```bash
# 后端单测 / 构建 / lint（agent-api）
pnpm --dir servers/agent-api test -- run src/services/cloud-host-workload-service.test.ts
pnpm --dir servers/agent-api test -- run src/services/cloud-host-service.test.ts
pnpm --dir servers/agent-api test -- run src/services/cloud-host-github-service.test.ts
pnpm --dir servers/agent-api test -- run src/services/cloud-host/orphan-cleanup.test.ts
pnpm --dir servers/agent-api test -- run src/services/cloud-controller-client.test.ts
pnpm --dir servers/agent-api test -- run src/config/index.test.ts
pnpm --dir servers/agent-api test -- run src/migrations/050-cloud-host-setup-github-running-index.test.ts
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# API 集成测试（仅 Aspire 编排；禁止直接 Docker；tests/api 强制串行且不得与 tests/e2e 并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api   # 确认端口后填入 API_URL / MONGODB_URI / REDIS_URL 等
pnpm --dir tests/api test -- run src/agent-api/cloud-host-destroy-timeout-and-setup-race.test.ts
pnpm --dir tests/api test

# 前端回归（零改动）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run build

# E2E 精选回归（与 API 串行）
pnpm --dir tests/e2e run test:smoke
```

## 11. 相关文档

- [关联 PRD：云容器销毁超时、终态存储联动与设置操作并发稳定性优化](../../product/draft/20261222-cloud-host-destroy-timeout-and-setup-race.md)
- [关联技术提案：云容器销毁超时、终态存储同步与设置操作并发竞态修复](../proposals/20261222-fix-cloud-host-destroy-timeout-and-setup-race.md)
- [独立 API 集成测试 Spec](./20261222-fix-cloud-host-destroy-timeout-and-setup-race-api-spec.md)
- [关联 Issue：Deliay/z-agent-gear#845](https://github.com/Deliay/z-agent-gear/issues/845)
- [Cloud Controller WS 与内部 REST 契约](../../../contracts/cloud-controller-websocket.md)
- [可观测性契约](../../../contracts/observability.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [工程文档规范](../AGENTS.md)
- [通用开发规范](../common-rules.md)
- [后端开发规范](../backend-rules.md)
- [前端开发规范](../frontend-rules.md)
- [UI/UX 设计规范](../ui-ux-standards.md)
