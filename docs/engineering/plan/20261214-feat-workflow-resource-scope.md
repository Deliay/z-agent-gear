---
description: 工作流资源管控（Issue #829）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：ResourceScope 归属与递归继承、整体释放状态机与平台侧递归收尾、Linux cgroup v2 进程域与 Docker 染色代理、控制器能力上报/scope 命令与重启接管、会话/PTY/Gateway 作用域绑定、接续换绑 staleBindings、GraphQL 读模型与前端资源面板/归档提醒；含精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移 045 执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 工作流资源管控（子工作隔离与整体回收） - 实现计划

**功能名称**：工作流资源管控（Issue #829）
**关联提案**：[[../proposals/20261214-feat-workflow-resource-scope.md]]
**关联 PRD**：[[../../product/draft/20261214-workflow-resource-scope.md]]
**计划版本**：v1.0
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-workflow-resource-scope`
**主 PR**：[Deliay/z-agent-gear#830](https://github.com/Deliay/z-agent-gear/pull/830)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游已新增 `docs/knowledges/domain/E0-资源进程域/00-上下文概览.md`、`01-聚合与实体.md`，并同步更新 `00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`30-控制器/00,01`、`40-云资源与Harness/00`、`50-会话与交互/00,01`、`60-工作流/00,01`、`70-模型网关/00,01`、`C0-工作群组/00,01`。本计划**不新增领域事实**；实现期须以代码为准核对 §4.2 口径，并落实审核待确认事项 4 的两处文档回写（E0/01 第 62 行「当前控制器」措辞、E0/01 索引清单补 `staleBindings` 对账索引）。

> 本计划是 [[../proposals/20261214-feat-workflow-resource-scope.md]]（技术方案，PR #830 评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案 §2~§5 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下六组改动：

1. **资源进程域聚合（contract + backend 数据层）**：新增 `ResourceScope`（`resourcescopes`，唯一写方 `agent-api`）；工作流/工作组/会话/Gateway/Controller 追加作用域绑定与能力字段；`ResourceScopeService` 负责归属判定（`USER` 根 `OWNED` / `SESSION` 继承 `INHERITED` / `AUTOMATION` 不建域）、CAS 状态机、释放编排、重试、对账与读模型。
2. **整体释放与递归收尾（backend）**：根工作流全部 `DONE`（异步、不阻塞完成落库）、删除根工作流、删除根工作组触发释放；释放按「平台侧递归收尾 → 当前域 + 失败旧绑定 `scope:release`（有界 60s）→ 删除场景再清理 Worktree」执行；失败以 `RELEASE_FAILED + releaseError` 状态化表达，不抛错回滚平台侧清理。
3. **控制器协议与执行侧隔离（controller-api + agent-gear）**：`register` 能力白名单归一化；`scope:init/release/reconcile` 下行与 `scope:adopted/*:result` 上行经 Redis 结果键 `scope:result:{requestId}`（EX 60）与 `scope:status` 中继；agent-gear `ScopeManager` 管理 Linux cgroup v2 子树、域专属 TMPDIR/Compose 名、轻量 Docker 染色代理（标签 `zag.scope=<scopeId>`）、本地元数据原子落盘与重启接管；同域命令串行并拒绝释放后迟到 init。
4. **会话 / PTY / Gateway 绑定（backend）**：内部 `resourceScopeId` 绑定；`acp:start/resume/fork/rebuild` 与 PTY 令牌/`pty:open` 仅在 `ResourceScope.status=ACTIVE && session.controllerId=scope.controllerId` 双重门控下下发；Gateway 从调用会话继承；单节点完成不释放域。
5. **接续换绑与归档兜底（backend + frontend）**：接续换绑记录 `staleBindings`（成功/失败）；控制器重连 `scope:adopted` 对账自动补清当前控制器 `RELEASE_FAILED` 域与匹配本控制器的失败旧绑定（含已软删根）；归档不自动释放，归档确认提醒 + 已归档「资源未释放」标识 + 详情面板手动释放/重试/旧绑定重试；子流程只读展示继承关系。
6. **回归与上线保障（qa + infra）**：单测 / 契约双写 / 跨服务真实 fixture / `tests/api` 独立 spec / 前端 unit+browser / 迁移 045 幂等建索引 / 上线回滚与可观测口径。

### 1.2 在范围

- 契约：`contracts/resource-scope.graphql`（新建）与 `workflow/workgroup/agent-controller/gateway.graphql`、`agent-controller-websocket.md`、`agent-session-websocket.md`、`pty-websocket.md` 的追加式增量；agent-api 手写 GraphQL schema 双写与前端 codegen。
- 后端：`servers/agent-api`（主体）、`servers/controller-api`、`packages/agent-controller`（agent-gear）。
- 前端：`apps/agent-web`。
- 数据：`resourcescopes` 新集合与既有集合追加可空字段；迁移 `045` 幂等创建新索引；无存量回填。
- 文档：实现期领域模型核对与 E0/01 两处回写（见 §4.2）；本计划 + 独立 API 集成测试 spec。
- 测试：agent-api / controller-api / agent-gear 单测、agent-web unit + L2 browser、`tests/api` 新增独立套件；E2E 零新增（理由见 §5）。

### 1.3 不在范围

- 本地控制器隔离能力实现（Windows Job Object / macOS 等）：仅保留 `resourceScopeCapabilities.platform` 与协议语义；一期仅云电脑 Linux（Ubuntu 24.04 + Sysbox）。
- 网络/端口隔离（Network Namespace）、DinD 嵌套容器。
- Git Worktree 生命周期变更：全部 `DONE` 保留，仅删除实例/工作组按既有流程清理。
- 自动化入口创建进程域（Issue 自动化、`/mcp/control-plane` `trigger_workflow` 等一律 `AUTOMATION` 共享模式）。
- `servers/admin-api`、`servers/cloud-controller`、`apps/admin-web` 代码改动（理由见 §3.2 / §3.3）。
- 新增环境变量、新 Redis 频道、新临时 Controller/Key、SSE 通道或独立资源台账（PTY 不单独入台账）。
- 存量数据回填与破坏性迁移。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与双写守卫<br/>resource-scope.graphql 新建 + 既有契约增量<br/>agent-api schema 双写 + 契约测试先红]
    P1[Phase 1 数据模型与迁移 045<br/>ResourceScope 模型 + 既有模型字段/索引<br/>迁移 045 + schema-index 测试]
    P2[Phase 2 ResourceScopeService 核心<br/>归属/状态机/命令客户端/平台清理/读模型<br/>T-WFRS1~8 先红]
    P3[Phase 3 生命周期集成<br/>engine 多监听 + workflow/workgroup/session/gateway/PTY<br/>GraphQL mutations/fields + controller 对账]
    P4[Phase 4 controller-api<br/>能力归一化 + scope 命令/结果中继<br/>acp/pty 透传 + 跨服务 fixture]
    P5[Phase 5 agent-gear<br/>ScopeManager/cgroup/Docker 代理/元数据<br/>Spawner/PTY/重启接管]
    P6[Phase 6 agent-web<br/>GraphQL 文档/codegen + 资源面板/选择器/归档提醒<br/>unit + browser 先红]
    P7[Phase 7 QA 收口<br/>API-WFRS* + 全量回归 + 领域回写 + 上线单核对]

    P0 --> P1
    P0 --> P4
    P0 --> P5
    P1 --> P2
    P2 --> P3
    P3 --> P6
    P4 --> P5
    P4 --> P7
    P5 --> P7
    P6 --> P7
```

- **契约先行（Phase 0）**：先创建/修改 `contracts/*.graphql` 与 `graphql/schemas/*.ts` 双写，跑 `pnpm --dir apps/agent-web run graphql:codegen`，`graphql:check` + `tsc -b` 为硬门禁；契约未落地前不写 resolver/mutation 与前端代码。
- **数据先行（Phase 1）**：模型字段与索引在 Phase 2 服务实现前落地；`045-resource-scope-indexes` 随 `agent-api` 启动迁移执行（见 §6）。
- **Phase 4 / 5 可并行**：controller-api 与 agent-gear 在契约后并行（两端使用同一真实 fixture 双向测试）；Phase 2/3 可先用 fake controller/结果键单测，不等待执行侧完工。
- **Phase 6 依赖 Phase 0 + 3**：前端 codegen 依赖契约，运行依赖后端读模型/mutation；不允许「新前端 + 旧后端」组合。
- **发布顺序**（§7.1）：`agent-api`（含迁移 045）→ `controller-api` → `agent-gear`（云电脑/本地升级）→ `agent-web`。旧 agent-gear 无能力上报时自动 `DEGRADED`，不阻断既有流程。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。无改动的子项目显式标注「零改动」并给理由。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/resource-scope.graphql` | **新增** | 按提案 §3.1.1 原文落盘：`ResourceScopeStatus` / `IsolationMode` / `Relation` / `RootKind` / `StaleBindingStatus` / `StaleBinding` / `Child` / `Runtime` / `ResourceScope`（含 `staleBindings: [ResourceScopeStaleBinding!]!`、`canRetryRelease`） / `ControllerResourceScopeCapabilities`；`extend type Mutation` 增 `releaseResourceScope(rootKind, rootId)` / `retryReleaseResourceScope(rootKind, rootId)`。不暴露宿主路径字段。 | 提案 §3.1.1；F1 |
| `contracts/workflow.graphql` | 修改 | `InstantiateWorkflowInput` 追加可选 `isolationMode: ResourceScopeIsolationMode`；`WorkflowInstance` 追加 `resourceScope` / `resourceScopeRelation` / `isolationMode` / `resourceUnreleased: Boolean!`；`WorkflowNodeFailInfo.source` 注释追加 `RESOURCE_SCOPE_RELEASED`。 | 提案 §3.1.2 |
| `contracts/workgroup.graphql` | 修改 | `CreateWorkgroupInput` 追加可选 `isolationMode`；`Workgroup` 追加 `resourceScope` / `resourceScopeRelation` / `isolationMode` / `resourceUnreleased: Boolean!`；`WorkgroupSummary` 追加 `resourceUnreleased: Boolean!`。 | 提案 §3.1.3 |
| `contracts/agent-controller.graphql` | 修改 | `Controller` 追加 `resourceScopeCapabilities: ControllerResourceScopeCapabilities`（可为 null）；`ControllerResourceScopeCapabilities` 定义与 `resource-scope.graphql` 一致（不得重复定义类型名，只在 `resource-scope.graphql` 定义一次）。 | 提案 §3.1.4 |
| `contracts/gateway.graphql` | 修改 | `Gateway` 追加只读 `resourceScopeId: ID`（无作用域为 null）。 | 提案 §3.1.4 |
| `contracts/agent-controller-websocket.md` | 修改 | `register` 追加 `resourceScopeCapabilities` 白名单归一化规则；事件总览/章节追加 `scope:init` / `scope:release` / `scope:reconcile` 下行，`scope:adopted` / `scope:init:result` / `scope:release:result` / `scope:reconcile:result` 上行、结果键 `scope:result:{requestId}`（EX 60）、`scope:status` 信封、`scopeId` ObjectId hex 校验、超时/幂等语义。 | 提案 §3.2.1~§3.2.3 |
| `contracts/agent-session-websocket.md` | 修改 | `acp:start` / `acp:resume` / `acp:fork` / `acp:rebuild` Payload 追加可选 `resourceScopeId?: string`（双重门控：`scope.status===ACTIVE && session.controllerId===scope.controllerId`）；旧控制器忽略；说明无本地元数据时返回 `SPAWN_FAILED` 不静默脱离。 | 提案 §3.2.4 |
| `contracts/pty-websocket.md` | 修改 | 令牌 claims 与 `pty:open` Payload 追加可选 `resourceScopeId`；说明仅签发/下发双门控满足时携带，旧客户端/缺失按非域 PTY。 | 提案 §3.2.4 |
| `contracts/observability.md` | **零改动** | 复用既有字段字典与 `resourceScopeId` 日志字段口径；不新增频道/脱敏规则。 | 提案 §5.7；F12 |

契约守卫：`servers/agent-api/src/graphql/schemas/resource-scope.test.ts`（新增）校验 `contracts/resource-scope.graphql` ↔ 手写 schema 逐字一致，以及 `resource-scope.graphql` ↔ `agent-controller.graphql` 类型同形；既有 `workflow.test.ts` / `workgroup.test.ts` / `controller.test.ts` 自动覆盖新增定义，若因类型名/注释顺序差异需同步更新比较清单（F14）。

### 3.2 backend

#### agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/resource-scope.ts` | 新增 | `ResourceScope` Mongoose 模型：全部字段与默认值（`status=NONE`、`releaseAttempts=0`、`generation=0`、`staleBindings=[]` 等）、导出常量枚举；`staleBindings` 子文档 schema + `runtime` 子文档（内部字段，GraphQL 仅透出布尔摘要）；索引：`{rootKind:1,rootId:1}` unique（固定名 `resource_scope_root_unique`）、`{tenantId:1,userId:1,status:1}`、`{resourceWorkspaceId:1,status:1}`、`{controllerId:1,status:1}`、`{rootId:1}`、`{'staleBindings.controllerId':1,'staleBindings.status':1}`（固定名 `resource_scope_stale_bindings_reconcile`）；插件 `applyTenantScope` + `applyWorkspaceScope(schema, { workspaceField: 'resourceWorkspaceId' })`。 | 提案 §4.1；D6/D14 |
| `servers/agent-api/src/models/workflow-instance.ts` | 修改 | 追加 `resourceScopeId`（default null，index）、`resourceScopeRelation`（enum OWNED/INHERITED）、`isolationMode`（enum SUB_WORKER/SHARED，default null）；`failInfo.source` 注释追加 `RESOURCE_SCOPE_RELEASED`；索引 `{resourceScopeId:1}`（固定名 `workflow_instance_resource_scope`）。 | 提案 §4.2；F19 |
| `servers/agent-api/src/models/workgroup.ts` | 修改 | 追加 `resourceScopeId`、`resourceScopeRelation`、`isolationMode` 同口径；索引 `{resourceScopeId:1}`（固定名 `workgroup_resource_scope`）。 | 提案 §4.2 |
| `servers/agent-api/src/models/session.ts` | 修改 | 追加 `resourceScopeId`（default null）；索引 `{resourceScopeId:1,status:1}`（固定名 `session_resource_scope_status`）。 | 提案 §4.2 |
| `servers/agent-api/src/models/gateway.ts` | 修改 | 追加 `resourceScopeId`（default null）；索引 `{resourceScopeId:1}`（固定名 `gateway_resource_scope`）。 | 提案 §4.2 |
| `servers/agent-api/src/models/controller.ts` | 修改 | 追加 `resourceScopeCapabilities` 子文档 `{supported,cgroupV2,dockerProxy,platform}`（default null，不设 enum 强约束但服务层归一）。 | 提案 §4.1/§4.2 |
| `servers/agent-api/src/migrations/045-resource-scope-indexes.ts` | 新增 | 幂等创建 `resourcescopes` 全部索引与既集合 4 个作用域索引（使用 `index-utils` 既有幂等助手；已存在同键索引跳过）；生产 `autoIndex=false` 依赖此迁移；仅建索引、无回填；失败日志走 `logger.child({component:'migration/045-resource-scope-indexes'})`。 | 提案 §4；D14；F15 |
| `servers/agent-api/src/migrations/045-resource-scope-indexes.test.ts` | 新增 | T-WFRS16：索引清单/幂等/重复执行零变化；断言 unique root 索引与 staleBindings 复合索引存在。 | TDD §4.1 |
| `servers/agent-api/src/index.ts` | 修改 | 注册 `migration045` 到 `runMigrations([...])`（排在 044 后）；启动时注册资源进程域 hooks（`registerResourceScopeWorkflowHooks()`）、启动 `scopeStatusSubscriber.start()`，确保在 `workflowOrchestrator.register()` / `prHandlerRegistry` 之后注册完成监听；不新增业务环境变量。 | F2/F11/F15 |
| `servers/agent-api/src/services/resource-scope/errors.ts` | 新增 | `ResourceScopeError`（code + message + details），错误码 `NOT_FOUND` / `RESOURCE_SCOPE_NOT_ROOT` / `RESOURCE_SCOPE_CONTROLLER_MISMATCH` / `INVALID_STATE` / `FORBIDDEN`；`GLOBAL_WRITE_FORBIDDEN` 透传。 | 提案 §3.3.1 |
| `servers/agent-api/src/services/resource-scope/state-machine.ts` | 新增 | 纯函数（无 IO）：`deriveResourceUnreleased(status, staleBindings)`、`deriveCanRelease(status)`、`deriveCanRetryRelease(status, staleBindings)`、`deriveRuntimeProjection(scope)`、`resolveDefaultIsolationMode(controller)`（cloud→SUB_WORKER，其余→SHARED）、`isValidScopeId`、`nextStaleBindingMerge`、`resolveRetryMode(status, staleBindings)`；状态迁移源/目标白名单常量。 | 提案 §3.1.1/§5.2/§5.6；D4/D6 |
| `servers/agent-api/src/services/resource-scope/state-machine.test.ts` | 新增 | T-WFRS1：`resourceUnreleased` 全状态 × staleBindings 组合；`canRelease`/`canRetryRelease`；runtime 仅 ACTIVE 透出；默认模式解析；scopeId 校验；旧绑定合并去重。 | TDD §4.1 |
| `servers/agent-api/src/services/resource-scope/command-client.ts` | 新增 | `publishScopeCommand(command)` + `waitScopeResult(requestId, timeoutMs)`：发布到 `session:command`（仅 `scope:init/release/reconcile`，payload 白名单）；等待 Redis `scope:result:{requestId}`（轮询间隔可注入，默认 100ms；init 30s / release 60s；结果缺失/超时返回结构化失败）；仅记录元数据字段日志。 | 提案 §3.2.2/§3.2.3/§5.7；D12 |
| `servers/agent-api/src/services/resource-scope/command-client.test.ts` | 新增 | T-WFRS7：发布载荷、正常结果、超时/缺失、非法结果形状、超时不泄露敏感信息；fake timers 覆盖 30s/60s。 | TDD §4.1 |
| `servers/agent-api/src/services/resource-scope/platform-cleanup.ts` | 新增 | `cleanupPlatformResources(scope, opts)`：按 `resourceScopeId + tenantId + resourceWorkspaceId`（Gateway 仅 tenantId）递归查询；子工作流 RUNNING/REWORK AI 节点经 `workflowEngine.transition` 收敛 `FAILED`（`source='RESOURCE_SCOPE_RELEASED'`、清自动重试）；子工作组经成员互斥 + CAS 收敛 `CREATING/ACTIVE/FAILED→DESTROYED`（`HUMAN` 例外）并归档（成员会话清理使用受控内部入口，不依赖 `workgroupService.closeMemberSession(userId)` 的 `actorFilter(userId)`）；逐会话**一律使用受控内部关闭入口** `sessionService.closeByResourceScope(sessionDoc, { tenantId: scope.tenantId, workspaceId: scope.resourceWorkspaceId, reason: 'resource_scope_release' })`（显式按 `_id + resourceScopeId + tenantId + workspaceId` 更新 ended 并执行既有撤销 endpoint / revokeApiKeys / pruneCheckpoints / `acp:stop` 副作用，不依赖 `actorFilter(userId)`、成员在职态或 ALS；`resolveSessionWorkspaceByDoc` 仅作为普通路径辅助验证且必须 `await` 并处理 `null`，不作为清理前置依赖；有界并发 ≤10，失败收集不中断）；Gateway 按自身 `userId`/tenant 显式过滤删除并经 `port-forward:command` 发 `tunnel:close`；不删除 Worktree。 | 提案 §5.5；D8/D10；F19 |
| `servers/agent-api/src/services/resource-scope/platform-cleanup.test.ts` | 新增 | T-WFRS6：过滤条件显式含 scope/tenant/resourceWorkspaceId、Gateway 仅 tenant；**无 ALS/离职成员（`resolveSessionWorkspaceByDoc` 返回 null 或成员已移出团队）团队租户下仍按显式 tenantId+workspaceId 关闭会话、不因 tenant-scope 回退 `tenantId=userId` 漏清**；子流程/工作组收敛（成员清理不依赖成员 userId）；失败继续其他项；有界并发；幂等重复执行。 | TDD §4.1 |
| `servers/agent-api/src/services/resource-scope/read-model.ts` | 新增 | 批量读模型：`loadScopeSummaries(scopeIds)` 一次查活跃会话数/children/gateways/rootName 最新值（批量回查根实体并回退快照）/staleBindings controllerName（批量 join controllers，缺失 null）；`loadResourceUnreleasedForOwned(rootKind, roots)`：**仅对 `resourceScopeRelation === 'OWNED'` 且 `resourceScopeId` 非空的根实体按 `{ rootKind, rootId: { $in: ownedRootIds } }` 一次 `$in` 查 `ResourceScope` 派生 `resourceUnreleased`；`INHERITED` 派生子实体与普通共享模式恒返回 `false`**（不装配完整详情、不按 scopeId 对子实体查询）；`getRootResourceScope(rootKind, rootId)` 按 ownership 校验；不暴露 runtime 路径字段。 | 提案 §5.6；D11；PRD 功能点 6 |
| `servers/agent-api/src/services/resource-scope/read-model.test.ts` | 新增 | T-WFRS8：批量次数与 N+1 防护、rootName 回查与回退、`RELEASED` 无失败 staleBindings、`resourceUnreleased` 列表口径（**INHERITED 子流程/子组恒 false，仅 OWNED 根命中**）、缺失 controllerName=null、runtime 仅 ACTIVE 且不暴露路径。 | TDD §4.1 |
| `servers/agent-api/src/services/resource-scope/service.ts` | 新增 | `ResourceScopeService` 核心：`resolveRootForCreation`（内部 `origin: USER|SESSION|AUTOMATION`；`SESSION` 读取调用会话并校验 `controllerId===scope.controllerId` 否则抛 `RESOURCE_SCOPE_CONTROLLER_MISMATCH`；`AUTOMATION` 恒 null；预分配 ObjectId 供根实体与 scope 互引）+ `ensureProvisioned`（能力检查、CAS `NONE/RELEASED→PROVISIONING`、`generation+1`、单飞、`scope:init` 等待、`PROVISIONING→ACTIVE/DEGRADED`、CAS 失败补偿强制重发 `scope:release` 不因 RELEASED 短路）+ `releaseScope`/`retryRelease`/`releaseForOwner`（per-scope `KeyedMutex` + Mongo CAS；`RELEASING`/`RELEASED` 幂等；平台侧先清理；当前 `PROVISIONING/ACTIVE` 必发 `scope:release`；`DEGRADED/NONE` 仍清理失败旧绑定；`status=RELEASED` 不变量；`ACTIVE/DEGRADED` 仅重试旧绑定单飞 + `updateOne` `arrayFilters` 精确更新条目；释放结果 CAS 收敛，失败不抛）+ `onControllerAdopted`（处置孤儿域语义与当前 `RELEASE_FAILED`/匹配本控制器失败旧绑定补发）+ `handleContinuation`（旧控制器绑定写入 `staleBindings`、清 runtime、更新 controllerId、status=NONE、generation+1）+ `getReadModel`。 | 提案 §5.2/§5.5/§5.6；D3~D6/D12 |
| `servers/agent-api/src/services/resource-scope/service.test.ts` | 新增 | T-WFRS2~5：归属来源矩阵、跨控制器派生拒绝、automation 不建域、ensure 成功/降级/超时/ CAS 失败补偿、释放并发幂等/失败重试/旧绑定单飞、`PROVISIONING` 释放不清跳过、重新激活 generation+1、软删根对账自动补清、GLOBAL 只读零副作用。 | TDD §4.1 |
| `servers/agent-api/src/services/resource-scope/workflow-hooks.ts` | 新增 | 向 `workflowEngine.registerHooks` 追加 `onWorkflowFinished` 监听：仅 `resourceScopeRelation=OWNED` 且 `isolationMode=SUB_WORKER` 触发 `releaseForOwner('WORKFLOW', id, 'WORKFLOW_FINISHED')`；**异步调度必须脱离请求 `WorkspaceContext` 与实例转移锁 ALS**：`void workflowEngine.runOutsideTransitionLock(instanceId, () => runWithWorkspace(undefined, () => releaseForOwner(...))).catch(log)`（不 await 于当前转移锁/HTTP 链中，不继承触发者请求上下文与锁持有视图）；失败只记录日志/状态，不抛出；子流程/共享模式/归档不触发。 | 提案 §5.1/§6.1；F2/F3；D1/D10 |
| `servers/agent-api/src/services/resource-scope/scope-status-subscriber.ts` | 新增 | 订阅 Redis `scope:status`：`scope:adopted` 调 `onControllerAdopted`；结果/事件仅日志与必要收敛（结果权威源仍为 `scope:result:{requestId}`）；错误日志不打印敏感字段；提供 start/stop 便于单测。 | 提案 §3.2.3/§5.5.10；D12 |
| `servers/agent-api/src/services/resource-scope/workflow-hooks.test.ts`、`scope-status-subscriber.test.ts` | 新增 | T-WFRS9/14：完成监听与 PR 监听并存；adopted 对账派发。 | TDD §4.1 |
| `servers/agent-api/src/services/workflow/engine.ts` | 修改 | **多监听改造**：`registerHooks` 从覆盖式浅合并改为按 hook 名追加监听列表（保持注册顺序；`onNodesTransitioned` 保持 fire-and-forget；单个监听异常隔离记录日志，不阻断其余监听）；`onWorkflowFinished` 依次调用所有监听（PR 注销监听保持既有异常吞并口径）；不改变既有转移语义。 | 提案 §5.1；F2；D1 |
| `servers/agent-api/src/services/workflow/engine.test.ts` | 修改 | 回填/新增：多个 `onWorkflowFinished` 监听均被调用、顺序与异常隔离；既有完成/过渡断言零回归（F2 存量测试不假设覆盖）。 | TDD §4.1 |
| `servers/agent-api/src/services/workflow/orchestrator.ts` | 修改 | 所有 AI 节点会话创建/恢复路径（`startNodeSessionInner`、`reworkNodeSession`/`resumeNodeSession` 的 `ORIGINAL_SESSION`、`interrupt-retry.ts` 复用 `sessionService.resume`、`restartNodeSession`）向 `sessionService.create` 传入内部 `resourceScopeId: instance.resourceScopeId`（用于继承写入 Session）；`resume`/`acp:rebuild` 路径的 RELEASED/NONE 重激活由 `sessionService.resumeLocked`/`checkpoint-service` 内统一 `ensureProvisioned` 负责（见下）；不改变单节点 DONE 关闭自身会话逻辑。 | 提案 §5.3；F7 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | `InstantiateWorkflowInput` 追加内部 `creationOrigin: 'USER'|'SESSION'|'AUTOMATION'`（默认 `AUTOMATION` 安全缺省）与 `callerSessionId?`、`isolationMode?`；`instantiate` 调用 `ResourceScopeService.resolveRootForCreation`：`USER` 按入参/默认模式创建 `ResourceScope`（`SUB_WORKER` 才建文档）与实例互引（失败补偿清理）；`SESSION` 继承同 scopeId + `INHERITED` 并忽略 `isolationMode`、跨控制器拒绝；`AUTOMATION` `isolationMode=SHARED/null` 不建域；`rename` 不改 scope 快照（读侧回查）。 | 提案 §5.1；D2/D4；F4 |
| `servers/agent-api/src/services/workflow/instance.ts`（删除） | 修改 | `deleteInstance`：先标记 `deletedAt`（保持软删/不可流转语义）；若根 `SUB_WORKER/OWNED`，先调用 `releaseForOwner('WORKFLOW', id, 'WORKFLOW_DELETED')` 的平台侧收尾 + 控制器 `scope:release`（有界 60s），**再**执行既有节点会话删除与 Worktree 清理；释放失败不阻塞删除，保留 `RELEASE_FAILED` 与既有 `worktreeCleanupFailed` 标记；子流程删除不触发根释放；既有会话删除仅在根释放平台收尾后按需幂等清理。 | 提案 §5.1/§5.5；D8 |
| `servers/agent-api/src/services/workflow/continuation.ts` | 修改 | `continueWorkflowInstanceLocked` 在换绑 CAS 成功后，若实例为根 `OWNED` 且 `isolationMode=SUB_WORKER`，调用 `handleContinuation(instance, oldControllerId, newControllerId)`：尽力释放旧域、写 `staleBindings`、清 runtime、更新 scope controllerId、status 重置 NONE、generation+1（保留 `isolationMode`）；旧控制器失败不阻断接续，保留详情提示；不动 `WorkflowInstance` 的 resourceScopeId。 | 提案 §3.1.5/§5.5.9；D6 |
| `servers/agent-api/src/services/workflow/admin-tools.ts` | 修改 | `instantiateFromSource` 透传 `creationOrigin:'SESSION'` 与 `caller.sessionId`（MCP 管理工具为会话内派生）；保持入参 schema 不含 `isolationMode`（强制继承/跨控制器校验）；**在 `handleAdminPlatformMcpRequest` 的 `tools/call` catch 中捕获 `ResourceScopeError` 并转换为 `AdminToolError(err.code, err.message)`**（使 MCP 返回 `{ result: { content: [{ type:'text', text: JSON.stringify({code,message}) }], isError:true } }`，而非顶层 JSON-RPC `INTERNAL_ERROR`；`RESOURCE_SCOPE_CONTROLLER_MISMATCH` 等错误码按提案 §3.3.1 白名单透出）。 | 提案 §5.1/§3.3.1；D2/F4；`admin-tools.test.ts` 补用例 |
| `servers/agent-api/src/services/control-plane-mcp/tools.ts` | 修改 | `trigger_workflow` 调 `workflowInstanceService.instantiate` 时显式传 `creationOrigin:'AUTOMATION'`（不建域、忽略工作区隔离模式）。 | 提案 §5.1；F4 |
| `servers/agent-api/src/services/workflow/issues-event-handler.ts` | 修改 | Issue 自动化触发实例化显式传 `creationOrigin:'AUTOMATION'`（不建域）。 | 提案 §5.1；F4 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | `createByUser` 走 `resolveRootForCreation({origin:'USER'})`（默认模式按控制器解析；`SUB_WORKER` 创建 scope 与 group 互引，失败补偿）；MCP `create` 走 `origin:'SESSION'` 继承调用会话 scope（`INHERITED`，跨控制器/无 scope 按规则，忽略新建）；`createGroupCore` 接收 scope 字段并落库，启动成员会话传 `resourceScopeId`；`startMemberSession` 传 `group.resourceScopeId`；`archive` 不触发释放（仅既有归档/Worktree 清理）；`delete` 若根 `OWNED/SUB_WORKER`：软删前先 `releaseForOwner('WORKGROUP', id, 'WORKGROUP_DELETED')`（平台收尾 + 控制器释放）再按 `destroyWorktrees` 清理既有 Worktree，失败不回滚软删；子工作组删除/归档不释放父域；`assembleViews` 增 `resourceScopeId/relation/isolationMode` 字段投影；**子工作组后台收敛的成员会话关闭改走 `sessionService.closeByResourceScope`（显式 tenantId/workspaceId，不经成员 userId/ALS 依赖）**。 | 提案 §3.1.5/§5.1/§5.5；D8/D10；F5/F6/F13 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | 新增 T-WFRS11：根/继承创建、删除顺序与失败、归档不释放、成员会话作用域传递、无 ALS/离职成员子组收敛；既有用例零回归。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/summary.ts` | 修改 | 查询 select 追加 `resourceScopeId` 与 `resourceScopeRelation`；**仅对 `resourceScopeRelation==='OWNED'` 的根工作组批量派生 `resourceUnreleased`**（经 `read-model.loadResourceUnreleasedForOwned`，`INHERITED`/共享恒 false，不查完整 scope/成员/消息）；失败/缺 scope 时 false 不阻断列表。 | 提案 §5.6；D11；F13 |
| `servers/agent-api/src/services/workgroup/summary.test.ts` | 修改 | T-WFRS8 前端/读模型：仍固定查询数（最多 +1 次批量 scope 查询）、不装配资源详情、含 staleBindings 失败派生。 | TDD §4.1 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `create` 入参增加内部 `resourceScopeId?`（不暴露 GraphQL `CreateSessionInput`）并写入 Session；② **新增受控内部清理入口 `closeByResourceScope(sessionDoc, { tenantId, workspaceId, reason })`**：显式按 `{ _id: session._id, resourceScopeId: session.resourceScopeId, tenantId, workspaceId }` 查改 ended 并执行既有撤销 MCP endpoint（非工作流会话）/`revokeApiKeysBySession`/`pruneSessionCheckpoints`/`acp:stop`，不依赖 `actorFilter(userId)`、`getWorkspaceContext()`、成员在职态；供 `platform-cleanup` 与子组收敛使用；③ **所有会话启动/恢复路径在发布前按需 `ensureProvisioned`**：`create`（publish `acp:start` 前）与 `resumeLocked`（publish `acp:resume` 前，覆盖 rework/resume `ORIGINAL_SESSION` 与 `interrupt-retry.ts`）在 `session.resourceScopeId` 存在、对应 scope `status ∈ {NONE, RELEASED}` 且 `session.controllerId === scope.controllerId` 时，经懒加载/注册回调调用 `ensureProvisioned`（`RELEASED/NONE → PROVISIONING → ACTIVE`，`generation+1`；避免与 resource-scope 循环依赖），再进行双重门控下发；④ 统一作用域下发门控 helper（仅 `scope.status==='ACTIVE' && session.controllerId===scope.controllerId` 时给 `acp:start`/`acp:resume`/`acp:fork` 加 `resourceScopeId`）；不满足时省略字段但保留 Session.resourceScopeId 供平台收尾；⑤ `mapSession` 暴露 `resourceScopeId`（只读投影）或由 resolver 读取。 | 提案 §3.2.4/§5.2/§5.3/§5.5.8；D9；F7 |
| `servers/agent-api/src/services/checkpoint-service.ts` | 修改 | `acp:rebuild` publish 前：若 `session.resourceScopeId` 存在、对应 scope `status ∈ {NONE, RELEASED}` 且 `session.controllerId === scope.controllerId`，先调用 `ensureProvisioned`（`RELEASED/NONE → PROVISIONING → ACTIVE`，`generation+1`）再执行双重门控；`acp:rebuild` 载荷追加可选 `resourceScopeId`（经同一 helper 从 Session 读取）；不改回滚语义。 | 提案 §3.2.4/§5.5.8；D9 |
| `servers/agent-api/src/services/pty-token.ts` | 修改 | `PtyTokenClaims` 增加可选 `resourceScopeId?: string`；`issuePtyToken` 持久化 claims（兼容旧 claims 解析）；审计日志不打印 token；新增共享解析校验。 | 提案 §3.2.4/§5.3；F8 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | `createSessionPtyToken` 读取 Session 的 `resourceScopeId`，查询 scope 状态并执行双重门控，满足时向 `issuePtyToken` 传 `resourceScopeId`（不满足不传）；`CreateSessionInput` 不暴露 `resourceScopeId`。 | 提案 §5.3；D9；F8 |
| `servers/agent-api/src/services/gateway.ts` | 修改 | `create` 增加可选内部参数 `resourceScopeId`（或 `sessionId` 解析并由 `Gateway` 落库）；`mapGateway` 返回 `resourceScopeId`；新增内部 `deleteByScope(scope)` 按 `resourceScopeId + tenantId` 删除并逐条 publish `tunnel:close`（记录失败项，不抛给调用方）；查询/鉴权口径不变（仍按 `controllerId + userId`）。 | 提案 §5.3/§5.5；F9 |
| `servers/agent-api/src/services/gateway-tools.ts` | 修改 | `gateway_create_endpoint` 调 `gatewayService.create` 时从 `caller.sessionId → Session.resourceScopeId` 继承传入；工具入参不变；`gateway_list`/delete 保持不变。 | 提案 §5.3；F9 |
| `servers/agent-api/src/services/gateway.test.ts` / `gateway-tools.test.ts` | 修改 | T-WFRS13：会话作用域继承、普通会话 null、`deleteByScope` 发送 `tunnel:close` 且仅限 tenant；既有断言补可选字段。 | TDD §4.1 |
| `servers/agent-api/src/services/controller.ts` / `graphql/resolvers/controller.ts` | 修改 | Controller 读模型透出 `resourceScopeCapabilities`（null 归一；不泄露额外字段）；不改变控制器注册/在线语义。 | 提案 §3.1.4 |
| `servers/agent-api/src/graphql/schemas/resource-scope.ts` | 新增 | 与 `contracts/resource-scope.graphql` 逐字段一致的 typeDefs（含 Mutation extend、ResourceScope 字段 resolver 所需类型）。 | 提案 §3.1；F14 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` / `workgroup.ts` / `controller.ts` / `gateway.ts` | 修改 | 与既有契约逐字段双写新增类型/字段/入参；`schemas/index.ts` 注册 `resourceScopeTypeDefs`。 | 提案 §3.1；F14 |
| `servers/agent-api/src/graphql/schemas/resource-scope.test.ts` / `workflow.test.ts` / `workgroup.test.ts` / `controller.test.ts` | 修改/新增 | T-WFRS15：契约↔手写 schema 双向同现守卫（新增类型、字段、mutation、枚举）；既有比较清单补增量。 | TDD §4.1；F14 |
| `servers/agent-api/src/graphql/resolvers/resource-scope.ts` | 新增 | `Mutation.releaseResourceScope` / `retryReleaseResourceScope`：鉴权（未登录）、按 `actorFilter(userId)` + 工作区可见性校验根实体（团队共享工作区放行）、`assertWritable`（只读工作区文案 `global workspace is read-only` 零副作用）、`rootKind/rootId` 解析并校验 `OWNED`（否则 `RESOURCE_SCOPE_NOT_ROOT`），调 service，返回最新 ResourceScope 视图；错误映射 GraphQL `extensions.code` + 中文 message；审计日志 `component:'audit'`（手动释放/重试不含凭据）。 | 提案 §3.3/§3.4/§5.7；D5 |
| `servers/agent-api/src/graphql/resolvers/index.ts` | 修改 | 合并 `resourceScopeResolvers` 的 Mutation 与 `ResourceScope` 类型级 resolver（遵守 resolver 合并清单陷阱）；为 `WorkflowInstance` / `Workgroup` / `WorkgroupSummary` 增补 `resourceScope` / `resourceUnreleased` 字段 resolver（按请求批量装配）；**`resourceUnreleased` 仅当父对象 `resourceScopeRelation === 'OWNED'`（`WorkgroupSummary` 仅根/OWNED）时取 scope 派生，`INHERITED` 子流程/子工作组与共享模式恒 false**。 | 提案 §5.6；D11；PRD 功能点 6 |
| `servers/agent-api/src/graphql/loaders/resource-scope-loaders.ts` | 新增 | 请求级 DataLoader：`resourceScopeById`、`resourceScopeDetailById`、`resourceUnreleasedByOwnedRoot`（**输入仅收集 `resourceScopeRelation==='OWNED'` 且 scopeId 非空的根 id，`INHERITED` 直接返回 false；批量查询按 `{ rootKind, rootId: { $in } }` 或按 OWNED scopeId 集合，缺失 scope 返回 false**）、`staleBindingControllerNames`；仅字段被选择时触发；与 `createWorkflowInstanceLoaders` 同生命周期挂载（`index.ts` context 创建处传入）。 | 提案 §5.6；D11 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | `mapInstance` 增 `resourceScopeId` / `resourceScopeRelation` / `isolationMode` 持久字段投影；`WorkflowInstance.resourceScope` 调 loader 加载完整详情（仅被请求时，子流程读取同一 scope 摘要）；`resourceUnreleased` 用批量 loader **且 `INHERITED`/non-OWNED 恒 false**；`instantiateWorkflow` resolver 显式传 `creationOrigin:'USER'` 与 `input.isolationMode`；`delete/archive/continue` 保持薄转发。 | 提案 §3.1.2/§5.6；F12；PRD 功能点 6 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | `createWorkgroup` 透传 `input.isolationMode` 且 `createByUser` 标记 `USER`；`Workgroup.resourceScope` / `resourceUnreleased` 字段 resolver 按请求批量装配（**`resourceUnreleased` 仅 OWNED 根派生，INHERITED 子工作组恒 false**）；`workgroupSummaries` 透传派生字段；`archive/delete` 既有签名不变。 | 提案 §3.1.3/§3.4/§5.6；PRD 功能点 6 |
| `servers/agent-api/src/graphql/resolvers/home.ts` | 修改 | `homeOverview.workflowInstances` 不装配完整 `resourceScope`；仅当选择 `resourceUnreleased` 时按 OWNED 批量派生（`mapInstance` 投影 `resourceScopeId + resourceScopeRelation` 供 loader；INHERITED 恒 false）；`controllers` 透出 `resourceScopeCapabilities`。 | 提案 §5.6；F12；PRD 功能点 6 |
| `servers/agent-api/src/services/workflow/instance-page.ts` / `graphql/workflow-instance-projection.ts` | 修改 | 分页查询/投影保留 `resourceScopeId` 与 `resourceScopeRelation`（不排除派生字段依赖）；不新增 N+1；`resourceUnreleased` 由 loader 仅对 OWNED 批量派生（INHERITED 恒 false）；游标分页口径不变。 | 提案 §5.6；D11；PRD 功能点 6 |
| `servers/agent-api/src/graphql/resolvers/workflow.test.ts` / `workgroup.test.ts` / `resource-scope.test.ts` / `home.test.ts` | 修改/新增 | T-WFRS15/8：mutation 权限/错误码/只读零副作用、字段选择器不误拉详情、home/分页批量派生、既有断言回填新增字段。 | TDD §4.1 |

**无需改动但需核对**：

- `servers/agent-api/src/services/session-workspace.ts`：普通后台路径可复用 `resolveSessionWorkspaceByDoc`（注意必须 `await` 且处理 `null`）；**资源作用域释放/子组收敛不走该路径作为前置依赖，统一使用 `sessionService.closeByResourceScope` 受控内部入口**，不新增实现。
- `servers/agent-api/src/services/keyed-mutex.ts`：复用现有 `KeyedMutex`（单实例进程内互斥），不新建锁基础设施。
- `servers/agent-api/src/services/control-plane-mcp/tools.ts` 之外的控制面协议/鉴权/PAT 作用域：零改动，仅 `trigger_workflow` 传 `creationOrigin:'AUTOMATION'`。
- `servers/agent-api/src/services/workflow/pr-handler-registry.ts`：保持既有 `onWorkflowFinished` 注册与注销语义；由 engine 多监听改造保证与资源 scope 释放互不覆盖，不修改其业务逻辑（必要时仅注释更新 F2）。

#### controller-api（协议中继与能力归一化）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/models/controller.ts` | 修改 | schema 追加 `resourceScopeCapabilities` 子文档（与 agent-api 模型同形，共享集合镜像字段；缺省 null）。 | 提案 §4.2；F10 |
| `servers/controller-api/src/services/resource-scope-capabilities.ts` | 新增 | 不可信载荷白名单归一：`supported`/`cgroupV2`/`dockerProxy` 严格 `=== true`，`platform` 仅允许 `linux|darwin|win32`（超长/非法整体归一为 null 或 false 安全缺省）；返回 `null` 表示旧版/非法不上报。 | 提案 §3.2.1；D13 |
| `servers/controller-api/src/services/resource-scope-relay.ts` | 新增 | `scope:*` 中继：`handleCommand(command)` 校验 `scopeId` ObjectId hex（`/^[a-f0-9]{24}$/`）、`controllerId`、白名单字段，查找在线 socket 定向 emit（`scope:init/release/reconcile`）；非法/离线写 `scope:result:{requestId}`（EX 60）错误回执并发布 `scope:status`；`handleControllerEvent(controllerId,event,payload)` 处理 `scope:adopted`（发布 `scope:status` 事件信封含 `controllerId/scopeId/requestId/success/error/runtime/_meta.traceparent`）、`scope:init:result/release:result/reconcile:result` 写结果键 + 发布状态事件；`registerControllerSocket/unregister`；结构化日志不含敏感路径/命令输出。 | 提案 §3.2.2/§3.2.3；D12；F10 |
| `servers/controller-api/src/services/session-command.ts` | 修改 | 在既有 `session:command` 订阅回调内分派 `scope:init/release/reconcile` 到 `resourceScopeRelayService.handleCommand`（复用同一订阅连接保证与 `acp:*` 的到达序）；`SessionCommandPayload` 白名单追加 `resourceScopeId?`、`scopeId?`、`generation?`、`desired?`；`acp:start/resume/fork/rebuild` 透传 `resourceScopeId`（只在白名单/字符串校验后）。 | 提案 §3.2.2/§3.2.4；D12；F10 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | `startSession` / `resumeSession` / `forkSession` / `rebuildSession` payload 类型与 emit 对象追加可选 `resourceScopeId`（from command, 仅 string 非空）；结果键/错误语义不变；跨服务 fixture 对齐 agent-gear 类型。 | 提案 §3.2.4；F10 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | `RegisterPayload` 追加 `resourceScopeCapabilities?: unknown`；register upsert 写入归一化结果（缺省 null）；注册成功后 `resourceScopeRelayService.registerControllerSocket`；注册 `onEvent` 处理 `scope:adopted` / `scope:init:result` / `scope:release:result` / `scope:reconcile:result`（认证后转 relay）；断连时注销 socket。 | 提案 §3.2.1/§3.2.3；F10 |
| `servers/controller-api/src/services/pty-relay.ts` | 修改 | `PtyTokenClaims` 追加可选 `resourceScopeId?: string`；`parseClaims` 兼容旧 claims（缺失不报错，存在必须 string 否则非法）；`handleOpen` 向 agent-gear `pty:open` 透传 `resourceScopeId`（仅 claims 存在时）；既有强绑定/限速/清理不变。 | 提案 §3.2.4；F8/F17 |
| `servers/controller-api/src/index.ts` | 修改 | `resourceScopeRelayService` 初始化/停止挂接（如需要注册 socket map；命令分派依赖 session-command 启动）；graceful shutdown 清理。 | 提案 §3.2 |
| 对应测试 | 新增/修改 | `resource-scope-capabilities.test.ts`、`resource-scope-relay.test.ts`、`session-command.test.ts`、`acp-session-manager.test.ts`、`socketio.test.ts`、`pty-relay.test.ts`（见 §5 T-WFRS-CTL*）；跨服务 fixture 与 agent-gear 共用真实形状（`__fixtures__`）。 | TDD §4.1；controller-api AGENTS |

#### agent-gear（`packages/agent-controller`）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/scope/errors.ts` | 新增 | 稳定错误码 `CGROUP_UNAVAILABLE` / `DOCKER_PROXY_FAILED` / `SCOPE_NOT_FOUND` / `SCOPE_RELEASE_FAILED` / `SCOPE_RELEASING` / `INVALID_PAYLOAD`；错误类与序列化。 | 提案 §3.3.1/§5.4 |
| `packages/agent-controller/src/scope/metadata.ts` | 新增 | 校验 `scopeId` ObjectId hex；路径固定 `~/.zag/workflow-scopes/<scopeId>.json` 与 `<scopeId>/tmp`、`<scopeId>/docker.sock`（支持选项覆盖根目录供测试）；原子写（同目录临时文件 + rename）、目录 `0700`/文件 `0600`；加载/扫描/删除元数据；字段 `{version:1,scopeId,generation,cgroupPath,tmpPath,composeProjectName,dockerProxy,createdAt,updatedAt}`；不含敏感信息。 | 提案 §4.3/§5.4；D15 |
| `packages/agent-controller/src/scope/cgroup.ts` | 新增 | Linux cgroup v2 操作封装（可注入 fs/exec 便于单测）：检测挂载/可写性、创建 `/sys/fs/cgroup/zag-scope-<scopeId>`、启用 subtree_control（按环境需要）、把 PID 写入 `cgroup.procs`、写 `cgroup.kill=1` 并轮询进程归零、不支持时降级逐个 `cgroup.procs` SIGKILL、移除子树；路径仅由校验后的 scopeId 派生。 | 提案 §5.4.1/§5.4.3；D15 |
| `packages/agent-controller/src/scope/docker-proxy.ts` | 新增 | 轻量 Unix Socket HTTP Proxy：监听域专属 socket；解析/转发 Docker Engine API（含流式响应与 hijack/upgrade 语义）；`POST /containers|networks|volumes/create` 对 JSON 请求体注入 `Labels['zag.scope']=<scopeId>`（保留既有 labels）；其他请求透明透传；检测 `/var/run/docker.sock` 不存在/不可用返回 disabled（不阻断）；按标签 `zag.scope=<scopeId>` 精确清理容器（`force=true` + `v=1` 匿名卷）→ 网络 → 卷，禁止全局 prune；独立子进程/守护方式存活与接管重启（记录 pid/socket 元数据），释放停止并删 socket。 | 提案 §5.4.2/§5.4.3；D15 |
| `packages/agent-controller/src/scope/scope-manager.ts` | 新增 | `ScopeManager`：`init(scopeId,generation)`（幂等；同 scopeId+generation 存活直接返回 runtime；新 generation 先清旧域/重建；创建目录/元数据、启动代理、返回 `{cgroupV2,dockerProxy,tmpPath,proxySocket}`）；`release(scopeId)`（幂等，缺失视为成功 `SCOPE_NOT_FOUND`；按 cgroup→Docker 标签清理→停代理→删 TMPDIR/元数据/目录顺序；partial failure 返回 `success:false + error + details`）；`adopt()`（启动扫描元数据，校验 cgroup/代理存活，必要时在同 socket 路径重启代理，返回 adopted 清单，不杀存活域）；`buildScopeEnv(scopeId, baseEnv)`（注入 `TMPDIR`、`COMPOSE_PROJECT_NAME=zag-scope-<id>`、`DOCKER_HOST=unix://<socket>`，保留既有 secret 脱敏规则）；同 `scopeId` 命令串行（队列），释放后拒绝迟到 init 返回 `SCOPE_RELEASING`/失败；`shutdown()` 仅停止本地监听不释放域（升级/重启不杀）。 | 提案 §5.4；D15 |
| `packages/agent-controller/src/scope/spawn-wrapper.ts` | 新增 | 进程孵化包装：生成/复用域内包装命令（`sh -c`/兼容脚本）先写自身 PID 到 cgroup 再 `exec` 目标命令（保证先入域后 exec，覆盖 `setsid`/`nohup`/双 fork 后代）；PTY 复用同包装；非 Linux/scope 缺失时原样返回命令；不改变 Windows 分支。 | 提案 §5.4.2；D15 |
| `packages/agent-controller/src/acp/spawner.ts` | 修改 | `AcpProcessOptions` 增加可选 `resourceScopeId?`；start 时通过 `ScopeManager` 组合域环境 + 包装命令加入 cgroup；scope 不可用/无元数据且 payload 声明了 scope 时按失败抛出（由 bridge 转 `SPAWN_FAILED`，不静默脱离）；既有 detached/进程组停止逻辑保留。 | 提案 §3.2.4/§5.4.2；D9 |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | `AcpBridgeOptions` 增加可选 `resourceScopeId?`，默认 spawner 路径透传；不改变协议/权限/elicitation 逻辑。 | 提案 §5.4.2 |
| `packages/agent-controller/src/pty-manager.ts` | 修改 | `PtyOpenInput` 增加可选 `resourceScopeId?`；open 时通过 `ScopeManager` 注入域环境并以包装命令启动 Shell；`PtyManagerOptions` 可注入 `resolveScopeEnv`/`wrapCommand` 便于单测；作用域销毁后进程随 cgroup 终止，PTY 自身配额/空闲回收不变。 | 提案 §5.4.2；D15 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | `AcpStartPayload`/`AcpResumePayload`/`AcpForkPayload`/`AcpRebuildPayload` 增加可选 `resourceScopeId`；`createSpawner`/`AcpSessionBridge` 透传；`register` 上报 `resourceScopeCapabilities`（Linux 探测 cgroup v2 可写与 Docker socket 可用性，不支持时对应布尔 false；`supported = platform==='linux' && cgroupV2` 或按能力定义）；注册 `scope:init` / `scope:release` / `scope:reconcile` 事件处理器，调用 `ScopeManager` 并回发 `scope:*:result`；`registered` 后（标准控制器连接）**无论 `manager.adopt()` 是否扫描到本地域，都必须 emit `scope:adopted`（无存活域时明确发送 `{ scopes: [] }`）**，以触发平台缺失域收敛 `DEGRADED` 与当前/旧控制器 `RELEASE_FAILED` 对账补清；`pty:open` 解析 `resourceScopeId` 传给 `ptyManager.open`；未注入 ScopeManager 的旧调用路径保持原行为；scope 域路径不打印敏感路径。 | 提案 §3.2/§5.4/§5.5.10；D15；返工建议 2 |
| `packages/agent-controller/src/index.ts` / `cloud-host/supervisor.ts` | 修改 | 初始化单例 `ScopeManager` 并在标准 controller-api 连接注入（云电脑双连接仅 host 标准连接启用 scope 能力/命令，/worker 连接不处理）；启动前可先 `adopt()` 或注册后上报；进程退出路径不调用 `scope:release`；不新增必填环境变量；错误日志结构化。 | 提案 §5.4.4；D15；F16 |
| `packages/agent-controller/package.json` | 修改 | 按发布窗口递增包版本（能力通过 register 上报，不依赖版本门禁）；若新增 `node-pty` 之外依赖须评审（目标零新增依赖，使用 Node 内置 `http`/`net`）。 | 提案 §2.2；infra |
| 对应测试 | 新增/修改 | `src/scope/*.test.ts`、`spawner.test.ts`、`bridge.test.ts`、`pty-manager.test.ts`、`socketio-client*.test.ts`、`cloud-host/supervisor.test.ts`（见 §5 T-WFRS-GEAR*）；与 controller-api 共用 payload fixture。 | TDD §4.1 |

#### admin-api / cloud-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | **零改动** | 管理后台不承载工作流/工作组运行时资源与控制器连接协议；`controllers` 为只读镜像，能力字段由 controller-api 写入，admin-api 不读写该字段，无新集合/迁移。 |
| `servers/cloud-controller` | **零改动** | 云电脑容器生命周期与 K8s Job 编排不涉及进程域；现有 `RUNTIME_CLASS_NAME=sysbox-runc`（`k8s-job-manager.ts`）已满足 cgroup v2 委托前提（F16）。宿主无 Docker 或 cgroup 不可写由 agent-gear 运行期探测并降级，不阻断工作容器启动。 |

#### agent-controller 与运行时边界说明

- `packages/agent-controller` 即技术方案中的 `agent-gear`（与 controller-api/cloud-controller 同仓维护）；跨服务 fixture 必须两端共用同一份真实 JSON 形状（controller-api AGENTS 约束）。
- 不在一期实现本地 Windows/macOS 隔离；`resourceScopeCapabilities.supported` 上报 false → 平台 `DEGRADED`。

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | 类型增 `ResourceScopeStatus/IsolationMode/Relation/RootKind/StaleBindingStatus/StaleBinding/Runtime/ResourceScope`；`WorkflowInstanceSummaryData`/`WorkflowInstanceData` 增 `resourceScopeRelation/isolationMode/resourceUnreleased`（详情 fragment 选择 `resourceScope` 含全部只读字段但不含宿主路径）；`WorkflowInstanceListFields` 增 `resourceScopeRelation/isolationMode/resourceUnreleased`（不选 `resourceScope`）；`InstantiateWorkflowInput` 增 `isolationMode?`；新增 `RESOURCE_SCOPE_FIELDS` fragment 与 `RELEASE_RESOURCE_SCOPE` / `RETRY_RELEASE_RESOURCE_SCOPE` mutations（返回完整 ResourceScope fragment）。 | 提案 §3.1/§5.6；F12 |
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | `WorkgroupFields`/`WorkgroupDetailFields` 增 `resourceScopeRelation/isolationMode/resourceUnreleased` 与详情 `resourceScope {...}`；`WorkgroupSummaryFields` 增 `resourceUnreleased`；`CreateWorkgroupInput` 类型增 `isolationMode?`；新增 `Workgroup.resourceScope` 选择集（复用 `RESOURCE_SCOPE_FIELDS`）。 | 提案 §3.1.3/§5.6；F13 |
| `apps/agent-web/src/graphql/queries.ts` / `types.ts` | 修改 | `GET_CONTROLLERS` 内联 `controllers { ... }` 选择集追加 `resourceScopeCapabilities { supported cgroupV2 dockerProxy platform }`（仓库不存在共享 `ControllerFields` fragment）；`ControllerData` 类型追加可空字段；`InstantiateWorkflowInput`/`CreateWorkgroupInput` 类型同步。 | 提案 §3.1.4/§5.6 |
| `apps/agent-web/src/graphql/home.ts` | 修改 | **独立补漏**：`HOME_OVERVIEW.controllers` 内联选择集追加 `resourceScopeCapabilities { supported cgroupV2 dockerProxy platform }`（`InstantiateWorkflowDialog` 经 `useHomeOverview()` 读取控制器能力所依赖）；`HOME_WORKFLOW_INSTANCE_FIELDS` 追加 `resourceScopeRelation`、`isolationMode`、`resourceUnreleased`（**不选择完整 `resourceScope`**；侧边栏 `WorkflowsPanel` 与首页活跃工作流列表依赖）；不新增首屏查询。 | 提案 §3.1.4/§5.6；F12 |
| `apps/agent-web/src/graphql/__tests__/home.test.ts`、`__tests__/workflow.test.ts`、`__tests__/workgroup.test.ts`（既有测试路径） | 修改 | T-WFRS-WEB1：选择集断言——`HOME_OVERVIEW.controllers` 含 `resourceScopeCapabilities`、`HOME_WORKFLOW_INSTANCE_FIELDS` 含三字段且不含 `resourceScope`；列表/摘要不选完整 `resourceScope`、详情选全字段、无宿主路径字段；mutation 文档变量/返回字段；codegen 类型契约。 | TDD §4.1 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 零错误。 | frontend-rules L1 |
| `apps/agent-web/src/lib/resource-scope.ts` | 新增 | 纯函数与唯一展示口径：状态文案/语义色映射（`NONE` 未启用、`PROVISIONING` 创建中、`ACTIVE` 生效中、`DEGRADED` 已降级、`RELEASING` 释放中、`RELEASED` 已释放、`RELEASE_FAILED` 释放失败）；`isolationModeLabel`；`resourceScopeSummary`（活跃会话数/子流程/Gateway 计数）；`staleBindingLabel`；`shouldPollScope(status)`（仅 `RELEASING`/`PROVISIONING` 短轮询）；`shouldShowUnreleasedBadge`；`degradeHint` 文案（「当前控制器不支持进程域隔离，仅回收平台侧资源（会话 / 端口映射）」）。 | PRD 功能点 2/5/6；ui-ux-standards |
| `apps/agent-web/src/lib/__tests__/resource-scope.test.ts` | 新增 | T-WFRS-WEB2：7 态文案/视觉、模式标签、降级/失败原因展示文案、旧绑定提示标签、轮询判定、unreleased 标识判定。 | TDD §4.1 |
| `apps/agent-web/src/lib/status-matrix.ts` | 修改 | 增加资源进程域状态视觉映射（复用语义 token，返回 `StatusVisual`，由 `lib/resource-scope.ts` 包装/引用，禁止组件硬编码色值）。 | ui-ux-standards；T-WFRS-WEB2 |
| `apps/agent-web/src/components/workflow/InstantiateWorkflowDialog.tsx` | 修改 | 新增「执行模式」选择（默认云电脑 `SUB_WORKER`，本地/非云电脑 `SHARED`；可显式切换 `SHARED`），提交 `input.isolationMode`；读取所选控制器的 `resourceScopeCapabilities`，`supported !== true` 时展示降级提示但允许提交（仍默认按服务端收敛/显式选择）；保持轮询不卸载、表单草稿与既有摘要逻辑。 | PRD 功能点 2；提案 §5.6；T-WFRS-WEB3 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.test.tsx` | 修改 | T-WFRS-WEB3：默认模式、切换普通共享提交、支持/不支持控制器提示、能力缺失不阻断、既有 Worktree/摘要断言零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 修改 | 新增执行模式选择与提交 `isolationMode`（用户手动建组，默认规则同上）；按所选控制器 `resourceScopeCapabilities` 展示降级提示；不改变 MCP `workgroup_create` 的自动继承语义。 | PRD 功能点 2；提案 §5.6；T-WFRS-WEB4 |
| `apps/agent-web/src/components/workgroup/__tests__/CreateWorkgroupDialog.test.tsx` | 修改 | T-WFRS-WEB4：默认子工作隔离/切换共享/降级提示/提交载荷；既有建组与 Worktree 三态断言零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/resource-scope/ResourceScopePanel.tsx` | 新增 | 根流程/根工作组详情资源面板：状态徽标、降级/失败原因、活跃会话数、`children` 列表（名称+类型链接）、`gateways` 列表（复用服务端 `endpoint`，显示名称/端口/地址）、`staleBindings` 失败旧控制器提示（`controllerName ?? controllerId` + error + `RELEASING`?）、「立即释放资源」（`canRelease`）、「重试释放」（`canRetryRelease` 且 `status=RELEASE_FAILED`）、「重试清理旧控制器残留」（`status=ACTIVE/DEGRADED` 且失败旧绑定；点击调 `retryReleaseResourceScope`，不销毁当前域）；成功条目可折叠展示历史；无 `resourceScope`（普通共享/旧数据）不渲染阻断；`resourceUnreleased` 徽标与快捷释放。 | PRD 功能点 5/6；提案 §5.6；ui-ux-standards |
| `apps/agent-web/src/components/resource-scope/InheritedScopeBadge.tsx` | 新增 | 子流程/子工作组详情展示「继承自根流程进程域」+ `resourceScope.rootName`（根改名后最新）与链接，不提供独立释放/销毁按钮。 | PRD 功能点 1/5；提案 §5.6 |
| `apps/agent-web/src/components/resource-scope/ResourceScopeStatusBadge.tsx` | 新增 | 通用状态徽标（语义 token、`text-xs` 底线、图标非 Emoji）。 | ui-ux-standards |
| `apps/agent-web/src/components/resource-scope/ReleaseResourceScopeDialog.tsx` | 新增 | 归档提醒快捷释放确认/提供「立即释放资源」引导（仅在归档确认流程内使用；不改变其他操作无提醒规则）。 | PRD 功能点 6 |
| `apps/agent-web/src/components/resource-scope/__tests__/ResourceScopePanel.test.tsx` | 新增 | T-WFRS-WEB5~7：7 态渲染/按钮显隐（canRelease/canRetryRelease 服务端单一口径，不自行拼接）、活跃资源摘要、旧控制器失败提示与重试、成功历史折叠、无 scope 不渲染、操作结果收敛与错误提示。 | TDD §4.1 |
| `apps/agent-web/src/pages/WorkflowInstancePage.tsx` | 修改 | 详情页接入资源面板（根/子流程区分：根 `OWNED` 展示面板，子 `INHERITED` 展示继承标识）；归档按钮改为打开归档确认弹窗（`resourceUnreleased` 为 true 时展示提醒与快捷释放「立即释放资源」，仍可确认归档且不自动释放；false 时直接归档或轻量确认）；已归档实例仍展示面板与标识；`RELEASING`/`PROVISIONING` 期间短间隔轮询（复用页面 5s 轮询并保持 `loading && !data` 不卸载）；删除确认补资源释放/Worktree 既有说明；子流程无独立释放按钮。 | PRD 功能点 5/6；提案 §5.6；T-WFRS-WEB5/8/9 |
| `apps/agent-web/src/components/workflow/WorkflowTopBar.tsx` / `WorkflowInstanceCard.tsx` | 修改 | 顶栏/列表卡片展示「资源未释放」标识（由 `resourceUnreleased` 单一口径，不自行推断）与磁贴跳转资源面板；保持两行卡片/截断规范。 | PRD 功能点 6；ui-ux-standards |
| `apps/agent-web/src/pages/__tests__/WorkflowInstancePage.test.tsx` / `WorkflowInstanceCard` 相关测试 | 修改 | T-WFRS-WEB7~9：归档提醒（有/无未释放）、仍要归档不自动释放、已归档仍可释放/重试、子流程继承标识无按钮、资源未释放标识随释放收敛、轮询不抖动；既有断言回填新增查询字段。 | TDD §4.1 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | 工作组详情接入资源面板/继承标识；归档/删除弹窗复用 `WorkgroupArchiveDialog`；归档确认含资源未释放提醒与快捷释放；已归档保留标识与操作入口；子工作组无销毁按钮。 | PRD 功能点 5/6；提案 §5.6；T-WFRS-WEB5/7/8 |
| `apps/agent-web/src/components/workgroup/WorkgroupArchiveDialog.tsx` | 修改 | 增加可选 `resourceUnreleased` 与 `onReleaseResource`：`resourceUnreleased=true` 时展示提醒文案「该工作组仍有未释放的后台进程/服务、子流程或网关资源」+「立即释放资源」快捷入口；保留「仍要归档/删除」确认；当用户在弹窗内勾选 `destroyWorktrees` 且资源未释放时追加交互提示「域内活跃进程可能占用目录句柄导致 Worktree 清理失败，建议先释放进程域」（不阻断、不自动释放）；统计 Worktree 数量口径不变（`cleanupRetryable`）。 | PRD 功能点 6；审核待确认 2；D7 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupArchiveDialog.test.tsx` | 修改 | T-WFRS-WEB7：有/无未释放提醒、快捷释放回调、仍归档提交、勾选销毁 Worktree 时的次级提示、既有 Worktree 计数断言零回归。 | TDD §4.1 |
| `apps/agent-web/src/pages/__tests__/WorkgroupPage.test.tsx` | 修改 | T-WFRS-WEB7/8：归档/删除弹窗接入与快捷释放、资源面板展示、子组继承标识、已归档仍可手动释放/重试、刷新摘要。 | TDD §4.1 |
| `apps/agent-web/src/components/sidebar/WorkflowsPanel.tsx` / `WorkgroupsPanel.tsx` | 修改 | 列表条目展示 `resourceUnreleased` 标识（不新增首屏请求，沿用既有列表字段；归档段仍按需展开无计数）；保持卡片两行截断。 | PRD 功能点 6；ui-ux-standards |
| `apps/agent-web/src/pages/WorkflowsIndexPage.tsx` | 修改 | 集中列表条目展示「资源未释放」标识（`WorkflowInstanceListFields` 已带字段），筛选/分页不变。 | PRD 功能点 6 |
| `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` 及新增 browser 测试 | 修改/新增 | L2 真实浏览器：资源面板窄视口无横向溢出、长 error/rootName 换行、按钮不溢出、归档提醒弹窗可操作；维护 UI 规范守卫（≥12px、语义 token）。 | frontend-rules；T-WFRS-WEB-B1 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台 `agent-web` 用户工作台与 agent-api / controller-api；`admin-web` 无工作流/工作组/资源进程域页面，codegen 仅加载 `contracts/admin-*.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | 新增 `045-resource-scope-indexes.ts` 并注册到 `servers/agent-api/src/index.ts` 启动迁移列表（详见 §6）；无数据回填；生产 `autoIndex=false` 依赖迁移创建新索引。 |
| 契约/代码生成 | 契约增量 → agent-api 手写 schema 双写 → `pnpm --dir apps/agent-web run graphql:codegen` 再生成 `generated/*.ts`；`graphql:check` + `tsc -b` 门禁。 |
| 依赖 | 零新增 npm 依赖：agent-gear 使用 Node 内置 `http/net/fs/child_process`；agent-api 复用 `KeyedMutex`/Redis/Mongoose；controller-api 复用 `publishJson`/Socket.IO。 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images/worker` 零修改；云电脑 Sysbox runtime 已由 `servers/cloud-controller/src/services/k8s-job-manager.ts` 按 `RUNTIME_CLASS_NAME` 配置（F16）。部署前提：Sysbox 委托 `/sys/fs/cgroup` 可写；宿主 Docker Socket 可选；缺失时 agent-gear 上报/降级不阻断。 |
| 日志 | 字段遵循 `contracts/observability.md`，新增/复用字段：`resourceScopeId`/`scopeId`/`rootKind`/`rootId`/`releaseReason`/`controllerId`/`status`/`releaseAttempts`/`durationMs`/`errorCode`；仅记录 `cgroupPath`/`tmpPath`/`proxySocket` 是否存在的布尔或脱敏摘要，不打印宿主敏感路径、命令输出、凭据。事件：`resource-scope-init-success`(info)、`resource-scope-init-degraded`(warn)、`resource-scope-release-start`(info)、`resource-scope-release-result`(info/warn)、`resource-scope-retry-result`(info/warn)、`resource-scope-adopted-reconcile`(info)、`resource-scope-continuation`(info)、`resource-scope-stale-binding-cleaned`(info)、`resource-scope-children-converged`(info)、`resource-scope-platform-cleanup-failed`(warn，错误进 `err`)、`resource-scope-audit`(`component:'audit'`，手动释放/重试含 userId/tenantId/resourceScopeId/rootKind/rootId/result)。高频初始化/释放内部细节用 `debug`。 |
| 链路 | `withSpan` 新增 span：`resource-scope.init`、`resource-scope.release`、`resource-scope.reconcile`、`resource-scope.continuation`；属性含 rootKind/status/controllerId/releaseReason/清理计数与耗时；不逐条给 `scope:status` 事件开 span。 |
| 审计 | 手动释放/重试记录 `component:'audit'`（不含任何凭据/路径）；控制器侧释放 details 计数落结构化日志便于定位部分失败。 |
| 环境变量 | **无新增/无变更**：agent-api/controller-api/agent-gear 不新增必填环境变量；初始化/释放超时 30s/60s、并发上限 10、轮询间隔为代码常量（可由构造参数注入测替身，不暴露 env）。沿用既有 `MONGODB_URI`/`REDIS_URL`/`PUBLIC_BASE_URL`/`CONTROLLER_API_PUBLIC_ENDPOINT` 等与 `contracts/observability.md` OTel 变量。 |
| 版本/发布 | agent-gear 能力通过 `register` 上报（不依赖版本硬门禁）；按发布窗口递增 `packages/agent-controller/package.json` 版本；发布顺序与回滚见 §7。 |
| 监控告警 | 见 §7.3（初始化降级率、释放失败数、旧绑定失败数、对账失败、超时、平台清理失败、孤儿 cgroup/标签资源巡检）。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/resource-scope/*.test.ts`、`models/resource-scope.test.ts`、`migrations/045-*.test.ts` | 新增 | T-WFRS1~16（见 §5） | TDD §4.1 |
| `servers/agent-api/src/services/workflow/{engine,instance,continuation,admin-tools}.test.ts`、`services/workflow/orchestrator.test.ts`、`services/workgroup/{service,summary}.test.ts`、`services/session.test.ts`、`services/pty-token.test.ts`、`services/gateway*.test.ts`、`services/control-plane-mcp/tools*.test.ts`、`graphql/**/*.test.ts` | 修改/新增 | 回填新增字段/断言与 T-WFRS9~15；确保既有工作流/工作组/会话/网关行为零回归 | TDD §4.1；common-rules Test Pitfalls |
| `servers/controller-api/src/services/{resource-scope-capabilities,resource-scope-relay,session-command,acp-session-manager,socketio,pty-relay}.test.ts` | 新增/修改 | T-WFRS-CTL1~4；跨服务 fixture 与 agent-gear 共用 | TDD §4.1；controller-api AGENTS |
| `packages/agent-controller/src/scope/*.test.ts`、`acp/{spawner,bridge}.test.ts`、`pty-manager.test.ts`、`socketio-client*.test.ts`、`cloud-host/supervisor.test.ts` | 新增/修改 | T-WFRS-GEAR1~7；注入 fs/exec/http/clock 替身，避免真实 cgroup/Docker 依赖；Linux 路径单测模拟 | TDD §4.1 |
| `apps/agent-web/src/**/__tests__/*.test.{ts,tsx}`、`*.browser.test.tsx` | 新增/修改 | T-WFRS-WEB1~9 / T-WFRS-WEB-B1 | frontend-testing-architecture |
| `tests/api/src/agent-api/workflow-resource-scope.test.ts` | 新增 | API-WFRS1~N（细则见独立 spec） | 提案 §9；z-test |
| `tests/api/src/agent-api/workflow-resource-scope-support.ts` | 新增 | fake controller（scope:init/release/reconcile 应答、capability 变体、延迟/失败/部分失败/忽略）、Redis 订阅、DB 直读/直写夹具、GraphQL/MCP 请求 helper | tests/api AGENTS |
| 既有套件回归 | 回归 | `servers/agent-api`、`servers/controller-api`、`packages/agent-controller` 全量单测；`apps/agent-web` unit+browser；`tests/api` 串行全量（重点 workflow/workflow-continuation/workgroup/workgroup-stability-hardening/controller/pty-terminal/session-command）；既有断言按新增字段/监听语义回填 | common-rules |
| E2E | **零新增** | 真实 cgroup/Docker 清理与 60s 超时依赖宿主环境，由 unit + controller/agent-gear 协议单测 + L3 API fake controller 覆盖；前端交互与布局由 L2 browser 覆盖，避免引入不确定性与长耗时黄金路径（frontend-testing-architecture §6） | frontend-testing-architecture；common-rules Test Pitfalls |
| 领域模型回写 | 修改 | 实现期以代码为准：`docs/knowledges/domain/E0-资源进程域/01-聚合与实体.md` 第 62 行「最后控制器」→「当前控制器」；索引清单补 `{'staleBindings.controllerId':1,'staleBindings.status':1}`；若实际实现与领域模型其它口径不一致则同分支回写并更新索引/上下文地图 | 审核待确认 4；common-rules Domain Model Sync |
| 独立 spec 交付 | 新增 | `docs/engineering/plan/20261214-feat-workflow-resource-scope-api-spec.md`（独立可执行 API 集成测试 spec） | 本节点要求 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/用例与断言/失败判定）见独立交付物 [[20261214-feat-workflow-resource-scope-api-spec.md]]。
## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构；**RED 状态不重构**。

- **红（先写测试）落点**：
  - Phase 0 契约：`resource-scope.test.ts` + 既有 schema 双写守卫先红（类型/字段/mutation/枚举双向同现）；`graphql:codegen` 生成的类型在测试中先引用。
  - Phase 1 数据层：模型 schema/index/插件测试先红（唯一根索引、staleBindings 复合索引、`resourceWorkspaceId` 工作区插件、字段默认值）；迁移 045 幂等测试先红。
  - Phase 2 核心服务：`state-machine.test.ts`（派生布尔/默认模式/合并）、`service.test.ts`（归属矩阵、CAS、幂等、补偿释放、旧绑定单飞、对账、重激活）、`command-client.test.ts`（结果键/超时）、`platform-cleanup.test.ts`（显式过滤、内部 `closeByResourceScope` 无 ALS/离职成员团队租户不漏清、失败继续）、`read-model.test.ts`（批量/不 N+1/rootName/路径不暴露/INHERITED 恒 false）。
  - Phase 3 集成：`engine.test.ts` 多监听与上下文脱离先红；`workflow/instance.test.ts`、`continuation.test.ts`、`orchestrator.test.ts`、`workgroup/service.test.ts`、`summary.test.ts`、`session.test.ts`（create/resumeLocked 均 ensureProvisioned + closeByResourceScope）、`pty-token.test.ts`、`gateway*.test.ts`、`resolvers/*.test.ts`、`services/workflow/admin-tools.test.ts`（MCP ResourceScopeError→AdminToolError）各自先补行为断言。
  - Phase 4 controller-api：能力归一化白名单（非法/缺失/严格 true）、scope 命令校验与定向 emit、结果键 EX 60/`scope:status` 事件、acp/pty 透传与旧 claims 兼容先红。
  - Phase 5 agent-gear：元数据原子写与权限、cgroup 创建/入域/kill/降级、Docker 代理打标/清理/无 Docker 降级、同域命令串行与释放后迟到 init 拒绝、重启 adopt 不杀域、spawner/PTY 包装、socket 能力与事件先红。
  - Phase 6 agent-web：`lib/resource-scope.test.ts` 文案/视觉纯函数先红；GraphQL 选择集断言；Instantiate/CreateWorkgroup 模式选择与降级提示先红；ResourceScopePanel 7 态/按钮口径/旧绑定提示先红；归档提醒与 `destroyWorktrees` 次级提示先红；页面集成与 browser 溢出断言先红。
  - Phase 7 API spec：`tests/api/src/agent-api/workflow-resource-scope.test.ts` 按独立 spec 先落 fake controller/夹具再逐组实现断言。
- **绿（最小实现）**：每次只让当前行为通过；例如先让 `DEGRADED + RELEASE_FAILED staleBinding → resourceUnreleased=true` 通过，再补 `canRetryRelease`/`retry` 分支；先让 `PROVISIONING→RELEASED` 失败补偿重发 released 通过，再补 agent-gear 串行 reject late init。
- **重构（全绿后）**：收敛单一来源——`state-machine.ts` 为派生布尔唯一实现；`service.ts` 为 ResourceScope 唯一写方与状态迁移入口；`command-client.ts` 为 scope 命令/结果等待唯一出口；`platform-cleanup.ts` 为递归清理唯一实现；`read-model.ts` + loaders 为读模型唯一装配点；`scope-manager.ts` 为宿主域唯一管理入口；`spawn-wrapper.ts` 为进程入域唯一包装；前端 `lib/resource-scope.ts` 为状态文案/按钮/提示唯一映射。
- **状态语义演进回填断言（common-rules Test Pitfalls）**：
  - `registerHooks` 改为多监听后，检索 `engine.test.ts` 中假设二次注册覆盖的断言并按「追加且按注册序调用」回填；确认 `prHandlerRegistry` 与 `workflow-hooks` 都收到完成事件。
  - Session / WorkflowInstance / Workgroup / Gateway / Controller 模型新增字段后，回填 `session.test.ts`、`instance.test.ts`、`workgroup/service.test.ts`、`gateway.test.ts`、`controller.test.ts`、`tests/api` 既有 GraphQL 选择集的精确字段断言（新增字段不破坏既有断言时仅在需要时补选）。
  - `gatewayService.create` 签名追加可选参数后，回填 `gateway.test.ts` / `gateway-tools.test.ts` 的 `toHaveBeenCalledWith` 断言（避免参数数量失配）。
  - `workflowEngine.registerHooks` 多监听语义可能改变 mock 调用次数，逐一回填相关单测与 `tests/api` 中完成路径断言。
  - `SessionService.create` 在 scopeId 存在时触发 `ensureProvisioned`：单测 mock 需提供可解析的 ResourceScope（或显式 mock 服务返回 DEGRADED/ACTIVE），避免未 mock 导致 `session.test.ts` 全红；无 scopeId 的存量用例保持零变化。
  - `controller-api` 与 `agent-gear` 协议 fixture 变更必须两端同步替换，不允许各自 mock 通过（controller-api AGENTS）。
  - 测试状态隔离：新增 API 套件每个用例独立用户/fake controller/工作流/工作组；使用 `waitFor` 轮询收敛，禁止固定 sleep 替代等待；慢超时用例集中套件末尾并标 `~60s`（见独立 spec）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

上游已在本分支同一 PR 新增/更新领域模型（E0 + 16 份受影响上下文，见头部领域模型影响）。本计划**不新增领域事实**；实现期必须以代码为准核对以下口径，发现不一致在本分支回写（领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档）：

1. **ResourceScope 聚合与索引**（`E0/01`）：字段默认值/枚举、唯一 `{rootKind,rootId}`、`applyTenantScope + applyWorkspaceScope(workspaceField:'resourceWorkspaceId')`、`staleBindings` 子文档与失败项语义 → 对应 `models/resource-scope.ts` / 迁移 045。**回写项（D6/D14）**：索引清单补 `{'staleBindings.controllerId':1,'staleBindings.status':1}`（`resource_scope_stale_bindings_reconcile`）；第 62 行「自动覆盖最后控制器的 `RELEASE_FAILED` 域」改为「当前控制器的 `RELEASE_FAILED` 域」（审核待确认 4）。
2. **状态机与释放编排**（`E0/00`、`E0/01`）：`NONE/PROVISIONING/ACTIVE/DEGRADED/RELEASING/RELEASED/RELEASE_FAILED` CAS 迁移；`PROVISIONING→RELEASING` 必须下发幂等 release；`ensureProvisioned` ACTIVE CAS 失败强制补偿；`DEGRADED/NONE` 须清失败旧绑定才可 `RELEASED`；`ACTIVE/DEGRADED` 带失败旧绑定仅重试旧绑定且不销毁当前域；`RELEASED` 不变量；**重新激活覆盖 create/resume(`ORIGINAL_SESSION`/interrupt-retry)/`acp:rebuild` 全路径（`RELEASED/NONE → PROVISIONING → ACTIVE`，`generation+1`）** → 对应 `resource-scope/service.ts` + `state-machine.ts` + `session.ts` + `checkpoint-service.ts`。
3. **归属/递归/跨控制器/自动化**（`E0/00`、`60-工作流`、`C0-工作群组`）：`USER` 根 `OWNED`、`SESSION` 继承 `INHERITED`、`AUTOMATION`（含 control-plane `trigger_workflow`）不建域；跨控制器派生 `RESOURCE_SCOPE_CONTROLLER_MISMATCH`（MCP admin 工具经 `AdminToolError` 透出 code）；子流程终态不触发根释放 → 对应 `resolveRootForCreation` + `instance.ts`/`workgroup/service.ts` + `control-plane-mcp/tools.ts` + `issues-event-handler.ts` + `admin-tools.ts`。
4. **会话/PTY/Gateway 绑定与双重门控**（`50-会话与交互`、`70-模型网关`）：Session/Gateway 继承 `resourceScopeId`；`acp:start/resume/fork/rebuild` 与 PTY 令牌/`pty:open` 仅在 `ACTIVE && session.controllerId===scope.controllerId` 携带；`resume`/`acp:rebuild` 前按需 `ensureProvisioned` 覆盖重激活；后台关闭走 `closeByResourceScope` 显式租户/工作区（无 ALS 可用）；分叉/普通/接力会话 null；单节点 DONE 不释放 → 对应 `session.ts`/`checkpoint-service.ts`/`pty-token.ts`/`resolvers/session.ts`/`gateway.ts`/`gateway-tools.ts`。
5. **控制器能力与命令通道**（`30-控制器`、`02-上下文地图` §3.12）：`Controller.resourceScopeCapabilities` 白名单归一化；`scope:init/release/reconcile` 与上行 `scope:adopted/*:result`；`scope:result:{requestId}` EX 60；`scope:status` → 对应 controller-api `resource-scope-relay.ts`/`socketio.ts` 与 agent-gear `ScopeManager`/`socketio-client.ts`。
6. **接续换绑/对账/多租户清理**（`E0/00`、`02-上下文地图`）：接续换绑写 `staleBindings`、清 runtime、更新 controllerId、`generation+1`、`status=NONE`；`scope:adopted`（含无存活域 `scopes: []`）自动补清当前控制器 `RELEASE_FAILED` 与匹配本控制器失败旧绑定（含软删根）并将平台 ACTIVE 但本地缺失域收敛 `DEGRADED`+原因；后台递归查询显式 `resourceScopeId + tenantId + resourceWorkspaceId`（Gateway 仅 `tenantId`），**会话/成员关闭一律走受控内部入口 `closeByResourceScope`（显式 `{_id, resourceScopeId, tenantId, workspaceId}`，不依赖 ALS/成员在职态）；完成钩子调度脱离请求 `WorkspaceContext` 与实例锁 ALS** → 对应 `platform-cleanup.ts`/`session.ts`/`service.ts`/`workflow-hooks.ts`/`continuation.ts`。
7. **读模型与列表边界**（`E0/01`、`60-工作流`、`C0-工作群组`、`50-会话与交互`）：`resourceUnreleased = status ∈ {PROVISIONING,ACTIVE,DEGRADED,RELEASING,RELEASE_FAILED} || staleBindings.some(RELEASE_FAILED)`（**仅对 `resourceScopeRelation === 'OWNED'` 根实体派生；`INHERITED` 子流程/子工作组与共享模式恒 false**）；`canRelease = status ∈ {ACTIVE,DEGRADED}`；`canRetryRelease = status===RELEASE_FAILED || (status ∈ {ACTIVE,DEGRADED} && staleBindings.some(RELEASE_FAILED))`；`rootName` 读侧回查最新名称回退快照；home/分页/`workgroupSummaries` 不装配完整 scope 仅对 OWNED 根批量派生 → 对应 `read-model.ts` + loaders + resolvers + `summary.ts`。
8. **执行侧本地状态**（`E0/01` 执行侧表）：元数据路径/字段/权限/原子写、cgroup v2 子树、专属 TMPDIR/Compose 名、Docker 染色代理 socket 与标签清理、重启 adopt 不误杀、无 Docker 优雅降级、registered 后即使无本地域也上报 `scope:adopted({scopes:[]})` → 对应 `packages/agent-controller/src/scope/*` + `socketio-client.ts`。
9. **平台共享集合约束**（`30-控制器`、`02-上下文地图` §共享数据）：`ResourceScope` 仅 agent-api 写；`controller-api` 仅共写 `controllers.resourceScopeCapabilities`；`cloud-controller`/`admin-api` 零改动 → 核对无越权写集合。
10. **实现中回写纪律**：任何实现与领域模型字段/状态/错误码不一致，以代码事实为准回写对应上下文文档；同步更新 `docs/knowledges/domain/00-领域模型库-索引.md`（如描述需调整）与 PR 说明。审核待确认 4 的两处回写必须在本分支落地。

## 5. 测试矩阵

> 命名空间 **WFRS**（Workflow Resource Scope）：`T-WFRS*` 后端单测、`T-WFRS-CTL*` controller-api、`T-WFRS-GEAR*` agent-gear、`T-WFRS-WEB*` 前端 unit、`T-WFRS-WEB-B*` 真实浏览器、`API-WFRS*` API 集成。全仓检索 `WFRS` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| agent-api unit | T-WFRS1 | 状态派生纯函数 | `resourceUnreleased`/`canRelease`/`canRetryRelease` 全状态 × staleBindings 组合；runtime 仅 ACTIVE 透出且无宿主路径；默认隔离模式云电脑 SUB_WORKER / 非云电脑 SHARED；scopeId ObjectId hex；旧绑定合并去重 |
| agent-api unit | T-WFRS2 | 归属与递归 | `USER` 根 OWNED；`SHARED` 不建文档；`SESSION` 继承同 scopeId INHERITED 且忽略 isolationMode；多层递归同 scope；跨控制器 `RESOURCE_SCOPE_CONTROLLER_MISMATCH`；`AUTOMATION`（含 control-plane）不建域 |
| agent-api unit | T-WFRS3 | 模型与索引 | 字段默认值；unique `{rootKind,rootId}`；staleBindings 复合索引；tenant/workspace 插件生效（workspaceField=resourceWorkspaceId）；Controller 能力字段 schema |
| agent-api unit | T-WFRS4 | `ensureProvisioned` | 能力不支持直接 DEGRADED 不下发 init；init 成功 CAS→ACTIVE generation+1；init 失败/超时→DEGRADED 记录原因；并发单飞只发一次 init；`PROVISIONING→ACTIVE` CAS 失败（已 RELEASING/RELEASED/DEGRADED）强制补偿重发幂等 `scope:release`（不因 RELEASED 短路）；`RELEASED→PROVISIONING` 新域 |
| agent-api unit | T-WFRS5 | 释放状态机与重试 | CAS 源/目标白名单；`RELEASING`/`RELEASED` 幂等返回；并发释放仅一个赢家；`PROVISIONING` 在途必须发 release；`DEGRADED/NONE` 带失败 staleBindings 不可直接 RELEASED；ACTIVE/DEGRADED 带失败旧绑定仅重试旧绑定不销毁当前域 + `arrayFilters` 条件更新；旧绑定单飞防并发重复下发；失败收敛 `RELEASE_FAILED + releaseError` 且不回滚平台清理；retry 全量重跑幂等；只读工作区拒绝零副作用 |
| agent-api unit | T-WFRS6 | 平台侧递归清理 | 查询显式含 `resourceScopeId+tenantId+resourceWorkspaceId`（Gateway 仅 tenant）；会话/子工作组成员清理走 `closeByResourceScope` 显式 `_id+resourceScopeId+tenantId+workspaceId`，**无 ALS/离职成员（`resolveSessionWorkspaceByDoc` 返回 null/成员已移出团队）团队租户下不漏清、不因 tenant-scope 回退 tenantId=userId**；子工作流 RUNNING/REWORK→FAILED(RESOURCE_SCOPE_RELEASED) 清重试；子工作组活跃成员 DESTROYED（HUMAN 例外）+归档；未结束会话 ended + 撤销 endpoint/revokeApiKeys/pruneCheckpoints + `acp:stop` 且 `suppressFallback` 不触发节点重试；Gateway 删除+tunnel:close；有界并发；单项失败收集继续；重复执行幂等 |
| agent-api unit | T-WFRS7 | Scope 命令客户端 | `scope:init/release/reconcile` 发布 `session:command` 白名单；等待 `scope:result:{requestId}`；init 30s / release 60s 超时（fake timers）；结果缺失/非法结构/失败回执结构化返回；日志不含敏感路径 |
| agent-api unit | T-WFRS8 | 读模型与列表边界 | 详情批量装配（活跃会话数/children/gateways/rootName 最新回退/staleBindings controllerName 缺失 null/派生布尔）；列表/home/分页/summary 不装配完整 scope 仅批量派生 `resourceUnreleased`；**`INHERITED` 派生子流程/子工作组恒 `false`，仅 `OWNED` 根按 scope 派生**；查询次数不随行数线性增加；`RELEASED` 无失败旧绑定；runtime 不暴露路径 |
| agent-api unit | T-WFRS9 | Engine 多监听 | 多个 `onWorkflowFinished` 监听均按注册序调用；单监听异常不影响其余监听与工作流 DONE 落库；PR 注销监听与资源释放监听同时收到完成事件；既有节点/转移测试零回归 |
| agent-api unit | T-WFRS10 | 工作流生命周期集成 | GraphQL 手动实例化 USER 建域/共享不建域；MCP admin 工具 SESSION 继承；**MCP admin `ResourceScopeError` 转 `AdminToolError`（`RESOURCE_SCOPE_CONTROLLER_MISMATCH` 返回 `isError:true` + JSON code/message，不落顶层 INTERNAL_ERROR）**；control-plane/issues AUTOMATION 不建域；完成钩子 best-effort 触发且不阻塞转移（脱离请求 WorkspaceContext/锁 ALS）；删除根先平台收尾+控制器释放再清 Worktree；归档不释放；子流程删除/归档/完成不触发根释放；接续换绑写 staleBindings/清 runtime/更新 controllerId/status NONE/generation+1；`resume`/`acp:rebuild` 路径 RELEASED/NONE 重激活 generation+1 |
| agent-api unit | T-WFRS11 | 工作组生命周期集成 | 用户建组 USER 默认模式与共享模式；MCP `workgroup_create` SESSION 继承；成员会话带 scopeId；子组终态不释放；归档不释放仅提醒/标识；删除根释放顺序与 `destroyWorktrees` 失败不回滚软删；`assembleViews`/`summary` 派生字段 |
| agent-api unit | T-WFRS12 | 会话/PTY 绑定与门控 | `SessionService.create` 内部 scopeId 落库；**`create` 与 `resumeLocked`（覆盖 `ORIGINAL_SESSION` rework/resume 与 interrupt-retry）以及 `checkpoint-service acp:rebuild` 在 scope `NONE`/`RELEASED` 且 controller 匹配时均先 `ensureProvisioned`（`RELEASED/NONE → PROVISIONING → ACTIVE`，`generation+1`）再门控**；publish `acp:start`/`acp:resume`/`acp:rebuild`/`acp:fork` 门控 `ACTIVE && controllerId 一致` 才带 scopeId，否则省略但保留 Session.resourceScopeId；`createSessionPtyToken` claims 门控写入；`closeByResourceScope` 显式过滤+无 ALS 可用；`close` reason/suppressFallback 不触发节点重试 |
| agent-api unit | T-WFRS13 | Gateway 继承与清理 | `gateway_create_endpoint` 从调用会话继承 scopeId 落库；普通/共享会话 null；`deleteByScope` 仅按 scopeId+tenant 删除并逐条发 `tunnel:close`；失败记录不抛 |
| agent-api unit | T-WFRS14 | 接续旧绑定与控制器对账 | `onControllerAdopted`：根已终态/软删/已释放/RELEASING 下发 release；平台 ACTIVE 但本地未接管且无存活域→DEGRADED+原因；当前控制器 RELEASE_FAILED 域自动补发并按结果收敛；匹配本控制器 staleBindings RELEASE_FAILED 自动补清/失败保留原因；软删根同样可自动补清；不误杀活跃根 |
| agent-api unit | T-WFRS15 | GraphQL 契约/resolver/权限 | 契约↔手写 schema 双写；`releaseResourceScope` 仅 OWNED 且 ACTIVE/DEGRADED，RELEASING/RELEASED 幂等，其余 INVALID_STATE；`retryReleaseResourceScope` 允许状态；子流程/共享模式 NOT_ROOT；不存在/无权限 NOT_FOUND；只读工作区 `global workspace is read-only` 零副作用；未登录拒绝；错误 `extensions.code` 与审计日志；`Controller.resourceScopeCapabilities` null/真实值 |
| agent-api unit | T-WFRS16 | 迁移 045 | 索引清单完整（含 unique root 与 staleBindings 复合）、重复执行幂等零变化；固定索引名避免冲突；无数据回填 |
| controller-api unit | T-WFRS-CTL1 | 能力白名单归一化 | 严格 `===true`；非布尔/字符串 true 归一 false；`platform` 仅枚举 `linux|darwin|win32`；超长/对象/非法整体安全缺省 null；旧版缺省 null；写入 controllers 镜像字段 |
| controller-api unit | T-WFRS-CTL2 | scope 命令/结果中继 | `session:command` 分派 scope:*（与 acp:* 同订阅连接保序）；scopeId 非 ObjectId hex 拒绝并写错误结果键；payload 白名单；离线控制器写失败结果键+状态事件；结果事件写 `scope:result:{requestId}` EX 60 + 发布 `scope:status` 信封（含 controllerId/scopeId/requestId/success/error/runtime/_meta.traceparent）；`scope:adopted` 发布状态事件；scope:release 缺失视为幂等成功 |
| controller-api unit | T-WFRS-CTL3 | acp 透传/兼容 | `acp:start/resume/fork/rebuild` 仅透传字符串 `resourceScopeId`，缺失时旧行为；与 agent-gear 同一 fixture 字段形状校验；不改变结果键语义 |
| controller-api unit | T-WFRS-CTL4 | PTY claims/透传 | claims 旧格式无 resourceScopeId 可解析；新格式带 string 透传 `pty:open`；非 string 视为非法 rejected；强绑定/限速/断连清理不变 |
| agent-gear unit | T-WFRS-GEAR1 | 元数据与校验 | 路径 `<scopeId>.json` / `<scopeId>/tmp` / socket；scopeId 非法拒绝；目录 0700/文件 0600；临时文件同目录 rename 原子写；adopt 扫描忽略损坏/非 scopeId 文件；删除元数据/目录幂等 |
| agent-gear unit | T-WFRS-GEAR2 | cgroup v2 操作 | 可写检测/子树创建/attach PID/kill=1/等待归零/移除；不可用返回 `CGROUP_UNAVAILABLE`；无 cgroup.kill 时回退逐 PID SIGKILL；路径注入防护 |
| agent-gear unit | T-WFRS-GEAR3 | Docker 染色代理 | 容器/网络/卷 create 注入 `Labels['zag.scope']` 保留既有 labels；其他请求透传与流式响应；无 docker.sock 返回 disabled 不阻断；按标签清理容器 force+v=1 → 网络 → 卷，不调用全局 prune；代理独立存活/接管重启 |
| agent-gear unit | T-WFRS-GEAR4 | ScopeManager 生命周期 | init 幂等同 generation 返回既有 runtime；新 generation 先清旧；release 幂等（SCOPE_NOT_FOUND 视为成功）；部分失败 `success:false+error+details`；同 scopeId init/release 串行；释放后迟到 init 拒绝；shutdown 不释放域 |
| agent-gear unit | T-WFRS-GEAR5 | Socket 协议与能力上报 | register payload 含 capability 探测结果；Linux 不可用 cgroup/docker 布尔 false；scope:* 命令接收回发结果；registered 后 emit scope:adopted，**本地无任何存活域时也必须发送 `scope:adopted({ scopes: [] })`**；旧调用路径/worker 连接不启用 scope；payload 白名单校验 |
| agent-gear unit | T-WFRS-GEAR6 | Spawner/Bridge/PTY 入域 | 带 resourceScopeId 时环境注入 TMPDIR/COMPOSE_PROJECT_NAME/DOCKER_HOST 且保留 secret 脱敏；包装命令先入 cgroup 后 exec（模拟）；无本地元数据且声明 scope 时启动失败 `SPAWN_FAILED`；PTY 注入同域；不带 scope 旧行为零回归 |
| agent-gear unit | T-WFRS-GEAR7 | 重启接管 | 启动 adopt 读取存活元数据上报 adopted；不调用 release/不杀存活 cgroup/容器；代理进程死亡时原路径重启；本地缺失域不伪造 |
| agent-web unit | T-WFRS-WEB1 | GraphQL 选择集/类型 | 列表/摘要不选完整 resourceScope；详情选全字段且无宿主路径；mutation 文档/返回；codegen 类型与契约一致 |
| agent-web unit | T-WFRS-WEB2 | 展示纯函数与状态矩阵 | 7 状态文案/语义色（无硬编码色值）；模式标签；降级/失败原因；旧绑定提示；轮询判定；unreleased 标识判定；`text-xs` 以上 |
| agent-web unit | T-WFRS-WEB3 | 工作流实例化模式选择 | 云电脑默认 SUB_WORKER，可切 SHARED 并提交；不支持控制器展示降级文案但不阻断；本地默认 SHARED；既有 Worktree/摘要/校验零回归 |
| agent-web unit | T-WFRS-WEB4 | 工作组创建模式选择 | 同上口径；提交 `isolationMode`；MCP 派生不受影响；既有三态 Worktree 断言零回归 |
| agent-web unit | T-WFRS-WEB5 | 资源面板 | 7 态徽标与 reason；活跃会话数/子流程/Gateway 列表（用服务端 endpoint）；按钮仅按 `canRelease`/`canRetryRelease`/失败旧绑定语义展示；「立即释放」/「重试释放」/「重试清理旧控制器残留」调用与收敛；成功旧绑定折叠；无 scope 不渲染；错误就地提示 |
| agent-web unit | T-WFRS-WEB6 | 继承标识 | INHERITED 显示「继承自根流程进程域」+ rootName 最新 + 链接；无独立释放/销毁按钮；共享模式无降级误报 |
| agent-web unit | T-WFRS-WEB7 | 归档提醒与 Worktree 交互 | 根流程/根工作组 `resourceUnreleased=true` 展示提醒与快捷释放；仍归档不自动释放；false 不提醒；勾选 `destroyWorktrees` 且未释放时展示次级提示但不阻断；已归档仍可释放/重试与标识收敛 |
| agent-web unit | T-WFRS-WEB8 | 列表/详情未释放标识 | `resourceUnreleased` 徽标在活跃/归档列表卡片与详情顶栏展示，释放成功后消失；不展示归档计数；不额外首屏请求 |
| agent-web unit | T-WFRS-WEB9 | 轮询与状态收敛 | `RELEASING`/`PROVISIONING` 轮询至终态；Apollo 轮询 `loading && !data` 不卸载页面/表单；mutation 返回最新状态即时更新；操作失败保留可重试 |
| agent-web browser | T-WFRS-WEB-B1 | L2 真实浏览器 | 375px 资源面板/归档提醒弹窗无横向溢出（`expectNoHorizontalOverflow`）；长 rootName/error 换行；按钮/徽标不溢出；弹窗可聚焦操作 |
| API 集成 | API-WFRS1~N | 真实 HTTP/GraphQL/MCP/Redis/Mongo 全链路（fake controller 驱动协议） | 见独立 spec [[20261214-feat-workflow-resource-scope-api-spec.md]] |
| 回归 | 全量 | agent-api / controller-api / agent-gear / agent-web / tests/api 串行 | 既有工作流、工作组、会话、PTY、Gateway、Controller 测试零回归；断言按新字段/多监听回填 |
| E2E | 零新增 | — | 真实宿主 cgroup/Docker 不可确定性；由 L3 fake controller + 执行侧单测覆盖；前端由 L2 browser 覆盖 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型变更摘要（以提案 §4 为准）

- 新集合 `resourcescopes`：`ResourceScope` 全部字段（`userId`/`tenantId`/`resourceWorkspaceId`/`rootKind`/`rootId`/`rootName`/`controllerId`/`isolationMode`/`status`/`degradeReason`/`releaseError`/`releaseReason`/`releaseAttempts`/`generation`/`runtime`/`staleBindings`/`releasedAt`/timestamps）；唯一 `{rootKind:1,rootId:1}`；索引：`{tenantId:1,userId:1,status:1}`、`{resourceWorkspaceId:1,status:1}`、`{controllerId:1,status:1}`、`{rootId:1}`、`{'staleBindings.controllerId':1,'staleBindings.status':1}`（D6）。
- `workflowinstances`：追加 `resourceScopeId`（索引 `{resourceScopeId:1}`）、`resourceScopeRelation`、`isolationMode`；`nodes[].failInfo.source` 取值追加 `RESOURCE_SCOPE_RELEASED`。既有字段不变。
- `workgroups`：追加 `resourceScopeId`（索引 `{resourceScopeId:1}`）、`resourceScopeRelation`、`isolationMode`。
- `sessions`：追加 `resourceScopeId`（索引 `{resourceScopeId:1,status:1}`）。
- `gateways`：追加 `resourceScopeId`（索引 `{resourceScopeId:1}`）。
- `controllers`：追加 `resourceScopeCapabilities`（`{supported,cgroupV2,dockerProxy,platform}`，默认 null；controller-api 白名单归一化写入，agent-api 读模型透出）。
- 零回填：全部新增字段可空/有默认值，存量行按 `null/SHARED` 读取，无存量数据 rewrite。

### 6.2 迁移执行顺序

1. 前置：`agent-api` 启动连接 MongoDB → `runMigrations` 获取 `admin_migrations` 锁 → 按注册顺序执行已注册迁移。
2. 新增 `045-resource-scope-indexes` 排在 `044-session-review-status-created-at-index` 之后：对 `resourcescopes` 创建全部索引（含唯一根索引与 staleBindings 复合索引），对 `workflowinstances`/`workgroups`/`sessions`/`gateways` 分别创建 `{...resourceScopeId...}` 索引；使用既有 `index-utils` 幂等助手，已存在同键/同名索引跳过，重复执行零变化。
3. 生产 `autoIndex=false`：迁移负责全部新索引；开发环境模型 `index()` 同步声明同键同固定名（避免默认名冲突），`schema-index-invariants.test.ts`/模型单测可断言索引键。
4. 执行时机：`agent-api` 新版本首次启动自动执行（在开始接流量前完成）；部署步骤中先启动 `agent-api` 并观察日志 `migration/045-resource-scope-indexes` 完成与 `/health` 就绪，再继续 `controller-api`/`agent-gear`/`agent-web`。
5. 校验：Mongo `resourcescopes.getIndexes()` 含 `resource_scope_root_unique`（unique）与 `resource_scope_stale_bindings_reconcile`；各既集合含对应 `resourceScopeId` 索引；`admin_migrations` 有 `045-resource-scope-indexes` 记录。
6. 失败处置：迁移失败仅记录 error 日志不阻塞进程启动（runner 既有语义），但**不得放量发布**；人工重跑（删除/修复失败点后重启 agent-api 触发未记录迁移重试）或运维执行等价 `createIndex`；因无数据回写，不存在半数据状态。
7. 回滚：新索引/新集合保留无副作用（旧代码不读取）；无需 down migration；如需清理可手工 drop 新索引（不在常规回滚步骤中执行）。

## 7. 上线单

### 7.1 发布步骤

1. **预发布检查**：`pnpm --dir servers/agent-api run build && test`、`controller-api`、`packages/agent-controller`、`apps/agent-web`（lint/build/test）；`tests/api` 串行全量 + `workflow-resource-scope` 新套件通过；确认目标云电脑节点已启用 Sysbox（`RUNTIME_CLASS_NAME=sysbox-runc`）且 `/sys/fs/cgroup` 可委托写入，宿主 Docker Socket 可选；确认 Mongo/Redis 容量与备份策略（本次无破坏性迁移）。
2. **发布 `agent-api`**（含迁移 045）：滚动更新/重启；观察启动日志迁移 `045-resource-scope-indexes` 完成、`/health` 正常；确认新 GraphQL 类型可用（内省或查询 `resourceScopeCapabilities` 不报错）；旧前端/旧 controller/ap 兼容（新增字段可空）。
3. **发布 `controller-api`**：重启；确认 `register` 能力归一化生效（已在线 agent-gear 重连后 `controllers.resourceScopeCapabilities` 更新/旧版保持 null）；验证 `scope:status` 订阅与 `session:command` scope:* 分派启动日志；无新增端口/环境变量。
4. **升级 `agent-gear`**（云电脑主容器与受支持 Linux 本地控制器）：按既有 `agent-gear` 升级/重启流程发布新版本；确认重启不杀存量进程域（设计保证），启动后 `scope:adopted` 上报、register 上报能力 `{supported:true,cgroupV2:true,dockerProxy:<可用性>,platform:'linux'}`；无 Docker 时日志告警并 `dockerProxy:false` 不阻断。
5. **发布 `agent-web`**：构建新前端产物上线；旧后端不兼容新前端（新前端查询新字段/接口），因此必须在上一步后上线；验证列表/详情/实例化/建组/归档提醒与释放面板。
6. **上线验证（smoke）**：在测试/预发云电脑上：手动实例化一个含 AI 节点的工作流（默认子工作隔离）→ 首个 AI 节点启动前 `scope:init` → 状态 `ACTIVE`、`runtime.cgroupV2=true`；节点内起后台进程/容器/Gateway → 单节点完成不释放；全部完成或手动「立即释放资源」→ 平台侧收尾 + `scope:release` → `RELEASED`、`resourceUnreleased=false`、Worktree 保留；验证归档提醒与已归档释放；旧控制器/无能力控制器流程自动 `DEGRADED` 提示且平台侧资源回收；验证 `Release`/`Retry` 权限与只读工作区拒绝。
7. **发布观察窗口**：至少观察一个完整工作流生命周期（含释放/失败重试/控制器重连）与日志/告警指标（§7.3）后关闭发布单。

### 7.2 回滚方案

- **无破坏性数据变更**：字段追加可空、索引可保留、无回填，代码回滚无需数据回滚；新 `resourcescopes` 集合保留（旧代码忽略）。
- **回滚顺序（逆发布序）与注意**：
  1. 回滚 `agent-web`：立即恢复旧前端；旧前端不读取新字段，后端继续运行无损。
  2. 回滚 `agent-gear`：**先将当前 ACTIVE/PROVISIONING/RELEASE_FAILED 的资源进程域释放或确认无可释放域**（手动「立即释放资源」/等待根流程完成），再回滚版本；否则新版本创建的 cgroup/染色代理不再由旧版接管，需按 `zag.scope=<scopeId>` 标签与 `/sys/fs/cgroup/zag-scope-<scopeId>` 手工清理（记录操作审计）。回滚后旧版不上报能力，平台自动 `DEGRADED` 并仍回收平台侧资源。
  3. 回滚 `controller-api`：恢复旧网关；新 `agent-api` 的 `scope:*` 命令将被旧 controller-api 忽略→初始化超时收敛 `DEGRADED`、释放请求超时落 `RELEASE_FAILED`；回滚前释放活跃域或暂停新建流程，避免旧 controller-api 期间残留宿主域无人发令。
  4. 回滚 `agent-api`：恢复旧后端；controller-api 写入的 `resourceScopeCapabilities` 被旧后端忽略；旧前端可继续工作；既有释放状态文档保留；回滚前尽量清理活跃进程域。
  5. 迁移无需回滚；如确认不再使用可人工 drop 新索引/集合（非必须、非自动）。
- **回滚后验证**：既有工作流/工作组创建、运行、完成、删除、归档、接续正常；控制器注册在线；无新增报错日志；旧版流程不因新字段/新索引失败。

### 7.3 监控告警

- **指标/日志阈值建议**：
  - `resource-scope-init-success` 与 `resource-scope-init-degraded` 比例：单控制器/全局降级率显著上升（如 5 分钟 >20%）告警，排查 controller-api/agent-gear 版本、cgroup 可写或能力上报。
  - `resource-scope-release-result` 失败数/`RELEASE_FAILED` 状态增长：5 分钟 >0 告警（按 controllerId 聚合），同时关注 `releaseError` 原因（控制器离线/超时/部分失败）。
  - `resource-scope-adopted-reconcile` 自动补清失败/孤儿域发现数增长告警；`staleBindings` 中 `RELEASE_FAILED` 持续存在 >10 分钟告警。
  - `resource-scope-platform-cleanup-failed` 任一出现 warn 日志即告警（会话/子流程/工作组/Gateway 清理失败可能导致状态残留）。
  - 命令超时（`scope:init` 30s / `scope:release` 60s）率、Redis 结果键缺失率告警。
  - OTel span `resource-scope.init/release/reconcile/continuation` 的 P95 耗时、清理计数（sessions/gateways/containers/networks/volumes）异常（容器/卷持续残留）。
  - 宿主巡检（可选运维脚本）：`/sys/fs/cgroup/zag-scope-*` 与 `docker ps/network ls/volume ls --filter label=zag.scope=<id>` 孤儿对象告警；临时目录 `~/.zag/workflow-scopes` 权限/残留监控。
- **日志/审计**：按 §3.4 事件与字段，不记录宿主敏感路径/凭据/命令输出；`component:'audit'` 记录手动释放/重试（userId/tenantId/resourceScopeId/rootKind/rootId/result）；失败错误进 `err` 字段。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| （全部新增环境变量） | **无** | 本需求不新增必填/可选环境变量；超时 30s/60s、并发 ≤10、轮询 100ms 等为代码常量（测试通过依赖注入/假时钟覆盖）。 |
| `MONGODB_URI` / `REDIS_URL` | 沿用 | agent-api / controller-api 共享 Mongo 与 Redis（`session:command` / `scope:result:*` / `scope:status`）。 |
| `PUBLIC_BASE_URL` / `CONTROLLER_API_PUBLIC_ENDPOINT` | 沿用 | Gateway endpoint / PTY 接入端点既有口径，不变。 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` 等 `OTEL_*` | 沿用 | 见 `contracts/observability.md`；未设置时 SDK 不启动。 |
| `RUNTIME_CLASS_NAME`（cloud-controller，既有） | 沿用 | 云电脑默认 `sysbox-runc`；需节点预装 Sysbox 以支持 cgroup v2 委托（部署前提，不是新增变量）。 |
| agent-gear 既有 env（`ZAG_HOST_*` / `ZAG_CONTROLLER_KEY` / `ZAG_SERVER_ENDPOINT` 等） | 沿用 | 不新增；本地/云电脑 scope 元数据路径固定 `~/.zag/workflow-scopes`。 |

### 7.5 命令参考

```bash
# 服务与集成测试（Aspire 编排；禁止并行跑 tests/e2e）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<redis-url> \
pnpm --dir tests/api test -- run src/agent-api/workflow-resource-scope.test.ts

# 各子项目
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test
pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test
pnpm --dir apps/agent-web run graphql:codegen && pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web test
```

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（已核对当前分支，2026-12-14）

| # | 事实 | 位置 | 计划影响 |
|---|---|---|---|
| F1 | `contracts/resource-scope.graphql` 当前**不存在**（提案 §3.1.1 已给出完整契约文本；上游审核描述为已补充但实际分支未落盘该文件） | `contracts/` | Phase 0 必须按提案 §3.1.1 新建该契约文件并做 schema 双写守卫（D2） |
| F2 | `WorkflowEngine.registerHooks` 为覆盖式浅合并 `this.hooks = {...this.hooks, ...hooks}`；`onWorkflowFinished` 已被 `prHandlerRegistry.registerPrHandlerLifecycleHooks()` 占用；`pr-check-run-sync.ts` 注释明确因覆盖语义避开 `onWorkflowFinished` | `services/workflow/engine.ts:185`、`pr-handler-registry.ts:328`、`pr-check-run-sync.ts:532` | 必须改造为多监听/组合编排，且回归验证 PR 注销与资源释放两者都收到完成事件（D1） |
| F3 | 引擎完成路径在 `instance.save()` 之后调用 `onWorkflowFinished`；节点 `DONE` 落库/完成态不可因释放失败回滚 | `services/workflow/engine.ts:314-320` | 资源释放监听采用异步 best-effort，不阻塞完成落盘/页面；失败只记状态/日志（D1） |
| F4 | 实例化入口：GraphQL `instantiateWorkflow`；MCP admin 工具 `instantiateWorkflowFrom*`（`callAdminTool` 有 `caller.sessionId`）；`/mcp/control-plane` `trigger_workflow` 在 `services/control-plane-mcp/tools.ts` 直接调 `workflowInstanceService.instantiate`；Issue 自动化在 `issues-event-handler.ts` | `graphql/resolvers/workflow.ts`、`services/workflow/admin-tools.ts`、`services/control-plane-mcp/tools.ts`、`issues-event-handler.ts` | 服务层 `instantiate` 增加内部 `creationOrigin`（缺省安全值 `AUTOMATION`），三个入口显式传 `USER`/`SESSION`/`AUTOMATION`，禁止伪造根所有权（D2） |
| F5 | 工作组入口：用户 `createByUser`；MCP `create(userId, callerSessionId)` 经 `loadCallerSession` 锁定调用会话控制器；两者共用 `createGroupCore` 且建组即拉起编排者会话 | `services/workgroup/service.ts:630-1050` | 建组需在启动成员会话前确定并落 `ResourceScope`（预分配 groupId/scopeId + 失败补偿），成员会话传 `resourceScopeId`（D3/F6） |
| F6 | `WorkflowInstance` 有 `resourceWorkspaceId`（租户工作区）与 `workspaceId`（项目工作区）；`Workgroup` 的 `workspaceId` 是租户工作区、`controllerWorkspaceId` 是项目工作区；`Session.workspaceId` 为租户工作区 | `models/workflow-instance.ts`、`models/workgroup.ts`、`models/session.ts` | 异步清理过滤：WorkflowInstance/Session 用 `resourceWorkspaceId`/`workspaceId`；Workgroup 用 `workspaceId`；映射到 `ResourceScope.resourceWorkspaceId`（Workgroup.workspaceId）；Gateway 仅 tenantId（D10） |
| F7 | `SessionService.create` 先落库 `Session(status='creating')` 后发布 `acp:start` 并立即返回；`resume` 另发 `acp:resume`；`acp:rebuild` 由 `checkpoint-service.ts` 发布；`fork` 由 `session.ts` 发布；GraphQL `CreateSessionInput` 当前无 `resourceScopeId` | `services/session.ts:590-1058/1584-1680`、`checkpoint-service.ts:426` | 内部入参传递 + 发布前门控 helper；不暴露 GraphQL 入参；分叉/普通/接力会话 null（D9） |
| F8 | PTY 令牌由 agent-api `resolvers/session.ts:972` 调 `issuePtyToken` 签发；claims 形状在 agent-api `pty-token.ts` 与 controller-api `pty-relay.ts` 各有一份解析 | `services/pty-token.ts`、`services/pty-relay.ts` | 两处同步追加可选 `resourceScopeId` 并共用 fixture 兼容测试（D9） |
| F9 | Gateway 创建：MCP `gateway-tools.ts:285` 有 `caller.sessionId → Session.controllerId`；GraphQL `createGateway` 入参无 sessionId；服务层 `Gateway.create` 当前不落 scope | `services/gateway.ts`、`services/gateway-tools.ts`、`graphql/resolvers/gateway.ts` | 服务 `create` 增加可选内部 scopeId/sessionId；MCP 路径继承会话 scope；GraphQL/普通创建为 null；`deleteByScope` 内部清理（D10） |
| F10 | controller-api `session-command.ts` 只分派已知 `acp:*`/`git:*`/`fs:*` 等，无 `scope:*`；register 已用 `ptyAvailable === true` 白名单先例；`acp-session-manager` 发出 `acp:start/resume/fork/rebuild`；`pty-relay` 按 claims 向 controller socket emit `pty:open` | `services/session-command.ts`、`services/socketio.ts`、`services/acp-session-manager.ts`、`services/pty-relay.ts` | scope:* 经既有 `session:command` 订阅连接分派到新 relay（保序）；结果键/状态频道按契约；acp/pty 白名单透传（D12） |
| F11 | agent-api 入口 `index.ts` 在 `workflowOrchestrator.register()`/`prHandlerRegistry` 之后启动各 Redis 订阅服务；当前无 scope 订阅；`runMigrations` 列表最大编号 044 | `servers/agent-api/src/index.ts` | 追加 migration 045、注册 scope hooks 与 `scope:status` 订阅；订阅采用既有模式（D12/D14） |
| F12 | `homeOverview` 用 `workflowInstanceService.list` → `mapInstance`；分页用 `buildWorkflowInstanceListProjection` 排除重型字段；`WorkgroupSummary` 查询目前固定 3 次且 select 仅 `_id name status tenantId createdAt`；`agent-web` 无 `ControllerFields` fragment（`GET_CONTROLLERS` 内联在 `queries.ts`，`HOME_OVERVIEW` 在独立 `home.ts` 内联，`HOME_WORKFLOW_INSTANCE_FIELDS` 也在 `home.ts`） | `graphql/resolvers/home.ts`、`services/workflow/instance-page.ts`、`workflow-instance-projection.ts`、`services/workgroup/summary.ts`、`apps/agent-web/src/graphql/{queries,home}.ts` | 列表/home 不装配完整 scope，仅对 `OWNED` 根按请求批量派生 `resourceUnreleased`（INHERITED 恒 false）；home/分页投影保留 `resourceScopeId + resourceScopeRelation`；summary select 补两字段并加最多 1 次批量 scope 查询；agent-web 分别改 `queries.ts` 的 `GET_CONTROLLERS` 与 `home.ts` 的 `HOME_OVERVIEW`/`HOME_WORKFLOW_INSTANCE_FIELDS`（D11） |
| F13 | `WorkgroupView.assembleViews` 是组视图唯一装配点；`listViews`/`get`/`createByUser` 走它；`WorkgroupSummary` 是独立聚合读模型 | `services/workgroup/service.ts:2763-2955`、`summary.ts:38-142` | 组视图补作用域字段投影，字段 resolver 按请求装配 scope 详情；summary 独立批量派生（D11） |
| F14 | 契约 ↔ 手写 schema 有逐字 definition print 双写测试（workgroup/controller/workflow 等）；`resolvers/index.ts` 手工枚举合并键（新增类型级 resolver 必须登记） | `graphql/schemas/*.test.ts`、`graphql/resolvers/index.ts` | 新增 `resource-scope.ts` schema/resolver 并登记；契约注释/定义需与手写逐字对齐（D2） |
| F15 | 生产 `autoIndex=false`，新集合/索引依赖启动迁移；最新迁移 `044-session-review-status-created-at-index` | `servers/agent-api/src/index.ts:242`、`migrations/` | 新增 `045-resource-scope-indexes` 并按幂等/固定名纪律实现（D14） |
| F16 | 云电脑默认 `RUNTIME_CLASS_NAME=sysbox-runc`，worker 镜像不预装 Docker/dockerd（Docker 由工作负载按需安装）；`/var/run/docker.sock` 可选 | `servers/cloud-controller/src/config/index.ts:94`、`services/k8s-job-manager.ts`、`deploy/images/worker/Dockerfile` | cloud-controller 零改动；agent-gear 运行期探测 cgroup 可写/Docker 可用并优雅降级；不假定构建期装 Docker（D15） |
| F17 | controller-api `pty-relay.ts` claims 解析严格校验既有 7 字段；未查询 DB（只读 Redis token） | `servers/controller-api/src/services/pty-relay.ts:97-115` | 可选字段兼容旧令牌，不引入 DB 查询；门控在 token 签发时由 agent-api 完成（D9） |
| F18 | controller-api `models/session.ts` 无 `resourceScopeId` 字段，仅作为共享集合副本；acp 命令载荷来自 agent-api 发布 | `servers/controller-api/src/models/session.ts` | controller-api 无需给 Session 模型加字段（保持最小共写面），只透传命令字段；如需查询诊断不依赖该字段（D9/D13） |
| F19 | 工作流完成 `onWorkflowFinished` 触发时实例已 `save()`；删除实例 `deleteInstance` 全程持有实例转移锁并先标记 deletedAt 再删会话/Worktree；工作组删除先 `archiveGroup` 后清 Worktree 再软删 | `services/workflow/engine.ts:314`、`instance.ts:983-1047`、`workgroup/service.ts:2687-2760` | 删除顺序改为「平台收尾 → 控制器终止域 → Worktree」；注意不要在持根实例锁内递归调用同一实例 transition（仅操作子流程/其他实体）；释放失败不阻塞软删（D8） |

### 8.2 计划期裁决（含审核待确认事项落地）

| # | 裁决 | 说明 |
|---|---|---|
| D1 | **Engine hooks 多监听与上下文脱离**：`registerHooks` 改为按 hook 追加监听列表（保持注册顺序；各监听异常隔离）；`onWorkflowFinished` 的所有监听被依次 await，但资源释放监听内部**不 await**：通过 `void workflowEngine.runOutsideTransitionLock(instanceId, () => runWithWorkspace(undefined, () => releaseForOwner(...))).catch(log)` 脱离请求 `WorkspaceContext` 与实例转移锁 ALS，调度异步释放后立即返回，不阻塞完成落库/页面响应、不继承触发者 ALS/锁持有视图；PR 注销监听与资源释放监听都注册，回归测试锁定两者同时收到完成事件且释放无请求上下文污染。 | 解决审核阻断项 Hook 覆盖约束；F2/F3；返工问题 3 |
| D2 | **契约先行 + 双写守卫**：新建 `contracts/resource-scope.graphql` 按提案 §3.1.1 原文；`agent-api` 手写 schema 与契约逐字双写；`agent-web` 仅通过 codegen 消费；不得先写 resolver 后补契约。 | F1/F14 |
| D3 | **创建来源内部参数 + 预分配互引**：`creationOrigin` 为服务层内部参数（`USER|SESSION|AUTOMATION`），GraphQL/MCP 入参不可传；缺省 `AUTOMATION`（安全不建域）；`instantiate`/`createByUser` 预分配根与 scope ObjectId，按「scope 文档 → 根文档 → 成员会话」创建并对失败补偿清理，避免孤儿。 | 提案 §5.1；F4/F5 |
| D4 | **状态机唯一入口与并发**：所有迁移走 `ResourceScopeService` + Mongo CAS；同一 `scopeId` 进程内 `KeyedMutex` 串行 `ensureProvisioned`/release/retry/reconcile/continuation；`RELEASING`/`RELEASED` 幂等；`PROVISIONING→RELEASING` 必发幂等 `scope:release`；`ensureProvisioned` ACTIVE CAS 失败走强制补偿路径重发 release（不因当前已 RELEASED 跳过）；agent-gear 同 scopeId init/release 串行并拒绝释放后迟到 init。 | 提案 §5.2/§5.4/§5.5 |
| D5 | **失败状态化 + 校验抛错**：释放失败（离线/超时/部分失败/旧绑定未清）返回 `ResourceScope.status=RELEASE_FAILED + releaseError`，不抛 mutation 错误；仅权限/归属/状态前置校验抛 GraphQL 错误（`extensions.code` + 可读 message：`NOT_FOUND`/`RESOURCE_SCOPE_NOT_ROOT`/`RESOURCE_SCOPE_CONTROLLER_MISMATCH`/`INVALID_STATE`/`FORBIDDEN`/`global workspace is read-only`），零副作用。 | 提案 §3.3/§3.4 |
| D6 | **旧控制器绑定 `staleBindings` 落地（审核待确认 1/3）**：新增 `{'staleBindings.controllerId':1,'staleBindings.status':1}` 固定名索引（迁移 045 + 模型 + 领域模型回写）；条目按 `controllerId+generation` 定位/更新，使用 `updateOne` + `arrayFilters` 精确更新单条（避免整数组覆盖写冲突）；`ACTIVE/DEGRADED` 仅重试旧绑定路径与释放共用 per-scope 单飞互斥，并发点击返回同一个进行中结果/幂等；`RELEASED` 不变量前置校验全部旧绑定为 `RELEASED`；接续换绑时旧绑定失败保留提示；`status=NONE` 且失败旧绑定窗口 `canRetryRelease=false`（严格按契约公式），由根释放/下一会话进入 ACTIVE/DEGRADED 或控制器重连 `scope:adopted` 自动补清兜底。 | 审核待确认 1/3；提案 §3.1.1/§5.5.10；F17 |
| D7 | **归档提醒与 `destroyWorktrees` 交互（审核待确认 2）**：归档不自动释放、后端不阻断；前端根工作流/根工作组归档确认对 `resourceUnreleased=true` 展示提醒与快捷「立即释放资源」；工作组归档弹窗勾选「同时销毁 Worktree」且 `resourceUnreleased=true` 时追加次级提示（域内进程可能占用目录句柄导致清理失败，建议先释放），但允许继续提交，后端沿用既有 Worktree 清理失败降级（`cleanupState=FAILED`/`worktreeCleanupFailed`）；不会新增额外弹窗到非归档操作。 | 审核待确认 2；PRD 功能点 6 |
| D8 | **删除顺序与失败降级**：删除根工作流/根工作组先完成平台侧递归收尾，再等待控制器 `scope:release`（有界 60s），随后按既有流程清理 Worktree；控制器离线/释放失败不阻塞软删与平台清理，保留 `RELEASE_FAILED` 与 Worktree 清理失败标记；子流程/子工作组删除不触发根释放；`deleteInstance` 持根实例锁时只对子流程调用引擎/服务，不对根实例重复取锁。 | 提案 §5.1/§5.5；F19 |
| D9 | **作用域下发双重门控唯一 helper**：Session 持久化 `resourceScopeId` 与是否下发解耦；`acp:start/resume/fork/rebuild` 发布前统一查询/缓存 scope 并检查 `status===ACTIVE && session.controllerId===scope.controllerId`，不满足省略字段但不丢 Session 绑定；PTY 令牌在 agent-api 签发时执行同门控写入可选 claims（控制器不发 DB 查询）；`CreateSessionInput` 不暴露；旧控制器/旧令牌兼容；`RESOURCE_SCOPE_CONTROLLER_MISMATCH` 在实例化前校验。 | 提案 §3.2.4/§5.3；F7/F8/F17/F18 |
| D10 | **多租户后台清理边界（受控内部入口，不依赖 ALS）**：所有后台递归查询显式按 `resourceScopeId + tenantId + resourceWorkspaceId`（WorkflowInstance/Session 工作区字段分别为 `resourceWorkspaceId`/`workspaceId`；Workgroup 为 `workspaceId`；Gateway 仅 `tenantId`）；**会话与子工作组成员关闭一律通过新增受控内部入口 `sessionService.closeByResourceScope(sessionDoc, { tenantId, workspaceId, reason })`（显式 `{_id, resourceScopeId, tenantId, workspaceId}` 查改并执行撤销 endpoint/revokeApiKeys/pruneCheckpoints/`acp:stop`），不以 `actorFilter(userId)`/`resolveSessionWorkspaceByDoc` 结果作为必经前置**——避免团队成员离职导致 `resolveSessionWorkspaceByDoc` 返回 `null` 且无 ALS 时 `tenant-scope` 回退 `tenantId=userId` 静默漏清团队租户会话；`resolveSessionWorkspaceByDoc` 若使用必须 `await` 且 `null` 兜底内部入口；删除 Gateway 使用 Gateway 自身 `userId`/受控内部方法并显式 tenantId 过滤；失败项记录并继续，有界并发 ≤10；释放不接受客户端传入资源清单。 | 提案 §3.4/§5.5；F6；返工问题 3 |
| D11 | **读模型与列表性能（OWNED 根单一口径）**：详情 `ResourceScope` 字段按请求经 DataLoader 批量装配（活跃会话数/children/gateways/rootName 最新回退/staleBindings controllerName/runtime 布尔）；`homeOverview`/分页 `workflowInstances`/`workgroupSummaries` 不装配完整 `resourceScope`，仅当请求 `resourceUnreleased` 时**只对 `resourceScopeRelation === 'OWNED'` 根实体**批量一次派生（按 `{ rootKind, rootId: {$in} }` 或 OWNED scope 集合；**`INHERITED` 子流程/子工作组与共享模式恒返回 `false`**，不触发归档提醒/未释放徽标）；`rootName` 不要求改名同步写；summary 查询 select 补 `resourceScopeId + resourceScopeRelation`。 | 提案 §5.6；F12/F13；PRD 功能点 6；返工问题 5 |
| D12 | **命令通道与超时口径**：复用 `session:command` 频道且 `scope:*` 在既有 `session-command.ts` 订阅回调内分派（与 `acp:*` 同连接保序）；结果权威源为 Redis `scope:result:{requestId}`（EX 60，agent-api 轮询等待，init 30s/release 60s）；上行 `scope:adopted`（及结果事件）经 `scope:status` 发布，agent-api `scope-status-subscriber` 消费 `adopted` 对账；超时/常量不开放环境变量，测试通过依赖注入/假时钟覆盖；不新增 Redis 频道。 | 提案 §3.2/§6；F10/F11 |
| D13 | **Controller 能力归一化**：controller-api 对 `resourceScopeCapabilities` 做不可信白名单校验（布尔严格 `===true`，`platform` 枚举白名单，非法/缺失安全缺省 null/false）；agent-api 模型字段可空，读模型原样透出 null（旧控制器=不支持），不向 GraphQL 暴露额外字段；controller-api 只需追加自身 Controller 模型字段以写入共享集合。 | 提案 §3.2.1；F10/F18 |
| D14 | **迁移 045 与索引命名**：新增 `045-resource-scope-indexes` 为唯一生产索引创建入口；全部索引固定名称避免 Mongoose 默认名冲突；`resourcescopes` unique 根索引 + staleBindings 复合索引；既集合 4 个 scope 索引；无回填；启动自动执行并纳入上线验证。 | 提案 §4；审核待确认 1；F11/F15 |
| D15 | **agent-gear 执行侧落地边界**：ScopeManager 单例注入标准 controller-api 连接（云电脑 `/worker` 连接不处理 scope）；元数据原子写 0700/0600；cgroup 入域用包装命令先入域后 exec；Docker 代理独立进程/可接管，无 Docker 优雅降级；主进程退出/升级不调用 release；重启读取元数据 adopt 并**在 registered 后总是上报 `scope:adopted`（无存活域也要发 `{ scopes: [] }`）**，驱动平台缺失域收敛 DEGRADED 及 RELEASE_FAILED/旧绑定自动补清；路径仅由校验后的 ObjectId hex 派生；零新增必需环境变量、零新增依赖。 | 提案 §5.4/§5.5.10；F16/F18；返工建议 2 |
| D16 | **领域模型回写与校验**：上游 16 份领域文档已同步，本计划不新增领域事实；实现期按 §4.2 核对；必须回写 `E0/01` 第 62 行「当前控制器」笔误与索引清单补 staleBindings 复合索引；如代码事实与领域文档其他条目不一致同分支修正并在 PR 描述列出。 | 审核待确认 4；common-rules Domain Model Sync |

## 9. 验收 checklist

### Phase 0 契约

- [ ] `contracts/resource-scope.graphql` 已按提案 §3.1.1 新建，类型/入参/字段/注释完整且不暴露宿主路径。
- [ ] `workflow/workgroup/agent-controller/gateway.graphql`、`agent-controller-websocket.md`、`agent-session-websocket.md`、`pty-websocket.md` 追加式增量完成，旧客户端/旧控制器兼容。
- [ ] agent-api 手写 schema 逐字双写通过契约测试；`agent-web` codegen 生成且 `graphql:check` + `tsc -b` 通过。

### Phase 1 数据模型与迁移

- [ ] `ResourceScope` 模型字段/默认值/子文档/插件与唯一索引、staleBindings 复合索引实现；既有 5 个模型字段与索引增量完成。
- [ ] `045-resource-scope-indexes` 已注册并在 agent-api 启动执行，幂等重复执行零变化；生产索引清单验证通过，无回填。
- [ ] schema/模型单测与迁移单测通过。

### Phase 2~3 agent-api

- [ ] 归属判定：USER 根 OWNED / SESSION 递归 INHERITED / AUTOMATION（含 control-plane `trigger_workflow`、Issue 自动化）不建域；跨控制器派生返回 `RESOURCE_SCOPE_CONTROLLER_MISMATCH`；MCP 派生忽略隔离模式入参。
- [ ] 默认模式：云电脑默认 SUB_WORKER、非云电脑默认 SHARED；显式 SHARED 不创建文档且不展示降级误报。
- [ ] `ensureProvisioned`：能力不支持或 init 失败/超时→DEGRADED 不阻断流程；成功→ACTIVE 并 generation+1；CAS 失败补偿重发 `scope:release`（不被 RELEASED 短路）。
- [ ] 释放编排：平台侧递归收尾过滤/受控内部 `closeByResourceScope`（无 ALS/离职成员团队租户不漏清）/失败继续；当前 PROVISIONING/ACTIVE 必发 release；DEGRADED/NONE 必清失败旧绑定；`RELEASED` 不变量；失败收敛 `RELEASE_FAILED + releaseError`；重试全量/仅旧绑定；并发单飞与 CAS 幂等；只读工作区零副作用。
- [ ] 触发：全部 DONE 异步释放脱离请求 WorkspaceContext/实例锁 ALS 且不阻塞完成落库（PR 注销监听同时收到事件）；删除根流程/根工作组顺序「平台收尾→控制器终止域→Worktree」；归档/节点失败/人工等待/子流程终态不触发根释放。
- [ ] 接续换绑：正确更新 controllerId/runtime/status/generation 与 `staleBindings`（成功/失败保留）；旧控制器存量会话不下发作用域字段但保留 Session scopeId 供收尾；`scope:adopted`（含空清单 `{scopes:[]}`）对账自动补清当前 RELEASE_FAILED 域与匹配本控制器失败旧绑定（含软删根），本地缺失域收敛 DEGRADED，不误杀活跃域。
- [ ] 会话/PTY/Gateway：内部 `resourceScopeId` 落库；`create`/`resumeLocked`（含 `ORIGINAL_SESSION`/interrupt-retry）/`acp:rebuild` 在 scope `NONE`/`RELEASED` 时均先 `ensureProvisioned`（`generation+1`）再双重门控；PTY 令牌/`pty:open` 双门控；Gateway 从调用会话继承且 `deleteByScope` 只按 scope+tenant 清理并 `tunnel:close`。
- [ ] GraphQL：`releaseResourceScope`/`retryReleaseResourceScope` 鉴权/所有权/错误码（MCP admin 错误转 `AdminToolError`）/幂等/状态结果正确；`WorkflowInstance`/`Workgroup`/`WorkgroupSummary`/`Controller`/`Gateway` 新增字段与读模型批量装配正确；`resourceUnreleased` 仅 OWNED 根派生、INHERITED 恒 false；列表/home 不装配完整 scope、不 N+1、`rootName` 回读最新名称；审计日志与结构化日志符合 `contracts/observability.md`。
- [ ] Engine 多监听改造完成，PR 注销与资源释放监听并存回归通过；`agent-web` 的 `graphql/home.ts`（`HOME_OVERVIEW.controllers` + `HOME_WORKFLOW_INSTANCE_FIELDS`）与 `queries.ts` 均更新；既有工作流/工作组/会话/网关行为零回归。

### Phase 4 controller-api

- [ ] register 能力白名单归一化严格/安全；旧版缺省 null；写入 controller 模型。
- [ ] `scope:init/release/reconcile` 经既有 `session:command` 订阅连接分派；非法 scopeId/payload 拒绝并返回错误结果；结果写 `scope:result:{requestId}` EX 60 + `scope:status` 信封；`scope:adopted` 正常发布；断连/socket map 清理正确。
- [ ] `acp:start/resume/fork/rebuild` 可选 `resourceScopeId` 透传且与 agent-gear fixture 同形；`pty:open` 兼容旧/新 claims；既有测试零回归。

### Phase 5 agent-gear

- [ ] `ScopeManager` 实现 init/release/adopt/环境构建；metadata 原子写 0700/0600、ObjectId 校验；cgroup v2 创建/入域/kill/降级；Docker 染色代理打标/精准清理/无 Docker 降级。
- [ ] 同 scopeId 命令串行、幂等 `SCOPE_NOT_FOUND` 成功、部分失败 details、释放后迟到 init 拒绝；主进程升级/重启不调用 release、adopt 接管不误杀、代理按需原路径重启。
- [ ] Spawner/Bridge/PTY 入域与域环境注入（保留既有 secret 脱敏）；register 上报能力、scope 事件处理与 `scope:adopted` 上报；未启用 scope 的旧路径零回归。

### Phase 6 agent-web

- [ ] GraphQL 文档/类型/codegen 更新：列表/摘要不拉完整 scope，详情按需拉取，无宿主路径字段。
- [ ] 实例化工作流/新建工作组提供隔离模式选择与默认值，控制器能力提示/降级提示正确但不阻断提交。
- [ ] 根流程/根工作组详情资源面板完整展示状态/活跃会话数/子流程/Gateway/降级与失败原因/旧控制器残留提示与按钮；按钮严格按服务端派生布尔与语义展示；子流程/子工作组展示继承标识且无独立释放入口。
- [ ] 归档确认对 `resourceUnreleased=true` 展示提醒与快捷释放，仍归档不自动释放；工作组归档勾选销毁 Worktree 时显示次级提示；已归档实例/工作组保留未释放标识且仍可手动释放/重试；无资源不提醒；列表卡片展示未释放标识且不新增归档计数/首屏请求。
- [ ] `RELEASING`/`PROVISIONING` 轮询收敛不卸载页面；L2 browser 无横向溢出；UI 规范守卫通过（≥12px、语义 token、无 Emoji 图标、中文文案一致）。

### Phase 7 QA / 文档 / 上线

- [ ] 后端/controller-api/agent-gear 全部单测通过；agent-web unit + browser 通过；`tests/api` 串行全量 + 新增 `workflow-resource-scope` 套件通过（含独立 spec 失败判定）。
- [ ] 领域模型回写完成：`E0/01` 第 62 行笔误修正 + 索引清单补 staleBindings 索引；其余口径核对无偏差（PR 描述列出受影响领域文档）。
- [ ] 上线单核对：发布顺序 agent-api → controller-api → agent-gear → agent-web；迁移 045 执行成功；无新增环境变量；监控告警项已配置；回滚步骤与降级条件（释放活跃域、清理宿主残留）已确认。
- [ ] 验收证据（日志/截图/测试输出）随 PR 说明附上；主 PR #830 评审通过。

## 10. 相关文档

- 产品方案：[[../../product/draft/20261214-workflow-resource-scope.md]]
- 技术方案：[[../proposals/20261214-feat-workflow-resource-scope.md]]
- 独立 API 测试 spec：[[20261214-feat-workflow-resource-scope-api-spec.md]]
- 领域模型：[[../../knowledges/domain/E0-资源进程域/00-上下文概览.md]]、[[../../knowledges/domain/E0-资源进程域/01-聚合与实体.md]]、[[../../knowledges/domain/02-上下文地图.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../../../tests/api/AGENTS.md]]

