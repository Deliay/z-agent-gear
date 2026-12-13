---
description: 工作流实例页体验优化（#771）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖黑板条目 updatedAt 持久化投影与稳定兜底（API-WFUX1~5、7~8：Map/.lean() 双形态、缺失键实例时间链、trash 按 key 取值、双查询不抖动、整表缺失防御）、首页聚合 nodes{id type status} 选择集同口径（API-WFUX6）与鉴权/越权零回归
type: Permanent
---

# 工作流实例页体验优化 - API 集成测试 Spec（spec-workflow-instance-ux-api）

**功能名称**：工作流实例页与索引页日常操作效率优化（Issue #771）
**关联 PRD**：[[../../product/draft/20261211-workflow-instance-ux-polish.md]]
**关联实现计划**：[[20261211-feat-workflow-instance-ux-polish.md]]
**关联技术提案**：[[../proposals/20261211-feat-workflow-instance-ux-polish.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-11
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261211-workflow-instance-ux-polish`
**领域模型影响**：无（测试规格；被测字段口径见 `docs/knowledges/domain/60-工作流/01-聚合与实体.md` 的黑板条目更新时间投影与稳定兜底链）

> 本 spec 是 [[20261211-feat-workflow-instance-ux-polish.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/workflow-blackboard.test.ts` 落地 API-WFUX1~8，并在 `tests/api/src/agent-api/home.test.ts` 追加 API-WFUX6。
> 契约口径以 `contracts/workflow.graphql`（`WorkflowInstance.blackboard/blackboardTrash/nodes`、`BlackboardEntry.updatedAt: String!`）与 `contracts/home.graphql`（`homeOverview.workflowInstances`）为准；**本 spec 不引入任何契约变更**，只验证既有字段的投影正确性与稳定性。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 黑板条目更新时间投影 | `workflowInstance(id)` 的 `blackboard/blackboardTrash { key value updatedAt }` + MongoDB `workflowinstances.blackboardUpdatedAt` | PRD 功能点 7（更新时间可信） |
| 稳定兜底 | 直连 Mongo 移除某键的更新时间记录 / 冻结实例时间戳 → 多次查询 | PRD 功能点 7、§3.5「缺失更新时间记录不抖动」 |
| `.lean()` 与 Map 双形态 | 单实例查询（`findById().lean()`）与列表/首页聚合（`list().lean()`） | 提案 §4.1；实现计划 D2 |
| 首页聚合轻量节点选择集 | `homeOverview { workflowInstances { nodes { id type status } } }` | PRD 功能点 10（索引页四档互斥筛选的数据来源） |
| 鉴权与越权 | 未登录、他人实例、跨用户首页聚合 | 既有权限口径零回归 |

### 1.2 不在本 spec 范围

- 前端黑板折叠/复制/分区批量、顶栏待审批定位、失败横幅重启、弹窗布局、索引页筛选 UI——由 `apps/agent-web` 的 T-WFUX5~12 / T-WFUXB1~3 与 E2E-WFUX1 覆盖（实现计划 §5）。
- 黑板写入路径本身（`setValue`/`removeKey`/`addRejectRecord` 是否记录 `blackboardUpdatedAt`）——已由 `servers/agent-api/src/services/workflow/blackboard.test.ts` 单测覆盖；本 spec 只验证 GraphQL 只读投影。
- 索引页分桶算法正确性——纯前端纯函数，由 T-WFUX3 覆盖；本 spec 只验证「所需数据可由首页聚合获得且与单实例同口径」。
- `unavailableReason` 字段级实时判定、`pendingInteractionSessionIds` 批量查询——既有能力，本 spec 仅做零回归抽检。
- 真实 5s/15s 轮询前端行为——本 spec 用「两次查询间隔 ≥1.2s」等价验证服务端稳定性。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workflow-blackboard.test.ts
```

- `tests/api` 已强制串行（`fileParallelism: false`），**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 每个用例独立用户（`createFrontUser`），避免 `blackboardUpdatedAt` 直写互污。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（实例查询与首页聚合） |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 `acp:*` 事件驱动（实例化/人类节点完成） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺省时整套显式失败（`front-users.ts` 口径） |
| `MONGODB_URI` | **全部核心用例必需** | 直读/直写 `workflowinstances.blackboard/blackboardTrash/blackboardUpdatedAt/updatedAt/createdAt`；缺省时整套显式 skip 并打印「(需 MONGODB_URI)」 |
| `REDIS_URL` | 必需 | 清理 `acp:capability:<controllerId>` 缓存（`workflow.test.ts` 同款），保证能力探测可复用 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 本 spec 不涉及凭据、Webhook 与云电脑 harness |

### 2.3 helpers（建议置于测试文件内或 `tests/api/src/agent-api/workflow-blackboard-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag)` | 复用 `workflow.test.ts:196-330` 样板：注册 fake controller、应答 `acp:check`（opencode 可用）、`git:check`、`acp:stop`，并 30s 心跳保活 | 全部用例前置 |
| `createSimpleTemplate / configureFromTemplate / createWorkspace` | 复用 `workflow.test.ts` 同名 helper（HUMAN `input` + AI `exec` 两节点） | 构造可实例化工作流 |
| `instantiate(token, { controllerId, configuredId, workspaceId })` | `INSTANTIATE_WORKFLOW` mutation，返回实例（含 `nodes`） | F4 夹具 |
| `completeHumanNode(token, { instanceId, nodeId, input })` | `COMPLETE_HUMAN_NODE` mutation（真实写入黑板产物） | F4 夹具 / API-WFUX1 |
| `queryInstance(token, id)` | `workflowInstance(id) { nodes { id type status } blackboard { key value updatedAt } blackboardTrash { key value updatedAt } }` | API-WFUX1~5/7~8 |
| `queryHomeWorkflowInstances(token)` | `homeOverview { workflowInstances { id nodes { id type status } lastNodeStatus unavailableReason } }` | API-WFUX6 |
| `readInstanceDoc(id)` | `mongoose.connection.db.collection('workflowinstances').findOne({ _id: new ObjectId(id) })`（先 `mongoose.connect(MONGODB_URI)`，样板 `workflow-interrupt-retry.test.ts:324/348`） | 记录比对 |
| `setBlackboardUpdatedAt(id, key, date)` | **整表写入**：读文档 → 在 JS 中对 `blackboardUpdatedAt` 对象赋值 → `updateOne({_id}, { $set: { blackboardUpdatedAt: next } })`；禁止使用 `"blackboardUpdatedAt.<key>"` 点路径（key 可能含 `.`，如产物标题 `v1.0`） | API-WFUX1/2/4 |
| `unsetBlackboardUpdatedAtKey(id, key)` | 同上，JS 删除该键后整表 `$set` | API-WFUX3 |
| `unsetBlackboardUpdatedAtMap(id)` | `$unset: { blackboardUpdatedAt: '' }`（整字段缺失） | API-WFUX8 |
| `freezeInstanceTimestamps(id, { updatedAt?, createdAt? })` | 用原生 collection `updateOne` 直写 `updatedAt/createdAt`（绕过 Mongoose timestamps，不触发 `blackboardUpdatedAt` 变化） | API-WFUX3 |
| `seedTrash(id, { key, value, at })` | 读文档 → `blackboardTrash[key]=value`、`blackboardUpdatedAt[key]=at` → 整表 `$set` | API-WFUX4 |
| `sleep(ms) / waitFor(fn, timeoutMs)` | 轮询断言与查询间隔（避免同毫秒时间不可区分） | API-WFUX1/3 |

> 通用约定：GraphQL 经 `API_URL` 断言 `errors` 为空再取 `data`；DB 为投影事实源，GraphQL 为被测输出；时间断言**一律精确比对 ISO 字符串**（Mongo `Date` 毫秒精度 → `toISOString()`），不使用 `>=`/`<=` 容差替代（仅「早于现在」允许 `Date.parse` 比较）。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / 用户 B | `createFrontUser()` ×2（独立 token） | 全部用例（越权用例用 B 访问 A 的实例） |
| F2 | fake controller + 能力缓存 | `registerFakeController` + `refreshAcpCapabilities`（opencode 可用）+ `redis.del('acp:capability:<id>')` | 全部实例用例 |
| F3 | 模板 / 已配置工作流 / 工作区 | `createSimpleTemplate`（HUMAN `input` → AI `exec`）→ `configureFromTemplate` → `createWorkspace`（非 git 工作区、`requiresWorktree=false`） | 全部实例用例 |
| F4 | 实例 + 真实黑板产物 | `instantiate` → 取 `input` 节点 id → `completeHumanNode(input, '做一个计算器')` → 产物 key = `${inputNodeId}-需求输入-产物-输入`；等待 `workflowInstance` 返回该 key（`waitFor`） | API-WFUX1/2/3/5/8 |
| F5 | 双键黑板夹具（黑板 + 垃圾桶） | 在 F4 基础上 `seedTrash` 写入 `人工移除-产物-草稿`（时间 T2），保留 F4 产物（时间 T1，T1 ≠ T2） | API-WFUX4 |
| F6 | 旧数据/异常数据变体 | ① `unsetBlackboardUpdatedAtKey`（单键缺失）；② `unsetBlackboardUpdatedAtMap`（整表缺失）；③ `freezeInstanceTimestamps`（`updatedAt=T0`、`createdAt=T-1`）；④ 两者均 `$unset`（极端异常） | API-WFUX3/8 |
| F7 | 索引页数据 | F4 实例（实例化后 HUMAN `READY`、AI `INITIALIZING`，无需完成人类节点） | API-WFUX6 |

> 通用约定：**写黑板必须走真实引擎路径**（`completeHumanNode`）以获得真实 `blackboardUpdatedAt`；直写仅用于「缺失/历史/重写时间」等无法用一条 UI 路径构造的变体，且必须在断言中说明「直写模拟的是引擎的同一字段语义」。每个用例使用独立实例/独立用户，避免共享状态与用例顺序依赖。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**同一黑板块在两次查询间 `updatedAt` 不得变化**、**`updatedAt` 必须来自 `blackboardUpdatedAt[key]` 或稳定实例时间**、**`blackboard` key/value/顺序不得因投影修复变化**、**他人实例不可见**。

### 4.1 黑板更新时间持久化投影（API-WFUX1~2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFUX1 | 真实写入的 `updatedAt` 来自持久化记录且不随查询变化 | F1~F4：实例化 → 完成人类节点 → `waitFor` 产物 key 出现 → 读取 DB 文档的 `blackboardUpdatedAt[artifactKey]`（记为 `T1`）→ 等待 ≥1.2s → 查询实例两次（间隔 ≥1.2s） | 两次查询的 `blackboard.find(key===artifactKey).updatedAt` **逐字等于** `T1.toISOString()`；两次彼此相等；`Date.parse(updatedAt) < Date.now() - 1000`（排除「每次取当前时间」）；`key`/`value` 与既有 A 系列断言一致（值为「做一个计算器」） |
| API-WFUX2 | 条目被重新写入后 `updatedAt` 前移 | 承接 API-WFUX1 的 `T1`；`setBlackboardUpdatedAt(id, artifactKey, T2)`（`T2 = T1 + 60s`，模拟引擎同一 key 的再次写入元数据）→ 查询实例 | `updatedAt === T2.toISOString()` 且 `Date.parse(T2) > Date.parse(T1)`；`value` 不变；不新增/丢失条目 |

### 4.2 缺失键与历史数据兜底（API-WFUX3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFUX3a | 缺失键 → 回退实例 `updatedAt` 且轮询稳定 | F6①：`unsetBlackboardUpdatedAtKey(id, artifactKey)` + `freezeInstanceTimestamps(id, { updatedAt: T0 })`（`T0` 为固定过去时刻）→ 查询两次（间隔 ≥1.2s） | 两次 `updatedAt` 均为 `T0.toISOString()`；两者相等；不出现「当前时间」；`blackboard` 其它键的记录值不受影响（若存在） |
| API-WFUX3b | 实例 `updatedAt` 缺失 → 回退 `createdAt` | F6③+①：`unset` 该键记录并 `$unset` 实例 `updatedAt`，保留 `createdAt=T-1` → 查询两次 | `updatedAt === createdAt.toISOString()`；两次相等 |
| API-WFUX3c | 实例时间均缺失 → 当前时间（防御分支） | F6④：`unset` 键记录 + `$unset` 实例 `updatedAt/createdAt` → 查询 | 请求成功（无 GraphQL error）；`updatedAt` 为可 `Date.parse` 的 ISO 字符串；不抛 RangeError / 不返回 null |

### 4.3 trash 分键与双路径一致性（API-WFUX4~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFUX4 | 黑板与垃圾桶各自按 key 取更新时间 | F5：黑板产物 `T1` + 垃圾桶条目 `T2`（`T1 ≠ T2`）→ 查询实例 | `blackboard` 中该键 `updatedAt === T1`；`blackboardTrash` 中该键 `updatedAt === T2`；两者不互相覆盖；trash 条目 `key`/`value` 与直写一致 |
| API-WFUX5 | `.lean()` 单实例 / 列表 / 首页三条路径同口径 | 查询 ① `workflowInstance(id) { blackboard { key value updatedAt } }`；② `workflowInstances(workspaceId) { id blackboard { key value updatedAt } }`（契约 `WorkflowInstance` 直接含 `blackboard`）；③ `homeOverview.workflowInstances { id blackboard { key value updatedAt } }` | 同一 key 在三条路径的 `updatedAt` **逐字相等**；均等于 DB `blackboardUpdatedAt[key]`；`key`/`value` 亦一致；不出现某路径为「当前时间」 |

> 说明：三条路径最终都经 `mapInstance`（`resolver/workflow.ts:252-256` 单实例、`:243-251` 列表、`resolvers/home.ts:149` 首页），因此本用例的关键是验证 `findById()` 与 `list()` 两条 `.lean()` 路径在投影层不产生差异（F4），而不是比较不同映射实现。

### 4.4 首页聚合同口径与鉴权（API-WFUX6~7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFUX6 | `homeOverview.workflowInstances` 的 `nodes { id type status }` 与单实例一致 | F7：实例化后（HUMAN `READY`、AI `INITIALIZING`）查询 `homeOverview { workflowInstances { id nodes { id type status } } }` 与 `workflowInstance(id) { nodes { id type status } }` | 同实例 `nodes` 数组长度一致；逐项 `{id,type,status}` 相等；存在 `type==='HUMAN' && status==='READY'` 的节点（证明索引页「待审批」口径可判定）；存在 `type==='AI' && status!=='READY'`；响应 `errors` 为空 |
| API-WFUX7 | 未登录 / 越权 / 跨用户零回归 | ① 无 token 查询 `workflowInstance(id)`；② 用户 B 查询用户 A 的实例；③ 用户 B 查询 `homeOverview` | ① `errors[0].message === 'Not authenticated'`；② `data.workflowInstance === null`（不泄漏存在性）；③ B 的 `workflowInstances` 不含 A 的实例 id |

### 4.5 整表缺失与零回归（API-WFUX8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFUX8 | `blackboardUpdatedAt` 整字段缺失不崩且条目完整 | F6②：`unsetBlackboardUpdatedAtMap(id)` + `freezeInstanceTimestamps(id, { updatedAt: T0 })` → 查询实例两次 | 无 GraphQL error；`blackboard` 所有条目仍返回（key/value 完整、顺序与写入一致）；每条 `updatedAt === T0.toISOString()` 且两次查询不变；`blackboardTrash` 若有条目则同规则；**不**出现意外空数组或 null |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. 两次查询同一键 `updatedAt` 不一致（抖动），或与 DB `blackboardUpdatedAt[key]` 不逐字相等（正常路径）。
2. 缺失键未回退到实例 `updatedAt` / `createdAt`，或回退值随查询变化（API-WFUX3a/b）。
3. 正常路径返回「当前时间」（数值接近 `Date.now()` 且不等于持久化记录）。
4. 直写 `blackboardUpdatedAt` 后投影不跟随（API-WFUX2），或黑板/垃圾桶键互相覆盖（API-WFUX4）。
5. 同一 key 在单实例 / 列表 / 首页路径出现不同 `updatedAt`（API-WFUX5）。
6. `homeOverview.workflowInstances[].nodes` 缺失、为空，或与单实例 `{id,type,status}` 不一致（API-WFUX6）。
7. 未登录返回数据、他人实例非 null、跨用户聚合含他人实例（API-WFUX7）。
8. `blackboardUpdatedAt` 整字段缺失时请求报错、条目丢失或 `updatedAt` 为 null（API-WFUX8）。
9. 响应包含 GraphQL `errors`（未显式断言的错误），或断言使用模糊匹配替代逐字 ISO 比对。

### 5.2 套件级失败判定

- **用例顺序依赖**：任一用例单独运行必须通过（禁止依赖前一用例写入的 `T1`；需要时在 `beforeEach` 重新构造 F4）。允许在**同一用例**内承接子步骤。
- **共享状态污染**：用户/实例/控制器未按用例隔离，导致并行或重跑失败。
- **直写越界**：除 `blackboardUpdatedAt`/`blackboardTrash`/`updatedAt`/`createdAt` 外，直写引擎字段（如 `nodes[].status`）视为越界（本 spec 不需要）。
- **时间不可区分**：两次查询间隔 <1.2s 导致同毫秒比较，视为用例设计缺陷。
- **前置缺失**：`MONGODB_URI` 缺失时核心用例必须显式 skip 并标注，而不是静默通过。

### 5.3 执行纪律

- 先跑 `tests/api/src/agent-api/workflow.test.ts` 既有 A 系列作为基线（同套服务），再跑本 spec；两者均须通过。
- 不与 `tests/e2e` 并行；不在同一 Mongo 库上并发跑多个测试进程。
- 失败时保留 `workflowinstances` 文档快照（key/value/updatedAt 映射）便于定位是投影还是写入问题。

## 6. 与实现计划的映射

| 实现计划条目 | 本 spec 覆盖 |
|---|---|
| §3.2 `mapBlackboardEntries` 普通对象归一 | API-WFUX1/5/8 |
| §3.2 稳定兜底链（实例 `updatedAt` → `createdAt` → 当前时间） | API-WFUX3a/b/c |
| §3.2 黑板/垃圾桶共用映射但按 key 取值 | API-WFUX4 |
| §3.1 `HOME_WORKFLOW_INSTANCE_FIELDS` 增 `nodes { id type status }` | API-WFUX6 |
| §3.1 不引入 `pendingInteractionSessionIds`（15s 轮询 N+1） | 不在本 spec 断言该字段进入首页聚合；仅 API-WFUX6 断言 `nodes` 足以判定 HUMAN 待审批 |
| §7.3 不变量看护（两次查询稳定、key/value 不变、仅本人可见） | API-WFUX1/3/5/7/8 |

## 7. 相关文档

- 关联实现计划：[`20261211-feat-workflow-instance-ux-polish.md`](20261211-feat-workflow-instance-ux-polish.md)
- 关联技术提案：[`../proposals/20261211-feat-workflow-instance-ux-polish.md`](../proposals/20261211-feat-workflow-instance-ux-polish.md)
- 关联 PRD：[`../../product/draft/20261211-workflow-instance-ux-polish.md`](../../product/draft/20261211-workflow-instance-ux-polish.md)
- 契约：[`contracts/workflow.graphql`](../../../contracts/workflow.graphql)、[`contracts/home.graphql`](../../../contracts/home.graphql)
- 领域模型：[`docs/knowledges/domain/60-工作流/01-聚合与实体.md`](../../knowledges/domain/60-工作流/01-聚合与实体.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)
