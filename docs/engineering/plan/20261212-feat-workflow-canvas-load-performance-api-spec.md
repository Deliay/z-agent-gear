---
description: 工作流画布加载性能与实例列表查询优化（#774）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖游标分页与参数校验（API-WCLP1~5）、重型字段排除投影与派生依赖（API-WCLP6~7）、节点 Token 用量与存量 subagentId 兼容（API-WCLP8）、50 实例批量加载正确性（API-WCLP9）、鉴权/租户隔离与关联降级（API-WCLP10~11）、既有列表消费方回归（API-WCLP12）、AcpMessage 用量部分索引与 workflowinstances 分页索引（API-WCLP13）
type: Permanent
---

# 工作流画布加载性能与实例列表查询优化 - API 集成测试 Spec

**功能名称**: 工作流画布加载性能与实例列表查询优化（Issue #774）
**关联 PRD**: [[../../product/draft/20261212-workflow-canvas-load-performance.md]]
**关联提案**: [[../proposals/20261212-feat-workflow-canvas-load-performance.md]]
**关联实现计划**: [[20261212-feat-workflow-canvas-load-performance.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-12
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261212-workflow-canvas-load-performance`
**领域模型影响**: 无新增（测试规格）；被测口径见 `docs/knowledges/domain/60-工作流/{00-上下文概览,01-聚合与实体}.md` 与 `docs/knowledges/domain/50-会话与交互/{00-上下文概览,01-聚合与实体}.md`（`WorkflowNode.tokenUsage` 派生字段、`workflowInstances` 连接分页、`AcpMessage` 用量部分索引）。

> 本 spec 是 [[20261212-feat-workflow-canvas-load-performance.md]] §3.6 / §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/workflow-instance-list.test.ts` 新增 API-WCLP1~13，并同步既有数组消费方。
> 契约口径以 [[../proposals/20261212-feat-workflow-canvas-load-performance.md]] §3/§4 与 `contracts/workflow.graphql` 为准；投影默认值、`first` 边界与错误文案**逐字**断言。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 游标分页与参数校验 | `workflowInstances(first, after, workspaceId, controllerId, archived)` | PRD 功能点 3；提案 §3.1.2/§3.2 |
| 稳定排序与跨页一致性 | 同左，翻页期间插入/归档 | PRD 功能点 3 边界；提案 §5.2.3 |
| 重型字段排除投影 | 列表选择集（默认 / 显式选择黑板与提示词） | PRD 功能点 4；提案 §3.1.3/§5.2.4 |
| 派生字段依赖 | `pullRequestLinks` / `pendingInteractionSessionIds` / `unavailableReason`（未显式选择 `nodes`） | PR #785 评审项 2；提案 §3.1.3 |
| 节点 Token 用量 | `workflowInstance(id) { nodes { tokenUsage } }` + 直连 `acpmessages` 夹具 | PRD 功能点 1；提案 §3.1.1/§5.2.1 |
| 批量加载正确性 | 50 实例列表的关联字段 | PRD 功能点 5；提案 §5.2.5 |
| 鉴权 / 租户隔离 | 他人实例、跨工作区 | 提案 §3.3 |
| 关联资源降级 | 删除 controllerworkspace / 归档、关联缺失 | 提案 §3.2/§5.2.5 |
| 既有消费方回归 | `home` / `workflow-blackboard` / `workflow-continuation` / `workflow` / `workspace` | 提案 §3.1.2 兼容性 |
| 索引 | `acpmessages` 用量部分索引 + `workflowinstances` 8 个 `(createdAt,_id)` 分页索引 | 提案 §4.1/§4.2；PR #785 评审项 1；返工 Review 项 1 |

### 1.2 不在本 spec 范围

- 前端画布连接策略、卡片 Token 展示、加载更多与归档分组交互——由 `apps/agent-web` unit / L2 browser（T-WCLP-HOOK*/CARD*/LIST*/ARCH*/B1）覆盖。
- 游标编解码、投影 AST 收集、Loader 批处理、Token 聚合纯函数边界——由 agent-api 单测（T-WCLP-CUR*/PROJ*/LOAD*/TOKEN*/IDX1）覆盖。
- 工作流状态机、审批、打回、接续、归档、删除业务规则——既有套件回归。
- 数据库字段/回填变更——本期仅新增索引（迁移 040 `acpmessages` 用量部分索引 + 迁移 041 `workflowinstances` 分页索引）。
- 前端 UI 渲染细节与窄视口横向溢出——L2 browser 覆盖。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
# aspire describe agent-api / controller-api 获取实际端口

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- --run src/agent-api/workflow-instance-list.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`workflowInstances` / `workflowInstance` / 实例化/归档/删除） |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与能力刷新（`acp:check` / `git:*` / `acp:start`） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | 直连 `workflowinstances` / `acpmessages` / `controllerworkspaces` 构造夹具与断言；缺省时 `describe.skipIf(!HAS_MONGO)` 整组跳过并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 必需 | 能力缓存与既有缓存失效；与 workflow 套件同口径 |
| — | — | 无 GitHub / K8s / 计费 / VAPID 依赖；无新增运行期开关 |

### 2.3 fixture 与 helpers（复用既有 API 套件，避免重复 200+ 行）

| 组件 | 来源 | 能力 | 断言用途 |
|---|---|---|---|
| `createFrontUser()` | `tests/api/src/support/front-users.ts` | 开户并返回 token | 主用户 / 他人用户 |
| `registerFakeController(token, tag, servers)` | `workflow.test.ts:271-302` | Socket.IO fake controller，应答 `acp:check` / `git:check` / `acp:stop` 等 | 控制器与工作区夹具 |
| `refreshCapabilities(token, controllerId)` | `workflow.test.ts:307-314` | 触发能力检测 | `opencode` 可用 |
| `createWorkspace(token, controllerId)` | `workflow.test.ts:316-324` | 创建非 Git 项目工作区 | 实例化目标 |
| `createSimpleTemplate(token, name)` / `configureFromTemplate` / `instantiateInput` | `workflow.test.ts` 局部 helpers | 建模板 → 配置 → 实例化 | 批量夹具 |
| `WORKFLOW_INSTANCES_QUERY` / `WORKFLOW_INSTANCE_QUERY` | `workflow.test.ts:190-195` / `:145-153` | GraphQL 片段 | 需按本 spec 改为连接对象并增加 `tokenUsage` |
| `gqlRequest` / `waitFor` / `sleep` | `workflow.test.ts:18-32` / `:233-241` | GraphQL POST 与轮询 | 通用 |
| `instances()` / `acpMessages()` | 本地新增 | 直连 Mongo 集合 | 夹具与索引断言 |
| `errorMessage(body)` | 本地新增 | `body.errors?.[0]?.message` | 逐字错误文案 |

> 若复用 `workflow.test.ts` 的 helper 会引入过多耦合，可在新文件内复制最小实现并注明「与 workflow.test.ts 同口径」；**禁止**为了复用把既有 describe 的共享状态改为跨文件依赖。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A + fake controller | `createFrontUser()` + `registerFakeController(tokenA,'wclp', [{type:'opencode',available:true}])` + `refreshCapabilities` | 全部用例 |
| F2 | 用户 B（他人） | 第二个 `createFrontUser()` | API-WCLP10 |
| F3 | 项目工作区 | `createWorkspace(tokenA, controllerId)` | 全部用例 |
| F4 | 基础实例（1 个） | `createSimpleTemplate` → `configureFromTemplate` → `instantiateWorkflow`，保留 `instanceId` / AI 节点 id / 人类节点 id | API-WCLP6/7/8/11 |
| F5 | 多实例（25 个） | 循环实例化 25 次（名称带递增后缀），完成后直连 Mongo 将 `createdAt` 改为可控序列（如 `2026-12-12T10:00:00Z` 起每实例 +1s），确保分页断言稳定 | API-WCLP1~5 |
| F6 | 50 实例 | 同 F5，数量 50；用于 API-WCLP9（可复用 F5 的创建 helper） | API-WCLP9 |
| F7 | 关联工作区/控制器 | 实例天然带 `workspaceId/controllerId`；`homeOverview` / 列表解析器按可见性返回 | API-WCLP9/10 |
| F8 | PR 登记 | 直连 Mongo 向 `workflowprhandlers` 插入 2 条：`workflowInstanceId=实例 id`、`nodeId=AI 节点 id`、`pullRequestId='acme/repo#1'` 等 | API-WCLP6/7 |
| F9 | 待处理交互 | 直连 Mongo 向 `sessioninteractions` 插入 1 条：`sessionId=节点 sessionId`、`status='PENDING'`、`expiresAt=未来` | API-WCLP6/7 |
| F10 | DONE AI 节点 + 用量 | 直连 Mongo 将 AI 节点 `status='DONE'`、`sessionId=<ObjectId>`；向 `acpmessages` 插入多条 `usage_update`（主会话 + 子会话，子会话最后写入以证伪未过滤 `subagentId`） | API-WCLP8 |
| F11 | 存量主会话用量 | 向 `acpmessages` 插入**无 `subagentId` 字段**的 `usage_update` | API-WCLP8 |
| F12 | 关联资源删除 | 直连 Mongo 删除实例对应 `controllerworkspaces` 文档（或先归档）；列表仍应返回实例，`workspace=null` | API-WCLP11 |
| F13 | 归档实例 | 调 `archiveWorkflowInstance(id,true)` 或直写 `archivedAt` | API-WCLP1/12 |

> 通用约定：GraphQL 错误经 `errors[0].message` **逐字**断言；写入事实以 Mongo 文档为准；分页用例必须使用真实 GraphQL 入参，不以直连 DB 代替列表查询。

## 4. 用例清单与断言

> 断言口径：错误文案**逐字**；不变量红线（任一命中即失败）：**`items.length <= first`**、**`hasNextPage` 与 `nextCursor` 一致**、**同页无重复 id**、**列表默认不返回黑板/提示词正文**、**派生字段不因未选 `nodes` 而静默为空**、**Token 只取主会话最新用量**、**分页跨页无重复/漏项**。

### 4.1 分页与游标（API-WCLP1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP1 | 首页与默认页大小 | F1+F3+F5；`workflowInstances(first:10, workspaceId)` | 无 GraphQL 错误；`items.length === 10`；`hasNextPage === true`；`nextCursor` 非空；按 `createdAt DESC, _id DESC` 严格有序；`items` 均属于 `workspaceId` |
| API-WCLP2 | 连续翻页 | F5；依次 `first:10` → `after:nextCursor` → `after:nextCursor` | 三页 id 集合互不重叠；并集 = 25 个实例；末页 `items.length===5`、`hasNextPage===false`、`nextCursor===null` |
| API-WCLP3 | 翻页期间插入/归档 | F5；取第 1 页后：新建 1 个实例，归档第 2 页内某实例，再取第 2 页 | 第 2 页不包含第 1 页任何 id；不因插入/归档产生重复；允许已归档项从后续页消失（不承诺跨页实时重排），但不得出现「同 id 两次」或「原有未归档项跳过」 |
| API-WCLP4 | 页大小边界 | F5；`first:1` / `first:100` / `first:0` / `first:-1` / `first:101` | 1 与 100 无错误且 `items.length<=first`；0/-1/101 返回 `BAD_USER_INPUT`，message 逐字 `first must be between 1 and 100`，无 `data.workflowInstances` 部分数据 |
| API-WCLP5 | 非法游标 | F5；`after:'not-base64'` / `after:base64('{}')` / `after:base64('{"c":"not-a-date","i":"x"}')` | 均返回 `BAD_USER_INPUT`，message 逐字 `invalid cursor`；不回退为第一页或全量列表 |

### 4.2 投影与派生依赖（API-WCLP6~7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP6 | 默认列表不返回重型字段 | F4+F8+F9；查询 `workflowInstances(first:20, workspaceId) { items { id name nodes { id name type status sessionId } workspace{id name} controller{id name} pullRequestLinks { pullRequestId nodeId nodeName } pendingInteractionSessionIds unavailableReason } nextCursor hasNextPage }` | 无 GraphQL 错误；响应不含 `blackboard` / `blackboardTrash` / `additionalPrompts` / `nodes.prompts` 字段；`pullRequestLinks[0].nodeName` 等于节点名（`nodes.id/name` 默认保留）；`pendingInteractionSessionIds` 含 F9 会话 id（`nodes.sessionId` 默认保留）；`unavailableReason` 为 `null`（控制器在线）；`nodes` 默认保留 |
| API-WCLP7 | 显式选择重型字段仍可取 | F4；查询 `workflowInstances(...) { items { id blackboard { key value updatedAt } blackboardTrash { key value } additionalPrompts { key value } nodes { id prompts } } }` | 无 GraphQL 错误；黑板条目与直连 Mongo 一致（含 `updatedAt`）；`blackboardTrash` / `additionalPrompts` 与库一致；`nodes[].prompts` 返回实例快照中的提示词数组；证明排除投影未破坏契约能力 |

### 4.3 节点 Token 用量（API-WCLP8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP8 | 已完成 AI 节点最新主会话用量 | F4+F10+F11；`workflowInstance(id) { nodes { id type status sessionId tokenUsage } }` | DONE AI 节点 `tokenUsage === 最新主会话 usage_update.used`（按 `_id` 最大）；子会话 `usage_update` 不影响；无 `subagentId` 字段的存量主会话用量可被读到；无用量 / 未完成 / 非 AI / 无 sessionId 的节点 `tokenUsage === null`；不出现 `0` 伪造 |
| API-WCLP8b | 长会话 | F10 中主会话插入 > 100 条普通消息后再插入最新 `usage_update` | `tokenUsage` 仍为最新值（不依赖最近 25/100 条消息窗口）；聚合不因消息多而返回 null |

### 4.4 批量加载与规模（API-WCLP9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP9 | 50 实例单页正确性 | F6；`workflowInstances(first:20, workspaceId)` 选择 `workspace/controller/pullRequestLinks/pendingInteractionSessionIds/unavailableReason` | 响应 `items.length===20`；每条 `workspace` / `controller` 均正确（同页共享控制器不出现 null）；PR 与待处理集合按实例正确回填、其余实例为空数组；响应体不含黑板/提示词；单次请求 <5s（本环境实测约 10~15ms，阈值可按环境调整并记录实测） |

> 查询次数常数级（提案验收「最坏 5 次」）由 T-WCLP-LOAD1~7 在单测中断言「同类 50 id 只调用一次批量服务」；本 API 用例只证明 50 实例下的**正确性与响应形态**，避免在独立进程外采集数据库命令带来的脆弱性。

### 4.5 鉴权、隔离与降级（API-WCLP10~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP10 | 用户/工作区隔离 | F1+F2+F3；用户 B 调 `workflowInstances(workspaceId: A 的工作区)` 与 `workflowInstances` 全量 | 不返回用户 A 的实例（`items` 为空或不含 A 的 id）；跨工作区查询不泄露；用户 A 的 `workflowInstance(id)` 对 B 返回 `null`（既有语义） |
| API-WCLP11 | 关联资源缺失降级 | F4+F12；删除实例所属 `controllerworkspaces` 文档后调用列表与详情 | 列表无 GraphQL 错误；实例主体仍返回；`workspace === null`；`controller` 正常；`unavailableReason` 按控制器状态返回；`pullRequestLinks` / `pendingInteractionSessionIds` 缺失时为空数组，不整页报错 |

### 4.6 既有消费方回归（API-WCLP12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP12 | `tests/api` 既有列表消费方 | 运行 `home.test.ts` / `workflow-blackboard.test.ts` / `workflow-continuation.test.ts` / `workflow.test.ts` / `workspace.test.ts` | 所有 `workflowInstances` 数组断言已改为 `items`；`homeOverview.workflowInstances` 仍为数组且断言不变；归档/取消归档、删除、改名、权限隔离用例全绿；`workflow-blackboard` 显式选择黑板仍返回内容 |

### 4.7 索引（API-WCLP13）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCLP13 | `acpmessages` 用量部分索引 + `workflowinstances` 分页索引 | 连接 `MONGODB_URI`；`db.collection('acpmessages').indexes()`；`db.collection('workflowinstances').indexes()`；`db.collection('migrations').find({name:{$in:['040-acp-message-usage-index','041-workflow-instance-page-indexes']}})` | ① `acpmessages`：存在 `name === 'acp_usage_session_id_desc'`，`key === {sessionId:1,_id:-1}`，`partialFilterExpression === {'content.sessionUpdate':'usage_update'}`；无同键不同名重复索引；迁移 040 重复执行幂等。② `workflowinstances`：存在且仅存在以下 8 个分页索引（名称与键序逐字断言）：`workflow_instance_user_active_created_id` `{tenantId:1,userId:1,archivedAt:1,createdAt:-1,_id:-1}`、`workflow_instance_user_workspace_created_id` `{tenantId:1,userId:1,workspaceId:1,createdAt:-1,_id:-1}`、`workflow_instance_user_controller_active_created_id` `{tenantId:1,userId:1,controllerId:1,archivedAt:1,createdAt:-1,_id:-1}`、`workflow_instance_user_archived_created_id` `{tenantId:1,userId:1,createdAt:-1,_id:-1}`、`workflow_instance_resource_active_created_id` `{resourceWorkspaceId:1,archivedAt:1,createdAt:-1,_id:-1}`、`workflow_instance_resource_workspace_created_id` `{resourceWorkspaceId:1,workspaceId:1,createdAt:-1,_id:-1}`、`workflow_instance_resource_controller_active_created_id` `{resourceWorkspaceId:1,controllerId:1,archivedAt:1,createdAt:-1,_id:-1}`、`workflow_instance_resource_archived_created_id` `{resourceWorkspaceId:1,createdAt:-1,_id:-1}`；两条归档索引的 `partialFilterExpression === {archivedAt:{$type:'date'}}`；每个索引键尾均为 `createdAt:-1,_id:-1`。③ `migrations` 集合（Mongoose model `Migrations`）含 `040-acp-message-usage-index` 与 `041-workflow-instance-page-indexes`；`tests/api` 不跨包重跑服务端迁移，迁移 041 的重复执行幂等由 `T-WCLP-PAGEIDX1`（`servers/agent-api/src/migrations/041-workflow-instance-page-indexes.test.ts`）覆盖。④ 分页索引「无同键重复」按 `^workflow_instance_(user|resource)_` 过滤后与上述 8 个名称集合相等（排除迁移 021 `workflow_instance_node_next_retry` 与历史默认名旧索引）。 |

## 5. 失败判定

1. **断言失败即用例失败**：分页条数/顺序/游标不一致；`hasNextPage` 与 `nextCursor` 矛盾；同页重复 id；投影后仍返回重型字段；显式选择黑板取不到；派生字段为空；Token 取值不是最新主会话用量；索引键序或部分过滤表达式不符；`workflowinstances` 分页索引缺失、键序不符或归档 partial 不一致。
2. **不变量红线即失败**：`items.length > first`；非法 `first` 被静默截断；非法 `after` 回退第一页/全量；列表默认携带黑板/提示词正文；未显式选择 `nodes` 时 `pullRequestLinks.nodeName` / `pendingInteractionSessionIds` / `unavailableReason` 静默为空或误判；`tokenUsage` 伪造 0；跨用户/跨工作区读到他人实例。
3. **降级红线即失败**：关联资源删除导致整页 GraphQL 错误；单类关联失败拖垮列表主体（API 层以「删除工作区仍返回实例」验证；Loader 单类失败由 T-WCLP-LOAD7 覆盖）。
4. **超时即失败**：GraphQL 请求或 Mongo 回读超过用例上限未达 → 失败并输出请求变量、响应原文与相关文档快照（`workflowinstances` 的 `_id/createdAt/archivedAt/workspaceId/controllerId`、`acpmessages` 的 `sessionId/subagentId/_id/content`）。
5. **禁止静默跳过**：API-WCLP1~13 不允许 skip；缺 `MONGODB_URI` 时整组显式 `skipIf` 并在标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
6. **假失败甄别**：分页/归档涉及并发写入，复跑 API-WCLP3；API 与 E2E **禁止并行**（共用 Mongo/Redis/服务进程）；分页用例固定 `createdAt` 后避免 ms 内多次创建导致次序抖动。
7. **索引迁移**：若 `acp_usage_session_id_desc` 缺失，先确认迁移 040 已执行（`migrations` 集合（Mongoose model `Migrations`））且 `autoIndex` 未抢先建出默认名索引；`ensureIndex` 应自动替换默认名同键索引，冲突即失败。若 8 个 `workflow_instance_*` 分页索引缺失、键序缺失 `_id:-1`、或归档索引 `partialFilterExpression` 不是 `{archivedAt:{$type:'date'}}`，先确认迁移 041 已执行（`migrations` 集合（Mongoose model `Migrations`）含 `041-workflow-instance-page-indexes`），再用 `explain('executionStats')` 复核首页与第 N 页无 `SORT`。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2.1 / §5、D10；提案 §3.1.2/§5.2.3 |
| §4.2 | 实现计划 §3.2.1 / §5、D6；提案 §3.1.3/§5.2.4；PR #785 评审项 2 |
| §4.3 | 实现计划 §3.2.2 / §5、D4/D5；提案 §3.1.1/§4.2/§5.2.1；PR #785 评审项 1 |
| §4.4 | 实现计划 §3.2.2 / §5、D7；提案 §5.2.5 |
| §4.5 | 实现计划 §3.2.2、D7；提案 §3.2/§3.3/§5.2.5 |
| §4.6 | 实现计划 §3.6、F14；提案 §3.1.2 兼容性 |
| §4.7 | 实现计划 §3.2.3 / §6、F23/D14；提案 §4.1/§4.2；返工 Review 项 1/2 |
| §5 | 实现计划 §10 风险与 common-rules「Test Pitfalls」 |

## 7. 相关文档

- 关联实现计划：[[20261212-feat-workflow-canvas-load-performance.md]]
- 关联提案：[[../proposals/20261212-feat-workflow-canvas-load-performance.md]]
- 关联 PRD：[[../../product/draft/20261212-workflow-canvas-load-performance.md]]
- 关联 Contract：`contracts/workflow.graphql`（`WorkflowNode.tokenUsage`、`WorkflowInstanceConnection`、`workflowInstances(first, after)`）
- 既有 API 测试：`tests/api/src/agent-api/workflow.test.ts`（fake controller / workspace / template / instance helpers）、`home.test.ts`、`workflow-blackboard*.ts`、`workflow-continuation.test.ts`、`workspace.test.ts`
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 开发规范：[[../common-rules.md]]、[[../plan/AGENTS.md]]、[[../../../tests/api/AGENTS.md]]
