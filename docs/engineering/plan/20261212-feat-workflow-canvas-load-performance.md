---
description: 工作流画布加载性能与实例列表查询优化实现方案（从提案拆解到可执行任务）——contracts/workflow.graphql 新增 WorkflowNode.tokenUsage 与 WorkflowInstanceConnection 游标分页，agent-api 列表分页/重型字段排除投影/请求级 DataLoader/Token 用量单次聚合、workflowinstances (createdAt,_id) 分页索引（迁移 041）与 AcpMessage 用量部分索引（迁移 040），agent-web 已完成节点零连接 + 实例列表加载更多 + 已归档分组分页，含实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、F1~F23 代码事实核对、D1~D14 计划期裁决与验收 checklist
type: Permanent
---

# 工作流画布加载性能与实例列表查询优化 - 实现方案

**功能名称**: 工作流画布加载性能与实例列表查询优化
**关联提案**: [[../proposals/20261212-feat-workflow-canvas-load-performance.md]]
**关联 PRD**: [[../../product/draft/20261212-workflow-canvas-load-performance.md]]
**关联 Issue**: Deliay/z-agent-gear#774
**计划版本**: v1.0
**创建日期**: 2026-12-12
**feat-branch**: `feature/20261212-workflow-canvas-load-performance`
**主 PR**: [Deliay/z-agent-gear#785](https://github.com/Deliay/z-agent-gear/pull/785)（PRD + 技术方案已 Approve；本计划与 API 集成测试 spec 同 PR 追加提交）
**领域模型影响**: 提案已同步 `docs/knowledges/domain/60-工作流/{00-上下文概览,01-聚合与实体}.md`、`docs/knowledges/domain/50-会话与交互/{00-上下文概览,01-聚合与实体}.md` 与 `docs/knowledges/domain/02-上下文地图.md`；本计划不新增领域概念，只补充「首页聚合 `homeOverview.workflowInstances` 与分页列表口径不同」的边界说明（见 §4.2），不新增/修改集合、字段、状态机与权限口径。

> 本计划是 [[../proposals/20261212-feat-workflow-canvas-load-performance.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD / DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **评审状态**：PR #785 审查结论 **Approve**（2026-12-12，Deliay）。上一轮 3 条意见（用量索引键序、列表投影改为重型字段排除、`tests/api` 破坏性变更影响面）已在提案修订提交 `29669638` 落实；本计划按该口径拆解，无新增阻塞。
>
> **可独立执行的 API 集成测试 spec**：[[20261212-feat-workflow-canvas-load-performance-api-spec.md]]。

## 1. 目标与范围

### 1.1 目标

按提案 §5 的技术设计拆解为可执行任务，落地「已完成节点安静、列表按页按需取数」两组能力：

1. **契约先行**：`contracts/workflow.graphql` 与 agent-api 手写 schema 同步新增 `WorkflowNode.tokenUsage: Int`、`WorkflowInstanceConnection`，并把 `workflowInstances` 改为连接对象（`first` / `after`）。
2. **后端（agent-api）**：
   - `(createdAt,_id)` 稳定游标分页，`first` 缺省 20、允许 1~100，非法参数返回 `BAD_USER_INPUT`；排序必须由包含 `_id: -1` 尾部键的索引覆盖，禁止全量扫描 + 内存 SORT；
   - 列表**重型字段排除投影**（默认排除黑板、黑板垃圾桶、追加提示词、`nodes.prompts`，`nodes` 其余字段保留）；
   - 请求级 DataLoader 批量解析 `workspace` / `controller` / `pullRequestLinks` / `pendingInteractionSessionIds` / `tokenUsage` / 控制器状态，列表查询数与页大小无关；
   - `WorkflowNode.tokenUsage` 单次聚合读取主会话最新 `usage_update.used`，仅 `AI + DONE + sessionId` 解析；
   - `workflowinstances` 新增 `(createdAt DESC, _id DESC)` 分页索引（迁移 041，覆盖 `tenantId+userId` 与 `resourceWorkspaceId` 两种归属口径；归档 true 使用 `archivedAt:$type=date` partial 索引）；
   - `AcpMessage` 新增 `{sessionId:1,_id:-1}` 部分索引（`content.sessionUpdate='usage_update'`），生产由迁移 040 创建；agent-api 与 controller-api 模型同构声明且固定索引名一致。
3. **前端（agent-web）**：
   - 节点活动 Hook 删除「已完成节点短连拉 history」快照模式；卡片 Token 改为「详情摘要优先、已捕获值兜底」；
   - 工作流实例索引页改为分页查询 + 加载更多，列表失败保留已加载内容；
   - 侧边栏已归档分组按页加载、收起再展开不重复堆叠；
   - `GET_WORKFLOW_INSTANCE` 选择 `tokenUsage`，`WorkflowNodeData` / 图节点视图模型补齐字段。
4. **收口**：TDD 全链路覆盖、独立 API 集成测试 spec、索引迁移、上线单与验收 checklist。

### 1.2 在范围

- `contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts` 的节点 Token 字段、列表连接类型与分页参数；对应 schema 双写守卫。
- `servers/agent-api` 的列表分页 / 投影 / 请求级 Loader / Token 聚合 / `AcpMessage` 索引与迁移。
- `servers/controller-api` 的 `AcpMessage` 模型索引同构声明（无迁移框架，生产索引由 agent-api 迁移统一创建）。
- `apps/agent-web` 的画布节点卡片、节点活动 Hook、工作流实例索引页、侧边栏已归档分组、GraphQL 查询与生成类型。
- `tests/api` 中直接消费 `workflowInstances` 数组的既有断言同步，以及新增分页 / 投影 / Token 集成用例。
- `docs/knowledges/domain` 的边界补充（首页聚合列表不分页）与本计划、API spec。

### 1.3 不在范围

（承接提案 §1.3，本计划不拆解）

- 工作流状态机、节点推进、中断重试、审批 / 打回 / 接续 / 归档 / 删除业务规则。
- 工作流模板、已配置工作流、仓库模板文件格式与实例化流程。
- 黑板内容模型、产物生成、PR check-run 同步与 Issue 联动逻辑。
- 运行中节点的单连接多路复用（仍为每节点一条 SSE）。
- `homeOverview` 聚合查询的分页重构与首页信息架构调整；仅让其关联字段复用本计划的请求级 Loader。
- `admin-api`、`admin-web`、`cloud-controller`、`agent-controller` 改动（理由见 §3.3）。
- 新增跨服务领域事件、Redis 通道、GraphQL 订阅或 SSE 协议变更。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约先行<br/>workflow.graphql + agent-api schema 镜像<br/>T-WCLP-SCHEMA1 先红"]
    P1["Phase 1 agent-api 列表分页与投影<br/>游标编解码 + 重型字段排除投影<br/>T-WCLP-CUR* / T-WCLP-PROJ* 先红"]
    P2["Phase 2 agent-api 请求级 Loader 与 Token 聚合<br/>workspace/controller/PR/interaction/token/status<br/>T-WCLP-LOAD* / T-WCLP-TOKEN* 先红"]
    P3["Phase 3 agent-api 索引迁移 040/041<br/>AcpMessage 部分索引 + workflowinstances 分页索引<br/>T-WCLP-IDX1 / PAGEIDX1~2 先红"]
    P4["Phase 4 agent-web 连接策略与卡片<br/>Hook 去快照 + tokenUsage 字段/展示<br/>T-WCLP-CARD* / T-WCLP-HOOK* 先红"]
    P5["Phase 5 agent-web 列表分页<br/>索引页加载更多 + 已归档分组分页<br/>T-WCLP-LIST* / T-WCLP-ARCH* 先红"]
    P6["Phase 6 codegen + L2 browser + API 集成<br/>graphql:codegen + 窄视口 + API-WCLP1~13<br/>回归既有套件"]

    P0 --> P1
    P0 --> P4
    P1 --> P2
    P1 --> P6
    P2 --> P6
    P3 --> P2
    P4 --> P5
    P5 --> P6
```

- **契约先行（Phase 0）**：契约是 agent-api 手写 schema、双写守卫与前端 codegen 的唯一输入。先落契约与镜像，`T-WCLP-SCHEMA1` 先红后绿。
- **Phase 1 与 Phase 4 可并行**：后端分页/投影只依赖契约与既有模型；前端连接策略与卡片可先按契约 fixture 单测（字段 `tokenUsage` 可先用手写类型）。
- **Phase 2 依赖 Phase 1**：列表解析器需要投影后的文档与分页结果；Loader 字段 resolver 依赖列表/详情两条路径就绪。
- **Phase 3 依赖 Phase 2**：Token 聚合的索引口径与查询 `$match` 必须一起评审；迁移只能在聚合测试通过后登记。
- **Phase 5 依赖 Phase 4**：列表页与已归档分组使用新查询形态，依赖 `graphql:codegen` 生成的 `GetWorkflowInstancesQuery`。
- **Phase 6 依赖 Phase 1 / Phase 2 / Phase 5**：API 集成测试需要后端就绪，L2 浏览器与 codegen 需要前端就绪。
- **发布顺序**（详见 §7.1）：`workflowInstances` 由数组变为连接对象是**破坏性契约变更**，agent-api 与 agent-web 必须在同一发布窗口内成对上线；无外部公开客户端。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`生成物` = 由 codegen 生成、禁止手改。无改动的子项目显式标注「零改动」并给理由。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 修改 | ① `WorkflowNode`（:227-277）在 `failInfo` 前增加 `tokenUsage: Int`，注释写入：节点主会话（`subagentId=null`）最近一次 `usage_update.used`；仅 AI、`DONE` 且有 `sessionId` 时有值；只读派生、不落库、不参与状态机、不可写入；② 新增 `type WorkflowInstanceConnection { items: [WorkflowInstance!]! nextCursor: String hasNextPage: Boolean! }`；③ `Query.workflowInstances`（:496）改为 `(workspaceId: ID, controllerId: ID, archived: Boolean, first: Int = 20, after: String): WorkflowInstanceConnection!`，注释补齐页大小 1~100、非法游标 `BAD_USER_INPUT`、排序 `createdAt DESC, _id DESC`、游标不透明且不携带身份。 | 提案 §3.1.1/§3.1.2 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 修改 | 同构镜像上述三处：`WorkflowNode.tokenUsage`、`WorkflowInstanceConnection`、`Query.workflowInstances` 新签名；服务端运行时不加载 `contracts/`，此文件是实际 schema。 | 提案 §3.1；common-rules「契约先行」 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | 新增 `describe('WorkflowNode.tokenUsage 与 workflowInstances 连接双写守卫')`（T-WCLP-SCHEMA1，先红）：解析两份 SDL；断言 `WorkflowNode.tokenUsage` 在两份 schema 均为 `Int` 且非必填；断言 `WorkflowInstanceConnection` 三字段双写一致；断言 `workflowInstances` 参数含 `first: Int = 20` / `after: String`、返回 `WorkflowInstanceConnection!`；断言不存在 `first: Int!` 或数组返回残留。 | 提案 §3.1；既有 `workflow.test.ts` 双写范式 |
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | ① `WorkflowNodeData`（:132）增加 `tokenUsage: number \| null`；② `GET_WORKFLOW_INSTANCES`（:458）变量增加 `$first: Int` / `$after: String`，查询体改为 `workflowInstances(...) { items { ... } nextCursor hasNextPage }`；③ `GET_WORKFLOW_INSTANCE`（:480）的 `nodes` 选择集增加 `tokenUsage`；④ 如列表需要复用既有字段集合，抽 `WORKFLOW_INSTANCE_LIST_FIELDS` fragment，避免两处字段漂移。 | frontend-rules L1；提案 §3.1 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | Phase 0 后执行 `pnpm --dir apps/agent-web run graphql:codegen`；禁止手改；`graphql:check` + `tsc -b` 门禁。 | frontend-testing-architecture §3 |

### 3.2 backend（agent-api）

#### 3.2.1 列表分页与投影（Phase 1）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/instance-page.ts` | 新增 | 单源实现游标分页：① `encodeInstanceCursor({createdAt,_id})` → Base64URL(JSON `{c:ISO,i:id}`)；② `decodeInstanceCursor(raw)` 校验 Base64URL / JSON / 日期 / ObjectId，非法抛 `invalid cursor`；③ `normalizePageSize(first)`：缺省 20，非整数或 `<1` / `>100` 抛 `first must be between 1 and 100`；④ `listWorkflowInstancePage(userId, {workspaceId,controllerId,archived,first,after}, projection)`：复用 `actorFilter(userId)` + `deletedAt:null` + `archivedAt` 口径，排序 `{createdAt:-1,_id:-1}`，游标条件 `$or:[{createdAt:{$lt:at}},{createdAt:at,_id:{$lt:id}}]`，`limit(first+1)`，返回 `{ docs: 前 first 条, hasNextPage, nextCursor(最后一条或 null) }`；④ 不改变 `list()` 既有语义（homeOverview 继续使用）。 | 提案 §5.2.3；F4 |
| `servers/agent-api/src/graphql/workflow-instance-projection.ts` | 新增 | `buildWorkflowInstanceListProjection(info: GraphQLResolveInfo)`：递归收集选择集（含 inline fragment 与命名 fragment）；**默认排除投影** `{ blackboard:0, blackboardTrash:0, blackboardUpdatedAt:0, additionalPrompts:0, 'nodes.prompts':0 }`；仅当客户端显式选择对应字段时删除对应排除项；`nodes` 永不被整体排除；不接受客户端传入字段清单。 | 提案 §3.1.3/§5.2.4；PR #785 评审项 2 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | `workflowInstances`（:253-268）签名增加 `info: GraphQLResolveInfo` 与 `first` / `after`；调用 `listWorkflowInstancePage`；返回 `{ items: docs.map(mapInstance), nextCursor, hasNextPage }`；`mapInstance`（:169）保持不变（投影缺失的重型字段自然映射为空数组/空对象）。 | 提案 §5.2.3/§5.2.4；F3 |
| `servers/agent-api/src/services/workflow/instance-page.test.ts` | 新增 | T-WCLP-CUR1~6：编解码往返；非法游标；页大小边界；`createdAt` 相同按 `_id` 稳定；`first+1` 判定 `hasNextPage`；`nextCursor` 取最后一条且末页为 null。 | TDD；提案 §5.2.3 |
| `servers/agent-api/src/graphql/workflow-instance-projection.test.ts` | 新增 | T-WCLP-PROJ1~5：默认排除五项；选择 `blackboard` / `additionalPrompts` / `nodes.prompts` 时取消对应排除；`nodes` 永不整体排除；inline / named fragment 均能收集；`pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason` 依赖 `nodes.id/name/sessionId` 与 `controllerId` 保留。 | PR #785 评审项 2；提案 §3.1.3 |

#### 3.2.2 请求级 Loader 与 Token 聚合（Phase 2）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/loaders/workflow-instance-loaders.ts` | 新增 | `createWorkflowInstanceLoaders({ userId })` 返回 `{ workspace, controller, pullRequestLinks, pendingInteractionSessions, tokenUsage }`，全部 `new DataLoader`（`dataloader`），**每请求新建**：① workspace：按键去重后调用 `controllerWorkspaceService.findByIdsVisible(ids,userId)`；② controller：调用 `controllerService.findByIds(ids,userId)`（同一结果同时供 `controller` 与 `unavailableReason`）；③ PR：`prHandlerRegistry.listByInstances(ids)` 按 `workflowInstanceId` 分组；④ interaction：`sessionInteractionService.findPendingBySessionIds(ids)` 返回 pending 集合；⑤ token：`tokenUsageService.latestUsageBySessionIds(ids)`。批处理失败按提案 §5.2.5 降级为 null / 空并记 `warn`（`logger.warn({err, loader, batchSize}, 'workflow instance loader degraded')`），不阻断列表主体。 | 提案 §5.2.5；F5/F13 |
| `servers/agent-api/src/services/workflow/token-usage.ts` | 新增 | `latestUsageBySessionIds(sessionIds: string[]): Promise<Map<string, number>>`：空集合短路；仅保留合法 ObjectId；`AcpMessage.aggregate` 单次 `$match {sessionId:{$in:ids},'content.sessionUpdate':'usage_update',subagentId:null}` → `$sort {sessionId:1,_id:-1}` → `$group {_id:'$sessionId', used:{$first:'$content.used'}}`；只返回有限数值；失败抛给 Loader 降级。 | 提案 §4.2/§5.2.1；PR #785 评审项 1 |
| `servers/agent-api/src/services/controller.ts` | 修改 | 新增 `findByIds(ids: string[], userId: string)`：单次 `find({_id:{$in:ids},...actorFilter(userId)}).lean()`，按 `mapController` 映射并以 id 建 Map；`findById` 保持不变。 | 提案 §5.2.5；F19 |
| `servers/agent-api/src/services/controller-workspace.ts` | 修改 | 新增 `findByIdsVisible(ids: string[], userId: string)`：复用 `findVisibleWorkspace` 的可见性口径做单次 `$in` 查询，按 `mapWorkspace` 映射并以 id 建 Map；`findById` 保持不变。 | 提案 §5.2.5；F19 |
| `servers/agent-api/src/services/workflow/pr-handler-registry.ts` | 修改 | 新增 `listByInstances(instanceIds: string[])`：单次 `find({workflowInstanceId:{$in:instanceIds}}).sort({nodeId:1,createdAt:1}).lean()`，按实例 id 分组；既有 `listByInstance` 保留（单实例调用方零回归）。 | 提案 §5.2.5；F18 |
| `servers/agent-api/src/graphql/resolvers/auth.ts` | 修改 | `AuthContext` 增加 `loaders?: WorkflowInstanceLoaders`；删除已无引用的 `controllerStatusPromiseMap`。 | 提案 §5.2.5；F5 |
| `servers/agent-api/src/index.ts` | 修改 | Yoga `context` 工厂三个返回分支（已认证 / 未认证兜底 / 无 store 兜底）统一附加 `loaders: createWorkflowInstanceLoaders({ userId: currentUser?.id ?? '' })`；仅登录用户创建，未登录为空加载器或 `null`。禁止模块级单例。 | 提案 §5.2.5；F21 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | ① `WorkflowInstance` 字段 resolver（:471-526）改为走 `context.loaders`：`workspace` / `controller` 取 loader 结果；`pullRequestLinks` 合并节点名；`pendingInteractionSessionIds` 用节点 sessionId 经 loader 过滤；`unavailableReason` 复用 controller loader 并调用 `resolveInstanceUnavailableReason`；② 新增 `WorkflowNode.tokenUsage` resolver：父对象 `type==='AI' && status==='DONE' && sessionId` 时 `context.loaders.tokenUsage.load(sessionId)`，否则 null；③ 保留 `pullRequestLinks` 中节点名映射逻辑（依赖 `parent.nodes[].id/name`）。 | 提案 §5.2.1/§5.2.5；F5 |
| `servers/agent-api/src/graphql/resolvers/index.ts` | 修改 | 合并 `WorkflowNode: { ...workflowResolvers.WorkflowNode }`（resolver 合并清单是隐性陷阱，见 backend-rules）。 | backend-rules |
| `servers/agent-api/src/graphql/loaders/workflow-instance-loaders.test.ts` | 新增 | T-WCLP-LOAD1~7：同类 id 单批一次调用；重复 id 去重；两个 Loader 实例互不共享缓存；单类失败降级不拖垮其他类；空集合短路；controller 结果同时供 unavailableReason；请求结束后不残留。 | 提案 §5.2.5 |
| `servers/agent-api/src/services/workflow/token-usage.test.ts` | 新增 | T-WCLP-TOKEN1~5（mongodb-memory-server）：同会话多条用量取 `_id` 最大；`subagentId=null` 与字段缺失均命中；子会话用量忽略；无用量返回缺省；非法 sessionId 忽略不报错。 | 提案 §4.2；PR #785 评审项 1 |
| `servers/agent-api/src/graphql/resolvers/workflow.test.ts` | 修改 | ① 列表用例改为断言 `listWorkflowInstancePage` 被调用、返回 `{items,nextCursor,hasNextPage}`；② `WorkflowInstance.workspace/controller/pullRequestLinks/pendingInteractionSessionIds/unavailableReason` 用例注入 loader stub；③ 新增 `WorkflowNode.tokenUsage` 用例（AI+DONE 取值 / 非 DONE null / 非 AI null / 聚合失败 null）。 | TDD；F5 |

#### 3.2.3 索引与迁移（Phase 3）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/acp-message.ts` | 修改 | 新增 `acpMessageSchema.index({ sessionId: 1, _id: -1 }, { name: 'acp_usage_session_id_desc', partialFilterExpression: { 'content.sessionUpdate': 'usage_update' } })`；固定名与迁移一致，避免 autoIndex 重启 IndexOptionsConflict；保留既有三个索引。 | 提案 §4.2；PR #785 评审项 1；返工 Review 项 2 |
| `servers/controller-api/src/models/acp-message.ts` | 修改 | 同构声明同一部分索引并显式固定 `name: 'acp_usage_session_id_desc'`；controller-api 无迁移框架，生产索引由 agent-api 迁移统一创建（同一 `acpmessages` 集合）。 | 提案 §4.2；F12；返工 Review 项 2 |
| `servers/agent-api/src/migrations/040-acp-message-usage-index.ts` | 新增 | 迁移名 `040-acp-message-usage-index`；`logger.child({ component:'migration/040-acp-message-usage-index' })`；`ensureIndex(mongoose.connection.collection('acpmessages'), {sessionId:1,_id:-1}, {name:'acp_usage_session_id_desc', partialFilterExpression:{'content.sessionUpdate':'usage_update'}})`；幂等，兼容 Mongoose 默认名索引；无回填。 | backend-rules「migrations 结构化口径」；提案 §4.2 |
| `servers/agent-api/src/migrations/040-acp-message-usage-index.test.ts` | 新增 | T-WCLP-IDX1（mongodb-memory-server）：建索引后 `listIndexes` 含 `acp_usage_session_id_desc` 且键序 `{sessionId:1,_id:-1}`、部分过滤表达式正确；重复执行幂等；已有默认名同键索引时替换不冲突；模型声明固定名且迁移后 autoIndex 重启幂等。 | 既有迁移测试范式；返工 Review 项 2 |
| `servers/agent-api/src/models/workflow-instance.ts` | 修改 | 列表索引增加 `_id: -1` 尾部键并固定名：`{tenantId,userId,archivedAt,createdAt,_id}`、`{tenantId,userId,workspaceId,createdAt,_id}`、`{tenantId,userId,controllerId,archivedAt,createdAt,_id}`、`{tenantId,userId,createdAt,_id}`（partial `archivedAt:$type=date`），以及 `resourceWorkspaceId` 前缀同构四条（真实用户请求经 workspace-scope 注入）。 | 提案 §4.1/§5.2.3；返工 Review 项 1 |
| `servers/agent-api/src/migrations/041-workflow-instance-page-indexes.ts` | 新增 | 迁移名 `041-workflow-instance-page-indexes`；`ensureIndex` 幂等创建上述 8 个分页索引（归档 true 两条为 partial）；无回填。 | 返工 Review 项 1；backend-rules migrations 口径 |
| `servers/agent-api/src/migrations/041-workflow-instance-page-indexes.test.ts` | 新增 | T-WCLP-PAGEIDX1：固定名/键序/partial/幂等/默认名替换。 | 返工 Review 项 1 |
| `servers/agent-api/src/services/workflow/instance-page-index.test.ts` | 新增 | T-WCLP-PAGEIDX2：5000 条实例下首页、第 N 页（$or 游标）、workspaceId、controllerId、archived=true 与 resourceWorkspaceId 上下文 explain；断言 winningPlan 无 SORT 且 totalDocsExamined/totalKeysExamined 与 first 同阶。 | 返工 Review 项 1 |
| `servers/agent-api/src/index.ts` | 修改 | 增加 `import * as migration040...` / `migration041...` 并追加到 `runMigrations([...])` 列表末尾，保持既有顺序。 | F11/F12 |

### 3.3 其他运行时子项目（零改动 / 仅索引镜像）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/controller-api` | 仅 `models/acp-message.ts` | 仅同步 `AcpMessage` 索引声明；无 GraphQL/列表/Token 读取面，无迁移框架（生产索引由 agent-api 迁移统一创建）。 |
| `servers/admin-api` | 零改动 | 管理后台无工作流实例用户面，不消费 `workflowInstances` / `tokenUsage`。 |
| `servers/cloud-controller` | 零改动 | 云电脑生命周期与工作流列表/节点 Token 无交集。 |
| `packages/agent-controller` | 零改动 | 本地 CLI 不消费工作流实例列表与 Token 摘要；`AcpMessage` 由服务端写入。 |
| `apps/admin-web` | 零改动 | 管理后台无工作流画布与实例列表。 |

### 3.4 frontend（agent-web）

#### 3.4.1 节点连接策略与 Token（Phase 4）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/hooks/useNodeSessionActivity.ts` | 修改 | 删除 `snapshot` 选项、`snapshotRef`、`onHistory` / `onError` 的快照断连分支；建连条件收敛为 `active && sessionId`；`onHistory` 只回填活动与用量；`active=false` 时保留已捕获值与活动（不新建连接）。 | 提案 §5.2.2；F9 |
| `apps/agent-web/src/components/workflow/graph/graph-layout.ts` | 修改 | `NodeCardViewModel`（:44）增加 `tokenUsage: number \| null`；`toNodeCardViewModel`（:178）透传 `node.tokenUsage ?? null`；`SCALAR_DATA_KEYS`（:397）加入 `tokenUsage`，保证轮询时摘要变化能触发卡片更新；高度估算不变（AI 节点元信息行已存在）。 | 提案 §3.1.1/§5.2.2；F8 |
| `apps/agent-web/src/components/workflow/graph/WorkflowNodeCard.tsx` | 修改 | 删除 `useState` 的 `doneOnMount` 与 `snapshot` 传参；`useNodeSessionActivity({sessionId, active: isAiRunning})`；Token 展示口径改为 `data.type==='AI' && data.status==='DONE' ? (data.tokenUsage ?? liveTokenUsage) : liveTokenUsage`，即「详情摘要优先、已捕获值兜底」；无值时仍回退耗时/开始时间，不显示 0。 | PRD 功能点 1/2；提案 §5.2.2 |
| `apps/agent-web/src/hooks/useNodeSessionActivity.test.tsx` | 修改 | 删除 T-UI4-NA8 快照用例；新增/改写：DONE 且 `active=false` 不建连；运行结束 `active` 变 false 时连接释放且保留已捕获值；`onHistory` 不再主动断开。 | TDD；§5 |
| `apps/agent-web/src/components/workflow/graph/__tests__/WorkflowNodeCard.test.tsx` | 修改 | 改 mock：`useNodeSessionActivity` 不再接收 `snapshot`；DONE 节点使用 `data.tokenUsage` 渲染；`data.tokenUsage=null` 时回退已捕获值；运行中仍显示动态行；DONE 不建连（断言 hook 入参）。 | TDD；§5 |
| `apps/agent-web/src/components/workflow/graph/__tests__/graph-layout.test.ts` | 修改 | 新增断言 `toNodeCardViewModel` 透传 `tokenUsage`；`isSameNodeCardData` 在 `tokenUsage` 变化时返回 false，轮询可更新。 | TDD；§5 |

#### 3.4.2 实例列表分页（Phase 5）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/pages/WorkflowsIndexPage.tsx` | 修改 | ① 控制器仍取 `useHomeOverview()`（在线门禁）；实例列表改为 `useQuery<GetWorkflowInstancesQuery>(GET_WORKFLOW_INSTANCES, { variables:{ first:20 }, fetchPolicy:'cache-and-network' })`；② 分页结果由 Apollo `Query.workflowInstances` 字段策略累积（`src/lib/apollo.ts`：`keyArgs:['workspaceId','controllerId','archived']`，首页替换、`after` 页按 id 去重合并），组件同步派生 `connection.items` / `nextCursor` / `hasNextPage`，**按服务端返回顺序渲染**（不再客户端按 `updatedAt` 重排，避免与游标顺序不一致）；③ 底部「加载更多」按钮：`loading` 轻量占位、失败保留已加载内容并提示重试；④ 空态/错误态区分首屏失败与加载更多失败；⑤ 状态筛选继续在**已加载项**内执行（契约无服务端筛选参数），切换筛选不触发额外请求；⑥ 首页/追加页统一由缓存派生，`HOME_OVERVIEW` 轮询更新实例实体不会丢弃已加载追加页。 | PRD 功能点 3/4；提案 §3.1.2；F6/D1/D2/D13/D15 |
| `apps/agent-web/src/components/sidebar/WorkflowsPanel.tsx` | 修改 | `ArchivedWorkflowGroup` 改为分页：首次展开 `first:20`；分页与缓存合并复用同一 `Query.workflowInstances` 字段策略；新增「加载更多」入口调用 `fetchMore({ variables:{ archived:true, first:20, after:nextCursor } })`，追加页按 id 去重；重新展开时首页网络结果替换缓存连接（回到第一页），不重复堆叠；加载更多失败保留已加载项。活跃列表仍由 `homeOverview.workflowInstances` 提供（侧边栏预览，不分页）。 | PRD 功能点 3；提案 §3.1.2；F7/D3/D15 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx` | 修改 | mock `useQuery` 返回连接对象；保留 `useHomeOverview` 仅提供 controllers；新增 T-WCLP-LIST1~5：首页 20、加载更多追加去重、hasNextPage=false 隐藏入口、加载更多失败保留、切换筛选只作用于已加载项。 | §5 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.browser.test.tsx` | 修改 | fixture 改为 `{items,nextCursor,hasNextPage}`；新增窄视口下加载更多按钮/长列表无横向溢出（`expectNoHorizontalOverflow`）。 | frontend-testing-architecture §4 |
| `apps/agent-web/src/components/__tests__/Sidebar.test.tsx` | 修改 | `GetWorkflowInstances` mock 返回连接对象并暴露 `fetchMore`；新增 T-WCLP-ARCH1~3：首页渲染、加载更多追加、收起再展开不重复堆叠。 | §5 |
| `apps/agent-web/src/components/sidebar/__tests__/ContextPanel.test.tsx` | 修改 | 归档 fixture 改为连接对象；保留既有归档可见性断言。 | §5 |

> `HomePage.tsx`、`Sidebar.tsx`、`WorkflowInstancePage.tsx`、`WorkflowGraphView.tsx` 的实例数据来源不变：首页/侧边栏继续消费 `homeOverview.workflowInstances`（轻量数组），详情页继续消费 `GET_WORKFLOW_INSTANCE`（仅新增 `tokenUsage` 选择），因此零改动（除 §3.1 的查询文件）。

### 3.5 infra（依赖 / 部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 依赖安装 | `servers/agent-api` 新增运行时依赖 `dataloader`（`pnpm --dir servers/agent-api add dataloader`），提交 `package.json` 与 `pnpm-lock.yaml`；前端不新增依赖。 |
| 数据库迁移 | **新增迁移 040**：`acpmessages` 建 `{sessionId:1,_id:-1}` 部分索引（`content.sessionUpdate='usage_update'`）；**新增迁移 041**：`workflowinstances` 建 8 个 `(createdAt DESC,_id DESC)` 分页索引（userId / resourceWorkspaceId 两种归属口径 × 全量、workspaceId、controllerId）；均无字段/回填/集合变更。 |
| Aspire / 部署 | `aspire/AgentGear.AppHost/AppHost.cs` 与 `aspire/manifest/docker-compose.yaml` 零改动；无新增容器、端口、K8s manifest。 |
| 契约生成 | Phase 0 后执行 `pnpm --dir apps/agent-web run graphql:codegen`，提交 `src/graphql/generated/{schema,operations}.ts`；`graphql:check` + `tsc -b` 为 PR 硬门禁。 |
| 日志 | 后端统一 pino：列表解析 `debug` 记录 `first` / `hasNextPage` / 投影键；Loader `warn` 记录 `loader` / `batchSize` / `err`（`logger.warn({err,...}, 'msg')`，禁止第二参数传 Error）；禁止逐实例/逐消息日志。前端统一 `src/lib/logger.ts`，仅开发/显式级别记录加载更多失败与状态。 |
| 环境变量 | **无新增**；复用 `MONGODB_URI` / `REDIS_URI` / `LOG_LEVEL` / `OTEL_*`。 |
| 兼容性 | `workflowInstances` 为破坏性变更，新旧前后端不可交叉；同窗口成对发布（§7.1）。`homeOverview.workflowInstances` 不变，旧客户端若只读首页仍可工作，但列表页必须同版本。 |

### 3.6 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/workflow-instance-list.test.ts` | 新增 | API-WCLP1~13（见独立 spec）：分页、游标、参数校验、投影、Token、50 实例、降级、权限、索引。 | 独立 spec |
| `tests/api/src/agent-api/home.test.ts` | 修改 | `WORKFLOW_INSTANCES` 查询改为 `{ items { ... } nextCursor hasNextPage }`；所有 `data.workflowInstances` 数组断言改为 `data.workflowInstances.items`；保留 `homeOverview.workflowInstances` 数组断言不变（首页聚合不分页）。 | F14 |
| `tests/api/src/agent-api/workflow-blackboard-support.ts` | 修改 | `BLACKBOARD_INSTANCES_QUERY` 改为连接对象并显式选择 `blackboard` / `blackboardTrash`（验证显式选择时投影不排除）；`HOME_WORKFLOW_INSTANCES_QUERY` 保持数组（homeOverview 不变）。 | 提案 §3.1.3；F14 |
| `tests/api/src/agent-api/workflow-blackboard.test.ts` | 修改 | 列表读取改为 `items`；保留 homeOverview 断言；新增「显式选择黑板仍返回内容」断言（T-WCLP-PROJ-API）。 | 提案 §3.1.3 |
| `tests/api/src/agent-api/workflow-continuation.test.ts` | 修改 | `query { workflowInstances { ... } }` 改为连接对象读取 `items`；homeOverview 分支保持数组。 | F14 |
| `tests/api/src/agent-api/workflow.test.ts` | 修改 | `WORKFLOW_INSTANCES_QUERY` 改为连接对象；`A18` 空列表断言改 `items: []`；归档/取消归档、删除、改名等列表断言统一读 `items`（共 10 处）。 | F14 |
| `tests/api/src/agent-api/workspace.test.ts` | 修改 | 隔离用例查询改为连接对象并读 `items`（T-WS-ISO6 等 4 处断言）。 | F14 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | T-WCLP-SCHEMA1 契约双写守卫。 | §3.1 |
| `servers/agent-api/src/services/workflow/instance-page.test.ts` | 新增 | T-WCLP-CUR1~6。 | §5 |
| `servers/agent-api/src/graphql/workflow-instance-projection.test.ts` | 新增 | T-WCLP-PROJ1~5。 | §5 |
| `servers/agent-api/src/graphql/loaders/workflow-instance-loaders.test.ts` | 新增 | T-WCLP-LOAD1~7。 | §5 |
| `servers/agent-api/src/services/workflow/token-usage.test.ts` | 新增 | T-WCLP-TOKEN1~5。 | §5 |
| `servers/agent-api/src/graphql/resolvers/workflow.test.ts` | 修改 | 列表 / 字段 resolver / tokenUsage 用例。 | §5 |
| `servers/agent-api/src/migrations/040-acp-message-usage-index.test.ts` | 新增 | T-WCLP-IDX1。 | §5 |
| `servers/agent-api/src/migrations/041-workflow-instance-page-indexes.test.ts` | 新增 | T-WCLP-PAGEIDX1。 | §5 |
| `servers/agent-api/src/services/workflow/instance-page-index.test.ts` | 新增 | T-WCLP-PAGEIDX2（explain）。 | §5 |
| `apps/agent-web/src/hooks/useNodeSessionActivity.test.tsx` | 修改 | 去快照、断连、保留值。 | §5 |
| `apps/agent-web/src/components/workflow/graph/__tests__/WorkflowNodeCard.test.tsx` | 修改 | Token 摘要优先 / 回退 / 不建连。 | §5 |
| `apps/agent-web/src/components/workflow/graph/__tests__/graph-layout.test.ts` | 修改 | tokenUsage 透传与比较。 | §5 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.test.tsx` | 修改 | 分页 / 加载更多 / 失败保留 / 筛选。 | §5 |
| `apps/agent-web/src/pages/__tests__/WorkflowsIndexPage.browser.test.tsx` | 修改 | 窄视口无溢出 + 真实加载更多。 | §5 |
| `apps/agent-web/src/components/__tests__/Sidebar.test.tsx` | 修改 | 已归档分页与重复展开。 | §5 |
| `apps/agent-web/src/components/sidebar/__tests__/ContextPanel.test.tsx` | 修改 | 归档连接 fixture。 | §5 |
| `tests/e2e/src/{home,workflow}.spec.ts` | 回归 | 不新增 E2E 用例；首页/侧边栏仍走 `homeOverview`，E2E 既有断言回归即可（连接数与分页行为由 L2 browser + API 覆盖，符合 frontend-testing-architecture「L2 取代纯 UI E2E」）。 | D12 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/用例清单与断言/失败判定）见独立交付物 [[20261212-feat-workflow-canvas-load-performance-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」组织，每个 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写（T-WCLP-SCHEMA1）→ Phase 0 先红：两份 SDL 均含 `tokenUsage` 与连接类型/参数。
  - 分页纯函数（T-WCLP-CUR1~6）→ Phase 1 先红：游标往返、非法游标、页大小、稳定次序。
  - 投影（T-WCLP-PROJ1~5）→ Phase 1 先红：默认排除、显式选择取消排除、fragment、派生依赖保留。
  - Loader（T-WCLP-LOAD1~7）→ Phase 2 先红：单批、去重、请求隔离、降级。
  - Token 聚合（T-WCLP-TOKEN1~5）→ Phase 2 先红：最新、主会话、存量缺失字段、无用量。
  - 索引（T-WCLP-IDX1）→ Phase 3 先红：固定名 + 键序 + 部分过滤。
  - 分页索引（T-WCLP-PAGEIDX1~2）→ Phase 3 先红：固定名 + `_id` 尾部键 + explain 无 SORT。
  - 前端 Hook / 卡片 / 布局（T-WCLP-CARD*、T-WCLP-HOOK*）→ Phase 4 先红：DONE 不建连、摘要优先、轮询更新。
  - 列表 / 归档（T-WCLP-LIST*、T-WCLP-ARCH*）→ Phase 5 先红：加载更多、失败保留、重复展开。
  - API（API-WCLP1~13）→ Phase 6 先红：真实 GraphQL + Mongo 断言。
- **绿（最小实现）**：仅写通过当前测试的代码；先落游标与页大小，再落投影；先落单类 Loader，再落 Token；先落卡片摘要，再落列表加载更多。
- **重构**：全绿后收敛单一来源——
  - 游标编解码只在 `instance-page.ts` 实现；
  - 重型字段默认清单只在 `workflow-instance-projection.ts` 定义；
  - Loader 只在 `workflow-instance-loaders.ts` 构造，field resolver 不直接查库；
  - Token 聚合只在 `token-usage.ts` 实现，Loader 只做批处理；
  - 列表连接响应只在 `workflowInstances` resolver 组装，前端只在 `GET_WORKFLOW_INSTANCES` 定义一次；
  - Token 展示口径只在 `WorkflowNodeCard` 一处派生。
  **RED 状态不重构。**
- **测试纪律**：调整列表断言时必须显式读取 `items`，并覆盖 `nextCursor` / `hasNextPage`；`WorkflowInstance` 字段 resolver 改 Loader 后，单测上下文必须注入 Loader stub，禁止保留「第二套直查」分支；`AcpMessage` 聚合测试必须覆盖 `subagentId` 字段缺失的存量文档；`WorkflowNodeCard` 测试必须断言 Hook 入参不含 `snapshot`。

### 4.2 DDD 领域模型落点（Domain Model Sync）

- 提案已判定并同步领域模型：`WorkflowNode.tokenUsage` 是只读派生字段（主会话最新 `usage_update.used`），`workflowInstances` 返回 `WorkflowInstanceConnection` 并按 `(createdAt,_id)` 稳定游标分页，列表采用重型字段排除投影；`AcpMessage` 新增 `{sessionId:1,_id:-1}` 用量部分索引。对应 `60-工作流`、`50-会话与交互`、`02-上下文地图` 已在提案提交。
- 本计划补充一处**口径边界**（同 PR 更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md` 的「口径陷阱」）：`homeOverview.workflowInstances` 仍是首页聚合的活跃实例轻量数组，不分页、不做服务端重型字段投影；分页契约仅适用于根查询 `workflowInstances`。理由：提案 §1.3 明确 homeOverview 分页重构不在本期范围，避免实现/测试把两条列表口径混用。
- 不新增/修改上下文、聚合、字段、状态机、事件或权限；实现期如发现代码事实与领域模型不一致（例如投影默认保留字段、Loader 失败降级口径），按 `common-rules.md`「代码 > 契约 > 领域模型」以代码为准回写。
- 领域模型同步与实现同分支同 PR；PR 描述声明受影响的领域模型文档（提案已列）。

## 5. 测试矩阵

> 命名空间：**WCLP**（workflow canvas load performance）。单测 `T-WCLP-*`、API `API-WCLP*`、E2E `E2E-WCLP*`（本期不新增 E2E，保留编号占位）。全仓检索无同名冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-WCLP-SCHEMA1 | 节点 Token + 列表连接 | 两份 SDL 均含 `tokenUsage: Int`、`WorkflowInstanceConnection`、`first/after` 参数；非必填；无数组返回残留；`parse` 不抛错 |
| 分页纯函数 | T-WCLP-CUR1 | 游标往返 | `encode → decode` 得到原 `(createdAt,_id)`；Base64URL 无 `+`/`/` |
| 分页纯函数 | T-WCLP-CUR2 | 非法游标 | 非 Base64 / JSON 非法 / 日期非法 / id 非法 → `invalid cursor` |
| 分页纯函数 | T-WCLP-CUR3 | 页大小 | 缺省 20；1/100 通过；0/-1/101/非整数 → `first must be between 1 and 100` |
| 分页纯函数 | T-WCLP-CUR4 | 稳定次序 | 同 `createdAt` 按 `_id` 倒序；`$or` 条件与索引键序一致 |
| 分页纯函数 | T-WCLP-CUR5 | 多取一条 | `limit=first+1`；`hasNextPage` 正确；`items.length <= first` |
| 分页纯函数 | T-WCLP-CUR6 | 末页 | 无更多时 `hasNextPage=false`、`nextCursor=null` |
| 投影 | T-WCLP-PROJ1 | 默认排除 | 未选择时排除 `blackboard` / `blackboardTrash` / `blackboardUpdatedAt` / `additionalPrompts` / `nodes.prompts` |
| 投影 | T-WCLP-PROJ2 | 显式选择 | 选择任一重型字段时取消对应排除项；不误删其他排项 |
| 投影 | T-WCLP-PROJ3 | `nodes` 保留 | 无论是否选择 `nodes`，`nodes` 不整体排除；`nodes.prompts` 仅在未选择时排除 |
| 投影 | T-WCLP-PROJ4 | fragment | inline fragment / named fragment 内的选择均被收集 |
| 投影 | T-WCLP-PROJ5 | 派生依赖 | `pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason` 依赖字段不被投影删除 |
| Loader | T-WCLP-LOAD1 | 单批 | 50 个 id 同类只调用一次批量服务 |
| Loader | T-WCLP-LOAD2 | 去重 | 重复 id 只查一次，返回逐 key 对齐 |
| Loader | T-WCLP-LOAD3 | 请求隔离 | 两个 Loader 实例不共享缓存；跨请求不串用户 |
| Loader | T-WCLP-LOAD4 | PR 分组 | `listByInstances` 结果按实例分组，节点名映射正确 |
| Loader | T-WCLP-LOAD5 | 交互集合 | `findPendingBySessionIds` 一次调用；空集合短路 |
| Loader | T-WCLP-LOAD6 | 控制器复用 | `controller` 与 `unavailableReason` 共享同一批结果 |
| Loader | T-WCLP-LOAD7 | 降级 | 单类失败返回 null/空并记 warn，其他类正常 |
| Token | T-WCLP-TOKEN1 | 最新用量 | 同会话多条 `usage_update` 取 `_id` 最大 |
| Token | T-WCLP-TOKEN2 | 主会话 | `subagentId=null` 与字段缺失均命中；子会话忽略 |
| Token | T-WCLP-TOKEN3 | 无用量 | 返回 map 无该 key；不返回 0 |
| Token | T-WCLP-TOKEN4 | 非法 id | 非法 ObjectId 忽略，不抛错 |
| Token | T-WCLP-TOKEN5 | 空集合 | 不执行聚合，直接返回空 Map |
| 迁移 | T-WCLP-IDX1 | 用量索引 | 固定名 `acp_usage_session_id_desc`；键序 `{sessionId:1,_id:-1}`；部分过滤表达式正确；幂等；模型声明固定名、autoIndex 重启无 IndexOptionsConflict |
| 分页索引 | T-WCLP-PAGEIDX1 | 实例分页索引 | 8 个固定名索引含 `_id:-1` 尾部键；userId / resourceWorkspaceId 双口径；幂等、默认名替换 |
| 分页 explain | T-WCLP-PAGEIDX2 | 无 SORT | 5000 条实例：首页/第 N 页/workspaceId/controllerId/archived=true/resourceWorkspaceId 上下文 winningPlan 无 `SORT`，totalDocsExamined/totalKeysExamined 与 first 同阶 |
| 前端 Hook | T-WCLP-HOOK1 | 已完成节点不建连 | `active=false`（DONE）时 `useSessionStream` 收到空 sessionId |
| 前端 Hook | T-WCLP-HOOK2 | 运行结束释放 | `active true→false` 时 sessionId 变空；已捕获值保留 |
| 前端 Hook | T-WCLP-HOOK3 | history 不断连 | `onHistory` 后仍保持连接（运行中） |
| 卡片 | T-WCLP-CARD1 | 摘要优先 | DONE 节点展示 `data.tokenUsage`；无值回退已捕获值 |
| 卡片 | T-WCLP-CARD2 | 不显示 0 | `tokenUsage=null` 时不渲染 `0 tokens`，回退耗时/开始时间 |
| 卡片 | T-WCLP-CARD3 | 不建快照 | Hook 入参无 `snapshot`；DONE 不建连 |
| 布局 | T-WCLP-CARD4 | 轮询更新 | `tokenUsage` 变化使 `isSameNodeCardData=false`，卡片 data 更新 |
| 索引页 | T-WCLP-LIST1 | 首屏分页 | 首屏只渲染第一页；`hasNextPage` 时展示「加载更多」 |
| 索引页 | T-WCLP-LIST2 | 追加去重 | 加载更多追加且按 id 去重；无重复/漏项 |
| 索引页 | T-WCLP-LIST3 | 末页 | `hasNextPage=false` 隐藏入口；`nextCursor=null` 不请求 |
| 索引页 | T-WCLP-LIST4 | 失败保留 | 加载更多失败保留已加载项并提示重试；不清空 |
| 索引页 | T-WCLP-LIST5 | 筛选 | 筛选只在已加载项内执行；切换不发起额外请求 |
| 归档 | T-WCLP-ARCH1 | 展开分页 | 首次展开 `first:20`；有更多时展示加载更多 |
| 归档 | T-WCLP-ARCH2 | 收起再展开 | 不重复堆叠同一批；重新展开重新取首页 |
| 归档 | T-WCLP-ARCH3 | 失败 | 加载更多失败保留已加载归档项 |
| L2 browser | T-WCLP-B1 | 窄视口 | 375px + 多页列表 + 长名称：`expectNoHorizontalOverflow`；真实点击加载更多 |
| L2 缓存回归 | T-WCLP-CACHE1 | 索引页分页缓存 | 真实 ApolloClient + InMemoryCache + MockLink：首屏 2 条 + 加载更多 1 条后修改第一页实例实体字段，追加项仍在、无重复、顺序稳定 |
| L2 缓存回归 | T-WCLP-CACHE2 | 归档分组分页缓存 | 同上（archived 分组）：加载更多后更新第一页实例实体，归档追加项仍在且无重复 |
| API 集成 | API-WCLP1~13 | 见独立 spec | [[20261212-feat-workflow-canvas-load-performance-api-spec.md]] §4 |
| 回归 | 既有全量 | 零回归 | `tests/api` 全量 + agent-api 单测 + agent-web unit/browser 全绿；节点状态机/审批/打回/接续/归档/删除/权限不变 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与执行顺序：

| 集合.字段/索引 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `workflowinstances` | agent-api | 字段不变；既有列表索引以 `createdAt:-1` 结尾，不含 `_id` 尾部键；模型不再声明 3 条旧列表索引（生产既有索引不主动删除） | 列表分页新增 8 个索引，键尾统一 `createdAt:-1, _id:-1`：`{tenantId,userId,archivedAt,createdAt,_id}`、`{tenantId,userId,workspaceId,createdAt,_id}`、`{tenantId,userId,controllerId,archivedAt,createdAt,_id}`、`{tenantId,userId,createdAt,_id}`（partial `archivedAt:$type=date`），以及 `resourceWorkspaceId` 前缀同构四条（真实用户请求经 workspace-scope 注入 `resourceWorkspaceId`） | **迁移 041** |
| `workflowinstances.nodes[].tokenUsage` | agent-api | 不存在 | **不落库**；GraphQL 只读派生字段，由 `AcpMessage` 聚合 | **无** |
| `acpmessages` 索引 | agent-api / controller-api | `{sessionId,createdAt}`、`{sessionId,messageId}`、`{sessionId,subagentId,createdAt}` | 新增 `{sessionId:1,_id:-1}` 部分索引，`partialFilterExpression: {'content.sessionUpdate':'usage_update'}` | **迁移 040** |
| `contracts/workflow.graphql` | 契约文件 | `workflowInstances` 返回数组 | 新增 `WorkflowInstanceConnection` 与 `tokenUsage` | **无 DB 迁移** |

**执行顺序**：

1. **Phase 0**：落 `contracts/workflow.graphql` 与 agent-api 手写 schema 镜像；`T-WCLP-SCHEMA1` 先红后绿；前端执行 `graphql:codegen` 并提交生成物。
2. **Phase 1**：落游标/投影纯函数与列表 resolver；无数据库动作。
3. **Phase 2**：落 Loader 与 Token 聚合；先确保聚合查询在无索引时行为正确，再进入 Phase 3。
3. **Phase 3**：声明两个服务的 `AcpMessage` 索引（固定名 `acp_usage_session_id_desc`）；新增迁移 040 并登记；声明 `workflowinstances` 分页索引，新增迁移 041 并登记；本地启动/迁移测试验证 `listIndexes` 与 explain 无 SORT。
4. **Phase 4~5**：前端 Hook、卡片、列表分页、归档分页；无数据库动作。
5. **Phase 6**：codegen、L2 browser、API 集成测试；确认迁移 040/041 已在目标环境执行（`Migrations` 集合含 `040-acp-message-usage-index` / `041-workflow-instance-page-indexes`），索引名与键序正确。
6. **回滚/兼容**：迁移 040/041 为纯新增索引，回滚应用版本可保留；如需删除，单独 `dropIndex('acp_usage_session_id_desc')` / `dropIndex('workflow_instance_*')`，不影响数据。旧列表索引不再由模型声明/新建，生产既有旧索引不主动删除（回滚后旧版本仍可继续使用）；新索引覆盖原查询形态。`tokenUsage` 不落库，无数据回滚。

## 7. 上线单

### 7.1 发布步骤

1. **前置检查**：
   - 契约双写一致（T-WCLP-SCHEMA1 绿）；`graphql:codegen` 已执行且 `graphql:check` / `build` 通过；
   - `pnpm -r test`、agent-api 单测、agent-web unit/browser、`tests/api` 全绿；
   - 迁移 040 / 041 已在预发执行并验证索引（含 explain 无 SORT）；
   - 确认无新增环境变量、无 Aspire/K8s manifest 变更。
2. **发版顺序（同窗口成对发布）**：
   1. **agent-api**：上线连接对象契约、分页/投影/Loader/Token 聚合与迁移 040/041；此时旧 agent-web 的列表查询会因返回形态变化报错，必须在同一维护窗口继续下一步。
   2. **agent-web**：立即上线新的 `GET_WORKFLOW_INSTANCES` 连接查询、节点 Token 与列表加载更多。
   3. **窗口控制**：建议使用同一 release tag / 蓝绿或滚动发布，窗口控制在 5 分钟内；发布后提示用户刷新页面（旧 bundle 仍持有旧查询）。
   4. **无外部客户端**：`workflowInstances` 仅 agent-web 与 `tests/api` 消费，无第三方公开依赖。
3. **无灰度开关**：契约形态为一次性切换；如需降低风险，可先在预发以新旧双版本联调，但不引入长期 feature flag。
4. **验证冒烟**（真实环境）：
   1. 打开含 ≥8 个已完成 AI 节点的工作流详情：Token 正常展示；浏览器 Network 中无这些节点的 `/api/session/*/stream` 请求；
   2. 打开一个 RUNNING/REWORK 节点：实时动态行出现；节点结束后连接关闭；
   3. 工作流实例索引页首屏只请求一页（`first:20`），底部「加载更多」可追加且无重复；
   4. 侧边栏「已归档」展开只取一页，收起再展开不重复堆叠；
   5. 列表响应不包含黑板/黑板垃圾桶/追加提示词/节点提示词正文；进入详情后黑板与提示词完整；
   6. 列表页 50 个实例时首屏可交互，关联工作区/控制器/PR/待处理标识正确；
   7. 非法 `first` / `after` 返回明确 GraphQL 错误，不返回全量数据；
   8. 无在线控制器时实例化按钮仍禁用（既有门禁不回归）。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api（与发布相反；新旧前端/后端不可交叉）。
- **交叉兼容**：
  - 新 agent-api + 旧 agent-web：旧前端按数组读取连接对象 → 列表页报错；因此**禁止**该组合长期存在，回滚时必须同时回退前端；
  - 旧 agent-api + 新 agent-web：新前端按连接对象读取数组 → 列表页报错；同样禁止。
- **数据兼容**：`tokenUsage` 不落库；迁移 040/041 仅新增索引，回退应用版本不影响数据读取；索引可保留（对既有查询无副作用）。旧列表索引不再由模型声明/新建，生产既有旧索引不主动删除，回退旧版本后仍可继续使用。
- **运行期止损**：若列表解析异常，可临时回退 agent-api + agent-web 到上一 release；已创建的索引无需删除。若 Token 聚合导致详情变慢，可先回退后端版本，前端 `tokenUsage=null` 回退耗时展示。

### 7.3 监控告警

- **日志**：`component='workflow-instance-list'`：列表请求 `debug`（`first` / `hasNextPage` / 投影键数量 / 耗时）；Loader 失败 `warn`（`loader` / `batchSize` / `err`）；Token 聚合失败 `warn`（`sessionCount` / `err`）。禁止记录黑板内容、提示词、Token 之外的会话内容。
- **指标**：`workflowInstances` 错误率、p95 延迟、响应体大小；详情查询 p95；`acpmessages` 聚合 p95 与扫描文档数；列表关联批量失败率。
- **告警**：
  - 列表 GraphQL 错误率突增（优先排查前后端版本不匹配）；
  - `first must be between 1 and 100` / `invalid cursor` 持续出现（客户端参数回归）；
  - `usage_update` 聚合 p95 超阈值或 `planSummary` 出现全集合扫描（索引未生效）；
  - Loader 降级 warn 持续出现（关联资源批量查询失败）；
  - 前端「加载更多」失败率或实例列表首屏时长上升。
- **不变量看护**：列表 `items.length <= first`；`hasNextPage` 与 `nextCursor` 一致；同页无重复 id；`tokenUsage` 不出现 0 伪造；已完成节点不再产生 SSE 连接。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 本需求不新增任何环境变量 |
| `MONGODB_URI` | agent-api / controller-api | 复用 | 本地默认 | 列表分页、Token 聚合、索引迁移 |
| `REDIS_URI` | agent-api | 复用 | 本地默认 | 既有缓存失效链路（本需求不新增缓存） |
| `LOG_LEVEL` / `OTEL_*` | 全部 | 复用 | — | 调试日志与链路导出（未配置 OTLP endpoint 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | 契约现状：`contracts/workflow.graphql:227-277` 的 `WorkflowNode` 无 `tokenUsage`；:301-345 的 `WorkflowInstance` 无连接类型；:496 的 `workflowInstances` 返回 `[WorkflowInstance!]!`，参数仅 `workspaceId/controllerId/archived`。 |
| F2 | 服务端镜像：`servers/agent-api/src/graphql/schemas/workflow.ts:187-230`（WorkflowNode）、:258-300（WorkflowInstance）、:442（Query）与契约同构，均无新字段/连接类型；运行时不加载 `contracts/`。 |
| F3 | 列表解析器：`servers/agent-api/src/graphql/resolvers/workflow.ts:253-268` 只调用 `workflowInstanceService.list` 并 `mapInstance` 返回数组，无 `info`、无分页、无投影。 |
| F4 | 服务层：`servers/agent-api/src/services/workflow/instance.ts:133-148` `list()` 用 `actorFilter + deletedAt + archivedAt` 过滤，`sort({createdAt:-1}).lean()`，无 limit/游标/投影；`listForWorkspace` 委托 `list`；`findById`（:154）保持完整读取。既有 `workflowinstances` 列表索引均以 `createdAt:-1` 结尾，缺少 `_id:-1` 尾部键；新增 `(createdAt,_id)` 分页排序必须新增索引（返工事实，见 F23）。 |
| F5 | 字段 resolver：`workflow.ts:471-526` 的 `pullRequestLinks` 每实例一次 `prHandlerRegistry.listByInstance`；`workspace` / `controller` 每实例一次 `findById`；`pendingInteractionSessionIds` 每实例一次 `findPendingBySessionIds`；`unavailableReason` 用请求级 `controllerStatusPromiseMap` 手工缓存（仅按 controllerId 去重，不是统一 Loader）。 |
| F6 | 实例索引页：`apps/agent-web/src/pages/WorkflowsIndexPage.tsx:53-73` 从 `useHomeOverview().data.workflowInstances` 取全量数组并在客户端排序/筛选；未使用 `GET_WORKFLOW_INSTANCES`。 |
| F7 | 侧边栏归档：`apps/agent-web/src/components/sidebar/WorkflowsPanel.tsx:21-26` 用 `GET_WORKFLOW_INSTANCES` 取 `data.workflowInstances` 数组直接渲染，无分页/加载更多；活跃列表（:77）来自 `homeOverview`。 |
| F8 | 前端类型/查询：`apps/agent-web/src/graphql/workflow.ts:132-161` 的 `WorkflowNodeData` 无 `tokenUsage`；:480-560 的 `GET_WORKFLOW_INSTANCE` 未选择 `tokenUsage`；:458-477 的 `GET_WORKFLOW_INSTANCES` 仍为数组并只传三个变量。 |
| F9 | 前端连接：`apps/agent-web/src/hooks/useNodeSessionActivity.ts:118-181` 含 `snapshot` 选项、`snapshotRef`、`onHistory`/`onError` 快照断连；`WorkflowNodeCard.tsx:85-91` 用 `doneOnMount` 对 DONE 节点传 `snapshot:true`，导致首屏短连风暴。 |
| F10 | Token 展示：`WorkflowNodeCard.tsx:98-102` 仅 `AI && DONE && tokenUsage != null` 展示 `${tokenUsage} tokens`；无值时回退耗时/开始时间；`graph-layout.ts:44-70` 的 `NodeCardViewModel` 未含 `tokenUsage`，`SCALAR_DATA_KEYS`（:397-416）也未含。 |
| F11 | AcpMessage：`servers/agent-api/src/models/acp-message.ts` 原有三个索引（`sessionId+createdAt`、`sessionId+messageId`、`sessionId+subagentId+createdAt`）；本次新增 `{sessionId:1,_id:-1}` 部分索引时**必须显式固定名 `acp_usage_session_id_desc`**，与迁移 040 一致，避免 autoIndex 重启 IndexOptionsConflict；`content` 为 `Mixed`，`subagentId` 默认 null；`controller-api` 同构。 |
| F12 | 迁移框架：`servers/agent-api/src/migrations/runner.ts` 按 `name` 去重执行；最新编号 039，本需求新增 040/041；`src/index.ts` 手工登记迁移数组。`controller-api` 无 `migrations/` 目录与 runner，生产索引由 agent-api 迁移统一创建。 |
| F13 | 依赖：`servers/agent-api/package.json` 无 `dataloader`；仓库各服务独立 `pnpm-lock.yaml`，需在 agent-api 目录安装并提交锁文件。 |
| F14 | `tests/api` 数组消费方（全量）：`home.test.ts`（32 处）、`workflow-blackboard-support.ts`（`BLACKBOARD_INSTANCES_QUERY` + home 两处）、`workflow-blackboard.test.ts`（8 处）、`workflow-continuation.test.ts`（`query { workflowInstances {...} }` 与 home 分支）、`workflow.test.ts`（10 处）、`workspace.test.ts`（8 处，含 T-WS-ISO6）。`workflow-interrupt-retry.test.ts` / `workflow-manual-fail.test.ts` 的 `workflowInstances` 是本地 `db.collection()` 函数，非 GraphQL 消费方，零改动。 |
| F15 | schema 测试：`servers/agent-api/src/graphql/schemas/workflow.test.ts` 已有 SDL 解析、枚举/字段双写、`NodeHarnessMappingInput` 双写范式；可复用 `parse` + `readFileSync` 方法。 |
| F16 | 投影兼容：`mapInstance`（workflow.ts:169-227）对缺失 `blackboard`/`blackboardTrash`/`additionalPrompts` 已用 `?? {}` / `?? new Map()` 归一；投影排除后映射不会抛错，字段自然为空数组。 |
| F17 | 待处理交互：`session-interaction-service.ts:393-401` `findPendingBySessionIds` 单次 `distinct`，`status=PENDING` + `expiresAt>now`，空集合短路；适合作为 Loader 批处理函数。 |
| F18 | PR 登记：`pr-handler-registry.ts:269-273` `listByInstance` 按单实例查询，`WorkflowPrHandler` 有 `{workflowInstanceId:1}` 索引；需新增 `listByInstances` 单次 `$in`。 |
| F19 | 可见性：`controllerService.findById`（:77-81）与 `controllerWorkspaceService.findById`（:78-82）均按 `actorFilter(userId)` / `findVisibleWorkspace` 过滤；批量方法必须复用同一口径。 |
| F20 | 生成物：`apps/agent-web/codegen.ts` 读取全部非 admin 契约（共 21 份），`graphql:codegen` / `graphql:check` 已在 package.json；生成物禁止手改。 |
| F21 | Yoga context：`servers/agent-api/src/index.ts:122-152` context 工厂有「请求鉴权命中」「直接调用兜底」「未登录兜底」三条返回路径；Loader 必须三条路径都处理（未登录不创建或空对象）。 |
| F22 | 前端测试：`WorkflowsIndexPage.test.tsx` / `.browser.test.tsx` mock `useHomeOverview` 提供实例；`Sidebar.test.tsx` / `ContextPanel.test.tsx` 按 operationName mock `useQuery` 返回 `{workflowInstances: 数组}`；改为连接对象后这些 fixture 必须同步。 |
| F23 | 分页索引事实（返工实测）：旧 `workflowinstances` 列表索引以 `createdAt:-1` 结尾；`find({userId,archivedAt:null,deletedAt:null}).sort({createdAt:-1,_id:-1}).limit(21)` 在 5000 条同用户实例下 `winningPlan` 顶层为 `SORT`、`totalDocsExamined=5000`；带 `$or` 游标的第二页扫描 2501 条后 SORT。修复必须新增含 `_id:-1` 尾部键的分页索引（迁移 041），并用 explain 断言无 SORT。无 workspace 上下文时 tenant-scope 注入 `tenantId=userId`，因此 userId 口径索引需以 `{tenantId,userId}` 等值前缀；真实用户请求在 workspace-scope 注入 `resourceWorkspaceId` 后 `userId` 不在过滤条件内，因此需同时覆盖 `resourceWorkspaceId` 前缀。归档 true 使用 `archivedAt:$type=date` partial 索引，避免范围键导致排序失效。 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 实例索引页从 `homeOverview.workflowInstances` 切换到分页 `workflowInstances` 连接查询；`homeOverview` 保持活跃实例轻量数组不分页 | PRD 功能点 3 要求索引页分页；提案 §1.3 明确 homeOverview 分页不在范围；两者口径分离并在领域模型补边界说明。 |
| D2 | 索引页状态筛选只在**已加载项**内执行，切换筛选不发起额外请求 | 契约无服务端状态筛选参数；PRD 要求「筛选可靠、不突然变化」，已加载项内筛选最稳定；如后续需要全量筛选再扩展契约。 |
| D3 | 侧边栏活跃列表继续用 `homeOverview`（预览、不分页），仅已归档分组用分页查询 | 与 D1 一致；侧边栏不是主列表，避免把首页聚合拖入分页改造。 |
| D4 | `tokenUsage` 仅在详情/显式选择时解析；列表默认不选择该字段；仅 `AI + DONE + sessionId` 入批 | 提案 §3.1.1/§5.2.1；运行中节点由实时连接负责，避免无意义聚合。 |
| D5 | Token 聚合在 `$match` 侧用 `subagentId: null` 兼容字段缺失的存量文档；索引 `partialFilterExpression` 不含 `subagentId` | PR #785 评审项 1；`null` 同时匹配显式 null 与字段缺失；避免漏索引/漏查。 |
| D6 | 列表投影采用**重型字段排除**而非白名单；`nodes` 永不整体排除 | PR #785 评审项 2；保证 `pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason` 的派生依赖不因客户端未显式选择 `nodes` 而静默丢失。 |
| D7 | DataLoader 在 Yoga context 每请求新建；field resolver 必须走 `context.loaders`，不保留直查回退分支 | 提案 §5.2.5；避免跨请求缓存串用户；单测显式注入 Loader stub，防止「测试绿但生产未接线」。 |
| D8 | `pullRequestLinks` 新增 `listByInstances` 批量方法；保留 `listByInstance` 供单实例调用方 | 兼容既有调用与测试；批量路径只用于列表/详情字段 resolver。 |
| D9 | `homeOverview` 的实例主查询仍读取完整文档，不做服务端投影；仅关联字段复用 Loader | 提案 §1.3 明确 homeOverview 投影与分页不在范围；避免扩大改动面。作为已知限制记录，后续独立优化。 |
| D10 | 游标为 Base64URL(JSON `{c,i}`)，不含身份信息；非法游标/页大小显式 `BAD_USER_INPUT`，不静默截断 | 提案 §3.1.2/§3.2；避免客户端误判已取全量。 |
| D11 | 迁移 040 只在 agent-api 登记；controller-api 仅声明模型索引 | controller-api 无迁移框架；两服务共享同一 MongoDB `acpmessages` 集合，单点迁移即可覆盖生产。 |
| D12 | 不新增 E2E 用例；画布连接数由 Hook/卡片单测 + L2 browser 覆盖，列表分页由 L2 + API 覆盖；既有 `home` / `workflow` E2E 仅回归 | frontend-testing-architecture：纯 UI 行为在 L2 覆盖，L4 仅保留跨服务黄金路径；本需求无新增跨服务协议。 |
| D13 | 索引页排序改为服务端 `createdAt DESC, _id DESC`，不再客户端按 `updatedAt` 重排；PRD §5.2「排序规则沿用现状」在分页语义下让位于稳定游标 | 提案 §3.1.2/§5.2.3 与领域模型已冻结 `(createdAt,_id)` 游标；`updatedAt` 可变，无法作为稳定游标键，且客户端重排会与游标顺序不一致。展示的「相对更新时间」仍为 `updatedAt`，仅列表顺序变化。 |
| D14 | `(createdAt,_id)` 排序必须由含 `_id:-1` 尾部键的索引覆盖；新增 8 个分页索引（迁移 041），同时覆盖 `{tenantId,userId}`（无 workspace 上下文）与 `resourceWorkspaceId`（真实用户请求）两种归属前缀；归档 true 使用 `archivedAt:$type=date` partial 索引 | 返工 Review 项 1 实测：旧索引缺 `_id` 导致全量扫描 + 内存 SORT（5000 条）。旧列表索引不再由模型声明/新建，生产既有旧索引不主动删除；新索引覆盖原查询形态。归档 true 用 partial 索引避免 `$ne`/范围键破坏排序，归档 + 项目工作区/控制器筛选做残余过滤（归档文档量远小于活跃集），属于索引数量与扫描范围的显式权衡。 |
| D15 | 分页缓存由 Apollo `Query.workflowInstances` 字段策略承接：`keyArgs` 只含过滤维度（`workspaceId/controllerId/archived`），首页替换、`after` 页按 id 去重合并；侧边栏归档分组同样使用服务端 `createdAt DESC, _id DESC` 顺序（不再客户端按 `updatedAt` 重排），重新展开时首页网络结果替换页面；索引页不新增手动刷新入口，已加载项实体随 `HOME_OVERVIEW` 规范化缓存自动更新，新建实例在重新进入/重新挂载时按首页刷新出现 | 返工 Review 项 1/4/5：本地 `items` + 对象引用判据会在 `HOME_OVERVIEW` 轮询更新实例实体时误判为首页刷新，导致追加页被清空；缓存字段策略让实体更新只刷新条目内容、不丢分页结果。归档分组与索引页统一排序口径，避免活跃列表 `updatedAt DESC` 与归档 `createdAt DESC` 的无说明不一致；两种顺序均为展示层选择，分页稳定键以服务端游标为准。翻页期间不插入新实例、不重排已加载项，符合 PRD「刷新后按最新顺序重新组织」口径。 |

## 9. 命令参考

```bash
# 依赖（新增 dataloader）
pnpm --dir servers/agent-api add dataloader

# 契约生成与门禁
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 后端单测
pnpm --dir servers/agent-api test

# 前端单测 / 真实浏览器
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 服务编排（仅 Aspire）
aspire start
aspire wait admin-api agent-api
aspire wait controller-api

# API 集成（新 spec）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- --run src/agent-api/workflow-instance-list.test.ts

# 既有消费方回归
pnpm --dir tests/api test -- --run src/agent-api/home.test.ts src/agent-api/workflow-blackboard.test.ts \
  src/agent-api/workflow-continuation.test.ts src/agent-api/workflow.test.ts src/agent-api/workspace.test.ts
```

## 10. 验收 checklist

### 10.1 契约与后端

- [ ] `contracts/workflow.graphql` 与 agent-api 手写 schema 双写一致（T-WCLP-SCHEMA1 绿）。
- [ ] `workflowInstances` 返回 `{ items, nextCursor, hasNextPage }`；`first` 缺省 20、1~100，越界 `BAD_USER_INPUT`；非法游标 `invalid cursor`。
- [ ] 排序 `createdAt DESC, _id DESC`；翻页无重复/漏项；末页 `nextCursor=null`。
- [ ] `workflowinstances` 分页索引含 `_id:-1` 尾部键（8 个，`tenantId+userId` / `resourceWorkspaceId` 双口径，归档 true 为 partial）；5000 条实例 explain 无 `SORT` 且扫描与 first 同阶（首页/workspace/controller 实测 21 docs/keys，第 N 页 $or 52，归档 10）。
- [ ] 列表默认不读取/不传输黑板、黑板垃圾桶、追加提示词、`nodes.prompts`；显式选择时仍可获取。
- [ ] `nodes` 轻量字段默认保留；`pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason` 在未显式选择 `nodes` 时正确。
- [ ] 请求级 Loader 单批、去重、请求隔离；50 实例列表关联查询为常数级（单测断言批量调用次数）。
- [ ] 单类关联失败降级为 null/空并记 warn，列表主体可用。
- [ ] `WorkflowNode.tokenUsage` 仅 AI + DONE + sessionId 有值；长会话最新用量正确；存量 `subagentId` 缺失可命中。
- [ ] `acpmessages` 部分索引 `{sessionId:1,_id:-1}` + `content.sessionUpdate='usage_update'` 已创建；模型声明与迁移固定名一致，autoIndex 重启幂等。

### 10.2 前端

- [ ] 已完成 AI 节点首屏不建立 SSE，Token 正常展示；运行中/返工中节点保留实时动态并在结束时释放。
- [ ] 节点从运行中变为已完成时 Token 不空白/闪烁：摘要优先、已捕获值兜底。
- [ ] 实例索引页首屏只取一页；「加载更多」追加无重复；失败保留已加载内容；空态/错误态明确。
- [ ] 侧边栏已归档分组按页加载；收起再展开不重复堆叠；加载更多失败保留。
- [ ] 列表响应不含黑板/提示词；进入详情后黑板、产物、提示词、关联资源完整。
- [ ] 列表工作区/控制器/PR/待处理标识展示与详情一致；资源缺失按现有空值/不可用样式降级。
- [ ] 无在线控制器时实例化按钮仍禁用；状态筛选、归档/取消归档、删除、改名行为不回归。

### 10.3 文档、迁移与上线

- [ ] `docs/knowledges/domain/60-工作流/00-上下文概览.md` 已补充 homeOverview 列表口径边界；提案已同步的 50/60/02 文档无遗漏。
- [ ] API 集成 spec 已提交并与测试实现一致；`tests/api` 既有消费方全部改为 `items`。
- [ ] 迁移 040 / 041 在预发执行并验证索引（含 explain 无 SORT）；生产发布单包含索引核对步骤。
- [ ] agent-api + agent-web 同窗口成对发布；回滚步骤与监控告警已确认；无新增环境变量。
- [ ] 全量回归：`tests/api`、agent-api 单测、agent-web unit/browser、`graphql:check` / `build` 全绿。

## 11. 相关文档

- 关联提案：[[../proposals/20261212-feat-workflow-canvas-load-performance.md]]
- 关联 PRD：[[../../product/draft/20261212-workflow-canvas-load-performance.md]]
- 关联 API spec：[[20261212-feat-workflow-canvas-load-performance-api-spec.md]]
- 关联 Issue：Deliay/z-agent-gear#774
- 主 PR：Deliay/z-agent-gear#785
- 工作流上下文概览：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]
- 工作流聚合与实体：[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]
- 会话与交互上下文概览：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]
- 会话与交互聚合与实体：[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 上下文地图：[[../../knowledges/domain/02-上下文地图.md]]
- 工程文档规范：[[../AGENTS.md]]
- 通用开发规范：[[../common-rules.md]]
- 后端开发规范：[[../backend-rules.md]]
- 前端开发规范：[[../frontend-rules.md]]
- 前端测试架构：[[../frontend-testing-architecture.md]]
- UI/UX 设计规范：[[../ui-ux-standards.md]]
