---
description: 工作流实例化提速与一键批量配置 Harness / 模型（#769）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖 NodeHarnessMappingInput.modeId/modelId 三态（API-WFC7~9）、长度上限（API-WFC10）、legacy agentConfig 完整物化（API-WFC11）、整组写入与状态不变量（API-WFC12）、既有接续门与鉴权零回归（API-WFC13）
type: Permanent
---

# 工作流实例化提速与一键批量配置 Harness / 模型 - API 集成测试 Spec（spec-workflow-instantiate-batch-config-api）

**功能名称**: 工作流实例化提速与一键批量配置 Harness / 模型（Issue #769）
**关联 PRD**: [[../../product/draft/20261211-workflow-instantiate-batch-config.md]]
**关联实现计划**: [[20261211-feat-workflow-instantiate-batch-config.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-11
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261211-workflow-instantiate-batch-config`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md`）

> 本 spec 是 [[20261211-feat-workflow-instantiate-batch-config.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/workflow-continuation.test.ts` 追加 API-WFC7~13（复用既有 fake controller / workspace / instance 夹具）。
> 契约口径以 [[../proposals/20261211-feat-workflow-instantiate-batch-config.md]] §3 与 `contracts/workflow.graphql` 为准（三态语义、长度上限文案**逐字**断言；换 Harness 缺省值归一清空为 PR #777 已批准口径）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| Mode/Model 三态写入 | `continueWorkflowInstance(harnessMappings[].modeId/modelId)` + Mongo 回读 | PRD 功能点 4/5 |
| 换 Harness 清空兜底 | 仅传 `nodeId` + `acpServerType`，且 Harness 与实例原值不同 | PR #777 评审项 1；提案 §3.3 |
| 长度校验 | `modeId`/`modelId` 128/129 字符 | 提案 §3.4 |
| legacy 完整物化 | `agentConfig: null` 存量节点 + `configuredWorkflowId` 回退 | 提案 §5.8 |
| 写入形态与不变量 | 整组 `agentConfig`、DONE 节点零改动、未完成 `sessionId` 清空、接续历史 | 提案 §4.1/§5.8 |
| 既有门与鉴权 | 覆盖完整性 / 非 AI / 已完成 / Harness 能力 / 他人实例 / 已完成实例 / 当前可用 | 提案 §3.6；T-WFC3 零回归 |

### 1.2 不在本 spec 范围

- 前端一步直达、批量工具条、`_uid` 折叠、只读展开、配置弹窗控制器体验——由 `apps/agent-web` unit / L2 browser（T-WF\* / T-WFB\*）与 E2E-WIB1 覆盖。
- `summarizeNodes` / `applyAgentConfigBatch` / `validateWorkflowName` 纯函数边界——单测 T-WFN/T-WFNAME 覆盖。
- 控制器 Mode/Model 能力持久化与「是否属于该 Harness」校验——提案决策 D6 明确不在范围。
- 数据库迁移/索引变更——本次无迁移（§5）。
- 真实前端 UI 渲染细节与窄视口横向溢出——L2 browser 覆盖。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- --run src/agent-api/workflow-continuation.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`continueWorkflowInstance` / `workflowInstance`） |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与能力刷新（`acp:check` / `git:*` / `acp:start`） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | 直连 `workflowinstances` / `configuredworkflows` 断言与 legacy 夹具构造；缺省时 `describe.skipIf(!HAS_MONGO)` 整组跳过并标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 必需 | 接续后 `invalidateWorkflowInstanceCache`；与既有 T-WFC 同口径 |
| — | — | 无 GitHub / K8s / 计费 / VAPID 依赖；无新增运行期开关 |

### 2.3 fake controller 与 helpers（复用 `workflow-continuation.test.ts` 既有实现）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag, { servers, isGitRepo })` | Socket.IO fake controller（:143-215）：应答 `acp:check` / `git:check` / `git:worktree:*` / `acp:start` / `acp:resume` / `acp:stop`；记录 `starts[]`、`worktrees[]` | 目标控制器能力、Worktree 创建、接续后重启节点 |
| `refreshCapabilities(token, controllerId)` | 调 `refreshAcpCapabilities` 返回可用 Harness | 预置 `opencode` / `kimi_code` |
| `createWorkspace(token, controllerId)` | 创建项目工作区 | 目标工作区 |
| `setWorkspaceDefaultBranch(workspaceId, 'main')` | 直写 `controllerworkspaces.defaultBranch` | Git 工作区接续 |
| `createInstance(token, controllerId, workspaceId, options)` | 建模板 → 配置 → 实例化；AI 节点默认 `agentConfig: { acpServerType: 'opencode', initNewWorktree: false }` | 扩展 `options.agentConfig / options.startAi` 构造不同夹具 |
| `takeControllerOffline(controller)` / `setControllerStatus` | 断连 + 直写控制器状态 | 满足接续「当前不可用」门 |
| `instancesCollection()` / `getInstance()` | Mongo 直连与 GraphQL 回读 | 字段级断言 |
| `waitFor()` / `errorMessage()` | 既有 helpers | 错误文案逐字断言 |

> 通用约定：GraphQL 错误经 `errors[0].message` **逐字**断言；写入事实以 Mongo 文档为准；新用例复用同一 `describe.skipIf(!HAS_MONGO)` 的 `beforeAll` 控制器/工作区，避免重复注册与能力刷新。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + fake controller A/B | A：`servers=['opencode','kimi_code']`、非 Git；B：同能力、Git（`isGitRepo=true`）；均 `refreshCapabilities` | 全部用例 |
| F2 | 目标工作区 | `createWorkspace(token, B.controllerId)` + `setWorkspaceDefaultBranch(wsB, 'main')` | 全部用例 |
| F3 | 普通实例（含 Mode/Model 原值） | `createInstance(..., { agentConfig: { acpServerType:'opencode', modeId:'m1', modelId:'x1', initNewWorktree:true } })`；必要时 `startAi:true` 让 AI 节点 RUNNING | API-WFC7/8/9/10/12 |
| F4 | legacy 实例（`agentConfig: null`） | F3 创建后直写 `workflowinstances`：`$unset: {'nodes.$[n].agentConfig': ''}`（按 `nodes.nodeId` arrayFilter）；保留 `configuredWorkflowId` | API-WFC11 |
| F5 | 已配置工作流回退值 | 创建时 `configureWorkflow` 的 AI 节点写 `agentConfig: { acpServerType:'opencode', modeId:'cfg-mode', modelId:'cfg-model', initNewWorktree:true }`；用于 F4 的 `nodeKey` 回退 | API-WFC11 |
| F6 | DONE 节点 | F3 之上直写 `nodes.$.status='DONE'`、`nodes.$.sessionId=<ObjectId>`、黑板产物 | API-WFC12 |
| F7 | 他人实例 | `createFrontUser()` 的第二用户，用其 token 调接续 | API-WFC13 |

> 通用约定：三态用例必须走**真实 GraphQL 入参**（不以直写 `modeId` 代替），仅初始原值/legacy 状态用 Mongo 直写构造；长度用例用 `'m'.repeat(n)` 生成可读长串。

## 4. 用例清单与断言

> 断言口径：错误文案**逐字**；不变量红线（任一命中即失败）：**换 Harness 且未显式传 Mode/Model 时不得残留上一 Harness 值**、**legacy `agentConfig: null` 节点写入后必须含完整四字段**、**DONE 节点 agentConfig/sessionId 零改动**、**未完成节点 sessionId 必须清空**、**接续失败整体零改动**。

### 4.1 三态语义（API-WFC7~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFC7 | 旧客户端 + Harness 不变 → 保留原值 | F1+F2+F3：接续到 B，`harnessMappings: [{ nodeId: aiNode.id, acpServerType: 'opencode' }]`（省略 `modeId`/`modelId`） | GraphQL 无错误；回读该节点 `agentConfig`：`acpServerType='opencode'`、`modeId='m1'`、`modelId='x1'`、`initNewWorktree=true`；Mongo 文档整组对象一致；未出现 `null` 覆盖 |
| API-WFC8 | 旧客户端 + 切换 Harness → 清空（PR #777 评审项 1） | F1+F2+F3：接续到 B，`harnessMappings: [{ nodeId: aiNode.id, acpServerType: 'kimi_code' }]`（省略 `modeId`/`modelId`） | 回读 `acpServerType='kimi_code'`、`modeId=null`、`modelId=null`、`initNewWorktree=true`；**不得出现 `m1`/`x1` 残留**；Mongo 文档同样为 `null` |
| API-WFC9 | 显式清空 / 显式覆盖 / trim | F1+F2+F3 三组变体：① `{modeId:null, modelId:''}`；② `{modeId:'  new-mode  ', modelId:' new-model '}`；③ `{modeId:'...' 纯空白, modelId:null}` | ① 两字段均为 `null`；② 回读 `new-mode` / `new-model`（已 trim，无前后空格）；③ 纯空白归一 `null`；三组均保持 `acpServerType='kimi_code'` 与 `initNewWorktree` 原值 |

### 4.2 长度校验（API-WFC10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFC10 | Mode/Model 长度上限 128 | F1+F2+F3：分别提交 `modeId: 'm'.repeat(128)`、`modelId: 'm'.repeat(129)`；对照组均为 128 | 128 变体 GraphQL 无错误且回读逐字；129 变体 `errors[0].message === 'Mode/Model 配置不合法（长度上限 128）'`；失败时实例文档零改动（`controllerId`/`workspaceId`/`agentConfig` 与调用前一致）；Worktree 未创建（fake `worktrees` 计数不变） |

### 4.3 legacy 完整物化（API-WFC11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFC11 | `agentConfig: null` 节点接续 | F1+F2+F4+F5：实例 AI 节点 `agentConfig` 被 `$unset`；接续到 B，Harness 不变并省略 Mode/Model | GraphQL 无错误；Mongo 文档该节点 `agentConfig` 为**完整对象** `{ acpServerType:'opencode', modeId:'cfg-mode', modelId:'cfg-model', initNewWorktree:true }`（来自已配置工作流同 `nodeKey` 回退）；不存在子路径残留或 `null` 文档；回读 GraphQL `agentConfig` 四字段一致 |
| API-WFC11b | 无已配置工作流可回退 | F4 基础上直写 `configuredWorkflowId=null`（或 TEMPLATE 来源实例）；接续到 B，Harness 不变 | GraphQL 无错误；`agentConfig={ acpServerType:'opencode', modeId:null, modelId:null, initNewWorktree:false }`；不因回退失败而阻断接续 |

### 4.4 写入形态与不变量（API-WFC12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFC12 | 整组写入 + DONE/未完成不变量 | F1+F2+F6：实例含 DONE AI 节点与 RUNNING AI 节点；接续到 B，`harnessMappings` 仅覆盖未完成 AI 节点 | Mongo 文档中每个映射节点 `agentConfig` 均为整组对象（四字段齐全）；DONE 节点 `agentConfig`/`sessionId`/`status` 与调用前完全一致；未完成节点 `sessionId=null`；`continuationHistory` 追加一条且 `from/to` 正确；`controllerId`/`workspaceId` 指向 B；`workflowWorktreePath` 按 `createWorkflowWorktree` 预期 |

### 4.5 既有门与鉴权零回归（API-WFC13）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFC13 | 映射/能力/可用性/归属校验 | 复用 T-WFC3 变体，但 harnessMappings 带 `modeId`/`modelId`：① 缺节点；② 含 HUMAN / DONE 节点；③ Harness 不在 B 能力清单；④ 他人实例；⑤ 已完成实例；⑥ 当前可用实例；⑦ 非 Git 工作区勾选 Worktree | ① `Harness 映射必须恰好覆盖全部未完成 AI 节点`；② `Harness 映射包含非 AI 或已完成节点`；③ `控制器不支持该 Harness 类型: cursor`；④ `工作流实例不存在或无权限`；⑤ `工作流实例已完成，无需接续`；⑥ `工作流实例当前可用，无需接续`；⑦ `该工作区不是 Git 仓库（未设置默认分支），无法创建 Worktree`；全部**零写入**且新增 `modeId`/`modelId` 不影响校验顺序 |

### 4.6 零回归（既有 T-WFC1~6 + 既有套件）

`tests/api/src/agent-api/workflow-continuation.test.ts` 既有 T-WFC1~6 全绿；重点新增断言：

- `CONTINUE_WORKFLOW_INSTANCE` / `WORKFLOW_INSTANCE_QUERY` fragment 的 `agentConfig` 增加 `modeId` / `modelId` 后，T-WFC2 继续断言 `acpServerType` 与 `sessionId`；
- T-WFC6 的 DONE 节点与黑板产物零改动断言保持；
- T-WFC4 重复接续历史两条按时间升序保持。

`tests/api` 既有全量 + `servers/agent-api` 单测 + `apps/agent-web` unit/browser 全绿——全绿为零回归证明。

## 5. 数据模型与索引核对

本 spec 不新增集合/字段/索引：

- `workflowinstances.nodes[].agentConfig` 四字段已存在（`models/workflow-instance.ts:19-27`）；
- `configuredworkflows.nodes[].agentConfig` 四字段已存在（`models/configured-workflow.ts:8-16`）；
- 接续仍为单次 `updateOne` + `arrayFilters`，不新增索引、不新增迁移；测试不新增 `listIndexes` 断言。

## 6. 失败判定

1. **断言失败即用例失败**：三态结果与预期不一致（尤其换 Harness 后仍保留 `m1`/`x1`）；长度 129 未返回逐字文案；legacy 节点缺字段或出现 `null` 文档；DONE 节点被改写。
2. **不变量红线即失败**：换 Harness 未显式传 Mode/Model 仍残留旧值；`agentConfig: null` 节点写入后缺 `initNewWorktree`；未完成 `sessionId` 未清空；接续失败仍产生 controller/workspace/agentConfig/history/Worktree 任一改动；同一实例并发接续成功两次。
3. **权限红线即失败**：他人实例可接续；跨租户/跨用户读到或改到他人实例；已完成/已删除/当前可用实例被接续。
4. **超时即失败**：fake controller 事件、GraphQL mutation 或 Mongo 回读超过用例上限未达 → 失败并输出实例文档快照（`controllerId`/`workspaceId`/`nodes[].agentConfig`/`continuationHistory`）、fake `starts`/`worktrees` 序列、GraphQL 响应原文。
5. **禁止静默跳过**：API-WFC7/8/9/10/11/12/13 不允许 skip；缺 `MONGODB_URI` 时整组显式 `skipIf` 并在标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
6. **假失败甄别**：接续涉及缓存失效与引擎 FAILED 收敛，复跑 API-WFC8/12 确认非竞态假红；E2E 与 API **禁止并行**（共用 Mongo/Redis/服务进程）。
7. **幂等/重复类**：API-WFC12 的重复接续变体以「第二次触发零二次写入」为通过条件；不以单次返回值为唯一判定。

## 7. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 / §4.2 | 实现计划 §3.2 `continuation.ts`、D1/D4；提案 §3.3/§3.4 |
| §4.3 | 实现计划 §3.2 legacy 物化、D2/D3；提案 §5.8、`instance.ts` 回退先例 |
| §4.4 | 实现计划 §3.2 整组写入、D2；提案 §4.1/§5.8 |
| §4.5 / §4.6 | 实现计划 §5 回归、§8 F3/F6；提案 §3.6、既有 T-WFC1~6 |
| §6 | 实现计划 §10 风险 R5/R10；common-rules「Test Pitfalls」 |

## 8. 相关文档

- 关联实现计划：[[20261211-feat-workflow-instantiate-batch-config.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261211-feat-workflow-instantiate-batch-config.md]]（契约 §3、数据模型 §4、技术设计 §5、决策 §6）
- 关联 PRD：[[../../product/draft/20261211-workflow-instantiate-batch-config.md]]（功能点 4/5、异常与边界 §3.5、兼容性 §4.3）
- 关联 Contract：`contracts/workflow.graphql`（`NodeHarnessMappingInput` 扩展）
- 既有 API 测试：`tests/api/src/agent-api/workflow-continuation.test.ts`（fake controller / workspace / instance 夹具与 T-WFC1~6）
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`、`tests/api/AGENTS.md`
- 既有 spec 范式：[[20261209-feat-notification-outbox-api-spec.md]]
