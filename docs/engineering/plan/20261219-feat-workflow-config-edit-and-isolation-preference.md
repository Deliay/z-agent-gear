---
description: 工作流配置编辑与优先执行模式（Issue #854）实现计划——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：GraphQL 契约增量与 preferredIsolationMode 模型、REPO 来源经 updateConfiguredWorkflow 编辑且来源/控制器不可变、USER+CONFIGURED 未显式 isolationMode 按配置偏好与控制器实时能力解析、agent-web 编辑入口/来源只读/优先模式选择/实例化自动预选与降级提示收敛、无数据迁移、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 工作流配置编辑与优先执行模式 - 实现计划

**功能名称**：工作流配置编辑与优先执行模式（Issue #854）
**关联提案**：[[../proposals/20261219-feat-workflow-config-edit-and-isolation-preference.md]]
**关联 PRD**：[[../../product/draft/20261219-workflow-config-edit-and-isolation-preference.md]]
**计划版本**：v1.0
**创建日期**：2026-12-19
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261219-workflow-config-edit-and-isolation-preference`
**主 PR**：[Deliay/z-agent-gear#855](https://github.com/Deliay/z-agent-gear/pull/855)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已同步更新 6 个领域模型文件（`docs/knowledges/domain/60-工作流/00-上下文概览.md`、`60-工作流/01-聚合与实体.md`、`E0-资源进程域/00-上下文概览.md`、`E0-资源进程域/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`）。本计划**不新增领域事实**；实现期以代码为准复核，若发现代码事实与领域模型不一致，按 `common-rules.md` 的 Domain Model Sync 在本次 PR 回写修正。

> 本计划是 [[../proposals/20261219-feat-workflow-config-edit-and-isolation-preference.md]]（技术方案 v1.0，已评审通过）与 [[../../product/draft/20261219-workflow-config-edit-and-isolation-preference.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261219-feat-workflow-config-edit-and-isolation-preference-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts` 与 `workflow-config-edit-isolation-preference-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下六组改动：

1. **GraphQL 契约增量（contract）**：`contracts/workflow.graphql` 追加 `WorkflowIsolationPreference` 枚举（`SUB_WORKER_PREFERRED` / `SHARED`）、`ConfiguredWorkflow.preferredIsolationMode: WorkflowIsolationPreference!`、`ConfigureWorkflowInput.preferredIsolationMode` 与 `ConfigureRepoWorkflowInput.preferredIsolationMode` 可选字段及语义注释；`instantiateWorkflow` 解析口径注释同步；无 Breaking Change，`servers/agent-api/src/graphql/schemas/workflow.ts` 手写 schema 同步。
2. **已配置工作流偏好持久化与读侧归一（backend）**：`configuredworkflows` 集合新增 `preferredIsolationMode`（默认 `SUB_WORKER_PREFERRED`）；创建缺省写入默认值、显式值覆盖，更新缺省/`null` 保持原值；读侧对存量缺失/`null` 归一为 `SUB_WORKER_PREFERRED`；`configuredWorkflows` / `configuredWorkflow` / `homeOverview.configuredWorkflows` 均返回该字段。
3. **项目来源已配置工作流可编辑（backend）**：`updateConfiguredWorkflow` 同时适用于 `PLATFORM` 与 `REPO` 来源；`REPO` 来源保持 `sourceKind` / `sourceRepoPath` / `sourceWorkingDirectoryId` / `sourceWorkspaceId` 不变，输入 `controllerId` 必须等于原绑定控制器，否则抛 `repo workflow controller cannot be changed` 且零副作用；不读取仓库模板文件、不触发仓库扫描；继续复用完整节点图校验与控制器 Agent 能力校验。
4. **实例化隔离模式解析（backend）**：仅 `creationOrigin=USER` 且 `source=CONFIGURED` 且未显式传入 `isolationMode`（缺省/`null`）时，按 `ConfiguredWorkflow.preferredIsolationMode` 与目标控制器 `resourceScopeCapabilities.supported === true` 解析：偏好 `SUB_WORKER_PREFERRED` 且支持 → `SUB_WORKER`（创建 `ResourceScope(status=NONE)`）；偏好 `SUB_WORKER_PREFERRED` 且不支持/缺失/`null` → 直接 `SHARED`（不创建 `ResourceScope`、不进入 `DEGRADED`）；偏好 `SHARED` → 恒 `SHARED`；显式 `isolationMode` 优先级最高；`TEMPLATE`/`BLANK`、`SESSION`、`AUTOMATION` 口径零变化。
5. **前端体验（frontend）**：云容器/本地控制器「仓库工作流」区块的已配置项目工作流条目提供「编辑」入口；设置中心与控制器配置页共用编辑弹窗能力；编辑 `REPO` 来源时来源信息只读、控制器固定、离线提示为能力不可用文案；弹窗提供优先执行模式选择与未保存离开确认；实例化弹窗按已配置偏好与控制器能力自动预选并展示说明文案，用户未手动切换时提交省略 `isolationMode`，降级警告仅在当前实际选择子工作隔离且控制器不支持时展示。
6. **测试与上线（qa / infra）**：后端单测与契约守卫、前端 L1 codegen 静态门禁 + L2 unit/browser、L3 独立 API 集成测试 spec（`API-WCIP1~21`）与既有回归、L4 精简 E2E 回归；无数据库迁移、无新环境变量、无新服务/频道/协议；产出上线单与回滚方案。

### 1.2 在范围

- **契约**：`contracts/workflow.graphql`（仅增量枚举/字段/输入与注释）；`servers/agent-api/src/graphql/schemas/workflow.ts` 手写 schema 镜像与契约守卫测试。
- **后端**：`servers/agent-api`（模型、纯解析函数、已配置工作流服务、实例化服务、GraphQL 映射与 resolver 透传、单测）。
- **前端**：`apps/agent-web`（GraphQL 文档与手写类型、codegen 生成物、资源进程域展示纯函数、编辑/配置/实例化弹窗、仓库工作流区块、设置中心已配置列表、L2 测试）。
- **文档**：本实现计划、独立 API 集成测试 spec；领域模型 6 篇随上游提案已在同一分支/PR 更新，本计划复核并按代码事实回写（如有偏差）。
- **测试**：后端单测、契约守卫、L1 codegen/build、L2 unit/browser、L3 新增独立 API 套件与既有 API 回归、L4 既有 E2E 精选回归（不新增冗余 UI 穷举）。

### 1.3 不在范围

- `platform` / `admin-api` / `controller-api` / `cloud-controller` / `packages/agent-controller`（agent-gear）代码改动：`controller-api` 已上报并归一化 `controllers.resourceScopeCapabilities`，`agent-gear` 已执行 `scope:*` 协议，本期仅消费既有能力字段，均**零改动**（`admin-api`、`cloud-controller`、`agent-controller` 审计确认无涉及；`admin-web` 零改动）。
- 平台模板（`TEMPLATE`）、空白创建（`BLANK`）来源的实例化默认隔离模式规则（维持 `resolveDefaultIsolationMode`：云容器 `SUB_WORKER`、其他 `SHARED`）。
- 自动化触发（`AUTOMATION`）与会话内派生（`SESSION`）的工作流创建/继承规则（维持 Issue #829 口径；忽略偏好）。
- `ResourceScope` 聚合结构、状态机、控制器 `scope:*` 协议、`DEGRADED` 运行期语义、`WorkflowInstance` 字段/索引变更。
- 项目模板扫描协议、仓库模板文件编辑/回写/重新扫描、`repoWorkflowTemplates` 查询行为。
- 数据库迁移/回填脚本：存量 `configuredworkflows` 记录无需迁移，读取侧归一即可。
- 新环境变量、新 Redis key/频道、新内部 REST 端点、MCP 工具契约变更、新依赖/镜像/端口。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与守卫<br/>contracts/workflow.graphql 增量<br/>agent-api schema 同步 + 守卫测试先红"]
    P1["Phase 1 模型与纯函数<br/>configured-workflow 字段 + 归一函数<br/>isolation 解析纯函数 + 单测先红"]
    P2["Phase 2 后端服务与映射<br/>ConfiguredWorkflowService 读写/REPO 编辑约束<br/>WorkflowInstanceService 解析接入<br/>resolver mapConfigured + 单测"]
    P3["Phase 3 前端 L1 契约<br/>graphql 文档/类型 + codegen<br/>lib/resource-scope 展示与预选纯函数"]
    P4["Phase 4 前端 L2 交互<br/>编辑/配置/实例化弹窗、仓库区块、设置列表<br/>unit + browser 测试先红后绿"]
    P5["Phase 5 QA 收口<br/>独立 API spec 落地 + 回归<br/>E2E 精选回归 + 文档/验收 checklist"]

    P0 --> P1
    P0 --> P3
    P1 --> P2
    P2 --> P4
    P3 --> P4
    P2 --> P5
    P4 --> P5
```

- **Phase 0 契约先行**：先修改 `contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts`，同步新增/更新 `schemas/workflow.test.ts` 双写守卫（先红），再实现后端；随后执行 `pnpm --dir apps/agent-web run graphql:codegen` 生成 `src/graphql/generated/{schema,operations}.ts`（禁止手改）。
- **Phase 1 纯逻辑与模型**：`ConfiguredWorkflow` 模型字段/归一函数与 `services/workflow/isolation.ts` 解析矩阵用单测先锁定（红→绿），为服务改动提供可测接口。
- **Phase 2 后端收口**：已配置工作流服务（偏好读写 + REPO 编辑约束）与实例化解析按顺序改造；resolver 仅做映射与透传，保持薄层。完成后即可供前端与 API 测试联调。
- **Phase 3/4 前端**：依赖 Phase 0 生成的契约类型与 Phase 2 的 GraphQL 字段；先 L1 codegen + 纯函数单测，再组件 unit/browser，逐层转绿。
- **Phase 5 QA**：按独立 API spec 落地 `tests/api` 套件，运行全量 API 回归与 E2E `@smoke`/相关工作流 spec 回归（API 与 E2E 串行，禁止并行跑同一套服务）。
- **发布顺序（§7.1）**：先 `agent-api`（契约/字段/解析先就绪）→ 再 `agent-web`（使用新字段与新输入语义）；无数据库迁移、无其它服务变更。回滚时先回滚 `agent-web` 再回滚 `agent-api`。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与实现文件同目录同名 `*.test.ts(x)` 一并更新；本文列出关键测试文件与覆盖点，其余同模式同步补齐。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 修改 | 新增 `enum WorkflowIsolationPreference { SUB_WORKER_PREFERRED SHARED }` 与注释（配置级优先执行模式，非实例最终模式；`SUB_WORKER_PREFERRED` 实例化时按控制器能力解析为 `SUB_WORKER` 或直接 `SHARED`；`SHARED` 恒普通共享）。`type ConfiguredWorkflow` 追加 `preferredIsolationMode: WorkflowIsolationPreference!`（配置级偏好；存量缺失读取归一 `SUB_WORKER_PREFERRED`）。`input ConfigureWorkflowInput` 与 `input ConfigureRepoWorkflowInput` 各追加 `preferredIsolationMode: WorkflowIsolationPreference`（可选：创建缺省 `SUB_WORKER_PREFERRED`；`updateConfiguredWorkflow` 缺省/`null` 保持原值）。`InstantiateWorkflowInput.isolationMode` 注释补充：仅 `USER + source=CONFIGURED` 且缺省/`null` 时按已配置工作流偏好与目标控制器 `resourceScopeCapabilities.supported === true` 解析；显式入参优先；`TEMPLATE`/`BLANK` 维持既有默认；`SESSION`/`AUTOMATION` 忽略偏好。`updateConfiguredWorkflow` 注释补充 REPO 来源编辑约束与错误口径 `repo workflow controller cannot be changed`。 | 提案 §3.1 / §3.1.1 / §3.1.2；不新增其它契约文件 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 修改 | 与 `contracts/workflow.graphql` 逐字段同步：新增 `WorkflowIsolationPreference` 枚举、`ConfiguredWorkflow.preferredIsolationMode: WorkflowIsolationPreference!`、`ConfigureWorkflowInput.preferredIsolationMode`、`ConfigureRepoWorkflowInput.preferredIsolationMode` 与语义注释；无其它 schema 结构变更。 | 提案 §3.1；`backend-rules.md` schema 镜像约定 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | 新增契约双写守卫用例（T-WCIP-SCHEMA1）：两份 SDL 均含 `WorkflowIsolationPreference` 两枚举值、`ConfiguredWorkflow.preferredIsolationMode` 非空、`ConfigureWorkflowInput` 与 `ConfigureRepoWorkflowInput` 的 `preferredIsolationMode` 可选；既有会话行为六处/字段计数守卫不回归。 | 提案 §3.1；现有 `workflow.test.ts` 守卫风格 |

**契约影响声明**：本次仅追加式变更，无字段重命名/移除/必填化；旧客户端不选择 `preferredIsolationMode` 仍可工作，旧 `configureWorkflow`/`configureRepoWorkflow`/`updateConfiguredWorkflow` 入参不传新字段行为兼容。其它 `contracts/*.graphql`、`contracts/control-plane-mcp.md`、WebSocket/内部协议契约、`contracts/observability.md` **零改动**。

### 3.2 backend

#### 3.2.1 agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/configured-workflow.ts` | 修改 | 导出 `WORKFLOW_ISOLATION_PREFERENCES = ['SUB_WORKER_PREFERRED', 'SHARED'] as const`、`WorkflowIsolationPreference` 类型与 `normalizeWorkflowIsolationPreference(raw: unknown): WorkflowIsolationPreference`（仅 `'SHARED'` 返回 `'SHARED'`，其余/缺失/`null` 归一为 `'SUB_WORKER_PREFERRED'`，读取侧使用）。Schema 新增 `preferredIsolationMode: { type: String, enum: WORKFLOW_ISOLATION_PREFERENCES, default: 'SUB_WORKER_PREFERRED' }`；不新增索引，不改来源字段与 `resourceWorkspaceId`。 | 提案 §4.1 / §5.2.1；领域模型 `60-工作流/01-聚合与实体.md` |
| `servers/agent-api/src/services/workflow/isolation.ts` | 新增 | 纯函数（无 DB/无上下文）：导出 `WorkflowIsolationResolutionSource = 'EXPLICIT' \| 'CONFIGURED_PREFERENCE' \| 'CONFIGURED_CAPABILITY_FALLBACK' \| 'DEFAULT' \| 'SESSION' \| 'AUTOMATION'` 与 `resolveWorkflowIsolationMode(input)`。入参：`creationOrigin: 'USER'\|'SESSION'\|'AUTOMATION'`、`source: InstantiateSource`、`requestedIsolationMode: 'SUB_WORKER'\|'SHARED'\|null\|undefined`、`configuredPreference?: WorkflowIsolationPreference\|null`、`controllerSupportsResourceScope?: boolean`。返回 `{ isolationMode: 'SUB_WORKER' \| 'SHARED' \| null; resolutionSource: WorkflowIsolationResolutionSource }`：① `SESSION`/`AUTOMATION` → `{ isolationMode: null, resolutionSource: 'SESSION'\|'AUTOMATION' }`（保留由 `resolveRootForCreation` 继承/共享，忽略偏好）；② 显式 `requestedIsolationMode` 非空 → 原值 + `EXPLICIT`；③ `USER + CONFIGURED` 未显式：偏好 `SHARED` → `SHARED` + `CONFIGURED_PREFERENCE`；偏好 `SUB_WORKER_PREFERRED` 且 `controllerSupportsResourceScope === true` → `SUB_WORKER` + `CONFIGURED_PREFERENCE`；否则 → `SHARED` + `CONFIGURED_CAPABILITY_FALLBACK`；④ 其余（`USER + TEMPLATE/BLANK` 未显式）→ `null` + `DEFAULT`（交由既有 `resolveRootForCreation` 按控制器类型解析）。 | 提案 §3.1.2 / §5.2.3 / §5.2.4 |
| `servers/agent-api/src/services/workflow/configured.ts` | 修改 | `ConfigureWorkflowInput` 与 `ConfigureRepoWorkflowInput` 增加 `preferredIsolationMode?: WorkflowIsolationPreference \| null`。`configure()` / `configureFromContent()` / `configureFromRepo()`：缺省或 `null` 写入 `SUB_WORKER_PREFERRED`，显式 `SHARED` 写入 `SHARED`（非法值由 GraphQL enum / Mongoose enum 拦截）。`update()`：① `assertWorkspaceWritable` 与存在性校验保持最前；② 对 `sourceKind === 'REPO'` 在调用 `getAvailableServerTypes`、任何写操作之前执行控制器不可变校验：`String(workflow.controllerId) !== String(input.controllerId)` → 抛 `new Error('repo workflow controller cannot be changed')`（零副作用）；③ `update()` 对 `input.name` 调用既有 `normalizeWorkflowName(input.name)`（与 `configure`/`configureFromRepo` 同口径：trim 后 1~64 字符，空白/超长抛 `invalid workflow name` 且零副作用），落库归一后的名称；④ `preferredIsolationMode` 仅在非 `null`/非 `undefined` 时覆盖，缺省/`null` 保持原值；⑤ 不写 `sourceKind` / `sourceRepoPath` / `sourceWorkingDirectoryId` / `sourceWorkspaceId` / `resourceWorkspaceId`；⑥ 继续走既有 `getAvailableServerTypes(input.controllerId, userId)`、`normalizeConfiguredNodes`、`validateTemplateGraph`、`validateAgentConfigs` 后才 `.save()`；不读取仓库文件/不触发仓库扫描。 | 提案 §3.1.1 / §3.2 / §5.1 流程 A / §5.2.2 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | ① 将 `ConfiguredWorkflow.findOne({ _id: input.configuredWorkflowId, ...actorFilter(userId) }).lean()` 的读取提前到创建 Worktree 之前/解析隔离模式前复用（`CONFIGURED` 来源缺失仍抛 `已配置工作流不存在或无权限`，不创建 `ResourceScope`，既有 Worktree 失败回滚语义保留）；② 仅当 `creationOrigin === 'USER' && input.source === 'CONFIGURED' && input.isolationMode == null` 且偏好为 `SUB_WORKER_PREFERRED` 时，按 `actorFilter(userId)` 读取目标控制器 `Controller.findOne({ _id: input.controllerId, ...actorFilter(userId) }).select('resourceScopeCapabilities').lean()`，`controllerSupportsResourceScope = controller?.resourceScopeCapabilities?.supported === true`（不跨用户/租户探测，不新增缓存）；③ 调用 `resolveWorkflowIsolationMode(...)` 得到 `effectiveIsolationMode` 与 `resolutionSource`，将 `isolationMode: effectiveIsolationMode` 传给既有 `resourceScopeService.resolveRootForCreation({...})`（`SHARED` 时服务返回 `resourceScopeId=null/resourceScopeRelation=null/isolationMode='SHARED'`；`SUB_WORKER` 时创建 `ResourceScope(status=NONE)`；`null` 时沿用 `resolveDefaultIsolationMode`；`SESSION`/`AUTOMATION` 行为不变）；④ `WorkflowInstance.isolationMode` 继续落解析后的实际模式；⑤ 每次 `instantiate` 在 `resolveRootForCreation` 返回后记录一次结构化日志 `logger.info({ event: 'workflow.isolation_mode_resolved', isolationMode: scopeResolution.isolationMode, resolutionSource, controllerId }, 'workflow isolation mode resolved')`，其中 `isolationMode` 取 `resolveRootForCreation` 之后的**最终实际模式**（恒为 `SUB_WORKER` / `SHARED`，避免 `DEFAULT`/`SESSION`/`AUTOMATION` 分支日志落 `null`），`resolutionSource` 取纯函数解析来源（无敏感字段、不新增 span/高频日志，字段口径遵循 `contracts/observability.md`）。 | 提案 §3.1.2 / §5.1 流程 B / §5.2.3~5.2.6 / §5.3 |
| `servers/agent-api/src/services/resource-scope/service.ts` | 零代码改动（审计确认） | 代码事实：`ResolveRootInput.isolationMode?: ResourceScopeIsolationMode \| null` 已存在，`resolveRootForCreation` 已支持接收到请求模式（`SHARED` 直接共享不建域；`SUB_WORKER` 建 `ResourceScope(status=NONE)`；`null` 按控制器类型默认）；状态机/协议不修改。仅补回归单测确认显式模式与默认模式行为未变。 | 提案 §3.2；代码事实 F3 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | `mapConfigured(doc)` 增加 `preferredIsolationMode: normalizeWorkflowIsolationPreference(doc.preferredIsolationMode)`（读侧非空归一）；`configureWorkflow` / `updateConfiguredWorkflow` / `configureRepoWorkflow` 继续将 `args.input` 透传给服务（含 `preferredIsolationMode`），`updateConfiguredWorkflow` 与 `configureRepoWorkflow` 保持既有入参归一与薄 resolver；无新增 Query/Mutation。 | 提案 §3.1.1 / §5.2.1 |
| `servers/agent-api/src/graphql/resolvers/home.ts` | 零代码改动（审计确认） | `homeOverview.configuredWorkflows` 复用 `mapConfigured`，随 `mapConfigured` 自动返回 `preferredIsolationMode`；`homeOverview.controllers` 已返回 `resourceScopeCapabilities`，无需改查询。 | 代码事实 F5 |
| `servers/agent-api/src/models/configured-workflow.test.ts` | 新增 | 模型单测：枚举默认值 `SUB_WORKER_PREFERRED`、显式 `SHARED` 落库、非法枚举被拒绝、`normalizeWorkflowIsolationPreference` 对缺失/`null`/未知值归一 `SUB_WORKER_PREFERRED`、`HUMAN/FLAG` 等既有字段不受影响。 | 提案 §4.1；TDD 切片 1 |
| `servers/agent-api/src/services/workflow/isolation.test.ts` | 新增 | 纯函数矩阵单测（T-WCIP-ISO1~N）：USER+CONFIGURED+未显式 × 偏好（`SUB_WORKER_PREFERRED`/`SHARED`）× 能力（`true`/`false`/`undefined`）；显式 `SUB_WORKER`/`SHARED` 优先；USER+TEMPLATE/BLANK 返回 `null`（默认交服务）；SESSION/AUTOMATION 返回 `null` 且忽略偏好；`resolutionSource` 枚举正确。 | 提案 §3.1.2 |
| `servers/agent-api/src/services/workflow/configured.test.ts` | 修改 | 更新既有 `ConfiguredWorkflow.create` 入参断言（新增 `preferredIsolationMode` 默认值）；新增：创建显式 `SHARED`；更新 `PREFERRED`↔`SHARED`、缺省/`null` 保持原值；`PLATFORM` 更新仍可切换控制器；`REPO` 更新同控制器成功且来源字段不变、偏好/节点/名称更新；`REPO` 更新不同控制器（含不存在/其他用户控制器）抛 `repo workflow controller cannot be changed` 且未调用 `getAvailableServerTypes`/未 `.save()`（零副作用）；`REPO` 更新不调用仓库模板扫描；`update()` 名称归一：空白/仅空格/超 64 字符名称抛 `invalid workflow name` 且零副作用，前后带空白名称 trim 后落库；非法图/缺 Agent 配置/能力不可用拒绝且原值不变；全局只读最前拒绝（既有测试覆盖保持）。 | 提案 §3.1.1 / §3.2；TDD 切片 2 |
| `servers/agent-api/src/services/workflow/configured.repo.test.ts` | 修改 | `configureFromRepo` 既有 `ConfiguredWorkflow.create` 断言补默认 `preferredIsolationMode`；新增显式 `SHARED` 配置落库、`sourceKind=REPO`/来源字段保持、租户归属字段保持。 | 提案 §3.1.1 / §4.1 |
| `servers/agent-api/src/services/workflow/instance.test.ts` | 修改 | 更新 `ConfiguredWorkflow.findOne` mock（读取提前到 Worktree 之前）与既有断言；新增解析矩阵服务级测试（`resolveRootForCreation` 收到期望 `isolationMode`）：USER+CONFIGURED 未显式偏好 `SUB_WORKER_PREFERRED` + 控制器 `supported=true` → `SUB_WORKER` 创建 scope；`supported=false`/能力缺失/`null` → `SHARED` 不创建 scope 且不进入 `DEGRADED`；偏好 `SHARED` → `SHARED` 不创建 scope；显式 `isolationMode` 覆盖偏好；控制器能力读取使用 `actorFilter(userId)`（跨用户不读取）；USER+TEMPLATE/BLANK 传 `null` 保持默认；SESSION/AUTOMATION 忽略偏好；偏好仅来自 `CONFIGURED` 来源（其它来源不查询偏好）；结构化日志字段包含 `isolationMode`/`resolutionSource` 且不含敏感信息。 | 提案 §3.1.2 / §5.2.3 / §5.2.4 / §5.3 |
| `servers/agent-api/src/services/resource-scope/service.test.ts` | 修改（回归补充） | 既有归属/继承/默认测试保持；补断言 `resolveRootForCreation({ isolationMode:'SHARED' })` 不建文档、`SUB_WORKER` 建 `NONE`、`null` 按云容器/local 默认不受影响（确认零结构改动）。 | 提案 §3.2；代码事实 F3 |
| `servers/agent-api/src/graphql/resolvers/workflow.test.ts` | 修改 | `mapConfigured` 单测：缺失/`null` 输出 `SUB_WORKER_PREFERRED`、`SHARED` 原样输出；`configuredWorkflows`/`configuredWorkflow` 输出带字段；`configureWorkflow`/`updateConfiguredWorkflow`/`configureRepoWorkflow` 将 `preferredIsolationMode` 透传给服务（含可选缺省）；既有委托断言更新。 | 提案 §3.1.1 / §5.2.1 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | 与 §3.1 contract 行同一测试文件：新增 `WorkflowIsolationPreference` / 字段 / 输入双写守卫（T-WCIP-SCHEMA1）；既有守卫保持通过。 | 提案 §3.1 |

#### 3.2.2 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 管理后台不读写 `configuredworkflows`、不涉及工作流配置/实例化；无新内部 REST 调用。 |
| `servers/controller-api` | 零改动 | `controllers.resourceScopeCapabilities` 的 register 白名单归一化与字段上报已存在（Issue #829），本期仅由 `agent-api` 读取既有字段，无协议/频道变更。 |
| `servers/cloud-controller` | 零改动 | 不参与已配置工作流/资源进程域模式解析；无容器生命周期/内部 REST 变更。 |
| `packages/agent-controller`（agent-gear） | 零改动 | `scope:*` 协议、`resourceScopeCapabilities` 上报与执行侧能力判定均不变；偏好解析完全在 `agent-api`。 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | 新增 `export type WorkflowIsolationPreference = 'SUB_WORKER_PREFERRED' \| 'SHARED'`；`ConfiguredWorkflowData` 增加 `preferredIsolationMode: WorkflowIsolationPreference`（兼容测试夹具可显式给出）；`ConfigureWorkflowInput` 与 `ConfigureRepoWorkflowInput` 增加可选 `preferredIsolationMode?: WorkflowIsolationPreference \| null`；`GET_CONFIGURED_WORKFLOWS` 选择 `preferredIsolationMode`；`CONFIGURE_WORKFLOW` / `CONFIGURE_REPO_WORKFLOW` / `UPDATE_CONFIGURED_WORKFLOW` 返回选择增加 `preferredIsolationMode`（及 `sourceKind` 等按需）以刷新本地结果。 | 提案 §2.3 / §3.1；代码事实 F6 |
| `apps/agent-web/src/graphql/home.ts` | 修改 | `HOME_OVERVIEW` 的 `configuredWorkflows` 选择增加 `preferredIsolationMode`（`homeOverview` 是设置中心/控制器配置页/实例化弹窗的共同数据源）。 | 提案 §2.3；代码事实 F6 |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 重新生成 | 由 `pnpm --dir apps/agent-web run graphql:codegen` 从更新后的契约与文档重新生成，禁止手改。 | `frontend-rules.md` L1 门禁 |
| `apps/agent-web/src/graphql/types.ts` | 审计/按需修改 | `ControllerResourceScopeCapabilitiesData` 已存在；`ConfiguredWorkflowData` 从 `./workflow` 导入，无需重复定义；若 `HomeOverviewData` 手写接口有 `configuredWorkflows` 字段则随 `ConfiguredWorkflowData` 自动获得新字段（核对类型编译通过）。 | 代码事实 F6 |
| `apps/agent-web/src/lib/resource-scope.ts` | 修改 | 新增展示/解析纯函数（唯一口径，组件不得自行拼接）：① `workflowIsolationPreferenceLabel(preference)` → `'子工作隔离模式优先'` / `'普通共享模式'`（缺失按 `SUB_WORKER_PREFERRED` 归一）；② `resolveInstantiateIsolationMode({ source, preference, controller })` → `{ mode: ResourceScopeIsolationMode; explanation: string \| null }`：`CONFIGURED` + 偏好 `SHARED` → `SHARED` + `该已配置工作流优先使用普通共享模式`；偏好 `SUB_WORKER_PREFERRED` + 控制器支持 → `SUB_WORKER` + 自动选择说明；偏好 `SUB_WORKER_PREFERRED` + 不支持/能力缺失 → `SHARED` + `当前控制器不支持子工作隔离，已按优先执行模式自动使用普通共享模式`；`TEMPLATE`/`BLANK` → `resolveDefaultIsolationMode(controller)` + `null`；③ `shouldShowResourceScopeDegradeHint(controller, isolationMode = 'SUB_WORKER')` 扩展为仅当 `isolationMode === 'SUB_WORKER'` 且控制器不支持/能力缺失时为 true（默认参数保持 `CreateWorkgroupDialog` 既有调用行为不变）；保留 `degradeHint` 与 `isolationModeLabel/Description`。 | 提案 §5.2.5；审核待确认事项 2；代码事实 F7 |
| `apps/agent-web/src/components/workflow/IsolationPreferenceField.tsx` | 新增 | 复用单选项组件：props `{ value: WorkflowIsolationPreference; onChange: (v) => void; disabled?: boolean; name?: string }`；渲染「优先执行模式」两个单选项「子工作隔离模式优先」「普通共享模式」及简短说明（默认选中 `SUB_WORKER_PREFERRED`）；`data-testid="configured-isolation-preference"` 与选项 testid；遵循 `ui-ux-standards.md`（`text-sm`/`text-xs`、语义 token、无原生 Emoji、窄屏 `min-w-0`/`break-words`）。 | 提案 §5.2.2；PRD §3.4 |
| `apps/agent-web/src/components/workflow/ConfigureWorkflowDialog.tsx` | 修改 | ① 状态新增 `preferredIsolationMode`（编辑取 `editing.preferredIsolationMode`，缺省归一 `SUB_WORKER_PREFERRED`；新建默认 `SUB_WORKER_PREFERRED`），渲染 `IsolationPreferenceField` 并纳入 `ConfigureWorkflowInput` 提交；② 新增可选 props `onSaved?: () => void`，保存成功后回调（供 `RepoWorkflowSection` 等父组件在 `refetchHome` 之外感知成功并刷新 `onChanged`）；`ConfigureWorkflowDialogProps` 保持 `open/onOpenChange/initialTemplateId/editing` 兼容；③ `sourceKind === 'REPO'` 编辑模式：标题「编辑已配置工作流」，展示只读来源信息（`项目模板` Badge、`sourceRepoPath`、来源工作目录名称/路径——优先从 `homeData.workingDirectories` 按 `sourceWorkingDirectoryId` 匹配，缺失展示「工作目录不可用或已删除」并保留 id 说明），控制器选择固定禁用为原控制器展示，不提供模板切换/控制器切换；④ 绑定控制器离线时的提示与阻断：编辑模式（尤其 REPO 固定控制器）展示并阻断文案 `控制器能力信息不可用（可能离线），请确认控制器在线后重试`（PLATFORM 编辑仍允许改选在线控制器，选到在线后恢复正常）；⑤ 未保存离开确认：以打开时基线快照（`name`/`controllerId`/`preferredIsolationMode`/`nodes`）做脏检查，有改动关闭时弹出 `ConfirmDialog`（文案「放弃未保存的改动？」），保存成功后直接关闭不误弹；新建模式的基线须在初始化回填完成后确立（模板节点图自动加载、单在线控制器自动选中等 `useEffect` 完成并回填 `name`/`controllerId`/`nodes`/`preferredIsolationMode` 后再建立基线，避免打开即误判为脏）；⑥ 编辑模式禁用模板描述（`sourceTemplate` 不存在时 REPO 来源说明来自只读来源信息）；`updateConfiguredWorkflow` 入参包含 `preferredIsolationMode`，新建 `configureWorkflow` 入参包含该字段；`editing` 类型保持 `ConfiguredWorkflowData`（REPO 数据由 homeOverview 提供完整 nodes）。 | 提案 §5.1 流程 A / §5.2.2；PRD §3.2/§3.4/§3.5；审核待确认事项 3；返工非阻断建议 1 |
| `apps/agent-web/src/components/workflow/ConfigureRepoWorkflowDialog.tsx` | 修改 | 新增 `preferredIsolationMode` 状态（默认 `SUB_WORKER_PREFERRED`），渲染 `IsolationPreferenceField`，提交 `configureRepoWorkflow` 入参包含该字段；基线脏检查字符串包含 `preferredIsolationMode`；其余布局/脏检查/能力加载行为保持。 | 提案 §3.1.1 / §5.2.2；PRD §3.2 |
| `apps/agent-web/src/components/cloud-host/RepoWorkflowSection.tsx` | 修改 | ① `repoWorkflows` 条目增加「编辑」按钮（与「删除」并列）；点击设置 `editingWorkflow` 并打开 `ConfigureWorkflowDialog`（`editing={editingWorkflow}`、`open` 受控、`onSaved={() => { void refetchHome(); onChanged?.() }}`）；② 条目只读展示（当前名称、项目模板 Badge、来源路径）旁展示优先模式标签/徽标（`workflowIsolationPreferenceLabel`），与设置中心一致；③ 新建配置入口保持 `ConfigureRepoWorkflowDialog`（可选：新增偏好字段后无需改 props）；④ 删除确认与原有扫描/刷新行为不变。 | PRD 功能点 1 / §3.4；提案 §5.2.2；审核待确认事项 4（计划期裁决 C4） |
| `apps/agent-web/src/components/settings/WorkflowSection.tsx` | 修改 | 已配置工作流卡片（平台与项目来源统一）展示优先执行模式标签（`Badge` 或等价语义标签，`text-xs`）；「编辑」按钮继续传 `editing: workflow`（现在支持 REPO 来源，编辑弹窗内部只读来源与固定控制器）；项目来源卡片保留 `项目模板` 徽标与 `sourceRepoPath` 说明；模板版本更新提示/重新复制逻辑不变；删除确认不变。 | PRD §3.2 / §3.4；审核待确认事项 4（C4） |
| `apps/agent-web/src/components/workflow/InstantiateWorkflowDialog.tsx` | 修改 | ① 读取 `selectedWorkflow.preferredIsolationMode` 与 `selectedController.resourceScopeCapabilities`，用 `resolveInstantiateIsolationMode` 计算自动预选值；`userTouchedIsolationRef` 在打开、切换来源、选择已配置工作流时重置为 `false`，当未手动切换时随来源/偏好/控制器能力变化更新 `isolationMode`；用户手动点击单选项设置 `userTouchedIsolationRef.current = true`，只影响本次提交，不写回配置；② 在 `source === 'CONFIGURED'` 且已选已配置工作流时展示自动解析说明文案（`data-testid="instantiate-isolation-resolution-hint"`，来自纯函数 `explanation`）；③ 降级警告改为 `shouldShowResourceScopeDegradeHint(selectedController, isolationMode)`（仅当前实际选中 `SUB_WORKER` 且控制器不支持时展示 `degradeHint`；自动解析为 `SHARED` 时只展示普通说明，不展示降级警告）；④ 提交入参：`source === 'CONFIGURED'` 且 `!userTouchedIsolationRef.current` 时**省略 `isolationMode` 字段**（不传 key），交由服务端按偏好与实时能力权威解析；用户手动切换后显式传 `isolationMode`；`TEMPLATE`/`BLANK` 保留既有显式传值行为；⑤ 其余草稿/两步/摘要/Worktree/快速覆盖逻辑不变。 | 提案 §5.2.5 / §3.1.2；PRD 流程 B / §3.4；审核待确认事项 1/2（C1/C2） |
| `apps/agent-web/src/lib/__tests__/resource-scope.test.ts` | 修改 | 新增纯函数测试（T-WCIP-WEB1）：偏好标签两态/缺失归一；`resolveInstantiateIsolationMode` 六组组合（偏好 `SHARED` 支持/不支持、`SUB_WORKER_PREFERRED` 支持/不支持/能力缺失、TEMPLATE/BLANK 默认）返回 mode 与说明；`shouldShowResourceScopeDegradeHint` 在 `SUB_WORKER` 不支持为 true、`SHARED` 不支持为 false、`SUB_WORKER` 支持为 false、旧单参调用保持既有行为。 | 提案 §5.2.5；审核待确认事项 2 |
| `apps/agent-web/src/components/__tests__/ConfigureWorkflowDialog.test.tsx` | 修改 | 新增/更新（T-WCIP-WEB2）：新建默认选中「子工作隔离模式优先」，可切换并随 `configureWorkflow` 提交；编辑预填 `preferredIsolationMode` 并随 `updateConfiguredWorkflow` 提交；REPO 来源编辑只读展示来源路径/工作目录、控制器不可切换、提交原 `controllerId`；REPO 绑定离线控制器提示 `控制器能力信息不可用（可能离线），请确认控制器在线后重试` 且不提交；有未保存改动关闭弹出放弃确认，无改动直接关闭，保存成功调用 `onSaved` 且不弹确认；新建模式在模板节点自动加载/单控制器自动选中完成后基线同步，不因初始化 effect 误判为脏；既有控制器/能力/节点测试按新 UI 断言同步。 | PRD 功能点 1/2；提案 §5.2.2；审核待确认事项 3；返工非阻断建议 1 |
| `apps/agent-web/src/components/workflow/__tests__/ConfigureRepoWorkflowDialog.test.tsx` | 修改 | 新增断言：默认 `SUB_WORKER_PREFERRED`；切换 `SHARED` 后提交 `{ workingDirectoryId, fileName, name, nodes, preferredIsolationMode:'SHARED' }`；偏好变化触发脏检查确认；既有节点预填/布局测试保持。 | PRD 功能点 2 |
| `apps/agent-web/src/components/cloud-host/__tests__/RepoWorkflowSection.test.tsx` | 修改 | 已配置项目条目展示「编辑」「删除」两个入口；点击「编辑」以该 workflow 作为 `editing` 打开 `ConfigureWorkflowDialog`；条目展示优先执行模式标签（`子工作隔离模式优先`/`普通共享模式`）；删除/扫描/本地控制器既有测试保持。 | PRD 功能点 1 / §3.4 |
| `apps/agent-web/src/components/__tests__/WorkflowSection.test.tsx` | 修改 | 已配置卡片展示优先执行模式标签；项目来源条目点击「编辑」仍打开 `ConfigureWorkflowDialog` 且 `editing.sourceKind==='REPO'`（由弹窗只读来源）；既有模板管理/空态/版本提示测试保持。 | PRD §3.4 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.test.tsx` | 修改 | 更新既有执行模式测试（T-WFRS-WEB3）并新增（T-WCIP-WEB3）：已配置工作流 `SUB_WORKER_PREFERRED` + 控制器支持自动选中 `SUB_WORKER` 并展示自动选择说明；`SUB_WORKER_PREFERRED` + 不支持/能力缺失自动选中 `SHARED`、展示普通说明、不展示降级警告；`SHARED` + 支持自动选中 `SHARED` 且不展示降级警告；未手动切换时提交 input **不含 `isolationMode`**（`Object.hasOwn(input,'isolationMode') === false`）；手动切换后提交包含所选 `isolationMode`；再次打开/切换已配置工作流后恢复按新配置自动预选；手动切到 `SUB_WORKER` 且控制器不支持时重新展示降级警告；`TEMPLATE`/`BLANK` 默认与显式提交口径保持。 | 提案 §3.1.2 / §5.2.5；审核待确认事项 1/2 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.browser.test.tsx` | 修改 | 补充真实 Chromium 场景：自动解析说明文案与优先模式选择/配置弹窗在窄视口下无横向溢出（沿用 `expectNoHorizontalOverflow`）；既有浏览器用例保持通过。 | `frontend-rules.md` / `frontend-testing-architecture.md` L2 |
| `apps/agent-web/src/graphql/__tests__/home.test.ts` / `workflow.test.ts` | 修改 | 文档断言补齐：`HOME_OVERVIEW` 的 `configuredWorkflows` 选择 `preferredIsolationMode`；`GET_CONFIGURED_WORKFLOWS` 选择该字段；`CONFIGURE_WORKFLOW` / `CONFIGURE_REPO_WORKFLOW` / `UPDATE_CONFIGURED_WORKFLOW` 返回选择包含该字段；既有字段断言保持。 | 提案 §3.1；L1 契约文档守卫 |

#### 3.3.2 admin-web

零改动（管理后台不涉及工作流配置/实例化/资源进程域偏好；`apps/admin-web` 不消费 `configuredWorkflows` 或 `WorkflowIsolationPreference`）。

#### 3.3.3 前端命令参考

```bash
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
```

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| 数据库迁移（`servers/agent-api/src/migrations/**`） | 零改动 | `preferredIsolationMode` 有 schema 默认值且读侧对存量缺失/`null` 归一为 `SUB_WORKER_PREFERRED`，无需回填脚本；`workflowinstances` / `resourcescopes` / `controllers` 结构与索引不变；`configuredworkflows` 无新索引（既有 `{userId:1, controllerId:1}` 足够）。见 §6。 |
| `servers/agent-api/src/config/index.ts` / `aspire/AgentGear.AppHost/**` / `deploy/**` | 零改动 | 无新必填/可选环境变量、无新服务/容器/端口/Data Volume/镜像；`aspire/manifest` 无需重新发布。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增日志字段字典/脱敏规则/频道；实例化解析结果使用既有结构化字段（`event`/`isolationMode`/`resolutionSource`/`controllerId`）与既有 `logger`；禁止手改 vendor 副本。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；无迁移脚本/新 Secret；回滚依赖追加式契约与字段未被旧版本读取的兼容性（回滚顺序见 §7.2）。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261219-feat-workflow-config-edit-and-isolation-preference.md` | 新增（本文件） | 本实现计划；随 PR 提交。 |
| `docs/engineering/plan/20261219-feat-workflow-config-edit-and-isolation-preference-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts` | 新增 | 按 API spec 落地 `API-WCIP1~21`；不得以修改既有用例替代。 |
| `tests/api/src/agent-api/workflow-config-edit-isolation-preference-support.ts` | 新增 | 本套件夹具/helper：复用 `workflow-resource-scope-support.ts` 的 fake controller（含 `capabilities`/`omitCapabilities`/`reconnect`）、`createUser`/`createWorkspace`/`instantiateWorkflow`/`queryWorkflowInstance`/`readScopeByRoot`/`readWorkflowDoc`/`readControllerDoc`/`gql`/`gqlError`；新增 `createWorkflowTemplate`、`createConfiguredWorkflow`（可指定 `preferredIsolationMode`）、`createRepoConfiguredWorkflow`、`updateConfiguredWorkflow`、`queryConfiguredWorkflow(s)`、`homeConfiguredWorkflows`、`readConfiguredWorkflowDoc`、`insertLegacyConfiguredWorkflow`、`setFakeCapabilities`（修改 `fake.opts.capabilities` 后 `fake.reconnect()`）；MCP 自动化/派生复用 `../support/control-plane.js` 与 `workflow-resource-scope-support.ts` 既有 `callAdminTool`/`setupActiveWorkflow`；不重复 mock 新协议。 |
| `tests/api/src/agent-api/repo-workflow.test.ts` | 修改（回归） | 既有 `configureRepoWorkflow` / `configuredWorkflows` 查询按新增非空字段检查是否需补选择；不改变既有断言语义；必要时补默认 `preferredIsolationMode=SUB_WORKER_PREFERRED` 断言（新增独立套件为主，不替代）。 |
| `tests/api/src/agent-api/workflow.test.ts` | 修改（回归） | 既有 `configureWorkflow` / `updateConfiguredWorkflow` / `instantiateWorkflow` 测试确认新增可选字段不破坏旧调用；如测试选择 `configuredWorkflows` 则补 `preferredIsolationMode` 默认断言/保持旧断言兼容；不改变既有行为期望。 |
| `tests/api/src/agent-api/workflow-resource-scope.test.ts` | 修改（回归） | 既有 `API-WFRS1~70` 在默认偏好下行为应保持不变（`API-WFRS1` 云容器 USER 默认 `SUB_WORKER` 仍成立因为偏好默认 `SUB_WORKER_PREFERRED` 且 fake 默认能力 `supported=true`；`API-WFRS3` local 默认 `SHARED` 仍成立因为 local fake 默认能力 `supported=true` 但来源为 BLANK）；如发现隐式构造 `CONFIGURED` 的用例受新逻辑影响，按新契约修正夹具/断言并记录。 |
| `tests/e2e/src/cloud-host-repo-workflow.spec.ts` / `local-controller-feature-parity.spec.ts` / `workflow.spec.ts` | 修改（回归） | 仅更新/补充受影响的 E2E 断言与 1 条黄金路径（仓库工作流配置→编辑保存→优先模式展示；或既有 E2E 中扩展断言），覆盖前端入口与真实跨服务闭环；不新增 UI 穷举 spec；`@smoke` 保持通过。 |
| 文档同步/复核 | 修改（如有偏差） | 核对 6 篇领域模型与实现代码事实一致；若 `updateConfiguredWorkflow` REPO 约束顺序、日志事件名或前端离线文案与模型不一致，按代码事实回写；不改动历史归档/已发布文档。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，且一次只验证一个可观察行为：

1. **契约守卫切片**：先改 `servers/agent-api/src/graphql/schemas/workflow.test.ts`（`WorkflowIsolationPreference` / 字段 / 输入双写守卫，RED）→ 修改 `contracts/workflow.graphql` 与 `schemas/workflow.ts`（GREEN）→ 跑 `pnpm --dir apps/agent-web run graphql:codegen`（此阶段前端类型尚未改，可按顺序在 P3 再更新文档）。
2. **归一纯函数切片**：先写 `models/configured-workflow.test.ts` 的默认值/归一用例 → 实现模型字段与 `normalizeWorkflowIsolationPreference`。
3. **解析纯函数切片**：先写 `services/workflow/isolation.test.ts` 覆盖矩阵（§3.1.2）→ 实现 `isolation.ts`（无 DB 依赖，毫秒级验证）。
4. **已配置工作流服务切片**：先写 `configured.test.ts` / `configured.repo.test.ts` 的偏好默认/更新保持/REPO 不可变约束/校验零副作用用例 → 实现 `configured.ts` 改动；现有 `configureWithContent`/`update` 测试同步更新。
5. **实例化解析切片**：先写 `instance.test.ts` 矩阵测试（mock controller 查询、`resourceScopeService` 入参、scope 不创建）→ 实现 `instance.ts` 中读取提前、能力查询、纯函数调用、日志；补 `resource-scope/service.test.ts` 回归。
6. **GraphQL 映射切片**：先写 `resolvers/workflow.test.ts` `mapConfigured` 与输入透传测试 → 实现 `resolvers/workflow.ts`（`home` 复用验证）。
7. **前端 L1→纯函数切片**：更新 `graphql/workflow.ts` / `home.ts` 文档与手写类型 → `graphql:codegen` → `graphql:check`；先写 `lib/__tests__/resource-scope.test.ts` 新函数测试（RED）→ 实现 `lib/resource-scope.ts`（GREEN）。
8. **前端组件 L2 切片**：按 `IsolationPreferenceField` → `ConfigureRepoWorkflowDialog` → `ConfigureWorkflowDialog` → `RepoWorkflowSection`/`WorkflowSection` → `InstantiateWorkflowDialog` 顺序，先写/更新对应 `*.test.tsx` 断言（RED）→ 实现组件（GREEN）→ 跑 `test:unit`；最后补 `InstantiateWorkflowDialog.browser.test.tsx` 布局/溢出断言并跑 `test:browser`。
9. **L3 API 切片**：按独立 API spec 落地新增 `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts` 与 support（先按 spec 编写用例），启动 Aspire 后执行；若有失败按 RED→FIX 修复实现，禁止放宽断言绕过。
10. **L4 收口**：更新受影响 E2E 断言/黄金路径，串行执行 `pnpm --dir tests/e2e run test:smoke` 与相关 spec（禁止与 `tests/api` 并行）。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `60-工作流`（`ConfiguredWorkflow` 聚合） | `ConfiguredWorkflow` 新增配置级 `preferredIsolationMode`（领域值枚举），由 `ConfiguredWorkflowService` 唯一写入与校验；REPO 来源编辑保持来源身份与控制器绑定不可变；`updateConfiguredWorkflow` 全量节点图校验与能力校验复用已有聚合不变量。 | 偏好是配置级默认偏好，不是实例最终模式；聚合内不变量（名称/图校验/能力校验/REPO 控制器固定/来源不可变）留在服务层，不散落 resolver；`mapConfigured` 只做读侧归一，不修改聚合。 |
| `60-工作流`（`WorkflowInstance` 聚合/实例化服务） | 实例化时按「显式入参 > `USER+CONFIGURED` 配置偏好 + 目标控制器实时能力 > 既有默认」解析实际隔离模式并冻结到 `WorkflowInstance.isolationMode`；既有实例快照/状态不因配置修改变化。 | 解析逻辑抽为纯函数（`isolation.ts`）便于测试；`WorkflowInstanceService` 编排读取配置/控制器能力并调用 `ResourceScopeService`；`SESSION`/`AUTOMATION` 保持既有归属/继承规则，禁止绕过父域权限。 |
| `E0-资源进程域`（`ResourceScope` 聚合） | 不改聚合结构/状态机/协议；`ResourceScopeService.resolveRootForCreation` 继续按传入的已解析模式决定是否创建 `ResourceScope(status=NONE)`；`SUB_WORKER_PREFERRED` 不支持时由上游直接收敛为 `SHARED`（无文档、非 `DEGRADED`）。 | `DEGRADED` 仅保留给「已选择/已创建 `SUB_WORKER` 后运行期初始化不可用/能力丢失」与显式选择场景；能力判定在实例化时点实时读取 `Controller.resourceScopeCapabilities.supported === true`，不在保存配置时固化、不缓存结果。 |
| `30-控制器` | `controllers.resourceScopeCapabilities` 只读消费；能力查询按 `actorFilter(userId)` 限定归属，不跨租户/跨用户探测。 | 不修改控制器模型/上报协议；能力缺失/null 视为不支持。 |
| `20-工作区` | 沿用 `assertWorkspaceWritable` 与 `actorFilter` / 工作区作用域；旧/团队工作区权限口径不变。 | 写路径最前拒绝只读工作区且零副作用；不新增权限点；REPO 来源字段不信任客户端声明。 |
| `80-计费与计量` / `A0-GitHub集成` / `C0-工作群组` / 其它 | 零领域变更 | 工作区/工作组/自动化触发/会话派生不受偏好影响；不新增事件/频道/计费项。 |

## 5. 测试矩阵

> 测试分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:codegen` + `graphql:check` + `tsc -b`）、L2 前端 unit/browser（Vitest）、L3 后端 API 集成（独立 spec `20261219-feat-workflow-config-edit-and-isolation-preference-api-spec.md`，落地 `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts`）、L4 精简 E2E（既有黄金路径回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | GraphQL 契约守卫 | T-WCIP-SCHEMA1：两份 SDL `WorkflowIsolationPreference` 枚举/字段/输入一致；既有字段计数守卫不回归 | `servers/agent-api/src/graphql/schemas/workflow.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas/workflow.test.ts` |
| 后端 unit | 模型与归一纯函数 | T-WCIP-MODEL1：默认 `SUB_WORKER_PREFERRED`、显式 `SHARED`、非法枚举拒绝、缺失/`null`/未知归一 | `servers/agent-api/src/models/configured-workflow.test.ts` | `pnpm --dir servers/agent-api test -- run src/models/configured-workflow.test.ts` |
| 后端 unit | 解析矩阵纯函数 | T-WCIP-ISO1：USER+CONFIGURED 显式/偏好/能力组合、TEMPLATE/BLANK 默认、SESSION/AUTOMATION 忽略偏好、`resolutionSource` 正确 | `servers/agent-api/src/services/workflow/isolation.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/isolation.test.ts` |
| 后端 unit | 已配置工作流服务 | T-WCIP-CFG1：创建默认/显式偏好；T-WCIP-CFG2：更新缺省/`null` 保持、显式切换；T-WCIP-CFG3：REPO 同控制器编辑保持来源字段且不扫描/不覆盖来源；T-WCIP-CFG4：REPO 不同控制器抛 `repo workflow controller cannot be changed` 且零副作用；T-WCIP-CFG5：图/Agent 能力校验失败与名称非法（空白/超长 `invalid workflow name`）不写库、非法名称零副作用；全局只读最前拒绝 | `services/workflow/configured.test.ts`、`configured.repo.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/configured.test.ts src/services/workflow/configured.repo.test.ts` |
| 后端 unit | 实例化服务 / 资源进程域回归 | T-WCIP-INST1：矩阵全组合（偏好 SHARED/SUB_WORKER_PREFERRED × 能力 true/false/缺失 × 显式/未显式 × 来源/创建来源）；T-WCIP-INST2：`resolveRootForCreation` 入参、scope 创建/不创建、`DEGRADED` 不误入；T-WCIP-INST3：能力查询 `actorFilter` 归属与日志字段；T-WCIP-INST4：`resolveRootForCreation` 既有行为回归 | `services/workflow/instance.test.ts`、`services/resource-scope/service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/workflow/instance.test.ts src/services/resource-scope/service.test.ts` |
| 后端 unit | GraphQL resolver 映射/透传 | T-WCIP-RES1：`mapConfigured` 读侧归一（缺失/`null`→`SUB_WORKER_PREFERRED`、`SHARED` 保持）；T-WCIP-RES2：三个 mutation 透传 `preferredIsolationMode`（含缺省） | `servers/agent-api/src/graphql/resolvers/workflow.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/resolvers/workflow.test.ts` |
| 后端 unit | 既有后端全量回归 | 全部既有单测（workflow/configured/resource-scope/repo-workflow 等）不回归；`no-console` 守卫通过 | `servers/agent-api/src/**/*.test.ts` | `pnpm --dir servers/agent-api test` |
| 前端 L1 | GraphQL codegen 契约 | `preferredIsolationMode` 类型/文档选择、`WorkflowIsolationPreference` 生成类型、`graphql:check` 与 `tsc -b` 通过 | `apps/agent-web/src/graphql/generated/*`、`graphql/workflow.ts`、`graphql/home.ts` | `pnpm --dir apps/agent-web run graphql:codegen && pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 unit | 展示/预选纯函数 | T-WCIP-WEB1：标签、自动预选矩阵（含能力缺失）、说明文案、降级提示条件、旧单参兼容 | `apps/agent-web/src/lib/__tests__/resource-scope.test.ts` | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 unit | 弹窗/列表组件 | T-WCIP-WEB2：配置/编辑弹窗偏好选择、REPO 来源只读/控制器固定/离线提示/脏检查；T-WCIP-WEB3：实例化弹窗自动预选/说明/降级提示条件/未手动省略 `isolationMode`/手动覆盖/切源重算；T-WCIP-WEB4：仓库区块编辑入口与标签、设置中心标签；T-WCIP-WEB5：GraphQL 文档字段断言 | `components/__tests__/ConfigureWorkflowDialog.test.tsx`、`components/__tests__/WorkflowSection.test.tsx`、`components/cloud-host/__tests__/RepoWorkflowSection.test.tsx`、`components/workflow/__tests__/ConfigureRepoWorkflowDialog.test.tsx`、`components/workflow/__tests__/InstantiateWorkflowDialog.test.tsx`、`graphql/__tests__/home.test.ts` / `workflow.test.ts` | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 browser | 真实 Chromium 布局/交互 | T-WCIP-WEB-B1：实例化弹窗说明/执行模式与配置弹窗新字段在窄视口无横向溢出；既有浏览器用例回归 | `components/workflow/__tests__/InstantiateWorkflowDialog.browser.test.tsx`（及必要新增断言） | `pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | 跨服务 GraphQL/DB/fake controller/MCP | 独立 spec `API-WCIP1~21`：默认/存量/更新/REPO 编辑/不可变约束/校验零副作用/解析矩阵（云容器与本地能力组合）/显式优先/能力实时变化/偏好修改不影响旧实例/TEMPLATE+BLANK/SESSION+AUTOMATION/权限跨租户只读未登录 | `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts` + `-support.ts`；既有 `repo-workflow.test.ts`、`workflow.test.ts`、`workflow-resource-scope.test.ts` 回归 | `pnpm --dir tests/api test -- run src/agent-api/workflow-config-edit-isolation-preference.test.ts` + `pnpm --dir tests/api test` |
| L4 E2E | 跨服务核心用户路径 | 仓库工作流区块项目来源配置→编辑（不重新扫描）→保存→偏好展示→实例化预选/提交（既有 `cloud-host-repo-workflow.spec.ts` 扩展或相关 spec 精选回归）；设置中心偏好展示；`@smoke` 通过 | `tests/e2e/src/cloud-host-repo-workflow.spec.ts`、`local-controller-feature-parity.spec.ts`、`workflow.spec.ts` | `pnpm --dir tests/e2e run test:smoke` 与相关 spec（串行，禁止与 API 并行） |

**回归底线**：既有 `API-WFRS1~70`（尤其默认模式/scope 创建/`DEGRADED`）、`workflow.test.ts`（配置/编辑/实例化）、`repo-workflow.test.ts`（项目模板配置/删除/本地控制器）必须保持通过；所有前端既有测试只按新文案/新交互断言更新，不允许为通过而弱化权限/隔离语义断言。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射

| 集合 | 字段 | 变动 | 默认/约束 | 读取/写入口径 | 索引 |
|---|---|---|---|---|---|
| `configuredworkflows` | `preferredIsolationMode` | 新增 | String 枚举 `SUB_WORKER_PREFERRED` / `SHARED`，默认 `SUB_WORKER_PREFERRED`；存量缺失/`null` 读取归一 `SUB_WORKER_PREFERRED` | 仅 `agent-api` `ConfiguredWorkflowService` 写入；创建缺省写默认、显式写显式值；更新缺省/`null` 保持原值；`mapConfigured` 读侧归一；`configureWorkflow` / `configureRepoWorkflow` / `updateConfiguredWorkflow` / `configuredWorkflows` / `configuredWorkflow` / `homeOverview.configuredWorkflows` 一致 | 不变（既有 `{userId:1, controllerId:1}`；`resourceWorkspaceId` 单字段索引不变） |
| `workflowinstances` | `isolationMode` / `resourceScopeId` / `resourceScopeRelation` | 无结构变更 | 继续由实例化解析结果冻结实际模式（`SUB_WORKER`/`SHARED`） | 偏好只影响新建实例解析输入，不反写已有实例；旧实例字段值不变 | 不变 |
| `resourcescopes` | 文档/状态机 | 无结构变更 | 仅当解析结果为 `SUB_WORKER` 时创建 `status=NONE`；`SHARED`/偏好不支持时不创建 | 由 `ResourceScopeService.resolveRootForCreation` 既有逻辑处理 | 不变 |
| `controllers` | `resourceScopeCapabilities` | 无结构变更 | 既有字段（`supported` Boolean，缺失/null 视为不支持） | 实例化时按目标控制器实时读取，不缓存解析结果 | 不变 |

### 6.2 无迁移说明与执行顺序

```mermaid
flowchart LR
    A["阶段 1 后端先行<br/>发布 agent-api（契约增量 + 模型字段 + 解析逻辑）"] --> B["阶段 2 存量兼容<br/>无 DB 迁移/无回填<br/>读侧缺失/null 归一 SUB_WORKER_PREFERRED"]
    B --> C["阶段 3 前端发布<br/>发布 agent-web（新字段/编辑入口/自动预选/省略传参）"]
    C --> D["阶段 4 验证<br/>L3 API spec + 前端 L2 + E2E smoke 串行回归"]
```

1. **无数据库迁移**：不新增 `servers/agent-api/src/migrations/0xx` 文件，不修改 `migrations` 账本/启动迁移列表；`configuredworkflows` 新字段由 Mongoose schema 默认值与服务写入保证，存量记录不写库也能正确读取（`normalizeWorkflowIsolationPreference` 归一 `SUB_WORKER_PREFERRED`）。
2. **顺序**：必须先升级 `agent-api`（提供新 schema 字段与入参、解析能力）再升级 `agent-web`（新前端操作会查询 `preferredIsolationMode` 并可能向 mutation 发送该输入）；`agent-api` 升级后旧前端仍可正常使用（不选择新字段、不传新输入时服务默认/保持原值）。
3. **兼容窗口**：本次不删除/改名任何既有字段；如需回滚，见 §7.2（先回滚前端再回滚后端；已写入的 `preferredIsolationMode` 字段对旧版代码无损保留）。
4. **领域模型同步**：实现完成后核对 `60-工作流`、`E0-资源进程域`、术语表、上下文地图；若发现 `updateConfiguredWorkflow` 校验顺序/错误文案/前端离线文案/读侧归一实现与领域模型不一致，以代码事实回写领域模型并随 PR 提交。

## 7. 上线单

### 7.1 发布步骤（无迁移、追加式契约，后端先行）

1. **发布前准备**：
   - 备份 MongoDB（至少 `configuredworkflows` 集合，作为审慎回滚保护；本次无 schema 迁移）。
   - 确认待发布镜像包含 `contracts/workflow.graphql` 增量、`servers/agent-api` 新版本与 `apps/agent-web` 新版本；确认 `controller-api`、`cloud-controller`、`admin-api`、`agent-gear` 无需同步升级（既有能力上报已支持）。
   - 确认无新环境变量/Secret/端口/频道依赖（见 §7.4）。
2. **部署 `agent-api` 新版本**：
   - 滚动重启 `agent-api` 实例；观察启动日志无迁移新条目（本次无新迁移）、无 `no-console`/配置错误。
   - 验证 GraphQL schema 包含 `WorkflowIsolationPreference`、`ConfiguredWorkflow.preferredIsolationMode`、`ConfigureWorkflowInput.preferredIsolationMode`、`ConfigureRepoWorkflowInput.preferredIsolationMode`。
   - 用只读查询/冒烟脚本验证旧接口行为不变：`configureWorkflow` 不传新字段仍成功且 `preferredIsolationMode=SUB_WORKER_PREFERRED`；旧存量记录读取正常；`instantiateWorkflow` 显式 `isolationMode` 行为不变。
3. **部署 `agent-web` 新版本**：
   - 发布前端（已通过 `graphql:codegen`/`graphql:check`/`build`）；验证云容器/本地控制器仓库工作流「编辑」入口、设置中心已配置卡片优先模式标签、编辑弹窗只读来源/固定控制器/离线提示/脏检查、实例化弹窗自动预选与说明/省略 `isolationMode`。
   - 后端先于前端的窗口期内，旧前端不受影响；前端发布后若发现异常，优先回滚前端。
4. **其它服务**：`controller-api` / `cloud-controller` / `admin-api` / `agent-gear` 无需发布（按常规版本节奏即可，无行为差异；如发布也仅镜像刷新）。
5. **验收与归档**：
   - 串行执行 L3 新增 API 套件 `API-WCIP1~21` + `tests/api` 既有回归；执行前端 L2 unit/browser、`graphql:check`/`build`、`tests/e2e` smoke 与仓库工作流相关 spec 回归（禁止 API 与 E2E 并行同一套服务）。
   - 观察 §7.3 指标；确认无异常后更新验收记录/领域模型回写（如有）。

### 7.2 回滚方案

| 阶段 | 回滚动作 | 前提/风险 |
|---|---|---|
| 仅部署 `agent-api`，前端尚未发布 | 可回滚 `agent-api` 到上一版本镜像。已写入的 `configuredworkflows.preferredIsolationMode` 字段对旧版本 schema 为未知字段，Mongoose 默认严格 schema 不读取但已有文档数据保留；旧版 `update` 仅更新既有字段，字段不会被主动清除。 | 回滚后旧版接口不再返回/消费新字段；已创建实例的 `isolationMode`/`resourceScopeId` 已按新解析结果落库（符合业务预期），不需回滚实例数据。 |
| 已部署 `agent-web` 新版本 | **先回滚 `agent-web` 到上一版本**，再视需要回滚 `agent-api`。若先回滚 `agent-api` 而后端 schema 消失，新前端查询 `preferredIsolationMode` 会 GraphQL 校验失败、发送新输入会被拒绝。 | 前端回滚后旧前端不查询/不发送新字段，服务端仍保持兼容；随后可安全回滚后端。 |
| 仅修改配置偏好后需回退业务行为 | 让用户在编辑弹窗/`updateConfiguredWorkflow` 将偏好改回 `SUB_WORKER_PREFERRED`/`SHARED` 即可；或直接对 `configuredworkflows` 定向更新（运维脚本需评审）；无需数据迁移。 | 偏好变更仅影响后续新建实例，既有实例按自身快照/冻结模式运行，不受追溯影响。 |
| 控制器能力上报异常/能力缺失 | 解析按 `supported !== true` 视为不支持，`SUB_WORKER_PREFERRED` 自动回落 `SHARED` 且不建域，不阻断实例化；无需回滚版本即可降级运行。 | 显式 `SUB_WORKER` 场景仍按既有运行期 `DEGRADED` 口径；恢复控制器上报后下一次实例化按最新能力解析。 |

### 7.3 监控告警

- **GraphQL 错误率**：监控 `configureWorkflow` / `configureRepoWorkflow` / `updateConfiguredWorkflow` / `instantiateWorkflow` 的错误率与错误码/文案分布；关注 `repo workflow controller cannot be changed`、`invalid workflow name`、图校验/Agent 能力错误与 `控制器「...」的 Agent 能力信息不可用（可能离线）` 是否异常升高。
- **实例化解析分布**：从结构化日志 `event: 'workflow.isolation_mode_resolved'` 聚合 `resolutionSource`（`EXPLICIT` / `CONFIGURED_PREFERENCE` / `CONFIGURED_CAPABILITY_FALLBACK` / `DEFAULT` / `SESSION` / `AUTOMATION`）与 `isolationMode`（`SUB_WORKER`/`SHARED`）；关注 `CONFIGURED_CAPABILITY_FALLBACK` 比例（能力不支持回退共享）与 `CONFIGURED_PREFERENCE` 成功创建 `SUB_WORKER` 比例；不记录敏感信息。
- **资源进程域指标**：观察 `resourcescopes` 创建量（`SUB_WORKER` 偏好成功时上升预期）、`DEGRADED` 比例（偏好不支持回落 `SHARED` 后不应因本功能产生新 `DEGRADED`；若 `DEGRADED` 异常上升排查是否误把偏好不支持场景建成 `SUB_WORKER`）、`scope:init` 失败率、实例化 P95 延迟（新增控制器能力读取为单次 DB 查询，不应显著升高）。
- **存量/兼容信号**：抽样检查 `configuredworkflows` 中缺失/`null` `preferredIsolationMode` 的存量行读取仍返回 `SUB_WORKER_PREFERRED`；监控 `updateConfiguredWorkflow` 对 REPO 来源的拒绝次数（异常升高可能是前端误传控制器或旧客户端）；监控读侧归一异常/GraphQL 字段校验错误（回滚或未升级前端时的兼容问题）。
- **前端错误**：监控前端全局错误/GraphQL 网络错误中 `preferredIsolationMode` 字段未知或 mutation 校验失败（常见于发布顺序错误/回滚顺序错误），以及用户可见离线能力提示。
- **既有流程回归**：自动化触发（`trigger_workflow`）/会话派生（MCP `instantiateWorkflowFrom*`）实例的 `isolationMode` 仍为 `SHARED`/继承父域，不因偏好偏移；`DEGRADED` 仅来自运行期初始化失败或显式选择。

### 7.4 环境变量清单

| 变量 | 必需性 | 变更 | 说明 |
|---|---|---|---|
| `MONGODB_URI` / `REDIS_URL` / `INTERNAL_API_TOKEN` / `JWT_SECRET` / `CREDENTIAL_ENCRYPTION_KEY` / `OTEL_*` 等既有变量 | 不变 | 无变更 | 复用现有配置；本次不新增任何环境变量/Secret。 |
| `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` 等既有功能开关 | 不变 | 无变更 | 与本功能无关，保持既有取值。 |
| `VITE_*` 前端构建变量 | 不变 | 无变更 | 无新增前端构建配置。 |

**无新增记录**：`contracts/observability.md` 字段字典/脱敏规则零改动；`aspire/AgentGear.AppHost` 与 `aspire/manifest` 零改动；无新增镜像/Data Volume/端口/频道/外部依赖。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `servers/agent-api/src/models/configured-workflow.ts` 已有 `sourceKind`（默认 PLATFORM）、`sourceRepoPath`、`sourceWorkingDirectoryId`、`sourceWorkspaceId`、`resourceWorkspaceId`，**尚未定义** `preferredIsolationMode`；现有索引仅 `{userId:1, controllerId:1}` 与 `resourceWorkspaceId` 索引。 | 按提案 §4.1 新增字段/枚举/默认值，无索引变更；`ConfiguredWorkflowService` 为唯一写方。 |
| F2 | `servers/agent-api/src/services/workflow/configured.ts`：`ConfigureWorkflowInput` 当前仅 `{name, controllerId, nodes}`，`ConfigureRepoWorkflowInput` 当前为 `{workingDirectoryId?, workspaceId?, fileName, name, nodes}`；`update()` 当前未限制 REPO 来源 `controllerId`，未调用 `normalizeWorkflowName`（直接 `workflow.name = input.name`，而 `configure()` 经 `copyFromTemplate`、`configureFromRepo()` 均会归一校验），直接赋值并保存；`configureFromRepo` 由工作目录推导 `controllerId` 并写入来源字段；更新前已调用 `assertWorkspaceWritable`。 | 按提案新增可选偏好字段与 REPO 控制器不可变守卫；守卫必须早于 `getAvailableServerTypes`/写库，错误文案逐字 `repo workflow controller cannot be changed`；`update()` 复用既有 `normalizeWorkflowName(input.name)`（trim 后 1~64，空白/超长抛 `invalid workflow name` 且零副作用）并落库归一名称，与 PRD「编辑校验规则与配置新建一致」及提案 §3.2/§5.1 一致；`sourceKind/sourceRepoPath/sourceWorkingDirectoryId/sourceWorkspaceId/resourceWorkspaceId` 不写入。 |
| F3 | `servers/agent-api/src/services/workflow/instance.ts`：`instantiate` 已有 `creationOrigin`（默认 `AUTOMATION`），resolver `instantiateWorkflow` 传 `creationOrigin:'USER'`；`resourceScopeService.resolveRootForCreation` 接收可选 `isolationMode`，当前在 `try` 内部、Worktree 创建之后才读取 `ConfiguredWorkflow`；`services/resource-scope/service.ts` 的 `ResolveRootInput.isolationMode` 已存在且对 `SHARED`/`SUB_WORKER`/`null` 各有既有分支。 | 解析逻辑放 `WorkflowInstanceService` + 纯函数 `isolation.ts`，把 `ConfiguredWorkflow` 读取提前并复用，按需查询控制器能力后传入既有 `resolveRootForCreation`；不修改 `ResourceScopeService` 签名与状态机（纠正提案「扩展输入契约」的表述：代码事实为已具备该入参）。 |
| F4 | `servers/agent-api/src/models/controller.ts` 已有 `resourceScopeCapabilities`（`supported: Boolean default false`，旧版/缺省 `null`）；`controller-api` 注册时已白名单归一写入；`getAvailableServerTypes` 已按 `actorFilter` 校验归属但只返回 Harness 列表，不返回能力。 | 能力读取使用 `Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).select('resourceScopeCapabilities')`（仅必要分支）；`supported === true` 单一判定口径；缺失/`null` 视为不支持；不新增缓存。 |
| F5 | `servers/agent-api/src/graphql/resolvers/workflow.ts` 的 `mapConfigured(doc)` 被 `configuredWorkflows`、`configuredWorkflow` 与 `resolvers/home.ts` 的 `homeOverview.configuredWorkflows` 共用；`homeOverview.controllers` 已选择 `resourceScopeCapabilities`；`ConfiguredWorkflow` 查询与 `home` 共用字段。 | 只需在 `mapConfigured` 增加读侧归一字段，所有读路径同时生效；resolver 保持薄，无新增 Query/Mutation。 |
| F6 | 前端类型手写维护：`apps/agent-web/src/graphql/workflow.ts` 定义 `ConfiguredWorkflowData`/输入类型/文档；`apps/agent-web/src/graphql/types.ts` 从 `./workflow` 导入 `ConfiguredWorkflowData` 并在 `HomeOverviewData` 复用；`graphql/home.ts` 的 `HOME_OVERVIEW` 选择配置字段；`codegen.ts` 从 `contracts/*.graphql` 生成 `generated/schema.ts` 与 `generated/operations.ts`。 | 同步修改手写类型与 GraphQL 文档选择，重新生成 generated 文件并通过 `graphql:check`/`build`；禁止手改 generated。 |
| F7 | `apps/agent-web/src/components/workflow/InstantiateWorkflowDialog.tsx` 当前提交始终带 `isolationMode`；`shouldShowResourceScopeDegradeHint(controller)` 当前仅看控制器是否不支持即展示降级提示（`CreateWorkgroupDialog` 也调用该函数）；`selectedController` 来自 `homeData.controllers`（含 `resourceScopeCapabilities`）；`configuredWorkflows` 来自 `homeOverview`。 | 按裁决 C1/C2：CONFIGURED 未手动切换时提交省略 `isolationMode`；降级提示仅在当前 `isolationMode === 'SUB_WORKER'` 且控制器不支持时显示；扩展函数增加默认参数保持 `CreateWorkgroupDialog` 既有行为；自动解析说明由 `lib/resource-scope.ts` 单一函数生成。 |
| F8 | `apps/agent-web/src/components/workflow/ConfigureWorkflowDialog.tsx` 当前尚未支持 `preferredIsolationMode`、无未保存离开确认、按平台来源设计（无 REPO 来源只读分支）；`ConfigureRepoWorkflowDialog.tsx` 仅用于创建项目来源配置，已有 `ConfirmDialog` 脏检查；`RepoWorkflowSection.tsx` 当前已配置条目仅有「删除」按钮；`settings/WorkflowSection.tsx` 已有通用编辑入口并传 `editing: workflow`。 | 复用 `ConfigureWorkflowDialog` 作为平台/项目统一编辑弹窗（REPO 只读来源/固定控制器/离线文案）；抽出 `IsolationPreferenceField` 复用；`ConfigureRepoWorkflowDialog` 仅补偏好字段与脏检查；`RepoWorkflowSection` 增加「编辑」入口与标签；不维护两套节点编辑器/校验逻辑（提案 §5.2.2）。 |
| F9 | `ConfigureWorkflowDialog` 当前在绑定控制器离线时阻断保存并提示「当前控制器已离线，请选择在线控制器」，使用 `GET_ACP_CAPABILITIES` 获取可用 Harness，控制器列表来自 `homeData.controllers`；`homeData.workingDirectories` 可用于匹配来源工作目录名称/路径；服务端能力错误文案为 `控制器「<name>」的 Agent 能力信息不可用（可能离线），请确认控制器在线后重试`。 | 编辑（尤其 REPO 固定控制器）离线时使用新文案：`控制器能力信息不可用（可能离线），请确认控制器在线后重试`；REPO 不提供控制器切换；来源工作目录在 home 找不到时展示「工作目录不可用或已删除」并保留来源路径/id，不阻断编辑保存（只要控制器在线）；如能力查询失败沿用服务端可读错误。 |
| F10 | 入口创建来源约定：`resolvers/workflow.ts` 的 `instantiateWorkflow` 传 `creationOrigin:'USER'`；`services/workflow/admin-tools.ts` 的 `instantiateWorkflowFromConfigured` 传 `creationOrigin:'SESSION'`；`services/control-plane-mcp/tools.ts` 的 `trigger_workflow` 传 `creationOrigin:'AUTOMATION'`；`issues-event-handler.ts` 自动化触发同为 `AUTOMATION`。 | 仅在 `WorkflowInstanceService.instantiate` 内按 `creationOrigin` 分支解析偏好，不改 MCP/控制面工具契约；`SESSION`/`AUTOMATION` 忽略偏好无需额外改动。 |
| F11 | `servers/agent-api/src/graphql/schemas/workflow.test.ts` 当前通过字符串计数断言会话行为四字段在契约与 schema 各出现 6 次；新增 `preferredIsolationMode` 字段不影响该计数（未含在四字段内）；`contracts/workflow.graphql` 同时被 `apps/agent-web/codegen.ts` 加载。 | 新增独立 schema 守卫断言；不要修改既有四字段计数断言；契约变更后必须同步跑前端 codegen。 |
| F12 | `ConfiguredWorkflow` 类型在 GraphQL 中新增非空字段 `preferredIsolationMode: WorkflowIsolationPreference!`；`mapConfigured` 对所有读取路径归一，避免旧记录返回 `null` 触发非空字段错误。 | 读侧归一必须在 `mapConfigured` 内完成；新增 `configured-workflow.test.ts` 与 resolver/API 测试覆盖缺失/`null` 存量记录。 |

### 8.2 计划期裁决（含上游审核 5 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **前端未手动切换执行模式时的 `isolationMode` 传参约定**（审核待确认 1） | `source === 'CONFIGURED'` 且用户本次未手动切换时，提交 `instantiateWorkflow` 的 input **省略 `isolationMode` 字段**（不传 key）；仅用户手动切换后显式传入。服务端将缺省与 `null` 均按「未显式传入」处理。`TEMPLATE` / `BLANK` 维持既有显式传值行为。 | 避免首页聚合缓存（15s 轮询）中的控制器能力滞后覆盖服务端实例化时实时能力判定；服务端为唯一权威解析点；与提案 §3.1.2 / 流程 B 一致。落点：`InstantiateWorkflowDialog.tsx`（§3.3.1）、API 用例 `API-WCIP8~13`。 |
| C2 | **实例化弹窗降级警告展示条件**（审核待确认 2） | 仅当当前实际选中模式 `isolationMode === 'SUB_WORKER'` 且目标控制器不支持/能力缺失时展示降级警告（`data-testid="instantiate-resource-scope-degrade-hint"`）；`SUB_WORKER_PREFERRED` 自动解析为 `SHARED` 或偏好为 `SHARED` 时仅展示普通自动解析说明，不展示降级警告。实现上扩展 `shouldShowResourceScopeDegradeHint(controller, isolationMode = 'SUB_WORKER')`，默认参数保持 `CreateWorkgroupDialog` 既有调用不变。 | 与 PRD「不展示误导性降级状态」一致，避免自动共享场景误报「仅回收平台侧资源」；同时不影响用户手动选 `SUB_WORKER` 的既有提示与 `DEGRADED` 运行期语义。落点：`lib/resource-scope.ts`、`InstantiateWorkflowDialog.tsx`、`InstantiateWorkflowDialog.test.tsx`。 |
| C3 | **复用编辑弹窗适配 REPO 的两处细节**（审核待确认 3） | ① 绑定控制器离线提示统一为 `控制器能力信息不可用（可能离线），请确认控制器在线后重试`（编辑弹窗；REPO 控制器固定展示不可切换，PLATFORM 允许改选在线控制器）；服务端仍以既有能力错误文案返回。② 在 `ConfigureWorkflowDialog` 补齐未保存离开确认（基线包含名称/控制器/优先模式/节点，`ConfirmDialog`），保存成功直接关闭不弹。 | 与 PRD §3.4/§3.5 一致；`ConfigureRepoWorkflowDialog` 已有脏检查可复用模式；避免 REPO 来源用户被提示「请选择在线控制器」却无法切换。落点：`ConfigureWorkflowDialog.tsx`、`ConfigureWorkflowDialog.test.tsx`。 |
| C4 | **已配置工作流列表卡片是否展示优先执行模式标识**（审核待确认 4） | 计划期默认：在设置中心 `WorkflowSection` 已配置卡片与控制器配置页 `RepoWorkflowSection` 已配置项目条目均展示紧凑标签（`workflowIsolationPreferenceLabel`：`子工作隔离模式优先` / `普通共享模式`，`text-xs` 语义徽标），两态均展示；具体视觉文案如人类最终确认要求仅展示单态，只需调整展示条件，不影响接口/数据模型/测试契约主体。 | 满足 PRD §3.2「列表读取到优先执行模式」的可感知性且便于配置维护；标签统一来自纯函数避免多处硬编码。落点：`lib/resource-scope.ts`、`RepoWorkflowSection.tsx`、`WorkflowSection.tsx` 及对应测试。 |
| C5 | **术语统一与存量兼容措辞**（审核待确认 5，可选修订） | 本计划及实现统一使用仓库现行术语「云容器」「工作目录」「运行目录」「子工作隔离模式优先 / 普通共享模式」；存量兼容口径以提案 §5.2.6 为准：在支持能力的控制器上与既有默认一致，在不支持能力的控制器上由原降级态改为直接普通共享模式。上游 PRD/提案文档本身不在本节点改写（如需措辞微调由人类最终确认后另行修订）；本实现计划以现行术语编写。 | 保持与 #482 术语收口一致，避免新增「云电脑」旧称；兼容表述以技术提案为准。落点：本计划与所有新增/修改代码、测试文案、API spec。 |
| C6 | **是否需要数据迁移/回填** | **不新增迁移**：`preferredIsolationMode` 依赖 Mongoose 默认值与读侧归一（存量缺失/`null` 视为 `SUB_WORKER_PREFERRED`）；不新增索引；不注册启动迁移。 | 提案 §4.1/§5.2.1 明确「无需数据迁移」；减少发布风险与滚动期复杂度。落点：§3.4、§6、API 用例 `API-WCIP2/18/21`。 |
| C7 | **`ResourceScopeService` 是否需扩展入参** | **不修改** `services/resource-scope/service.ts`：`ResolveRootInput.isolationMode` 已存在，已支持 `SHARED`（不建域）、`SUB_WORKER`（建 `NONE`）、`null`（按控制器类型默认）；解析逻辑上移由 `WorkflowInstanceService` + `isolation.ts` 处理，仅向 `resolveRootForCreation` 传入解析后的模式或 `null`。 | 代码事实 F3；保持资源进程域服务职责聚焦「创建/继承/状态机」，避免把已配置工作流偏好与控制器能力查询耦合进 `ResourceScopeService`。 |
| C8 | **MCP / 自动化 / 会话派生是否变更** | **零变更**：`AUTOMATION`（Issue 触发、控制面 `trigger_workflow`）继续 `SHARED` 不建域；`SESSION`（工作流管理 MCP `instantiateWorkflowFromConfigured` 等）继续继承父作用域/无父域 `SHARED`，均忽略 `preferredIsolationMode`；不新增 MCP 工具/参数/错误码。 | 遵守 Issue #829 根所有者与递归继承不变量，避免派生流程越权新建进程域；提案 §1.3/§3.1.2/§6.1 与领域模型一致。 |
| C9 | **REPO 编辑的控制器不可变校验顺序与回滚边界** | `update()` 在 `assertWorkspaceWritable` 与存在性查询之后、`getAvailableServerTypes`（能力探测/Redis/命令）与图校验/保存之前执行 REPO 控制器不可变校验；不同控制器直接抛 `repo workflow controller cannot be changed`，零副作用（不触发能力查询、不写库、不扫描仓库）。REPO 编辑不读取 `sourceKind` 以外的来源字段且不修改它们。 | 满足 PRD「即使通过异常请求提交不同控制器也拒绝并提示配置未修改」与提案 §3.1.1/§3.2；避免能力探测或写副作用后才发现非法；API 用例 `API-WCIP5/6` 覆盖。 |
| C10 | **前端 REPO 来源工作目录展示数据来源** | 编辑弹窗来源工作目录展示优先从 `useHomeOverview().homeData.workingDirectories` 按 `sourceWorkingDirectoryId` 匹配名称/路径（已存在于首页聚合，无需新增查询）；若工作目录已删除/不可见则展示「工作目录不可用或已删除」与只读 id/来源路径，不阻断编辑保存（控制器在线为前提）。 | 不增加新 GraphQL 查询/轮询，遵守首页聚合复用约束（`apps/agent-web/AGENTS.md`）；来源路径 `sourceRepoPath` 与 id 始终可追溯。 |

## 9. 验收 checklist

- [ ] **契约**：`contracts/workflow.graphql` 新增 `WorkflowIsolationPreference`、`ConfiguredWorkflow.preferredIsolationMode`、`ConfigureWorkflowInput.preferredIsolationMode`、`ConfigureRepoWorkflowInput.preferredIsolationMode` 与注释；手写 `servers/agent-api/src/graphql/schemas/workflow.ts` 逐字段同步；`schemas/workflow.test.ts` 双写守卫通过；`graphql:codegen` 后 `graphql:check` + `build` 通过；无 Breaking Change。
- [ ] **后端模型与归一**：`configuredworkflows.preferredIsolationMode` 默认 `SUB_WORKER_PREFERRED`、枚举合法；存量缺失/`null` 读取归一 `SUB_WORKER_PREFERRED`；创建缺省/显式、更新缺省/`null` 保持/显式切换语义正确；`configuredWorkflows` / `configuredWorkflow` / `homeOverview.configuredWorkflows` 返回非空字段。
- [ ] **后端 REPO 编辑**：`updateConfiguredWorkflow` 对 REPO 同控制器更新成功且 `sourceKind/sourceRepoPath/sourceWorkingDirectoryId/sourceWorkspaceId`/`resourceWorkspaceId`/`controllerId` 不变；不同控制器抛 `repo workflow controller cannot be changed` 且零副作用（无能力探测/无写入/无扫描）；不重读仓库模板；`update()` 名称归一复用 `normalizeWorkflowName`（空白/超长抛 `invalid workflow name` 且零副作用；trim 后 1~64 落库）；完整图校验/Agent 配置校验/只读工作区/归属校验保持；既有实例快照/状态不受影响。
- [ ] **后端实例化解析**：`USER + CONFIGURED` 未显式 `isolationMode` 时按偏好与目标控制器 `resourceScopeCapabilities.supported === true` 解析：`SUB_WORKER_PREFERRED` + 支持 → `SUB_WORKER` + 创建 `ResourceScope(status=NONE)`（OWNED）；`SUB_WORKER_PREFERRED` + 不支持/缺失/`null` → `SHARED` 无 `ResourceScope`、非 `DEGRADED`；`SHARED` → 恒 `SHARED`；显式 `isolationMode` 优先；`TEMPLATE`/`BLANK`、`SESSION`、`AUTOMATION` 口径零变化；能力查询按 `actorFilter` 不跨租户；解析日志结构化且无敏感字段。
- [ ] **前端**：`RepoWorkflowSection` 已配置项目条目提供「编辑」「删除」并在云容器/本地控制器一致；设置中心已配置卡片支持编辑与偏好标签；`ConfigureWorkflowDialog` 预填快照、REPO 来源只读/控制器固定、优先模式选择、离线能力文案、未保存离开确认；`ConfigureRepoWorkflowDialog`/`ConfigureWorkflowDialog` 提交含偏好；`InstantiateWorkflowDialog` 自动预选与说明、CONFIGURED 未手动切换提交省略 `isolationMode`、手动切换仅本次生效且不改配置、降级警告仅在当前 `SUB_WORKER` 且控制器不支持时显示；L1/L2 unit/browser 全绿。
- [ ] **测试**：后端单测、前端 L1/L2、独立 API spec `docs/engineering/plan/20261219-feat-workflow-config-edit-and-isolation-preference-api-spec.md` 落地为 `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts` + support，`API-WCIP1~21` 全通过；既有 `repo-workflow.test.ts`、`workflow.test.ts`、`workflow-resource-scope.test.ts` 等 API 回归通过；`tests/e2e` 相关黄金路径与 `@smoke` 串行回归通过（不与 API 并行）。
- [ ] **领域模型与文档**：6 篇领域模型文件与实现代码事实一致（如有偏差已回写并随 PR 提交）；本实现计划与独立 API spec 已提交 `feature/20261219-workflow-config-edit-and-isolation-preference` 分支；无手工历史文档清单更新。
- [ ] **上线单**：发布步骤（agent-api 先于 agent-web）、回滚方案（先回滚前端再回滚后端；偏好可改回）、监控告警（解析来源分布/`DEGRADED`/错误率/前端字段错误）、环境变量清单（无新增）评审确认；无迁移/无新 env/无新依赖。
- [ ] **PR 联动**：本节点产物提交后使用 `linkPullRequest` 关联主 PR [#855](https://github.com/Deliay/z-agent-gear/pull/855) 到当前工作流节点；如收到评审意见逐条处理并回复。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261219-workflow-config-edit-and-isolation-preference.md]]
- 关联技术提案：[[../proposals/20261219-feat-workflow-config-edit-and-isolation-preference.md]]
- 独立 API 集成测试 spec：[[20261219-feat-workflow-config-edit-and-isolation-preference-api-spec.md]]
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/E0-资源进程域/00-上下文概览.md]]、[[../../knowledges/domain/E0-资源进程域/01-聚合与实体.md]]、[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/02-上下文地图.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 代码/契约入口：`contracts/workflow.graphql`、`servers/agent-api/src/models/configured-workflow.ts`、`servers/agent-api/src/services/workflow/configured.ts`、`servers/agent-api/src/services/workflow/isolation.ts`、`servers/agent-api/src/services/workflow/instance.ts`、`servers/agent-api/src/graphql/resolvers/workflow.ts`、`apps/agent-web/src/lib/resource-scope.ts`、`apps/agent-web/src/components/workflow/ConfigureWorkflowDialog.tsx`、`ConfigureRepoWorkflowDialog.tsx`、`InstantiateWorkflowDialog.tsx`、`apps/agent-web/src/components/cloud-host/RepoWorkflowSection.tsx`、`apps/agent-web/src/components/settings/WorkflowSection.tsx`。

```bash
# 后端
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
# 前端 L1/L2
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser
# API（先 aspire start / aspire wait agent-api controller-api，见 tests/api/AGENTS.md；串行）
pnpm --dir tests/api test -- run src/agent-api/workflow-config-edit-isolation-preference.test.ts
pnpm --dir tests/api test
# E2E（串行，禁止与 tests/api 并行；见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:smoke
```
